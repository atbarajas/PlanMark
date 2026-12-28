// Stitching by regions and match lines, drawn on the sheets themselves.
//
// Each sheet gets one or more regions (the drawing to keep, title block left out: a sheet can hold
// two, a road's top strip and bottom strip, say) and match lines (two points each, drawn where the
// sheet's match line is). Two match lines are paired (by hand, by name, or the moment only one is
// waiting); each pair joins the regions they're in, so a chain of regions, on one sheet or many,
// becomes one drawing. The stitching is saved with the PDF (state.stitch) and can be changed any time.
//
// Adapted from redcolumn's stitching (apps/web/src/documents/stitching.ts, packages/stitch/src/
// manual.ts, layout.ts and affine.ts), Copyright Colby Gallagher and the redcolumn contributors,
// Apache License 2.0 (vendor/NOTICE-redcolumn.txt). Changed: regions are the unit (several on a
// sheet, two on one sheet can be joined) rather than sheets; points are the sheets' own PDF points;
// a pair whose lines are within 3% of the same length isn't resized (a click a little off doesn't
// stretch the drawing); plain JS.
//
// stitch: { regions: [{ id, page, pts }], lines: [{ id, page, a, b, name, pair, keep, off }] }
//   pts, a, b: the page's own PDF points (y up). keep: 1 or -1, the side of a → b that's kept (1: left).
//   pair: the id of the line it's matched with (both lines say so). off: { along, across } (points,
//   on the lower id of the two lines): how far the other sheet is nudged from where the lines meet.

import { IDENTITY, apply, mul, inv, similarity } from './compare.js';

export const MIN_LINE = 18; // a match line shorter than this (a quarter inch) is too short to go by
export const SAME_LENGTH = 0.03; // lines this close in length meet without resizing

const sub = (a, b) => [a[0] - b[0], a[1] - b[1]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1];
const cross = (a, b) => a[0] * b[1] - a[1] * b[0];
const len = (a) => Math.hypot(a[0], a[1]);
const translate = (x, y) => [1, 0, 0, 1, x, y];

export const emptyStitch = () => ({ regions: [], lines: [] });
export function cleanStitch(s) {
  const ok = (p) => Array.isArray(p) && p.length === 2 && p.every(Number.isFinite);
  const regions = (Array.isArray(s?.regions) ? s.regions : []).filter((r) => r && typeof r.id === 'string' && Number.isInteger(r.page) && Array.isArray(r.pts) && r.pts.length >= 3 && r.pts.every(ok))
    .map((r) => ({ id: r.id, page: r.page, pts: r.pts.map((p) => [+p[0], +p[1]]) }));
  const lines = (Array.isArray(s?.lines) ? s.lines : []).filter((l) => l && typeof l.id === 'string' && Number.isInteger(l.page) && ok(l.a) && ok(l.b))
    .map((l) => ({
      id: l.id, page: l.page, a: [+l.a[0], +l.a[1]], b: [+l.b[0], +l.b[1]], name: String(l.name || '').slice(0, 40),
      pair: typeof l.pair === 'string' ? l.pair : null, keep: l.keep === -1 ? -1 : 1,
      off: l.off && Number.isFinite(l.off.along) && Number.isFinite(l.off.across) ? { along: +l.off.along, across: +l.off.across } : null,
    }));
  // A pair is only a pair if both lines say so.
  const byId = new Map(lines.map((l) => [l.id, l]));
  for (const l of lines) if (l.pair && byId.get(l.pair)?.pair !== l.id) l.pair = null;
  return { regions, lines };
}

// ---- polygons ----

export function insidePoly(poly, p) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i];
    const b = poly[j];
    if ((a[1] > p[1]) !== (b[1] > p[1]) && p[0] < ((b[0] - a[0]) * (p[1] - a[1])) / (b[1] - a[1]) + a[0]) inside = !inside;
  }
  return inside;
}
export const polyArea = (poly) => Math.abs(poly.reduce((s, p, i) => s + cross(p, poly[(i + 1) % poly.length]), 0)) / 2;
export const rectPoly = (r) => [[r[0], r[1]], [r[2], r[1]], [r[2], r[3]], [r[0], r[3]]];

