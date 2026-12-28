// Match lines: finding them on a sheet, and lining two sheets up along one.
//
// Adapted from redcolumn's stitch package (packages/stitch/src/matchLines.ts and align.ts),
// Copyright 2026 Colby Gallagher and the redcolumn contributors, Apache License 2.0
// (https://github.com/ColbyGallagher/redcolumn). Changed for PlanMark: plain JavaScript, PDF.js text
// runs instead of PDFium words, sheet display coordinates, and turn-and-slide only (no resizing).
//
// Everything here is in a sheet's "display" points: the page as shown (its rotation and crop applied),
// x right, y down, from its top-left. A sheet's geometry is { w, h, segs: Float32Array [x1, y1, x2, y2,
// ...] (its linework), runs: [{ s, c: [x, y], dir: [ux, uy], size }] (its text) }.
//
// A match line is { p0, p1, side, station, refs, label }: its two ends, which side of it the sheet's
// drawing is on (+1 along perp(p1 - p0), -1 against), the station printed on it ("12+00"), the words
// of its label (to find the sheet it continues on) and where the label sits.

import { IDENTITY, apply, mul as compose } from './compare.js';
import { buildSnapIndex } from './snap.js';
import { pageTextItems } from './textsearch.js';

// ---- small geometry ----
export const sub = (a, b) => [a[0] - b[0], a[1] - b[1]];
export const add = (a, b) => [a[0] + b[0], a[1] + b[1]];
const mul = (a, k) => [a[0] * k, a[1] * k];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1];
const cross = (a, b) => a[0] * b[1] - a[1] * b[0];
const len = (a) => Math.hypot(a[0], a[1]);
const unit = (a) => { const l = len(a) || 1; return [a[0] / l, a[1] / l]; };
const perp = (a) => [-a[1], a[0]];

// Affine maps [a, b, c, d, e, f]: (x, y) -> (a x + c y + e, b x + d y + f), as in compare.js.
export { IDENTITY, apply, inv as invert, mul as compose } from './compare.js';
export const rigid = (angle, tx = 0, ty = 0) => { const c = Math.cos(angle); const s = Math.sin(angle); return [c, s, -s, c, tx, ty]; };
export const translate = (tx, ty) => [1, 0, 0, 1, tx, ty];
// Turns m by `angle` about the point q (in m's output space).
export const turnAbout = (m, angle, q) => compose(compose(translate(q[0], q[1]), rigid(angle)), compose(translate(-q[0], -q[1]), m));

// ---- kept areas: a sheet's keep box, cut by half-planes ----

// A half-plane keeps the points p with dot(p - point, normal) >= 0.
export function clipFor(line) {
  const n = perp(unit(sub(line.p1, line.p0)));
  return { point: [...line.p0], normal: [n[0] * line.side, n[1] * line.side] };
}

function clipPoly(poly, h) {
  const out = [];
  const val = (p) => dot(sub(p, h.point), h.normal);
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % poly.length];
    const va = val(a);
    const vb = val(b);
    if (va >= 0) out.push(a);
    if ((va >= 0) !== (vb >= 0)) out.push(add(a, mul(sub(b, a), va / (va - vb))));
  }
  return out;
}

// The kept part of a sheet as a polygon (display points): its keep box [x0, y0, x1, y1] cut by clips.
export function keptPolygon(keep, clips = []) {
  let poly = [[keep[0], keep[1]], [keep[2], keep[1]], [keep[2], keep[3]], [keep[0], keep[3]]];
  for (const h of clips) poly = clipPoly(poly, h);
  return poly;
}

export function insidePoly(poly, p) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i];
    const b = poly[j];
    if ((a[1] > p[1]) !== (b[1] > p[1]) && p[0] < ((b[0] - a[0]) * (p[1] - a[1])) / (b[1] - a[1]) + a[0]) inside = !inside;
  }
  return inside;
}

export function bounds(pts) {
  return [Math.min(...pts.map((p) => p[0])), Math.min(...pts.map((p) => p[1])), Math.max(...pts.map((p) => p[0])), Math.max(...pts.map((p) => p[1]))];
}

// ---- a sheet's geometry ----

