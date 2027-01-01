// Scale lookup and measurement values for markups.
import { rectContains, rectArea, dist, axes, bentPoints, FINE_ARC } from './geometry.js';
import {
  formatLength, formatArea, lengthValue, areaValue, areaUnit, formatVolume, volumeValue, DISPLAY_UNITS, UNIT_IN, isMetric, precision,
} from './units.js';

// Preferences › Measure & units: lengths, areas and volumes shown in these (a markup's own choice
// still wins; null: as its scale says).
let unitPrefs = { len: null, area: null, vol: null };
export function setUnitPrefs(p) { unitPrefs = { ...unitPrefs, ...p }; }

// ---------- old sheets kept behind their revision ----------
//
// The pages that are old revisions (stamped SUPERSEDED by Slip Sheet or a drawing set). Their markups
// were copied onto the new sheet, so totals leave the old ones out: the same pipe would count twice.
// None when every page is an old sheet: a PDF of old sheets only still adds up what's on them. A current
// page with no markups at all is still a current page, so it goes by the PDF's page count: the one
// given, else the one known for this list of markups: the open document's (setPageCountLookup, by the
// app) or that of the PDF they're being written to (setPageCount). Only for a list nobody has told of is
// it taken from the markups' own page numbers.
const pageCounts = new WeakMap(); // a list of markups -> the page count of its PDF
let pageCountLookup = () => 0;
export const setPageCountLookup = (fn) => { pageCountLookup = fn; };
export const setPageCount = (items, n) => { pageCounts.set(items, n); };
const pageCountOf = (items) => pageCountLookup(items) || pageCounts.get(items) || items.reduce((n, it) => Math.max(n, (it.page ?? 0) + 1), 0);
export function oldSheets(items, pageCount = pageCountOf(items)) {
  const old = new Set();
  for (const it of items) if (it.superseded) old.add(it.page);
  return old.size < pageCount ? old : new Set();
}

// ---------- counts: one marker per markup ----------
//
// Every count point is a markup of its own (type 'count', pts: [one point]). Counts group by their
// name (labels, totals) and subject (numbering), not by sharing one markup. splitCounts turns any
// count holding several points (older files, a paste, a tool that makes many at once) into one
// markup per point: the first keeps the id, the others get new ids, all the rest copied as it was.
// newId(it, i) names piece i (1, 2…) of count it. Returns the ids made for each split markup
// ({ oldId: [ids…] }), first one included.
export function splitCounts(items, newId) {
  if (!items.some((it) => it?.type === 'count' && it.pts?.length > 1)) return null;
  const made = {};
  const out = [];
  for (const it of items) {
    if (it?.type !== 'count' || !(it.pts?.length > 1)) { out.push(it); continue; }
    const ids = [it.id];
    const pts = it.pts;
    it.pts = [pts[0]];
    out.push(it);
    for (let i = 1; i < pts.length; i++) {
      const c = JSON.parse(JSON.stringify(it));
      c.id = newId(it, i);
      c.pts = [pts[i]];
      out.push(c);
      ids.push(c.id);
    }
    made[it.id] = ids;
  }
  items.splice(0, items.length, ...out);
  return made;
}

// Count totals by name, to check a split changed nothing: { name: number of points }.
export function countTotals(items) {
  const t = {};
  for (const it of items) if (it?.type === 'count') t[it.name || 'Count'] = (t[it.name || 'Count'] || 0) + (it.pts?.length || 0);
  return t;
}

// The counts grouped by key(it) (the name by default): where each markup's numbers start (counting on
// from the same group's points on earlier pages, then earlier markups on its page), each group's
// points on each page and the first markup there (which carries the group's label), and each group's
// total. Worked out once per redraw (countPass) or else each time it's asked for.
const countName = (it) => it.name || 'Count';
// Which markers show (set by the app: not hidden, not on a hidden layer): a page's label goes on
// the first marker that shows.
let countShown = (it) => !it.hidden;
export function setCountShown(fn) { countShown = fn; }
let countPassOn = null;
export function countPass(items) { countPassOn = { items, cache: new Map() }; }
export function countPassEnd() { countPassOn = null; }
// shown: which markers show, for this document (a saved PDF's own layers; the app's by default).
export function countIndex(items, key = countName, shown = null) {
  const isShown = shown || countShown;
  const P = !shown && countPassOn && countPassOn.items === items ? countPassOn : null;
  if (P?.cache.has(key)) return P.cache.get(key);
  const groups = new Map();
  items.forEach((it, i) => {
    if (it?.type !== 'count') return;
    const k = key(it);
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push([it, i]);
  });
  const start = new Map(), page = new Map(), total = new Map();
  for (const [k, list] of groups) {
    list.sort((a, b) => a[0].page - b[0].page || a[1] - b[1]);
    let n = 0;
    for (const [it] of list) {
      start.set(it.id, n);
      const pk = `${k}\u0000${it.page}`;
      const g = page.get(pk);
      if (g) {
        g.n += it.pts?.length || 0;
        if (!g.shown && isShown(it)) { g.lead = it.id; g.shown = true; }
      } else page.set(pk, { n: it.pts?.length || 0, lead: it.id, shown: isShown(it) });
      n += it.pts?.length || 0;
    }
    total.set(k, n);
  }
  const ix = { start, total, onPage: (k, pg) => page.get(`${k}\u0000${pg}`) || null };
  P?.cache.set(key, ix);
  return ix;
}