// The part of a polygon on one side of the line through a → b (side 1: left of a → b).
export function clipHalf(poly, a, b, side) {
  const d = sub(b, a);
  const val = (p) => side * cross(d, sub(p, a));
  const out = [];
  for (let i = 0; i < poly.length; i++) {
    const p = poly[i];
    const q = poly[(i + 1) % poly.length];
    const vp = val(p);
    const vq = val(q);
    if (vp >= 0) out.push(p);
    if ((vp >= 0) !== (vq >= 0)) { const t = vp / (vp - vq); out.push([p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t]); }
  }
  return out;
}

// ---- regions ----

// The regions stitching works with: the ones drawn, and for a sheet with none, its biggest viewport
// (a plan's area), else the whole sheet (title block and all: said so). pages: [{ box: [x0, y0, x1, y1],
// viewports: [[x0, y0, x1, y1]…] }] by page index (only the pages with match lines are needed).
// [{ id, page, poly, source: 'region' | 'viewport' | 'page' }]
// A sheet with match lines but no region drawn: each of its viewports stands in as a region (a
// plan-and-profile sheet's profile, say), and so does the biggest part of the sheet outside them all
// (its plan, which often has no viewport of its own: the page's scale); with no viewports, the whole
// sheet. A match line belongs to the one it's drawn in, so the plans join the plans and the profiles
// the profiles. (Taking only the biggest viewport put the plan's match lines on the profile.)
const REST_SHARE = 0.25; // the part outside the viewports counts if it's this much of the sheet (not a margin strip)
export function regionsOf(stitch, pages) {
  const out = stitch.regions.map((r) => ({ id: r.id, page: r.page, poly: r.pts, source: 'region' }));
  const drawn = new Set(stitch.regions.map((r) => r.page));
  for (const page of [...new Set(stitch.lines.map((l) => l.page))].sort((x, y) => x - y)) {
    if (drawn.has(page) || !pages[page]) continue;
    const box = pages[page].box;
    const vps = (pages[page].viewports || []).filter((v) => v[2] - v[0] > 1 && v[3] - v[1] > 1);
    if (!vps.length) { out.push({ id: `page:${page}`, page, poly: rectPoly(box), source: 'page' }); continue; }
    vps.forEach((v, i) => out.push({ id: `vp:${page}:${i}`, page, poly: rectPoly(v), source: 'viewport' }));
    const rest = restOf(box, vps);
    if (rest) out.push({ id: `rest:${page}`, page, poly: rectPoly(rest), source: 'rest' });
  }
  return out;
}
// The biggest band of the sheet clear of every viewport: above, below, left or right of them all.
function restOf(box, vps) {
  const u = [Math.min(...vps.map((v) => v[0])), Math.min(...vps.map((v) => v[1])), Math.max(...vps.map((v) => v[2])), Math.max(...vps.map((v) => v[3]))];
  const bands = [[box[0], u[3], box[2], box[3]], [box[0], box[1], box[2], u[1]], [box[0], box[1], u[0], box[3]], [u[2], box[1], box[2], box[3]]];
  const area = (r) => Math.max(0, r[2] - r[0]) * Math.max(0, r[3] - r[1]);
  const best = bands.sort((a, b) => area(b) - area(a))[0];
  return area(best) >= REST_SHARE * area(box) ? best : null;
}

// The region a match line is in: the one holding its middle (or, failing that, either end).
// A line whose middle is on (or within a hair of) a region's edge, snapped to a viewport's border say,
// or the border a profile viewport shares with the plan beside it, is in the region on its kept side,
// else the one on its other side: an edge point's in-or-out isn't to be trusted (it depends on which
// edge it is), and with two regions sharing the edge only the kept side says which is meant.
const EDGE = 2; // points: how far off the line to look for the region beside it
const ON_EDGE = 0.5; // points: a middle this close to a region's edge is on it
function distToPoly(poly, p) {
  let best = Infinity;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % poly.length];
    const ab = sub(b, a);
    const t = Math.max(0, Math.min(1, dot(sub(p, a), ab) / (dot(ab, ab) || 1)));
    best = Math.min(best, len(sub(p, [a[0] + ab[0] * t, a[1] + ab[1] * t])));
  }
  return best;
}
export function regionOfLine(line, regions) {
  const mine = regions.filter((r) => r.page === line.page);
  const mid = [(line.a[0] + line.b[0]) / 2, (line.a[1] + line.b[1]) / 2];
  const d = sub(line.b, line.a);
  const L = len(d) || 1;
  const left = [-d[1] / L * EDGE, d[0] / L * EDGE]; // (a step to the left of a → b)
  const k = line.keep === -1 ? -1 : 1;
  const beside = (s) => [mid[0] + s * left[0], mid[1] + s * left[1]];
  // (not one it isn't in: a line outside every region is shown as a problem, not joined by guesswork)
  if (mine.some((r) => distToPoly(r.poly, mid) <= ON_EDGE)) {
    const r = mine.find((x) => insidePoly(x.poly, beside(k))) || mine.find((x) => insidePoly(x.poly, beside(-k)));
    if (r) return r;
  }
  return mine.find((r) => insidePoly(r.poly, mid))
    || mine.find((r) => insidePoly(r.poly, line.a) || insidePoly(r.poly, line.b)) || null;
}

