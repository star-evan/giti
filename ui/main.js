import {
  App,
  applyDocumentTheme,
  applyHostStyleVariables,
} from '@modelcontextprotocol/ext-apps';
import { z } from 'zod';
import {
  esc,
  promptConfirm,
  promptInput,
  promptQuickPick,
  showContextMenu,
} from './dialogs.js';
import {
  closeDiffView,
  initDiffView,
  showDiff,
  showDiffLoading,
  showFileViewer,
} from './diffView.js';
import { createInsightController } from './insightView.js';

const UNCOMMITTED = '*';
const ROW_H = 24;
const LANE_W = 16;
const PAD = 8;
const BUILTIN_COLORS = 10;
const PAGE_SIZE = 500;

const app = new App({ name: 'Giti', version: '1.1.0' }, {});

function syncTheme(ctx) {
  if (!ctx) return;
  if (ctx.theme) {
    applyDocumentTheme(ctx.theme);
    document.body.classList.toggle('vscode-light', ctx.theme === 'light');
    document.body.classList.toggle('vscode-dark', ctx.theme !== 'light');
  }
  if (ctx.styles?.variables) {
    applyHostStyleVariables(ctx.styles.variables);
  }
}

async function callTool(name, args = {}) {
  const res = await app.callServerTool({ name, arguments: args });
  if (res?.isError) {
    const msg = res.structuredContent?.error || res.content?.[0]?.text || 'Operation failed';
    throw new Error(msg);
  }
  return res?.structuredContent ?? {};
}

async function tryOpenNativeFile(absPath) {
  if (!absPath) return false;
  try {
    const uri = `file://${encodeURI(absPath)}`;
    const res = await app.request(
      {
        method: 'com.google.antigravity/toggle-aux-pane',
        params: { tabType: 'fileView', uri },
      },
      z.object({ isError: z.boolean().optional() }).passthrough(),
    );
    return !res?.isError;
  } catch {
    return false;
  }
}

function copyText(text) {
  if (!text) return;
  if (navigator.clipboard?.writeText) {
    navigator.clipboard.writeText(text).catch(() => fallbackCopy(text));
  } else {
    fallbackCopy(text);
  }
  showToast('Copied to clipboard.');
}

function fallbackCopy(text) {
  const ta = document.createElement('textarea');
  ta.value = text;
  ta.style.position = 'fixed';
  ta.style.opacity = '0';
  document.body.appendChild(ta);
  ta.select();
  try {
    document.execCommand('copy');
  } catch {}
  document.body.removeChild(ta);
}

// ---------- UI State ----------

const ui = {
  root: undefined,
  graphW: undefined,
  dateW: 132,
  authorW: 150,
  hashW: 88,
  sidebarW: 230,
  detailsH: 280,
  infoW: 420,
  sidebar: true,
  tree: false,
  collapsed: [],
  panes: {},
};
let collapsed = new Set(ui.collapsed);
let saveTimer;
function save() {
  ui.collapsed = [...collapsed];
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    callTool('giti_state', { action: 'set', state: { ui } }).catch(() => {});
  }, 300);
}

const $ = (id) => document.getElementById(id);
const repoSelect = $('repo');
const scopeSelect = $('scope');
const remotesButton = $('remotes');
const searchInput = $('search');
const searchCount = $('searchCount');
const progress = $('progress');
const sidebar = $('sidebar');
const header = $('header');
const scroller = $('scroller');
const spacer = $('spacer');
const rowsEl = $('rows');
const emptyEl = $('empty');
const detailsEl = $('details');
const toast = $('toast');
const graphSvg = $('graph');

let currentRoot = '';
let currentScope = 'all';
let currentShowRemotes = true;
let currentMaxCount = PAGE_SIZE;
let currentFile = undefined;
let loadSeq = 0;

let data = undefined;
let rows = [];
let index = new Map();
let selected = undefined;
let details = undefined;
let query = '';
let matches = [];
let matchSet = new Set();
let matchPos = -1;
let loadingMore = false;
let renderedRange = '';
let fileTargets = [];
const collapsedDirs = new Set();

// ---------- Helpers ----------

const ctx = (o) => `data-vscode-context="${esc(JSON.stringify(o))}"`;
let paletteSize = BUILTIN_COLORS;
let laneColors = new Map();
const paletteColor = (n) => `var(--g${n % paletteSize})`;
const color = (n) => laneColors.get(n) ?? paletteColor(n);
const short = (hash = '') => hash.slice(0, 7);
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

function hl(text) {
  if (!query) return esc(text);
  const lower = text.toLowerCase();
  const q = query.toLowerCase();
  let out = '';
  let i = 0;
  for (let j = lower.indexOf(q); j >= 0; j = lower.indexOf(q, i)) {
    out += `${esc(text.slice(i, j))}<mark>${esc(text.slice(j, j + q.length))}</mark>`;
    i = j + q.length;
  }
  return out + esc(text.slice(i));
}

const pad2 = (n) => String(n).padStart(2, '0');
function absoluteDate(t) {
  const d = new Date(t * 1000);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}
const rtf = new Intl.RelativeTimeFormat('en', { numeric: 'auto' });
function relativeDate(t) {
  const s = t - Date.now() / 1000;
  const units = [
    ['year', 31536000],
    ['month', 2592000],
    ['week', 604800],
    ['day', 86400],
    ['hour', 3600],
    ['minute', 60],
  ];
  for (const [unit, n] of units) if (Math.abs(s) >= n) return rtf.format(Math.round(s / n), unit);
  return 'just now';
}
const listDate = (t) => (data?.dateFormat === 'relative' ? relativeDate(t) : absoluteDate(t));
const fullDate = (t) => `${new Date(t * 1000).toLocaleString()} (${relativeDate(t)})`;

function avatar(name) {
  const initials =
    String(name || '')
      .split(/[\s._-]+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((w) => [...w][0])
      .join('')
      .toUpperCase() || '?';
  let h = 0;
  for (const ch of String(name || '')) h = (h * 31 + ch.codePointAt(0)) >>> 0;
  return `<span class="av" style="background:${paletteColor(h)}">${esc(initials)}</span>`;
}

let toastTimer;
function showToast(text) {
  toast.textContent = text;
  toast.classList.add('on');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.remove('on'), 3200);
}

// ---------- Layout ----------

function autoGraphWidth() {
  return clamp(PAD * 2 + (data?.lanes ?? 1) * LANE_W, 56, 260);
}
const graphWidth = () => ui.graphW ?? autoGraphWidth();

function applyLayout() {
  const s = document.body.style;
  s.setProperty('--w-graph', `${graphWidth()}px`);
  s.setProperty('--w-date', `${ui.dateW}px`);
  s.setProperty('--w-author', `${ui.authorW}px`);
  s.setProperty('--w-hash', `${ui.hashW}px`);
  s.setProperty('--w-sidebar', `${ui.sidebarW}px`);
  s.setProperty('--h-details', `${ui.detailsH}px`);
  s.setProperty('--w-info', `${ui.infoW}px`);
  document.body.classList.toggle('no-sidebar', !ui.sidebar);
  $('toggleSidebar').classList.toggle('on', ui.sidebar);
  header.style.paddingRight = `${scroller.offsetWidth - scroller.clientWidth}px`;
}

// ---------- Graph Rows ----------

function renderRows(force = false) {
  const top = scroller.scrollTop;
  const height = scroller.clientHeight;
  const start = Math.max(0, Math.floor(top / ROW_H) - 10);
  const end = Math.min(rows.length, Math.ceil((top + height) / ROW_H) + 10);
  const key = `${start}:${end}`;
  if (!force && key === renderedRange) return;
  renderedRange = key;

  spacer.style.height = `${(rows.length + (data?.hasMore ? 1 : 0)) * ROW_H}px`;
  let html = '';
  for (let i = start; i < end; i++) html += rowHtml(rows[i], i);
  if (data?.hasMore && end === rows.length) {
    html += `<div class="row more"><div class="c-desc">Loading more commits…</div></div>`;
  }
  rowsEl.style.top = `${start * ROW_H}px`;
  rowsEl.innerHTML = html;
  drawGraph(start, end);

  if (data?.hasMore && !loadingMore && end >= rows.length - 30) {
    loadingMore = true;
    currentMaxCount += PAGE_SIZE;
    loadGraph();
  }
}