// Reads a PDF.js page's linework and text into display points (vp: its viewport at scale 1). Also
// returns the snap index (PDF points) so clicks can snap to the drawing.
export async function sheetGeometry(page, vp) {
  const [snap, items] = await Promise.all([buildSnapIndex(page), pageTextItems(page)]);
  const segs = new Float32Array(snap.segs.length);
  const [a, b, c, d, e, f] = vp.transform; // PDF points -> display, without a call per point
  for (let i = 0; i < segs.length; i += 2) {
    const x = snap.segs[i];
    const y = snap.segs[i + 1];
    segs[i] = a * x + c * y + e;
    segs[i + 1] = b * x + d * y + f;
  }
  const runs = items.map((it) => {
    const [bl, br, , tl] = it.quad.map((q) => vp.convertToViewportPoint(q[0], q[1]));
    const along = sub(br, bl);
    const up = sub(tl, bl);
    return { s: it.s, c: add(mul(add(bl, br), 0.5), mul(up, 0.5)), dir: unit(along), size: len(up) || 1 };
  });
  return { w: vp.width, h: vp.height, segs, runs, snap };
}

// ---- finding match lines ----

const STATION = /STA(?:TION)?\.?\s*(?:[:=]\s*)?(\d+\s*\+\s*\d+(?:\.\d+)?)/;
const MIN_LINE_FRACTION = 0.15;            // a match line is at least this much of the sheet's short side
const PARALLEL_SIN = Math.sin((3 * Math.PI) / 180);
const TOUCH = 1.5;                         // a line end this close (points) ends on the line
const THROUGH = 3;                         // ...and one this far past it passes through

// The words of a label: nearby text of a similar size and direction, in reading order.
function labelText(runs, anchor) {
  const d = anchor.dir;
  const n = perp(d);
  const r = anchor.size * 14;
  const near = runs.filter((w) => {
    if (Math.abs(cross(w.dir, d)) > 0.05 || dot(w.dir, d) < 0 || Math.abs(w.size - anchor.size) > anchor.size * 0.3) return false;
    const v = sub(w.c, anchor.c);
    return Math.abs(dot(v, d)) < r * 2 + (w.s.length + anchor.s.length) * anchor.size * 0.3 && Math.abs(dot(v, n)) < anchor.size * 5;
  });
  near.sort((a, b) => {
    const va = sub(a.c, anchor.c);
    const vb = sub(b.c, anchor.c);
    return Math.round(dot(va, n) / (anchor.size * 1.2)) - Math.round(dot(vb, n) / (anchor.size * 1.2)) || dot(va, d) - dot(vb, d);
  });
  return near.map((w) => w.s).join(' ').toUpperCase();
}

// How linework meets a line from p0 along u for `extent`: pieces passing through it, and pieces
// ending on it from each side (+1 along perp(u), -1 against).
function lineProfile(segs, p0, u, extent) {
  const n = perp(u);
  let pass = 0;
  let endPlus = 0;
  let endMinus = 0;
  for (let i = 0; i < segs.length; i += 4) {
    const a = [segs[i] - p0[0], segs[i + 1] - p0[1]];
    const b = [segs[i + 2] - p0[0], segs[i + 3] - p0[1]];
    const da = dot(a, n);
    const db = dot(b, n);
    if (Math.abs(da - db) < 0.5) continue; // along the line itself (its own dashes)
    const touchA = Math.abs(da) <= TOUCH;
    const touchB = Math.abs(db) <= TOUCH;
    if (touchA !== touchB) {
      const t = dot(touchA ? a : b, u);
      if (t < -TOUCH || t > extent + TOUCH) continue;
      if ((touchA ? db : da) > 0) endPlus++; else endMinus++;
    } else if (da * db < 0 && Math.abs(da) > THROUGH && Math.abs(db) > THROUGH) {
      const t = dot(a, u) + ((dot(b, u) - dot(a, u)) * da) / (da - db);
      if (t >= 0 && t <= extent) pass++;
    }
  }
  return { pass, endPlus, endMinus };
}

// Which side of the line p0 -> p1 the sheet's drawing is on: where the linework ending on it comes
// from. A tie goes to the side with more of `keep` (the sheet's kept box) on it.
export function contentSide(geo, p0, p1, keep = [0, 0, geo.w, geo.h]) {
  const u = unit(sub(p1, p0));
  const { endPlus, endMinus } = lineProfile(geo.segs, p0, u, len(sub(p1, p0)));
  if (endPlus !== endMinus) return endPlus > endMinus ? 1 : -1;
  const c = [(keep[0] + keep[2]) / 2, (keep[1] + keep[3]) / 2];
  return dot(sub(c, p0), perp(u)) >= 0 ? 1 : -1;
}

