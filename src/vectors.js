// The drawing's own linework as exact geometry, for AI apps doing takeoff (MCP get_vector_paths,
// trace_path): every stroked or filled path on a page, piece by piece, with its color, line width and
// layer, in PDF user space (points, y up), the same space as markups.
//
// Curves are kept accurate: a cubic piece that is a circular arc (as CAD programs write arcs) is
// reported as one (center, radius, angles), and every curve is flattened finely (within 0.01 pt) so
// lengths along it are true, not chords.
import { OPS } from '../vendor/pdf.min.mjs';
import { bezierArc } from './snap.js';

const FLAT_TOL = 0.01;        // flattening tolerance (pt)
const MAX_ELEMENTS = 400000;  // safety cap for very dense sheets

const compose = (A, B) => [
  A[0] * B[0] + A[2] * B[1], A[1] * B[0] + A[3] * B[1],
  A[0] * B[2] + A[2] * B[3], A[1] * B[2] + A[3] * B[3],
  A[0] * B[4] + A[2] * B[5] + A[4], A[1] * B[4] + A[3] * B[5] + A[5],
];
const bez = (p0, p1, p2, p3, t) => {
  const u = 1 - t;
  return [
    u * u * u * p0[0] + 3 * u * u * t * p1[0] + 3 * u * t * t * p2[0] + t * t * t * p3[0],
    u * u * u * p0[1] + 3 * u * u * t * p1[1] + 3 * u * t * t * p2[1] + t * t * t * p3[1],
  ];
};
// Steps so that a cubic's flattening stays within FLAT_TOL (from its control polygon's bend).
function curveSteps(p0, p1, p2, p3) {
  const dd = Math.max(
    Math.hypot(p0[0] - 2 * p1[0] + p2[0], p0[1] - 2 * p1[1] + p2[1]),
    Math.hypot(p1[0] - 2 * p2[0] + p3[0], p1[1] - 2 * p2[1] + p3[1]),
  );
  return Math.max(2, Math.min(256, Math.ceil(Math.sqrt((3 * dd) / (4 * FLAT_TOL)))));
}
const hexColor = (a) => {
  if (!a) return null;
  if (typeof a === 'string') return a.startsWith('#') ? a.toLowerCase() : `#${a.toLowerCase()}`;
  if (a.length === 1 && typeof a[0] === 'string') return hexColor(a[0]);
  if (a.length >= 3) {
    const c = Array.from(a).slice(0, 3); // PDF.js gives 0-255 in a typed array (whose map can't make text)
    const top = c.every((v) => v <= 1) && c.some((v) => v > 0 && v < 1) ? 255 : 1;
    return `#${c.map((v) => Math.round(Math.max(0, Math.min(255, v * top))).toString(16).padStart(2, '0')).join('')}`;
  }
  return null;
};

// All the linework on a page: [{ pts, closed, arc?, stroke, fill, width, dash, layer, len }], each one
// subpath (a run of connected pieces) of a painted path. Cached per PDF.js page and layer settings
// object (layer names come from it, so a read without it isn't reused once it's there).
const cache = new WeakMap(); // pdfPage -> Map(oc or null -> promise)
export function pageVectors(pdfPage, opts = {}) {
  let byOc = cache.get(pdfPage);
  if (!byOc) cache.set(pdfPage, (byOc = new Map()));
  const k = opts.oc || null;
  if (!byOc.has(k)) byOc.set(k, readVectors(pdfPage, opts).catch((e) => { byOc.delete(k); throw e; }));
  return byOc.get(k);
}