function rowHtml(r, i) {
  const cls = ['row'];
  if (r.hash === selected) cls.push('sel');
  if (query) cls.push(matchSet.has(i) ? 'match' : 'dim');
  if (r.hash === UNCOMMITTED) {
    const n = data?.uncommitted ?? 0;
    return `<div class="${cls.join(' ')} uncommitted" data-i="${i}" ${ctx({ webviewSection: 'uncommitted' })}>
      <div class="c-graph"></div>
      <div class="c-desc"><span class="subject">Uncommitted changes</span><span class="pill">${n} file${n === 1 ? '' : 's'}</span></div>
      <div class="c-date"></div><div class="c-author"></div><div class="c-hash"></div></div>`;
  }
  if (r.parents.length > 1) cls.push('merge');
  return `<div class="${cls.join(' ')}" data-i="${i}" ${ctx({ webviewSection: 'commit', hash: r.hash })}>
    <div class="c-graph"></div>
    <div class="c-desc">${refsHtml(r)}<span class="subject" title="${esc(r.subject)}">${hl(r.subject)}</span></div>
    <div class="c-date" title="${esc(fullDate(r.date))}">${esc(listDate(r.date))}</div>
    <div class="c-author" title="${esc(`${r.author} <${r.email}>`)}">${avatar(r.author)}<span>${hl(r.author)}</span></div>
    <div class="c-hash"><span class="h">${hl(short(r.hash))}</span><button class="icon small copy" data-copy="${r.hash}" title="Copy commit hash"><i class="codicon codicon-copy"></i></button></div></div>`;
}

function refsHtml(r) {
  if (!r.refs?.length) return '';
  const c = color(r.color);
  const locals = new Set(r.refs.filter((x) => x.type === 'branch').map((x) => x.name));
  const tracked = new Map();
  for (const x of r.refs) {
    if (x.type === 'remote' && x.short && locals.has(x.short)) {
      tracked.set(x.short, [...(tracked.get(x.short) ?? []), x]);
    }
  }
  let out = '';
  for (const x of r.refs) {
    const wt = x.worktree
      ? `<span class="wt" title="Checked out in worktree ${esc(x.worktree)}"><i class="codicon codicon-worktree"></i></span>`
      : '';
    if (x.type === 'head' && x.worktree) {
      out += `<span class="ref head worktree" style="--rc:${c}" title="Detached HEAD in worktree ${esc(x.worktree)}"><i class="codicon codicon-worktree"></i><span class="n">${hl(x.name)}</span></span>`;
    } else if (x.type === 'head') {
      out += `<span class="ref head" style="--rc:${c}" title="Detached HEAD"><i class="codicon codicon-target"></i>HEAD</span>`;
    } else if (x.type === 'branch') {
      const remotes = (tracked.get(x.name) ?? [])
        .map(
          (rb) =>
            `<span class="rem" title="${esc(rb.name)}" data-dbl="giti.remote.checkout" ${ctx({ webviewSection: 'remoteBranch', ref: rb.name, remote: rb.remote, branch: rb.short })}><i class="codicon codicon-cloud"></i>${esc(rb.remote)}</span>`,
        )
        .join('');
      out += `<span class="ref branch${x.current ? ' current' : ''}" style="--rc:${c}" title="${esc(x.current ? `${x.name} (current branch)` : x.name)}"${x.current ? '' : ' data-dbl="giti.branch.checkout"'} ${ctx({ webviewSection: 'branch', ref: x.name, current: !!x.current })}><i class="codicon codicon-${x.current ? 'check' : 'git-branch'}"></i><span class="n">${hl(x.name)}</span>${wt}${remotes}</span>`;
    } else if (x.type === 'remote') {
      if (x.short && locals.has(x.short)) continue;
      out += `<span class="ref remote" style="--rc:${c}" title="${esc(x.name)}" data-dbl="giti.remote.checkout" ${ctx({ webviewSection: 'remoteBranch', ref: x.name, remote: x.remote, branch: x.short })}><i class="codicon codicon-cloud"></i><span class="n">${hl(x.name)}</span></span>`;
    } else {
      out += `<span class="ref tag" title="Tag ${esc(x.name)}" ${ctx({ webviewSection: 'tag', ref: x.name })}><i class="codicon codicon-tag"></i><span class="n">${hl(x.name)}</span></span>`;
    }
  }
  return `<span class="refs">${out}</span>`;
}

const laneX = (lane) => PAD + lane * LANE_W + LANE_W / 2;

function drawGraph(start, end) {
  graphSvg.setAttribute('width', String(graphWidth()));
  graphSvg.setAttribute('height', String(Math.max(0, end - start) * ROW_H));
  graphSvg.style.top = `${start * ROW_H}px`;
  const y = (i) => (i - start) * ROW_H + ROW_H / 2;
  let lines = '';
  for (let i = Math.max(0, start - 1); i < end; i++) {
    const y1 = y(i);
    const y2 = y1 + ROW_H;
    for (const s of rows[i].down) {
      const x1 = laneX(s.from);
      const x2 = laneX(s.to);
      const d =
        x1 === x2
          ? `M${x1} ${y1}V${y2}`
          : `M${x1} ${y1}C${x1} ${y1 + ROW_H * 0.62} ${x2} ${y2 - ROW_H * 0.62} ${x2} ${y2}`;
      lines += `<path d="${d}" style="stroke:${color(s.color)}"${s.dashed ? ' stroke-dasharray="3 3"' : ''}/>`;
    }
  }
  let dots = '';
  for (let i = start; i < end; i++) {
    const r = rows[i];
    const cx = laneX(r.lane);
    const cy = y(i);
    const c = color(r.color);
    if (r.hash === UNCOMMITTED) {
      dots += `<circle class="open" cx="${cx}" cy="${cy}" r="4.5" style="stroke:${c}" stroke-dasharray="2.4 2"/>`;
    } else if (r.head) {
      dots += `<circle class="open" cx="${cx}" cy="${cy}" r="6.5" style="stroke:${c}"/><circle cx="${cx}" cy="${cy}" r="3.5" style="fill:${c}"/>`;
    } else if (r.parents.length > 1) {
      dots += `<circle class="open" cx="${cx}" cy="${cy}" r="4" style="stroke:${c}"/>`;
    } else {
      dots += `<circle cx="${cx}" cy="${cy}" r="4.5" style="fill:${c}"/>`;
    }
  }
  graphSvg.innerHTML = `<g class="lines">${lines}</g><g>${dots}</g>`;
}

function select(i, reveal = 'none') {
  const r = rows[i];
  if (!r) return;
  if (reveal !== 'none') scrollToRow(i, reveal === 'center');
  if (selected === r.hash) return renderRows(true);
  selected = r.hash;
  renderRows(true);
  requestDetails(r.hash);
}

function scrollToRow(i, center) {
  const top = i * ROW_H;
  const h = scroller.clientHeight;
  if (center) scroller.scrollTop = top - h / 2 + ROW_H / 2;
  else if (top < scroller.scrollTop) scroller.scrollTop = top;
  else if (top + ROW_H > scroller.scrollTop + h) scroller.scrollTop = top + ROW_H - h;
}

function jumpTo(hash) {
  const i = index.get(hash);
  if (i === undefined) return showToast('This commit is not in the current graph view.');
  select(i, 'center');
  scroller.focus();
}

// ---------- Details ----------

