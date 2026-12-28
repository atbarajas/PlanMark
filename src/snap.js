// Snap to the drawing's own linework: endpoints, intersections, midpoints, and nearest point
// on a line. Geometry comes from the PDF's vector paths (PDF.js operator list), in PDF user space.
import { OPS } from '../vendor/pdf.min.mjs';

const CELL = 24;                 // spatial grid cell size (pt)
const MAX_SEGMENTS = 1200000;    // safety cap for very dense sheets
// Past this many, only pieces at least TINY long are kept (the strokes of text drawn as lines, hatch
// dashes…), so a busy sheet still snaps everywhere instead of stopping partway down the page.
const SOFT_SEGMENTS = 400000;
const TINY = 2;
const CURVE_STEPS = 8;
const START = 1;                 // flags: segment start / end is a real vertex
const END = 2;
const CURVE = 4;                 // piece of a flattened curve (no midpoint snap)

const PAINT = new Set([
  OPS.stroke, OPS.closeStroke, OPS.fill, OPS.eoFill, OPS.fillStroke, OPS.eoFillStroke,
  OPS.closeFillStroke, OPS.closeEOFillStroke,
]);

const compose = (A, B) => [
  A[0] * B[0] + A[2] * B[1], A[1] * B[0] + A[3] * B[1],
  A[0] * B[2] + A[2] * B[3], A[1] * B[2] + A[3] * B[3],
  A[0] * B[4] + A[2] * B[5] + A[4], A[1] * B[4] + A[3] * B[5] + A[5],
];

const TAU = Math.PI * 2;
const normA = (a) => ((a % TAU) + TAU) % TAU;
// Whether angle a is on the arc swept from a0 to a1 (counterclockwise, a1 - a0 up to a full turn).
function onArc(a, a0, a1) {
  if (a1 - a0 >= TAU - 1e-6) return true;
  return normA(a - a0) <= normA(a1 - a0) + 1e-6;
}

// The circle a cubic Bezier piece follows, if it's an arc (as CAD programs draw circles and arcs):
// [cx, cy, r, a0, a1] with the arc swept counterclockwise from a0 to a1, or null.
export function bezierArc(p0, p1, p2, p3, bez) {
  const m = bez(p0, p1, p2, p3, 0.5);
  const ax = p0[0]; const ay = p0[1];
  const bx = m[0]; const by = m[1];
  const cx = p3[0]; const cy = p3[1];
  const d = 2 * (ax * (by - cy) + bx * (cy - ay) + cx * (ay - by));
  if (Math.abs(d) < 1e-9) return null;
  const a2 = ax * ax + ay * ay;
  const b2 = bx * bx + by * by;
  const c2 = cx * cx + cy * cy;
  const ox = (a2 * (by - cy) + b2 * (cy - ay) + c2 * (ay - by)) / d;
  const oy = (a2 * (cx - bx) + b2 * (ax - cx) + c2 * (bx - ax)) / d;
  const r = Math.hypot(ax - ox, ay - oy);
  if (!(r > 0.5) || r > 5000) return null;
  for (const t of [0.25, 0.75]) { // a true arc stays on the circle all the way
    const q = bez(p0, p1, p2, p3, t);
    if (Math.abs(Math.hypot(q[0] - ox, q[1] - oy) - r) > Math.max(0.05, r * 0.01)) return null;
  }
  const s0 = Math.atan2(ay - oy, ax - ox);
  const s1 = Math.atan2(cy - oy, cx - ox);
  const sm = Math.atan2(by - oy, bx - ox);
  // Which way round: counterclockwise from s0 passes the middle before s1, or the other way.
  const ccw = normA(sm - s0) < normA(s1 - s0);
  return ccw ? [ox, oy, r, s0, s0 + normA(s1 - s0)] : [ox, oy, r, s1, s1 + normA(s0 - s1)];
}

export const SNAP_CURVE = CURVE; // flag for the pieces of a curved markup side (opts.segs)