async function readVectors(pdfPage, opts) {
  const { fnArray, argsArray } = await pdfPage.getOperatorList();
  pdfPage.cleanup();
  const groups = (() => { try { return opts.oc?.getGroups?.() || {}; } catch { return {}; } })();
  const layerName = (props) => {
    if (!props) return null;
    if (props.type === 'OCG') return groups[props.id]?.name || null;
    if (props.type === 'OCMD') return (props.ids || []).map((id) => groups[id]?.name).filter(Boolean).join(' + ') || null;
    return null;
  };
  const out = [];
  out.pictures = []; // each picture on the page, { box, oc } (a scanned sheet is one, or a few strips)
  let ctm = [1, 0, 0, 1, 0, 0];
  const stack = [];
  // lw: in user space when painted. clip: the box what's drawn is cut to (the page, a form's box, a
  // viewport's clipping path), so linework the sheet doesn't show (an xref cut to a viewport) is left out.
  const v = pdfPage.view || [-1e9, -1e9, 1e9, 1e9];
  let gs = { stroke: '#000000', fill: '#000000', lw: 1, dash: false, sClear: false, fClear: false, clip: [Math.min(v[0], v[2]), Math.min(v[1], v[3]), Math.max(v[0], v[2]), Math.max(v[1], v[3])] };
  let clipNext = false;
  const white = (c) => c === '#ffffff';
  const cutTo = () => { // the path just built becomes the clip (its box)
    clipNext = false;
    let x0 = Infinity; let y0 = Infinity; let x1 = -Infinity; let y1 = -Infinity;
    for (const sb of subs) for (const p of sb.pts) { x0 = Math.min(x0, p[0]); y0 = Math.min(y0, p[1]); x1 = Math.max(x1, p[0]); y1 = Math.max(y1, p[1]); }
    if (x0 > x1) return;
    const c = gs.clip;
    gs = { ...gs, clip: [Math.max(c[0], x0), Math.max(c[1], y0), Math.min(c[2], x1), Math.min(c[3], y1)] };
  };
  const layers = []; // marked content: the layer each level is on (null when not a layer)
  const curLayer = () => { for (let i = layers.length - 1; i >= 0; i--) if (layers[i]) return layers[i]; return null; };
  // Every layer level it's inside (all must be showing for it to show).
  const curOC = () => layers.filter(Boolean).map((l) => l.props);
  let subs = [];
  const T = (x, y) => [ctm[0] * x + ctm[2] * y + ctm[4], ctm[1] * x + ctm[3] * y + ctm[5]];
  const scaleOf = () => Math.sqrt(Math.abs(ctm[0] * ctm[3] - ctm[1] * ctm[2])) || 1;

  function readPath(ops, c) {
    let j = 0;
    let sub = null;
    const begin = (p) => { sub = { pts: [p], arcs: [], closed: false }; subs.push(sub); };
    for (const op of ops) {
      switch (op) {
        case OPS.moveTo: begin(T(c[j], c[j + 1])); j += 2; break;
        case OPS.lineTo: { const p = T(c[j], c[j + 1]); j += 2; if (!sub) begin(p); else sub.pts.push(p); break; }
        case OPS.curveTo: case OPS.curveTo2: case OPS.curveTo3: {
          let p1; let p2; let p3;
          if (op === OPS.curveTo) { [p1, p2, p3] = [T(c[j], c[j + 1]), T(c[j + 2], c[j + 3]), T(c[j + 4], c[j + 5])]; j += 6; }
          else if (op === OPS.curveTo2) { p2 = T(c[j], c[j + 1]); p3 = T(c[j + 2], c[j + 3]); j += 4; }
          else { p1 = T(c[j], c[j + 1]); p3 = T(c[j + 2], c[j + 3]); j += 4; p2 = p3; }
          if (!sub) { begin(p3); break; }
          const p0 = sub.pts[sub.pts.length - 1];
          if (op === OPS.curveTo2) p1 = p0;
          const from = sub.pts.length - 1;
          const n = curveSteps(p0, p1, p2, p3);
          for (let k = 1; k <= n; k++) sub.pts.push(bez(p0, p1, p2, p3, k / n));
          const arc = bezierArc(p0, p1, p2, p3, bez);
          if (arc) sub.arcs.push({ from, to: sub.pts.length - 1, c: [arc[0], arc[1]], r: arc[2] });
          else sub.curved = true;
          break;
        }
        case OPS.closePath:
          if (sub) {
            sub.closed = true;
            const a = sub.pts[0]; const b = sub.pts[sub.pts.length - 1];
            if (Math.hypot(a[0] - b[0], a[1] - b[1]) < 1e-6 && sub.pts.length > 1) {
              sub.pts.pop(); // the last point was the first again: an arc ending there ends at point 0
              for (const ar of sub.arcs) if (ar.to >= sub.pts.length) ar.to = 0;
            }
            const start = sub.pts[0];
            sub = null;
            begin(start); // drawing may go on from the start point
          }
          break;
        case OPS.rectangle: {
          const [x, y, w, h] = [c[j], c[j + 1], c[j + 2], c[j + 3]];
          j += 4;
          subs.push({ pts: [T(x, y), T(x + w, y), T(x + w, y + h), T(x, y + h)], arcs: [], closed: true });
          sub = null;
          break;
        }
        default:
      }
    }
  }

  const PICTURES = new Set([OPS.paintImageXObject, OPS.paintInlineImageXObject, OPS.paintImageMaskXObject]);
  const PAINT_S = new Set([OPS.stroke, OPS.closeStroke]);
  const PAINT_F = new Set([OPS.fill, OPS.eoFill]);
  const PAINT_FS = new Set([OPS.fillStroke, OPS.eoFillStroke, OPS.closeFillStroke, OPS.closeEOFillStroke]);
  for (let i = 0; i < fnArray.length && out.length < MAX_ELEMENTS; i++) {
    const fn = fnArray[i];
    const args = argsArray[i];
    if (fn === OPS.save) stack.push({ ctm, gs });
    else if (fn === OPS.restore) { const t = stack.pop(); if (t) ({ ctm, gs } = t); }
    else if (fn === OPS.transform) ctm = compose(ctm, args);
    else if (fn === OPS.paintFormXObjectBegin) {
      stack.push({ ctm, gs });
      if (args?.[0]) ctm = compose(ctm, args[0]);
      const b = args?.[1]; // the form's box cuts what it draws
      if (b && b.length === 4) {
        const q = [T(b[0], b[1]), T(b[2], b[1]), T(b[2], b[3]), T(b[0], b[3])];
        const c = gs.clip;
        gs = { ...gs, clip: [Math.max(c[0], Math.min(...q.map((p) => p[0]))), Math.max(c[1], Math.min(...q.map((p) => p[1]))), Math.min(c[2], Math.max(...q.map((p) => p[0]))), Math.min(c[3], Math.max(...q.map((p) => p[1])))] };
      }
    }
    else if (fn === OPS.paintFormXObjectEnd) { const t = stack.pop(); if (t) ({ ctm, gs } = t); }
    else if (fn === OPS.setStrokeRGBColor) gs = { ...gs, stroke: hexColor(args) };
    else if (fn === OPS.setFillRGBColor) gs = { ...gs, fill: hexColor(args) };
    else if (fn === OPS.setLineWidth) gs = { ...gs, lw: args?.[0] || 0 };
    else if (fn === OPS.setDash) gs = { ...gs, dash: !!(args?.[0]?.length) };
    else if (fn === OPS.setGState) {
      for (const [k, val] of args?.[0] || []) {
        if (k === 'LW') gs = { ...gs, lw: val };
        else if (k === 'CA') gs = { ...gs, sClear: !(val > 0.02) };
        else if (k === 'ca') gs = { ...gs, fClear: !(val > 0.02) };
        else if (k === 'D') gs = { ...gs, dash: !!(val?.[0]?.length) };
      }
    } else if (fn === OPS.beginMarkedContent) layers.push(null);
    else if (fn === OPS.beginMarkedContentProps) layers.push(args?.[0] === 'OC' ? { name: layerName(args[1]), props: args[1] } : null);
    else if (fn === OPS.endMarkedContent) layers.pop();
    else if (PICTURES.has(fn)) { // (a picture fills the unit square)
      const q = [T(0, 0), T(1, 0), T(1, 1), T(0, 1)];
      const c = gs.clip;
      const b = [Math.max(c[0], Math.min(...q.map((p) => p[0]))), Math.max(c[1], Math.min(...q.map((p) => p[1]))), Math.min(c[2], Math.max(...q.map((p) => p[0]))), Math.min(c[3], Math.max(...q.map((p) => p[1])))];
      if (b[2] > b[0] && b[3] > b[1]) out.pictures.push({ box: b, oc: curLayer() ? curOC() : null });
    } else if (fn === OPS.constructPath) readPath(args[0], args[1]);
    else if (fn === OPS.clip || fn === OPS.eoClip) clipNext = true;
    else if (PAINT_S.has(fn) || PAINT_F.has(fn) || PAINT_FS.has(fn)) {
      const stroked = !PAINT_F.has(fn) && !gs.sClear && !white(gs.stroke); // white lines mask, they aren't edges
      const filled = !PAINT_S.has(fn) && !gs.fClear && !white(gs.fill);
      if (fn === OPS.closeStroke || fn === OPS.closeFillStroke || fn === OPS.closeEOFillStroke) for (const s of subs) s.closed = true;
      if (stroked || filled) {
        const lv = curLayer();
        const layer = lv?.name || null;
        const oc = lv ? curOC() : null;
        for (const s0 of subs) {
          if (s0.pts.length < 2) continue;
          if (filled && !stroked && s0.pts.length >= 3) s0.closed = true; // a fill is a closed shape
          for (const s of clipSub(s0, gs.clip, filled && !stroked)) out.push({
            pts: s.pts, closed: s.closed, arcs: s.arcs, curved: !!s.curved,
            stroke: stroked ? gs.stroke : null, fill: filled ? gs.fill : null,
            // the line width as the transform is when it's drawn
            width: stroked ? +(gs.lw * scaleOf()).toFixed(3) : 0, dash: stroked && gs.dash, layer, oc,
          });
        }
      }
      if (clipNext) cutTo();
      subs = [];
    } else if (fn === OPS.endPath) { if (clipNext) cutTo(); subs = []; } // a clipping path: nothing drawn
  }
  for (const [k, e] of out.entries()) {
    e.id = k + 1;
    let len = 0;
    let x0 = Infinity; let y0 = Infinity; let x1 = -Infinity; let y1 = -Infinity;
    const P = e.pts;
    for (let i = 0; i < P.length; i++) {
      const p = P[i];
      if (i) len += Math.hypot(p[0] - P[i - 1][0], p[1] - P[i - 1][1]);
      if (p[0] < x0) x0 = p[0]; if (p[0] > x1) x1 = p[0]; if (p[1] < y0) y0 = p[1]; if (p[1] > y1) y1 = p[1];
    }
    if (e.closed && P.length > 2) len += Math.hypot(P[0][0] - P[P.length - 1][0], P[0][1] - P[P.length - 1][1]);
    e.len = len;
    e.bbox = [x0, y0, x1, y1];
  }
  return out;
}

