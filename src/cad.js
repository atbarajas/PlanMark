// CAD-style editing of markups: offset, trim, extend, break, join, explode, fillet, chamfer, divide,
// measure along, mirror and scale. Pure geometry in PDF points; main.js handles the clicks.
//
// A markup's outline is a list of pieces { a, b, r }: from point a to point b, straight (r = 0) or a
// circular arc with bend r (see geometry.js: how far the arc's middle stands off the chord, as a
// fraction of the chord; its sweep is -4·atan(2r)). An arc's bend depends only on its sweep, so an
// arc keeps its bend when it's offset, scaled or split into equal parts.
import { bendArc } from './geometry.js';

const sub = (a, b) => [a[0] - b[0], a[1] - b[1]];
const add = (a, b) => [a[0] + b[0], a[1] + b[1]];
const mul = (a, k) => [a[0] * k, a[1] * k];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1];
const cross = (a, b) => a[0] * b[1] - a[1] * b[0];
const len = (a) => Math.hypot(a[0], a[1]);
const unit = (a) => { const l = len(a) || 1; return [a[0] / l, a[1] / l]; };
const left = (a) => [-a[1], a[0]];
const TAU = Math.PI * 2;
const EPS = 1e-9;

const bendOf = (sweep) => -Math.tan(sweep / 4) / 2;

// ---- pieces ----

export function toPieces(pts, bend = null, closed = false) {
  const n = closed ? pts.length : pts.length - 1;
  const out = [];
  for (let i = 0; i < n; i++) out.push({ a: [...pts[i]], b: [...pts[(i + 1) % pts.length]], r: bend?.[i] || 0 });
  return out;
}

export function fromPieces(pieces, closed = false) {
  if (pieces.length > 1) pieces = pieces.filter((p) => len(sub(p.b, p.a)) > 1e-6); // no zero-length sides
  const pts = closed ? pieces.map((p) => [...p.a]) : [[...pieces[0].a], ...pieces.map((p) => [...p.b])];
  const bend = pieces.map((p) => p.r || 0);
  return bend.some((r) => Math.abs(r) > 1e-6) ? { pts, bend } : { pts, bend: null };
}

const arcOf = (p) => (Math.abs(p.r) > 1e-6 ? bendArc(p.a, p.b, p.r) : null);

export function pieceAt(p, t) {
  const A = arcOf(p);
  if (!A) return add(p.a, mul(sub(p.b, p.a), t));
  const ang = A.a0 + A.sweep * t;
  return [A.c[0] + A.R * Math.cos(ang), A.c[1] + A.R * Math.sin(ang)];
}

// Direction of travel at t.
export function pieceDir(p, t) {
  const A = arcOf(p);
  if (!A) return unit(sub(p.b, p.a));
  const ang = A.a0 + A.sweep * t;
  const s = Math.sign(A.sweep);
  return [-Math.sin(ang) * s, Math.cos(ang) * s];
}

export function pieceLength(p) {
  const A = arcOf(p);
  return A ? A.R * Math.abs(A.sweep) : len(sub(p.b, p.a));
}

export const pathLength = (pieces) => pieces.reduce((s, p) => s + pieceLength(p), 0);

// Splits a piece at t into two.
export function splitPiece(p, t) {
  const m = pieceAt(p, t);
  const A = arcOf(p);
  if (!A) return [{ a: [...p.a], b: m, r: 0 }, { a: m, b: [...p.b], r: 0 }];
  return [{ a: [...p.a], b: m, r: bendOf(A.sweep * t) }, { a: m, b: [...p.b], r: bendOf(A.sweep * (1 - t)) }];
}

// The part of a piece from t0 to t1 (t0 < t1).
function piecePart(p, t0, t1) {
  const a = pieceAt(p, t0);
  const b = pieceAt(p, t1);
  const A = arcOf(p);
  return { a, b, r: A ? bendOf(A.sweep * (t1 - t0)) : 0 };
}

