import { esc, promptInput } from './dialogs.js';

const ROW_H = 56;
const LABEL_W = 190;
const PAD = 28;
const AXIS_H = 84;
const BUILTIN_COLORS = 10;
const DAY = 86400;
const TICK_STEPS = [
  60, 300, 900, 1800, 3600, 10800, 21600, 43200, DAY, 2 * DAY, 7 * DAY,
  14 * DAY, 30 * DAY, 91 * DAY, 182 * DAY, 365 * DAY, 730 * DAY,
];

const $ = (id) => document.getElementById(id);
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const num = (n) => Number(n || 0).toLocaleString();

export function createInsightController({ fetchInsight, onJumpCommit, showToast }) {
  const overlay = $('insightOverlay');
  const lanes = $('lanes');
  const axis = $('axis');
  const empty = $('insightEmpty');
  const tip = $('tip');
  const chart = $('chart');
  const allButton = $('allBranches');
  const calendar = $('calendar');
  const progress = $('insightProgress');

  let currentRoot = '';
  let allBranches = false;
  let target = undefined;
  let data = undefined;
  let bubbles = [];
  let paletteSize = BUILTIN_COLORS;
  let bounds = { start: 0, end: 1 };
  let view = { start: 0, end: 1 };
  let drag = undefined;
  let suppressClick = false;
  let frame = 0;
  let mode = 'calendar';
  let selectedDay = undefined;

  const color = (n) => `var(--g${n % paletteSize})`;
  const dayKey = (date) =>
    `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;

  function initials(name) {
    return (
      String(name || '')
        .split(/[\s._-]+/)
        .filter(Boolean)
        .slice(0, 2)
        .map((w) => [...w][0])
        .join('')
        .toUpperCase() || '?'
    );
  }

  function groupAuthors(commits) {
    const map = new Map();
    for (const c of commits) {
      const key = (c.author || c.email || '').toLowerCase();
      let a = map.get(key);
      if (!a) map.set(key, (a = { name: c.author, email: c.email, commits: [], additions: 0, deletions: 0, color: 0 }));
      a.commits.push(c);
      a.additions += c.additions;
      a.deletions += c.deletions;
    }
    const list = [...map.values()].sort((a, b) => b.commits.length - a.commits.length);
    list.forEach((a, i) => (a.color = i));
    return list;
  }

  function formatTick(t, step) {
    const d = new Date(t * 1000);
    if (step < DAY) return d.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
    return step >= 91 * DAY
      ? d.toLocaleDateString(undefined, { year: 'numeric', month: 'short' })
      : d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  }

  function renderCalendar() {
    if (!data) return;
    const days = new Map();
    for (const c of data.commits) {
      const key = dayKey(new Date(c.date * 1000));
      const commits = days.get(key) ?? [];
      commits.push(c);
      days.set(key, commits);
    }
    const years = [...new Set([...days.keys()].map((key) => Number(key.slice(0, 4))))].sort((a, b) => b - a);
    const peak = Math.max(1, ...[...days.values()].map((commits) => commits.length));
    let html = '<div class="calendar-heading">Contributions <span class="dim">Commits per day</span></div>';
    if (!years.length) html += '<div class="calendar-empty">No commits in this selection.</div>';
    for (const year of years) {
      const first = new Date(year, 0, 1);
      const offset = first.getDay();
      let cells = '';
      let months = '';
      let index = 0;
      let count = 0;
      for (const date = new Date(first); date.getFullYear() === year; date.setDate(date.getDate() + 1), index++) {
        const key = dayKey(date);
        const n = days.get(key)?.length ?? 0;
        count += n;
        const level = n ? Math.max(1, Math.ceil((n / peak) * 4)) : 0;
        const week = Math.floor((index + offset) / 7);
        if (date.getDate() === 1) {
          months += `<span style="grid-column:${week + 1}">${esc(date.toLocaleDateString(undefined, { month: 'short' }))}</span>`;
        }
        cells += `<button class="day level-${level}${selectedDay === key ? ' selected' : ''}" data-day="${key}" style="grid-column:${week + 1};grid-row:${date.getDay() + 1}" title="${key}: ${n} commit${n === 1 ? '' : 's'}" aria-label="${key}: ${n} commits" aria-pressed="${selectedDay === key}"></button>`;
      }
      html += `<section class="calendar-year"><div class="year-heading"><strong>${year}</strong><span class="dim">${num(count)} commits</span></div><div class="calendar-scroll"><div class="calendar-grid"><div class="months">${months}</div><div class="weekdays"><span>Mon</span><span>Wed</span><span>Fri</span></div><div class="days">${cells}</div></div></div></section>`;
    }
    html += '<div class="calendar-legend"><span>Less</span><i class="level-0"></i><i class="level-1"></i><i class="level-2"></i><i class="level-3"></i><i class="level-4"></i><span>More</span></div>';
    if (selectedDay) {
      const commits = [...(days.get(selectedDay) ?? [])].sort((a, b) => b.date - a.date);
      html += `<section class="day-details"><h3>${selectedDay} · ${commits.length} commits</h3>`;
      if (!commits.length) html += '<p class="dim">No commits on this day.</p>';
      for (const c of commits) {
        html += `<button class="day-commit" data-commit="${esc(c.hash)}"><span class="mono">${esc(c.hash.slice(0, 7))}</span><span class="commit-subject">${esc(c.subject)}</span><span class="dim">${esc(c.author)}</span><span class="add">+${num(c.additions)}</span><span class="del">−${num(c.deletions)}</span></button>`;
      }
      html += '</section>';
    }
    calendar.innerHTML = html;
  }

  function redraw() {
    tip.classList.add('hidden');
    if (!frame) {
      frame = requestAnimationFrame(() => {
        frame = 0;
        render();
      });
    }
  }

  function setView(start, span) {
    span = clamp(span, Math.min(3600, bounds.end - bounds.start), bounds.end - bounds.start);
    start = clamp(start, bounds.start, bounds.end - span);
    view = { start, end: start + span };
    redraw();
  }

  function fit() {
    view = { ...bounds };
    redraw();
  }

  function render() {
    if (!data || overlay.classList.contains('hidden')) return;
    const d = data;
    $('targetLabel').textContent = d.target ?? 'Filter File / Folder…';
    $('clearTarget').classList.toggle('hidden', !d.target);
    allButton.classList.toggle('on', d.allBranches);
    calendar.style.display = mode === 'calendar' ? '' : 'none';
    chart.style.display = mode === 'timeline' ? '' : 'none';
    $('timeRange').style.display = mode === 'timeline' ? '' : 'none';
    $('fit').style.display = mode === 'timeline' ? '' : 'none';
    $('calendarView').setAttribute('aria-pressed', String(mode === 'calendar'));
    $('timelineView').setAttribute('aria-pressed', String(mode === 'timeline'));

    const authors = groupAuthors(d.commits);
    const additions = authors.reduce((s, a) => s + a.additions, 0);
    const deletions = authors.reduce((s, a) => s + a.deletions, 0);
    $('summary').innerHTML = d.commits.length
      ? `${num(d.commits.length)}${d.truncated ? ' latest' : ''} commit${d.commits.length === 1 ? '' : 's'} · ${authors.length} author${authors.length === 1 ? '' : 's'} · <span class="add">+${num(additions)}</span> <span class="del">−${num(deletions)}</span>`
      : '';
    empty.classList.toggle('hidden', d.commits.length > 0);
    empty.textContent = d.target ? `No commits touch ${d.target} in this range.` : 'No commits in this range.';
    if (mode === 'calendar') return renderCalendar();

    const width = lanes.clientWidth || 800;
    const { start: t0, end: t1 } = view;
    $('timeRange').textContent = `${new Date(t0 * 1000).toLocaleDateString()} – ${new Date(t1 * 1000).toLocaleDateString()}`;
    const plotW = Math.max(40, width - LABEL_W - PAD * 2);
    const x = (t) => LABEL_W + PAD + ((t - t0) / Math.max(1, t1 - t0)) * plotW;

    const step = TICK_STEPS.find((s) => (t1 - t0) / s <= plotW / 150) ?? Math.ceil((t1 - t0) / (plotW / 150) / DAY) * DAY;
    const ticks = [];
    for (let t = Math.ceil(t0 / step) * step; t < t1; t += step) ticks.push(t);

    const sizes = d.commits.map((c) => c.additions + c.deletions).sort((a, b) => a - b);
    const ref = Math.max(1, sizes[Math.floor(sizes.length * 0.95)] ?? 1);
    const maxR = ROW_H * 0.46;
    const radius = (c) => 3 + (maxR - 3) * Math.min(1, Math.sqrt((c.additions + c.deletions) / ref));

    const height = authors.length * ROW_H;
    let svg = '';
    for (const t of ticks) svg += `<line class="grid" x1="${x(t)}" x2="${x(t)}" y1="0" y2="${height}"/>`;
    authors.forEach((_, i) => {
      const y = i * ROW_H + ROW_H / 2;
      svg += `<line class="lane" x1="${LABEL_W}" x2="${width - PAD / 2}" y1="${y}" y2="${y}"/>`;
    });
    bubbles = [];
    const drawn = [];
    authors.forEach((a, i) => {
      for (const c of a.commits) {
        if (c.date >= t0 && c.date <= t1) {
          drawn.push({ c, r: radius(c), cx: x(c.date), cy: i * ROW_H + ROW_H / 2, color: a.color });
        }
      }
    });
    drawn.sort((p, q) => q.r - p.r);
    for (const b of drawn) {
      const k = bubbles.push(b.c) - 1;
      svg += `<circle class="bub" data-i="${k}" cx="${b.cx.toFixed(1)}" cy="${b.cy}" r="${b.r.toFixed(1)}" style="fill:${color(b.color)};stroke:${color(b.color)}"/>`;
    }
    const labels = authors
      .map(
        (a, i) =>
          `<div class="who" style="top:${i * ROW_H}px" title="${esc(`${a.name} <${a.email}>\n${a.commits.length} commits, +${a.additions} −${a.deletions}`)}"><span class="av" style="background:${color(a.color)}">${esc(initials(a.name))}</span><span class="nm">${esc(a.name)}</span><span class="ct">${a.commits.length}</span></div>`,
      )
      .join('');
    lanes.innerHTML = `<div id="plot" style="height:${height}px">${labels}<svg width="${width}" height="${height}">${svg}</svg></div>`;

    const bin = (t1 - t0) / Math.max(1, Math.floor(plotW / 4));
    const bins = new Map();
    for (const c of d.commits) {
      if (c.date < t0 || c.date >= t1) continue;
      const k = Math.floor((c.date - t0) / bin);
      const v = bins.get(k) ?? { a: 0, d: 0 };
      v.a += c.additions;
      v.d += c.deletions;
      bins.set(k, v);
    }
    const peak = Math.max(1, ...[...bins.values()].flatMap((v) => [v.a, v.d]));
    const mid = 44;
    const barH = 26;
    const bw = Math.max(1, (bin / Math.max(1, t1 - t0)) * plotW - 1);
    let bars = `<line class="lane" x1="${LABEL_W}" x2="${width - PAD / 2}" y1="${mid}" y2="${mid}"/>`;
    for (const [k, v] of bins) {
      const bx = x(t0 + k * bin);
      const ha = Math.max(v.a ? 1 : 0, (v.a / peak) * barH);
      const hd = Math.max(v.d ? 1 : 0, (v.d / peak) * barH);
      bars += `<rect class="bar-add" x="${bx.toFixed(1)}" y="${mid - ha}" width="${bw.toFixed(1)}" height="${ha}"><title>+${num(v.a)}</title></rect>`;
      bars += `<rect class="bar-del" x="${bx.toFixed(1)}" y="${mid}" width="${bw.toFixed(1)}" height="${hd}"><title>−${num(v.d)}</title></rect>`;
    }
    for (const t of ticks) {
      bars += `<line class="grid" x1="${x(t)}" x2="${x(t)}" y1="0" y2="10"/><text class="tick" x="${x(t)}" y="${AXIS_H - 6}" text-anchor="middle">${esc(formatTick(t, step))}</text>`;
    }
    bars += `<text class="tick" x="${LABEL_W - 8}" y="${mid - barH + 8}" text-anchor="end">+${num(peak)}</text><text class="tick" x="${LABEL_W - 8}" y="${mid + barH}" text-anchor="end">−${num(peak)}</text>`;
    axis.innerHTML = `<svg width="${width}" height="${AXIS_H}">${bars}</svg>`;
  }

  function showTip(c, ev) {
    const date = new Date(c.date * 1000).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
    tip.innerHTML = `<div class="s">${esc(c.subject)}</div>
      <div>${esc(c.author)} · ${esc(date)}</div>
      <div><span class="add">+${num(c.additions)}</span> <span class="del">−${num(c.deletions)}</span> · ${c.files} file${c.files === 1 ? '' : 's'} · <span class="mono">${c.hash.slice(0, 7)}</span></div>
      <div class="dim">Click to show in the graph</div>`;
    tip.classList.remove('hidden');
    const w = tip.offsetWidth;
    const h = tip.offsetHeight;
    tip.style.left = `${clamp(ev.clientX + 14, 4, window.innerWidth - w - 4)}px`;
    tip.style.top = `${ev.clientY + 16 + h > window.innerHeight ? ev.clientY - h - 10 : ev.clientY + 16}px`;
  }

  async function load() {
    if (!currentRoot) return;
    progress.classList.add('on');
    try {
      data = await fetchInsight({ root: currentRoot, allBranches, target });
      selectedDay = undefined;
      const now = Date.now() / 1000;
      const dates = data.commits.map((c) => c.date);
      const start = dates.length ? Math.min(...dates) : now - DAY;
      const end = dates.length ? Math.max(...dates) : now;
      const padding = Math.max(1800, (end - start) * 0.03);
      bounds = { start: start - padding, end: end + padding };
      view = { ...bounds };
      render();
    } catch (e) {
      showToast(e?.message || String(e));
    } finally {
      progress.classList.remove('on');
    }
  }

  $('closeInsight').addEventListener('click', () => {
    overlay.classList.add('hidden');
    tip.classList.add('hidden');
  });
  $('calendarView').addEventListener('click', () => {
    mode = 'calendar';
    tip.classList.add('hidden');
    render();
  });
  $('timelineView').addEventListener('click', () => {
    mode = 'timeline';
    render();
  });
  $('chooseTarget').addEventListener('click', async () => {
    const val = await promptInput('Filter Insight by Path', 'Repository-relative file or folder path (leave empty for whole repo)', target || '');
    if (val === undefined) return;
    target = val.trim() || undefined;
    load();
  });
  $('clearTarget').addEventListener('click', () => {
    target = undefined;
    load();
  });
  allButton.addEventListener('click', () => {
    allBranches = !allBranches;
    load();
  });
  $('fit').addEventListener('click', fit);

  calendar.addEventListener('click', (e) => {
    const el = e.target.closest('[data-day], [data-commit]');
    if (el?.dataset.commit) {
      overlay.classList.add('hidden');
      onJumpCommit(el.dataset.commit);
      return;
    }
    if (el?.dataset.day) {
      selectedDay = el.dataset.day;
      renderCalendar();
      calendar.querySelector('.day-details')?.scrollIntoView({ block: 'nearest' });
    }
  });

  lanes.addEventListener('mousemove', (e) => {
    if (drag) return;
    const el = e.target.closest('.bub');
    if (el) showTip(bubbles[Number(el.dataset.i)], e);
    else tip.classList.add('hidden');
  });
  lanes.addEventListener('mouseleave', () => tip.classList.add('hidden'));
  lanes.addEventListener('click', (e) => {
    if (suppressClick) {
      suppressClick = false;
      return;
    }
    const el = e.target.closest('.bub');
    if (el) {
      overlay.classList.add('hidden');
      onJumpCommit(bubbles[Number(el.dataset.i)].hash);
    }
  });
  lanes.addEventListener('scroll', () => tip.classList.add('hidden'));

  chart.addEventListener('dblclick', (e) => {
    if (!e.target.closest('.bub, .who')) fit();
  });
  chart.addEventListener(
    'wheel',
    (e) => {
      const rect = lanes.getBoundingClientRect();
      if (e.clientX < rect.left + LABEL_W) return;
      e.preventDefault();
      const width = Math.max(40, lanes.clientWidth - LABEL_W - PAD * 2);
      const span = view.end - view.start;
      const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? lanes.clientHeight : 1;
      if (e.shiftKey || Math.abs(e.deltaX) > Math.abs(e.deltaY)) {
        setView(view.start + ((e.deltaX || e.deltaY) * unit / width) * span, span);
      } else {
        const anchor = clamp((e.clientX - rect.left - LABEL_W - PAD) / width, 0, 1);
        const next = clamp(
          span * Math.exp(clamp(e.deltaY * unit * 0.002, -1, 1)),
          Math.min(3600, bounds.end - bounds.start),
          bounds.end - bounds.start,
        );
        setView(view.start + anchor * (span - next), next);
      }
    },
    { passive: false },
  );
  chart.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || e.clientX < lanes.getBoundingClientRect().left + LABEL_W) return;
    suppressClick = false;
    drag = { x: e.clientX, start: view.start, end: view.end, moved: false };
  });
  window.addEventListener('pointermove', (e) => {
    if (!drag) return;
    const dx = e.clientX - drag.x;
    if (!drag.moved && Math.abs(dx) < 4) return;
    drag.moved = true;
    chart.classList.add('dragging');
    const width = Math.max(40, lanes.clientWidth - LABEL_W - PAD * 2);
    setView(drag.start - (dx / width) * (drag.end - drag.start), drag.end - drag.start);
  });
  const endDrag = () => {
    suppressClick = drag?.moved ?? false;
    drag = undefined;
    chart.classList.remove('dragging');
  };
  window.addEventListener('pointerup', endDrag);
  window.addEventListener('pointercancel', endDrag);
  window.addEventListener('resize', render);

  return {
    open(root) {
      currentRoot = root;
      target = undefined;
      overlay.classList.remove('hidden');
      load();
    },
  };
}
