#!/usr/bin/env node
import { execFile } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import * as path from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { Git, UNCOMMITTED } from './git.mjs';
import { buildGraph, loadInsight, snapshot } from './model.mjs';

const execFileAsync = promisify(execFile);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const APP_URI = 'ui://giti/app.html';
const APP_HTML_PATH = process.env.GITI_APP_HTML || path.join(__dirname, 'app.html');

function parseArg(prefix, fallback) {
  const hit = process.argv.find((a) => a.startsWith(prefix));
  return hit ? hit.slice(prefix.length) : fallback;
}

const DEFAULT_DATA_DIR = path.join(homedir(), '.gemini', 'antigravity', 'plugin_data', 'giti');
const DATA_DIR = parseArg('--data_dir=', process.env.PLUGIN_DATA || DEFAULT_DATA_DIR);
const STATE_PATH = path.join(DATA_DIR, 'state.json');
const REVISIONS_DIR = path.join(DATA_DIR, 'revisions');
mkdirSync(REVISIONS_DIR, { recursive: true });

const gitCache = new Map();
function getGit(root) {
  let g = gitCache.get(root);
  if (!g) {
    g = new Git('git', root);
    gitCache.set(root, g);
  }
  return g;
}

function loadState() {
  try {
    if (!existsSync(STATE_PATH)) return {};
    return JSON.parse(readFileSync(STATE_PATH, 'utf8')) || {};
  } catch {
    return {};
  }
}