// The drawn match line next to a label: long linework parallel to it and close by, where the drawing
// stops (linework ends on it, nothing passes through), unlike a street or wall running alongside.
function findLine(geo, anchor) {
  const dir = anchor.dir;
  const n = perp(dir);
  const c = anchor.c;
  const maxDist = Math.max(anchor.size * 8, 40);
  const groups = new Map();
  const s = geo.segs;
  for (let i = 0; i < s.length; i += 4) {
    const a = [s[i], s[i + 1]];
    const b = [s[i + 2], s[i + 3]];
    const v = sub(b, a);
    if (len(v) < 2 || Math.abs(cross(unit(v), dir)) > PARALLEL_SIN) continue;
    const offset = dot(a, n);
    if (Math.abs(offset - dot(c, n)) > maxDist) continue;
    const key = Math.round(offset * 2);
    const t0 = Math.min(dot(a, dir), dot(b, dir));
    const t1 = Math.max(dot(a, dir), dot(b, dir));
    const g = groups.get(key);
    if (g) { g.tMin = Math.min(g.tMin, t0); g.tMax = Math.max(g.tMax, t1); } else groups.set(key, { offset, tMin: t0, tMax: t1 });
  }
  const minLen = Math.min(geo.w, geo.h) * MIN_LINE_FRACTION;
  const tc = dot(c, dir);
  let best = null;
  for (const g of groups.values()) {
    if (g.tMax - g.tMin < minLen || tc < g.tMin - maxDist || tc > g.tMax + maxDist) continue;
    const p0 = add(mul(dir, g.tMin), mul(n, g.offset));
    const { pass, endPlus, endMinus } = lineProfile(s, p0, dir, g.tMax - g.tMin);
    const passRatio = pass / (pass + endPlus + endMinus + 1);
    const dist = Math.abs(g.offset - dot(c, n));
    if (!best || passRatio < best.passRatio - 0.05 || (Math.abs(passRatio - best.passRatio) <= 0.05 && dist < best.dist)) best = { g, passRatio, dist };
  }
  if (!best) return null;
  const { g } = best;
  return { p0: add(mul(dir, g.tMin), mul(n, g.offset)), p1: add(mul(dir, g.tMax), mul(n, g.offset)) };
}

// Match lines on one sheet: "MATCH LINE" labels, with the drawn line beside each.
export function findMatchLines(geo) {
  const out = [];
  for (const anchor of geo.runs) {
    if (!/MATCH/.test(anchor.s.toUpperCase().replace(/[^A-Z]/g, ''))) continue;
    const text = labelText(geo.runs, anchor);
    if (!/MATCH\s*-?\s*LINE/.test(text) && !/MATCHLINE/.test(text.replace(/[^A-Z]/g, ''))) continue;
    const line = findLine(geo, anchor);
    if (!line) continue;
    const u = unit(sub(line.p1, line.p0));
    // Two labels on the same drawn line (one each side, or repeated) are one match line.
    if (out.some((m) => Math.abs(dot(sub(m.p0, line.p0), perp(u))) < 1 && Math.abs(cross(unit(sub(m.p1, m.p0)), u)) < PARALLEL_SIN)) continue;
    const station = STATION.exec(text)?.[1]?.replace(/\s+/g, '') ?? null;
    out.push({ ...line, side: contentSide(geo, line.p0, line.p1), station, refs: text.split(/[\s,;()]+/).filter(Boolean), label: anchor.c });
  }
  return out;
}

// ---- lining up two sheets ----

// Where linework crosses (or ends on) a line, as positions along it and crossing angles. `toFrame`
// moves the sheet's points into the line's frame; origin and u are the line's start and direction there.
function crossings(segs, toFrame, origin, u, tMin, tMax) {
  const n = perp(u);
  const out = [];
  const lineAngle = Math.atan2(u[1], u[0]);
  const seen = new Set();
  for (let i = 0; i < segs.length; i += 4) {
    const a = apply(toFrame, [segs[i], segs[i + 1]]);
    const b = apply(toFrame, [segs[i + 2], segs[i + 3]]);
    const da = dot(sub(a, origin), n);
    const db = dot(sub(b, origin), n);
    if (Math.abs(da - db) < 0.5) continue; // along the line: says nothing about the slide
    let at;
    if (Math.abs(da) <= 1) at = a;
    else if (Math.abs(db) <= 1) at = b;
    else if (da * db < 0) at = add(a, mul(sub(b, a), da / (da - db)));
    else continue;
    const t = dot(sub(at, origin), u);
    if (t < tMin || t > tMax) continue;
    let angle = Math.atan2(b[1] - a[1], b[0] - a[0]) - lineAngle;
    angle = ((angle % Math.PI) + Math.PI) % Math.PI;
    const key = `${Math.round(t * 4)}:${Math.round(angle * 100)}`; // joined pieces meet at one point
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ t, angle });
  }
  return out;
}