let detailsTimer;
function requestDetails(hash) {
  clearTimeout(detailsTimer);
  renderDetails();
  detailsTimer = setTimeout(async () => {
    try {
      const res = await callTool('giti_details', { root: currentRoot, hash });
      if (res.hash === selected) {
        details = res;
        renderDetails();
      }
    } catch (e) {
      showToast(e?.message || String(e));
    }
  }, 40);
}

function renderDetails() {
  detailsEl.style.display = selected ? '' : 'none';
  $('detailsSash').style.display = selected ? '' : 'none';
  if (!selected) {
    detailsEl.innerHTML = `<div class="empty">Select a commit to see its details and changed files.</div>`;
    return;
  }
  if (!details || details.hash !== selected) {
    detailsEl.classList.add('stale');
    if (!details) detailsEl.innerHTML = `<div class="empty">Loading…</div>`;
    return;
  }
  detailsEl.classList.remove('stale');
  fileTargets = [];
  detailsEl.innerHTML = details.kind === 'commit' ? commitHtml(details) : uncommittedHtml(details);
}

function commitHtml(d) {
  const [subject, ...rest] = d.message.split('\n');
  const body = rest.join('\n').trim();
  const row = rows[index.get(d.hash) ?? -1];
  const stash = data?.stashes.find((s) => s.hash === d.hash);
  const refs = row ? refsHtml(row) : '';
  const focus = data?.file;
  const files = focus
    ? [...d.files].sort(
        (a, b) =>
          Number(b.path === focus || b.path.startsWith(`${focus}/`)) -
          Number(a.path === focus || a.path.startsWith(`${focus}/`)),
      )
    : d.files;
  const parents = d.parents.map((p) => `<a class="mono" data-goto="${p}" title="${p}">${short(p)}</a>`).join(' ');
  const committer =
    d.committer !== d.author || d.committerEmail !== d.email
      ? `<span class="k">Committer</span><span class="v">${esc(d.committer)} <span class="dim">&lt;${esc(d.committerEmail)}&gt;</span>, ${esc(fullDate(d.commitDate))}</span>`
      : '';
  const info = `<div class="info">
    <div class="d-subject">${esc(subject)}</div>
    ${body ? `<div class="d-body">${esc(body)}</div>` : ''}
    <div class="meta">
      ${stash ? `<span class="k">Stash</span><span class="v">${esc(stash.selector)}</span>` : ''}
      <span class="k">Commit</span><span class="v"><span class="mono sel-text">${d.hash}</span><button class="icon small" data-copy="${d.hash}" title="Copy hash"><i class="codicon codicon-copy"></i></button></span>
      ${d.parents.length ? `<span class="k">Parent${d.parents.length > 1 ? 's' : ''}</span><span class="v">${parents}</span>` : ''}
      <span class="k">Author</span><span class="v">${avatar(d.author)}${esc(d.author)} <span class="dim">&lt;${esc(d.email)}&gt;</span></span>
      <span class="k">Date</span><span class="v">${esc(fullDate(d.date))}</span>
      ${committer}
      ${refs ? `<span class="k">Refs</span><span class="v wrap">${refs}</span>` : ''}
    </div>
  </div>`;
  const note =
    d.parents.length > 1 ? `<span class="dim" title="Changes are shown against the first parent">vs ${short(d.parents[0])}</span>` : '';
  return `${info}<div class="sash v" id="infoSash"></div><div class="files">${filesHeader(files, note)}<div class="flist">${fileList(files, 'commit', d.hash)}</div></div>`;
}

function uncommittedHtml(d) {
  const all = [...d.conflicted, ...d.staged, ...d.unstaged];
  const group = (title, files, kind) =>
    files.length ? `<div class="group">${esc(title)}<span class="pill">${files.length}</span></div>${fileList(files, kind, UNCOMMITTED)}` : '';
  const info = `<div class="info">
    <div class="d-subject">Uncommitted changes</div>
    <div class="meta">
      ${d.conflicted.length ? `<span class="k">Conflicts</span><span class="v">${d.conflicted.length}</span>` : ''}
      <span class="k">Staged</span><span class="v">${d.staged.length}</span>
      <span class="k">Unstaged</span><span class="v">${d.unstaged.length}</span>
    </div>
    <div class="actions">
      <button class="btn secondary" data-run="giti.stash"><i class="codicon codicon-archive"></i>Stash…</button>
    </div>
  </div>`;
  const list = all.length
    ? group('Merge Conflicts', d.conflicted, 'unstaged') + group('Staged Changes', d.staged, 'staged') + group('Changes', d.unstaged, 'unstaged')
    : `<div class="empty">The working tree is clean.</div>`;
  return `${info}<div class="sash v" id="infoSash"></div><div class="files">${filesHeader(all, '')}<div class="flist">${list}</div></div>`;
}

function filesHeader(files, note) {
  const add = files.reduce((n, f) => n + (f.additions ?? 0), 0);
  const del = files.reduce((n, f) => n + (f.deletions ?? 0), 0);
  return `<div class="files-h">
    <span>${files.length} file${files.length === 1 ? '' : 's'} changed</span>
    ${add ? `<span class="add">+${add}</span>` : ''}${del ? `<span class="del">−${del}</span>` : ''}
    ${note}
    <span class="spacer"></span>
    <button class="icon small${ui.tree ? '' : ' on'}" data-view="list" title="View as list"><i class="codicon codicon-list-flat"></i></button>
    <button class="icon small${ui.tree ? ' on' : ''}" data-view="tree" title="View as tree"><i class="codicon codicon-list-tree"></i></button>
  </div>`;
}

const STATUS_LABEL = {
  A: 'Added',
  M: 'Modified',
  D: 'Deleted',
  R: 'Renamed',
  C: 'Copied',
  T: 'Type changed',
  '?': 'Untracked',
};

function fileRow(f, kind, hash, depth, showDir) {
  const id = fileTargets.push({ file: f, kind }) - 1;
  const slash = f.path.lastIndexOf('/');
  const name = f.path.slice(slash + 1);
  const dir = slash >= 0 ? f.path.slice(0, slash) : '';
  const conflict = kind === 'unstaged' && f.status === 'C';
  const status = f.status === '?' ? 'U' : conflict ? '!' : f.status;
  const label = conflict ? 'Conflict' : STATUS_LABEL[f.status] ?? f.status;
  const stat = f.binary
    ? '<span class="dim">binary</span>'
    : `${f.additions ? `<span class="add">+${f.additions}</span>` : ''}${f.deletions ? `<span class="del">−${f.deletions}</span>` : ''}`;
  return `<div class="file" data-f="${id}" style="padding-left:${10 + depth * 14}px" title="${esc(`${label}: ${f.oldPath ? `${f.oldPath} → ` : ''}${f.path}`)}" ${ctx({ webviewSection: 'file', kind, hash, path: f.path, oldPath: f.oldPath, status: f.status })}>
    <span class="st st-${conflict ? 'X' : f.status === '?' ? 'U' : f.status}">${status}</span>
    <span class="fname${f.status === 'D' ? ' deleted' : ''}">${esc(name)}</span>
    ${showDir && dir ? `<span class="fdir">${esc(dir)}</span>` : ''}
    ${f.oldPath ? `<span class="fdir">← ${esc(f.oldPath)}</span>` : ''}
    <span class="stat">${stat}</span></div>`;
}