export class SnapIndex {
  constructor() {
    this.segs = [];        // x1, y1, x2, y2 repeated
    this.flags = [];
    this.grid = new Map(); // "ix,iy" -> segment indices
    this.pts = [];         // x, y repeated: centres and quadrant points
    this.ptKinds = [];
    this.ptGrid = new Map();
    this.circles = [];     // [cx, cy, r]: arcs and circles (for tangents)
    this.seen = new Set();
  }

  addPoint(x, y, kind) {
    const key = `${kind}:${Math.round(x * 4)},${Math.round(y * 4)}`;
    if (this.seen.has(key) || this.ptKinds.length >= MAX_SEGMENTS / 4) return;
    this.seen.add(key);
    const i = this.ptKinds.length;
    this.pts.push(x, y);
    this.ptKinds.push(kind);
    const g = `${Math.floor(x / CELL)},${Math.floor(y / CELL)}`;
    const cell = this.ptGrid.get(g);
    if (cell) cell.push(i); else this.ptGrid.set(g, [i]);
  }

  // An arc or circle: its centre, and the quadrant points (east, north, west, south) it passes.
  addCircle(cx, cy, r, a0, a1) {
    const key = `c:${Math.round(cx * 2)},${Math.round(cy * 2)},${Math.round(r * 2)}`;
    if (!this.seen.has(key)) { this.seen.add(key); this.circles.push([cx, cy, r]); }
    this.addPoint(cx, cy, 'Center');
    for (let q = 0; q < 4; q++) {
      const a = (q * Math.PI) / 2;
      if (onArc(a, a0, a1)) this.addPoint(cx + r * Math.cos(a), cy + r * Math.sin(a), 'Quadrant');
    }
  }

  get count() { return this.flags.length; }

  add(x1, y1, x2, y2, flag) {
    if (this.flags.length >= MAX_SEGMENTS) return;
    if (Math.abs(x1 - x2) < 1e-6 && Math.abs(y1 - y2) < 1e-6) return;
    const len = Math.hypot(x2 - x1, y2 - y1);
    if (this.flags.length >= SOFT_SEGMENTS && len < TINY) return;
    const i = this.flags.length;
    this.segs.push(x1, y1, x2, y2);
    this.flags.push(flag);
    // Register the segment in every grid cell it passes through (sampled every half cell).
    const n = Math.max(1, Math.ceil(len / (CELL / 2)));
    let last = '';
    for (let k = 0; k <= n; k++) {
      const key = `${Math.floor((x1 + ((x2 - x1) * k) / n) / CELL)},${Math.floor((y1 + ((y2 - y1) * k) / n) / CELL)}`;
      if (key === last) continue;
      last = key;
      const cell = this.grid.get(key);
      if (!cell) this.grid.set(key, [i]);
      else if (cell[cell.length - 1] !== i) cell.push(i);
    }
  }

  near(p, tol) {
    const out = new Set();
    const x0 = Math.floor((p[0] - tol) / CELL);
    const x1 = Math.floor((p[0] + tol) / CELL);
    const y0 = Math.floor((p[1] - tol) / CELL);
    const y1 = Math.floor((p[1] + tol) / CELL);
    for (let x = x0; x <= x1; x++) {
      for (let y = y0; y <= y1; y++) {
        const cell = this.grid.get(`${x},${y}`);
        if (cell) for (const i of cell) out.add(i);
      }
    }
    return [...out];
  }