// The nearest point on a piece to q: { t, pt, d }.
export function nearestOnPiece(p, q) {
  const A = arcOf(p);
  if (!A) {
    const v = sub(p.b, p.a);
    const L2 = dot(v, v);
    const t = L2 < EPS ? 0 : Math.max(0, Math.min(1, dot(sub(q, p.a), v) / L2));
    const pt = add(p.a, mul(v, t));
    return { t, pt, d: len(sub(q, pt)) };
  }
  const ang = Math.atan2(q[1] - A.c[1], q[0] - A.c[0]);
  let t = angleT(A, ang);
  if (t < 0 || t > 1) { // off the arc: the nearer end
    const da = len(sub(q, p.a));
    const db = len(sub(q, p.b));
    t = da < db ? 0 : 1;
  }
  const pt = pieceAt(p, t);
  return { t, pt, d: len(sub(q, pt)) };
}

// Where angle ang falls along an arc, as t (outside 0..1 when it's off the arc).
function angleT(A, ang) {
  const d = A.sweep > 0 ? ((ang - A.a0) % TAU + TAU) % TAU : -((((A.a0 - ang) % TAU) + TAU) % TAU);
  let t = d / A.sweep;
  if (t > 1 + 1e-9) { // near the start from the other side
    const alt = (A.sweep > 0 ? d - TAU : d + TAU) / A.sweep;
    if (Math.abs(alt) < Math.abs(t - 1)) t = alt;
  }
  return t;
}

// The nearest point on a path: { i (piece), t, pt, d, s (distance along the path) }.
export function nearestOnPath(pieces, q) {
  let best = null;
  let s = 0;
  pieces.forEach((p, i) => {
    const h = nearestOnPiece(p, q);
    if (!best || h.d < best.d) best = { i, t: h.t, pt: h.pt, d: h.d, s: s + pieceLength(p) * h.t };
    s += pieceLength(p);
  });
  return best;
}

// Where a piece crosses the segment q0-q1 (or, with ray, the ray from q0 through q1; with line, the
// whole line): [{ t (on the piece), u (on the segment) }].
export function crossPiece(p, q0, q1, { ray = false, line = false } = {}) {
  const out = [];
  const okU = (u) => (line ? true : ray ? u >= -1e-9 : u >= -1e-9 && u <= 1 + 1e-9);
  const A = arcOf(p);
  const v = sub(q1, q0);
  if (!A) {
    const w = sub(p.b, p.a);
    const den = cross(w, v);
    if (Math.abs(den) < EPS) return out;
    const d = sub(q0, p.a);
    const t = cross(d, v) / den;
    const u = cross(d, w) / den;
    if (t >= -1e-9 && t <= 1 + 1e-9 && okU(u)) out.push({ t: Math.max(0, Math.min(1, t)), u });
    return out;
  }
  // Line q0 + u·v against the circle.
  const f = sub(q0, A.c);
  const a = dot(v, v);
  const b = 2 * dot(f, v);
  const c = dot(f, f) - A.R * A.R;
  const disc = b * b - 4 * a * c;
  if (disc < 0 || a < EPS) return out;
  for (const u of [(-b - Math.sqrt(disc)) / (2 * a), (-b + Math.sqrt(disc)) / (2 * a)]) {
    if (!okU(u)) continue;
    const pt = add(q0, mul(v, u));
    const t = angleT(A, Math.atan2(pt[1] - A.c[1], pt[0] - A.c[0]));
    if (t >= -1e-9 && t <= 1 + 1e-9) out.push({ t: Math.max(0, Math.min(1, t)), u });
  }
  return out;
}