// Whether an element shows with the layer settings now (oc: PDF.js's optional content config).
export function vectorShows(e, oc) {
  if (!e.oc || !oc) return true;
  try { return e.oc.every((p) => oc.isVisible(p)); } catch { return true; }
}

// The parts of a subpath inside the clip box. Wholly inside: as it is; wholly outside: nothing;
// across the edge: the runs inside, as open lines (arcs dropped: the pieces aren't whole arcs).
function clipSub(s, c, filledOnly = false) {
  const P = s.pts;
  const inside = (p) => p[0] >= c[0] - 0.5 && p[0] <= c[2] + 0.5 && p[1] >= c[1] - 0.5 && p[1] <= c[3] + 0.5;
  if (P.every(inside)) return [s];
  // A filled shape stays a closed shape, cut along the clip's edges (it shows as a patch of fill).
  if (filledOnly && s.closed) {
    let poly = P;
    for (const [axis, lim, keepBelow] of [[0, c[0], false], [0, c[2], true], [1, c[1], false], [1, c[3], true]]) {
      const inn = (p) => (keepBelow ? p[axis] <= lim : p[axis] >= lim);
      const out = [];
      for (let i = 0; i < poly.length; i++) {
        const a = poly[i]; const b = poly[(i + 1) % poly.length];
        if (inn(a)) out.push(a);
        if (inn(a) !== inn(b)) { const t = (lim - a[axis]) / (b[axis] - a[axis]); out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]); }
      }
      poly = out;
      if (poly.length < 3) return [];
    }
    return [{ pts: poly, closed: true, arcs: [], curved: s.curved || s.arcs.length > 0 }];
  }
  const runs = [];
  let cur = null;
  const m = s.closed ? P.length : P.length - 1;
  for (let i = 0; i < m; i++) {
    const a = P[i]; const b = P[(i + 1) % P.length];
    const seg = clipSeg(a, b, c);
    if (!seg) { cur = null; continue; }
    if (!cur || Math.hypot(cur[cur.length - 1][0] - seg[0][0], cur[cur.length - 1][1] - seg[0][1]) > 1e-6) { cur = [seg[0]]; runs.push(cur); }
    cur.push(seg[1]);
  }
  return runs.filter((r) => r.length >= 2).map((pts) => ({ pts, closed: false, arcs: [], curved: s.curved || s.arcs.length > 0 }));
}
function clipSeg(a, b, c) { // Liang-Barsky: the part of a-b inside box c, or null
  let t0 = 0; let t1 = 1;
  const dx = b[0] - a[0]; const dy = b[1] - a[1];
  for (const [p, q] of [[-dx, a[0] - c[0]], [dx, c[2] - a[0]], [-dy, a[1] - c[1]], [dy, c[3] - a[1]]]) {
    if (p === 0) { if (q < 0) return null; continue; }
    const r = q / p;
    if (p < 0) { if (r > t1) return null; if (r > t0) t0 = r; } else { if (r < t0) return null; if (r < t1) t1 = r; }
  }
  if (t1 - t0 < 1e-9) return null;
  return [[a[0] + dx * t0, a[1] + dy * t0], [a[0] + dx * t1, a[1] + dy * t1]];
}