// The scale at a point: the viewport around it (nested viewports win: smallest area), else the
// page's own scale (a viewport marked pageScale, which covers the whole page whatever its box).
export function viewportAt(items, page, pt) {
  // (during a redraw pass, the viewports are picked out of the markups once, page by page)
  const P = countPassOn && countPassOn.items === items ? countPassOn : null;
  let list = items;
  if (P) {
    if (!P.vps) { P.vps = new Map(); for (const it of items) if (it.type === 'viewport' && it.scale) { if (!P.vps.has(it.page)) P.vps.set(it.page, []); P.vps.get(it.page).push(it); } }
    list = P.vps.get(page) || [];
  }
  return list
    .filter((it) => it.type === 'viewport' && it.page === page && it.scale && (it.pageScale || rectContains(it.rect, pt)))
    .sort((a, b) => (!!a.pageScale - !!b.pageScale) || rectArea(a.rect) - rectArea(b.rect))[0] || null;
}

export const polyLength = (pts, closed = false) => {
  let s = 0;
  for (let i = 1; i < pts.length; i++) s += dist(pts[i - 1], pts[i]);
  if (closed && pts.length > 2) s += dist(pts[pts.length - 1], pts[0]);
  return s;
};

export function polyArea(pts) {
  let a = 0;
  for (let i = 0; i < pts.length; i++) {
    const [x1, y1] = pts[i];
    const [x2, y2] = pts[(i + 1) % pts.length];
    a += x1 * y2 - x2 * y1;
  }
  return Math.abs(a) / 2;
}

// Page rotation lookup (set by the app). Needed because separate X/Y scales apply along the
// page's on-screen horizontal and vertical directions.
let rotationOf = () => 0;
export const setRotationLookup = (fn) => { rotationOf = fn; };
// Page unit lookup (set by the app): the points in one unit of a page's space, 1 unless its /UserUnit says
// otherwise. A scale counts real inches per unit of the page, so only inches on paper need it.
let unitOf = () => 1;
export const setUnitLookup = (fn) => { unitOf = fn; };
export const paperUnit = (page) => unitOf(page) || 1;
export const pageTurn = (page) => rotationOf(page) || 0;
const paperInches = (page) => paperUnit(page) / 72; // in one unit of the page
// Measures with another document's page turns and units (a sheet of a set that isn't the one open).
export function withRotations(fn, run, units = () => 1) {
  const was = [rotationOf, unitOf];
  [rotationOf, unitOf] = [fn, units];
  try { return run(); } finally { [rotationOf, unitOf] = was; }
}

// Real-world inches between two points. With a separate vertical (Y) scale, the horizontal and
// vertical parts of the segment are scaled separately (e.g. profiles with vertical exaggeration).
export function realLength(a, b, scale, page) {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  if (!scale.yInchesPerPt) return Math.hypot(dx, dy) * scale.inchesPerPt;
  const { U, V } = axes(rotationOf(page));
  return Math.hypot((dx * U[0] + dy * U[1]) * scale.inchesPerPt, (dx * V[0] + dy * V[1]) * scale.yInchesPerPt);
}
const pathLength = (pts, scale, page, closed = false) => {
  let t = 0;
  for (let i = 1; i < pts.length; i++) t += realLength(pts[i - 1], pts[i], scale, page);
  if (closed && pts.length > 2) t += realLength(pts[pts.length - 1], pts[0], scale, page);
  return t;
};

