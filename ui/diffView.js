import { esc } from './dialogs.js';

const overlay = document.getElementById('diffOverlay');
const titleEl = document.getElementById('diffTitle');
const pathEl = document.getElementById('diffPath');
const bodyEl = document.getElementById('diffBody');
const modeSwitch = document.getElementById('diffModeSwitch');
const splitBtn = document.getElementById('diffSplitBtn');
const unifiedBtn = document.getElementById('diffUnifiedBtn');
const openNativeBtn = document.getElementById('diffOpenNative');
const splitHead = document.getElementById('diffSplitHead');
const leftHead = document.getElementById('diffLeftHead');
const rightHead = document.getElementById('diffRightHead');

let diffMode = 'split';
let currentPayload = null;
let onOpenNativeFile = null;

export function initDiffView({ openNativeFile }) {
  onOpenNativeFile = openNativeFile;

  document.getElementById('closeDiff').addEventListener('click', closeDiffView);
  splitBtn.addEventListener('click', () => {
    diffMode = 'split';
    renderCurrentDiff();
  });
  unifiedBtn.addEventListener('click', () => {
    diffMode = 'unified';
    renderCurrentDiff();
  });
  openNativeBtn.addEventListener('click', () => {
    if (currentPayload?.nativePath && onOpenNativeFile) {
      onOpenNativeFile(currentPayload.nativePath);
    }
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !overlay.classList.contains('hidden')) {
      closeDiffView();
    }
  });
}

export function closeDiffView() {
  overlay.classList.add('hidden');
  currentPayload = null;
}

export function showDiffLoading(title, relPath) {
  titleEl.textContent = title || 'Loading diff…';
  pathEl.textContent = relPath || '';
  modeSwitch.classList.remove('hidden');
  splitHead.classList.add('hidden');
  openNativeBtn.classList.add('hidden');
  bodyEl.innerHTML = '<div class="empty">Loading…</div>';
  overlay.classList.remove('hidden');
}

export function showDiff(diff) {
  currentPayload = { type: 'diff', diff, nativePath: diff.workingPath || null };
  titleEl.textContent = diff.title;
  pathEl.textContent = diff.file?.oldPath ? `${diff.file.oldPath} → ${diff.file.path}` : diff.file?.path || '';
  modeSwitch.classList.remove('hidden');
  openNativeBtn.classList.toggle('hidden', !diff.workingPath);
  overlay.classList.remove('hidden');
  renderCurrentDiff();
}

export function showFileViewer({ title, path: relPath, content, binary, absPath }) {
  currentPayload = { type: 'file', nativePath: absPath || null };
  titleEl.textContent = title;
  pathEl.textContent = relPath || '';
  modeSwitch.classList.add('hidden');
  splitHead.classList.add('hidden');
  openNativeBtn.classList.toggle('hidden', !absPath);
  overlay.classList.remove('hidden');

  if (binary) {
    bodyEl.innerHTML = '<div class="empty">Binary file cannot be displayed as text.</div>';
    return;
  }
  const lines = String(content ?? '').split('\n');
  let rows = '';
  for (let i = 0; i < lines.length; i++) {
    rows += `<tr><td class="ln">${i + 1}</td><td class="code">${esc(lines[i])}</td></tr>`;
  }
  bodyEl.innerHTML = `<table class="diff-table"><tbody>${rows}</tbody></table>`;
}

function parsePatch(patch) {
  const hunks = [];
  if (!patch) return hunks;
  const lines = patch.split('\n');
  let cur = null;
  let oldLn = 0;
  let newLn = 0;

  for (const line of lines) {
    const m = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@(.*)/.exec(line);
    if (m) {
      oldLn = Number(m[1]);
      newLn = Number(m[2]);
      cur = { header: line, lines: [] };
      hunks.push(cur);
      continue;
    }
    if (line.startsWith('diff --git ')) {
      cur = null;
      continue;
    }
    if (!cur) continue;
    if (line.startsWith('+')) {
      cur.lines.push({ type: 'add', oldLn: '', newLn: newLn++, text: line.slice(1) });
    } else if (line.startsWith('-')) {
      cur.lines.push({ type: 'del', oldLn: oldLn++, newLn: '', text: line.slice(1) });
    } else if (line.startsWith(' ')) {
      cur.lines.push({ type: 'ctx', oldLn: oldLn++, newLn: newLn++, text: line.slice(1) });
    } else if (line.startsWith('\\')) {
      cur.lines.push({ type: 'meta', oldLn: '', newLn: '', text: line });
    }
  }
  return hunks;
}