// What kind of shape an element is, for people (and AI apps) reading the list.
export function vectorKind(e) {
  const n = e.pts.length;
  if (e.arcs.length && !e.curved) {
    const a = e.arcs[0];
    const oneCircle = e.arcs.every((b) => Math.hypot(b.c[0] - a.c[0], b.c[1] - a.c[1]) < 0.05 && Math.abs(b.r - a.r) < 0.05);
    // (an arc ending where a closed shape starts has to === 0: it runs to point n)
    const allArc = e.arcs.reduce((s, b) => s + ((e.closed && b.to === 0 ? n : b.to) - b.from), 0) >= n - 1;
    if (oneCircle && allArc) return e.closed || Math.hypot(e.pts[0][0] - e.pts[n - 1][0], e.pts[0][1] - e.pts[n - 1][1]) < 0.05 ? 'circle' : 'arc';
  }
  if (n === 2 && !e.closed) return 'line';
  if (e.closed) return e.arcs.length || e.curved ? 'closed_curve' : n === 4 && isRect(e.pts) ? 'rectangle' : 'polygon';
  return e.arcs.length || e.curved ? 'curve' : 'polyline';
}
function isRect(p) {
  const d = (a, b) => [b[0] - a[0], b[1] - a[1]];
  for (let i = 0; i < 4; i++) {
    const u = d(p[i], p[(i + 1) % 4]); const v = d(p[(i + 1) % 4], p[(i + 2) % 4]);
    if (Math.abs(u[0] * v[0] + u[1] * v[1]) > 1e-3 * (Math.hypot(...u) * Math.hypot(...v) || 1)) return false;
  }
  return true;
}