// Net area of a polygon with cutouts (holes are assumed to lie inside the outline).
// Bent (arc) sides count along their arcs.
// Quarter-degree steps along arcs: areas and lengths within about 1 in 300,000 of the true curve.
export const outlineOf = (it) => bentPoints(it.pts, it.bend, ['area', 'volume', 'polygon'].includes(it.type), FINE_ARC);
// Cutouts that overlap each other or stick out past the outline only take out what's inside the
// outline, once (worked out as shapes, with polygon-clipping when it's loaded); never below zero.
export const netArea = (it) => {
  const out = outlineOf(it);
  const holes = (it.cutouts || []).filter((h) => h.length >= 3);
  if (!holes.length) return polyArea(out);
  const pc = globalThis.polygonClipping;
  if (pc) {
    try {
      const ring = (r) => [...r.map((q) => [q[0], q[1]]), [r[0][0], r[0][1]]];
      const mp = pc.difference([[ring(out)]], ...holes.map((h) => [[ring(h)]]));
      return mp.reduce((t, poly) => t + polyArea(poly[0]) - poly.slice(1).reduce((u, h) => u + polyArea(h), 0), 0);
    } catch { /* fall back below */ }
  }
  return Math.max(0, polyArea(out) - holes.reduce((t, h) => t + polyArea(h), 0));
};

// The scale a markup measures at: the viewport most of its points are in (the first point's when
// it's a tie), so a first point dropped just outside a viewport doesn't change the whole measurement.
// (Curves made into short straight sides, see moveItem in sets.js: only the points it was drawn with count.)
// Which of its points those are, or null for one that has them all. After an edit that didn't keep the list right
// (points trimmed off, joined on): its ends, and where it turns, as the short sides hardly do.
export function ownCorners(it) {
  const { corners, pts } = it;
  if (!corners || !pts?.length) return null;
  if (corners.of === pts.length && Array.isArray(corners.at) && corners.at.length > 1 && corners.at.every((i) => pts[i])) return corners.at;
  const closed = ['polygon', 'area', 'volume', 'cloud'].includes(it.type);
  const n = pts.length;
  const at = [];
  for (let i = 0; i < n; i++) {
    if (!closed && (i === 0 || i === n - 1)) { at.push(i); continue; }
    const [a, b, c] = [pts[(i - 1 + n) % n], pts[i], pts[(i + 1) % n]];
    const [ux, uy, vx, vy] = [b[0] - a[0], b[1] - a[1], c[0] - b[0], c[1] - b[1]];
    if (Math.abs(Math.atan2(ux * vy - uy * vx, ux * vx + uy * vy)) > 3 * Math.PI / 180) at.push(i);
  }
  return at.length > 1 ? at : null;
}
export function viewportFor(items, it) {
  const own = ownCorners(it);
  const pts = own ? own.map((i) => it.pts[i]) : it.pts || [];
  if (!pts.length) return null;
  const first = viewportAt(items, it.page, pts[0]);
  if (pts.length < 3) return first;
  const count = new Map();
  for (const q of pts) { const v = viewportAt(items, it.page, q); count.set(v, (count.get(v) || 0) + 1); }
  let best = first; let n = count.get(first) || 0;
  for (const [v, c] of count) if (c > n) { best = v; n = c; }
  return best;
}

// A point put in on side `seg`, or taken out. The same points go on saying which scale it goes by.
export function addPoint(it, seg, at) {
  const own = ownCorners(it);
  it.pts.splice(seg + 1, 0, [...at]);
  if (own) it.corners = { of: it.pts.length, at: own.map((i) => (i > seg ? i + 1 : i)) };
  if (it.bend) { it.bend.splice(seg, 1, 0, 0); if (!it.bend.some((x) => x)) delete it.bend; } // the side split in two goes straight
}
export function removePoint(it, vi) {
  const closed = ['polygon', 'area', 'volume', 'cloud'].includes(it.type);
  const own = ownCorners(it);
  it.pts.splice(vi, 1);
  if (own) {
    const left = own.filter((i) => i !== vi).map((i) => (i > vi ? i - 1 : i));
    it.corners = { of: it.pts.length, at: [...new Set([...left, ...(closed ? [] : [0, it.pts.length - 1])])].sort((a, b) => a - b) }; // (an end is always one)
  }
  if (it.bend) { // the two sides that met there become one straight side
    const b = it.pts.map((_, k) => it.bend[k >= vi ? k + 1 : k] || 0);
    if (closed || vi > 0) b[(vi - 1 + b.length) % b.length] = 0;
    it.bend = b;
    if (!it.bend.some((x) => x)) delete it.bend;
  }
}