// Every place a path crosses the edges (flat [x1, y1, x2, y2, ...]), as distances along it, sorted.
export function crossings(pieces, edges) {
  const out = [];
  let s = 0;
  for (const p of pieces) {
    const L = pieceLength(p);
    // Only edges near the piece's box.
    const xs = [p.a[0], p.b[0]];
    const ys = [p.a[1], p.b[1]];
    const A = arcOf(p);
    if (A) { xs.push(A.c[0] - A.R, A.c[0] + A.R); ys.push(A.c[1] - A.R, A.c[1] + A.R); }
    const bx0 = Math.min(...xs) - 1; const bx1 = Math.max(...xs) + 1;
    const by0 = Math.min(...ys) - 1; const by1 = Math.max(...ys) + 1;
    for (let k = 0; k < edges.length; k += 4) {
      const x0 = edges[k]; const y0 = edges[k + 1]; const x1 = edges[k + 2]; const y1 = edges[k + 3];
      if (Math.max(x0, x1) < bx0 || Math.min(x0, x1) > bx1 || Math.max(y0, y1) < by0 || Math.min(y0, y1) > by1) continue;
      for (const h of crossPiece(p, [x0, y0], [x1, y1])) out.push(s + L * h.t);
    }
    s += L;
  }
  return out.sort((x, y) => x - y);
}

// The part of a path between distances s0 and s1 along it (s0 < s1).
export function subPath(pieces, s0, s1) {
  const out = [];
  let s = 0;
  for (const p of pieces) {
    const L = pieceLength(p);
    const a = Math.max(s0, s);
    const b = Math.min(s1, s + L);
    if (b - a > 1e-7 && L > 0) out.push(piecePart(p, (a - s) / L, (b - s) / L));
    s += L;
  }
  return out;
}

// The point (and direction) at distance s along a path.
export function pointAlong(pieces, s) {
  let acc = 0;
  for (const p of pieces) {
    const L = pieceLength(p);
    if (s <= acc + L + 1e-9) { const t = L ? Math.min(1, Math.max(0, (s - acc) / L)) : 0; return { pt: pieceAt(p, t), dir: pieceDir(p, t) }; }
    acc += L;
  }
  const p = pieces[pieces.length - 1];
  return { pt: [...p.b], dir: pieceDir(p, 1) };
}

// A closed path opened at distance s: the same loop, starting and ending there.
function openAt(pieces, s) {
  const L = pathLength(pieces);
  return [...subPath(pieces, s, L), ...subPath(pieces, 0, s)];
}

// ---- trim, break, extend ----

// Trims the part of a path around distance s back to the nearest crossings either side. Returns the
// paths that are left ([] when the whole thing goes, or null when nothing crosses it). A closed path
// comes back open.
export function trimPath(pieces, closed, s, cuts) {
  const L = pathLength(pieces);
  const tol = 1e-6;
  const xs = [...new Set(cuts.filter((x) => x > tol && x < L - tol).map((x) => Math.round(x * 1e6) / 1e6))];
  if (closed) {
    const all = [...new Set(cuts.map((x) => Math.round((((x % L) + L) % L) * 1e6) / 1e6))].sort((a, b) => a - b);
    if (all.length < 2) return null;
    let lo = all.filter((x) => x < s).pop();
    let hi = all.find((x) => x > s);
    if (lo === undefined) lo = all[all.length - 1] - L;
    if (hi === undefined) hi = all[0] + L;
    // What's left runs from hi round to lo.
    const loop = openAt(pieces, ((hi % L) + L) % L);
    return [subPath(loop, 0, ((lo - hi) % L + L) % L || L)];
  }
  const lo = xs.filter((x) => x < s).pop();
  const hi = xs.find((x) => x > s);
  if (lo === undefined && hi === undefined) return null;
  const out = [];
  if (lo !== undefined) out.push(subPath(pieces, 0, lo));
  if (hi !== undefined) out.push(subPath(pieces, hi, L));
  return out.filter((p) => p.length);
}

// Breaks a path between distances s0 and s1 (the same distance: splits it in two there).
export function breakPath(pieces, closed, s0, s1) {
  const L = pathLength(pieces);
  let [a, b] = s0 <= s1 ? [s0, s1] : [s1, s0];
  a = Math.max(0, a); b = Math.min(L, b);
  if (closed) {
    if (b - a < 1e-6) return [openAt(pieces, a)];
    return [subPath(openAt(pieces, b), 0, L - (b - a))];
  }
  return [subPath(pieces, 0, a), subPath(pieces, b, L)].filter((p) => p.length);
}

