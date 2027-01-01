// Trace once, use it for several items: a measured line or outline made into the other measurements
// the same work is paid by. A trench's line is its pipe's length, its pavement's area (the line with a
// width) and its excavation's volume (with a width and a depth). See README, "Use one trace for several items".
import { axes, bendArc, bentPoints, dist } from './geometry.js';
import { textWidth } from './fonts.js';
import { labelSizeOf, primitives } from './shapes.js';
import { viewportAt, viewportFor, ownCorners, measureInfo, ground } from './measure.js';

const LINES = new Set(['measure', 'polylength']);
const SHAPES = new Set(['area', 'volume']);
// 'line', 'shape', or null for a markup that can't be reused.
export const traceKind = (it) => (!it || it.alignment || it.cal || it.unsure || !(it.pts?.length >= 2) ? null : LINES.has(it.type) ? 'line' : SHAPES.has(it.type) ? 'shape' : null);

const SAME = 1e-9;
// The line with a width: a closed outline { pts, bend } reaching h to both sides, square at its ends.
// Whatever the corners, its area is the line's length times its width (2h): a corner's outside gains
// what its inside loses. Arcs stay arcs: both sides turn as far as the line does, so they have its bend.
export function stripAlong(pts, bend, h) {
  const segs = [];
  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[i]; const b = pts[i + 1]; const L = dist(a, b);
    if (!(L > SAME)) continue; // (a point clicked twice)
    const r = bend?.[i] || 0;
    const A = bendArc(a, b, r);
    // the direction to the left of travel, at each end
    const s = A ? Math.sign(A.sweep) / A.R : 0;
    const n = [-(b[1] - a[1]) / L, (b[0] - a[0]) / L];
    segs.push({ a, b, L, r: A ? r : 0, n0: A ? [(A.c[0] - a[0]) * s, (A.c[1] - a[1]) * s] : n, n1: A ? [(A.c[0] - b[0]) * s, (A.c[1] - b[1]) * s] : n });
  }
  if (!segs.length) return null;
  // How far a corner's point is from the line's, for the left side (the right side is its opposite):
  // one point where the sides meet, or null to go straight across (a sharp or tight corner, or an arc's end).
  const corner = (p, q) => {
    const d = p.n1[0] * q.n0[0] + p.n1[1] * q.n0[1];
    if (d > 1 - 1e-9) return p.n1;
    if (p.r || q.r || d < -0.5) return null;
    if (h * Math.sqrt((1 - d) / (1 + d)) > Math.min(p.L, q.L)) return null;
    return [(p.n1[0] + q.n0[0]) / (1 + d), (p.n1[1] + q.n0[1]) / (1 + d)];
  };
  const last = segs[segs.length - 1];
  const loop = segs.length > 2 && dist(segs[0].a, last.b) < 1e-6 ? corner(last, segs[0]) : null; // (it comes back to its start)
  const off = [{ p: segs[0].a, n: loop || segs[0].n0 }]; // the points along the line, each with its way out
  const bends = [];
  segs.forEach((s, i) => {
    bends.push(s.r);
    const next = segs[i + 1];
    const c = next ? corner(s, next) : loop;
    off.push({ p: s.b, n: c || s.n1 });
    if (next && !c) { bends.push(0); off.push({ p: next.a, n: next.n0 }); }
  });
  const side = (k) => off.map(({ p, n }) => [p[0] + n[0] * k, p[1] + n[1] * k]);
  const out = { pts: [...side(h), ...side(-h).reverse()] };
  // (the far side is gone along backwards, where a bend to the left is one to the right)
  if (bends.some((b) => b)) out.bend = [...bends, 0, ...bends.slice().reverse().map((b) => (b ? -b : 0)), 0];
  return out;
}

