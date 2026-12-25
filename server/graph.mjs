/**
 * Assigns every commit to a lane and computes the edges between consecutive rows.
 * Ported 1:1 from Giti VS Code extension src/graph.ts.
 */
export function layout(commits, keepUnloadedParents) {
  const loaded = new Set(commits.map((c) => c.hash));
  const lanes = [];
  const colors = [];
  const rows = [];
  let nextColor = 0;
  let width = 0;

  const freeLane = (from) => {
    for (let i = from; i < lanes.length; i++) if (lanes[i] == null) return i;
    return Math.max(from, lanes.length);
  };

  for (let r = 0; r < commits.length; r++) {
    const commit = commits[r];
    let lane = lanes.indexOf(commit.hash);
    if (lane === -1) {
      lane = freeLane(0);
      colors[lane] = nextColor++;
    }
    const color = colors[lane];
    for (let i = 0; i < lanes.length; i++) if (lanes[i] === commit.hash) lanes[i] = null;

    const startedHere = new Map();
    const joins = [];
    const parents = keepUnloadedParents ? commit.parents : commit.parents.filter((p) => loaded.has(p));
    parents.forEach((parent, k) => {
      const existing = lanes.indexOf(parent);
      if (existing !== -1) {
        joins.push({ lane: existing, color: k === 0 ? color : colors[existing] });
        return;
      }
      const target = k === 0 ? lane : freeLane(lane + 1);
      lanes[target] = parent;
      if (k > 0) colors[target] = nextColor++;
      startedHere.set(target, lane);
    });
    while (lanes.length && lanes[lanes.length - 1] == null) lanes.pop();

    const next = commits[r + 1]?.hash;
    const nextLane = next === undefined ? -1 : lanes.indexOf(next);
    const target = (i) => (next !== undefined && lanes[i] === next ? nextLane : i);
    const down = [];
    lanes.forEach((h, i) => {
      if (h) down.push({ from: startedHere.get(i) ?? i, to: target(i), color: colors[i] });
    });
    for (const j of joins) down.push({ from: lane, to: target(j.lane), color: j.color });

    width = Math.max(width, lane + 1, lanes.length);
    rows.push({ lane, color, down });
  }
  return { rows, lanes: width };
}