// Extends the end of a path nearer distance s straight on, to the nearest edge it would meet. Returns
// the new path, or null (nothing in the way, or that end is curved).
export function extendPath(pieces, s, edges) {
  const L = pathLength(pieces);
  const atStart = s < L / 2;
  const p = atStart ? pieces[0] : pieces[pieces.length - 1];
  if (arcOf(p)) return null;
  const end = atStart ? p.a : p.b;
  const dir = atStart ? unit(sub(p.a, p.b)) : unit(sub(p.b, p.a));
  const far = add(end, dir);
  let best = Infinity;
  for (let k = 0; k < edges.length; k += 4) {
    const e0 = [edges[k], edges[k + 1]];
    const e1 = [edges[k + 2], edges[k + 3]];
    const h = crossPiece({ a: e0, b: e1, r: 0 }, end, far, { ray: true });
    for (const x of h) if (x.u > 1e-4 && x.u < best) best = x.u;
  }
  if (!Number.isFinite(best)) return null;
  const to = add(end, mul(dir, best));
  const out = pieces.map((q) => ({ a: [...q.a], b: [...q.b], r: q.r }));
  if (atStart) out[0].a = to; else out[out.length - 1].b = to;
  return out;
}

// ---- join, explode, reverse ----

export const reversePath = (pieces) => pieces.slice().reverse().map((p) => ({ a: [...p.b], b: [...p.a], r: -p.r }));

// Joins paths that meet end to end (within tol) into as few as possible. Returns [{ pieces, from: [indexes] }].
export function joinPaths(paths, tol = 0.5) {
  const left2 = paths.map((p, i) => ({ pieces: p, from: [i] }));
  const near = (a, b) => len(sub(a, b)) <= tol;
  let merged = true;
  while (merged) {
    merged = false;
    outer: for (let i = 0; i < left2.length; i++) {
      for (let j = 0; j < left2.length; j++) {
        if (i === j) continue;
        const A = left2[i].pieces;
        const B = left2[j].pieces;
        const aS = A[0].a; const aE = A[A.length - 1].b;
        const bS = B[0].a; const bE = B[B.length - 1].b;
        let joined = null;
        if (near(aE, bS)) joined = [...A, ...B];
        else if (near(aE, bE)) joined = [...A, ...reversePath(B)];
        else if (near(aS, bE)) joined = [...B, ...A];
        else if (near(aS, bS)) joined = [...reversePath(B), ...A];
        if (!joined) continue;
        for (let k = 1; k < joined.length; k++) joined[k].a = [...joined[k - 1].b]; // close the small gaps
        left2[i] = { pieces: joined, from: [...left2[i].from, ...left2[j].from] };
        left2.splice(j, 1);
        merged = true;
        break outer;
      }
    }
  }
  return left2;
}

// ---- offset ----

// A copy of the path d points to its left (negative: to its right), corners kept sharp (mitred;
// very sharp ones are cut off). Arcs stay arcs. Returns null if an arc would shrink away.
export function offsetPath(pieces, closed, d) {
  const off = [];
  for (const p of pieces) {
    const A = arcOf(p);
    if (!A) {
      const n = left(unit(sub(p.b, p.a)));
      off.push({ a: add(p.a, mul(n, d)), b: add(p.b, mul(n, d)), r: 0 });
    } else {
      // Left of the direction of travel on an arc is toward the centre when it turns left.
      const s = Math.sign(A.sweep);
      const R2 = A.R + s * -d;
      if (R2 <= 1e-6) return null;
      const ra = unit(sub(p.a, A.c));
      const rb = unit(sub(p.b, A.c));
      off.push({ a: add(A.c, mul(ra, R2)), b: add(A.c, mul(rb, R2)), r: p.r });
    }
  }
  // Meet at the corners.
  const out = [];
  const n = off.length;
  for (let i = 0; i < n; i++) {
    const cur = off[i];
    out.push(cur);
    const last = i === n - 1;
    if (last && !closed) break;
    const nxt = off[(i + 1) % n];
    if (len(sub(cur.b, nxt.a)) < 0.05) { nxt.a = [...cur.b]; continue; } // already meet (a smooth bend)
    if (!cur.r && !nxt.r) {
      const v1 = sub(cur.b, cur.a);
      const v2 = sub(nxt.b, nxt.a);
      const den = cross(v1, v2);
      const corner = pieces[i].b;
      if (Math.abs(den) > EPS) {
        const t = cross(sub(nxt.a, cur.a), v2) / den;
        const X = add(cur.a, mul(v1, t));
        if (len(sub(X, corner)) <= Math.abs(d) * 4) { cur.b = X; nxt.a = [...X]; continue; }
      }
    }
    out.push({ a: [...cur.b], b: [...nxt.a], r: 0 }); // a short side across the corner
  }
  if (closed && out.length) out[0].a = [...out[out.length - 1].b];
  return out;
}

