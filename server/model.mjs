import * as path from 'node:path';
import { UNCOMMITTED } from './git.mjs';
import { layout } from './graph.mjs';

export async function snapshot(git) {
  const [head, remotes, stashes, status] = await Promise.all([
    git.head(),
    git.remotes(),
    git.stashes(),
    git.status(),
  ]);
  const [refs, worktrees] = await Promise.all([
    git.refs(remotes, head.branch),
    git.worktrees(head.hash),
  ]);
  const trees = worktrees
    .map((w) => [w.path, w.hash, w.branch, w.dirty, w.locked, w.prunable].join(':'))
    .join(',');
  const signature = [
    head.hash,
    head.branch,
    refs.raw,
    stashes.map((s) => s.hash).join(','),
    status.length,
    trees,
  ].join('\n');
  return { head, refs, stashes, worktrees, uncommitted: status.length, signature };
}

export async function buildGraph(git, snap, opts) {
  const { head, refs } = snap;
  let scope = opts.scope || 'all';
  if (scope.startsWith('branch:') && !refs.branches.some((b) => `branch:${b.name}` === scope)) {
    scope = 'all';
  }
  if (scope === 'head' && !head.hash) scope = 'all';

  let revs;
  if (scope === 'head') {
    revs = ['HEAD'];
  } else if (scope.startsWith('branch:')) {
    revs = [`refs/heads/${scope.slice('branch:'.length)}`];
  } else {
    revs = ['--branches', '--tags'];
    if (opts.showRemotes) revs.push('--remotes');
    if (head.hash) revs.push('HEAD');
    for (const w of snap.worktrees) {
      if (w.hash && !w.branch && !w.current && !w.prunable) revs.push(w.hash);
    }
  }

  const hasRefs =
    head.hash ||
    refs.branches.length ||
    refs.tags.length ||
    (opts.showRemotes && refs.remoteBranches.length);
  const { commits, hasMore } = hasRefs
    ? await git.log(revs, opts.maxCount || 500, opts.order || 'date', opts.file ? [opts.file] : [])
    : { commits: [], hasMore: false };

  if (snap.uncommitted && !opts.file && head.hash && commits.some((c) => c.hash === head.hash)) {
    commits.unshift({
      hash: UNCOMMITTED,
      parents: [head.hash],
      author: '',
      email: '',
      date: Date.now() / 1000,
      subject: '',
    });
  }

  const byHash = new Map();
  const addRef = (hash, ref) => {
    const list = byHash.get(hash);
    if (list) list.push(ref);
    else byHash.set(hash, [ref]);
  };
  if (head.hash && !head.branch) addRef(head.hash, { type: 'head', name: 'HEAD' });
  const others = snap.worktrees.filter((w) => !w.current && !w.prunable && w.hash);
  const checkedOut = new Map(others.filter((w) => w.branch).map((w) => [w.branch, w.path]));
  for (const w of others) {
    if (!w.branch) addRef(w.hash, { type: 'head', name: w.name, worktree: w.path });
  }
  for (const b of [...refs.branches].sort((a, b) => Number(b.current) - Number(a.current))) {
    addRef(b.hash, { type: 'branch', name: b.name, current: b.current, worktree: checkedOut.get(b.name) });
  }
  for (const rb of refs.remoteBranches) {
    addRef(rb.hash, { type: 'remote', name: rb.name, remote: rb.remote, short: rb.short });
  }
  for (const t of refs.tags) {
    addRef(t.hash, { type: 'tag', name: t.name });
  }

  const graph = layout(commits, hasMore);
  const rows = commits.map((c, i) => {
    const g = graph.rows[i];
    if (c.hash === UNCOMMITTED) {
      for (const s of g.down) if (s.from === g.lane) s.dashed = true;
    }
    return { ...c, ...g, refs: byHash.get(c.hash) ?? [], head: c.hash === head.hash || undefined };
  });

  return {
    rows,
    lanes: graph.lanes,
    head,
    branches: refs.branches,
    remoteBranches: refs.remoteBranches,
    tags: refs.tags,
    stashes: snap.stashes,
    worktrees: snap.worktrees,
    uncommitted: snap.uncommitted,
    hasMore,
    scope,
    showRemotes: Boolean(opts.showRemotes),
    file: opts.file || undefined,
  };
}

const MAX_INSIGHT_COMMITS = 5000;

export async function loadInsight(git, { allBranches = false, target } = {}) {
  const out = await git.exec([
    '-c',
    'log.showSignature=false',
    'log',
    '--no-merges',
    '--no-color',
    `--max-count=${MAX_INSIGHT_COMMITS + 1}`,
    '--format=%x1e%H%x1f%an%x1f%ae%x1f%at%x1f%s',
    '--numstat',
    ...(allBranches ? ['--branches', '--remotes', '--tags'] : ['HEAD']),
    '--',
    ...(target ? [target] : []),
  ]);
  const commits = [];
  for (const record of out.split('\x1e')) {
    if (!record.trim()) continue;
    const [header, ...lines] = record.split('\n');
    const [hash, author, email, date, subject] = header.split('\x1f');
    const c = {
      hash,
      author,
      email,
      date: Number(date),
      subject,
      additions: 0,
      deletions: 0,
      files: 0,
    };
    for (const line of lines) {
      const m = /^(\d+|-)\t(\d+|-)\t/.exec(line);
      if (!m) continue;
      c.files++;
      if (m[1] !== '-') {
        c.additions += Number(m[1]);
        c.deletions += Number(m[2]);
      }
    }
    commits.push(c);
  }
  const truncated = commits.length > MAX_INSIGHT_COMMITS;
  if (truncated) commits.length = MAX_INSIGHT_COMMITS;
  return {
    root: git.root,
    name: path.basename(git.root),
    target: target || undefined,
    allBranches: Boolean(allBranches),
    commits,
    truncated,
    palette: [],
  };
}