function fileList(files, kind, hash) {
  if (!ui.tree) return files.map((f) => fileRow(f, kind, hash, 0, true)).join('');
  const root = { dirs: new Map(), files: [] };
  for (const f of files) {
    const parts = f.path.split('/');
    let node = root;
    for (const part of parts.slice(0, -1)) {
      let next = node.dirs.get(part);
      if (!next) node.dirs.set(part, (next = { dirs: new Map(), files: [] }));
      node = next;
    }
    node.files.push(f);
  }
  const render = (node, prefix, depth) => {
    let out = '';
    for (const [name, child] of [...node.dirs].sort(([a], [b]) => a.localeCompare(b))) {
      let label = name;
      let n = child;
      while (n.files.length === 0 && n.dirs.size === 1) {
        const [childName, grandChild] = [...n.dirs][0];
        label += `/${childName}`;
        n = grandChild;
      }
      const key = `${kind}:${prefix}${label}`;
      const closed = collapsedDirs.has(key);
      out += `<div class="file dir" data-dir="${esc(key)}" style="padding-left:${10 + depth * 14}px"><i class="codicon codicon-chevron-${closed ? 'right' : 'down'}"></i><i class="codicon codicon-folder"></i><span class="fname">${esc(label)}</span></div>`;
      if (!closed) out += render(n, `${prefix}${label}/`, depth + 1);
    }
    for (const f of [...node.files].sort((a, b) => a.path.localeCompare(b.path))) out += fileRow(f, kind, hash, depth, false);
    return out;
  };
  return render(root, '', 0);
}

// ---------- Sidebar ----------

const indent = (depth) => 4 + depth * 12;

function tree(items, key, depth) {
  const folders = new Map();
  let leaves = '';
  for (const it of items) {
    const k = it.path.indexOf('/');
    if (k < 0) {
      leaves += it.html(it.path, depth);
    } else {
      const name = it.path.slice(0, k);
      folders.set(name, [...(folders.get(name) ?? []), { path: it.path.slice(k + 1), html: it.html }]);
    }
  }
  let out = '';
  for (const [name, list] of folders) {
    out += folder(`${key}/${name}`, name, depth, 'folder', () => tree(list, `${key}/${name}`, depth + 1));
  }
  return out + leaves;
}

function folder(key, label, depth, icon, inner) {
  const closed = collapsed.has(key);
  return `<div class="item folder" data-fold="${esc(key)}" style="padding-left:${indent(depth)}px"><i class="codicon codicon-chevron-${closed ? 'right' : 'down'}"></i><i class="codicon codicon-${icon}"></i><span class="name">${esc(label)}</span></div>${closed ? '' : inner()}`;
}

function section(key, title, count, inner) {
  const closed = collapsed.has(`s/${key}`);
  return `<div class="sec${closed ? ' closed' : ''}" data-sec="${key}"${closed ? '' : ` style="flex-grow:${ui.panes[key] ?? 1}"`}><div class="sec-h" data-fold="s/${key}"><i class="codicon codicon-chevron-${closed ? 'right' : 'down'}"></i><span>${title}</span><span class="cnt">${count}</span></div>${
    closed ? '' : `<div class="sec-b">${count ? inner() : '<div class="none">None</div>'}</div>`
  }</div>`;
}

const leafStyle = (depth) => `style="padding-left:${indent(depth) + 16}px"`;

function branchItem(b, label, depth) {
  let track = '';
  if (b.ahead) track += `<span title="${b.ahead} commit${b.ahead > 1 ? 's' : ''} ahead of ${esc(b.upstream ?? '')}">${b.ahead}<i class="codicon codicon-arrow-small-up"></i></span>`;
  if (b.behind) track += `<span title="${b.behind} commit${b.behind > 1 ? 's' : ''} behind ${esc(b.upstream ?? '')}">${b.behind}<i class="codicon codicon-arrow-small-down"></i></span>`;
  if (b.gone) track += `<span title="Upstream branch is gone">gone</span>`;
  return `<div class="item${b.current ? ' current' : ''}${b.hash === selected ? ' sel' : ''}" data-hash="${b.hash}" ${leafStyle(depth)} title="${esc(b.upstream ? `${b.name} → ${b.upstream}` : b.name)}"${b.current ? '' : ' data-dbl="giti.branch.checkout"'} ${ctx({ webviewSection: 'branch', ref: b.name, current: b.current })}>
    <i class="codicon codicon-${b.current ? 'check' : 'git-branch'}"></i><span class="name">${esc(label)}</span>${track ? `<span class="track">${track}</span>` : ''}</div>`;
}

function remoteItem(rb, label, depth) {
  return `<div class="item${rb.hash === selected ? ' sel' : ''}" data-hash="${rb.hash}" ${leafStyle(depth)} title="${esc(rb.name)}" data-dbl="giti.remote.checkout" ${ctx({ webviewSection: 'remoteBranch', ref: rb.name, remote: rb.remote, branch: rb.short })}>
    <i class="codicon codicon-git-branch"></i><span class="name">${esc(label)}</span></div>`;
}

function worktreeItem(w, prefix) {
  let track = '';
  if (w.ahead) track += `<span title="${w.ahead} commit${w.ahead > 1 ? 's' : ''} ahead of HEAD">+${w.ahead}</span>`;
  if (w.behind) track += `<span title="${w.behind} commit${w.behind > 1 ? 's' : ''} behind HEAD">−${w.behind}</span>`;
  const dirty = w.current ? data?.uncommitted ?? 0 : w.dirty;
  if (dirty) track += `<span class="dirty" title="${dirty} uncommitted file${dirty > 1 ? 's' : ''}"><i class="codicon codicon-circle-filled"></i>${dirty}</span>`;
  if (w.prunable) track += `<span title="The worktree folder is missing">missing</span>`;
  else if (w.locked) track += `<i class="codicon codicon-lock" title="Locked"></i>`;
  const name = !w.main && prefix && w.name.startsWith(prefix) && w.name.length > prefix.length ? w.name.slice(prefix.length) : w.name;
  const ref = w.branch ?? (w.hash ? short(w.hash) : '');
  const label = name.endsWith(ref.replace(/[\\/]/g, '-')) ? '' : ref;
  const tip = [w.path, w.branch ? `Branch ${w.branch}` : w.hash ? `Detached at ${short(w.hash)}` : '', w.main ? 'Main worktree' : '', w.current ? 'Shown in this graph' : '']
    .filter(Boolean)
    .join('\n');
  const c = { webviewSection: 'worktree', worktree: w.path, name: w.name, hash: w.hash, branch: w.branch, ref: w.branch, dirty: w.dirty, current: w.current, main: w.main, prunable: w.prunable };
  return `<div class="item worktree${w.current ? ' current' : ''}${w.hash && w.hash === selected ? ' sel' : ''}"${w.hash ? ` data-hash="${w.hash}"` : ''} ${leafStyle(0)} title="${esc(tip)}" ${ctx(c)}>
    <i class="codicon codicon-${w.current ? 'check' : 'worktree'}"></i><span class="name">${esc(name)}</span><span class="sub">${esc(label)}</span>${track ? `<span class="track">${track}</span>` : ''}</div>`;
}

