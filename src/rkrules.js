/* Rummikub rules engine — shared by the game server and the game page.
   Tiles: id 0..105. ids 104,105 are jokers. Others: c = color 0..3, n = 1..13 (two of each). */
export const JOKER_IDS = [104, 105];
export function tile(id) {
  if (id >= 104) return { id, j: true, n: 0, c: -1 };
  return { id, j: false, c: Math.floor((id % 52) / 13), n: (id % 13) + 1 };
}
export function newPool() { const a = []; for (let i = 0; i < 106; i++) a.push(i); for (let i = a.length - 1; i > 0; i--) { const k = Math.floor(Math.random() * (i + 1)); [a[i], a[k]] = [a[k], a[i]]; } return a; }

/* Returns {ok, kind:'run'|'group', pts, why} for a set of tile ids */
export function checkSet(ids) {
  const ts = ids.map(tile), J = ts.filter(t => t.j).length, R = ts.filter(t => !t.j), L = ts.length;
  if (L < 3) return { ok: false, why: 'A set needs at least 3 tiles.' };
  if (!R.length) return { ok: false, why: 'A set needs at least one number tile.' };
  // group: same number, all different colors, max 4
  if (R.every(t => t.n === R[0].n)) {
    if (L > 4) return { ok: false, why: 'A group can have at most 4 tiles, one of each color.' };
    if (new Set(R.map(t => t.c)).size !== R.length) return { ok: false, why: 'A group needs every tile in a different color.' };
    return { ok: true, kind: 'group', pts: R[0].n * L };
  }
  // run: same color, consecutive, jokers fill gaps
  if (R.every(t => t.c === R[0].c)) {
    const ns = R.map(t => t.n).sort((a, b) => a - b);
    for (let i = 1; i < ns.length; i++) if (ns[i] === ns[i - 1]) return { ok: false, why: 'A run can’t have the same number twice.' };
    const span = ns[ns.length - 1] - ns[0] + 1, gaps = span - ns.length;
    if (gaps > J) return { ok: false, why: 'A run needs numbers in a row, with no gaps.' };
    if (L > 13) return { ok: false, why: 'A run can’t be longer than 13.' };
    let start = ns[0], extra = J - gaps; let end = ns[ns.length - 1] + extra; if (end > 13) { start -= end - 13; end = 13; }
    let pts = 0; for (let v = start; v <= end; v++) pts += v;
    return { ok: true, kind: 'run', pts, start, end };
  }
  return { ok: false, why: 'Those don’t go together. Use the same number in different colors, or the same color in a row.' };
}
export const tilePts = id => id >= 104 ? 30 : tile(id).n;
const key = set => set.slice().sort((a, b) => a - b).join(',');

/* Validate a proposed new table for the player whose rack is `rack`.
   oldTable/newTable: arrays of arrays of ids. Returns {ok, why, played:[ids], opened:bool} */
export function checkTurn(oldTable, newTable, rack, opened, need = 30) {
  const oldIds = oldTable.flat(), newIds = newTable.flat();
  const seen = new Set();
  for (const id of newIds) { if (seen.has(id)) return { ok: false, why: 'A tile is on the table twice.' }; seen.add(id); }
  for (const id of oldIds) if (!seen.has(id)) return { ok: false, why: 'Every tile that was on the table has to stay on the table.' };
  const rackSet = new Set(rack), oldSet = new Set(oldIds);
  const played = newIds.filter(id => !oldSet.has(id));
  for (const id of played) if (!rackSet.has(id)) return { ok: false, why: 'That tile isn’t yours.' };
  if (!played.length) return { ok: false, why: 'You haven’t played any tiles. Draw a tile instead.' };
  for (const s of newTable) { const r = checkSet(s); if (!r.ok) return { ok: false, why: r.why, bad: s }; }
  if (!opened) {
    const oldKeys = new Map(); oldTable.forEach(s => { const k = key(s); oldKeys.set(k, (oldKeys.get(k) || 0) + 1); });
    let pts = 0;
    for (const s of newTable) {
      const k = key(s);
      if (oldKeys.get(k)) { oldKeys.set(k, oldKeys.get(k) - 1); continue; }
      if (s.some(id => oldSet.has(id))) return { ok: false, why: `Your first play has to use only your own tiles. You can’t change sets on the table until after that.` };
      pts += checkSet(s).pts;
    }
    if ([...oldKeys.values()].some(v => v > 0)) return { ok: false, why: 'Your first play can’t change sets on the table.' };
    if (pts < need) return { ok: false, why: `Your first play needs ${need} points. That’s ${pts}.`, pts };
    return { ok: true, played, opened: true, pts };
  }
  return { ok: true, played, opened: true };
}

/* ---- simple computer player ---- */
function bestSetFrom(pool) {
  let best = null; const T = pool.map(tile), jok = T.filter(t => t.j).map(t => t.id);
  const better = (s, pts) => !best || s.length > best.s.length || (s.length === best.s.length && pts > best.pts);
  for (let c = 0; c < 4; c++) {
    const col = T.filter(t => !t.j && t.c === c).sort((a, b) => a.n - b.n); const uniq = []; col.forEach(t => { if (!uniq.length || uniq[uniq.length - 1].n !== t.n) uniq.push(t); });
    for (let i = 0; i < uniq.length; i++) {
      let run = [uniq[i]], jUsed = 0, last = uniq[i].n;
      for (let k = i + 1; k < uniq.length; k++) {
        const gap = uniq[k].n - last - 1; if (gap > jok.length - jUsed) break; jUsed += gap; run.push(uniq[k]); last = uniq[k].n;
        const ids = run.map(t => t.id).concat(jok.slice(0, jUsed));
        if (ids.length >= 3) { const r = checkSet(ids); if (r.ok && better(ids, r.pts)) best = { s: ids, pts: r.pts }; }
      }
    }
  }
  for (let n = 13; n >= 1; n--) {
    const g = []; const cs = new Set(); T.filter(t => !t.j && t.n === n).forEach(t => { if (!cs.has(t.c)) { cs.add(t.c); g.push(t.id); } });
    if (g.length >= 3) { const r = checkSet(g); if (better(g, r.pts)) best = { s: g, pts: r.pts }; }
  }
  return best;
}
export function findSets(rack) { let pool = rack.slice(); const out = []; let b; while ((b = bestSetFrom(pool))) { out.push(b.s); pool = pool.filter(id => !b.s.includes(id)); } return out; }
/* returns new table (or null to draw) */
export function botMove(table, rack, opened, level = 1) {
  let sets = findSets(rack.filter(id => id < 104)), T = table.map(s => s.slice());
  if (!opened) {
    const pts = sets.reduce((a, s) => a + checkSet(s).pts, 0);
    if (pts < 30) { // try adding jokers to make it
      sets = findSets(rack); const p2 = sets.reduce((a, s) => a + checkSet(s).pts, 0); if (p2 < 30) return null;
    }
    return T.concat(sets);
  }
  if (level === 0) sets = sets.slice(0, 1);
  T = T.concat(sets);
  let left = rack.filter(id => !sets.flat().includes(id) && id < 104), moved = true;
  while (moved) { moved = false; for (const id of left.slice()) { for (let i = 0; i < T.length; i++) { const tryS = T[i].concat([id]); if (checkSet(tryS).ok) { T[i] = tryS; left = left.filter(x => x !== id); moved = true; break; } } } }
  return T.flat().length > table.flat().length ? T : null;
}
export const handPts = rack => rack.reduce((a, id) => a + tilePts(id), 0);
