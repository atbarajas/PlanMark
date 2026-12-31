// Reading what a drawing says about its own scale, and checking a takeoff against it.
//
// - Dimensions written on the sheet (25'-0", 150.00', 3.50 m, 1500 mm) near a line, for Verify Scale.
// - Scale notes (1" = 20', 1/4" = 1'-0", 1:500, NTS), for Check Takeoff.
// - Check Takeoff: measurements with no scale or crossing into another scale, areas counted twice,
//   duplicate lengths and count markers, empty measurements, and viewports whose scale disagrees
//   with the scale written on the drawing.
//
// Everything here works in PDF points (page space), like the markups and the text quads.

import { shapeArea, intersectShapes } from './boolean.js';
import { dist, bbox, rectContains, rectArea } from './geometry.js';
import { SCALE_PRESETS, formatLength, isMetric, UNIT_IN, inchesPerPtToRatio } from './units.js';
import { viewportAt, polyArea, netArea, outlineOf, measureInfo, TYPE_NAMES, paperUnit } from './measure.js';
import { scaleDoubt, doubtWords, onlyUnknown, unknownPart } from './pagescale.js';
import { matchItems } from './textsearch.js';

const num = (s) => {
  s = String(s || '').trim();
  if (!s) return 0;
  return s.split(/\s+/).reduce((t, part) => {
    const [n, d] = part.split('/');
    return t + (d ? +n / +d : +n);
  }, 0);
};

// ---- dimensions ----

const FT = `['’′]`;
const IN = `["”″]`;
const INCH_PART = `\\d{1,2}(?:\\.\\d+)?(?:\\s+\\d{1,2}\\/\\d{1,2})?|\\d{1,2}\\/\\d{1,2}`;
// Feet (and inches): 25'-6", 25' 6 1/2", 150.00'. Not the minutes of a bearing (45°12'30").
const RE_FTIN = `(?<![\\d.°'’′"”″])(\\d{1,6}(?:\\.\\d+)?)\\s*${FT}(?:\\s*-?\\s*(${INCH_PART})\\s*${IN})?(?![\\d°])`;
// Inches alone: 6", 3 1/2". Not the seconds of a bearing.
const RE_IN = `(?<![\\d.°'’′"”″/])(\\d{1,3}(?:\\.\\d+)?(?:\\s+\\d{1,2}\\/\\d{1,2})?|\\d{1,2}\\/\\d{1,2})\\s*${IN}(?![\\d])`;
// A number and a unit word: 3.50 m, 1500 mm, 120 LF, 25 ft.
const RE_UNIT = `(?<![\\d.])(\\d{1,6}(?:[.,]\\d+)?)\\s*(mm|cm|m|ft|feet|lf|in)\\b(?![²³2/])`;
const DIM_RE = new RegExp(`${RE_FTIN}|${RE_IN}|${RE_UNIT}`, 'gi');
const UNIT_INCHES = { mm: 1 / 25.4, cm: 1 / 2.54, m: 1 / 0.0254, ft: 12, feet: 12, lf: 12, in: 1 };

// The length (real inches) written in one dimension match, and its kind of unit.
function dimValue(m) {
  if (m[1] !== undefined) return { inches: num(m[1]) * 12 + num(m[2]), unit: 'ft' };
  if (m[3] !== undefined) return { inches: num(m[3]), unit: 'in' };
  const u = m[5].toLowerCase();
  return { inches: num(m[4].replace(',', '.')) * UNIT_INCHES[u], unit: u === 'mm' || u === 'cm' || u === 'm' ? u : 'ft' };
}

// Every dimension written on a page: [{ text, inches, unit, quads, c (centre), h (text height), dir }].
export function pageDimensions(items) {
  return matchItems(items, DIM_RE).map(({ m, quads }) => {
    const { inches, unit } = dimValue(m);
    const q = quads[0];
    const all = quads.flat();
    const c = [all.reduce((s, p) => s + p[0], 0) / all.length, all.reduce((s, p) => s + p[1], 0) / all.length];
    const dx = q[1][0] - q[0][0];
    const dy = q[1][1] - q[0][1];
    const L = Math.hypot(dx, dy) || 1;
    return { text: m[0].trim(), inches, unit, quads, c, h: dist(q[0], q[3]) || 6, dir: [dx / L, dy / L] };
  }).filter((d) => d.inches > 0);
}

// Dimensions written next to the line a→b, best first. A dimension's text sits on or just beside
// its line, near the middle, and usually runs along it.
export function dimensionsNear(dims, a, b) {
  const L = dist(a, b);
  if (!(L > 0)) return [];
  const u = [(b[0] - a[0]) / L, (b[1] - a[1]) / L];
  const out = [];
  for (const d of dims) {
    const rx = d.c[0] - a[0];
    const ry = d.c[1] - a[1];
    const t = (rx * u[0] + ry * u[1]) / L;          // 0 at a, 1 at b
    const off = Math.abs(rx * u[1] - ry * u[0]);     // distance from the line
    if (t < -0.15 || t > 1.15) continue;
    if (off > Math.max(4 * d.h, 0.15 * L, 24)) continue;
    const parallel = Math.abs(d.dir[0] * u[1] - d.dir[1] * u[0]) < 0.26; // within ~15°
    out.push({ ...d, score: off / d.h + 3 * Math.abs(t - 0.5) + (parallel ? 0 : 2) });
  }
  return out.sort((x, y) => x.score - y.score);
}