function renderSidebar() {
  if (!data) return;
  const d = data;
  const byRemote = new Map();
  for (const rb of d.remoteBranches) byRemote.set(rb.remote, [...(byRemote.get(rb.remote) ?? []), rb]);

  const sections = [
    section('worktrees', 'Worktrees', d.worktrees.length, () =>
      d.worktrees.map((w) => worktreeItem(w, `${d.worktrees.find((x) => x.main)?.name ?? ''}-`)).join(''),
    ),
    section('branches', 'Branches', d.branches.length, () =>
      tree(
        d.branches.map((b) => ({ path: b.name, html: (label, depth) => branchItem(b, label, depth) })),
        'b',
        0,
      ),
    ),
    section('remotes', 'Remotes', byRemote.size, () =>
      [...byRemote]
        .map(([remote, list]) =>
          folder(`r/${remote}`, remote, 0, 'cloud', () =>
            tree(
              list.map((rb) => ({ path: rb.short, html: (label, depth) => remoteItem(rb, label, depth) })),
              `r/${remote}`,
              1,
            ),
          ),
        )
        .join(''),
    ),
    section('tags', 'Tags', d.tags.length, () =>
      d.tags
        .map(
          (t) =>
            `<div class="item${t.hash === selected ? ' sel' : ''}" data-hash="${t.hash}" ${leafStyle(0)} title="${esc(t.name)}" ${ctx({ webviewSection: 'tag', ref: t.name })}><i class="codicon codicon-tag"></i><span class="name">${esc(t.name)}</span></div>`,
        )
        .join(''),
    ),
    section('stashes', 'Stashes', d.stashes.length, () =>
      d.stashes
        .map(
          (s) =>
            `<div class="item${s.hash === selected ? ' sel' : ''}" data-stash="${s.hash}" ${leafStyle(0)} title="${esc(`${s.selector}: ${s.message}\n${fullDate(s.date)}`)}" ${ctx({ webviewSection: 'stash', ref: s.selector })}><i class="codicon codicon-archive"></i><span class="name">${esc(s.message)}</span><span class="track">${esc(relativeDate(s.date))}</span></div>`,
        )
        .join(''),
    ),
  ];
  const open = sections.map((html) => !html.startsWith('<div class="sec closed"'));
  const scroll = new Map([...sidebar.querySelectorAll('.sec')].map((el) => [el.dataset.sec, el.querySelector('.sec-b')?.scrollTop ?? 0]));
  sidebar.innerHTML = sections
    .map((html, i) => {
      if (!i) return html;
      const usable = open.slice(0, i).includes(true) && open.slice(i).includes(true);
      return `<div class="sash h pane-sash${usable ? '' : ' off'}" data-i="${i}"></div>${html}`;
    })
    .join('');
  for (const el of sidebar.querySelectorAll('.sec')) {
    const b = el.querySelector('.sec-b');
    if (b) b.scrollTop = scroll.get(el.dataset.sec) ?? 0;
  }
}

sidebar.addEventListener('mousedown', (e) => {
  const sash = e.target.closest('.pane-sash:not(.off)');
  if (!sash) return;
  e.preventDefault();
  const secs = [...sidebar.querySelectorAll('.sec')];
  const i = Number(sash.dataset.i);
  const isOpen = (el) => !el.classList.contains('closed');
  const above = secs.slice(0, i).reverse().find(isOpen);
  const below = secs.slice(i).find(isOpen);
  if (!above || !below) return;
  const heights = new Map(secs.filter(isOpen).map((el) => [el, el.offsetHeight]));
  for (const [el, h] of heights) {
    ui.panes[el.dataset.sec] = h;
    el.style.flexGrow = String(h);
  }
  const a0 = heights.get(above);
  const b0 = heights.get(below);
  const y0 = e.clientY;
  const MIN = 48;
  sash.classList.add('active');
  document.body.classList.add('resizing-y');
  const move = (ev) => {
    const d = clamp(ev.clientY - y0, Math.min(0, MIN - a0), Math.max(0, b0 - MIN));
    ui.panes[above.dataset.sec] = a0 + d;
    ui.panes[below.dataset.sec] = b0 - d;
    above.style.flexGrow = String(a0 + d);
    below.style.flexGrow = String(b0 - d);
  };
  const up = () => {
    sash.classList.remove('active');
    document.body.classList.remove('resizing-y');
    window.removeEventListener('mousemove', move);
    window.removeEventListener('mouseup', up);
    save();
  };
  window.addEventListener('mousemove', move);
  window.addEventListener('mouseup', up);
});

// ---------- Toolbar & Search ----------

function renderToolbar() {
  if (!data) return;
  const d = data;
  repoSelect.innerHTML = d.repos.map((r) => `<option value="${esc(r.root)}" title="${esc(r.root)}">${esc(r.name)}</option>`).join('');
  repoSelect.value = d.root;
  repoSelect.classList.toggle('hidden', d.repos.length < 1);
  const branchOptions = d.branches.map((b) => `<option value="${esc(`branch:${b.name}`)}">${esc(b.name)}</option>`).join('');
  scopeSelect.innerHTML = `<option value="all">All Branches</option><option value="head">Current Branch</option>${branchOptions ? `<optgroup label="Branch">${branchOptions}</optgroup>` : ''}`;
  scopeSelect.value = d.scope;
  remotesButton.classList.toggle('on', d.showRemotes);
  remotesButton.toggleAttribute('disabled', d.scope !== 'all');
  const chip = $('fileFilter');
  chip.classList.toggle('hidden', !d.file);
  chip.innerHTML = d.file
    ? `<i class="codicon codicon-history"></i><span class="n" title="${esc(d.file)}">${esc(d.file)}</span><button class="icon small" id="clearFile" title="Show the full graph"><i class="codicon codicon-close"></i></button>`
    : '';
}

function computeMatches() {
  matches = [];
  matchSet = new Set();
  const q = query.toLowerCase();
  if (q) {
    rows.forEach((r, i) => {
      if (r.hash === UNCOMMITTED) return;
      if (
        r.subject.toLowerCase().includes(q) ||
        r.author.toLowerCase().includes(q) ||
        r.email.toLowerCase().includes(q) ||
        r.hash.startsWith(q) ||
        r.refs.some((x) => x.name.toLowerCase().includes(q))
      ) {
        matches.push(i);
        matchSet.add(i);
      }
    });
  }
  const current = selected === undefined ? -1 : index.get(selected) ?? -1;
  matchPos = matches.indexOf(current);
  updateSearchCount();
}

function updateSearchCount() {
  searchCount.textContent = !query ? '' : matches.length ? `${matchPos >= 0 ? matchPos + 1 : '–'}/${matches.length}` : 'No results';
  document.body.classList.toggle('searching', !!query);
}

function step(dir) {
  if (!matches.length) return;
  if (matchPos < 0) {
    const current = selected === undefined ? -1 : index.get(selected) ?? -1;
    const next = dir > 0 ? matches.findIndex((m) => m > current) : matches.length - 1 - [...matches].reverse().findIndex((m) => m < current);
    matchPos = next >= 0 && next < matches.length ? next : dir > 0 ? 0 : matches.length - 1;
  } else {
    matchPos = (matchPos + dir + matches.length) % matches.length;
  }
  select(matches[matchPos], 'center');
  updateSearchCount();
}

// ---------- Data Loading ----------

function applyColors(d) {
  const style = document.body.style;
  for (let i = 0; i < Math.max(paletteSize, BUILTIN_COLORS); i++) style.removeProperty(`--g${i}`);
  const palette = (d.colors?.palette || []).filter((c) => typeof c === 'string' && c.trim());
  palette.forEach((c, i) => style.setProperty(`--g${i}`, c.trim()));
  paletteSize = palette.length || BUILTIN_COLORS;
  if (d.colors?.tag) style.setProperty('--tag', d.colors.tag);
  else style.removeProperty('--tag');
  laneColors = new Map();
}

function setData(d) {
  const repoChanged = data !== undefined && data.root !== d.root;
  data = d;
  currentRoot = d.root;
  rows = d.rows || [];
  applyColors(d);
  index = new Map(rows.map((r, i) => [r.hash, i]));
  loadingMore = false;
  ui.root = d.root;
  if (repoChanged) {
    selected = undefined;
    details = undefined;
    scroller.scrollTop = 0;
  }
  if (selected && !index.has(selected) && !d.stashes.some((s) => s.hash === selected)) {
    selected = undefined;
    details = undefined;
  }
  emptyEl.classList.toggle('hidden', rows.length > 0);
  emptyEl.textContent = d.empty ? 'No Git repository found. Click "+" to open a local repository.' : 'No commits yet.';
  renderToolbar();
  renderSidebar();
  applyLayout();
  computeMatches();
  renderRows(true);
  if (selected === UNCOMMITTED) requestDetails(selected);
  else renderDetails();
}

async function loadGraph() {
  const seq = ++loadSeq;
  progress.classList.add('on');
  try {
    const res = await callTool('giti_graph', {
      root: currentRoot || undefined,
      scope: currentScope,
      maxCount: currentMaxCount,
      showRemotes: currentShowRemotes,
      file: currentFile,
    });
    if (seq !== loadSeq) return;
    setData(res);
  } catch (e) {
    if (seq === loadSeq) {
      loadingMore = false;
      showToast(e?.message || String(e));
    }
  } finally {
    if (seq === loadSeq) progress.classList.remove('on');
  }
}