export function angleDeg(pts) {
  const [a, v, b] = pts;
  const a1 = Math.atan2(a[1] - v[1], a[0] - v[0]);
  const a2 = Math.atan2(b[1] - v[1], b[0] - v[0]);
  let d = Math.abs(a2 - a1) * 180 / Math.PI;
  if (d > 180) d = 360 - d;
  return d;
}

export const TYPE_NAMES = {
  callout: 'Callout', text: 'Text', line: 'Line', arrow: 'Arrow', polyline: 'Polyline',
  rect: 'Rectangle', ellipse: 'Ellipse', cloud: 'Cloud', measure: 'Length', polylength: 'Polylength',
  area: 'Area', volume: 'Volume', radius: 'Radius', grade: 'Grade', count: 'Count', angle: 'Angle', viewport: 'Viewport', stamp: 'Stamp', symbol: 'Symbol', tsym: 'True-scale symbol', cloudplus: 'Cloud Callout', legend: 'Legend', redact: 'Redaction', highlight: 'Highlight', link: 'Link', field: 'Form field', polygon: 'Polygon', underline: 'Underline', strikeout: 'Strikethrough', replace: 'Replace text', note: 'Note', flag: 'Flag', dim: 'Dimension',
};

// Everything the UI, PDF and CSV need to know about a measurement.
// { label, value, unit, perimeter?, viewport }
const DISPLAY_UNIT_KEYS = new Set(DISPLAY_UNITS.map(([k]) => k));
// ---------- slope ----------
// it.slope = { v, as }: a length or area measured on a plan that really runs up a slope (a roof, an
// embankment, a ramp). as: 'pitch' (v in 12, e.g. 6 for 6/12), 'pct' (percent) or 'deg' (degrees).
// The measurement then shows the true sloped length or area; the plan value is kept alongside.
export const SLOPE_KINDS = [['pitch', 'Pitch (x/12)'], ['pct', 'Percent'], ['deg', 'Degrees'], ['ratio', 'Ratio (x:1)']];
export function slopeFactor(sl) {
  if (!sl || !(+sl.v > 0)) return 1;
  const v = +sl.v;
  const t = sl.as === 'pct' ? v / 100 : sl.as === 'deg' ? Math.tan((Math.min(v, 89.9) * Math.PI) / 180) : sl.as === 'ratio' ? 1 / v : v / 12;
  return Math.sqrt(1 + t * t);
}
export function slopeText(sl) {
  if (!sl || !(+sl.v > 0)) return '';
  const v = +(+sl.v).toFixed(3);
  // (a percentage at the slopes' precision, Preferences › Units; a pitch, angle or ratio as typed)
  return sl.as === 'pct' ? `${(+sl.v).toFixed(precision().slope)}%` : sl.as === 'deg' ? `${v}°` : sl.as === 'ratio' ? `${v}:1` : `${v}/12`;
}

// Each segment of a polyline measurement on its own (Details › Show each segment's length):
// [{ pts, label }], pts the segment as drawn (an arc segment as points along it), label its length
// with the same scale, units and slope as the total.
export function segmentLabels(items, it) {
  if (it.type !== 'polylength' || (it.pts?.length || 0) < 2) return [];
  const vp = viewportFor(items, it);
  const s = vp?.scale;
  const lu = (s && DISPLAY_UNIT_KEYS.has(it.lenUnit) && it.lenUnit) || (s && unitPrefs.len) || s?.display;
  const k = slopeFactor(it.slope);
  const out = [];
  for (let i = 0; i < it.pts.length - 1; i++) {
    const seg = bentPoints([it.pts[i], it.pts[i + 1]], Array.isArray(it.bend) ? [it.bend[i]] : null, false, FINE_ARC);
    let label;
    if (s) label = formatLength(pathLength(seg, s, it.page) * k, lu, false, s.denom);
    else { let pt = 0; for (let j = 1; j < seg.length; j++) pt += dist(seg[j - 1], seg[j]); label = `${(pt * paperInches(it.page) * k).toFixed(2)}"`; }
    out.push({ pts: seg, label });
  }
  return out;
}