// ---- standard scales ----

const ENG_MORE = [5, 10, 15, 20, 25, 30, 40, 50, 60, 80, 100, 120, 150, 200, 250, 300, 400, 500, 1000];
const METRIC_MORE = [1, 2, 5, 10, 20, 25, 50, 75, 100, 125, 200, 250, 500, 1000, 1250, 2000, 2500, 5000];
const STANDARD = [
  ...SCALE_PRESETS.filter((p) => p.group === 'Architectural'),
  ...ENG_MORE.map((n) => ({ group: 'Engineering', label: `1" = ${n}'`, ratio: 12 * n, display: 'ft' })),
  ...METRIC_MORE.map((n) => ({ group: 'Metric', label: `1:${n}`, ratio: n, display: n <= 20 ? 'mm' : 'm' })),
];

// The standard scale nearest a ratio (real length / paper length), within `tol` (fraction), or null.
// `metric` picks metric scales (1:n) or imperial ones (architectural and engineering).
export function nearestStandard(ratio, metric, tol = 0.03) {
  let best = null;
  for (const s of STANDARD) {
    if ((s.group === 'Metric') !== !!metric) continue;
    const off = Math.abs(ratio / s.ratio - 1);
    if (off <= tol && (!best || off < best.off)) best = { ...s, off };
  }
  return best;
}

// ---- scale notes ----

const RE_IMP = `(\\d+(?:\\s+\\d{1,2}\\/\\d{1,2})?|\\d{1,2}\\/\\d{1,2}|\\d*\\.\\d+)\\s*(?:${IN}|in(?:ch(?:es)?)?\\.?)\\s*=\\s*(\\d+(?:\\.\\d+)?)\\s*(?:${FT}|ft\\.?|feet|foot)(?:\\s*-\\s*(${INCH_PART})\\s*${IN})?`;
const RE_MET = `(?<![\\d.:])1\\s*:\\s*(\\d{1,6}(?:[.,]\\d+)?)(?![\\d:])`;
const RE_NTS = `\\bN\\.?\\s?T\\.?\\s?S\\b\\.?|\\bNOT\\s+TO\\s+SCALE\\b`;
const NOTE_RE = new RegExp(`${RE_IMP}|${RE_MET}|(${RE_NTS})`, 'gi');

// Scale notes written on a page: [{ text, ratio (real / paper) | nts: true, c (centre) }].
export function scaleNotes(items) {
  const out = [];
  for (const { m, quads, text } of matchItems(items, NOTE_RE)) {
    const all = quads.flat();
    const c = [all.reduce((s, p) => s + p[0], 0) / all.length, all.reduce((s, p) => s + p[1], 0) / all.length];
    const at = { index: m.index, end: m.index + m[0].length, line: text };
    if (m[5] !== undefined) { out.push({ text: m[0].trim(), nts: true, c, ...at }); continue; }
    if (m[1] !== undefined) {
      const paper = num(m[1]);
      const real = num(m[2]) * 12 + num(m[3]);
      if (paper > 0 && real > 0) out.push({ text: m[0].trim(), ratio: real / paper, metric: false, c, ...at });
      continue;
    }
    const n = num(m[4].replace(',', '.'));
    // "1:5" alone is more likely a slope or a ratio than a scale, unless SCALE is written just before it.
    const said = /scale/i.test(text.slice(Math.max(0, m.index - 16), m.index));
    if (n > 0 && (n >= 10 || said)) out.push({ text: m[0].trim(), ratio: n, metric: true, c, ...at });
  }
  return out;
}