function renderUnified(hunks) {
  let html = '<table class="diff-table"><tbody>';
  for (const h of hunks) {
    html += `<tr class="hunk"><td colspan="4">${esc(h.header)}</td></tr>`;
    for (const l of h.lines) {
      const sig = l.type === 'add' ? '+' : l.type === 'del' ? '−' : ' ';
      html += `<tr class="${l.type}"><td class="ln">${l.oldLn}</td><td class="ln">${l.newLn}</td><td class="sig">${sig}</td><td class="code">${esc(l.text)}</td></tr>`;
    }
  }
  html += '</tbody></table>';
  return html;
}

function renderSplit(hunks) {
  let html = '<table class="diff-table split"><tbody>';
  for (const h of hunks) {
    html += `<tr class="hunk"><td colspan="4">${esc(h.header)}</td></tr>`;
    let i = 0;
    while (i < h.lines.length) {
      const l = h.lines[i];
      if (l.type === 'ctx' || l.type === 'meta') {
        html += `<tr><td class="ln">${l.oldLn}</td><td class="code mid">${esc(l.text)}</td><td class="ln">${l.newLn}</td><td class="code">${esc(l.text)}</td></tr>`;
        i++;
        continue;
      }
      const dels = [];
      const adds = [];
      while (i < h.lines.length && h.lines[i].type === 'del') dels.push(h.lines[i++]);
      while (i < h.lines.length && h.lines[i].type === 'add') adds.push(h.lines[i++]);
      const count = Math.max(dels.length, adds.length);
      for (let k = 0; k < count; k++) {
        const d = dels[k];
        const a = adds[k];
        const lNum = d ? `<td class="ln del-ln">${d.oldLn}</td>` : '<td class="ln pad"></td>';
        const lCode = d ? `<td class="code mid del">${esc(d.text)}</td>` : '<td class="code mid pad"></td>';
        const rNum = a ? `<td class="ln add-ln">${a.newLn}</td>` : '<td class="ln pad"></td>';
        const rCode = a ? `<td class="code add">${esc(a.text)}</td>` : '<td class="code pad"></td>';
        html += `<tr>${lNum}${lCode}${rNum}${rCode}</tr>`;
      }
    }
  }
  html += '</tbody></table>';
  return html;
}

function renderCurrentDiff() {
  if (!currentPayload || currentPayload.type !== 'diff') return;
  const { diff } = currentPayload;
  splitBtn.setAttribute('aria-pressed', String(diffMode === 'split'));
  unifiedBtn.setAttribute('aria-pressed', String(diffMode === 'unified'));

  if (diff.binary) {
    splitHead.classList.add('hidden');
    bodyEl.innerHTML = '<div class="empty">Binary file changed — text diff unavailable.</div>';
    return;
  }

  const hunks = parsePatch(diff.patch);
  if (!hunks.length) {
    splitHead.classList.add('hidden');
    bodyEl.innerHTML = '<div class="empty">No textual differences in this change.</div>';
    return;
  }

  if (diffMode === 'split') {
    leftHead.textContent = `${diff.file?.oldPath || diff.file?.path || ''} (${diff.leftLabel || ''})`;
    rightHead.textContent = `${diff.file?.path || ''} (${diff.rightLabel || ''})`;
    splitHead.classList.remove('hidden');
    bodyEl.innerHTML = renderSplit(hunks);
  } else {
    splitHead.classList.add('hidden');
    bodyEl.innerHTML = renderUnified(hunks);
  }
}