// (a volume's words on the sheet: its depth, as Bluebeam can show it)
const depthSaid = (it, unit, denom) => (it.type === 'volume' && it.shows === 'depth' ? { said: `D = ${formatLength(it.depth || 0, unit, false, denom)}` } : {});
export function measureInfo(items, it) {
  const r = measureInfoPlan(items, it);
  const k = slopeFactor(it.slope);
  if (!r || k === 1 || !['measure', 'polylength', 'area'].includes(it.type)) return r;
  // Along the slope: the value, its label and any totals use the sloped amount; the plan amount stays.
  const s = r.viewport?.scale;
  const sl = slopeText(it.slope);
  const out = { ...r, plan: { label: r.label, value: r.value }, slopeText: sl };
  if (it.type === 'area') {
    if (!s) return { ...out, value: r.value * k, label: `${(r.value * k).toFixed(precision().area)} sq in on paper (no scale) (${sl} slope)` };
    const sqIn = r.sqIn * k;
    out.sqIn = sqIn;
    out.area = formatArea(sqIn, s.display, it.areaUnit || unitPrefs.area);
    out.value = areaValue(sqIn, s.display, it.areaUnit || unitPrefs.area);
    out.label = `${out.area} (${sl} slope)`;
    return out;
  }
  const lu = (s && DISPLAY_UNIT_KEYS.has(it.lenUnit) && it.lenUnit) || (s && unitPrefs.len) || s?.display;
  if (!s) return { ...out, value: r.value * k, label: `${(r.value * k).toFixed(2)}" on paper (no scale) (${sl} slope)` };
  const inches = r.inches * k;
  return { ...out, ...lengthValue(inches, lu), inches, label: `${formatLength(inches, lu, false, s?.denom)} (${sl} slope)` };
}