// Which side of a path q is: +1 left, -1 right; and how far.
export function sideOf(pieces, q) {
  const h = nearestOnPath(pieces, q);
  const dir = pieceDir(pieces[h.i], h.t);
  return { side: cross(dir, sub(q, h.pt)) >= 0 ? 1 : -1, d: h.d };
}

// ---- fillet and chamfer ----

// Corner of two straight pieces p1, p2 (picked near q1, q2): the point P where their lines meet, and
// the unit directions from P toward the parts that stay.
export function cornerOf(p1, q1, p2, q2) {
  const v1 = sub(p1.b, p1.a);
  const v2 = sub(p2.b, p2.a);
  const den = cross(v1, v2);
  if (Math.abs(den) < EPS * len(v1) * len(v2)) return null; // parallel
  const t = cross(sub(p2.a, p1.a), v2) / den;
  const P = add(p1.a, mul(v1, t));
  const proj = (p, q) => { const v = sub(p.b, p.a); return add(p.a, mul(v, dot(sub(q, p.a), v) / dot(v, v))); };
  const u1 = unit(sub(proj(p1, q1), P));
  const u2 = unit(sub(proj(p2, q2), P));
  return { P, u1, u2 };
}

// The fillet of radius R in a corner: tangent points T1, T2 and the arc's bend from T1 to T2.
export function filletArc(c, R) {
  const cosT = Math.max(-1, Math.min(1, dot(c.u1, c.u2)));
  const theta = Math.acos(cosT);
  if (theta < 1e-6 || Math.PI - theta < 1e-6) return null;
  const t = R / Math.tan(theta / 2);
  const T1 = add(c.P, mul(c.u1, t));
  const T2 = add(c.P, mul(c.u2, t));
  const mag = Math.tan((Math.PI - theta) / 4) / 2;
  const m = mul(add(T1, T2), 0.5);
  const chord = sub(T2, T1);
  const sign = dot(left(unit(chord)), sub(c.P, m)) >= 0 ? 1 : -1; // bulges toward the corner
  return { T1, T2, r: sign * mag, t };
}

// ---- along a path ----

// Points dividing a path into n equal parts (n - 1 points, not the ends).
export function dividePoints(pieces, n) {
  const L = pathLength(pieces);
  const out = [];
  for (let k = 1; k < n; k++) out.push(pointAlong(pieces, (L * k) / n).pt);
  return out;
}

// Points every `step` along a path from its start (not the start itself).
export function measurePoints(pieces, step, max = 2000) {
  const L = pathLength(pieces);
  const out = [];
  for (let s = step; s < L - 1e-6 && out.length < max; s += step) out.push(pointAlong(pieces, s).pt);
  return out;
}

// ---- transforms ----

// Reflection across the line through m0 and m1, as an affine map [a, b, c, d, e, f].
export function mirrorMatrix(m0, m1) {
  const u = unit(sub(m1, m0));
  const a = u[0] * u[0] - u[1] * u[1];
  const b = 2 * u[0] * u[1];
  const M = [a, b, b, -a];
  return [M[0], M[1], M[2], M[3], m0[0] - (M[0] * m0[0] + M[2] * m0[1]), m0[1] - (M[1] * m0[0] + M[3] * m0[1])];
}

export const scaleAbout = (o, k) => [k, 0, 0, k, o[0] * (1 - k), o[1] * (1 - k)];
