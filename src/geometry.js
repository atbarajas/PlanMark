// Pure geometry helpers. All coordinates are PDF user space (points, y up) unless noted.

export const uid = () => Math.random().toString(36).slice(2, 10);

export const normRect = (a, b) => [
  Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[0], b[0]), Math.max(a[1], b[1]),
];
export const rectContains = (r, p) => p[0] >= r[0] && p[0] <= r[2] && p[1] >= r[1] && p[1] <= r[3];
export const rectArea = (r) => (r[2] - r[0]) * (r[3] - r[1]);
export const rectCorners = (r) => [[r[0], r[1]], [r[2], r[1]], [r[2], r[3]], [r[0], r[3]]];
export const dist = (a, b) => Math.hypot(b[0] - a[0], b[1] - a[1]);
export const expand = (r, m) => [r[0] - m, r[1] - m, r[2] + m, r[3] + m];

export function bbox(pts) {
  const xs = pts.map((p) => p[0]);
  const ys = pts.map((p) => p[1]);
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
}

export const normRot = (r) => (((Math.round(r / 90) * 90) % 360) + 360) % 360;

// Unit vectors, in PDF space, of the on-screen "right" (U) and "up" (V) directions for a page
// with the given /Rotate. Lets text and boxes stay upright on rotated sheets.
export function axes(rot) {
  switch (normRot(rot)) {
    case 0: return { U: [1, 0], V: [0, 1] };
    case 90: return { U: [0, 1], V: [-1, 0] };
    case 180: return { U: [-1, 0], V: [0, -1] };
    default: return { U: [0, -1], V: [1, 0] };
  }
}

// Upright frame of a PDF rect: origin is the corner that appears top-left on screen,
// w/h are the on-screen width/height in points.
export function frame(rect, rot) {
  const [x1, y1, x2, y2] = rect;
  const r = normRot(rot);
  const o = r === 0 ? [x1, y2] : r === 90 ? [x1, y1] : r === 180 ? [x2, y1] : [x2, y2];
  const upright = r % 180 === 0;
  return { o, w: upright ? x2 - x1 : y2 - y1, h: upright ? y2 - y1 : x2 - x1, rot: r };
}

export function frameRect(o, w, h, rot) {
  const { U, V } = axes(rot);
  return bbox([
    o,
    [o[0] + U[0] * w, o[1] + U[1] * w],
    [o[0] - V[0] * h, o[1] - V[1] * h],
    [o[0] + U[0] * w - V[0] * h, o[1] + U[1] * w - V[1] * h],
  ]);
}

// Matrix mapping upright local coords (u right, v up) at origin o into PDF space.
export function frameMatrix(o, rot) {
  const { U, V } = axes(rot);
  return [U[0], U[1], V[0], V[1], o[0], o[1]];
}

export const applyM = (m, [u, v]) => [m[0] * u + m[2] * v + m[4], m[1] * u + m[3] * v + m[5]];

// Where a callout leader leaves its box: the middle of the side facing the tip (one of the box's 4
// side nodes), so the arrows stay neat and attached when the box moves or resizes.
export function leaderStart(rect, tip) {
  const [x1, y1, x2, y2] = rect;
  const cx = (x1 + x2) / 2;
  const cy = (y1 + y2) / 2;
  const dx = tip[0] < x1 ? x1 - tip[0] : tip[0] > x2 ? tip[0] - x2 : 0;
  const dy = tip[1] < y1 ? y1 - tip[1] : tip[1] > y2 ? tip[1] - y2 : 0;
  if (!dx && !dy) return [cx, cy];
  if (dx >= dy) return [tip[0] < x1 ? x1 : x2, cy];
  return [cx, tip[1] < y1 ? y1 : y2];
}

