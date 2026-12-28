// Combining and comparing area markups: subtract, intersect, merge, and overlap checks; and the part
// of a length that runs inside an area.
//
// The shape arithmetic is polygon-clipping by Mike Fogel (MIT licence, vendor/LICENSE-polygon-clipping.txt),
// which handles the awkward cases CAD takeoffs are full of (shared edges, touching corners, slivers).
// Curved sides go in as their fine arc points (measure.js outlineOf), so quantities stay true.
import '../vendor/polygon-clipping.umd.min.js'; // defines globalThis.polygonClipping
import { outlineOf, polyArea } from './measure.js';

const pc = () => globalThis.polygonClipping;
export const AREA_KINDS = new Set(['area', 'volume', 'polygon']);

const closeRing = (r) => {
  const a = r[0]; const b = r[r.length - 1];
  return a[0] === b[0] && a[1] === b[1] ? r.map((p) => [p[0], p[1]]) : [...r.map((p) => [p[0], p[1]]), [a[0], a[1]]];
};
const openRing = (r) => {
  const a = r[0]; const b = r[r.length - 1];
  return r.length > 1 && a[0] === b[0] && a[1] === b[1] ? r.slice(0, -1) : r;
};

// A markup as a polygon-clipping MultiPolygon: [[outline, ...holes]].
export function shapeOf(it) {
  const out = outlineOf(it);
  if (out.length < 3) return [];
  return [[closeRing(out), ...(it.cutouts || []).filter((h) => h.length >= 3).map(closeRing)]];
}

// Area of a MultiPolygon (square PDF points).
export function shapeArea(mp) {
  return mp.reduce((s, poly) => s + Math.abs(polyArea(openRing(poly[0]))) - poly.slice(1).reduce((t, h) => t + Math.abs(polyArea(openRing(h))), 0), 0);
}

// The pieces of a MultiPolygon as { outline, cutouts } (open rings), the biggest first.
export function piecesOf(mp, minArea = 0.01) {
  return mp.map((poly) => ({ outline: openRing(poly[0]), cutouts: poly.slice(1).map(openRing).filter((h) => h.length >= 3 && Math.abs(polyArea(h)) > minArea) }))
    .filter((p) => p.outline.length >= 3 && Math.abs(polyArea(p.outline)) > minArea)
    .sort((a, b) => Math.abs(polyArea(b.outline)) - Math.abs(polyArea(a.outline)));
}

export const subtractShapes = (base, cutters) => pc().difference(shapeOf(base), ...cutters.map(shapeOf));
export const intersectShapes = (items) => pc().intersection(...items.map(shapeOf));
export const mergeShapes = (items) => pc().union(...items.map(shapeOf));

const bboxOf = (it) => {
  let x0 = Infinity; let y0 = Infinity; let x1 = -Infinity; let y1 = -Infinity;
  for (const p of outlineOf(it)) { x0 = Math.min(x0, p[0]); y0 = Math.min(y0, p[1]); x1 = Math.max(x1, p[0]); y1 = Math.max(y1, p[1]); }
  return [x0, y0, x1, y1];
};
const boxesMeet = (a, b) => a[0] <= b[2] && b[0] <= a[2] && a[1] <= b[3] && b[1] <= a[3];

// A markup's key for telling pairs apart (its id; markups without one get their own number).
const noId = new WeakMap();
let nextKey = 0;
const keyOf = (it) => (it.id != null ? `i${it.id}` : (noId.get(it) || (noId.set(it, `n${++nextKey}`), noId.get(it))));