// The side of a match line to keep, at first: the side with more of its region.
export function defaultKeep(line, poly) {
  if (!poly) return 1;
  return polyArea(clipHalf(poly, line.a, line.b, 1)) >= polyArea(clipHalf(poly, line.a, line.b, -1)) ? 1 : -1;
}

// ---- lines: names, pairing, problems ----

export function nextName(stitch) {
  let n = 1;
  const taken = new Set(stitch.lines.map((l) => l.name.trim().toUpperCase()));
  while (taken.has(`ML-${n}`)) n++;
  return `ML-${n}`;
}

// Pairs a and b (and unpairs what they were paired with). Returns the stitch, changed.
export function pairLines(stitch, aId, bId) {
  const byId = new Map(stitch.lines.map((l) => [l.id, l]));
  const a = byId.get(aId);
  const b = bId ? byId.get(bId) : null;
  if (!a) return stitch;
  for (const l of [a, b]) {
    if (!l?.pair) continue;
    const was = byId.get(l.pair);
    if (was) { was.pair = null; was.off = null; }
    l.pair = null;
    l.off = null;
  }
  if (b && b.id !== a.id) { a.pair = b.id; b.pair = a.id; }
  return stitch;
}

// A line just drawn pairs itself with the only other line waiting that it could join, if there's
// exactly one (not one at another station: see mayAutoJoin). Not a line on the same sheet (a plan-and-profile sheet's plan and profile match lines
// are both waiting while that sheet is done: they'd be joined to each other), nor, where no region was
// drawn, a viewport's line with a line outside the viewports (a profile with a plan). Those can still
// be paired by name or picked. Not a line in no region either. Returns the id it paired with, or null.
const regionKind = (r) => (r.source === 'viewport' ? 'viewport' : r.source === 'rest' || r.source === 'page' ? 'sheet' : null);
// Whether two lines may be paired without being asked to (autoPair, and pairByName after Find this
// sheet's match lines): both in a region, on different sheets, and not a viewport's with a line
// outside the viewports.
// A line's station, from its name (12+00, STA 12+00.50 → 1200, 1200.5), or null: an ML-3 has none.
export function stationOfName(name) {
  const m = /^(?:STA\.?\s*)?(\d+)\s*\+\s*(\d+(?:\.\d+)?)$/i.exec(String(name || '').trim());
  return m ? +m[1] * 100 + +m[2] : null;
}
// Both lines named by station, and not the same station: never paired without being asked to.
const stationsDiffer = (a, b) => { const x = stationOfName(a.name); const y = stationOfName(b.name); return x != null && y != null && Math.abs(x - y) > 0.01; };
function mayAutoJoin(a, b, regions) {
  if (a.id === b.id || a.page === b.page || stationsDiffer(a, b)) return false;
  const ra = regionOfLine(a, regions);
  const rb = regionOfLine(b, regions);
  return !!ra && !!rb && ra.id !== rb.id && !(regionKind(ra) && regionKind(rb) && regionKind(ra) !== regionKind(rb));
}
export function autoPair(stitch, lineId, regions) {
  const line = stitch.lines.find((l) => l.id === lineId);
  if (!line || line.pair) return null;
  if (!regionOfLine(line, regions)) return null;
  const waiting = stitch.lines.filter((l) => !l.pair && mayAutoJoin(line, l, regions));
  if (waiting.length !== 1) return null;
  pairLines(stitch, lineId, waiting[0].id);
  return waiting[0].id;
}

