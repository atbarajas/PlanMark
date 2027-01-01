// Trace once, use it for several items: a measured line or outline made into the other measurements
// the same work is paid by. A trench's line is its pipe's length, its pavement's area (the line with a
// width) and its excavation's volume (with a width and a depth). See README, "Use one trace for several items".
import { axes, bendArc, bentPoints, dist } from './geometry.js';
import { textWidth } from './fonts.js';
import { labelSizeOf, primitives } from './shapes.js';
import { viewportAt, viewportFor, measureInfo, ground } from './measure.js';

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
  const bend = it.type !== 'measure' && it.bend?.some((b) => b) ? it.bend.slice() : null;
  let expect = null; // the strip's area: its line's length times its width, in plan
  if (want.kind === 'length') {
    g.type = from === 'line' ? it.type : 'polylength';
    g.pts = copyPts(it.pts);
    if (bend) g.bend = bend;
    if (from === 'shape') { // (all the way around, back to its first point: one at the outline's own scale, or that
      // point counting twice could make another scale the one most of the points are in)
      const k = Math.max(0, it.pts.findIndex((p) => viewportAt(items, it.page, p) === vp));
      g.pts = [...g.pts.slice(k), ...g.pts.slice(0, k + 1)];
      if (bend) g.bend = it.pts.map((_, i) => bend[(i + k) % it.pts.length] || 0);
      const m = measureInfo(items, { page: it.page, ...g });
      const around = measureInfo(items, { type: 'area', page: it.page, pts: it.pts, bend: it.bend, lenUnit: 'in' })?.perim?.value;
      const same = m?.viewport === vp && Math.abs(m.inches - around) <= around * 1e-6;
      if (!same) return { error: 'This outline is on parts of the sheet with different scales, so the length around it would measure wrong.' };
    }
    if (from === 'line' && it.lenUnit) g.lenUnit = it.lenUnit;
  } else {
    g.type = want.kind;
    if (from === 'shape') {
      g.pts = copyPts(it.pts);
      if (bend) g.bend = bend;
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

// Where the words of `m`, made from `it`, go so that they can be read: markups on one trace would have
// theirs in the same place. Beside the line when they'd sit on it, each below the last. The way from their
// usual place (lblOff), or null to leave them there. Words stay where they are if the user moves them.
const middle = (pts) => [0, 1].map((k) => pts.reduce((t, p) => t + p[k], 0) / pts.length);
export function clearLabel(items, it, m, rot) {
  const fs = labelSizeOf(m);
  const { U, V } = axes(rot);
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1];
  const line = LINES.has(m.type);
  // (a curved side's points count too, as where the words sit does)
  const spot = (x) => (line ? x.pts[x.pts.length - 1] : middle(bentPoints(x.pts, x.bend, true)));
  const at = spot(m);
  const here = items.filter((x) => x.page === m.page && x.id !== m.id && !x.hideLabel && (line ? LINES : SHAPES).has(x.type) && x.pts?.length > 1 && dist(spot(x), at) < 1 && (!line || dist(x.pts[x.pts.length - 2], m.pts[m.pts.length - 2]) < 1)); // (the ones already there)
  const step = 1.14 * fs * here.length; // (a line of words; any more, and the second would get a dashed line back)
  if (line) { // (its words run along its last side: further off that side)
    if (!here.length) return null;
    const [a, b] = m.pts.slice(-2); const L = dist(a, b) || 1;
    let n = [-(b[1] - a[1]) / L, (b[0] - a[0]) / L];
    if (dot(n, V) < -1e-6 || (Math.abs(dot(n, V)) <= 1e-6 && dot(n, U) > 0)) n = [-n[0], -n[1]];
    // (the first free place: theirs may have stepped aside for an area's edge, see stepAside)
    const taken = here.map((x) => dot(x.lblOff || [0, 0], n));
    let k = 0;
    for (let t; (t = taken.find((v) => Math.abs(v - k) < 1.13 * fs)) !== undefined;) k = t + 1.14 * fs;
    return k ? [n[0] * k, n[1] * k] : null;
  }
  const off = [-V[0] * step, -V[1] * step];
  if (traceKind(it) === 'line') {
    const path = bentPoints(it.pts, it.type === 'measure' ? null : it.bend);
    let near = null;
    for (let i = 1; i < path.length; i++) {
      const [a, b] = [path[i - 1], path[i]]; const d = [b[0] - a[0], b[1] - a[1]]; const L = Math.hypot(...d);
      if (!(L > SAME)) continue;
      const t = Math.max(0, Math.min(1, dot([at[0] - a[0], at[1] - a[1]], d) / (L * L)));
      const away = dist(at, [a[0] + d[0] * t, a[1] + d[1] * t]);
      if (!near || away < near.away) near = { away, n: [-d[1] / L, d[0] / L] };
    }
    const w = Math.max(...[m, ...here].map((x) => textWidth(measureInfo(items, x)?.label || '', labelSizeOf(x)))) / 2;
    if (near) {
      let { n } = near; // (the side that's lower on the sheet, or to the right of a line straight up)
      if (dot(n, V) > 1e-6 || (Math.abs(dot(n, V)) <= 1e-6 && dot(n, U) < 0)) n = [-n[0], -n[1]];
      const half = Math.max(...[m, ...here].map((x) => dist(x.pts[0], x.pts[x.pts.length - 1]))) / 2; // (a strip's end is its width; the widest one's, and the longest words', so they stay in order)
      const clear = half + Math.abs(dot(n, U)) * w + Math.abs(dot(n, V)) * fs + 2;
      if (near.away < clear) { off[0] += n[0] * clear; off[1] += n[1] * clear; }
    }
  }
  return Math.hypot(...off) > 0.5 ? off : null;
}

// The words' own box (no margins) of a markup as it's drawn: its corners, in order, or null without words.
function wordsBox(items, it, rot) {
  const t = primitives(it, { items, rot }).find((p) => p.mlabel);
  if (!t) return null;
  const [u0, u1] = [Math.min(...t.lines.map((l) => l.u)), Math.max(...t.lines.map((l) => l.u + textWidth(l.s, t.fs)))];
  const [v0, v1] = [Math.min(...t.lines.map((l) => l.v)), Math.max(...t.lines.map((l) => l.v)) + 0.75 * t.fs];
  const M = t.M;
  return { up: [M[2], M[3]], box: [[u0, v0], [u1, v0], [u1, v1], [u0, v1]].map(([u, v]) => [M[0] * u + M[2] * v + M[4], M[1] * u + M[3] * v + M[5]]) };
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
// A narrow area made from a line can have its edge through the line's own words. How far those (and the
// words of any lengths made with it, `made` being all that was made from `it`) go further off the line to be
// read: [x, y] to add to their lblOff, or null to leave them, as when the user has put them somewhere.
export function stepAside(items, it, made, rot) {
  if (traceKind(it) !== 'line' || it.hideLabel) return null;
  const pathOf = (m) => bentPoints(m.pts, m.type === 'measure' ? null : m.bend, SHAPES.has(m.type));
  const sides = (pts, closed) => pts.slice(closed ? 0 : 1).map((p, i) => [closed ? pts[(i + pts.length - 1) % pts.length] : pts[i], p]);
  const edges = made.filter((m) => SHAPES.has(m.type)).flatMap((m) => sides(pathOf(m), true));
  const moving = [it, ...made.filter((m) => LINES.has(m.type))];
  const words = moving.map((m) => wordsBox(items, m, rot)).filter(Boolean);
  const gap = 1; // (pt, between words and an edge)
  if (!words.length || !words.some((w) => edges.some((e) => touch(w.box, e, 0)))) return null;
  const line = pathOf(it);
  const [a, b] = it.type === 'measure' ? it.pts : line.slice(-2); const L = dist(a, b);
  if (!(L > SAME)) return null;
  const d = [(b[0] - a[0]) / L, (b[1] - a[1]) / L];
  if (it.lblOff && Math.abs(it.lblOff[0] * d[0] + it.lblOff[1] * d[1]) > 0.5) return null; // (put there by the user)
  let n = [-d[1], d[0]];
  if (n[0] * words[0].up[0] + n[1] * words[0].up[1] < 0) n = [-n[0], -n[1]];
  const others = items.filter((x) => x.page === it.page && !moving.includes(x) && (LINES.has(x.type) || made.includes(x)) && !x.hideLabel && x.pts?.length > 1 && dist(x.pts[x.pts.length - 1], it.pts[it.pts.length - 1]) < 1).map((x) => wordsBox(items, x, rot)?.box).filter(Boolean);
  const inWay = [...edges, ...sides(line), ...others];
  const most = 3 * labelSizeOf(it);
  for (let k = 0.5; k <= most; k += 0.5) {
    const at = words.map((w) => w.box.map((p) => [p[0] + n[0] * k, p[1] + n[1] * k]));
    if (!at.some((w) => inWay.some((e) => touch(w, e, gap)))) return [n[0] * k, n[1] * k];
  }
  return null;
}