// Where areas overlap: every pair (one from `as`, one from `bs`, on the same page; within one list
// when bs is null) whose overlap is bigger than minArea square points (shared edges and touching
// corners aren't overlaps). Returns [{ a, b, area (sq pt), pieces: [{ outline, cutouts }] }].
export function findOverlaps(as, bs = null, { minArea = 0.5, limit = 2000 } = {}) {
  const A = as.filter((it) => AREA_KINDS.has(it.type)).map((it) => ({ it, box: bboxOf(it) }));
  const B = bs ? bs.filter((it) => AREA_KINDS.has(it.type)).map((it) => ({ it, box: bboxOf(it) })) : A;
  const out = [];
  const seenPair = new Set(); // a markup in both groups: each pair once
  for (let i = 0; i < A.length && out.length < limit; i++) {
    for (let j = bs ? 0 : i + 1; j < B.length && out.length < limit; j++) {
      const a = A[i]; const b = B[j];
      if (a.it === b.it || a.it.page !== b.it.page || !boxesMeet(a.box, b.box)) continue;
      const key = [keyOf(a.it), keyOf(b.it)].sort().join('|');
      if (seenPair.has(key)) continue;
      seenPair.add(key);
      let mp;
      try { mp = pc().intersection(shapeOf(a.it), shapeOf(b.it)); } catch { continue; }
      const area = shapeArea(mp);
      if (!(area > minArea)) continue;
      const pieces = piecesOf(mp, Math.min(0.01, minArea / 10));
      if (pieces.length) out.push({ a: a.it, b: b.it, area, pieces });
    }
  }
  return out;
}

// The parts of a line (open polyline, PDF points) inside an area MultiPolygon: [[p, p, …], …].
export function clipLineToShape(line, mp) {
  const edges = [];
  for (const poly of mp) for (const ring of poly) for (let i = 0; i < ring.length - 1; i++) edges.push([ring[i], ring[i + 1]]);
  // A piece running along the edge (on the line between two areas) counts as outside, every time.
  const onEdge = (p) => edges.some(([c, d]) => {
    const dx = d[0] - c[0]; const dy = d[1] - c[1]; const L2 = dx * dx + dy * dy || 1;
    const t = Math.max(0, Math.min(1, ((p[0] - c[0]) * dx + (p[1] - c[1]) * dy) / L2));
    return Math.hypot(c[0] + dx * t - p[0], c[1] + dy * t - p[1]) < 1e-6;
  });
  const inside = (p) => !onEdge(p) && mp.some((poly) => inRing(p, poly[0]) && !poly.slice(1).some((h) => inRing(p, h)));
  const runs = [];
  let cur = null;
  for (let i = 0; i < line.length - 1; i++) {
    const a = line[i]; const b = line[i + 1];
    const ts = [0, 1];
    for (const [c, d] of edges) {
      const t = segCross(a, b, c, d);
      if (t != null) ts.push(t);
    }
    ts.sort((x, y) => x - y);
    for (let k = 0; k < ts.length - 1; k++) {
      const t0 = ts[k]; const t1 = ts[k + 1];
      if (t1 - t0 < 1e-12) continue;
      const at = (t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
      if (inside(at((t0 + t1) / 2))) {
        if (!cur) { cur = [at(t0)]; runs.push(cur); }
        cur.push(at(t1));
      } else cur = null;
    }
  }
  return runs.filter((r) => r.length >= 2);
}
function inRing(p, R) {
  let c = false;
  for (let i = 0, j = R.length - 1; i < R.length; j = i++) {
    if ((R[i][1] > p[1]) !== (R[j][1] > p[1]) && p[0] < ((R[j][0] - R[i][0]) * (p[1] - R[i][1])) / (R[j][1] - R[i][1]) + R[i][0]) c = !c;
  }
  return c;
}
function segCross(a, b, c, d) {
  const r = [b[0] - a[0], b[1] - a[1]]; const s = [d[0] - c[0], d[1] - c[1]];
  const den = r[0] * s[1] - r[1] * s[0];
  if (Math.abs(den) < 1e-12) return null;
  const t = ((c[0] - a[0]) * s[1] - (c[1] - a[1]) * s[0]) / den;
  const u = ((c[0] - a[0]) * r[1] - (c[1] - a[1]) * r[0]) / den;
  return t > 0 && t < 1 && u >= 0 && u <= 1 ? t : null;
}