  // Best snap within `tol` of p. Points (ends, crossings, midpoints, centres, quadrants) win over
  // perpendicular and tangent, which win over "nearest on line"; among points the nearest one wins,
  // so a midpoint can be had even close to a corner or a crossing (ties go to ends and crossings).
  // `extra` are additional candidates from markups: [x, y] (a markup point) or [x, y, kind].
  // `off`: kinds to leave out (Snap settings), e.g. new Set(['Midpoint']).
  //
  // opts.from: the point the line being drawn starts at. Then a point can also snap where a line
  // from it meets a line at a right angle (Perpendicular) or just touches a circle (Tangent).
  // opts.segs: more lines to snap to, the sides of markups drawn on the page: [x1, y1, x2, y2, flags,
  // curve] each (flags as for the drawing's own; CURVE for the pieces of a curved side, and curve an
  // id that's the same for all the pieces of one curve). They get midpoints,
  // "on line", perpendicular, and crossings with each other and with the drawing's lines.
  query(p, tol, extra = [], off = null, { from = null, segs = null } = {}) {
    // The lines near the pointer, copied out: s (x1, y1, x2, y2 each), their flags, and seq (where
    // each came from, so neighbouring pieces of one flattened curve are known).
    const s = [];
    const flags = [];
    const seq = [];
    const curveOf = []; // which curve a markup's piece belongs to (-1: the drawing's own lines)
    for (const i of this.near(p, tol)) {
      s.push(this.segs[4 * i], this.segs[4 * i + 1], this.segs[4 * i + 2], this.segs[4 * i + 3]);
      flags.push(this.flags[i]);
      seq.push(i);
      curveOf.push(-1);
    }
    if (segs) {
      for (let k = 0; k < segs.length; k++) {
        const [ax, ay, bx, by, f, curve = -1] = segs[k];
        if (Math.abs(ax - bx) < 1e-9 && Math.abs(ay - by) < 1e-9) continue;
        if (Math.max(ax, bx) < p[0] - tol || Math.min(ax, bx) > p[0] + tol || Math.max(ay, by) < p[1] - tol || Math.min(ay, by) > p[1] + tol) continue;
        s.push(ax, ay, bx, by);
        flags.push(f || 0);
        seq.push(-1e9 - k);
        curveOf.push(curve);
      }
    }
    const ids = flags.map((_, i) => i);
    let best = null;
    const consider = (x, y, kind, rank) => {
      if (off?.has(kind) || (kind === 'Markup point' && off?.has('Endpoint'))) return; // (Endpoints off: markups' ends too)
      const d = Math.hypot(x - p[0], y - p[1]);
      if (d > tol) return;
      // Ends and crossings come first on an exact tie (a midpoint lying on a corner, say).
      const lead = kind === 'Endpoint' || kind === 'Intersection' || kind === 'Markup point';
      if (!best || rank < best.rank || (rank === best.rank && (d < best.d - 1e-9 || (lead && !best.lead && d <= best.d + 1e-9)))) best = { pt: [x, y], kind, rank, d, lead };
    };
    for (const q of extra) consider(q[0], q[1], q[2] || 'Markup point', 0);
    // Centres and quadrant points.
    const gx0 = Math.floor((p[0] - tol) / CELL);
    const gx1 = Math.floor((p[0] + tol) / CELL);
    const gy0 = Math.floor((p[1] - tol) / CELL);
    const gy1 = Math.floor((p[1] + tol) / CELL);
    for (let gx = gx0; gx <= gx1; gx++) {
      for (let gy = gy0; gy <= gy1; gy++) {
        for (const i of this.ptGrid.get(`${gx},${gy}`) || []) consider(this.pts[2 * i], this.pts[2 * i + 1], this.ptKinds[i], 0);
      }
    }
    if (from) {
      // Perpendicular: the foot of a line from `from` square to a nearby line.
      for (const i of ids) {
        const [ax, ay, bx, by] = [s[4 * i], s[4 * i + 1], s[4 * i + 2], s[4 * i + 3]];
        const dx = bx - ax;
        const dy = by - ay;
        const t = ((from[0] - ax) * dx + (from[1] - ay) * dy) / (dx * dx + dy * dy);
        if (t >= 0 && t <= 1) consider(ax + dx * t, ay + dy * t, 'Perpendicular', 1);
      }
      // Tangent: where a line from `from` just touches a circle near the pointer.
      for (const [cx, cy, r] of this.circles) {
        const d = Math.hypot(from[0] - cx, from[1] - cy);
        if (d <= r * 1.0001 || Math.abs(Math.hypot(p[0] - cx, p[1] - cy) - r) > tol) continue;
        const base = Math.atan2(from[1] - cy, from[0] - cx);
        const off2 = Math.acos(r / d);
        for (const a of [base + off2, base - off2]) consider(cx + r * Math.cos(a), cy + r * Math.sin(a), 'Tangent', 1);
      }
    }
    for (const i of ids) {
      const f = flags[i];
      const [ax, ay, bx, by] = [s[4 * i], s[4 * i + 1], s[4 * i + 2], s[4 * i + 3]];
      if (f & START) consider(ax, ay, 'Endpoint', 0);
      if (f & END) consider(bx, by, 'Endpoint', 0);
      if (!(f & CURVE)) consider((ax + bx) / 2, (ay + by) / 2, 'Midpoint', 0);
      const dx = bx - ax;
      const dy = by - ay;
      const t = Math.max(0, Math.min(1, ((p[0] - ax) * dx + (p[1] - ay) * dy) / (dx * dx + dy * dy)));
      consider(ax + dx * t, ay + dy * t, 'On line', 2);
    }
    // Intersections between nearby segments: the ones closest to the pointer (in a busy spot there
    // can be hundreds; checking them in storage order missed the crossing under the pointer).
    let near = ids;
    if (ids.length > 160) {
      const dd = new Map();
      for (const i of ids) {
        const [ax, ay, bx, by] = [s[4 * i], s[4 * i + 1], s[4 * i + 2], s[4 * i + 3]];
        const dx = bx - ax; const dy = by - ay;
        const t = Math.max(0, Math.min(1, ((p[0] - ax) * dx + (p[1] - ay) * dy) / (dx * dx + dy * dy || 1)));
        dd.set(i, Math.hypot(ax + dx * t - p[0], ay + dy * t - p[1]));
      }
      near = ids.filter((i) => dd.get(i) <= tol).sort((a, b) => dd.get(a) - dd.get(b)).slice(0, 160);
    }
    const lim = near.length;
    for (let m = 0; m < lim; m++) {
      const i = near[m];
      const [ax, ay, bx, by] = [s[4 * i], s[4 * i + 1], s[4 * i + 2], s[4 * i + 3]];
      for (let n = m + 1; n < lim; n++) {
        const j = near[n];
        // Neighbouring pieces of one flattened curve meet end to end: not a crossing.
        // (A markup's curves each have their own id: two curved sides meeting are not one curve.)
        if (Math.abs(seq[i] - seq[j]) === 1 && flags[i] & CURVE && flags[j] & CURVE && curveOf[i] === curveOf[j]) continue;
        const [cx, cy, ex, ey] = [s[4 * j], s[4 * j + 1], s[4 * j + 2], s[4 * j + 3]];
        const den = (bx - ax) * (ey - cy) - (by - ay) * (ex - cx);
        if (Math.abs(den) < 1e-9) continue;
        const t = ((cx - ax) * (ey - cy) - (cy - ay) * (ex - cx)) / den;
        const u = ((cx - ax) * (by - ay) - (cy - ay) * (bx - ax)) / den;
        if (t < -1e-6 || t > 1 + 1e-6 || u < -1e-6 || u > 1 + 1e-6) continue;
        consider(ax + (bx - ax) * t, ay + (by - ay) * t, 'Intersection', 0);
      }
    }
    if (best) delete best.lead;
    return best;
  }
}