const copyPts = (list) => list.map((p) => [p[0], p[1]]);
// What `it` is as another measurement: { type, pts, bend?, cutouts?, slope?, depth? } for a new markup on
// its page, or { error }. want: { kind: 'length' | 'area' | 'volume', width, depth } (real inches).
export function traceAs(items, it, want) {
  const from = traceKind(it);
  if (!from) return { error: 'Only lengths, areas and volumes can be used for other items.' };
  const vp = viewportFor(items, it);
  if (!vp?.scale) return { error: 'There\'s no scale here. Set the page\'s scale first.' };
  const g = {};
  const own = ownCorners(it); // (see viewportFor: what it's made into goes by the same scale)
  const bend = it.type !== 'measure' && it.bend?.some((b) => b) ? it.bend.slice() : null;
  let expect = null; // the strip's area: its line's length times its width, in plan
  if (want.kind === 'length') {
    g.type = from === 'line' ? it.type : 'polylength';
    g.pts = copyPts(it.pts);
    if (bend) g.bend = bend;
    if (own) g.corners = { of: it.pts.length, at: own.slice() };
    if (from === 'shape') { // (all the way around, back to its first point: one at the outline's own scale, or that
      // point counting twice could make another scale the one most of the points are in)
      const k = Math.max(0, it.pts.findIndex((p, i) => (!own || own.includes(i)) && viewportAt(items, it.page, p) === vp));
      g.pts = [...g.pts.slice(k), ...g.pts.slice(0, k + 1)];
      if (own) { const n = it.pts.length; g.corners = { of: n + 1, at: [...own.map((i) => (i - k + n) % n), n].sort((a, b) => a - b) }; }
      if (bend) g.bend = it.pts.map((_, i) => bend[(i + k) % it.pts.length] || 0);
      const m = measureInfo(items, { page: it.page, ...g });
      const around = measureInfo(items, { type: 'area', page: it.page, pts: it.pts, bend: it.bend, corners: it.corners, lenUnit: 'in' })?.perim?.value;
      const same = m?.viewport === vp && Math.abs(m.inches - around) <= around * 1e-6;
      if (!same) return { error: 'This outline is on parts of the sheet with different scales, so the length around it would measure wrong.' };
    }
    if (from === 'line' && it.lenUnit) g.lenUnit = it.lenUnit;
  } else {
    g.type = want.kind;
    if (from === 'shape') {
      g.pts = copyPts(it.pts);
      if (bend) g.bend = bend;
      if (own) g.corners = { of: it.pts.length, at: own.slice() };
      if (it.cutouts?.length) g.cutouts = it.cutouts.map(copyPts);
    } else {
      if (!(want.width > 0)) return { error: 'Type a width.', need: true };
      const s = vp.scale;
      const real = (x) => { const m = measureInfo(items, { ...x, slope: undefined }); return m?.viewport?.id === vp.id ? m : null; };
      let strip;
      if (s.yInchesPerPt && s.yInchesPerPt !== s.inchesPerPt) { // (across and up at different scales: widened on the ground, where an arc isn't one on the sheet)
        const gr = ground(s, it.page);
        strip = stripAlong(bentPoints(it.pts, bend).map(gr.real), null, want.width / 2);
        if (strip) strip.pts = strip.pts.map(gr.back);
      } else strip = stripAlong(it.pts, bend, want.width / 2 / s.inchesPerPt);
      if (!strip) return { error: 'This line has no length.' };
      Object.assign(g, strip);
      expect = (real(it)?.inches || 0) * want.width;
      const got = real({ type: 'area', page: it.page, ...strip })?.sqIn;
      if (!(Math.abs(got - expect) <= expect * 0.001)) return { error: 'At this width it runs into a part of the sheet with another scale or none, so it would measure wrong.' };
    }
    if (want.kind === 'volume') {
      if (!(want.depth > 0)) return { error: 'Type a depth.', need: true };
      g.depth = want.depth;
    }
  }
  // A slope stays with what runs along it (an area's outline and a volume are measured in plan).
  if (it.slope && ((want.kind === 'length' && from === 'line') || (want.kind === 'area' && it.type !== 'volume'))) g.slope = { ...it.slope };
  return g;
}