// ---------- Diff & File Opening ----------

async function openFileDiff(kind, hash, file) {
  const repoRoot = data?.root || currentRoot;
  showDiffLoading(file.path.split('/').pop(), file.path);
  try {
    const diff = await callTool('giti_diff', { root: repoRoot, kind, hash, file });
    showDiff(diff);
  } catch (e) {
    closeDiffView();
    showToast(e?.message || String(e));
  }
}

async function openFileOrRevision(relPath, ref) {
  const repoRoot = data?.root || currentRoot;
  try {
    const info = await callTool('giti_read_file', {
      root: repoRoot,
      relPath,
      ref: ref || undefined,
      materialize: Boolean(ref),
    });
    if (info.absPath) {
      const opened = await tryOpenNativeFile(info.absPath);
      if (opened) return;
    }
    showFileViewer(info);
  } catch (e) {
    showToast(e?.message || String(e));
  }
}

initDiffView({
  openNativeFile: async (absPath) => {
    const ok = await tryOpenNativeFile(absPath);
    if (!ok) showToast('Native side-pane file view is only available when Giti is opened in the side pane.');
  },
});

const insight = createInsightController({
  fetchInsight: (params) => callTool('giti_insight', params),
  onJumpCommit: (hash) => jumpTo(hash),
  showToast,
});

// ---------- Command Execution ----------

async function pickRemote() {
  const res = await callTool('giti_command', { root: currentRoot, command: 'listRemotes' });
  const remotes = res.remotes || [];
  if (!remotes.length) throw new Error('This repository has no remotes.');
  if (remotes.length === 1) return remotes[0];
  const pick = await promptQuickPick(
    'Select a remote',
    remotes.map((r) => ({ label: r, value: r })),
  );
  return pick?.value;
}

async function runAction(command, c = {}) {
  const repoRoot = data?.root || currentRoot;
  let executedGitCmd = false;
  try {
    if (command === 'giti.commit.copyHash') return copyText(c.hash);
    if (command === 'giti.commit.copyMessage') {
      const d = await callTool('giti_details', { root: repoRoot, hash: c.hash });
      return copyText(d.message);
    }
    if (command === 'giti.ref.copyName') return copyText(c.ref);
    if (command === 'giti.file.copyPath') return copyText(c.path);
    if (command === 'giti.worktree.copyPath') return copyText(c.worktree);
    if (command === 'giti.file.diff') {
      return openFileDiff(c.kind, c.hash, { status: c.status, path: c.path, oldPath: c.oldPath });
    }
    if (command === 'giti.file.open') return openFileOrRevision(c.path);
    if (command === 'giti.file.openRevision') return openFileOrRevision(c.path, c.hash);
    if (command === 'giti.file.history') {
      currentFile = c.path;
      currentMaxCount = PAGE_SIZE;
      return loadGraph();
    }

    const args = { ...c };
    if (command === 'giti.stash') {
      const message = await promptInput('Stash Changes', 'Stash message (optional). Untracked files are included.');
      if (message === undefined) return;
      args.message = message;
    } else if (command === 'giti.commit.checkout') {
      if (!(await promptConfirm(`Checkout commit ${short(c.hash)}?`, 'HEAD will be detached at this commit.', 'Checkout'))) return;
    } else if (command === 'giti.commit.createBranch') {
      const name = (await promptInput(`Create Branch at ${short(c.hash)}`, 'Branch name'))?.trim();
      if (!name) return;
      const pick = await promptQuickPick(`Create Branch ${name}`, [
        { label: 'Create and Checkout', checkout: true },
        { label: 'Create Only', checkout: false },
      ]);
      if (!pick) return;
      args.name = name;
      args.checkout = pick.checkout;
    } else if (command === 'giti.commit.createTag') {
      const name = (await promptInput(`Create Tag at ${short(c.hash)}`, 'Tag name'))?.trim();
      if (!name) return;
      const message = await promptInput(`Create Tag ${name}`, 'Message (leave empty for a lightweight tag)');
      if (message === undefined) return;
      args.name = name;
      args.message = message;
    } else if (command === 'giti.commit.merge' || command === 'giti.branch.merge') {
      const label = c.ref || short(c.hash);
      const pick = await promptQuickPick(`Merge ${label} into ${data?.head?.branch ?? 'HEAD'}`, [
        { label: 'Merge', description: 'Fast-forward when possible', mode: 'default' },
        { label: 'Merge Commit', description: 'Always create a merge commit (--no-ff)', mode: 'no-ff' },
        { label: 'Squash', description: 'Stage the combined changes without committing (--squash)', mode: 'squash' },
      ]);
      if (!pick) return;
      args.mode = pick.mode;
    } else if (command === 'giti.commit.rebase' || command === 'giti.branch.rebase') {
      const label = c.ref || short(c.hash);
      if (!(await promptConfirm(`Rebase ${data?.head?.branch ?? 'HEAD'} onto ${label}?`, '', 'Rebase'))) return;
    } else if (command === 'giti.commit.cherryPick') {
      if (!(await promptConfirm(`Cherry-pick ${short(c.hash)} onto the current branch?`, '', 'Cherry-pick'))) return;
    } else if (command === 'giti.commit.revert') {
      if (!(await promptConfirm(`Revert ${short(c.hash)}?`, 'A new commit will undo this commit.', 'Revert'))) return;
    } else if (command === 'giti.commit.reset') {
      const target = data?.head?.branch ?? 'HEAD';
      const pick = await promptQuickPick(`Reset ${target} to ${short(c.hash)}`, [
        { label: 'Soft', description: 'Keep all changes staged', mode: '--soft' },
        { label: 'Mixed', description: 'Keep changes in the working tree, unstaged', mode: '--mixed' },
        { label: 'Hard', description: 'Discard all uncommitted changes', mode: '--hard' },
      ]);
      if (!pick) return;
      if (pick.mode === '--hard' && !(await promptConfirm(`Hard reset ${target} to ${short(c.hash)}?`, 'All uncommitted changes will be lost.', 'Reset'))) return;
      args.mode = pick.mode;
    } else if (command === 'giti.branch.rename') {
      const name = (await promptInput(`Rename Branch ${c.ref}`, 'New branch name', c.ref))?.trim();
      if (!name || name === c.ref) return;
      args.name = name;
    } else if (command === 'giti.branch.delete') {
      if (!(await promptConfirm(`Delete branch ${c.ref}?`, '', 'Delete'))) return;
    } else if (command === 'giti.branch.push' || command === 'giti.tag.push') {
      const remote = await pickRemote();
      if (!remote) return;
      args.remote = remote;
    } else if (command === 'giti.remote.delete') {
      if (!(await promptConfirm(`Delete ${c.branch} from ${c.remote}?`, 'The branch will be removed from the remote repository.', 'Delete'))) return;
    } else if (command === 'giti.tag.delete') {
      if (!(await promptConfirm(`Delete tag ${c.ref}?`, 'The tag is deleted locally. Remote tags stay unchanged.', 'Delete'))) return;
    } else if (command === 'giti.stash.drop') {
      if (!(await promptConfirm(`Drop ${c.ref}?`, 'The stashed changes will be deleted.', 'Drop'))) return;
    } else if (command === 'giti.worktree.remove') {
      if (!(await promptConfirm(`Remove worktree ${c.name}?`, `The folder ${c.worktree} is deleted. Its branch is kept.`, 'Remove'))) return;
    } else if (command === 'giti.commit.createWorktree' || command === 'giti.branch.createWorktree') {
      let newBranch;
      if (command === 'giti.commit.createWorktree') {
        newBranch = (await promptInput(`Create Worktree at ${short(c.hash)}`, 'New branch name (leave empty for detached HEAD)'))?.trim();
        if (newBranch === undefined) return;
      } else {
        args.existingBranch = c.ref;
      }
      const slug = (c.ref || newBranch || short(c.hash)).replace(/[\\/]/g, '-');
      const base = currentRoot.split('/').slice(0, -1).join('/');
      const repoName = currentRoot.split('/').pop();
      const dir = (await promptInput('Create Worktree', 'Worktree folder', `${base}/${repoName}-${slug}`))?.trim();
      if (!dir) return;
      args.newBranch = newBranch;
      args.dir = dir;
    }

    progress.classList.add('on');
    executedGitCmd = true;
    const res = await callTool('giti_command', { root: repoRoot, command, args });
    if (res.message) showToast(res.message);
    await loadGraph();
  } catch (e) {
    const msg = e?.message || String(e);
    if (command === 'giti.branch.delete' && !c.force) {
      if (await promptConfirm(`Branch ${c.ref} could not be deleted. Force delete it?`, msg, 'Force Delete')) {
        return runAction(command, { ...c, force: true });
      }
    } else if (command === 'giti.worktree.remove' && !c.force) {
      if (await promptConfirm(`Worktree ${c.name} could not be removed. Force remove it?`, msg, 'Force Remove')) {
        return runAction(command, { ...c, force: true });
      }
    } else {
      showToast(msg);
      if (executedGitCmd) loadGraph();
    }
  } finally {
    progress.classList.remove('on');
  }
}

