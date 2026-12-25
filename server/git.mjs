import { execFile } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';

export const UNCOMMITTED = '*';

const SEP = '\x1f';
const REC = '\x1e';
const realpath = (p) => {
  try {
    return fs.realpathSync.native(p);
  } catch {
    return p;
  }
};
const byName = (a, b) => a.name.localeCompare(b.name, undefined, { numeric: true });

export class Git {
  constructor(gitPath, root) {
    this.gitPath = gitPath || 'git';
    this.root = root;
    this.commits = new Map();
  }

  exec(args) {
    return this.run(args).then(({ code, stdout, stderr, error }) => {
      if (code !== 0) throw new Error(stderr.trim() || error || `git exited with code ${code}`);
      return stdout;
    });
  }

  run(args) {
    return new Promise((resolve) => {
      execFile(
        this.gitPath,
        args,
        {
          cwd: this.root,
          maxBuffer: 1024 * 1024 * 64,
          env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0' },
        },
        (err, stdout, stderr) => {
          const code = err ? (typeof err.code === 'number' ? err.code : -1) : 0;
          resolve({ code, stdout: stdout ?? '', stderr: stderr ?? '', error: err?.message ?? '' });
        },
      );
    });
  }

  async worktrees(base) {
    const out = await this.exec(['worktree', 'list', '--porcelain']).catch(() => '');
    const self = realpath(this.root);
    const list = [];
    for (const [i, block] of out.split('\n\n').entries()) {
      let wt;
      let bare = false;
      for (const line of block.split('\n')) {
        const [key, ...rest] = line.split(' ');
        const value = rest.join(' ');
        if (key === 'worktree') {
          wt = {
            path: value,
            name: path.basename(value),
            main: i === 0,
            current: realpath(value) === self,
            locked: false,
            prunable: false,
            dirty: 0,
            ahead: 0,
            behind: 0,
          };
        } else if (!wt) {
          continue;
        } else if (key === 'HEAD') {
          wt.hash = value;
        } else if (key === 'branch') {
          wt.branch = value.replace(/^refs\/heads\//, '');
        } else if (key === 'locked') {
          wt.locked = true;
        } else if (key === 'prunable') {
          wt.prunable = true;
        } else if (key === 'bare') {
          bare = true;
        }
      }
      if (wt && !bare) list.push(wt);
    }
    for (const wt of list) {
      if (!wt.main && list.some((o) => o !== wt && path.basename(o.path) === path.basename(wt.path))) {
        wt.name = path.basename(path.dirname(wt.path));
      }
    }
    await Promise.all(
      list.map(async (wt) => {
        if (!wt.prunable && !wt.current) {
          const status = await this.exec(['-C', wt.path, 'status', '--porcelain', '--untracked-files=normal']).catch(() => '');
          wt.dirty = status.split('\n').filter(Boolean).length;
        }
        if (base && wt.hash && wt.hash !== base) {
          const counts = await this.exec(['rev-list', '--left-right', '--count', `${base}...${wt.hash}`]).catch(() => '0\t0');
          const [behind, ahead] = counts.trim().split(/\s+/).map(Number);
          wt.ahead = ahead || 0;
          wt.behind = behind || 0;
        }
      }),
    );
    return list;
  }

  async mergeCheck(ours, theirs) {
    const r = await this.run(['merge-tree', '--write-tree', '--name-only', '--no-messages', ours, theirs]);
    if (r.code !== 0 && r.code !== 1) throw new Error(r.stderr.trim() || r.error);
    const lines = r.stdout.split('\n').filter(Boolean).slice(1);
    return { clean: r.code === 0, conflicts: lines };
  }

  async head() {
    const [hash, branch] = await Promise.all([
      this.exec(['rev-parse', '--verify', '-q', 'HEAD']).then((s) => s.trim(), () => ''),
      this.exec(['symbolic-ref', '-q', '--short', 'HEAD']).then((s) => s.trim(), () => ''),
    ]);
    return { hash: hash || undefined, branch: branch || undefined };
  }

  async remotes() {
    return (await this.exec(['remote'])).split('\n').filter(Boolean);
  }

  async refs(remotes, currentBranch) {
    const raw = await this.exec([
      'for-each-ref',
      '--sort=-creatordate',
      '--format=%(refname)%1f%(objectname)%1f%(*objectname)%1f%(upstream:short)%1f%(upstream:track,nobracket)',
      'refs/heads',
      'refs/remotes',
      'refs/tags',
    ]);
    const branches = [];
    const remoteBranches = [];
    const tags = [];
    const remotesLongestFirst = [...remotes].sort((a, b) => b.length - a.length);
    for (const line of raw.split('\n')) {
      if (!line) continue;
      const [ref, object, peeled, upstream, track] = line.split(SEP);
      const hash = peeled || object;
      if (ref.startsWith('refs/heads/')) {
        const name = ref.slice('refs/heads/'.length);
        branches.push({
          name,
          hash,
          upstream: upstream || undefined,
          ahead: Number(/ahead (\d+)/.exec(track)?.[1] ?? 0),
          behind: Number(/behind (\d+)/.exec(track)?.[1] ?? 0),
          gone: track === 'gone',
          current: name === currentBranch,
        });
      } else if (ref.startsWith('refs/remotes/')) {
        const name = ref.slice('refs/remotes/'.length);
        const remote = remotesLongestFirst.find((r) => name.startsWith(`${r}/`)) ?? name.split('/')[0];
        const short = name.slice(remote.length + 1);
        if (short === 'HEAD') continue;
        remoteBranches.push({ name, remote, short, hash });
      } else if (ref.startsWith('refs/tags/')) {
        tags.push({ name: ref.slice('refs/tags/'.length), hash });
      }
    }
    branches.sort(byName);
    remoteBranches.sort(byName);
    return { branches, remoteBranches, tags, raw };
  }

  async stashes() {
    const out = await this.exec(['stash', 'list', '--format=%H%x1f%gd%x1f%ct%x1f%gs']).catch(() => '');
    return out
      .split('\n')
      .filter(Boolean)
      .map((line) => {
        const [hash, selector, date, message] = line.split(SEP);
        return { hash, selector, date: Number(date), message };
      });
  }

  async log(revs, max, order, paths = []) {
    const out = await this.exec([
      '-c',
      'log.showSignature=false',
      'log',
      `--${order}-order`,
      `--max-count=${max + 1}`,
      '--no-color',
      '--format=%H%x1f%P%x1f%an%x1f%ae%x1f%at%x1f%s%x1e',
      ...(paths.length ? ['--parents'] : []),
      ...revs,
      '--',
      ...paths,
    ]);
    const commits = [];
    for (const record of out.split(REC)) {
      const text = record.replace(/^\n/, '');
      if (!text) continue;
      const [hash, parents, author, email, date, subject] = text.split(SEP);
      commits.push({
        hash,
        parents: parents ? parents.split(' ') : [],
        author,
        email,
        date: Number(date),
        subject,
      });
    }
    const hasMore = commits.length > max;
    if (hasMore) commits.length = max;
    return { commits, hasMore };
  }

  async status() {
    const parts = (await this.exec(['status', '--porcelain=v1', '-z', '--untracked-files=all'])).split('\0');
    const entries = [];
    for (let i = 0; i < parts.length; i++) {
      const p = parts[i];
      if (p.length < 4) continue;
      const entry = { x: p[0], y: p[1], path: p.slice(3) };
      if (entry.x === 'R' || entry.x === 'C') entry.oldPath = parts[++i];
      entries.push(entry);
    }
    return entries;
  }

  async commit(hash) {
    const cached = this.commits.get(hash);
    if (cached) return cached;
    const out = await this.exec([
      '-c',
      'log.showSignature=false',
      'show',
      '-s',
      '--no-color',
      '--format=%H%x1f%P%x1f%an%x1f%ae%x1f%at%x1f%cn%x1f%ce%x1f%ct%x1f%B',
      hash,
    ]);
    const [full, parentList, author, email, date, committer, committerEmail, commitDate, ...message] = out.split(SEP);
    const parents = parentList ? parentList.split(' ') : [];
    const [cmd, revs] = parents.length
      ? [['diff'], [parents[0], full]]
      : [['diff-tree', '--root', '--no-commit-id', '-r'], [full]];
    const [files, stats] = await Promise.all([this.nameStatus(cmd, revs), this.numstat(cmd, revs)]);
    const details = {
      kind: 'commit',
      hash: full,
      parents,
      author,
      email,
      date: Number(date),
      committer,
      committerEmail,
      commitDate: Number(commitDate),
      message: message.join(SEP).trimEnd(),
      files: files.map((f) => ({ ...f, ...stats.get(f.path) })),
    };
    if (this.commits.size > 500) this.commits.clear();
    this.commits.set(hash, details);
    return details;
  }

  async uncommitted() {
    const [entries, stagedStats, unstagedStats] = await Promise.all([
      this.status(),
      this.numstat(['diff', '--cached'], []).catch(() => new Map()),
      this.numstat(['diff'], []),
    ]);
    const details = { kind: 'uncommitted', hash: UNCOMMITTED, conflicted: [], staged: [], unstaged: [] };
    for (const e of entries) {
      if (e.x === 'U' || e.y === 'U' || (e.x === 'A' && e.y === 'A') || (e.x === 'D' && e.y === 'D')) {
        details.conflicted.push({ status: 'C', path: e.path });
      } else if (e.x === '?') {
        details.unstaged.push({ status: '?', path: e.path });
      } else {
        if (e.x !== ' ') details.staged.push({ status: e.x, path: e.path, oldPath: e.oldPath, ...stagedStats.get(e.path) });
        if (e.y !== ' ') details.unstaged.push({ status: e.y, path: e.path, ...unstagedStats.get(e.path) });
      }
    }
    return details;
  }

  show(ref, rel) {
    return this.exec(['show', `${ref}:${rel}`]);
  }

  async nameStatus(cmd, revs) {
    const t = (await this.exec([...cmd, '--name-status', '-z', '-M', '--no-color', ...revs])).split('\0');
    const files = [];
    for (let i = 0; i < t.length; i++) {
      const status = t[i]?.[0];
      if (!status) continue;
      if (status === 'R' || status === 'C') {
        const oldPath = t[++i];
        files.push({ status, oldPath, path: t[++i] });
      } else {
        files.push({ status, path: t[++i] });
      }
    }
    return files;
  }

  async numstat(cmd, revs) {
    const t = (await this.exec([...cmd, '--numstat', '-z', '-M', '--no-color', ...revs])).split('\0');
    const stats = new Map();
    for (let i = 0; i < t.length; i++) {
      const m = /^(-|\d+)\t(-|\d+)\t([\s\S]*)$/.exec(t[i]);
      if (!m) continue;
      let file = m[3];
      if (!file) {
        i++;
        file = t[++i];
      }
      const binary = m[1] === '-';
      stats.set(file, binary ? { binary } : { binary, additions: Number(m[1]), deletions: Number(m[2]) });
    }
    return stats;
  }
}