// The axes of scale notes (from scaleNotes): a Map note -> 'x' | 'y' (notes with none are left out).
// The axis word goes before its scale (HORIZ: 1" = 20'  VERT: 1" = 2') or after it
// (1" = 20' HORIZ  1" = 2' VERT), and one line keeps to one way: notes a few characters apart are
// read together, as trailing when the first has no word before it and the last has one after it.
const AXIS_BEFORE = /(?:^|[^A-Z0-9])(H|HOR|HORIZ\w*|V|VER|VERT\w*)\.?\s*(?:SCALE)?\s*[:=]?\s*$/i;
const AXIS_AFTER = /^\s*\(?(H|HOR|HORIZ\w*|V|VER|VERT\w*)\b/i;
const axisOf = (w) => (w ? (/^H/i.test(w) ? 'x' : 'y') : null);
export function noteAxes(notes) {
  const out = new Map();
  const byLine = new Map();
  for (const n of notes) if (n.line != null) { if (!byLine.has(n.line)) byLine.set(n.line, []); byLine.get(n.line).push(n); }
  for (const [line, list] of byLine) {
    list.sort((a, b) => a.index - b.index);
    // Runs of notes close together (on one title line).
    const runs = [];
    for (const n of list) {
      const last = runs[runs.length - 1];
      if (last && n.index - last[last.length - 1].end <= 30) last.push(n); else runs.push([n]);
    }
    for (const run of runs) {
      const words = run.map((n, i) => {
        const from = i ? run[i - 1].end : Math.max(0, n.index - 24);
        const to = i < run.length - 1 ? run[i + 1].index : Math.min(line.length, n.end + 16);
        return { before: axisOf(AXIS_BEFORE.exec(line.slice(from, n.index))?.[1]), after: axisOf(AXIS_AFTER.exec(line.slice(n.end, to))?.[1]) };
      });
      const trailing = run.length > 1 ? !words[0].before && !!words[run.length - 1].after : !words[0].before;
      run.forEach((n, i) => {
        const ax = trailing ? words[i].after : words[i].before;
        if (ax) out.set(n, ax);
      });
    }
  }
  return out;
}

// ---- a sheet's scale, from its notes ----

// The scale a sheet is drawn at, from the scale notes on it (scaleNotes, each with dc: its centre as
// the page is shown, in points), the page's size as shown (w, h points) and all its text.
// - main: the note most likely to be the sheet's scale: one in the title block (the right or bottom
//   strip) if there is one, else the most common; null if none.
// - others: the other scales written (details, a profile's vertical scale).
// - small: the sheet is 11×17 or so (a half-size print of a 22×34 or 24×36 set, perhaps).
// - halfClue: the sheet says so ("HALF SIZE", "REDUCED", "22X34"...).
export function sheetScaleGuess(notes, w, h, text = '') {
  // A vertical scale (a profile's) isn't the sheet's scale, unless it's the only one.
  const all = notes.filter((n) => n.ratio);
  const axes = noteAxes(all);
  const across = all.filter((n) => axes.get(n) !== 'y');
  const real = across.length ? across : all;
  const small = Math.max(w, h) / 72 <= 18.6;
  const halfClue = /HALF[\s-]*SIZE|REDUCED\s+(?:PRINT|SIZE|SCALE)|\b(?:22|24)\s*["”]?\s*[X×]\s*(?:34|36)\b/i.test(text);
  if (!real.length) return { main: null, others: [], nts: notes.some((n) => n.nts), small, halfClue };
  const inTitleBlock = (n) => n.dc && (n.dc[0] > 0.68 * w || n.dc[1] > 0.8 * h);
  const groups = [];
  for (const n of real) {
    const g = groups.find((x) => x.metric === n.metric && Math.abs(x.ratio / n.ratio - 1) < 0.01);
    const tb = inTitleBlock(n);
    if (g) { g.count++; if (tb && !g.tb) { g.tb = true; g.c = n.c; } } else groups.push({ ratio: n.ratio, metric: n.metric, text: n.text, count: 1, tb, c: n.c });
  }
  groups.sort((a, b) => (b.tb - a.tb) || (b.count - a.count));
  const [main, ...others] = groups;
  for (const n of all) if (!real.includes(n) && !others.some((o) => o.metric === n.metric && Math.abs(o.ratio / n.ratio - 1) < 0.01)) others.push({ ratio: n.ratio, metric: n.metric, text: n.text, count: 1, tb: false, c: n.c });
  return { main, others, nts: false, small, halfClue };
}

// ---- Check Takeoff ----

const SCALED = new Set(['measure', 'polylength', 'area', 'volume', 'radius']);
const sameScale = (s, t) => !!s && !!t && Math.abs(s.inchesPerPt / t.inchesPerPt - 1) < 0.005
  && Math.abs((s.yInchesPerPt || s.inchesPerPt) / (t.yInchesPerPt || t.inchesPerPt) - 1) < 0.005;
const agrees = (ratio, notes) => notes.some((n) => n.ratio && Math.abs(ratio / n.ratio - 1) < 0.02);

function inPoly(pts, p) {
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const [xi, yi] = pts[i];
    const [xj, yj] = pts[j];
    if ((yi > p[1]) !== (yj > p[1]) && p[0] < ((xj - xi) * (p[1] - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}
const inNet = (it, p) => inPoly(it.pts, p) && !(it.cutouts || []).some((h) => inPoly(h, p));

// Area (PDF points²) shared by two area markups, cutouts taken out; sampled on a grid.
// How much two areas overlap (square PDF points), exactly, curved sides and cutouts included.
export function overlapArea(a, b) {
  try { return shapeArea(intersectShapes([a, b])); } catch { return sampledOverlap(a, b); }
}
// Rough fallback: sample a grid over where their boxes meet.
function sampledOverlap(a, b) {
  const A = bbox(a.pts);
  const B = bbox(b.pts);
  const r = [Math.max(A[0], B[0]), Math.max(A[1], B[1]), Math.min(A[2], B[2]), Math.min(A[3], B[3])];
  const w = r[2] - r[0];
  const h = r[3] - r[1];
  if (!(w > 0 && h > 0)) return 0;
  const N = 48;
  let hit = 0;
  for (let i = 0; i < N; i++) {
    for (let j = 0; j < N; j++) {
      const p = [r[0] + ((i + 0.5) * w) / N, r[1] + ((j + 0.5) * h) / N];
      if (inNet(a, p) && inNet(b, p)) hit++;
    }
  }
  return (hit / (N * N)) * w * h;
}

const name = (it) => {
  const t = TYPE_NAMES[it.type] || it.type;
  const n = it.subject || it.name || (it.type === 'count' ? '' : it.label);
  return n && n !== t ? `${t} “${n}”` : t;
};
const samePts = (p, q, tol) => p.length === q.length && (p.every((x, i) => dist(x, q[i]) <= tol) || p.every((x, i) => dist(x, q[q.length - 1 - i]) <= tol));

// Checks every measurement and viewport. `textOf(page)` gives that page's text items (or [] / null
// when not known). Returns [{ kind, title, page, ids, text }], in page order.
export function checkTakeoff(items, textOf = () => null) {
  const issues = [];
  const add = (kind, title, page, ids, text) => issues.push({ kind, title, page, ids, text });
  const meas = items.filter((it) => it.pts?.length && !it.unsure && (SCALED.has(it.type) || it.type === 'count')); // unsure AI markups: their own note below

  for (const it of meas) {
    if (!SCALED.has(it.type)) continue;
    const s = viewportAt(items, it.page, it.pts[0])?.scale;
    if (!s) {
      add('noscale', 'No scale', it.page, [it.id], `${name(it)} is on a part of the sheet with no scale, so it's in paper inches. Set a scale (Viewport tool, or Scales › whole page).`);
      continue;
    }
    const off = it.pts.find((p) => !sameScale(viewportAt(items, it.page, p)?.scale, s));
    if (off) {
      const there = viewportAt(items, it.page, off);
      add('straddle', 'Crosses scales', it.page, [it.id], `${name(it)} starts in a viewport at ${s.label} but runs into ${there ? `“${there.name}” at ${there.scale.label}` : 'an area with no scale'}. All of it is measured at ${s.label}.`);
    }
    const info = measureInfo(items, it);
    if (it.type === 'volume' && !(it.depth > 0)) add('empty', 'No depth', it.page, [it.id], `${name(it)} has no depth, so it's 0. Set the depth in Properties.`);
    else if (info && !(info.value > 0)) add('empty', 'Zero size', it.page, [it.id], `${name(it)} measures 0.`);
  }

  // AI markups it wasn't sure of: left out of the totals until they're kept.
  for (const it of items) {
    if (!it.unsure || it.type === 'viewport') continue;
    const sure = it.unsure.confidence != null ? `${it.unsure.confidence}% sure` : '';
    add('unsure', it.unsure.review ? `AI markup to review${sure ? ` (${sure})` : ''}` : `AI ${sure}`, it.page, [it.id], `${name(it)}${it.unsure.reason ? `: ${it.unsure.reason}` : ''}. Left out of the totals until you approve it (Review AI Markups, or Details › Approve).`);
  }

  // Areas counted twice: area (or volume) markups that overlap.
  { // areas and volumes together: an area over a volume counts that ground twice too
    const list = meas.filter((it) => (it.type === 'area' || it.type === 'volume') && it.pts.length > 2);
    const net = list.map(netArea);
    const box = list.map((it) => bbox(outlineOf(it)));
    for (let i = 0; i < list.length; i++) {
      for (let j = i + 1; j < list.length; j++) {
        const a = list[i];
        const b = list[j];
        if (a.page !== b.page) continue;
        const A = box[i]; const B = box[j];
        if (A[0] >= B[2] || B[0] >= A[2] || A[1] >= B[3] || B[1] >= A[3]) continue; // far apart: no overlap
        const small = Math.min(net[i], net[j]);
        if (!(small > 0)) continue;
        const ov = overlapArea(a, b);
        if (ov > 0.01 * small) { // 1%: a sidewalk strip under a driveway approach is small next to either
          const pct = Math.min(100, Math.round((ov / small) * 100));
          const what = pct >= 98 ? 'cover the same area' : `overlap (about ${pct}% of the smaller one)`;
          const type = a.type;
          const pair = name(a) === name(b) && a.type === b.type ? `Two ${TYPE_NAMES[type].toLowerCase()}s${name(a) === TYPE_NAMES[type] ? '' : ` (${name(a)})`}` : `${name(a)} and ${name(b)}`;
          add('overlap', 'Counted twice?', a.page, [a.id, b.id], `${pair} ${what}. If both go in the takeoff, that part is counted twice. Right-click both › Combine › Subtract takes one out of the other.`);
        }
      }
    }
  }

  // The same length drawn twice.
  const lens = meas.filter((it) => it.type === 'measure' || it.type === 'polylength');
  for (let i = 0; i < lens.length; i++) {
    for (let j = i + 1; j < lens.length; j++) {
      const a = lens[i];
      const b = lens[j];
      if (a.page === b.page && samePts(a.pts, b.pts, 1)) add('dupe', 'Measured twice', a.page, [a.id, b.id], `Two ${TYPE_NAMES[a.type].toLowerCase()} measurements sit on top of each other.`);
    }
  }

  // Count markers on the same spot (in the same count or in different ones).
  const marks = meas.filter((it) => it.type === 'count').flatMap((it) => it.pts.map((p) => ({ it, p })));
  const seen = new Set();
  for (let i = 0; i < marks.length; i++) {
    for (let j = i + 1; j < marks.length; j++) {
      const a = marks[i];
      const b = marks[j];
      if (a.it.page !== b.it.page || dist(a.p, b.p) > 2) continue;
      const key = `${a.it.id}:${b.it.id}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const both = a.it === b.it ? `${name(a.it)} has two markers` : `${name(a.it)} and ${name(b.it)} have markers`;
      add('dupe', 'Counted twice?', a.it.page, a.it === b.it ? [a.it.id] : [a.it.id, b.it.id], `${both} on the same spot.`);
    }
  }

  // Viewport scales against the scale written on the drawing.
  const vps = items.filter((it) => it.type === 'viewport' && it.scale);
  for (const v of vps) {
    const unit = paperUnit(v.page);
    const ratioOf = (ipp) => inchesPerPtToRatio(ipp, unit);
    // One that isn't what it's called (see pagescale.js).
    const d = scaleDoubt(v);
    if (d) {
      const { is, meant } = doubtWords(v.scale, d, unit);
      const what = v.pageScale ? 'The page scale' : v.name ? `“${v.name}”` : 'This viewport';
      const was = v.scale.doubt ? 'was' : 'is'; // (named anew since)
      if (onlyUnknown(d)) add('scalenote', 'Check this scale', v.page, [v.id], `${what} ${was} called “${d.label}”, and PlanMark can't check ${unknownPart(v.scale, d)} on this sheet. It measures at ${is}. Check a length you know with Verify Scale, which can also put its name right.`);
      else if (d.cal) add('scalenote', 'Check this scale', v.page, [v.id], `${what} was calibrated, so its measurements are probably right, but its name isn't: it ${was} called ${d.label} and measures at ${is}. Check a length you know with Verify Scale, which can also put its name right.`);
      else {
        add('scalenote', 'Set this scale again', v.page, [v.id], `${what} ${was} set to ${d.label}, but it measures at ${is} on this sheet${v.scale.doubt ? `, where that scale would now be ${meant}` : ''}. Its quantities are wrong if ${d.label} is right. Set the scale again, or check a length you know with Verify Scale.`);
        continue;
      }
    }
    const text = textOf(v.page);
    if (!text?.length) continue;
    const inner = vps.filter((w) => w !== v && w.page === v.page && rectArea(w.rect) < rectArea(v.rect));
    const notes = scaleNotes(text).filter((n) => rectContains(v.rect, n.c) && !inner.some((w) => rectContains(w.rect, n.c)));
    if (!notes.length) continue;
    const ratios = notes.filter((n) => n.ratio);
    const said = [...new Set(notes.map((n) => n.text))].slice(0, 3).join(', ');
    const where = v.name ? `“${v.name}”` : 'This viewport';
    if (!ratios.length) {
      add('scalenote', 'Not to scale', v.page, [v.id], `${where} is set to ${v.scale.label}, but the drawing there says ${said}. Measurements in it may not be reliable.`);
      continue;
    }
    const x = ratioOf(v.scale.inchesPerPt);
    const okX = agrees(x, ratios);
    const okY = !v.scale.yInchesPerPt || agrees(ratioOf(v.scale.yInchesPerPt), ratios);
    if (!okX || !okY) {
      add('scalenote', 'Scale disagrees', v.page, [v.id], `${where} is set to ${v.scale.label}, but the drawing there says ${said}.`);
    }
  }

  return issues.sort((a, b) => a.page - b.page);
}

// ---- Verify Scale ----

// What a line of `lenPt` points with `inches` written beside it says about the scale.
// `cur` is the scale there now (or null), `along` 'x' | 'y' | null for separate X/Y scales.
// `unit`: the points in one unit of the page.
export function verifyResult(lenPt, inches, cur, along, unit = 1) {
  const ipp = inches / lenPt;
  const ratio = inchesPerPtToRatio(ipp, unit);
  const metric = cur ? isMetric(cur.display) : false;
  const curIpp = cur ? (along === 'y' ? cur.yInchesPerPt : cur.inchesPerPt) : null;
  const measured = curIpp ? lenPt * curIpp : null;
  const off = curIpp ? curIpp / ipp - 1 : null;
  return { ipp, ratio, measured, off, standard: nearestStandard(ratio, metric) || nearestStandard(ratio, !metric) };
}

// ---- what the drawing's own lengths say about its scale ----
//
// Adapted from redcolumn's scale check (apps/web/src/measure/scaleCheck.ts), Copyright 2026 Colby
// Gallagher and the redcolumn contributors, Apache License 2.0 (https://github.com/ColbyGallagher/redcolumn).
// Changed for PlanMark: feet and inches as well as metric, dimension lines broken around their text,
// PDF.js text runs, readings in real inches per PDF point, kept with where they are on the sheet.
//
// A title block can be misread or out of date, or the sheet printed smaller than it was drawn. Scale
// bars and dimensions are drawn at the drawing's own size, so they shrink with it.

const runOf = (it) => {
  const [bl, br, , tl] = it.quad;
  const dx = br[0] - bl[0]; const dy = br[1] - bl[1];
  const L = Math.hypot(dx, dy) || 1;
  const h = Math.hypot(tl[0] - bl[0], tl[1] - bl[1]) || 1;
  return { s: String(it.s || '').trim(), bl, u: [dx / L, dy / L], L, h, c: [bl[0] + dx / 2 + (tl[0] - bl[0]) / 2, bl[1] + dy / 2 + (tl[1] - bl[1]) / 2] };
};
const BAR_UNITS = { ft: 'ft', feet: 'ft', foot: 'ft', "'": 'ft', '’': 'ft', m: 'm', meter: 'm', meters: 'm', metre: 'm', metres: 'm', mm: 'mm', cm: 'cm', in: 'in', inch: 'in', inches: 'in', '"': 'in', '”': 'in', yd: 'yd', yard: 'yd', yards: 'yd' };
const tickOf = (s) => {
  const m = /^(\d{1,5}(?:\.\d{1,3})?)\s*(ft|m|mm|cm|in|yd|'|’|"|”)?$/i.exec(s);
  return m ? { value: +m[1], unit: m[2] ? BAR_UNITS[m[2].toLowerCase()] : null } : null;
};

// Scale bars: a row of at least three numbers starting at 0, increasing, and spaced in proportion to
// their values (to within 1% of the bar). The unit: one run on to a number (40m, 100'), else a unit
// word near the bar ("SCALE IN FEET", "METERS"), else feet (metres when `metric`).
// Returns [{ kind: 'bar', ipp (real inches per point), c, text, assumed, along: [ux, uy] }].
export function scaleBars(items, metric = false) {
  const runs = items.map(runOf).filter((r) => r.s);
  const ticks = runs.filter((r) => tickOf(r.s));
  const rows = [];
  for (const r of ticks) {
    const row = rows.find((w) => {
      const a = w[0];
      if (a.u[0] * r.u[0] + a.u[1] * r.u[1] < 0.995 || Math.abs(a.h / r.h - 1) > 0.15) return false;
      return Math.abs((r.bl[0] - a.bl[0]) * a.u[1] - (r.bl[1] - a.bl[1]) * a.u[0]) < 0.3 * a.h; // same baseline
    });
    if (row) row.push(r); else rows.push([r]);
  }
  const out = [];
  for (const row of rows) {
    const u = row[0].u;
    const at = (r) => r.c[0] * u[0] + r.c[1] * u[1];
    row.sort((a, b) => at(a) - at(b));
    for (let i = 0; i < row.length; i++) {
      if (tickOf(row[i].s).value !== 0) continue;
      const seq = [];
      for (let j = i; j < row.length; j++) {
        const t = tickOf(row[j].s);
        if (seq.length && (t.value <= seq[seq.length - 1].value || at(row[j]) - at(seq[seq.length - 1].r) > 30 * row[j].h)) break;
        seq.push({ r: row[j], ...t });
      }
      if (seq.length < 3) continue;
      const n = seq.length;
      const mv = seq.reduce((t, k) => t + k.value, 0) / n;
      const mx = seq.reduce((t, k) => t + at(k.r), 0) / n;
      const b = seq.reduce((t, k) => t + (k.value - mv) * (at(k.r) - mx), 0) / seq.reduce((t, k) => t + (k.value - mv) ** 2, 0);
      const span = b * seq[n - 1].value;
      if (!(b > 0) || span < 4 * seq[0].r.h || seq.some((k) => Math.abs(mx + b * (k.value - mv) - at(k.r)) > Math.max(1, span * 0.01))) continue;
      const c = [(seq[0].r.c[0] + seq[n - 1].r.c[0]) / 2, (seq[0].r.c[1] + seq[n - 1].r.c[1]) / 2];
      let unit = seq.find((k) => k.unit)?.unit || null;
      let word = '';
      if (!unit) { // a unit word just after the last number, or above or below the bar
        // (within the bar's own text size of it: a big heading further off doesn't count). The nearest
        // unit word wins, whatever unit it is.
        const th = seq[0].r.h;
        const near = runs.filter((r) => !seq.some((k) => k.r === r) && Math.hypot(r.c[0] - c[0], r.c[1] - c[1]) < span / 2 + 8 * th);
        near.sort((p, q) => Math.hypot(p.c[0] - c[0], p.c[1] - c[1]) - Math.hypot(q.c[0] - c[0], q.c[1] - c[1]));
        // A whole unit word first; a bare M or IN only if there's none ("SCALE IN FEET" split into
        // words has IN nearest the bar, and it isn't the unit).
        const whole = (r) => /\b(feet|foot|ft|meters?|metres?|mm|cm|inch(?:es)?|yards?|yd)\b/i.exec(r.s);
        const bare = (r) => (/^(m|in)\.?$/i.test(r.s) ? [r.s, r.s.replace('.', '')] : null);
        for (const test of [whole, bare]) {
          for (const r of near) {
            const m = test(r);
            if (m) { unit = BAR_UNITS[m[1].toLowerCase()] || null; word = r.s; break; }
          }
          if (unit) break;
        }
      }
      const assumed = !unit;
      unit ||= metric ? 'm' : 'ft';
      out.push({ kind: 'bar', ipp: UNIT_IN[unit] / b, unit, c, along: u, text: seq.map((k) => k.r.s).join(' ') + (word ? ` (${word})` : ''), assumed });
      i += n - 1;
    }
  }
  return out;
}

// The straight pieces of a page's linework, [[x1, y1, x2, y2, dashed], ...], from pageVectors (vectors.js).
export function vectorSegments(elements, minLen = 4) {
  const out = [];
  for (const e of elements) {
    const p = e.pts;
    const d = !!e.dash;
    for (let i = 0; i + 1 < p.length; i++) {
      if (Math.hypot(p[i + 1][0] - p[i][0], p[i + 1][1] - p[i][1]) >= minLen) out.push([p[i][0], p[i][1], p[i + 1][0], p[i + 1][1], d]);
    }
    if (e.closed && p.length > 2 && Math.hypot(p[0][0] - p[p.length - 1][0], p[0][1] - p[p.length - 1][1]) >= minLen) out.push([p[p.length - 1][0], p[p.length - 1][1], p[0][0], p[0][1], d]);
  }
  return out;
}

// Dimension readings: a length written centred along a straight line parallel to it, within two
// text heights, the line longer than the text (or the line broken around the text, as some CAD
// programs draw it). Many such pairs aren't dimensions (a pipe label along the pipe), so these only
// count in agreeing groups (dimensionScale). Returns [{ ipp, c, text, along }].
export function dimensionReadings(items, segs) {
  const dims = pageDimensions(items).filter((d) => d.quads.length === 1 && d.unit !== 'in'); // inches alone are mostly pipe and bar sizes (8")
  if (!dims.length) return [];
  // Lines go into a grid of 64 pt cells, only near dimension text, stepping along each line (a long
  // diagonal isn't spread over its whole box; a stray far-off line costs nothing).
  const CELL = 64;
  const tLenOf = (d) => Math.hypot(d.quads[0][1][0] - d.quads[0][0][0], d.quads[0][1][1] - d.quads[0][0][1]);
  let bx0 = Infinity; let by0 = Infinity; let bx1 = -Infinity; let by1 = -Infinity;
  for (const d of dims) {
    const m = 2 * d.h + tLenOf(d) * 3;
    bx0 = Math.min(bx0, d.c[0] - m); by0 = Math.min(by0, d.c[1] - m); bx1 = Math.max(bx1, d.c[0] + m); by1 = Math.max(by1, d.c[1] + m);
  }
  const cols = Math.ceil((bx1 - bx0) / CELL) + 1;
  const rows = Math.ceil((by1 - by0) / CELL) + 1;
  const grid = new Map();
  const put = (gx, gy, k) => {
    if (gx < 0 || gy < 0 || gx >= cols || gy >= rows) return;
    const key = gy * cols + gx;
    const l = grid.get(key);
    if (!l) grid.set(key, [k]); else if (l[l.length - 1] !== k) l.push(k);
  };
  segs.forEach((g, k) => {
    if (Math.max(g[0], g[2]) < bx0 || Math.min(g[0], g[2]) > bx1 || Math.max(g[1], g[3]) < by0 || Math.min(g[1], g[3]) > by1) return;
    // Clip to the box first (a huge stray coordinate stays cheap).
    let t0 = 0; let t1 = 1;
    const dx = g[2] - g[0]; const dy = g[3] - g[1];
    for (const [p, q] of [[-dx, g[0] - bx0], [dx, bx1 - g[0]], [-dy, g[1] - by0], [dy, by1 - g[1]]]) {
      if (p === 0) { if (q < 0) return; continue; }
      const r = q / p;
      if (p < 0) t0 = Math.max(t0, r); else t1 = Math.min(t1, r);
    }
    if (t0 > t1) return;
    const L = Math.hypot(dx, dy) * (t1 - t0);
    const steps = Math.max(1, Math.ceil(L / (CELL / 2)));
    for (let i = 0; i <= steps; i++) {
      const t = t0 + ((t1 - t0) * i) / steps;
      put(Math.floor((g[0] + dx * t - bx0) / CELL), Math.floor((g[1] + dy * t - by0) / CELL), k);
    }
  });
  const out = [];
  for (const d of dims) {
    const tLen = tLenOf(d);
    const reach = 2 * d.h;
    const seen = new Set();
    // Along the text's own direction: each parallel line near it covers [lo, hi] measured from the
    // text's centre, at a signed distance `off` from it (on the text's own up side, so lines on
    // opposite sides of the text aren't taken for one line).
    const spans = [];
    const r0 = reach + tLen * 1.5;
    for (let gx = Math.floor((d.c[0] - r0 - bx0) / CELL); gx <= Math.floor((d.c[0] + r0 - bx0) / CELL); gx++) {
      for (let gy = Math.floor((d.c[1] - r0 - by0) / CELL); gy <= Math.floor((d.c[1] + r0 - by0) / CELL); gy++) {
        if (gx < 0 || gy < 0 || gx >= cols || gy >= rows) continue;
        for (const k of grid.get(gy * cols + gx) || []) {
          if (seen.has(k)) continue;
          seen.add(k);
          const g = segs[k];
          const L = Math.hypot(g[2] - g[0], g[3] - g[1]);
          const u = [(g[2] - g[0]) / L, (g[3] - g[1]) / L];
          if (Math.abs(u[0] * d.dir[1] - u[1] * d.dir[0]) > 0.035) continue; // not parallel to the text
          const off = (d.c[0] - g[0]) * d.dir[1] - (d.c[1] - g[1]) * d.dir[0];
          if (Math.abs(off) > reach) continue;
          const p = (x, y) => (x - d.c[0]) * d.dir[0] + (y - d.c[1]) * d.dir[1];
          const pa = p(g[0], g[1]); const pb = p(g[2], g[3]);
          spans.push({ lo: Math.min(pa, pb), hi: Math.max(pa, pb), off });
        }
      }
    }
    let best = null;
    const consider = (lo, hi, off) => {
      const len = hi - lo;
      if (len < 1.2 * tLen) return;
      if (Math.abs(-lo / len - 0.5) > 0.2) return; // the text sits near the middle
      if (!best || Math.abs(off) < Math.abs(best.off)) best = { len, off };
    };
    for (const k of spans) consider(k.lo, k.hi, k.off);
    if (!best) { // broken around the text: two pieces on one line (the same signed offset), one either side
      const lines = new Map();
      for (const k of spans) {
        const key = Math.round(k.off * 2);
        if (!lines.has(key)) lines.set(key, { left: null, right: null, off: k.off });
        const l = lines.get(key);
        if (k.hi <= 0 && (!l.left || k.hi > l.left.hi)) l.left = k; // the nearest piece on each side
        if (k.lo >= 0 && (!l.right || k.lo < l.right.lo)) l.right = k;
      }
      for (const [key, l] of lines) {
        if (!l.left) continue;
        for (const k2 of [key - 1, key, key + 1]) { // a piece's offset can round into the next band
          const right = lines.get(k2)?.right;
          if (!right || Math.abs(l.left.off - right.off) > 0.5) continue;
          if (right.lo - l.left.hi > tLen + 3 * d.h) continue;
          consider(l.left.lo, right.hi, l.left.off);
        }
      }
    }
    if (best) out.push({ ipp: d.inches / best.len, c: d.c, text: d.text, along: d.dir });
  }
  return out;
}

// The biggest group of dimension readings within 1% of one another, if it has at least `minAgree`:
// { kind: 'dimensions', ipp (the middle one), count, c, text }.
export function dimensionScale(readings, minAgree = 3) {
  const r = [...readings].sort((a, b) => a.ipp - b.ipp);
  let top = null;
  for (let i = 0, j = 0; i < r.length; i++) {
    while (r[j].ipp < r[i].ipp / 1.01) j++;
    if (!top || i - j > top.to - top.from) top = { from: j, to: i };
  }
  if (!top || top.to - top.from + 1 < minAgree) return null;
  const g = r.slice(top.from, top.to + 1);
  const c = [g.reduce((t, x) => t + x.c[0], 0) / g.length, g.reduce((t, x) => t + x.c[1], 0) / g.length];
  return { kind: 'dimensions', ipp: g[Math.floor(g.length / 2)].ipp, count: g.length, c, text: `${g.length} dimensions (${[...new Set(g.map((x) => x.text))].slice(0, 3).join(', ')})` };
}

// What the drawing's own lengths say about a scale (inches per point):
// - agrees: a scale bar or a group of dimensions measures within 1.5% of it;
// - disagrees: a scale bar, or a group of at least five dimensions, measures otherwise and none
//   agrees. ratio is reading ÷ scale (2: it measures twice as long, e.g. a half-size print);
// - none: nothing on the drawing says.
export function checkScale(ipp, readings) {
  const off = (r) => Math.abs(Math.log(r.ipp / ipp));
  const sorted = readings.filter(Boolean).sort((a, b) => off(a) - off(b));
  const agree = sorted.find((r) => off(r) < Math.log(1.015));
  if (agree) return { result: 'agrees', reading: agree, ratio: agree.ipp / ipp };
  const against = sorted.find((r) => (r.kind === 'bar' && !r.assumed) || r.count >= 5); // a bar with no unit only agrees
  return against ? { result: 'disagrees', reading: against, ratio: against.ipp / ipp } : { result: 'none' };
}

export { formatLength, polyArea };