// ---------- Context Menu Builder (1:1 from Giti package.json) ----------

function buildContextMenuItems(c) {
  switch (c.webviewSection) {
    case 'commit':
      return [
        { label: 'Checkout…', command: 'giti.commit.checkout' },
        { sep: true },
        { label: 'Create Branch…', command: 'giti.commit.createBranch' },
        { label: 'Create Tag…', command: 'giti.commit.createTag' },
        { label: 'Create Worktree…', command: 'giti.commit.createWorktree' },
        { sep: true },
        { label: 'Merge into Current Branch…', command: 'giti.commit.merge' },
        { label: 'Rebase Current Branch onto This…', command: 'giti.commit.rebase' },
        { label: 'Cherry-pick…', command: 'giti.commit.cherryPick' },
        { sep: true },
        { label: 'Revert…', command: 'giti.commit.revert' },
        { label: 'Reset Current Branch to This Commit…', command: 'giti.commit.reset' },
        { sep: true },
        { label: 'Copy Commit Hash', command: 'giti.commit.copyHash' },
        { label: 'Copy Commit Message', command: 'giti.commit.copyMessage' },
      ];
    case 'branch': {
      const items = [];
      if (!c.current) {
        items.push({ label: 'Checkout', command: 'giti.branch.checkout' });
        items.push({ label: 'Create Worktree…', command: 'giti.branch.createWorktree' });
        items.push({ sep: true });
        items.push({ label: 'Merge into Current Branch…', command: 'giti.branch.merge' });
        items.push({ label: 'Rebase Current Branch onto This…', command: 'giti.branch.rebase' });
        items.push({ sep: true });
      }
      items.push({ label: 'Push…', command: 'giti.branch.push' });
      items.push({ label: 'Rename…', command: 'giti.branch.rename' });
      if (!c.current) items.push({ label: 'Delete…', command: 'giti.branch.delete' });
      items.push({ sep: true });
      items.push({ label: 'Copy Name', command: 'giti.ref.copyName' });
      return items;
    }
    case 'remoteBranch':
      return [
        { label: 'Checkout', command: 'giti.remote.checkout' },
        { sep: true },
        { label: 'Merge into Current Branch…', command: 'giti.branch.merge' },
        { label: 'Rebase Current Branch onto This…', command: 'giti.branch.rebase' },
        { sep: true },
        { label: 'Delete from Remote…', command: 'giti.remote.delete' },
        { sep: true },
        { label: 'Copy Name', command: 'giti.ref.copyName' },
      ];
    case 'tag':
      return [
        { label: 'Merge into Current Branch…', command: 'giti.branch.merge' },
        { sep: true },
        { label: 'Push Tag…', command: 'giti.tag.push' },
        { label: 'Delete Tag…', command: 'giti.tag.delete' },
        { sep: true },
        { label: 'Copy Name', command: 'giti.ref.copyName' },
      ];
    case 'stash':
      return [
        { label: 'Apply Stash', command: 'giti.stash.apply' },
        { label: 'Pop Stash', command: 'giti.stash.pop' },
        { sep: true },
        { label: 'Drop Stash…', command: 'giti.stash.drop' },
      ];
    case 'uncommitted':
      return [{ label: 'Stash Changes…', command: 'giti.stash' }];
    case 'file': {
      const items = [{ label: 'Open Changes', command: 'giti.file.diff' }];
      if (c.status !== 'D') items.push({ label: 'Open File', command: 'giti.file.open' });
      if (c.kind === 'commit' && c.status !== 'D') {
        items.push({ label: 'Open File at This Revision', command: 'giti.file.openRevision' });
      }
      items.push({ label: 'Show File History', command: 'giti.file.history' });
      items.push({ sep: true });
      items.push({ label: 'Copy Relative Path', command: 'giti.file.copyPath' });
      return items;
    }
    case 'worktree': {
      const items = [];
      if (!c.prunable) {
        items.push({ label: 'Open in Terminal', command: 'giti.worktree.openTerminal' });
        items.push({ label: 'Reveal in Finder', command: 'giti.worktree.reveal' });
      }
      if (!c.current && !c.prunable) {
        items.push({ sep: true });
        items.push({ label: 'Check Merge Conflicts with Current Branch', command: 'giti.worktree.checkConflicts' });
      }
      if (!c.current && c.branch) {
        items.push({ label: 'Merge into Current Branch…', command: 'giti.branch.merge' });
        items.push({ label: 'Rebase Current Branch onto This…', command: 'giti.branch.rebase' });
      }
      if (!c.current && !c.main && !c.prunable) {
        items.push({ sep: true });
        items.push({ label: 'Remove Worktree…', command: 'giti.worktree.remove' });
      }
      if (c.prunable) {
        items.push({ label: 'Prune Missing Worktrees', command: 'giti.worktree.prune' });
      }
      items.push({ sep: true });
      items.push({ label: 'Copy Path', command: 'giti.worktree.copyPath' });
      return items;
    }
    default:
      return [];
  }
}

document.addEventListener('contextmenu', (e) => {
  const target = e.target.closest('[data-vscode-context]');
  if (!target) return;
  let parsed;
  try {
    parsed = JSON.parse(target.dataset.vscodeContext);
  } catch {
    return;
  }
  const items = buildContextMenuItems(parsed);
  if (!items.length) return;
  e.preventDefault();
  showContextMenu(e.clientX, e.clientY, items, (item) => runAction(item.command, parsed));
});

// ---------- Events ----------

scroller.addEventListener('scroll', () => renderRows());
window.addEventListener('resize', () => {
  applyLayout();
  renderRows(true);
});

rowsEl.addEventListener('mousedown', (e) => {
  if (e.button !== 0) return;
  const row = e.target.closest('.row[data-i]');
  if (!row) return;
  const i = Number(row.dataset.i);
  if (e.detail === 1 && selected === rows[i].hash) {
    clearTimeout(detailsTimer);
    selected = undefined;
    details = undefined;
    renderDetails();
    renderRows(true);
    renderSidebar();
  } else {
    select(i);
  }
});

document.addEventListener('dblclick', (e) => {
  const target = e.target.closest('[data-dbl]');
  if (!target) return;
  e.stopPropagation();
  runAction(target.dataset.dbl, JSON.parse(target.dataset.vscodeContext ?? '{}'));
});