// Does the element pass through the box (a piece of it inside, not just its bounding box)?
export function vectorInBox(e, b) {
  if (e.bbox[2] < b[0] || e.bbox[0] > b[2] || e.bbox[3] < b[1] || e.bbox[1] > b[3]) return false;
  const P = e.pts;
  const inside = (p) => p[0] >= b[0] && p[0] <= b[2] && p[1] >= b[1] && p[1] <= b[3];
  const m = e.closed ? P.length : P.length - 1;
  if (P.some(inside)) return true;
  for (let i = 0; i < m; i++) if (segBox(P[i], P[(i + 1) % P.length], b)) return true;
  // a closed shape around the whole box
  return e.closed && pointInPoly([(b[0] + b[2]) / 2, (b[1] + b[3]) / 2], P);
}
function segBox(a, c, b) { // Liang–Barsky
  let t0 = 0; let t1 = 1;
  const dx = c[0] - a[0]; const dy = c[1] - a[1];
  for (const [p, q] of [[-dx, a[0] - b[0]], [dx, b[2] - a[0]], [-dy, a[1] - b[1]], [dy, b[3] - a[1]]]) {
    if (p === 0) { if (q < 0) return false; continue; }
    const r = q / p;
    if (p < 0) { if (r > t1) return false; if (r > t0) t0 = r; } else { if (r < t0) return false; if (r < t1) t1 = r; }
  }
  return true;
}
export function pointInPoly(p, P) {
  let inside = false;
  for (let i = 0, j = P.length - 1; i < P.length; j = i++) {
    if ((P[i][1] > p[1]) !== (P[j][1] > p[1]) && p[0] < ((P[j][0] - P[i][0]) * (p[1] - P[i][1])) / (P[j][1] - P[i][1]) + P[i][0]) inside = !inside;
  }
  return inside;
}

// ---------- tracing along the linework ----------
// The path along the drawing's lines from a point on one line to a point on another (or the same),
// through the lines that meet end to end, shortest first: for curb and gutter, pipe,
// fence. Returns { pts, len } (PDF points), or null when the two aren't connected within `reach`.
// opts.filter(e): which elements may be followed (e.g. same layer or color as the start).
// A line's end and the way it points out of the line (skipping repeated points): { p, out } (out null if
// the line has no length).
export function endOf(e, atStart) {
  const P = e.pts; const n = P.length;
  const i = atStart ? 0 : n - 1; const step = atStart ? 1 : -1;
  const p = P[i];
  let k = i + step;
  while (k > 0 && k < n - 1 && Math.hypot(p[0] - P[k][0], p[1] - P[k][1]) < 1e-9) k += step;
  const q = P[k];
  const L = q ? Math.hypot(p[0] - q[0], p[1] - q[1]) : 0;
  return { p, out: L > 1e-9 ? [(p[0] - q[0]) / L, (p[1] - q[1]) / L] : null };
}
// Whether end b (of another line) is the next dash after end a, d apart: ahead of a, its line leaving the
// gap the same way, and the gap bending as a smooth curve would (on a straight line or an arc the gap
// leaves a and reaches b at the same angle to it; a step across to the line beside it doesn't), so tight
// road curves pass and a lane beside it (even close and staggered) doesn't. `side`: allowed sideways
// step, PDF points.
// Returns 2 for a strict match (straight on or an even curve), 1 for a gap that bends one way more at
// one end than the other (a straight run turning into a curve: PC or PT), 0 for no match. The step
// across to a line beside it bends opposite ways at the two ends, so it never matches loosely.
export function nextDash(a, b, d, side) {
  const v = [(b.p[0] - a.p[0]) / d, (b.p[1] - a.p[1]) / d];
  const inB = [-b.out[0], -b.out[1]];
  if (v[0] * a.out[0] + v[1] * a.out[1] < 0.8) return 0;
  if (v[0] * inB[0] + v[1] * inB[1] < 0.8) return 0;
  const c1 = a.out[0] * v[1] - a.out[1] * v[0];
  const c2 = v[0] * inB[1] - v[1] * inB[0];
  const err = (d * Math.abs(c1 - c2)) / 2;
  if (err <= side) return 2;
  if (c1 * c2 >= 0 && err <= side + 0.5 * d * Math.abs(c1 + c2)) return 1;
  return 0;
}