const ANGLE_TOL = (2 * Math.PI) / 180;
const SHIFT_TOL = 0.75;

// Places sheet B against sheet A so their match lines lie on each other with the drawings on
// opposite sides, then slides B along the line until the things crossing it (road edges, pipes,
// property lines) meet the same things on A. Same scale assumed: B is turned and moved, not resized.
// Returns { bToA (B's display points -> A's), votes (crossings that agreed; 0: centred instead),
// lengthA, lengthB }.
export function alignPair(geoA, lineA, geoB, lineB) {
  const u = unit(sub(lineA.p1, lineA.p0));
  const uB = unit(sub(lineB.p1, lineB.p0));
  // Turning takes uB to ±u; the sign puts B's drawing on the far side of A's.
  const flip = -lineA.side * lineB.side;
  const angle = Math.atan2(u[1] * flip, u[0] * flip) - Math.atan2(uB[1], uB[0]);
  const rot = rigid(angle);
  const moved = apply(rot, lineB.p0);
  const base = compose(translate(lineA.p0[0] - moved[0], lineA.p0[1] - moved[1]), rot);
  const lenA = len(sub(lineA.p1, lineA.p0));
  const bp = [apply(base, lineB.p0), apply(base, lineB.p1)].map((p) => dot(sub(p, lineA.p0), u));
  const lo = Math.min(0, ...bp) - 2;
  const hi = Math.max(lenA, ...bp) + 2;
  const ca = crossings(geoA.segs, IDENTITY, lineA.p0, u, lo, hi);
  const cb = crossings(geoB.segs, base, lineA.p0, u, lo - lenA, hi + lenA);
  const shifts = [];
  for (let i = 0; i < ca.length; i++) {
    for (const b of cb) {
      const da = Math.abs(ca[i].angle - b.angle);
      if (Math.min(da, Math.PI - da) < ANGLE_TOL) shifts.push({ s: ca[i].t - b.t, i });
    }
  }
  shifts.sort((x, y) => x.s - y.s);
  let votes = 0;
  let shift = 0;
  for (let l = 0, h = 0; l < shifts.length; l++) {
    while (h < shifts.length && shifts[h].s - shifts[l].s <= SHIFT_TOL * 2) h++;
    const win = shifts.slice(l, h);
    const v = new Set(win.map((w) => w.i)).size;
    if (v > votes) { votes = v; shift = win.reduce((sum, w) => sum + w.s, 0) / win.length; }
  }
  if (votes < 3) { // too little to go on: centre the two drawn lines on each other
    shift = lenA / 2 - (bp[0] + bp[1]) / 2;
    votes = 0;
  }
  return { bToA: compose(translate(u[0] * shift, u[1] * shift), base), votes, lengthA: lenA, lengthB: len(sub(lineB.p1, lineB.p0)) };
}

// ---- pairing sheets by their match lines ----

const keyOf = (s) => String(s || '').toUpperCase().replace(/[\s._-]/g, '');

// sheets: [{ name, lines }]. Pairs match lines that point at each other: by sheet number ("SEE C-102"),
// else by station, else (two sheets with one line each) with each other. Returns [{ a, la, b, lb }].
export function pairMatchLines(sheets) {
  const cands = [];
  const refers = (line, name) => !!name && line.refs.some((t) => keyOf(t) === keyOf(name));
  for (let a = 0; a < sheets.length; a++) {
    for (let b = a + 1; b < sheets.length; b++) {
      sheets[a].lines.forEach((la, i) => sheets[b].lines.forEach((lb, j) => {
        let score = 0;
        if (refers(la, sheets[b].name)) score += 2;
        if (refers(lb, sheets[a].name)) score += 2;
        if (la.station && la.station === lb.station) score += 2;
        if (score) cands.push({ a, la: i, b, lb: j, score });
      }));
    }
  }
  if (!cands.length && sheets.length === 2 && sheets[0].lines.length === 1 && sheets[1].lines.length === 1) cands.push({ a: 0, la: 0, b: 1, lb: 0, score: 1 });
  cands.sort((x, y) => y.score - x.score);
  const used = new Set();
  const pairs = [];
  for (const c of cands) {
    const ka = `${c.a}:${c.la}`;
    const kb = `${c.b}:${c.lb}`;
    if (used.has(ka) || used.has(kb)) continue;
    used.add(ka); used.add(kb);
    pairs.push(c);
  }
  return pairs;
}