scroller.addEventListener('keydown', (e) => {
  if (!rows.length) return;
  const current = selected === undefined ? -1 : index.get(selected) ?? -1;
  const page = Math.max(1, Math.floor(scroller.clientHeight / ROW_H) - 1);
  let next;
  switch (e.key) {
    case 'ArrowDown': next = current + 1; break;
    case 'ArrowUp': next = current - 1; break;
    case 'PageDown': next = current + page; break;
    case 'PageUp': next = current - page; break;
    case 'Home': next = 0; break;
    case 'End': next = rows.length - 1; break;
    default: return;
  }
  e.preventDefault();
  select(clamp(next, 0, rows.length - 1), 'nearest');
});

document.addEventListener('keydown', (e) => {
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'f') {
    e.preventDefault();
    searchInput.focus();
    searchInput.select();
  }
});

let searchTimer;
searchInput.addEventListener('input', () => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => {
    query = searchInput.value.trim();
    computeMatches();
    renderRows(true);
    if (matches.length) step(1);
  }, 120);
});
searchInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    e.preventDefault();
    step(e.shiftKey ? -1 : 1);
  } else if (e.key === 'Escape') {
    searchInput.value = '';
    query = '';
    computeMatches();
    renderRows(true);
    scroller.focus();
  }
});
$('searchNext').addEventListener('click', () => step(1));
$('searchPrev').addEventListener('click', () => step(-1));

repoSelect.addEventListener('change', () => {
  currentRoot = repoSelect.value;
  currentFile = undefined;
  currentScope = 'all';
  currentMaxCount = PAGE_SIZE;
  loadGraph();
});
$('addRepo').addEventListener('click', async () => {
  const p = (await promptInput('Open Git Repository', 'Enter the absolute path to a local Git repository', currentRoot || '', '/path/to/repository'))?.trim();
  if (!p) return;
  try {
    const res = await callTool('giti_command', { command: 'addRepo', args: { path: p } });
    if (res.root) {
      currentRoot = res.root;
      currentFile = undefined;
      currentScope = 'all';
      currentMaxCount = PAGE_SIZE;
      showToast(res.message);
      await loadGraph();
    }
  } catch (e) {
    showToast(e?.message || String(e));
  }
});
scopeSelect.addEventListener('change', () => {
  currentScope = scopeSelect.value;
  currentMaxCount = PAGE_SIZE;
  loadGraph();
});
remotesButton.addEventListener('click', () => {
  currentShowRemotes = !currentShowRemotes;
  loadGraph();
});
$('refresh').addEventListener('click', () => loadGraph());
$('openInsight').addEventListener('click', () => {
  if (currentRoot) insight.open(currentRoot);
});
$('fileFilter').addEventListener('click', (e) => {
  if (e.target.closest('#clearFile')) {
    currentFile = undefined;
    currentMaxCount = PAGE_SIZE;
    loadGraph();
  }
});
$('toggleSidebar').addEventListener('click', () => {
  ui.sidebar = !ui.sidebar;
  save();
  applyLayout();
  renderRows(true);
});

document.addEventListener('click', (e) => {
  const t = e.target;
  const runButton = t.closest('[data-run]');
  if (runButton) return runAction(runButton.dataset.run);
  const copy = t.closest('[data-copy]');
  if (copy) return copyText(copy.dataset.copy);
  const goto = t.closest('[data-goto]');
  if (goto) return jumpTo(goto.dataset.goto);
  const view = t.closest('[data-view]');
  if (view) {
    ui.tree = view.dataset.view === 'tree';
    save();
    return renderDetails();
  }
  const dir = t.closest('[data-dir]');
  if (dir) {
    const key = dir.dataset.dir;
    if (!collapsedDirs.delete(key)) collapsedDirs.add(key);
    return renderDetails();
  }
  const file = t.closest('[data-f]');
  if (file && details) {
    const target = fileTargets[Number(file.dataset.f)];
    detailsEl.querySelectorAll('.file.sel').forEach((el) => el.classList.remove('sel'));
    file.classList.add('sel');
    return openFileDiff(target.kind, details.hash, target.file);
  }
  const fold = t.closest('[data-fold]');
  if (fold) {
    const key = fold.dataset.fold;
    if (!collapsed.delete(key)) collapsed.add(key);
    save();
    return renderSidebar();
  }
  const stash = t.closest('[data-stash]');
  if (stash) {
    selected = stash.dataset.stash;
    renderSidebar();
    renderRows(true);
    return requestDetails(selected);
  }
  const ref = t.closest('#sidebar [data-hash]');
  if (ref) {
    jumpTo(ref.dataset.hash);
    renderSidebar();
  }
});

// ---------- Resizing ----------

function drag(handle, axis, begin, update, reset) {
  handle.addEventListener('mousedown', (e) => {
    e.preventDefault();
    e.stopPropagation();
    const origin = axis === 'x' ? e.clientX : e.clientY;
    const start = begin();
    handle.classList.add('active');
    document.body.classList.add(axis === 'x' ? 'resizing-x' : 'resizing-y');
    const move = (ev) => {
      update(start, (axis === 'x' ? ev.clientX : ev.clientY) - origin);
      applyLayout();
      renderRows(true);
    };
    const up = () => {
      handle.classList.remove('active');
      document.body.classList.remove('resizing-x', 'resizing-y');
      window.removeEventListener('mousemove', move);
      window.removeEventListener('mouseup', up);
      save();
    };
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', up);
  });
  if (reset) {
    handle.addEventListener('dblclick', () => {
      reset();
      save();
      applyLayout();
      renderRows(true);
    });
  }
}

drag($('sidebarSash'), 'x', () => ui.sidebarW, (s, d) => (ui.sidebarW = clamp(s + d, 140, 600)));
drag($('detailsSash'), 'y', () => detailsEl.offsetHeight, (s, d) => (ui.detailsH = clamp(s - d, 80, window.innerHeight - 160)));
for (const handle of header.querySelectorAll('.rz')) {
  const col = handle.dataset.col;
  if (col === 'graph') {
    drag(handle, 'x', graphWidth, (s, d) => (ui.graphW = clamp(s + d, 32, 1000)), () => (ui.graphW = undefined));
  } else {
    drag(handle, 'x', () => ui[col], (s, d) => (ui[col] = clamp(s - d, 48, 600)));
  }
}
detailsEl.addEventListener('mousedown', (e) => {
  const handle = e.target.closest('#infoSash');
  if (!handle) return;
  e.preventDefault();
  const origin = e.clientX;
  const start = ui.infoW;
  const move = (ev) => {
    ui.infoW = clamp(start + ev.clientX - origin, 200, detailsEl.clientWidth - 200);
    applyLayout();
  };
  const up = () => {
    window.removeEventListener('mousemove', move);
    window.removeEventListener('mouseup', up);
    save();
  };
  window.addEventListener('mousemove', move);
  window.addEventListener('mouseup', up);
});

// ---------- MCP App Bootstrap ----------

let bootstrapped = false;
function bootstrapFromPayload(payload) {
  if (payload?.uiState?.ui) {
    Object.assign(ui, payload.uiState.ui);
    collapsed = new Set(ui.collapsed || []);
  }
  const nextRoot = payload?.initialRoot || '';
  const rootChanged = Boolean(nextRoot && nextRoot !== currentRoot);
  if (nextRoot) currentRoot = nextRoot;
  applyLayout();
  renderDetails();
  if (!bootstrapped || rootChanged) {
    bootstrapped = true;
    loadGraph();
  }
}

app.onhostcontextchanged = (ctx) => syncTheme(ctx);
app.ontoolinput = () => {
  progress.classList.add('on');
};
app.ontoolresult = (result) => {
  bootstrapFromPayload(result?.structuredContent);
};

applyLayout();
renderDetails();

(async () => {
  try {
    await app.connect();
    syncTheme(app.getHostContext());
    // If opened directly without ontoolresult firing quickly, load graph anyway
    setTimeout(() => {
      if (!bootstrapped) {
        bootstrapped = true;
        loadGraph();
      }
    }, 250);
  } catch (e) {
    showToast(`Connect error: ${e?.message || e}`);
  }
})();