function measureInfoPlan(items, it) {
  const vp = it.pts?.length ? viewportFor(items, it) : null;
  const s = vp?.scale;
  // a markup's own length unit (Details › Units) over its scale's
  const lu = (s && DISPLAY_UNIT_KEYS.has(it.lenUnit) && it.lenUnit) || (s && unitPrefs.len) || s?.display;
  switch (it.type) {
    case 'measure':
    case 'dim': { // a dimension measures its first two points (the third places its line)
      const paper = dist(it.pts[0], it.pts[1]) * paperInches(it.page);
      if (!s) return { label: `${paper.toFixed(2)}" on paper (no scale)`, value: paper, unit: 'paper in', viewport: null };
      const inches = realLength(it.pts[0], it.pts[1], s, it.page);
      return { label: formatLength(inches, lu, false, s?.denom), ...lengthValue(inches, lu), viewport: vp, inches };
    }
    case 'polylength': {
      const line = outlineOf(it);
      const paper = polyLength(line) * paperInches(it.page);
      if (!s) return { label: `${paper.toFixed(2)}" on paper (no scale)`, value: paper, unit: 'paper in', viewport: null };
      const inches = pathLength(line, s, it.page);
      return { label: formatLength(inches, lu, false, s?.denom), ...lengthValue(inches, lu), viewport: vp, inches };
    }
    case 'radius': {
      const r = dist(it.pts[0], it.pts[1]) * (it.asDiameter ? 2 : 1) * paperInches(it.page);
      const sym = it.asDiameter ? 'Ø' : 'R';
      if (s && it.asDiameter && it.around) { // (its circumference, as Bluebeam words it)
        const round = realLength(it.pts[0], it.pts[1], s, it.page) * 2 * Math.PI;
        return { label: `C = ${formatLength(round, lu, false, s?.denom)}`, ...lengthValue(round, lu), viewport: vp };
      }
      if (!s && it.asDiameter && it.around) { const round = r * Math.PI; return { label: `C = ${round.toFixed(2)}" on paper (no scale)`, value: round, unit: 'paper in', viewport: null }; }
      if (!s) return { label: `${sym} ${r.toFixed(2)}" on paper (no scale)`, value: r, unit: 'paper in', viewport: null };
      const inches = realLength(it.pts[0], it.pts[1], s, it.page) * (it.asDiameter ? 2 : 1);
      return { label: `${sym} ${formatLength(inches, lu, false, s?.denom)}`, ...lengthValue(inches, lu), viewport: vp };
    }
    case 'area':
    case 'volume': {
      const a = netArea(it);
      const outline = outlineOf(it);
      const p = polyLength(outline, true);
      const onPaper = a * paperInches(it.page) ** 2;
      if (!s) return { label: `${onPaper.toFixed(precision().area)} sq in on paper (no scale)`, value: onPaper, unit: 'paper sq in', perimeter: '', viewport: null, ...depthSaid(it, lu || 'ft-in') };
      const sqIn = a * s.inchesPerPt * (s.yInchesPerPt || s.inchesPerPt);
      const area = formatArea(sqIn, s.display, (it.type === 'area' ? it.areaUnit : null) || unitPrefs.area);
      const perimIn = pathLength(outline, s, it.page, true);
      const base = { perimeter: formatLength(perimIn, lu, false, s?.denom), perim: lengthValue(perimIn, lu), sqIn, viewport: vp, area };
      if (it.type === 'area') return { label: area, value: areaValue(sqIn, s.display, it.areaUnit || unitPrefs.area), unit: areaUnit(s.display, it.areaUnit || unitPrefs.area), ...base };
      const cuIn = sqIn * (it.depth || 0);
      return {
        label: formatVolume(cuIn, s.display, it.volUnit || unitPrefs.vol), ...volumeValue(cuIn, s.display, it.volUnit || unitPrefs.vol), ...base,
        ...depthSaid(it, lu, s.denom),
        depthLabel: formatLength(it.depth || 0, s.display, true), // (put in the Depth box to edit)
      };
    }
    case 'angle': {
      // The angle between the two lines as drawn on the sheet, as Bluebeam measures it. A separate
      // vertical scale (a profile's exaggeration) doesn't change it: that would read a drawn 90° as 28°.
      const d = angleDeg(it.pts);
      return { label: `${d.toFixed(2)} °`, value: +d.toFixed(2), unit: 'degrees', viewport: null }; // (as Bluebeam words it)
    }
    case 'grade': {
      // Slope of a line on a profile: rise (vertical scale) over run (horizontal scale), as a
      // percent in the direction of increasing station (left to right on the sheet).
      if (!s) return { label: 'Grade (no scale here)', value: 0, unit: '%', viewport: null };
      const { U, V } = axes(rotationOf(it.page));
      const [a, b] = it.pts;
      const dx = b[0] - a[0];
      const dy = b[1] - a[1];
      const run = (dx * U[0] + dy * U[1]) * s.inchesPerPt;
      const rise = (dx * V[0] + dy * V[1]) * (s.yInchesPerPt || s.inchesPerPt);
      const lu2 = lu === 'ft-in' ? 'ft' : lu;
      const ends = vp.profile ? it.pts.map((p) => {
        const q = profileAt(vp, it.page, p);
        return { p, text: `STA ${formatStation(q.sta, isMetric(s.display))}  EL ${q.elev.toFixed(2)}` };
      }) : null;
      if (Math.abs(run) < 1e-6) return { label: 'Vertical (no grade)', value: 0, unit: '%', viewport: vp, ends };
      const g = (rise / run) * 100;
      const dEl = rise * Math.sign(run);
      return {
        label: `${g >= 0 ? '+' : '−'}${Math.abs(g).toFixed(precision().slope)}%`, value: g, unit: '%', viewport: vp, ends,
        detail: `${dEl >= 0 ? 'Rises' : 'Drops'} ${formatLength(Math.abs(rise), lu2)} over ${formatLength(Math.abs(run), lu2)}`,
      };
    }
    case 'count':
    { // with the same name on other pages too: this page's number and the running total
      // (the label is the name's count on this page, each marker being a markup of its own)
      const nm = it.name || 'Count';
      const ix = items?.length ? countIndex(items) : null;
      const here = ix?.onPage(nm, it.page)?.n ?? it.pts.length;
      const total = ix?.total.get(nm) ?? here;
      const label = total > here ? `${nm}: ${here} · ${total} total` : `${nm}: ${here}`;
      return { label, value: it.pts.length, unit: 'ea', viewport: vp };
    }
    case 'tsym': { // parking stalls count as stalls (legends total them)
      if (it.kind !== 'parking' && it.kind !== 'ada') return null;
      const n = it.kind === 'ada' ? 1 : Math.max(1, Math.round(+it.p?.n || 1));
      return { label: `${n} stall${n === 1 ? '' : 's'}`, value: n, unit: 'stalls', viewport: vp };
    }
    default:
      return null;
  }
}

// ---------- profiles ----------
// A viewport can carry a datum: one point whose station and elevation are known,
// vp.profile = { pt, sta, elev } (feet, or meters when the scale shows metric units).
// With the viewport's horizontal and vertical scales, every other point's station and elevation follow.
export const profileUnit = (s) => (isMetric(s.display) ? 'm' : 'ft');