// ---- where the words go ----
// Markups on one trace would have their words in the same place, and a narrow area's edges run through the
// line's own. placeLabels finds each a place where it can be read: clear of the other words, the lines and
// edges of this trace, and the dashed lines that lead to words once they're away from their usual place.
const middle = (pts) => [0, 1].map((k) => pts.reduce((t, p) => t + p[k], 0) / pts.length);
const plus = (p, q) => [p[0] + q[0], p[1] + q[1]];
const LEAD = 8; // (words further than this from their usual place get a dashed line: shapes.js)
const pathOf = (m) => bentPoints(m.pts, m.type === 'measure' ? null : m.bend, SHAPES.has(m.type));
const sidesOf = (m) => { const p = pathOf(m); const s = p.slice(1).map((q, i) => [p[i], q]); return SHAPES.has(m.type) ? [...s, [p[p.length - 1], p[0]]] : s; };
// The words of a markup at their usual place: that place, their box's corners in order (no margins), and
// which way is up for them. Null without words.
function wordsOf(items, it, rot) {
  const t = primitives({ ...it, lblOff: undefined }, { items, rot }).find((p) => p.mlabel);
  if (!t) return null;
  const [u0, u1] = [Math.min(...t.lines.map((l) => l.u)), Math.max(...t.lines.map((l) => l.u + textWidth(l.s, t.fs)))];
  const [v0, v1] = [Math.min(...t.lines.map((l) => l.v)), Math.max(...t.lines.map((l) => l.v)) + 0.75 * t.fs];
  const M = t.M;
  return { home: [M[4], M[5]], w: u1 - u0, up: [M[2], M[3]], box: [[u0, v0], [u1, v0], [u1, v1], [u0, v1]].map(([u, v]) => [M[0] * u + M[2] * v + M[4], M[1] * u + M[3] * v + M[5]]) };
}
// Do two convex shapes (boxes, or a line's two ends) come closer than `gap`?
function touch(a, b, gap) {
  const apart = (p, q) => p.some((c, i) => {
    const d = p[(i + 1) % p.length]; const L = dist(c, d);
    if (!(L > SAME)) return false;
    const n = [(d[1] - c[1]) / L, (c[0] - d[0]) / L];
    const on = (list) => list.map((r) => r[0] * n[0] + r[1] * n[1]);
    const [x, y] = [on(p), on(q)];
    return Math.min(...y) >= Math.max(...x) + gap || Math.max(...y) <= Math.min(...x) - gap;
  });
  return !apart(a, b) && !apart(b, a);
}
// Places the words of `made` (all made from `it`, and already in `items`): sets their lblOff. Returns the
// line's own new lblOff, or null to leave its words where they are: when nothing better is free, it can't be
// changed (still), or they aren't at their usual place, unless an earlier go put them there (auto).
// page: the sheet's visible part [x0, y0, x1, y1], which words aren't moved out of.
export function placeLabels(items, it, made, rot, { still = false, auto = false, page = null } = {}) {
  const { U, V } = axes(rot);
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1];
  const GAP = 1;
  const isLine = (x) => LINES.has(x.type);
  const end = (x) => x.pts[x.pts.length - 1];
  const spot = (x) => middle(bentPoints(x.pts, x.bend, true)); // (a curved side's points count too, as where the words sit does)
  const all = [it, ...made];
  // (what's on this trace already, from an earlier time)
  const ends = (x, l) => sidesOf(x).some(([p, q]) => dist(middle([p, q]), end(l)) < 1); // (an area along l: its square end is at l's)
  const same = (x, m) => (isLine(x) && isLine(m) ? dist(end(x), end(m)) < 1 && dist(x.pts[x.pts.length - 2], m.pts[m.pts.length - 2]) < 1 : isLine(m) ? ends(x, m) : !isLine(x) && dist(spot(x), spot(m)) < 1);
  const before = items.filter((x) => x.page === it.page && x.pts?.length > 1 && !x.alignment && !all.includes(x) && (isLine(x) || SHAPES.has(x.type)) && all.some((m) => same(x, m)));
  const words = new Map([...all, ...before].map((x) => [x, wordsOf(items, x, rot)]));
  const sides = [...all, ...before].flatMap(sidesOf);
  const placed = []; // the words with a place: { box, lead }
  const at = (x, off) => { const w = words.get(x); return { box: w.box.map((p) => plus(p, off)), lead: Math.hypot(...off) > LEAD ? [w.home, plus(w.home, off)] : null }; };
  const put = (x, off) => { if (words.get(x)) placed.push(at(x, off)); };
  const clear = (a, leads = true) => !sides.some((s) => touch(a.box, s, GAP)) && !placed.some((b) => touch(a.box, b.box, GAP) || (leads && ((b.lead && touch(a.box, b.lead, GAP)) || (a.lead && touch(a.lead, b.box, GAP)))));
  const onPage = (a) => !page || a.box.every(([x, y]) => x >= page[0] + GAP && x <= page[2] - GAP && y >= page[1] + GAP && y <= page[3] - GAP);
  // The nearest clear place on the sheet to `base` (clear of `lines` too): so far along `x` and `y`, each with its cost,
  // or from `other`, a little less liked.
  const nearest = (m, base, x, y, xs, ys, lines = [], other = null) => {
    const tries = [[base, 0], ...(other ? [[other, 4]] : [])].flatMap(([from, c]) => xs.flatMap(([a, ca]) => ys.map(([b, cb]) => ({ off: [from[0] + x[0] * a + y[0] * b, from[1] + x[1] * a + y[1] * b], cost: c + ca + cb })))).filter((t) => onPage(at(m, t.off))).sort((p, q) => p.cost - q.cost);
    const off = (t) => lines.some((l) => touch(at(m, t.off).box, l, GAP));
    return (tries.find((t) => clear(at(m, t.off)) && !off(t)) || tries.find((t) => clear(at(m, t.off), false) && !off(t)))?.off;
  };
  const steps = (to, by, back) => { const out = []; for (let k = 0; k <= to; k += by) { out.push([k, k]); if (k && back !== undefined) out.push([-k, k + back]); } return out; };
  const along = (w) => [[0, 0], ...[0.6, 1.1].flatMap((k) => [[k * w, k * w * 1.2], [-k * w, k * w * 1.2]])];

  // Where an area's words start from: the middle of it, or beside the line when they'd sit on that (on the
  // side that's lower on the sheet, or to the right of a line straight up).
  const fromLine = traceKind(it) === 'line';
  const baseOf = (m) => {
    if (!fromLine) return [0, 0];
    const c = spot(m); const fs = labelSizeOf(m);
    let near = null;
    for (const [a, b] of sidesOf(it)) {
      const d = [b[0] - a[0], b[1] - a[1]]; const L = Math.hypot(...d);
      if (!(L > SAME)) continue;
      const t = Math.max(0, Math.min(1, dot([c[0] - a[0], c[1] - a[1]], d) / (L * L)));
      const away = dist(c, [a[0] + d[0] * t, a[1] + d[1] * t]);
      if (!near || away < near.away) near = { away, n: [-d[1] / L, d[0] / L] };
    }
    if (!near) return [0, 0];
    let { n } = near;
    if (dot(n, V) > 1e-6 || (Math.abs(dot(n, V)) <= 1e-6 && dot(n, U) < 0)) n = [-n[0], -n[1]];
    const shapes = [...made, ...before].filter((x) => SHAPES.has(x.type));
    const half = Math.max(...shapes.map((x) => dist(x.pts[0], end(x)))) / 2; // (a strip's end is its width)
    const off = half + (Math.abs(dot(n, U)) * words.get(m).w) / 2 + Math.abs(dot(n, V)) * fs + 2;
    return near.away < off ? [n[0] * off, n[1] * off] : [0, 0];
  };
  const shapes = made.filter((m) => SHAPES.has(m.type) && words.get(m)).map((m) => ({ m, base: baseOf(m) }));
  for (const x of before) put(x, x.lblOff || [0, 0]);

  // The line's own words first: off the line, only if something is in their way.
  let moved = null;
  const mine = words.get(it);
  const now = it.lblOff || [0, 0];
  let n = null; let d = null;
  if (fromLine && mine) {
    const s = sidesOf(it); const [a, b] = it.type === 'measure' ? it.pts : s[s.length - 1]; const L = dist(a, b) || 1;
    d = [(b[0] - a[0]) / L, (b[1] - a[1]) / L];
    n = [-d[1], d[0]];
    if (dot(n, mine.up) < 0) n = [-n[0], -n[1]];
    const leads = shapes.map(({ m, base }) => [words.get(m).home, plus(words.get(m).home, base)]).filter(([p, q]) => dist(p, q) > LEAD);
    const edges = [...leads, ...made.filter((m) => SHAPES.has(m.type)).flatMap(sidesOf)];
    if (!still && (!it.lblOff || auto) && edges.some((e) => touch(at(it, now).box, e, GAP))) {
      moved = nearest(it, now, d, n, along(mine.w), steps(3 * labelSizeOf(it), 0.5, 4), leads) || null;
    }
  }
  put(it, moved || now);

  const give = (m, off) => { if (off && Math.hypot(...off) > 0.5) m.lblOff = off; put(m, off || [0, 0]); };
  // (two in one open place: one over the other about the middle, so neither needs a dashed line)
  const up = shapes.length === 2 ? (0.57 * (labelSizeOf(shapes[0].m) + labelSizeOf(shapes[1].m))) / 2 : 0;
  const pair = [[V[0] * up, V[1] * up], [-V[0] * up, -V[1] * up]];
  if (up && shapes.every((s, i) => !Math.hypot(...s.base) && onPage(at(s.m, pair[i]))) && !before.some((x) => SHAPES.has(x.type)) && fromLine) {
    shapes.forEach((s, i) => give(s.m, pair[i]));
  } else for (const { m, base } of shapes) give(m, nearest(m, base, U, [-V[0], -V[1]], along(words.get(m).w), steps(8 * labelSizeOf(m), 0.57 * labelSizeOf(m), 4), [], Math.hypot(...base) ? [-base[0], -base[1]] : null)); // (or on the line's other side)
  for (const m of made.filter((x) => isLine(x) && words.get(x))) {
    const s = sidesOf(m); const [a, b] = m.type === 'measure' ? m.pts : s[s.length - 1]; const L = dist(a, b) || 1;
    const u = [(b[0] - a[0]) / L, (b[1] - a[1]) / L];
    let v = [-u[1], u[0]];
    if (dot(v, words.get(m).up) < 0) v = [-v[0], -v[1]];
    give(m, nearest(m, [0, 0], u, v, along(words.get(m).w), steps(8 * labelSizeOf(m), 0.5, 4)));
  }
  return moved;
}