// Lines with the same name (ML-3, or a station, 12+00) on different regions are paired, where a name
// is on exactly two lines. Returns how many pairs were made.
// auto (after Find this sheet's match lines, not asked for): only pairs autoPair would make (see
// mayAutoJoin), and a name on more than two lines (a station on two plan-and-profile sheets: two plan
// lines and two profile lines) pairs each line with the one other it may join, where there's one.
export function pairByName(stitch, regions, auto = false) {
  const groups = new Map();
  for (const l of stitch.lines) {
    const k = l.name.trim().toUpperCase().replace(/\s+/g, ' ');
    if (!k) continue;
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(l);
  }
  let made = 0;
  if (auto) {
    for (const g of groups.values()) {
      for (const a of g) {
        if (a.pair) continue;
        const mine = g.filter((b) => !b.pair && mayAutoJoin(a, b, regions));
        if (mine.length !== 1) continue;
        const b = mine[0];
        if (g.filter((c) => !c.pair && mayAutoJoin(b, c, regions)).length !== 1) continue; // (each the other's only one)
        pairLines(stitch, a.id, b.id);
        made++;
      }
    }
    return made;
  }
  for (const g of groups.values()) {
    if (g.length !== 2 || g[0].pair === g[1].id) continue;
    if (regionOfLine(g[0], regions)?.id === regionOfLine(g[1], regions)?.id) continue;
    pairLines(stitch, g[0].id, g[1].id);
    made++;
  }
  return made;
}

// What's wrong with a line, in words (or ''): too short, outside any region, an end outside its
// region, not matched, matched with a line in the same region.
export function lineProblem(line, stitch, regions) {
  if (len(sub(line.b, line.a)) < MIN_LINE) return 'Too short: draw it along the whole match line.';
  const r = regionOfLine(line, regions);
  if (!r) return 'Not in a region: draw it inside the region it belongs to.';
  if (!line.pair) return 'Not matched yet.';
  // (the line it's matched with goes by the same rules as the joining does: else it joins nothing)
  const other = stitch.lines.find((l) => l.id === line.pair);
  if (!other) return 'Not matched yet.';
  if (len(sub(other.b, other.a)) < MIN_LINE) return `Matched with ${other.name || 'a line'}, which is too short to join by.`;
  const ro = regionOfLine(other, regions);
  if (!ro) return `Matched with ${other.name || 'a line'}, which isn't in a region: it joins nothing yet.`;
  if (ro.id === r.id) return 'Matched with a line in the same region.';
  const inOrOn = (p) => insidePoly(r.poly, p) || distToPoly(r.poly, p) <= ON_EDGE; // (an end snapped to its edge is in)
  if (!inOrOn(line.a) || !inOrOn(line.b)) return 'An end is outside its region (it still works).';
  return '';
}

// ---- joining ----

// The map from line q's sheet onto line p's sheet that lays q along p, kept sides facing away from
// each other: turned, moved, and resized only if their lengths differ by more than SAME_LENGTH (a
// sheet at another scale). Then the nudge (off, in p's frame: along p, and across it, away from p's
// kept side) on top. Returns { T, scale }.
export function fitLines(p, q, off = null) {
  // q's ends go onto p's so that q's kept side lands on p's other side: a similarity keeps sides, so
  // with opposite keeps the ends go a→a, b→b; with the same keep, the line is turned end for end.
  const [q0, q1] = p.keep === -q.keep ? [q.a, q.b] : [q.b, q.a];
  const lp = len(sub(p.b, p.a));
  const lq = len(sub(q1, q0));
  let T;
  let scale = lp / (lq || 1);
  if (Math.abs(scale - 1) <= SAME_LENGTH) {
    // The same length (give or take a click): turned and moved only, middles together.
    scale = 1;
    const u = sub(p.b, p.a);
    const v = sub(q1, q0);
    const ang = Math.atan2(u[1], u[0]) - Math.atan2(v[1], v[0]);
    const c = Math.cos(ang);
    const s = Math.sin(ang);
    const R = [c, s, -s, c, 0, 0];
    const mq = [(q0[0] + q1[0]) / 2, (q0[1] + q1[1]) / 2];
    const mp = [(p.a[0] + p.b[0]) / 2, (p.a[1] + p.b[1]) / 2];
    const r = apply(R, mq);
    T = [c, s, -s, c, mp[0] - r[0], mp[1] - r[1]];
  } else T = similarity(q0, q1, p.a, p.b);
  if (off && (off.along || off.across)) {
    const u = sub(p.b, p.a);
    const L = len(u) || 1;
    const ux = [u[0] / L, u[1] / L];
    const nx = [ux[1] * p.keep, -ux[0] * p.keep]; // across: away from p's kept side
    T = mul(translate(ux[0] * off.along + nx[0] * off.across, ux[1] * off.along + nx[1] * off.across), T);
  }
  return { T, scale };
}