export function profileAt(vp, page, p) {
  const s = vp?.scale;
  const d = vp?.profile;
  if (!s || !d) return null;
  const { U, V } = axes(rotationOf(page));
  const dx = p[0] - d.pt[0];
  const dy = p[1] - d.pt[1];
  const k = UNIT_IN[profileUnit(s)];
  return {
    sta: d.sta + ((dx * U[0] + dy * U[1]) * s.inchesPerPt) / k,
    elev: d.elev + ((dx * V[0] + dy * V[1]) * (s.yInchesPerPt || s.inchesPerPt)) / k,
  };
}

// 1250.5 ft -> "12+50.50"; metric 1250.5 m -> "1+250.500". Feet show the decimals Preferences ›
// Units › Precision says (0 to 3); `exact`: two, whatever it says (a box to edit, an export).
export function formatStation(sta, metric = false, exact = false) {
  const per = metric ? 1000 : 100;
  const dec = metric ? 3 : exact ? 2 : precision().sta;
  const a = Math.abs(sta);
  let hi = Math.floor(a / per);
  let lo = a - hi * per;
  if (+lo.toFixed(dec) >= per) { hi += 1; lo = 0; }
  return `${sta < 0 ? '-' : ''}${hi}+${lo.toFixed(dec).padStart((metric ? 3 : 2) + (dec ? 1 + dec : 0), '0')}`;
}

// "12+50", "STA 12+50.25", "1+250.5" (metric: three digits after the +) or a plain number.
// metric: true (1+050 is 1050 m), false (10+50 is 1050 ft) or unknown (guessed from the digits after
// the +: three or more is metric).
export function parseStation(str, metric = null) {
  const t = String(str ?? '').trim().replace(/^sta\.?\s*/i, '').replace(/\s+/g, '');
  const m = t.match(/^(-?)(\d+)\+(\d+(?:\.\d*)?)$/);
  const per = metric === true ? 1000 : metric === false ? 100 : null;
  if (m) return (m[1] ? -1 : 1) * (Number(m[2]) * (per ?? (m[3].split('.')[0].length >= 3 ? 1000 : 100)) + Number(m[3]));
  const n = Number(t);
  return t !== '' && Number.isFinite(n) ? n : NaN;
}

// ---------- alignments (stationing) ----------
// A Polylength drawn along a centerline can be an alignment: it.alignment = { name, sta0, reverse }.
// Any point's station is the start station plus the distance along the line to the point's foot on
// it, and its offset is the distance from the line, left (LT) or right (RT) looking up-station.
// Page points to real distances (inches on the ground) and back, so separate across and up scales
// project, measure and offset the way the ground does. (U, V: the sheet's across and up, a rotation.)
export function ground(s, page) {
  const ix = s.inchesPerPt;
  const iy = s.yInchesPerPt || s.inchesPerPt;
  const { U, V } = s.yInchesPerPt ? axes(rotationOf(page)) : { U: [1, 0], V: [0, 1] };
  return {
    real: (q) => [(q[0] * U[0] + q[1] * U[1]) * ix, (q[0] * V[0] + q[1] * V[1]) * iy],
    back: (r) => { const u = r[0] / ix; const v = r[1] / iy; return [u * U[0] + v * V[0], u * U[1] + v * V[1]]; },
  };
}

export function stationOf(items, al, p) {
  const s = viewportFor(items, al)?.scale;
  if (!s || al.pts.length < 2) return null;
  const line = bentPoints(al.pts, al.bend, false, FINE_ARC); // curved sides count along their arcs
  const { real } = ground(s, al.page);
  const pts = (al.alignment?.reverse ? [...line].reverse() : line).map(real);
  const P = real(p);
  const k = UNIT_IN[profileUnit(s)];
  let best = null;
  let along = 0;
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1];
    const b = pts[i];
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const L2 = dx * dx + dy * dy;
    if (!L2) continue; // a repeated point: no length, nothing to measure from
    const t = Math.max(0, Math.min(1, ((P[0] - a[0]) * dx + (P[1] - a[1]) * dy) / L2));
    const foot = [a[0] + dx * t, a[1] + dy * t];
    const d = Math.hypot(P[0] - foot[0], P[1] - foot[1]);
    if (!best || d < best.d) {
      const cross = dx * (P[1] - a[1]) - dy * (P[0] - a[0]); // y up (a page turn keeps sides): positive is to the left
      best = { d, sta: (al.alignment?.sta0 || 0) + (along + Math.hypot(foot[0] - a[0], foot[1] - a[1])) / k, off: d / k, side: cross > 0 ? 'LT' : 'RT' };
    }
    along += Math.sqrt(L2);
  }
  if (!best) return null; // every point in one place
  return { ...best, metric: profileUnit(s) === 'm', unit: profileUnit(s) };
}