export function tracePath(elements, from, to, { tol = 3, join = 0.25, filter = null, maxNodes = 200000, dashed = false } = {}) {
  const els = filter ? elements.filter(filter) : elements;
  // The graph: every vertex of the usable elements; edges along each element; vertices that coincide
  // (within `join` pt) are one node.
  // Points keep their exact place. An end of a line joins whatever point is within `join` of it
  // (another line's end or a point along it); points along a line only join one at the very same spot,
  // so raising join never bends curves onto a grid.
  const cell = 1; // grid for finding a point at the very same spot (and lines touching within half a point)
  const ids = new Map(); // grid cell -> node indices in it
  const nodes = [];
  const adj = [];
  const cellOf = (p) => [Math.floor(p[0] / cell), Math.floor(p[1] / cell)];
  const nodeOf = (p, reach = 1e-6) => {
    const [cx, cy] = cellOf(p);
    let best = -1; let bd = reach;
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) {
      for (const i of ids.get(`${cx + dx},${cy + dy}`) || []) { const d = Math.hypot(nodes[i][0] - p[0], nodes[i][1] - p[1]); if (d <= bd) { bd = d; best = i; } }
    }
    if (best >= 0) return best;
    const i = nodes.length; nodes.push(p); adj.push([]);
    const k = `${cx},${cy}`; const l = ids.get(k); if (l) l.push(i); else ids.set(k, [i]);
    if (nodes.length > maxNodes) throw new Error('Too much linework to trace through here: trace a shorter stretch, or limit it to a layer or color.');
    return i;
  };
  // Edges along the lines, and bridges across gaps (between a line's end and a point within join):
  // a bridge isn't drawn, so the path's gaps are added up separately (the painted length of a dashed line).
  const linked = new Set(); // "a,b" pairs joined by a drawn piece
  const bridges = new Set();
  const pairKey = (a, b) => (a < b ? `${a},${b}` : `${b},${a}`);
  const edge = (a, b, bridge = false) => {
    if (a === b) return;
    const k = pairKey(a, b);
    if (bridge && (linked.has(k) || bridges.has(k))) return;
    if (bridge) bridges.add(k); else linked.add(k);
    const d = Math.hypot(nodes[a][0] - nodes[b][0], nodes[a][1] - nodes[b][1]);
    const w = bridge ? d * 1.001 + 1e-6 : d; // a drawn line wins over a bridge just as long
    adj[a].push([b, w]); adj[b].push([a, w]);
  };
  const nearest = (p) => nearestVector(els, p, tol);
  const A = nearest(from); const B = nearest(to);
  if (!A || !B) return { error: `${!A ? 'The start' : 'The end'} isn't on any line (within ${tol} pt). Put it on the line (get_vector_paths shows where they are).` };
  // Only linework in the neighbourhood of the two points takes part (a box around both, padded); if
  // they aren't joined within it, all of it (a line can wander far, round a cul-de-sac).
  const allBox = els.reduce((b, e) => [Math.min(b[0], e.bbox[0]), Math.min(b[1], e.bbox[1]), Math.max(b[2], e.bbox[2]), Math.max(b[3], e.bbox[3])], [Infinity, Infinity, -Infinity, -Infinity]);
  const pad = Math.max(50, Math.hypot(to[0] - from[0], to[1] - from[1]) * 1.5);
  const near = [Math.min(from[0], to[0]) - pad, Math.min(from[1], to[1]) - pad, Math.max(from[0], to[0]) + pad, Math.max(from[1], to[1]) + pad];
  for (const box of [near, allBox]) {
    ids.clear(); nodes.length = 0; adj.length = 0; linked.clear(); bridges.clear();
    let found;
    try { found = search(box); } catch (err) { return { error: err.message }; }
    if (found) return found;
    if (near[0] <= allBox[0] && near[1] <= allBox[1] && near[2] >= allBox[2] && near[3] >= allBox[3]) break;
  }
  return { error: 'Those two points aren\'t joined by the linework (a gap, or different lines that never meet). Trace each connected stretch separately, or loosen join.' };

  function search(box) {
  const use = els.filter((e) => e === A.e || e === B.e || vectorInBox(e, box));
  // Every point stays exactly where it is (points at the very same spot are one); a line's end that
  // comes within `join` of another line gets a short bridge to it, as long as the gap really is.
  const at = (e, i) => nodeOf(e.pts[i]);
  const owners = new Map(); // node -> the lines it's a point of
  for (const e of use) e.pts.forEach((p) => { const n = nodeOf(p); if (!owners.has(n)) owners.set(n, new Set()); owners.get(n).add(e); });
  const sA = nodeOf(A.q); const sB = nodeOf(B.q);
  if (sA === sB) return { pts: [A.q, B.q], len: Math.hypot(B.q[0] - A.q[0], B.q[1] - A.q[1]), snapped: [A.q, B.q] };
  for (const e of use) {
    const P = e.pts; const m = e.closed ? P.length : P.length - 1;
    for (let i = 0; i < m; i++) {
      const a = P[i]; const b = P[(i + 1) % P.length];
      const cuts = [];
      if (e === A.e && i === A.i) cuts.push(sA);
      if (e === B.e && i === B.i) cuts.push(sB);
      const na = at(e, i); const nb = at(e, (i + 1) % P.length);
      const t = (n) => { const q = nodes[n]; const dx = b[0] - a[0]; const dy = b[1] - a[1]; return ((q[0] - a[0]) * dx + (q[1] - a[1]) * dy) / (dx * dx + dy * dy || 1); };
      const chain = [na, ...cuts.sort((x, y) => t(x) - t(y)), nb];
      for (let k = 1; k < chain.length; k++) edge(chain[k - 1], chain[k]);
    }
  }
  // Bridges from a line's end: (1) to any point of another line within `touch` (lines that meet, ends
  // a hair apart; with a solid line, anything up to join, so corners and T-junctions drawn a little
  // apart still join); (2) for a dashed line, across a wider gap up to join, only to the nearest end of
  // another line that carries on the same way (the next dash).
  const touch = dashed ? Math.min(join, 0.5) : join;
  const ends = [];
  for (const e of use) {
    if (e.closed || e.pts.length < 2) continue;
    for (const atStart of [true, false]) ends.push({ e, ...endOf(e, atStart), u: nodeOf(endOf(e, atStart).p) });
  }
  const reachCells = Math.ceil(touch / cell);
  for (const a of ends) {
    const [cx, cy] = cellOf(a.p);
    for (let dx = -reachCells; dx <= reachCells; dx++) for (let dy = -reachCells; dy <= reachCells; dy++) {
      for (const v of ids.get(`${cx + dx},${cy + dy}`) || []) {
        if (v === a.u || !owners.get(v) || owners.get(v).has(a.e)) continue;
        if (Math.hypot(nodes[v][0] - a.p[0], nodes[v][1] - a.p[1]) <= touch) edge(a.u, v, true);
      }
    }
  }
  if (dashed && join > touch) {
    const gcell = Math.max(join, 1);
    const endGrid = new Map();
    for (const r of ends) { const k = `${Math.floor(r.p[0] / gcell)},${Math.floor(r.p[1] / gcell)}`; const l = endGrid.get(k); if (l) l.push(r); else endGrid.set(k, [r]); }
    // An end where the dash carries straight on into another piece (a dash drawn as two arcs) is a
    // seam inside the dash, not the start of a gap: worked out for every end before any gap is bridged
    // (a bridge added now mustn't make the end it lands on look like a seam).
    const isSeam = new Set(ends.filter((a) => a.out && (adj[a.u] || []).some(([w]) => {
      const q = nodes[w]; const dd = Math.hypot(q[0] - a.p[0], q[1] - a.p[1]);
      return dd > 1e-9 && (q[0] - a.p[0]) * a.out[0] + (q[1] - a.p[1]) * a.out[1] > 0.8 * dd;
    })));
    for (const a of ends) {
      if (!a.out || isSeam.has(a)) continue;
      const gx = Math.floor(a.p[0] / gcell); const gy = Math.floor(a.p[1] / gcell);
      // the nearest strict match; failing that, the nearest loose one (a gap from a straight into a curve)
      const best = [null, null, null]; const bd = [Infinity, Infinity, Infinity];
      for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) {
        for (const b of endGrid.get(`${gx + dx},${gy + dy}`) || []) {
          if (b.e === a.e || !b.out || isSeam.has(b)) continue;
          const d = Math.hypot(b.p[0] - a.p[0], b.p[1] - a.p[1]);
          if (d <= touch || d > join) continue;
          const m = nextDash(a, b, d, Math.max(0.5, a.e.width || 0));
          if (m && d < bd[m]) { best[m] = b; bd[m] = d; }
        }
      }
      const b = best[2] || best[1];
      if (b) edge(a.u, b.u, true);
    }
  }
  // Shortest path (Dijkstra with a binary heap).
  const dist = new Float64Array(nodes.length).fill(Infinity);
  const prev = new Int32Array(nodes.length).fill(-1);
  const heap = [[0, sA]];
  dist[sA] = 0;
  const push = (x) => { heap.push(x); let i = heap.length - 1; while (i > 0) { const p = (i - 1) >> 1; if (heap[p][0] <= heap[i][0]) break; [heap[p], heap[i]] = [heap[i], heap[p]]; i = p; } };
  const pop = () => {
    const top = heap[0]; const last = heap.pop();
    if (heap.length) {
      heap[0] = last; let i = 0;
      for (;;) { const l = 2 * i + 1; const r = l + 1; let m = i; if (l < heap.length && heap[l][0] < heap[m][0]) m = l; if (r < heap.length && heap[r][0] < heap[m][0]) m = r; if (m === i) break; [heap[m], heap[i]] = [heap[i], heap[m]]; i = m; }
    }
    return top;
  };
  while (heap.length) {
    const [d, u] = pop();
    if (d > dist[u]) continue;
    if (u === sB) break;
    for (const [v, w] of adj[u]) if (d + w < dist[v]) { dist[v] = d + w; prev[v] = u; push([d + w, v]); }
  }
  if (!Number.isFinite(dist[sB])) return null;
  const pts = [];
  let gaps = 0; let gapCount = 0;
  for (let u = sB; u !== -1; u = prev[u]) {
    pts.push(nodes[u]);
    const v = prev[u];
    if (v !== -1 && bridges.has(pairKey(u, v))) { gaps += Math.hypot(nodes[u][0] - nodes[v][0], nodes[u][1] - nodes[v][1]); gapCount++; }
  }
  pts.reverse();
  // the length along the path itself (the search's own distances carry the bridges' small extra weight)
  let len = 0;
  for (let i = 1; i < pts.length; i++) len += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
  return { pts, len, gaps, gapCount, snapped: [A.q, B.q] };
  }
}