function saveState(next) {
  mkdirSync(path.dirname(STATE_PATH), { recursive: true });
  const merged = { ...loadState(), ...next, updatedAt: new Date().toISOString() };
  const tmp = `${STATE_PATH}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(merged, null, 2), { mode: 0o600 });
  try {
    chmodSync(tmp, 0o600);
  } catch {}
  renameSync(tmp, STATE_PATH);
  return merged;
}

async function resolveGitRoot(dir) {
  if (!dir || !existsSync(dir)) return null;
  try {
    const st = statSync(dir);
    const cwd = st.isDirectory() ? dir : path.dirname(dir);
    const { stdout } = await execFileAsync('git', ['rev-parse', '--show-toplevel'], {
      cwd,
      timeout: 2000,
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0' },
    });
    return stdout.trim() || null;
  } catch {
    return null;
  }
}

function gitMtime(repoRoot) {
  const candidates = [
    path.join(repoRoot, '.git', 'index'),
    path.join(repoRoot, '.git', 'HEAD'),
    path.join(repoRoot, '.git'),
  ];
  let best = 0;
  for (const p of candidates) {
    try {
      const m = statSync(p).mtimeMs;
      if (m > best) best = m;
    } catch {}
  }
  return best;
}

function scanGitRepos(baseDir, maxDepth = 2) {
  const found = [];
  if (!existsSync(baseDir)) return found;
  const walk = (dir, depth) => {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    if (entries.some((e) => e.name === '.git')) {
      found.push(dir);
      return;
    }
    if (depth >= maxDepth) return;
    for (const e of entries) {
      if (!e.isDirectory()) continue;
      if (e.name.startsWith('.') || e.name === 'node_modules' || e.name === 'dist' || e.name === 'build') continue;
      walk(path.join(dir, e.name), depth + 1);
    }
  };
  walk(baseDir, 0);
  return found;
}

async function discoverRepos(preferredRoot) {
  const state = loadState();
  const seen = new Map();

  const addCandidate = (root, boost = 0) => {
    if (!root || !existsSync(root)) return;
    const norm = path.resolve(root);
    if (!existsSync(path.join(norm, '.git'))) return;
    const score = gitMtime(norm) + boost;
    const prev = seen.get(norm);
    if (!prev || score > prev.score) {
      seen.set(norm, { root: norm, name: path.basename(norm), score });
    }
  };

  if (preferredRoot) {
    const resolved = await resolveGitRoot(preferredRoot);
    if (resolved) addCandidate(resolved, 1e15);
  }

  const cwdRoot = await resolveGitRoot(process.cwd());
  if (cwdRoot) addCandidate(cwdRoot, 1e14);

  if (state.lastRepo) addCandidate(state.lastRepo, 1e13);
  if (Array.isArray(state.customRepos)) {
    for (const r of state.customRepos) addCandidate(r, 1e12);
  }

  const home = homedir();
  const roots = [
    path.join(home, 'devs'),
    path.join(home, 'dev'),
    path.join(home, 'Projects'),
    path.join(home, 'Code'),
    path.join(home, 'workspace'),
  ];
  for (const base of roots) {
    for (const r of scanGitRepos(base, 2)) addCandidate(r, 0);
  }

  const list = [...seen.values()].sort((a, b) => b.score - a.score);
  // Disambiguate duplicate basenames by including parent folder name
  const nameCounts = new Map();
  for (const item of list) nameCounts.set(item.name, (nameCounts.get(item.name) || 0) + 1);
  return list.map(({ root, name }) => ({
    root,
    name: nameCounts.get(name) > 1 ? `${path.basename(path.dirname(root))}/${name}` : name,
  }));
}

async function getGraphData(args = {}) {
  const state = loadState();
  const repos = await discoverRepos(args.root);
  const root =
    (args.root && repos.some((r) => r.root === args.root) ? args.root : null) ||
    (args.root && (await resolveGitRoot(args.root))) ||
    repos[0]?.root;

  if (!root) {
    return {
      empty: true,
      repos: [],
      root: '',
      rows: [],
      lanes: 0,
      head: {},
      branches: [],
      remoteBranches: [],
      tags: [],
      stashes: [],
      worktrees: [],
      uncommitted: 0,
      hasMore: false,
      scope: 'all',
      showRemotes: true,
      dateFormat: state.dateFormat || 'absolute',
      colors: { palette: [], branches: {}, tag: '' },
    };
  }

  if (!repos.some((r) => r.root === root)) {
    repos.unshift({ root, name: path.basename(root) });
  }

  const git = getGit(root);
  const snap = await snapshot(git);
  const part = await buildGraph(git, snap, {
    scope: args.scope || 'all',
    maxCount: Math.max(100, Number(args.maxCount) || 500),
    showRemotes: args.showRemotes !== undefined ? Boolean(args.showRemotes) : true,
    order: args.order === 'topo' ? 'topo' : 'date',
    file: args.file || undefined,
  });

  if (root !== state.lastRepo) {
    saveState({ lastRepo: root });
  }

  return {
    ...part,
    root,
    repos,
    dateFormat: args.dateFormat || state.dateFormat || 'absolute',
    colors: {
      palette: [],
      branches: {},
      tag: '',
    },
  };
}

const MAX_DIFF_BYTES = 400 * 1024;
const shortHash = (h = '') => h.slice(0, 7);

function isBinaryText(buf) {
  if (!buf) return false;
  const sample = buf.slice(0, 4096);
  return sample.includes('\0');
}

function readWorkingFileSafe(absPath) {
  if (!existsSync(absPath)) return '';
  const st = statSync(absPath);
  if (st.size > MAX_DIFF_BYTES * 2) {
    const raw = readFileSync(absPath, 'utf8');
    return raw.slice(0, MAX_DIFF_BYTES);
  }
  return readFileSync(absPath, 'utf8');
}

async function computeDiff({ root, kind, hash, file }) {
  const git = getGit(root);
  const name = path.basename(file.path);
  const absPath = path.join(root, file.path);
  let title = name;
  let leftLabel = '';
  let rightLabel = '';
  let leftContent = '';
  let rightContent = '';
  let patch = '';

  const safeShow = async (ref, rel) => {
    if (!ref) return '';
    try {
      const out = await git.show(ref, rel);
      return out.length > MAX_DIFF_BYTES ? out.slice(0, MAX_DIFF_BYTES) : out;
    } catch {
      return '';
    }
  };

  if (kind === 'commit') {
    const commit = await git.commit(hash);
    const parent = commit.parents[0];
    leftLabel = parent ? shortHash(parent) : 'empty';
    rightLabel = shortHash(hash);
    title = `${name} (${leftLabel} ↔ ${rightLabel})`;

    if (file.binary) {
      return { title, leftLabel, rightLabel, binary: true, workingPath: existsSync(absPath) ? absPath : null, file };
    }

    const [l, r, diffRes] = await Promise.all([
      file.status === 'A' || !parent ? '' : safeShow(parent, file.oldPath ?? file.path),
      file.status === 'D' ? '' : safeShow(hash, file.path),
      parent
        ? git.run(['diff', '--no-color', '-U3', '-M', parent, hash, '--', ...(file.oldPath ? [file.oldPath, file.path] : [file.path])])
        : git.run(['show', '--no-color', '-U3', '--format=', hash, '--', file.path]),
    ]);
    leftContent = l;
    rightContent = r;
    patch = diffRes.stdout || '';
  } else if (kind === 'staged') {
    leftLabel = 'HEAD';
    rightLabel = 'Index';
    title = `${name} (HEAD ↔ Index)`;
    if (file.binary) {
      return { title, leftLabel, rightLabel, binary: true, workingPath: existsSync(absPath) ? absPath : null, file };
    }
    const [l, r, diffRes] = await Promise.all([
      file.status === 'A' ? '' : safeShow('HEAD', file.oldPath ?? file.path),
      file.status === 'D' ? '' : safeShow(':0', file.path),
      git.run(['diff', '--cached', '--no-color', '-U3', '-M', '--', ...(file.oldPath ? [file.oldPath, file.path] : [file.path])]),
    ]);
    leftContent = l;
    rightContent = r;
    patch = diffRes.stdout || '';
  } else {
    leftLabel = 'Index';
    rightLabel = 'Working Tree';
    title = file.status === '?' ? `${name} (Untracked)` : `${name} (Index ↔ Working Tree)`;
    if (file.binary) {
      return { title, leftLabel, rightLabel, binary: true, workingPath: existsSync(absPath) ? absPath : null, file };
    }
    if (file.status === '?' || file.status === 'C') {
      rightContent = readWorkingFileSafe(absPath);
      const lines = rightContent.split('\n');
      patch = `@@ -0,0 +1,${lines.length} @@\n${lines.map((l) => `+${l}`).join('\n')}`;
    } else {
      const [l, diffRes] = await Promise.all([
        safeShow(':0', file.path),
        git.run(['diff', '--no-color', '-U3', '--', file.path]),
      ]);
      leftContent = l;
      rightContent = file.status === 'D' ? '' : readWorkingFileSafe(absPath);
      patch = diffRes.stdout || '';
    }
  }

  const binary = isBinaryText(leftContent) || isBinaryText(rightContent);
  return {
    title,
    leftLabel,
    rightLabel,
    binary,
    leftContent: binary ? '' : leftContent,
    rightContent: binary ? '' : rightContent,
    patch: binary ? '' : patch.slice(0, MAX_DIFF_BYTES),
    workingPath: existsSync(absPath) ? absPath : null,
    file,
    kind,
    hash,
  };
}

async function readFileContent({ root, relPath, ref, materialize }) {
  const absPath = path.join(root, relPath);
  if (!ref) {
    if (!existsSync(absPath)) throw new Error(`File not found: ${relPath}`);
    const content = readWorkingFileSafe(absPath);
    return {
      title: path.basename(relPath),
      path: relPath,
      absPath,
      binary: isBinaryText(content),
      content: isBinaryText(content) ? '' : content,
    };
  }
  const git = getGit(root);
  const content = await git.show(ref, relPath);
  let materializedPath = null;
  if (materialize) {
    const safeName = `${shortHash(ref)}-${path.basename(relPath)}`.replace(/[^a-zA-Z0-9._-]/g, '_');
    materializedPath = path.join(REVISIONS_DIR, safeName);
    writeFileSync(materializedPath, content, 'utf8');
  }
  return {
    title: `${path.basename(relPath)} (${shortHash(ref)})`,
    path: relPath,
    ref,
    absPath: materializedPath,
    binary: isBinaryText(content),
    content: isBinaryText(content) ? '' : content.slice(0, MAX_DIFF_BYTES),
  };
}

async function runCommand({ root, command, args = {} }) {
  if (command === 'addRepo') {
    const resolved = await resolveGitRoot(args.path);
    if (!resolved) throw new Error(`Not a Git repository: ${args.path}`);
    const state = loadState();
    const customRepos = Array.isArray(state.customRepos) ? state.customRepos : [];
    if (!customRepos.includes(resolved)) customRepos.unshift(resolved);
    saveState({ customRepos, lastRepo: resolved });
    return { ok: true, message: `Added repository ${path.basename(resolved)}`, root: resolved };
  }

  if (command === 'removeRepo') {
    const state = loadState();
    const customRepos = (Array.isArray(state.customRepos) ? state.customRepos : []).filter((r) => r !== args.path);
    saveState({ customRepos });
    return { ok: true, message: `Removed repository from saved list` };
  }

  if (!root) throw new Error('No repository selected.');
  const git = getGit(root);

  switch (command) {
    case 'listRemotes': {
      const remotes = await git.remotes();
      return { ok: true, remotes };
    }
    case 'giti.fetch': {
      await git.exec(['fetch', '--all', '--prune']);
      return { ok: true, message: 'Fetched all remotes.' };
    }
    case 'giti.pull': {
      const out = await git.exec(['pull']);
      return { ok: true, message: out.trim() || 'Pulled current branch.' };
    }
    case 'giti.push': {
      const head = await git.head();
      if (!head.branch) throw new Error('HEAD is detached. Checkout a branch to push it.');
      const upstream = await git
        .exec(['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}'])
        .then((s) => s.trim(), () => '');
      if (upstream) {
        await git.exec(['push']);
        return { ok: true, message: `Pushed ${head.branch}.` };
      }
      const remote = args.remote || (await git.remotes())[0];
      if (!remote) throw new Error('This repository has no remotes.');
      await git.exec(['push', '-u', remote, head.branch]);
      return { ok: true, message: `Pushed ${head.branch} to ${remote}.` };
    }
    case 'giti.stash': {
      await git.exec(['stash', 'push', '--include-untracked', ...(args.message ? ['-m', args.message] : [])]);
      return { ok: true, message: 'Stashed changes.' };
    }
    case 'giti.commit.checkout': {
      await git.exec(['checkout', '--detach', args.hash]);
      return { ok: true, message: `Checked out ${shortHash(args.hash)} (detached HEAD).` };
    }
    case 'giti.commit.createBranch': {
      if (!args.name) throw new Error('Branch name is required.');
      await git.exec(args.checkout ? ['checkout', '-b', args.name, args.hash] : ['branch', args.name, args.hash]);
      return { ok: true, message: `Created branch ${args.name}.` };
    }
    case 'giti.commit.createTag': {
      if (!args.name) throw new Error('Tag name is required.');
      await git.exec(args.message ? ['tag', '-a', args.name, '-m', args.message, args.hash] : ['tag', args.name, args.hash]);
      return { ok: true, message: `Created tag ${args.name}.` };
    }
    case 'giti.commit.merge':
    case 'giti.branch.merge': {
      const target = args.ref || args.hash;
      const modeArgs =
        args.mode === 'no-ff'
          ? ['--no-ff', '--no-edit']
          : args.mode === 'squash'
            ? ['--squash']
            : ['--no-edit'];
      await git.exec(['merge', ...modeArgs, target]);
      return { ok: true, message: `Merged ${target}.` };
    }
    case 'giti.commit.rebase':
    case 'giti.branch.rebase': {
      const head = await git.head();
      if (!head.branch) throw new Error('HEAD is detached. Checkout a branch to rebase it.');
      const target = args.ref || args.hash;
      await git.exec(['rebase', target]);
      return { ok: true, message: `Rebased ${head.branch} onto ${target}.` };
    }
    case 'giti.commit.cherryPick': {
      const commit = await git.commit(args.hash);
      await git.exec(['cherry-pick', ...(commit.parents.length > 1 ? ['-m', '1'] : []), args.hash]);
      return { ok: true, message: `Cherry-picked ${shortHash(args.hash)}.` };
    }
    case 'giti.commit.revert': {
      const commit = await git.commit(args.hash);
      await git.exec(['revert', '--no-edit', ...(commit.parents.length > 1 ? ['-m', '1'] : []), args.hash]);
      return { ok: true, message: `Reverted ${shortHash(args.hash)}.` };
    }
    case 'giti.commit.reset': {
      const mode = ['--soft', '--mixed', '--hard'].includes(args.mode) ? args.mode : '--mixed';
      await git.exec(['reset', mode, args.hash]);
      return { ok: true, message: `Reset (${mode}) to ${shortHash(args.hash)}.` };
    }
    case 'giti.branch.checkout': {
      await git.exec(['checkout', args.ref]);
      return { ok: true, message: `Checked out branch ${args.ref}.` };
    }
    case 'giti.branch.push': {
      const remote = args.remote || (await git.remotes())[0];
      if (!remote) throw new Error('This repository has no remotes.');
      await git.exec(['push', '-u', remote, args.ref]);
      return { ok: true, message: `Pushed ${args.ref} to ${remote}.` };
    }
    case 'giti.branch.rename': {
      if (!args.name) throw new Error('New branch name is required.');
      await git.exec(['branch', '-m', args.ref, args.name]);
      return { ok: true, message: `Renamed ${args.ref} to ${args.name}.` };
    }
    case 'giti.branch.delete': {
      await git.exec(['branch', args.force ? '-D' : '-d', args.ref]);
      return { ok: true, message: `Deleted branch ${args.ref}.` };
    }
    case 'giti.remote.checkout': {
      const local = args.branch;
      const exists = (await git.exec(['for-each-ref', '--format=%(refname)', `refs/heads/${local}`])).trim();
      if (!exists) {
        await git.exec(['checkout', '-b', local, '--track', args.ref]);
        return { ok: true, message: `Checked out tracking branch ${local}.` };
      }
      await git.exec(['checkout', local]);
      return { ok: true, message: `Checked out existing local branch ${local}.` };
    }
    case 'giti.remote.delete': {
      await git.exec(['push', args.remote, '--delete', args.branch]);
      return { ok: true, message: `Deleted ${args.branch} from ${args.remote}.` };
    }
    case 'giti.tag.push': {
      const remote = args.remote || (await git.remotes())[0];
      if (!remote) throw new Error('This repository has no remotes.');
      await git.exec(['push', remote, `refs/tags/${args.ref}`]);
      return { ok: true, message: `Pushed tag ${args.ref} to ${remote}.` };
    }
    case 'giti.tag.delete': {
      await git.exec(['tag', '-d', args.ref]);
      return { ok: true, message: `Deleted tag ${args.ref}.` };
    }
    case 'giti.stash.apply': {
      await git.exec(['stash', 'apply', args.ref]);
      return { ok: true, message: `Applied ${args.ref}.` };
    }
    case 'giti.stash.pop': {
      await git.exec(['stash', 'pop', args.ref]);
      return { ok: true, message: `Popped ${args.ref}.` };
    }
    case 'giti.stash.drop': {
      await git.exec(['stash', 'drop', args.ref]);
      return { ok: true, message: `Dropped ${args.ref}.` };
    }
    case 'giti.commit.createWorktree':
    case 'giti.branch.createWorktree': {
      const target = args.ref || args.hash;
      const dir = args.dir;
      if (!dir) throw new Error('Worktree directory is required.');
      const cmdArgs = args.existingBranch
        ? ['worktree', 'add', dir, args.existingBranch]
        : args.newBranch
          ? ['worktree', 'add', '-b', args.newBranch, dir, target]
          : ['worktree', 'add', '--detach', dir, target];
      await git.exec(cmdArgs);
      return { ok: true, message: `Created worktree ${path.basename(dir)}.` };
    }
    case 'giti.worktree.checkConflicts': {
      const head = await git.head();
      const target = head.branch ?? 'HEAD';
      const label = args.branch ?? args.name;
      const res = await git.mergeCheck('HEAD', args.hash);
      return {
        ok: true,
        clean: res.clean,
        conflicts: res.conflicts,
        message: res.clean
          ? `${label} merges into ${target} without conflicts.`
          : `${label} conflicts with ${target} in ${res.conflicts.length} file(s): ${res.conflicts.join(', ')}`,
      };
    }
    case 'giti.worktree.remove': {
      await git.exec(['worktree', 'remove', ...(args.force ? ['--force'] : []), args.worktree]);
      return { ok: true, message: `Removed worktree ${args.name}.` };
    }
    case 'giti.worktree.prune': {
      await git.exec(['worktree', 'prune']);
      return { ok: true, message: 'Pruned missing worktrees.' };
    }
    case 'giti.worktree.reveal': {
      if (process.platform === 'darwin') {
        await execFileAsync('open', [args.worktree]).catch(() => {});
      }
      return { ok: true, message: `Revealed ${args.worktree}` };
    }
    case 'giti.worktree.openTerminal': {
      if (process.platform === 'darwin') {
        await execFileAsync('open', ['-a', 'Terminal', args.worktree]).catch(() => {});
      }
      return { ok: true, message: `Opened terminal at ${args.worktree}` };
    }
    default:
      throw new Error(`Unsupported command: ${command}`);
  }
}

const APP_ONLY_UI = { visibility: ['app'] };

const TOOLS = [
  {
    name: 'open_giti',
    title: 'Giti',
    description:
      'Open Giti — Git Graph visualization with branches, remotes, tags, stashes, worktrees, commit details, diff viewer, and Insight calendar/timeline.',
    inputSchema: {
      type: 'object',
      properties: {
        repo: {
          type: 'string',
          description: 'Optional absolute path to a Git repository to open.',
        },
      },
    },
    _meta: {
      ui: { resourceUri: APP_URI },
      'com.google.antigravity/ui': {
        entrypoints: [
          { type: 'aux_pane', title: 'Giti', hideFloatingComposer: true },
          { type: 'global', title: 'Giti' },
        ],
      },
    },
  },
  {
    name: 'giti_graph',
    title: 'Load Git Graph',
    description: 'Load Git graph commits, lanes, branches, remotes, tags, stashes, and worktrees.',
    inputSchema: {
      type: 'object',
      properties: {
        root: { type: 'string' },
        scope: { type: 'string' },
        maxCount: { type: 'number' },
        showRemotes: { type: 'boolean' },
        order: { type: 'string', enum: ['date', 'topo'] },
        file: { type: 'string' },
        dateFormat: { type: 'string', enum: ['absolute', 'relative'] },
      },
    },
    _meta: { ui: APP_ONLY_UI },
  },
  {
    name: 'giti_details',
    title: 'Load Commit or Uncommitted Details',
    description: 'Load details and changed file list for a commit hash or uncommitted changes (*).',
    inputSchema: {
      type: 'object',
      properties: {
        root: { type: 'string' },
        hash: { type: 'string' },
      },
      required: ['root', 'hash'],
    },
    _meta: { ui: APP_ONLY_UI },
  },
  {
    name: 'giti_diff',
    title: 'Load File Diff',
    description: 'Compute file diff (left/right contents and unified patch) for a commit or working tree change.',
    inputSchema: {
      type: 'object',
      properties: {
        root: { type: 'string' },
        kind: { type: 'string', enum: ['commit', 'staged', 'unstaged'] },
        hash: { type: 'string' },
        file: { type: 'object' },
      },
      required: ['root', 'kind', 'file'],
    },
    _meta: { ui: APP_ONLY_UI },
  },
  {
    name: 'giti_read_file',
    title: 'Read File or Revision',
    description: 'Read a workspace file or a file at a specific git revision, optionally materializing it to disk for native viewing.',
    inputSchema: {
      type: 'object',
      properties: {
        root: { type: 'string' },
        relPath: { type: 'string' },
        ref: { type: 'string' },
        materialize: { type: 'boolean' },
      },
      required: ['root', 'relPath'],
    },
    _meta: { ui: APP_ONLY_UI },
  },
  {
    name: 'giti_insight',
    title: 'Load Insight Data',
    description: 'Load commit history with numstat for Giti Insight calendar and timeline views.',
    inputSchema: {
      type: 'object',
      properties: {
        root: { type: 'string' },
        allBranches: { type: 'boolean' },
        target: { type: 'string' },
      },
      required: ['root'],
    },
    _meta: { ui: APP_ONLY_UI },
  },
  {
    name: 'giti_command',
    title: 'Run Git Command',
    description: 'Execute a Giti Git operation (fetch, pull, push, checkout, branch, merge, rebase, stash, worktree, etc.).',
    inputSchema: {
      type: 'object',
      properties: {
        root: { type: 'string' },
        command: { type: 'string' },
        args: { type: 'object' },
      },
      required: ['command'],
    },
    _meta: { ui: APP_ONLY_UI },
  },
  {
    name: 'giti_state',
    title: 'Get or Save UI State',
    description: 'Read or persist Giti UI layout state on disk.',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['get', 'set'] },
        state: { type: 'object' },
      },
    },
    _meta: { ui: APP_ONLY_UI },
  },
];

function send(msg) {
  process.stdout.write(`${JSON.stringify(msg)}\n`);
}

async function handleRequest(req) {
  const { id, method, params = {} } = req;
  try {
    if (method === 'initialize') {
      return send({
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion: params.protocolVersion || '2025-03-26',
          capabilities: {
            tools: { listChanged: false },
            resources: { listChanged: false, subscribe: false },
          },
          serverInfo: { name: 'giti', version: '1.1.0' },
        },
      });
    }
    if (id === undefined || id === null) return;
    if (method === 'ping') return send({ jsonrpc: '2.0', id, result: {} });
    if (method === 'tools/list') return send({ jsonrpc: '2.0', id, result: { tools: TOOLS } });
    if (method === 'resources/templates/list') {
      return send({ jsonrpc: '2.0', id, result: { resourceTemplates: [] } });
    }
    if (method === 'resources/list') {
      return send({
        jsonrpc: '2.0',
        id,
        result: {
          resources: [
            {
              uri: APP_URI,
              name: 'Giti — Git Graph',
              description: '1:1 VS Code Giti Git Graph, Commit Details, Diff Viewer, and Insight',
              mimeType: 'text/html;profile=mcp-app',
              _meta: { ui: { prefersBorder: false } },
            },
          ],
        },
      });
    }
    if (method === 'resources/read') {
      if (params.uri !== APP_URI) {
        return send({
          jsonrpc: '2.0',
          id,
          error: { code: -32602, message: `Unknown resource: ${params.uri}` },
        });
      }
      if (!existsSync(APP_HTML_PATH)) {
        return send({
          jsonrpc: '2.0',
          id,
          error: { code: -32603, message: `App HTML missing: ${APP_HTML_PATH}` },
        });
      }
      const html = readFileSync(APP_HTML_PATH, 'utf8');
      return send({
        jsonrpc: '2.0',
        id,
        result: {
          contents: [
            {
              uri: APP_URI,
              mimeType: 'text/html;profile=mcp-app',
              text: html,
              _meta: { ui: { prefersBorder: false } },
            },
          ],
        },
      });
    }
    if (method === 'tools/call') {
      const name = params.name;
      const args = params.arguments || {};

      if (name === 'open_giti') {
        const repos = await discoverRepos(args.repo);
        const selectedRoot =
          (args.repo && (await resolveGitRoot(args.repo))) || repos[0]?.root || '';
        const uiState = loadState();
        const summary = selectedRoot
          ? `已打开 Giti：${path.basename(selectedRoot)}（共发现 ${repos.length} 个本地 Git 仓库）`
          : '已打开 Giti（未自动发现 Git 仓库，可在顶部手动添加仓库路径）';
        return send({
          jsonrpc: '2.0',
          id,
          result: {
            content: [{ type: 'text', text: summary }],
            structuredContent: {
              initialRoot: selectedRoot,
              repos,
              uiState,
            },
          },
        });
      }

      if (name === 'giti_graph') {
        const data = await getGraphData(args);
        return send({
          jsonrpc: '2.0',
          id,
          result: {
            content: [{ type: 'text', text: `Loaded ${data.rows.length} commits for ${data.root}` }],
            structuredContent: data,
          },
        });
      }

      if (name === 'giti_details') {
        const git = getGit(args.root);
        const details = args.hash === UNCOMMITTED ? await git.uncommitted() : await git.commit(args.hash);
        return send({
          jsonrpc: '2.0',
          id,
          result: {
            content: [{ type: 'text', text: `Loaded details for ${args.hash}` }],
            structuredContent: details,
          },
        });
      }

      if (name === 'giti_diff') {
        const diff = await computeDiff(args);
        return send({
          jsonrpc: '2.0',
          id,
          result: {
            content: [{ type: 'text', text: diff.title }],
            structuredContent: diff,
          },
        });
      }

      if (name === 'giti_read_file') {
        const res = await readFileContent(args);
        return send({
          jsonrpc: '2.0',
          id,
          result: {
            content: [{ type: 'text', text: res.title }],
            structuredContent: res,
          },
        });
      }

      if (name === 'giti_insight') {
        const git = getGit(args.root);
        const data = await loadInsight(git, {
          allBranches: Boolean(args.allBranches),
          target: args.target || undefined,
        });
        return send({
          jsonrpc: '2.0',
          id,
          result: {
            content: [{ type: 'text', text: `Loaded ${data.commits.length} insight commits` }],
            structuredContent: data,
          },
        });
      }

      if (name === 'giti_command') {
        const res = await runCommand(args);
        return send({
          jsonrpc: '2.0',
          id,
          result: {
            content: [{ type: 'text', text: res.message || 'OK' }],
            structuredContent: res,
          },
        });
      }

      if (name === 'giti_state') {
        const state = args.action === 'set' ? saveState(args.state || {}) : loadState();
        return send({
          jsonrpc: '2.0',
          id,
          result: {
            content: [{ type: 'text', text: 'OK' }],
            structuredContent: state,
          },
        });
      }

      return send({
        jsonrpc: '2.0',
        id,
        error: { code: -32601, message: `Unknown tool: ${name}` },
      });
    }

    return send({
      jsonrpc: '2.0',
      id,
      error: { code: -32601, message: `Method not found: ${method}` },
    });
  } catch (err) {
    if (id !== undefined && id !== null) {
      send({
        jsonrpc: '2.0',
        id,
        result: {
          isError: true,
          content: [{ type: 'text', text: `Error: ${err?.message || String(err)}` }],
          structuredContent: { ok: false, error: err?.message || String(err) },
        },
      });
    }
  }
}

const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on('line', (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  try {
    handleRequest(JSON.parse(trimmed));
  } catch {}
});