// The point at a station and offset (offset in the alignment's units, LT or RT looking up-station),
// on the alignment's page; or { error }. Worked out on the ground (square to the alignment there),
// then put back on the sheet, so it's the inverse of stationOf.
export function pointAtStation(items, al, sta, off = 0, side = 'RT') {
  const s = viewportFor(items, al)?.scale;
  if (!s || al.pts.length < 2) return { error: 'The alignment isn\'t in a viewport or page with a scale.' };
  const line = bentPoints(al.pts, al.bend, false, FINE_ARC);
  const { real, back } = ground(s, al.page);
  const pts = (al.alignment?.reverse ? [...line].reverse() : line).map(real);
  const k = UNIT_IN[profileUnit(s)];
  const sta0 = al.alignment?.sta0 || 0;
  const want = (sta - sta0) * k; // real inches along
  const lens = pts.slice(1).map((b, i) => Math.hypot(b[0] - pts[i][0], b[1] - pts[i][1]));
  const total = lens.reduce((t, L) => t + L, 0);
  if (!(total > 0)) return { error: 'The alignment has no length.' };
  if (want < -1e-6 || want > total + 1e-3) return { error: `STA ${formatStation(sta, profileUnit(s) === 'm')} is off the alignment (it runs ${formatStation(sta0, profileUnit(s) === 'm')} to ${formatStation(sta0 + total / k, profileUnit(s) === 'm')}).` };
  let along = 0;
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1]; const b = pts[i];
    const L = lens[i - 1];
    if (L < 1e-9) continue; // a repeated point: no direction to offset from
    if (want <= along + L + 1e-6 || along + L >= total - 1e-9) {
      const t = Math.max(0, Math.min(1, (want - along) / L));
      const foot = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
      const n = [-(b[1] - a[1]) / L, (b[0] - a[0]) / L]; // left of the direction of travel (y up), on the ground
      const d = Math.abs(off) * k * (/^l/i.test(side) ? 1 : -1) * (off < 0 ? -1 : 1); // a negative offset is to the other side (-40 RT is 40 LT)
      return { pt: back([foot[0] + n[0] * d, foot[1] + n[1] * d]), foot: back(foot) };
    }
    along += L;
  }
  return { error: 'The alignment has no length.' };
}

export const formatStaOff = (q, exact = false) => `STA ${formatStation(q.sta, q.metric, exact)}, ${q.off.toFixed(2)}${q.metric ? ' m' : "'"} ${q.off < 0.005 ? 'CL' : q.side}`;

// ---------- coordinates (northing / easting) ----------
// A viewport tied to two points of known coordinates: vp.coords = { a: { pt, n, e }, b: { pt, n, e } }.
// The sheet maps to the ground by a rotation, scale and shift (no mirror): in complex numbers,
// ground = A · page + B, with page = x + iy (PDF points, y up) and ground = E + iN.
export function coordTransform(vp) {
  const c = vp?.coords;
  if (!c?.a || !c?.b) return null;
  const z1 = [c.a.pt[0], c.a.pt[1]];
  const z2 = [c.b.pt[0], c.b.pt[1]];
  const w1 = [c.a.e, c.a.n];
  const w2 = [c.b.e, c.b.n];
  const dz = [z2[0] - z1[0], z2[1] - z1[1]];
  const dw = [w2[0] - w1[0], w2[1] - w1[1]];
  const d2 = dz[0] * dz[0] + dz[1] * dz[1];
  if (!d2) return null;
  const A = [(dw[0] * dz[0] + dw[1] * dz[1]) / d2, (dw[1] * dz[0] - dw[0] * dz[1]) / d2];
  const mul = (a, b) => [a[0] * b[0] - a[1] * b[1], a[0] * b[1] + a[1] * b[0]];
  const Az1 = mul(A, z1);
  const B = [w1[0] - Az1[0], w1[1] - Az1[1]];
  return {
    at: (p) => { const w = mul(A, p); return { e: w[0] + B[0], n: w[1] + B[1] }; },
    unitsPerPt: Math.hypot(A[0], A[1]), // ground units per PDF point
    rotation: Math.atan2(A[1], A[0]) * 180 / Math.PI,
  };
}

export const formatNE = (q) => `N ${q.n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}  E ${q.e.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