// The nearest piece of linework to p (within tol pt): { e, i (piece index), q (the point on it), d }.
export function nearestVector(els, p, tol = 3) {
  let best = null;
  for (const e of els) {
    if (e.bbox[0] - tol > p[0] || e.bbox[2] + tol < p[0] || e.bbox[1] - tol > p[1] || e.bbox[3] + tol < p[1]) continue;
    const P = e.pts; const m = e.closed ? P.length : P.length - 1;
    for (let i = 0; i < m; i++) {
      const a = P[i]; const b = P[(i + 1) % P.length];
      const dx = b[0] - a[0]; const dy = b[1] - a[1];
      const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / (dx * dx + dy * dy || 1)));
      const q = [a[0] + dx * t, a[1] + dy * t];
      const d = Math.hypot(q[0] - p[0], q[1] - p[1]);
      if (d <= tol && (!best || d < best.d)) best = { e, i, q, d };
    }
  }
  return best;
}

// Fewer points for a long traced path, keeping it within `tol` pt of the original (Douglas–Peucker).
export function simplify(pts, tol = 0.02) {
  if (pts.length < 3) return pts;
  const keep = new Uint8Array(pts.length); keep[0] = 1; keep[pts.length - 1] = 1;
  const st = [[0, pts.length - 1]];
  while (st.length) {
    const [a, b] = st.pop();
    let md = 0; let mi = -1;
    const [ax, ay] = pts[a]; const dx = pts[b][0] - ax; const dy = pts[b][1] - ay; const L = Math.hypot(dx, dy) || 1;
    for (let i = a + 1; i < b; i++) { const d = Math.abs((pts[i][0] - ax) * dy - (pts[i][1] - ay) * dx) / L; if (d > md) { md = d; mi = i; } }
    if (md > tol) { keep[mi] = 1; st.push([a, mi], [mi, b]); }
  }
  return pts.filter((_, i) => keep[i]);
}