// A callout leader's path from the box toward the tip: it leaves the middle of the side facing the
// tip, runs straight out from that side for a short jog (up to `jog`, at most half the way), then
// angles off to the tip. Returns [start, knee], or [start] when the tip overlaps the box.
// A `knee` you've dragged into place wins: the leader then leaves the middle of the side facing it.
export function leaderPath(rect, tip, jog, knee, full = false) { // (full: the whole jog, up to the tip)
  const [x1, y1, x2, y2] = rect;
  if (knee) {
    const kx = knee[0] < x1 ? x1 - knee[0] : knee[0] > x2 ? knee[0] - x2 : 0;
    const ky = knee[1] < y1 ? y1 - knee[1] : knee[1] > y2 ? knee[1] - y2 : 0;
    if (kx > 0 || ky > 0) return [leaderStart(rect, knee), knee];
  }
  const start = leaderStart(rect, tip);
  let n = null;
  if (start[0] === x1 && tip[0] < x1) n = [-1, 0];
  else if (start[0] === x2 && tip[0] > x2) n = [1, 0];
  else if (start[1] === y1 && tip[1] < y1) n = [0, -1];
  else if (start[1] === y2 && tip[1] > y2) n = [0, 1];
  if (!n) return [start];
  const along = (tip[0] - start[0]) * n[0] + (tip[1] - start[1]) * n[1];
  const j = Math.min(jog, full ? along : along / 2);
  return j > 0.5 ? [start, [start[0] + n[0] * j, start[1] + n[1] * j]] : [start];
}

// ---------- bent (arc) segments ----------
// it.bend[i]: segment i (from pts[i] to the next point; for a closed shape the last one closes it)
// bends into a circular arc. The value is how far the arc's middle stands off the straight line, as a
// fraction of the line's length, positive to the left as you go along it. 0 or missing: straight.
// Being a fraction, it survives moving, turning and resizing.

// The arc of one bent segment: centre, radius, start angle and sweep (radians), or null if straight.
export function bendArc(p0, p1, r) {
  const c = dist(p0, p1);
  if (!r || Math.abs(r) < 1e-4 || c < 1e-9) return null;
  const h = r * c;
  const n = [-(p1[1] - p0[1]) / c, (p1[0] - p0[0]) / c];
  const R = (c * c / 4 + h * h) / (2 * Math.abs(h));
  const m = [(p0[0] + p1[0]) / 2, (p1[1] + p0[1]) / 2];
  const k = h - Math.sign(h) * R;
  const ctr = [m[0] + n[0] * k, m[1] + n[1] * k];
  return { c: ctr, R, a0: Math.atan2(p0[1] - ctr[1], p0[0] - ctr[0]), sweep: -4 * Math.atan(2 * r) };
}

// The point at the middle of a segment's arc (where its bend handle sits).
export function bendMid(p0, p1, r) {
  const c = dist(p0, p1);
  const m = [(p0[0] + p1[0]) / 2, (p0[1] + p1[1]) / 2];
  if (!r || c < 1e-9) return m;
  return [m[0] - ((p1[1] - p0[1]) / c) * r * c, m[1] + ((p1[0] - p0[0]) / c) * r * c];
}

// The bend that puts a segment's middle through point q.
export function bendThrough(p0, p1, q) {
  const c = dist(p0, p1);
  if (c < 1e-9) return 0;
  const n = [-(p1[1] - p0[1]) / c, (p1[0] - p0[0]) / c];
  const m = [(p0[0] + p1[0]) / 2, (p0[1] + p1[1]) / 2];
  return ((q[0] - m[0]) * n[0] + (q[1] - m[1]) * n[1]) / c;
}

export const hasBends = (it) => Array.isArray(it.bend) && it.bend.some((b) => b && Math.abs(b) >= 1e-4);

// A shape's outline with its bent segments as many short steps (for lengths, areas, labels).
// step: angle between points along an arc. Drawing uses 2°; measuring passes FINE_ARC for exact quantities.
export const FINE_ARC = Math.PI / 720;
export function bentPoints(pts, bend, closed = false, step = Math.PI / 90) {
  if (!Array.isArray(bend) || !bend.some((b) => b)) return pts;
  const out = [pts[0]];
  const n = closed ? pts.length : pts.length - 1;
  for (let i = 0; i < n; i++) {
    const p0 = pts[i];
    const p1 = pts[(i + 1) % pts.length];
    const a = bendArc(p0, p1, bend[i]);
    if (a) {
      const steps = Math.max(2, Math.ceil(Math.abs(a.sweep) / step));
      for (let k = 1; k < steps; k++) {
        const t = a.a0 + (a.sweep * k) / steps;
        out.push([a.c[0] + a.R * Math.cos(t), a.c[1] + a.R * Math.sin(t)]);
      }
    }
    if (!closed || i < n - 1) out.push(p1);
  }
  return out;
}