// How the regions join up: groups of regions (each one region alone, or a chain), each region with
// its map onto the group's first region (its own PDF points → the first region's sheet's PDF points)
// and the part kept (its region cut at each of its matched lines, its own PDF points).
// [{ pieces: [{ region, toRoot, poly, scale }], joins: [[lineId, lineId]…] }], biggest first.
export function stitchGroups(stitch, regions) {
  const lines = stitch.lines.filter((l) => len(sub(l.b, l.a)) >= MIN_LINE);
  const byId = new Map(lines.map((l) => [l.id, l]));
  const regionOf = new Map(lines.map((l) => [l.id, regionOfLine(l, regions)]));
  const edges = new Map(); // region id → [{ line, other }]
  const joined = new Set(); // lines that join two regions (the only ones a region is cut at)
  for (const l of lines) {
    const o = l.pair && byId.get(l.pair);
    const ra = regionOf.get(l.id);
    const rb = o && regionOf.get(o.id);
    if (!o || !ra || !rb || ra.id === rb.id) continue;
    if (!edges.has(ra.id)) edges.set(ra.id, []);
    edges.get(ra.id).push({ line: l, other: o });
    joined.add(l.id);
  }
  const regionById = new Map(regions.map((r) => [r.id, r]));
  const placed = new Map();
  const groups = [];
  // (first regions by page, then as drawn: the first sheet of a set leads)
  const order = [...regions].sort((x, y) => x.page - y.page);
  for (const start of order) {
    if (placed.has(start.id) || !edges.has(start.id)) continue;
    const g = { pieces: [], joins: [] };
    placed.set(start.id, { toRoot: IDENTITY, scale: 1 });
    const queue = [start.id];
    while (queue.length) {
      const id = queue.shift();
      const here = placed.get(id);
      g.pieces.push({ region: regionById.get(id), toRoot: here.toRoot, scale: here.scale });
      for (const { line, other } of edges.get(id) || []) {
        const nb = regionOf.get(other.id).id;
        if (placed.has(nb)) continue;
        // (the nudge is kept on the lower id of the two lines, in its frame)
        const [p, q] = line.id < other.id ? [line, other] : [other, line];
        const { T, scale } = fitLines(p, q, p.off);
        // T maps q's sheet onto p's; the neighbour is q's region if this one is p's, else the other way.
        const toHere = q.id === other.id ? T : inv(T);
        const s = q.id === other.id ? scale : 1 / scale;
        placed.set(nb, { toRoot: mul(here.toRoot, toHere), scale: here.scale * s });
        g.joins.push([line.id, other.id]);
        queue.push(nb);
      }
    }
    groups.push(g);
  }
  // The part of each region kept: cut at each of its lines that joins it to another region (on the
  // kept side). A line paired with one in the same region, or in none, cuts nothing: it joins nothing.
  for (const g of groups) {
    for (const pc of g.pieces) {
      let poly = pc.region.poly;
      for (const l of lines) if (joined.has(l.id) && regionOf.get(l.id)?.id === pc.region.id) poly = clipHalf(poly, l.a, l.b, l.keep);
      pc.poly = poly;
    }
  }
  return groups.sort((x, y) => y.pieces.length - x.pieces.length);
}

// The group a page (or region) is in, if any.
export const groupOf = (groups, page, regionId = null) => groups.find((g) => g.pieces.some((p) => (regionId ? p.region.id === regionId : p.region.page === page))) || null;

// Where everything in a group lands on one page: its bounds in the root's points, and whether it
// must shrink to fit a PDF page (200 in on a side, with a margin).
export const MAX_SIDE = 14400;
export function groupBounds(g) {
  const pts = g.pieces.flatMap((pc) => pc.poly.map((p) => apply(pc.toRoot, p)));
  if (!pts.length) return null;
  const xs = pts.map((p) => p[0]);
  const ys = pts.map((p) => p[1]);
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
}