// Builds the index for a PDF.js page from its stroked/filled vector paths (clip paths are skipped).
// Only what shows on the page snaps: not layers that are turned off (opts.oc, the layer settings),
// not linework the PDF clips away (CAD xrefs cut to a viewport) or that lies off the page, and not
// white or see-through lines. opts.annotationMode: the same annotations as the page shows.
const isWhite = (a) => {
  if (!a || !a.length) return false;
  if (typeof a[0] === 'string') return /^#?f{6}$/i.test(a[0]);
  if (a.length < 3) return false;
  const top = a.slice(0, 3).every((v) => v <= 1) && a.some((v) => v > 0 && v < 1) ? 1 : 255;
  return a.slice(0, 3).every((v) => v >= top * 0.985);
};
export async function buildSnapIndex(pdfPage, opts = {}) {
  const { fnArray, argsArray } = await pdfPage.getOperatorList(opts.annotationMode != null ? { annotationMode: opts.annotationMode } : undefined);
  // Reading the drawing commands also decodes the page's pictures, which PDF.js keeps until told
  // otherwise (in Windows' Edge, about 150 MB a sheet on a big plan set). Only the lines are needed.
  pdfPage.cleanup();
  const index = new SnapIndex();
  let ctm = [1, 0, 0, 1, 0, 0];
  const stack = [];
  // Graphics state that decides whether a path shows: clip box (PDF user space), white / clear ink.
  const v = pdfPage.view || [-1e9, -1e9, 1e9, 1e9];
  let gs = { clip: [Math.min(v[0], v[2]), Math.min(v[1], v[3]), Math.max(v[0], v[2]), Math.max(v[1], v[3])], sWhite: false, fWhite: false, sClear: false, fClear: false };
  let clipNext = false;
  // Marked content: depth inside a layer that is turned off.
  const mc = [];
  let hiddenDepth = 0;
  const ocOff = (props) => { try { return !!opts.oc && !opts.oc.isVisible(props); } catch { return false; } };
  const inClip = (x1, y1, x2, y2, c = gs.clip, m = 0.5) => Math.max(x1, x2) >= c[0] - m && Math.min(x1, x2) <= c[2] + m && Math.max(y1, y2) >= c[1] - m && Math.min(y1, y2) <= c[3] + m;
  const STROKES = new Set([OPS.stroke, OPS.closeStroke]);
  const FILLS = new Set([OPS.fill, OPS.eoFill]);
  let pending = [];
  let pendingArcs = [];
  let pendingCentres = [];
  // A straight line drawn in several pieces end to end (CAD programs often write one line, or the
  // side of a shape, that way): the middle of the whole line is a midpoint too, not only each piece's.
  let pendingMids = [];
  let run = null; // { a, b, n }: start and end of the straight run so far, and its piece count
  const endRun = () => {
    if (run && run.n >= 2) pendingMids.push([(run.a[0] + run.b[0]) / 2, (run.a[1] + run.b[1]) / 2]);
    run = null;
  };
  const extendRun = (a, b) => {
    if (run && Math.abs(a[0] - run.b[0]) < 1e-6 && Math.abs(a[1] - run.b[1]) < 1e-6) {
      const ux = run.b[0] - run.a[0]; const uy = run.b[1] - run.a[1];
      const vx = b[0] - a[0]; const vy = b[1] - a[1];
      const lu = Math.hypot(ux, uy); const lv = Math.hypot(vx, vy);
      // Same direction, and the new end no further than a twentieth of a point off the line.
      if (lu > 0 && lv > 0 && ux * vx + uy * vy > 0 && Math.abs(ux * (b[1] - run.a[1]) - uy * (b[0] - run.a[0])) / lu < 0.05) {
        run = { a: run.a, b, n: run.n + 1 };
        return;
      }
    }
    endRun();
    run = { a, b, n: 1 };
  };
  // The current subpath's corners: when it closes, its middle is a snap point (Center).
  let sub = [];
  const closeSub = () => {
    if (sub.length >= 3 && sub.length <= 64) {
      let a = 0; let cx = 0; let cy = 0;
      for (let k = 0; k < sub.length; k++) {
        const [x0, y0] = sub[k];
        const [x1, y1] = sub[(k + 1) % sub.length];
        const f = x0 * y1 - x1 * y0;
        a += f; cx += (x0 + x1) * f; cy += (y0 + y1) * f;
      }
      if (Math.abs(a) > 1e-3) pendingCentres.push([cx / (3 * a), cy / (3 * a)]);
    }
    sub = [];
  };

  const T = (x, y) => [ctm[0] * x + ctm[2] * y + ctm[4], ctm[1] * x + ctm[3] * y + ctm[5]];
  const bez = (p0, p1, p2, p3, t) => {
    const u = 1 - t;
    return [
      u * u * u * p0[0] + 3 * u * u * t * p1[0] + 3 * u * t * t * p2[0] + t * t * t * p3[0],
      u * u * u * p0[1] + 3 * u * u * t * p1[1] + 3 * u * t * t * p2[1] + t * t * t * p3[1],
    ];
  };

  function readPath(ops, c) {
    let j = 0;
    let cur = null;
    let start = null;
    const line = (a, b) => { pending.push([...a, ...b, START | END]); extendRun(a, b); };
    const curve = (p0, p1, p2, p3) => {
      endRun();
      const arc = bezierArc(p0, p1, p2, p3, bez);
      if (arc) pendingArcs.push(arc);
      sub.push(p3);
      let prev = p0;
      for (let k = 1; k <= CURVE_STEPS; k++) {
        const q = bez(p0, p1, p2, p3, k / CURVE_STEPS);
        pending.push([...prev, ...q, CURVE | (k === 1 ? START : 0) | (k === CURVE_STEPS ? END : 0)]);
        prev = q;
      }
    };
    for (const op of ops) {
      switch (op) {
        case OPS.moveTo: endRun(); cur = T(c[j], c[j + 1]); start = cur; sub = [cur]; j += 2; break;
        case OPS.lineTo: { const p = T(c[j], c[j + 1]); j += 2; if (cur) line(cur, p); cur = p; sub.push(p); break; }
        case OPS.curveTo: {
          const [p1, p2, p3] = [T(c[j], c[j + 1]), T(c[j + 2], c[j + 3]), T(c[j + 4], c[j + 5])];
          j += 6;
          if (cur) curve(cur, p1, p2, p3);
          cur = p3;
          break;
        }
        case OPS.curveTo2: { // first control point = current point
          const [p2, p3] = [T(c[j], c[j + 1]), T(c[j + 2], c[j + 3])];
          j += 4;
          if (cur) curve(cur, cur, p2, p3);
          cur = p3;
          break;
        }
        case OPS.curveTo3: { // second control point = end point
          const [p1, p3] = [T(c[j], c[j + 1]), T(c[j + 2], c[j + 3])];
          j += 4;
          if (cur) curve(cur, p1, p3, p3);
          cur = p3;
          break;
        }
        case OPS.closePath: if (cur && start) line(cur, start); cur = start; closeSub(); break;
        case OPS.rectangle: {
          const [x, y, w, h] = [c[j], c[j + 1], c[j + 2], c[j + 3]];
          j += 4;
          const q = [T(x, y), T(x + w, y), T(x + w, y + h), T(x, y + h)];
          endRun();
          for (let k = 0; k < 4; k++) { pending.push([...q[k], ...q[(k + 1) % 4], START | END]); }
          sub = q;
          closeSub();
          cur = q[0];
          start = q[0];
          break;
        }
        default:
      }
    }
    endRun();
  }

  // The clip is kept as a box (its bounding box): enough to drop linework cut away outside a viewport.
  function clipTo() {
    clipNext = false;
    if (!pending.length) return;
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const g of pending) { x0 = Math.min(x0, g[0], g[2]); y0 = Math.min(y0, g[1], g[3]); x1 = Math.max(x1, g[0], g[2]); y1 = Math.max(y1, g[1], g[3]); }
    const c = gs.clip;
    gs = { ...gs, clip: [Math.max(c[0], x0), Math.max(c[1], y0), Math.min(c[2], x1), Math.min(c[3], y1)] };
  }
  for (let i = 0; i < fnArray.length; i++) {
    const fn = fnArray[i];
    const args = argsArray[i];
    if (fn === OPS.save) stack.push({ ctm, gs });
    else if (fn === OPS.restore) { const t = stack.pop(); if (t) ({ ctm, gs } = t); }
    else if (fn === OPS.transform) ctm = compose(ctm, args);
    else if (fn === OPS.paintFormXObjectBegin) {
      stack.push({ ctm, gs });
      if (args?.[0]) ctm = compose(ctm, args[0]);
      const b = args?.[1]; // the form's bounding box clips what it draws
      if (b && b.length === 4) {
        const q = [T(b[0], b[1]), T(b[2], b[1]), T(b[2], b[3]), T(b[0], b[3])];
        const xs = q.map((p) => p[0]), ys = q.map((p) => p[1]);
        const c = gs.clip;
        gs = { ...gs, clip: [Math.max(c[0], Math.min(...xs)), Math.max(c[1], Math.min(...ys)), Math.min(c[2], Math.max(...xs)), Math.min(c[3], Math.max(...ys))] };
      }
    } else if (fn === OPS.paintFormXObjectEnd) { const t = stack.pop(); if (t) ({ ctm, gs } = t); }
    else if (fn === OPS.setStrokeRGBColor) gs = { ...gs, sWhite: isWhite(args) };
    else if (fn === OPS.setFillRGBColor) gs = { ...gs, fWhite: isWhite(args) };
    else if (fn === OPS.setGState) {
      for (const [k, val] of args?.[0] || []) {
        if (k === 'CA') gs = { ...gs, sClear: !(val > 0.02) };
        else if (k === 'ca') gs = { ...gs, fClear: !(val > 0.02) };
      }
    } else if (fn === OPS.beginMarkedContent) mc.push(false);
    else if (fn === OPS.beginMarkedContentProps) { const off = args?.[0] === 'OC' && ocOff(args[1]); mc.push(off); if (off) hiddenDepth++; }
    else if (fn === OPS.endMarkedContent) { if (mc.pop()) hiddenDepth--; }
    else if (fn === OPS.constructPath) readPath(args[0], args[1]);
    else if (fn === OPS.clip || fn === OPS.eoClip) clipNext = true;
    else if (PAINT.has(fn)) {
      const strokeOnly = STROKES.has(fn), fillOnly = FILLS.has(fn);
      const unseenStroke = gs.sWhite || gs.sClear, unseenFill = gs.fWhite || gs.fClear;
      const unseen = hiddenDepth > 0 || (strokeOnly ? unseenStroke : fillOnly ? unseenFill : unseenStroke && unseenFill);
      if (!unseen) {
        const c = gs.clip;
        for (const sgm of pending) if (inClip(sgm[0], sgm[1], sgm[2], sgm[3], c)) index.add(...sgm);
        for (const a of pendingArcs) if (inClip(a[0] - a[2], a[1] - a[2], a[0] + a[2], a[1] + a[2], c)) index.addCircle(...a);
        for (const p of pendingCentres) if (inClip(p[0], p[1], p[0], p[1], c, 0)) index.addPoint(p[0], p[1], 'Center');
        for (const p of pendingMids) if (inClip(p[0], p[1], p[0], p[1], c, 0)) index.addPoint(p[0], p[1], 'Midpoint');
      }
      if (clipNext) clipTo();
      pending = []; pendingArcs = []; pendingCentres = []; pendingMids = [];
    } else if (fn === OPS.endPath) { // a clipping path (nothing drawn): what follows is cut to it
      if (clipNext) clipTo();
      pending = []; pendingArcs = []; pendingCentres = []; pendingMids = [];
    }
    if (index.count >= MAX_SEGMENTS) break;
  }
  return index;
}
