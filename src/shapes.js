// Every markup is described as a list of drawing primitives in PDF space. The same list is
// turned into SVG on screen (render-svg.js) and into a PDF appearance stream when saving
// (pdfio.js), so markups look identical in PlanMark and in other PDF viewers.
//
//   { k: 'path', cmds: [['M', p], ['L', p], ['C', c1, c2, p], ['Z']],
//     stroke, width, dash, fill, fillOpacity, hitFill }
//   { k: 'text', M: [a b c d e f], fs, color, lines: [{ u, v, s }], bg: { r: [u1 v1 u2 v2], color, opacity } }
//
// Text uses an upright local frame (u right, v up) mapped into PDF space by M, so it stays
// readable on rotated sheets.
import { textWidth, faceWidth, ownWidth, inkOf, hasFamily, installedFamily, pickFace, faceReady, fallbackReady, coverageRuns, runWidth } from './fonts.js';
import { formStampPrims, formSummary } from './formstamp.js';
import { PIN_KINDS, isPin, pinLook } from './pins.js';
import { frame, frameMatrix, axes, leaderPath, rectCorners, applyM, bendArc, bentPoints, hasBends, FINE_ARC } from './geometry.js';
import { measureInfo, polyArea, TYPE_NAMES, viewportAt, segmentLabels, countIndex, paperUnit, oldSheets } from './measure.js';
import { tsGeometry, tsName } from './truescale.js';
import { symbolPrims, symbolById } from './symbols.js';
import './quickmarks.js'; // the quick marks (√, ≈, numbers in circles…) are symbols too, wherever markups are drawn
import { UNIT_IN, displayBaseUnit, isMetric, inchesPerPtToRatio } from './units.js';
import { HATCH_GAP, hatchPieces, cleanSpec } from './hatch.js';
import { seqTextOf } from './sequence.js'; // (a numbered shape's text: its number, for the Markups list)

export const PAD = 4;          // text padding inside a text box (pt)
// A box's own padding (Padding in its style), or the usual.
export const padOf = (it) => (Number.isFinite(it?.pad) ? it.pad : PAD);
export const LH = 1.2;         // line height, as a multiple of font size
// A text box from Bluebeam keeps the line height it has there (it.lh, as a multiple of its font size),
// and its words stand where Bluebeam puts them: the first line a little higher than PlanMark's own.
export const lineHeightOf = (it) => (it?.lh > 0 ? it.lh : LH);
const REVU_BASE = 0.776;       // Bluebeam's first baseline below the top of the text
// Another app's count marker shape (it.marker, offsets at the size it came in at, it.markerSize):
// its scale at the marker's Size now (1 for files saved before markerSize was kept).
// A Cloud Callout's clouds are saved as markups of their own, each under a name (/NM) other apps know
// it by. The names, one per cloud (it.pts, then it.clouds, those with a shape): kept in it.cloudNms
// ({ of: the markup's id, list }) once they aren't simply the markup's id and the cloud's place:
// brought in from Bluebeam (its clouds' own names), or after a cloud was added or taken off, so the
// clouds that stay keep their names. A copy (another id) names its clouds afresh.
export function cloudNames(it) {
  const n = [it?.pts, ...(it?.clouds || [])].filter((c) => c?.length > 2).length;
  const mine = it?.cloudNms?.of === it?.id;
  const kept = mine && Array.isArray(it.cloudNms.list) ? it.cloudNms.list : [];
  const gone = mine && Array.isArray(it.cloudNms.gone) ? it.cloudNms.gone : []; // (names of clouds taken off: not given out again)
  const out = [];
  const used = new Set(gone);
  for (let i = 0; i < n; i++) { const nm = typeof kept[i] === 'string' && kept[i] && !used.has(kept[i]) ? kept[i] : null; out.push(nm); if (nm) used.add(nm); }
  for (let i = 0; i < n; i++) {
    if (out[i]) continue;
    let k = i;
    while (used.has(`${it.id}-c${k}`)) k++;
    out[i] = `${it.id}-c${k}`;
    used.add(out[i]);
  }
  return out;
}
// A cloud taken off (i: its place among the clouds), or one added at the end: the others keep their
// names, and a name taken off with its cloud isn't used for a later one (another app, or a Studio
// session, would take that for the old cloud changed).
export function cloudNameOff(it, i) {
  const list = cloudNames(it);
  const [off] = list.splice(i, 1);
  const gone = it.cloudNms?.of === it.id && Array.isArray(it.cloudNms.gone) ? it.cloudNms.gone : [];
  it.cloudNms = { of: it.id, list, gone: off ? [...gone, off] : gone };
}
export function cloudNameAdded(it, before) { // before: cloudNames(it) from before the cloud was added
  const gone = it.cloudNms?.of === it.id && Array.isArray(it.cloudNms.gone) ? it.cloudNms.gone : [];
  const used = new Set([...before, ...gone]);
  let k = before.length;
  while (used.has(`${it.id}-c${k}`)) k++;
  it.cloudNms = { of: it.id, list: [...before, `${it.id}-c${k}`], ...(gone.length ? { gone } : {}) };
}

// A length's end marks, start then end. Each: tick, slash, arrow (closed), open (open arrow), rarrow and
// ropen (the arrows turned round, as the PDF standard's RClosedArrow / ROpenArrow), dot (filled circle),
// circle (open ring), square, diamond or none. it.ends is the one mark both ends have (all PlanMark
// had before); it.endPair [start, end] is kept when the two differ (another app's length), and
// it.endsOpen when the other app drew its closed marks (arrow, square, diamond) unfilled.
export const MEASURE_END_KINDS = ['tick', 'slash', 'arrow', 'open', 'rarrow', 'ropen', 'dot', 'circle', 'square', 'diamond', 'none'];
export const measureEnds = (it) => {
  const ok = (e) => (MEASURE_END_KINDS.includes(e) ? e : null);
  const p = Array.isArray(it?.endPair) && it.endPair.length === 2 ? it.endPair.map(ok) : null;
  if (p && p[0] && p[1]) return p;
  const e = ok(it?.ends) || 'tick';
  return [e, e];
};
// Sets them: one value in it.ends when both are the same; else the pair, with it.ends the nearest
// single mark (what a PlanMark from before the pair draws, at both ends).
export function setMeasureEnds(it, a, b = a) {
  if (a === b) { it.ends = a; delete it.endPair; return it; }
  it.endPair = [a, b];
  const old = { open: 'arrow', rarrow: 'arrow', ropen: 'arrow', circle: 'dot', square: 'dot', diamond: 'dot' };
  const one = b !== 'none' ? b : a;
  it.ends = old[one] || one;
  return it;
}
export const markerScale = (it) => (it?.markerSize > 0 && it.size > 0 ? it.size / it.markerSize : 1);
export const BASE = 0.85;      // first baseline below the line top, as a multiple of font size
export const LABEL_FS = 9;
// A measurement's label size: its own (it.lblSize, from another app), else the usual one.
export const labelSizeOf = (it) => (it.lblSize >= 1 && it.lblSize <= 200 ? it.lblSize : LABEL_FS);
let redactPreview = false; // show pending redactions as they'll look once applied
// View › Count Labels off: on screen only, counts don't show their names (just the numbers).
let countLabelsOff = false;
export const setCountLabelsOff = (v) => { countLabelsOff = !!v; };
export const setRedactPreview = (on) => { redactPreview = on; };
const K = 0.5523;              // cubic Bézier circle constant

export const RECT_TYPES = new Set(['rect', 'ellipse', 'viewport', 'callout', 'text', 'stamp', 'link', 'field', 'legend', 'symbol']);
export const CLOSED_TYPES = new Set(['area', 'volume', 'cloud', 'cutout', 'cloudplus', 'polygon']);
export const isTextBox = (it) => it.type === 'callout' || it.type === 'text' || (it.type === 'cloudplus' && !!it.rect);

// ---------- text ----------

// A text box's own font family ('times', 'cour'; Helvetica when it has none), as the widths go.
// An installed family ('fam:<family>') counts only where that font is on this computer: elsewhere
// the box is drawn, measured and saved in Helvetica (its font is kept for where it is installed).
export const textFont = (it) => {
  const f = it?.font;
  if (f === 'times' || f === 'cour') return f;
  if (typeof f !== 'string' || !f.startsWith('fam:')) return null;
  if (hasFamily(f.slice(4))) return `fam:${installedFamily(f.slice(4))}`; // (as installed: other apps write names in any case)
  // Not on this computer: the nearest standard font (a serif one in Times, a typewriter one in Courier).
  const n = f.slice(4).toLowerCase();
  if (/mono|consola|lucida console|typewriter/.test(n)) return 'cour';
  if (/georgia|garamond|cambria|antiqua|palatino|schoolbook|baskerville|bodoni|didot|minion|caslon|serif/.test(n) && !/sans/.test(n)) return 'times';
  return null;
};
// Bold or italic asked of an installed family that has no such face: made by PlanMark.
export function fakeStyle(fam, bold, italic) {
  if (!fam?.startsWith?.('fam:') || (!bold && !italic)) return {};
  const pick = pickFace(fam.slice(4), bold, italic);
  if (!pick) return {};
  return { ...(bold && !pick.bold ? { fakeBold: true } : {}), ...(italic && !pick.italic ? { fakeItalic: true } : {}) };
}
// A width in that family (Helvetica's own widths, as before, when it has none).
const widthIn = (fam) => (!fam ? (s, fs, b) => textWidth(s, fs, b)
  : fam.startsWith('fam:') ? (s, fs, b, i) => ownWidth(s, fs, fam.slice(4), !!b, !!i)
    : (s, fs, b, i) => faceWidth(s, fs, fam, !!b, !!i));

function wrapPara(para, maxW, fs, bold = false, fam = null, italic = false) {
  const tw = widthIn(fam);
  const lines = [];
  let line = '';
  for (let word of para.split(' ')) {
    const cand = line === '' ? word : `${line} ${word}`;
    if (tw(cand, fs, bold, italic) <= maxW) { line = cand; continue; }
    if (line !== '') { lines.push(line); line = ''; }
    while (word.length > 1 && tw(word, fs, bold, italic) > maxW) {
      let n = word.length - 1;
      while (n > 1 && tw(word.slice(0, n), fs, bold, italic) > maxW) n--;
      lines.push(word.slice(0, n));
      word = word.slice(n);
    }
    line = word;
  }
  lines.push(line);
  return lines;
}

export const wrapText = (text, maxW, fs, bold = false, fam = null, italic = false) => String(text).split('\n').flatMap((p) => wrapPara(p, maxW, fs, bold, fam, italic));

// ---------- rich text (words in bold, italic or underline) ----------
//
// it.rich: runs { t, b, i, u } that together spell it.text. A run's b / i / u, where it has one, is
// that word's own style; otherwise the box's (it.bold, it.italic, it.underline). c: a color of its own, where it
// isn't the box's (it.textColor). Runs left over after
// the text was changed some other way (they no longer spell it) are ignored.
export function textRuns(it) {
  const box = { b: !!it.bold, i: !!it.italic, u: !!it.underline };
  const text = String(it.text ?? '');
  if (Array.isArray(it.rich) && it.rich.map((r) => r.t).join('') === text) {
    return it.rich.filter((r) => r.t).map((r) => ({ t: r.t, b: r.b ?? box.b, i: r.i ?? box.i, u: r.u ?? box.u, ...(r.c ? { c: r.c } : {}) }));
  }
  return [{ t: text, ...box }];
}
const sameLook = (a, b) => a.b === b.b && a.i === b.i && a.u === b.u && (a.c || null) === (b.c || null);
function mergeRuns(runs) {
  const out = [];
  for (const r of runs) {
    if (!r.t) continue;
    const last = out[out.length - 1];
    if (last && sameLook(last, r)) last.t += r.t;
    else out.push({ ...r });
  }
  return out;
}

// Sets a text box's text from styled runs ({ t, b, i, u }, every flag given, and c for words in a color
// of their own): a style or color every letter shares becomes the box's own; only words that differ
// keep runs (it.rich).
export function setTextRuns(it, runs) {
  runs = mergeRuns(runs.map((r) => ({ t: r.t, b: !!r.b, i: !!r.i, u: !!r.u, ...(r.c ? { c: r.c } : {}) })));
  it.text = runs.map((r) => r.t).join('');
  const letters = runs.filter((r) => r.t.replace(/\n/g, ''));
  for (const [k, f] of [['b', 'bold'], ['i', 'italic'], ['u', 'underline']]) {
    const vals = new Set(letters.map((r) => r[k]));
    if (vals.size > 1) continue;
    const v = letters.length ? letters[0][k] : !!it[f];
    if (v) it[f] = true; else delete it[f];
    for (const r of runs) delete r[k];
  }
  const own = String(it.textColor || it.color || '').toLowerCase();
  if (letters.length && letters.every((r) => r.c && r.c === letters[0].c)) { if (letters[0].c !== own) it.textColor = letters[0].c; for (const r of runs) delete r.c; }
  else for (const r of runs) if (r.c === own) delete r.c;
  const rich = mergeRuns(runs.map((r) => ({ ...r })));
  if (rich.some((r) => 'b' in r || 'i' in r || 'u' in r || r.c)) it.rich = rich; else delete it.rich;
}

// Lines of styled pieces, wrapped like wrapText (words keep their own widths).
function wrapRuns(runs, maxW, fs, fam = null) {
  const tw = widthIn(fam);
  const chars = [];
  for (const r of runs) for (const c of r.t) chars.push({ c, r });
  const widthOf = (cs) => pieces(cs).reduce((w, p) => w + tw(p.t, fs, p.b, p.i), 0);
  const lines = [];
  const paras = [[]];
  for (const ch of chars) { if (ch.c === '\n') paras.push([]); else paras[paras.length - 1].push(ch); }
  for (const para of paras) {
    const words = [[]];
    const spaces = [];
    for (const ch of para) { if (ch.c === ' ') { spaces.push(ch); words.push([]); } else words[words.length - 1].push(ch); }
    let line = null;
    words.forEach((w, wi) => {
      let word = w;
      const cand = line === null ? word : [...line, spaces[wi - 1], ...word];
      if (widthOf(cand) <= maxW) { line = cand; return; }
      if (line !== null) { lines.push(line); line = null; }
      while (word.length > 1 && widthOf(word) > maxW) {
        let n = word.length - 1;
        while (n > 1 && widthOf(word.slice(0, n)) > maxW) n--;
        lines.push(word.slice(0, n));
        word = word.slice(n);
      }
      line = word;
    });
    lines.push(line || []);
  }
  return lines.map(pieces);
}
// Characters → pieces of one look: [{ t, b, i, u }].
function pieces(cs) {
  const out = [];
  for (const { c, r } of cs) {
    const last = out[out.length - 1];
    if (last && sameLook(last, r)) last.t += c;
    else out.push({ t: c, b: r.b, i: r.i, u: r.u, ...(r.c ? { c: r.c } : {}) });
  }
  return out;
}

// A frame at `at` whose u axis runs along `dir` (a line's direction, PDF), turned so the text reads
// left to right and never upside down as the page is shown; v is "up" off the line.
function alongMatrix(at, dir, rot) {
  const L = Math.hypot(dir[0], dir[1]);
  if (!L) return frameMatrix(at, rot);
  let d = [dir[0] / L, dir[1] / L];
  const { U, V } = axes(rot);
  const du = d[0] * U[0] + d[1] * U[1];
  const dv = d[0] * V[0] + d[1] * V[1];
  if (du < -1e-6 || (Math.abs(du) <= 1e-6 && dv < 0)) d = [-d[0], -d[1]];
  let n = [-d[1], d[0]];
  if (n[0] * V[0] + n[1] * V[1] < 0) n = [-n[0], -n[1]];
  return [d[0], d[1], n[0], n[1], at[0], at[1]];
}

// A short label centred on `at` (PDF point), upright (or along `dir`), with a white backing box.
function label(at, s, rot, color, { fs = LABEL_FS, dv = 0, bg = '#ffffff', dir = null } = {}) {
  const tw = textWidth(s, fs);
  const u = -tw / 2;
  const v = dv - fs * 0.35;
  return {
    k: 'text', M: dir ? alongMatrix(at, dir, rot) : frameMatrix(at, rot), fs, color,
    lines: [{ u, v, s }],
    bg: bg ? { r: [u - 2, v - fs * 0.28, u + tw + 2, v + fs * 0.85], color: bg, opacity: 0.9 } : null,
  };
}

// A measurement's own label (its length, area…): moved by the user (it.lblOff, PDF points from where it
// would sit), with a thin dashed line back to it once it's away. Marked so it can be dragged.
// Hidden (it.hideLabel: Details › Show the measurement off): nothing. Along the line (opts.dir)
// unless the markup keeps its text level (it.lblLevel).
function mlabel(it, at, s, rot, color, opts = {}) {
  if (it.hideLabel) return [];
  if (opts.dir && it.lblLevel) opts = { ...opts, dir: null };
  const off = it.lblOff;
  const to = off ? [at[0] + off[0], at[1] + off[1]] : at;
  const out = [];
  if (off && Math.hypot(off[0], off[1]) > 8) out.push({ k: 'path', cmds: [['M', at], ['L', to]], stroke: color, width: 0.5, dash: [2, 2], opacity: 0.7 });
  const l = label(to, s, rot, it.textColor || color, { fs: labelSizeOf(it), ...opts }); // the text can have its own color
  l.mlabel = true;
  out.push(l);
  return out;
}

// ---------- measurements, as Bluebeam draws them ----------
// PlanMark's measurements look as Bluebeam Revu draws them, so they stay the same when it redraws one:
// no white backing, their words in a gap in the line, in their own size (it.lblSize) or the usual one.
// The distances are those of Revu 21's own drawings.
// The words' frame at `at` along `dir`, turned round where they would read backwards. (Straight up or
// down they run the way the line was drawn, as Bluebeam has them.)
function revuAlong(at, dir, rot) {
  const L = Math.hypot(dir[0], dir[1]);
  if (!L) return frameMatrix(at, rot);
  const { U } = axes(rot);
  const back = dir[0] * U[0] + dir[1] * U[1] < -1e-3 * L ? -1 : 1;
  const d = [(back * dir[0]) / L, (back * dir[1]) / L];
  return [d[0], d[1], -d[1], d[0], at[0], at[1]];
}
// Its words (its label over the value, or one part's length) centred on `at`; v: the baseline a single
// line has there, two lines being centred about where that one would be.
function revuWords(it, at, s, rot, { dir = null, v = 0, part = false } = {}) {
  if (it.hideLabel) return [];
  const fs = labelSizeOf(it);
  const lh = fs * 1.15;
  const name = part ? '' : String(it.label || '').trim();
  const lines = name ? [name, s] : [s];
  const off = part ? null : it.lblOff;
  const to = off ? [at[0] + off[0], at[1] + off[1]] : at;
  const color = it.textColor || it.color;
  const w = Math.max(...lines.map((x) => textWidth(x, fs)));
  const top = v + ((lines.length - 1) * lh) / 2;
  const M = dir && !it.lblLevel ? revuAlong(to, dir, rot) : frameMatrix(to, rot);
  const r = [-w / 2 - 2, top - (lines.length - 1) * lh - fs * 0.28, w / 2 + 2, top + fs * 0.85];
  const out = [];
  if (off && Math.hypot(off[0], off[1]) > 8) { // (up to the words, not through them: there's nothing behind them to hide it)
    const u = -(off[0] * M[0] + off[1] * M[1]); const v = -(off[0] * M[2] + off[1] * M[3]); // (the usual place, from the words)
    const k = Math.min(u > 0 ? r[2] / u : u < 0 ? r[0] / u : Infinity, v > 0 ? r[3] / v : v < 0 ? r[1] / v : Infinity);
    if (k < 1) out.push({ k: 'path', cmds: [['M', at], ['L', k > 0 ? [to[0] - off[0] * k, to[1] - off[1] * k] : to]], stroke: it.color, width: 0.5, dash: [2, 2], opacity: 0.7 });
  }
  out.push({
    k: 'text', M, fs, color,
    lines: lines.map((x, i) => ({ u: -textWidth(x, fs) / 2, v: top - i * lh, s: x })),
    // (nothing drawn behind the words: only what is dragged to move them)
    bg: { r, color: '#ffffff', opacity: 0 },
    ...(part ? {} : { mlabel: true }),
  });
  return out;
}
// A value as Bluebeam words it: no zeros left at the end of its decimals ("2,000 sf", "90\u00b0").
const revuNumber = (s) => s.replace(/(\.\d*?)0+(?=\D|$)/, '$1').replace(/\.(?=\D|$)/, '');
const revuWidth = (it, s, part) => Math.max(...[part ? '' : String(it.label || '').trim(), s].map((x) => textWidth(x, labelSizeOf(it))));
// How much further its name over the value reaches, each way: half a line.
const revuMore = (it) => (String(it.label || '').trim() ? (labelSizeOf(it) * 1.15) / 2 : 0);
const REVU_GAP = 2; // (between the words and the line, each side)
// A straight piece of line from a to b, broken round words w wide at its middle; whole where they don't
// fit. level: words that don't run along the line, their baseline v from its middle
// (more: how much further a second line reaches, each way): broken where they cross it.
function brokenLine(a, b, w, level = null, spare = REVU_GAP) {
  const L = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1e-9;
  const u = [(b[0] - a[0]) / L, (b[1] - a[1]) / L];
  let from = L / 2 - w / 2;
  let to = L / 2 + w / 2;
  if (level) {
    const { U, V } = axes(level.rot);
    const [du, dv] = [u[0] * U[0] + u[1] * U[1], u[0] * V[0] + u[1] * V[1]];
    const span = (d, lo, hi) => (Math.abs(d) < 1e-6 ? [-Infinity, Infinity] : d > 0 ? [lo / d, hi / d] : [hi / d, lo / d]);
    const [x, y] = [span(du, -w / 2, w / 2), span(dv, level.v - (level.more || 0), level.v + level.fs + (level.more || 0))];
    from = L / 2 + Math.max(x[0], y[0]);
    to = L / 2 + Math.min(x[1], y[1]);
  }
  if (!(from > spare && to < L - spare)) return [['M', a], ['L', b]];
  from = Math.max(0, from - REVU_GAP);
  to = Math.min(L, to + REVU_GAP);
  return [['M', a], ['L', [a[0] + u[0] * from, a[1] + u[1] * from]], ['M', b], ['L', [a[0] + u[0] * to, a[1] + u[1] * to]]];
}
// Bluebeam's other end marks on a length: level with the page, 3 pt from the middle to the edge for each
// point of line width; an arrow turned round has its point on the line's end and opens outward.
function revuOtherEnd(end, p, u, n, out, wd, it) {
  const k = markScale(it);
  const r = 3 * k * wd;
  const box = (q) => polyCmds(q.map(([x, y]) => [p[0] + x * r, p[1] + y * r]), true);
  const look = (cmds, solid) => [{ k: 'path', cmds, stroke: it.color, width: wd, ...(solid && !it.endsOpen ? { fill: it.color, fillOpacity: 1 } : {}) }];
  if (end === 'dot' || end === 'circle') return look(ellipseCmds([p[0] - r, p[1] - r, p[0] + r, p[1] + r]), end === 'dot');
  if (end === 'square') return look(box([[1, 1], [-1, 1], [-1, -1], [1, -1]]), true);
  if (end === 'diamond') return look(box([[1, 0], [0, 1], [-1, 0], [0, -1]]), true);
  if (end === 'rarrow' || end === 'ropen') {
    const at = (h) => [p[0] + u[0] * out * ARROW[0] * k * wd + n[0] * h * k * wd, p[1] + u[1] * out * ARROW[0] * k * wd + n[1] * h * k * wd];
    return look(polyCmds([at(ARROW[1]), p, at(-ARROW[1])], end === 'rarrow'), end === 'rarrow');
  }
  return [];
}
// How Bluebeam sets out a length's words and arrows on its line, from p1 to p2 (n: across it, the side
// it is offset to). The words sit in a gap in the line; where they don't fit, beside it on the offset's
// side, clear of the arrows. Where the arrows don't fit, they are outside, pointing in.
const markScale = (it) => (it.type === 'dim' ? endScale(it) : Math.min(10, (+it.tickSize || 4) / 4)); // (its End size: 1 as Bluebeam draws them)
function revuLength(it, p1, p2, n, s, rot) {
  const w = revuWidth(it, s);
  const fs = labelSizeOf(it);
  const wd = it.width ?? 1;
  const L = Math.hypot(p2[0] - p1[0], p2[1] - p1[1]) || 1e-9;
  const mid = [(p1[0] + p2[0]) / 2, (p1[1] + p2[1]) / 2];
  // (a length straight up or down reads upwards, whichever end it was drawn from: Bluebeam swaps them)
  const { U, V } = axes(rot);
  const d = [p2[0] - p1[0], p2[1] - p1[1]];
  const down = Math.abs(d[0] * U[0] + d[1] * U[1]) <= 1e-3 * L && d[0] * V[0] + d[1] * V[1] < 0;
  const dir = down ? [-d[0], -d[1]] : d;
  const ends = measureEnds(it);
  const k = markScale(it);
  const outside = ends.some((e) => e === 'arrow' || e === 'open') && L < (it.hideLabel ? 0 : w) + 2 * REVU_GAP + 3 * ARROW[0] * k * wd; // (each arrow with half its length again to spare)
  const fits = it.lblLevel || it.lblOff || w + 2 * REVU_GAP < L;
  const more = revuMore(it);
  let v = -fs / 2;
  const link = [];
  if (!fits) {
    const clear = ends.every((e) => e === 'none') ? wd : (ARROW[1] * k + 1) * wd;
    const M = revuAlong(mid, dir, rot);
    if ((it.type === 'measure' && !it.off) || n[0] * M[2] + n[1] * M[3] >= 0) { // (over it where it isn't offset)
      v = clear + more;
      if (clear > fs / 2) link.push(['M', mid], ['L', [mid[0] + M[2] * clear, mid[1] + M[3] * clear]]);
    } else v = -(clear + fs * 0.75 + more);
  }
  const whole = !fits || it.hideLabel || it.lblOff;
  return { outside, wd, words: revuWords(it, mid, s, rot, { dir, v }), link,
    line: (a, b) => (whole ? [['M', a], ['L', b]] : brokenLine(a, b, w, it.lblLevel ? { rot, v, fs, more } : null)) };
}
// A length from p1 to p2 with its end marks and words s (n: see revuLength).
function lengthPrims(it, p1, p2, n, s, rot) {
  const { wd, outside, link, words, line } = revuLength(it, p1, p2, n, s, rot);
  const L = Math.hypot(p2[0] - p1[0], p2[1] - p1[1]) || 1;
  const u = [(p2[0] - p1[0]) / L, (p2[1] - p1[1]) / L];
  const k = markScale(it);
  const [len, half] = ARROW.map((x) => x * k * wd);
  const cmds = [];
  const marks = [...link]; // (solid, whatever the line's style)
  const shapes = [];
  const start = [p1, p2]; // (where the line itself starts and ends: at the arrows' points)
  measureEnds(it).forEach((end, i) => {
    const p = i ? p2 : p1;
    const out = i ? 1 : -1; // (out of the line, along it)
    const along = (d, h = 0) => [p[0] + u[0] * out * d + n[0] * h, p[1] + u[1] * out * d + n[1] * h];
    if (end === 'arrow' || end === 'open') {
      const back = outside ? 1 : -1;
      const tip = along(back * wd);
      const head = [along(back * (wd + len), half), tip, along(back * (wd + len), -half)];
      if (outside) marks.push(['M', tip], ['L', along(wd + 2 * len)]);
      start[i] = tip;
      if (end === 'open') marks.push(...polyCmds(head, false));
      else shapes.push({ k: 'path', cmds: polyCmds(head, true), stroke: it.color, width: wd, ...(it.endsOpen ? {} : { fill: it.color, fillOpacity: 1 }) });
    } else if (end === 'slash') { // (at 45 degrees to the line, the same way whichever side it's offset to)
      const m = [(u[0] - u[1]) * half, (u[1] + u[0]) * half];
      marks.push(['M', [p[0] - m[0], p[1] - m[1]]], ['L', [p[0] + m[0], p[1] + m[1]]]);
    } else if (end === 'tick') marks.push(['M', along(0, 3 * k * wd)], ['L', along(0, -3 * k * wd)]);
    else shapes.push(...revuOtherEnd(end, p, u, n, out, wd, it));
  });
  if (!outside) cmds.unshift(...line(start[0], start[1]));
  return [...(cmds.length ? [{ k: 'path', cmds, ...strokeOf(it) }] : []), ...(marks.length ? [{ k: 'path', cmds: marks, stroke: it.color, width: wd }] : []), ...shapes, ...words];
}

// ---------- path helpers ----------

const polyCmds = (pts, closed) => [
  ['M', pts[0]], ...pts.slice(1).map((p) => ['L', p]), ...(closed ? [['Z']] : []),
];

// A highlight's quad (bl, br, tr, tl) with its ends bowed out, as Bluebeam draws one.
function bowedCmds([bl, br, tr, tl]) {
  const bow = (from, to, side) => { // from one corner to the next, bulging to `side` of the way
    const v = [to[0] - from[0], to[1] - from[1]].map((x) => x * (Math.SQRT2 / 6));
    const o = [v[1] * side, -v[0] * side];
    return ['C', [from[0] + v[0] + o[0], from[1] + v[1] + o[1]], [to[0] - v[0] + o[0], to[1] - v[1] + o[1]], to];
  };
  return [['M', tl], ['L', tr], bow(tr, br, -1), ['L', bl], bow(bl, tl, -1), ['Z']];
}

function ellipseCmds(r) {
  const cx = (r[0] + r[2]) / 2;
  const cy = (r[1] + r[3]) / 2;
  const rx = (r[2] - r[0]) / 2;
  const ry = (r[3] - r[1]) / 2;
  const kx = rx * K;
  const ky = ry * K;
  return [
    ['M', [cx + rx, cy]],
    ['C', [cx + rx, cy + ky], [cx + kx, cy + ry], [cx, cy + ry]],
    ['C', [cx - kx, cy + ry], [cx - rx, cy + ky], [cx - rx, cy]],
    ['C', [cx - rx, cy - ky], [cx - kx, cy - ry], [cx, cy - ry]],
    ['C', [cx + kx, cy - ry], [cx + rx, cy - ky], [cx + rx, cy]],
    ['Z'],
  ];
}

// Circular arc from angle a0 to a1 (radians), as cubic segments of at most 90°.
function arcCmds(c, r, a0, a1) {
  const n = Math.max(1, Math.ceil(Math.abs(a1 - a0) / (Math.PI / 2)));
  const step = (a1 - a0) / n;
  const k = (4 / 3) * Math.tan(step / 4);
  const P = (a) => [c[0] + r * Math.cos(a), c[1] + r * Math.sin(a)];
  const cmds = [['M', P(a0)]];
  for (let i = 0; i < n; i++) {
    const t0 = a0 + i * step;
    const t1 = t0 + step;
    const p0 = P(t0);
    const p3 = P(t1);
    cmds.push(['C',
      [p0[0] - k * r * Math.sin(t0), p0[1] + k * r * Math.cos(t0)],
      [p3[0] + k * r * Math.sin(t1), p3[1] - k * r * Math.cos(t1)],
      p3]);
  }
  return cmds;
}

// A rectangle or ellipse turned by it.angle (degrees counter-clockwise) about the middle of its box.
// Its rect stays the unturned box.
export function turnPoint(it, p) {
  const a = ((it.angle || 0) * Math.PI) / 180;
  if (!a || !it.rect) return p;
  const c = [(it.rect[0] + it.rect[2]) / 2, (it.rect[1] + it.rect[3]) / 2];
  const [cs, sn] = [Math.cos(a), Math.sin(a)];
  const d = [p[0] - c[0], p[1] - c[1]];
  return [c[0] + d[0] * cs - d[1] * sn, c[1] + d[0] * sn + d[1] * cs];
}
const turnCmds = (cmds, it) => (it.angle ? cmds.map(([op, ...pts]) => [op, ...pts.map((p) => turnPoint(it, p))]) : cmds);

// A polyline or polygon whose bent segments (it.bend, see geometry.js) are drawn as true arcs.
function bentCmds(pts, bend, closed) {
  if (!Array.isArray(bend) || !bend.some((b) => b)) return polyCmds(pts, closed);
  const cmds = [['M', pts[0]]];
  const n = closed ? pts.length : pts.length - 1;
  for (let i = 0; i < n; i++) {
    const p1 = pts[(i + 1) % pts.length];
    const a = bendArc(pts[i], p1, bend[i]);
    if (a) {
      const arc = arcCmds(a.c, a.R, a.a0, a.a0 + a.sweep).slice(1);
      arc[arc.length - 1][3] = p1; // end exactly on the next point
      cmds.push(...arc);
    } else cmds.push(['L', p1]);
  }
  if (closed) cmds.push(['Z']);
  return cmds;
}

// Revision cloud, drawn the way Bluebeam Revu draws one, so it looks the same in both and doesn't change
// when Bluebeam redraws it: circles set evenly along the whole outline (not side by side), as near as a
// whole number of them allows to 7.2 pt apart for each step of its size (it.cloudSize, Bluebeam's
// /BE /I: 1 small, 2 as usual, 4 large), each 0.6 of that spacing in radius. Of each circle the part
// outside its neighbours shows, and a short tail (TAIL) where it runs on into the next one. The line's
// width changes nothing.
const CLOUD_TAIL = 0.37;
export const cloudSizeOf = (it) => (it.cloudSize > 0 && it.cloudSize <= 20 ? it.cloudSize : 2);
function cloudCmds(outline, size = 2) {
  const pts = outline.filter((p, i) => { const q = outline[(i + 1) % outline.length]; return Math.hypot(q[0] - p[0], q[1] - p[1]) > 1e-6; });
  if (pts.length < 2) return polyCmds(outline, true);
  const way = signedArea(pts) > 0 ? -1 : 1; // (taken clockwise, as Bluebeam does)
  const ring = way > 0 ? pts : [pts[0], ...pts.slice(1).reverse()];
  const lens = ring.map((p, i) => { const q = ring[(i + 1) % ring.length]; return Math.hypot(q[0] - p[0], q[1] - p[1]); });
  const around = lens.reduce((a, b) => a + b, 0);
  const n = Math.max(3, Math.round(around / (7.2 * size)));
  const step = around / n;
  const r = step * 0.6;
  const mids = [];
  for (let k = 0, i = 0, before = 0; k < n; k++) {
    while (i < ring.length - 1 && k * step >= before + lens[i] - 1e-9) before += lens[i++];
    const t = (k * step - before) / lens[i];
    const q = ring[(i + 1) % ring.length];
    mids.push([ring[i][0] + (q[0] - ring[i][0]) * t, ring[i][1] + (q[1] - ring[i][1]) * t]);
  }
  // Where circle k meets the next one, on the outside of the cloud.
  const meet = mids.map((a, k) => {
    const b = mids[(k + 1) % n];
    const d = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1e-9;
    const h = Math.sqrt(Math.max(0, r * r - (d * d) / 4));
    return [(a[0] + b[0]) / 2 - ((b[1] - a[1]) / d) * h, (a[1] + b[1]) / 2 + ((b[0] - a[0]) / d) * h];
  });
  const cmds = [['M', meet[n - 1]]];
  mids.forEach((c, k) => {
    const p = meet[(k + n - 1) % n];
    const q = meet[k];
    const a0 = Math.atan2(p[1] - c[1], p[0] - c[0]);
    let sweep = Math.atan2(q[1] - c[1], q[0] - c[0]) - a0;
    // (at the sharpest corner a circle shows 293 degrees of itself; more than that is a circle tucked
    // into a notch, whose neighbours meet just the wrong side of each other: next to nothing of it shows)
    while (sweep > Math.PI / 3) sweep -= 2 * Math.PI;
    while (sweep < (-5 * Math.PI) / 3) sweep += 2 * Math.PI;
    const end = a0 + sweep;
    cmds.push(...arcCmds(c, r, a0, end - CLOUD_TAIL).slice(1), ...arcCmds(c, r, end - CLOUD_TAIL, end).slice(1));
    cmds[cmds.length - 1][3] = q;
  });
  cmds.push(['Z']);
  return cmds;
}

// Scallops bulging outward along each side of an outline (a tree symbol, a legend's cloud swatch).
function scallopCmds(pts, arc) {
  let signed = 0;
  pts.forEach((p, i) => { const q = pts[(i + 1) % pts.length]; signed += p[0] * q[1] - q[0] * p[1]; });
  const ccw = signed > 0;
  const cmds = [['M', pts[0]]];
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (len < 1e-6) continue;
    const d = [(b[0] - a[0]) / len, (b[1] - a[1]) / len];
    const nrm = ccw ? [d[1], -d[0]] : [-d[1], d[0]]; // outward
    const n = Math.max(1, Math.round(len / arc));
    const seg = len / n;
    const r = seg / 2;
    for (let j = 0; j < n; j++) {
      const s = [a[0] + d[0] * seg * j, a[1] + d[1] * seg * j];
      const e = [s[0] + d[0] * seg, s[1] + d[1] * seg];
      const top = [s[0] + d[0] * r + nrm[0] * r, s[1] + d[1] * r + nrm[1] * r];
      cmds.push(['C', [s[0] + nrm[0] * K * r, s[1] + nrm[1] * K * r], [top[0] - d[0] * K * r, top[1] - d[1] * K * r], top]);
      cmds.push(['C', [top[0] + d[0] * K * r, top[1] + d[1] * K * r], [e[0] + nrm[0] * K * r, e[1] + nrm[1] * K * r], e]);
    }
  }
  cmds.push(['Z']);
  return cmds;
}

// Outline plus cutouts. Holes are wound opposite to the outline so the default (nonzero)
// fill rule leaves them empty in both SVG and PDF.
const signedArea = (pts) => pts.reduce((s, p, i) => { const q = pts[(i + 1) % pts.length]; return s + p[0] * q[1] - q[0] * p[1]; }, 0) / 2;
function polygonWithHoles(outer, holes = [], bend = null) {
  const ccw = signedArea(bentPoints(outer, bend, true)) > 0;
  return [
    ...bentCmds(outer, bend, true),
    ...holes.filter((h) => h.length > 2).flatMap((h) => polyCmds((signedArea(h) > 0) === ccw ? [...h].reverse() : h, true)),
  ];
}

// Point halfway along a polyline, and the direction there.
// The direction of the piece of a path its midpoint is on (for a label along it).
function pathMidDir(pts) {
  const lens = pts.slice(1).map((p, i) => Math.hypot(p[0] - pts[i][0], p[1] - pts[i][1]));
  let half = lens.reduce((a, b) => a + b, 0) / 2;
  for (let i = 0; i < lens.length; i++) {
    if (half <= lens[i] || i === lens.length - 1) return [pts[i + 1][0] - pts[i][0], pts[i + 1][1] - pts[i][1]];
    half -= lens[i];
  }
  return null;
}
function pathMidpoint(pts) {
  const lens = pts.slice(1).map((p, i) => Math.hypot(p[0] - pts[i][0], p[1] - pts[i][1]));
  let half = lens.reduce((a, b) => a + b, 0) / 2;
  for (let i = 0; i < lens.length; i++) {
    if (half <= lens[i] || i === lens.length - 1) {
      const t = lens[i] ? Math.min(1, half / lens[i]) : 0;
      return [pts[i][0] + (pts[i + 1][0] - pts[i][0]) * t, pts[i][1] + (pts[i + 1][1] - pts[i][1]) * t];
    }
    half -= lens[i];
  }
  return pts[0];
}

// Where a dimension's line sits: A and B moved out to the line through C, square to AB.
export function dimGeom(A, B, C) {
  const L = Math.hypot(B[0] - A[0], B[1] - A[1]) || 1;
  const n = [-(B[1] - A[1]) / L, (B[0] - A[0]) / L];
  const d = (C[0] - A[0]) * n[0] + (C[1] - A[1]) * n[1];
  return { n, d, s: d < 0 ? -1 : 1, a2: [A[0] + n[0] * d, A[1] + n[1] * d], b2: [B[0] + n[0] * d, B[1] + n[1] * d] };
}

// Where a new dimension's line goes for the pointer at P: never on the measured object, as in CAD.
// The line sits at least `min` off AB (PDF points), on P's side; with P on AB (or no P yet), on the
// side `up` points to (the screen's up, so the dimension sits above, or left of a vertical one).
export const DIM_MIN_OFFSET = 18; // a quarter inch on the sheet
export function dimPlace(A, B, P, up, min = DIM_MIN_OFFSET) {
  const L = Math.hypot(B[0] - A[0], B[1] - A[1]);
  if (!(L > 0)) return [...(P || B)];
  const n = [-(B[1] - A[1]) / L, (B[0] - A[0]) / L];
  const Q = P || B;
  const d = (Q[0] - A[0]) * n[0] + (Q[1] - A[1]) * n[1];
  if (Math.abs(d) >= min) return [...Q];
  let s = Math.sign(d);
  if (Math.abs(d) < 1e-6 || !s) { // on the line: above (left, if it runs up and down)
    const k = up ? up[0] * n[0] + up[1] * n[1] : 1;
    s = Math.abs(k) > 0.2 ? Math.sign(k) : (up ? Math.sign(-up[1] * n[0] + up[0] * n[1]) || 1 : 1);
  }
  return [Q[0] + n[0] * (s * min - d), Q[1] + n[1] * (s * min - d)];
}

// A drawing's points as it's finished: points closer than `tol` to the one before are dropped (a
// double-click's extra point). A dimension's third point is where its line goes, not a point of the
// object: it is kept, however far out the view is zoomed (at 5%, tol is wider than the usual offset);
// only its two measured points are checked against each other.
export function draftPoints(type, pts, tol) {
  const dedupe = (q) => q.filter((p, i) => i === 0 || Math.hypot(p[0] - q[i - 1][0], p[1] - q[i - 1][1]) > tol);
  if (type === 'dim' && pts.length === 3) return [...dedupe(pts.slice(0, 2)), pts[2]];
  return dedupe(pts);
}


// Line types, as dash patterns scaled to the line weight. Dots use round caps with ~zero-length dashes.
// Shapes that can go without a border (lineStyle 'none'): just their fill.
export const NO_BORDER_TYPES = new Set(['rect', 'ellipse', 'polygon', 'cloud', 'area', 'volume']);
export const LINE_STYLES = [
  ['solid', 'Solid'], ['dashed', 'Dashed'], ['hidden', 'Hidden (short dash)'], ['dotted', 'Dotted'],
  ['dashdot', 'Dash dot'], ['center', 'Center (long-short)'], ['phantom', 'Phantom (long-short-short)'],
];
function dashFor(style, w) {
  const d = 0.01;
  switch (style) {
    case 'dashed': return [4 * w + 2, 3 * w + 1];
    case 'hidden': return [2.5 * w + 1.5, 2 * w + 1.5];
    case 'dotted': return [d, 2 * w + 2];
    case 'dashdot': return [6 * w + 3, 2 * w + 2, d, 2 * w + 2];
    case 'center': return [12 * w + 6, 3 * w + 2, 3 * w + 2, 3 * w + 2];
    case 'phantom': return [12 * w + 6, 2 * w + 2, 2 * w + 1, 2 * w + 2, 2 * w + 1, 2 * w + 2];
    default: return null;
  }
}
const lineStyleOf = (it) => it.lineStyle || (it.dash ? 'dashed' : 'solid'); // older files used dash: true
export const LINE_FADES = new Set(['rect', 'ellipse', 'polygon', 'polyline', 'line', 'arrow', 'cloud', 'pen', 'text', 'callout']);
// (it.lineOpacity: a shape's or line's own see-through line, as Bluebeam's and Foxit's Opacity make it)
const strokeOf = (it, extra = {}) => {
  if (it.lineOpacity < 1 && LINE_FADES.has(it.type) && extra.strokeOpacity == null) extra = { ...extra, strokeOpacity: Math.max(0, it.lineOpacity) };
  if (it.lineStyle === 'none' && NO_BORDER_TYPES.has(it.type)) return { ...extra, stroke: null, width: 0, dash: null, pattern: null }; // a shape with no border
  const w = it.width || 1;
  const style = lineStyleOf(it);
  const pattern = linePatternOf(it);
  if (pattern) return { stroke: it.color, width: it.width ?? 1, dash: null, cap: null, pattern, patternScale: it.lineScale || 1, ...extra };
  // (an exact dash pattern from another app's markup, kept as it was drawn there: it.lineDash)
  if (style === 'dashed' && it.lineDash?.length && it.lineDash.every((n) => n >= 0) && it.lineDash.some((n) => n > 0)) return { stroke: it.color, width: it.width ?? 1, dash: [...it.lineDash], cap: null, ...extra };
  return { stroke: it.color, width: it.width ?? 1, dash: dashFor(style, w), cap: /dot/.test(style) ? 'round' : null, ...extra };
};
// The dash pattern a markup's border is drawn with (points), for other apps (/BS /D), or null for a
// solid line. Dots are written as dashes as long as the line is wide (no round ends there).
export function borderDash(it) {
  if (it.lineStyle === 'none') return null;
  if (linePatternOf(it)) { // (a text box's line type of dashes only: those dashes, as drawn)
    const d = (it.type === 'text' || it.type === 'callout') && plainDashOf(it);
    return d ? d.map((n) => Math.round(n * 1000) / 1000) : null;
  }
  const style = lineStyleOf(it);
  const w = it.width || 1;
  const d = strokeOf(it).dash;
  if (!d) return null;
  return d.map((n) => Math.round((n < 0.1 && /dot/.test(style) ? Math.max(w, 0.5) : n) * 1000) / 1000);
}

// A line type made of dashes and gaps only (one line, not moved aside), as a dash pattern in points
// at its scale ([dash, gap, …], starting with a dash); null for one with letters or symbols, or none.
export function plainDashOf(it) {
  const pat = linePatternOf(it);
  if (!pat) return null;
  const ls = patternLines(pat);
  if (ls.length !== 1 || ls[0].offset) return null;
  const runs = [];
  for (const e of ls[0].els) {
    if (e.k !== 'dash' && e.k !== 'gap') return null;
    const len = +e.len || 0;
    if (!(len > 0)) continue;
    const on = e.k === 'dash';
    if (runs.length && runs[runs.length - 1].on === on) runs[runs.length - 1].len += len; else runs.push({ on, len });
  }
  if (!runs.some((r) => !r.on) || !runs.some((r) => r.on)) return null; // (no gap: solid)
  if (!runs[0].on) runs.push(runs.shift()); // (starts on a dash)
  if (runs.length > 1 && runs[runs.length - 1].on) runs[0].len += runs.pop().len; // (a dash at each end is one dash)
  const sc = it.lineScale || 1;
  return runs.map((r) => r.len * sc);
}

// ---------- line types with text and symbols ----------
//
// A line type (lineStyle 'lt:<id>') repeats a pattern of pieces along the line:
//   { k: 'dash', len }   a stretch of line          { k: 'gap', len }    a space
//   { k: 'text', s, size } letters in a break in the line (kept upright as the sheet is shown)
//   { k: 'cross', size }  an x on the line           { k: 'tick', size, side: 'both' | 'left' | 'right' }
//   { k: 'dot', size }    a dot in a break           { k: 'zigzag', len, size } a zigzag stretch
// Lengths are points on the paper, times the markup's lineScale. The built-in ones are below; ones
// made in PlanMark travel inside the markup (it.linePattern), so the file shows them anywhere. Like
// every markup, it's drawn into the PDF's own appearance, so other PDF apps show it the same.
const utility = (id, name, s, len = 30) => ({ id, name, group: 'Utilities', els: [{ k: 'dash', len }, { k: 'text', s }] });
export const LINE_TYPES = [
  utility('water', 'Water', 'W'), utility('sewer', 'Sanitary sewer', 'SS'), utility('storm', 'Storm drain', 'SD'),
  utility('forcemain', 'Force main', 'FM'), utility('reclaimed', 'Reclaimed water', 'RW'), utility('irrigation', 'Irrigation', 'IRR', 36),
  utility('gas', 'Gas', 'G'), utility('electric', 'Electric (underground)', 'E'), utility('overhead', 'Overhead electric', 'OHE', 36),
  utility('telephone', 'Telephone', 'T'), utility('fiber', 'Fiber optic', 'FO'), utility('catv', 'Cable TV', 'TV'),
  { id: 'fence', name: 'Fence', group: 'Site', els: [{ k: 'dash', len: 14 }, { k: 'cross', size: 5 }] },
  { id: 'siltfence', name: 'Silt fence', group: 'Site', els: [{ k: 'dash', len: 30 }, { k: 'text', s: 'SF' }] },
  { id: 'lod', name: 'Limit of disturbance', group: 'Site', els: [{ k: 'dash', len: 36 }, { k: 'text', s: 'LOD' }] },
  { id: 'railroad', name: 'Railroad', group: 'Site', els: [{ k: 'dash', len: 8 }, { k: 'tick', size: 4, side: 'both' }] },
  { id: 'ticks', name: 'Tick marks (one side)', group: 'Site', els: [{ k: 'dash', len: 10 }, { k: 'tick', size: 4, side: 'left' }] },
  { id: 'zigzag', name: 'Zigzag', group: 'Site', els: [{ k: 'zigzag', len: 6, size: 2.5 }] },
];
export const lineTypeById = (id) => LINE_TYPES.find((t) => t.id === id) || null;
const LT_PAD = 2; // space either side of letters, points
export function linePatternOf(it) {
  const s = it.lineStyle;
  if (!s || !s.startsWith('lt:')) return null;
  const p = it.linePattern?.els?.length ? it.linePattern : lineTypeById(s.slice(3));
  return p?.bb ? lineTypeReader(p, it.width || 1) : p;
}
// One from Bluebeam as it's read now (pdfio.js currentLineType).
let lineTypeReader = (p) => p;
export const setLineTypeReader = (fn) => { lineTypeReader = fn; };

// How far along the line each piece reaches (points, already scaled).
function pieceLength(e, sc) {
  switch (e.k) {
    case 'dash': case 'gap': case 'zigzag': return Math.max(0, (+e.len || 0) * sc);
    case 'text': return textWidth(String(e.s || ''), (e.size || 6) * sc) + 2 * (e.pad ?? LT_PAD) * sc;
    case 'cross': return (e.size || 5) * sc;
    case 'vector': return Math.max(0, ((+e.left || 0) + (+e.right || 0)) * (+e.scale || 1) * sc);
    case 'dot': return (e.size || 1.5) * sc + 2 * sc;
    default: return 0; // tick
  }
}

// A path's outline as polylines (curves flattened finely), each with whether it closes.
function flattenOpen(cmds) {
  const out = [];
  let cur = null;
  let last = null;
  for (const [op, ...pts] of cmds) {
    if (op === 'M') { cur = { pts: [pts[0]], closed: false }; out.push(cur); last = pts[0]; } else if (op === 'L' && cur) { cur.pts.push(pts[0]); last = pts[0]; } else if (op === 'C' && cur) {
      const [a, b, c] = pts;
      const n = Math.max(4, Math.min(48, Math.ceil((Math.hypot(a[0] - last[0], a[1] - last[1]) + Math.hypot(b[0] - a[0], b[1] - a[1]) + Math.hypot(c[0] - b[0], c[1] - b[1])) / 3)));
      for (let i = 1; i <= n; i++) {
        const t = i / n;
        const u = 1 - t;
        cur.pts.push([u * u * u * last[0] + 3 * u * u * t * a[0] + 3 * u * t * t * b[0] + t * t * t * c[0],
          u * u * u * last[1] + 3 * u * u * t * a[1] + 3 * u * t * t * b[1] + t * t * t * c[1]]);
      }
      last = c;
    } else if (op === 'Z' && cur) {
      cur.closed = true;
      if (cur.pts.length > 1) cur.pts.push(cur.pts[0]);
    }
  }
  return out.filter((r) => r.pts.length > 1);
}

// Walks a polyline by distance: the point and direction at s, and the piece between two distances.
function walker(pts) {
  const cum = [0];
  for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]));
  const total = cum[cum.length - 1];
  const seg = (s) => { let i = 1; while (i < cum.length - 1 && cum[i] < s) i++; return i; };
  const at = (s) => {
    const i = seg(s);
    const L = cum[i] - cum[i - 1] || 1;
    const t = Math.max(0, Math.min(1, (s - cum[i - 1]) / L));
    const a = pts[i - 1];
    const b = pts[i];
    return { p: [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t], d: [(b[0] - a[0]) / L, (b[1] - a[1]) / L] };
  };
  const piece = (s0, s1) => {
    const out = [at(s0).p];
    for (let i = 1; i < pts.length - 1; i++) if (cum[i] > s0 && cum[i] < s1) out.push(pts[i]);
    out.push(at(s1).p);
    return out;
  };
  return { total, at, piece };
}

// A line type's lines: the first (els) and any more side by side (more: [{ offset, els }], as Revu's
// double-line styles have). offset: how far to the left of the drawn line (points, times the size).
export function patternLines(pat) {
  const solid = [{ k: 'dash', len: 1 }];
  const one = (l) => ({ offset: +l?.offset || 0, els: (l?.els || []).filter((e) => e && e.k).length ? l.els.filter((e) => e && e.k) : solid });
  return [one(pat), ...(Array.isArray(pat.more) ? pat.more.map(one) : [])];
}
// A polyline moved sideways by d (to its left; negative: right), corners mitred (but not too far).
export function offsetPolyline(pts, d, closed = false) {
  if (!d || pts.length < 2) return pts;
  // (a point repeated, as a double-click leaves, has no direction: left out)
  const raw = pts;
  pts = pts.filter((p, i) => i === 0 || Math.hypot(p[0] - pts[i - 1][0], p[1] - pts[i - 1][1]) >= 1e-6);
  if (closed && pts.length > 1 && Math.hypot(raw[0][0] - raw[raw.length - 1][0], raw[0][1] - raw[raw.length - 1][1]) < 1e-6
    && Math.hypot(pts[0][0] - pts[pts.length - 1][0], pts[0][1] - pts[pts.length - 1][1]) >= 1e-6) pts.push(pts[0]); // (still a ring)
  if (pts.length < 2) return raw;
  const n = pts.length;
  const norm = (a, b) => { const L = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1; return [-(b[1] - a[1]) / L, (b[0] - a[0]) / L]; };
  const ring = closed && Math.hypot(pts[0][0] - pts[n - 1][0], pts[0][1] - pts[n - 1][1]) < 1e-6;
  const m = ring ? n - 1 : n;
  const out = [];
  for (let i = 0; i < m; i++) {
    const prev = i > 0 ? pts[i - 1] : ring ? pts[m - 1] : null;
    const next = i < m - 1 ? pts[i + 1] : ring ? pts[0] : null;
    const n1 = prev ? norm(prev, pts[i]) : null;
    const n2 = next ? norm(pts[i], next) : null;
    let v = n1 && n2 ? [n1[0] + n2[0], n1[1] + n2[1]] : n1 || n2;
    let k = 1;
    if (n1 && n2) {
      const L = Math.hypot(v[0], v[1]);
      if (L < 1e-9) v = n1; else { v = [v[0] / L, v[1] / L]; k = Math.min(4, 1 / Math.max(0.25, v[0] * n1[0] + v[1] * n1[1])); }
    }
    out.push([pts[i][0] + v[0] * d * k, pts[i][1] + v[1] * d * k]);
  }
  if (ring) out.push(out[0]);
  return out;
}

// The pieces of a patterned stroke: line (one path), letters, symbols. rot keeps letters upright.
function patternPieces(cmds, base, pat, sc, rot) {
  const line = [];
  const dots = [];
  const texts = [];
  const U = frameMatrix([0, 0], rot); // "right" as the sheet is shown
  const rings = flattenOpen(cmds);
  for (const { offset, els } of patternLines(pat)) {
    const moved = offset ? rings.map((r) => ({ ...r, pts: offsetPolyline(r.pts, offset * sc, r.closed) })) : rings;
    linePieces(moved, els, sc, base, U, line, dots, texts);
  }
  const { pattern, patternScale, fill, fillOpacity, hitFill, hatch, hatchSpec, ...look } = base;
  const P = [];
  if (line.length) P.push({ ...look, k: 'path', cmds: line, dash: null });
  if (dots.length) P.push({ k: 'path', cmds: dots, fill: base.stroke, fillOpacity: base.strokeOpacity ?? 1, ...(base.blend ? { blend: base.blend } : {}) });
  return [...P, ...texts];
}
// One line of a line type, its pieces added to line, dots and texts.
function linePieces(rings, els, sc, base, U, line, dots, texts) {
  const lens = els.map((e) => pieceLength(e, sc));
  const period = lens.reduce((a, b) => a + b, 0);
  const draw = (pts) => { if (pts.length > 1) line.push(['M', pts[0]], ...pts.slice(1).map((p) => ['L', p])); };
  const letters = (w, e, s) => {
    const { p, d } = w.at(s);
    const dir = d[0] * U[0] + d[1] * U[1] < -1e-9 ? [-d[0], -d[1]] : d;
    const fs = (e.size || 6) * sc;
    const str = String(e.s || '');
    texts.push({ k: 'text', M: [dir[0], dir[1], -dir[1], dir[0], p[0], p[1]], fs, color: base.stroke, bg: null,
      ...(base.strokeOpacity != null ? { opacity: base.strokeOpacity } : {}), lines: [{ u: -textWidth(str, fs) / 2, v: -fs * 0.35, s: str }] });
  };
  for (const ring of rings) {
    const w = walker(ring.pts);
    if (w.total < 1e-6) continue;
    if (period < 0.5) { draw(ring.pts); continue; }
    // Shorter than one repeat: a plain line, with the first letters (if any) in the middle.
    if (w.total < period) {
      const ti = els.findIndex((e) => e.k === 'text');
      if (ti < 0 || lens[ti] > w.total * 0.8) { draw(ring.pts); continue; }
      const m = w.total / 2;
      draw(w.piece(0, m - lens[ti] / 2));
      draw(w.piece(m + lens[ti] / 2, w.total));
      letters(w, els[ti], m);
      continue;
    }
    for (let s = 0, i = 0; s < w.total - 1e-6; i++) {
      const e = els[i % els.length];
      const len = lens[i % els.length];
      const e1 = Math.min(w.total, s + len);
      const whole = s + len <= w.total + 1e-6;
      const mid = (s + e1) / 2;
      switch (e.k) {
        case 'dash': draw(w.piece(s, e1)); break;
        case 'text': if (whole) letters(w, e, mid); else if (e.pad == null) draw(w.piece(s, e1)); break;
        case 'dot':
          if (whole) {
            const r = ((e.size || 1.5) * sc) / 2;
            const { p } = w.at(mid);
            dots.push(...ellipseCmds([p[0] - r, p[1] - r, p[0] + r, p[1] + r]));
          } else draw(w.piece(s, e1));
          break;
        case 'cross': {
          draw(w.piece(s, e1));
          if (!whole) break;
          const h = ((e.size || 5) * sc) / 2;
          const { p, d } = w.at(mid);
          const n = [-d[1], d[0]];
          const q = (a, b) => [p[0] + d[0] * a + n[0] * b, p[1] + d[1] * a + n[1] * b];
          line.push(['M', q(-h, -h)], ['L', q(h, h)], ['M', q(-h, h)], ['L', q(h, -h)]);
          break;
        }
        case 'tick': {
          const h = (e.size || 4) * sc;
          const { p, d } = w.at(s);
          const n = [-d[1], d[0]];
          const a = e.side === 'right' ? 0 : h;
          const b = e.side === 'left' ? 0 : h;
          line.push(['M', [p[0] + n[0] * a, p[1] + n[1] * a]], ['L', [p[0] - n[0] * b, p[1] - n[1] * b]]);
          break;
        }
        case 'vector': { // a small drawing (another app's line style symbol): x along the line, y to its left
          if (!whole || !Array.isArray(e.path)) draw(w.piece(s, e1)); // (no room for it: a plain line to the end, as there)
          if (!Array.isArray(e.path) || (!whole && !(e.past && !ring.closed))) break;
          const k = (+e.scale || 1) * sc;
          const { p, d } = w.at(whole ? s + (+e.left || 0) * k : w.total);
          const at = (x, y) => [p[0] + d[0] * x * k - d[1] * y * k, p[1] + d[1] * x * k + d[0] * y * k];
          const cmds = e.path.map(([op, ...xy]) => { const q = [op]; for (let j = 0; j + 1 < xy.length; j += 2) q.push(at(xy[j], xy[j + 1])); return q; });
          line.push(...cmds);
          if (e.fill) dots.push(...cmds, ['Z']);
          break;
        }
        case 'zigzag': {
          if (!whole) { draw(w.piece(s, e1)); break; }
          const amp = (e.size || 2.5) * sc;
          const at = (t, k) => { const { p, d } = w.at(t); return [p[0] - d[1] * k, p[1] + d[0] * k]; };
          draw([at(s, 0), at(s + len * 0.25, amp), at(s + len * 0.75, -amp), at(e1, 0)]);
          break;
        }
        default: // gap
      }
      s += len;
    }
  }
}

// Replaces each patterned stroke with its pieces. The shape itself stays (filled, or as an
// invisible outline) so it's still clicked anywhere along it.
export function expandLineTypes(P, rot = 0) {
  if (!P.some((p) => p.pattern)) return P;
  const out = [];
  for (const p of P) {
    if (!p.pattern || p.k !== 'path' || !p.stroke) { out.push(p); continue; }
    const { pattern, patternScale, stroke, width, dash, cap, strokeOpacity, ...rest } = p;
    out.push({ ...rest, ...(rest.fill ? {} : { fill: null }) }); // fill / the clickable outline
    out.push(...patternPieces(p.cmds, p, pattern, patternScale || 1, rot));
  }
  return out;
}

// Line ends (arrowheads etc.). Returns the primitives to draw and where the line itself should stop.
export const LINE_ENDS = [
  ['none', 'None'], ['closed', 'Closed arrow'], ['open', 'Open arrow'], ['rclosed', 'Closed arrow, reversed'], ['ropen', 'Open arrow, reversed'], ['dot', 'Dot'], ['circle', 'Circle'],
  ['tick', 'Tick (slash)'], ['butt', 'Butt (straight across)'], ['square', 'Square'], ['diamond', 'Diamond'],
];
// k: the markup's End size (it.endSize, 1 = the usual size for its line width).
export const endScale = (it) => { const k = +it?.endSize; return k > 0 ? Math.min(k, 10) : 1; };
// Sizes and places are Bluebeam Revu 21's: everything grows with the line's width, and the line runs on
// to its point. fill: what the closed ones are filled with (it.endFill: a color, or 'none' for hollow
// ones), else the line's color. ring: the line stops at an open circle's edge (a callout's leader).
const ARROW = [7.8, 4.5]; // (an arrowhead's length and half its height, for each point of line width)
function lineEnd(from, tip, style, color, width, k = 1, { fill = null, ring = false } = {}) {
  const w = Math.max(width || 1, 0.5);
  const dx = tip[0] - from[0];
  const dy = tip[1] - from[1];
  const L = Math.hypot(dx, dy) || 1;
  const u = [dx / L, dy / L];
  const n = [-u[1], u[0]];
  const at = (a, b) => [tip[0] - u[0] * a + n[0] * b, tip[1] - u[1] * a + n[1] * b];
  const [len, half] = ARROW.map((x) => x * w * k);
  const r = 3 * w * k;
  const solid = fill === 'none' ? {} : { fill: fill || color, fillOpacity: 1 };
  const draw = (cmds, more = {}) => ({ base: tip, prims: [{ k: 'path', cmds, stroke: color, width: w, ...more }] });
  const level = (q) => polyCmds(q.map(([x, y]) => [tip[0] + x * r, tip[1] + y * r]), true); // (level with the page, whichever way the line runs)
  const disc = ellipseCmds([tip[0] - r, tip[1] - r, tip[0] + r, tip[1] + r]);
  switch (style) {
    case 'closed': return draw(polyCmds([at(len, half), tip, at(len, -half)], true), solid);
    case 'open': return draw(polyCmds([at(len, half), tip, at(len, -half)], false));
    case 'rclosed': return draw(polyCmds([at(-len, half), tip, at(-len, -half)], true), solid);
    case 'ropen': return draw(polyCmds([at(-len, half), tip, at(-len, -half)], false));
    case 'dot': return draw(disc, solid);
    case 'circle': return { ...draw(disc), ...(ring ? { base: at(Math.min(r, L), 0) } : {}) };
    case 'tick': return draw(polyCmds([at(half, -half), at(-half, half)], false)); // an architectural slash, at 45\u00b0
    case 'butt': return draw(polyCmds([at(0, r), at(0, -r)], false));
    case 'square': return draw(level([[1, 1], [-1, 1], [-1, -1], [1, -1]]), solid);
    case 'diamond': return draw(level([[1, 0], [0, 1], [-1, 0], [0, -1]]), solid);
    default: return { base: tip, prims: [] };
  }
}

// A note's own icon, as Bluebeam drew it (it.art: { w, h, parts: [{ cmds, fill?, stroke?, width? }] }, its
// colors '' where they're the note's), in the note's box.
function noteArt(it) {
  const [x0, y0, x1, y1] = [Math.min(it.rect[0], it.rect[2]), Math.min(it.rect[1], it.rect[3]), Math.max(it.rect[0], it.rect[2]), Math.max(it.rect[1], it.rect[3])];
  const kx = (x1 - x0) / it.art.w;
  const ky = (y1 - y0) / it.art.h;
  const own = it.color || '#ffd43b';
  return [{ k: 'path', cmds: polyCmds(rectCorners([x0, y0, x1, y1]), true), hitFill: true }, ...it.art.parts.map((p) => ({
    k: 'path', cmds: p.cmds.map(([op, ...pts]) => [op, ...pts.map(([x, y]) => [x0 + x * kx, y0 + y * ky])]),
    ...(p.stroke != null ? { stroke: p.stroke || own, width: p.width * Math.min(kx, ky) } : {}), ...(p.fill != null ? { fill: p.fill || own, fillOpacity: 1 } : {}),
  }))];
}

// An open polyline with optional start/end decorations.
function endedLine(it, pts, startStyle, endStyle) {
  const o = it.lineOpacity < 1 && LINE_FADES.has(it.type) ? Math.max(0, it.lineOpacity) : null;
  const faded = (prims) => (o == null ? prims : prims.map((p) => ({ ...p, strokeOpacity: o, ...(p.fill ? { fillOpacity: o } : {}) }))); // (its ends as see-through as it)
  if (pts.length < 2) return [{ k: 'path', cmds: polyCmds(pts, false), ...strokeOf(it) }];
  if (hasBends(it)) { // ends point along the arc where it meets them; the arc runs to the tip
    const d = bentPoints(pts, it.bend);
    const a = lineEnd(d[1], d[0], startStyle, it.color, it.width, endScale(it), { fill: it.endFill });
    const b = lineEnd(d[d.length - 2], d[d.length - 1], endStyle, it.color, it.width, endScale(it), { fill: it.endFill });
    return [{ k: 'path', cmds: bentCmds(pts, it.bend, false), ...strokeOf(it) }, ...faded(a.prims), ...faded(b.prims)];
  }
  const a = lineEnd(pts[1], pts[0], startStyle, it.color, it.width, endScale(it), { fill: it.endFill });
  const b = lineEnd(pts[pts.length - 2], pts[pts.length - 1], endStyle, it.color, it.width, endScale(it), { fill: it.endFill });
  const body = [a.base, ...pts.slice(1, -1), b.base];
  return [{ k: 'path', cmds: polyCmds(body, false), ...strokeOf(it) }, ...faded(a.prims), ...faded(b.prims)];
}
const fillOf = (it) => (it.fill ? { fill: it.fill, fillOpacity: it.fillOpacity ?? 1, ...hatchPrim(it.fillPattern, it.hatchSpec) } : {});
// A Cloud Callout's clouds: fill color, opacity, hatch pattern, and Highlight (multiplies with the page).
const cloudFillOf = (it) => ({
  fill: it.cloudFill, fillOpacity: it.cloudFillOpacity ?? 0.2,
  ...hatchPrim(it.cloudFillPattern, it.cloudHatchSpec),
  ...(it.cloudBlend ? { blend: 'multiply' } : {}),
});

// ---------- hatch fills ----------
//
// it.fillPattern: '' or 'solid' (a plain fill), one of FILL_PATTERNS, or 'h:<id>': a hatch pattern of
// your own or from Revu (hatch.js), whose tile the markup carries (it.hatchSpec; a Cloud Callout's
// clouds: it.cloudHatchSpec). A hatched shape is drawn as
// lines (or dots) in the fill color, worked out here and clipped to the shape, so the pattern is part
// of the markup's appearance and shows the same in any PDF viewer. Lines line up from shape to shape
// (they sit on one grid across the page), and stay level as seen on rotated pages.
export const FILL_PATTERNS = [
  ['solid', 'Solid'], ['diag', 'Diagonal'], ['bdiag', 'Back diagonal'], ['cross', 'Crosshatch'],
  ['horiz', 'Horizontal'], ['vert', 'Vertical'], ['grid', 'Grid'], ['dots', 'Dots'],
];
const HATCH_ANGLES = { diag: [45], bdiag: [-45], cross: [45, -45], horiz: [0], vert: [90], grid: [0, 90], dots: [0] };
// A pattern's id when it draws a hatch (a built-in one, or one whose tile is there), else null.
export const hatchId = (pat, spec) => (pat && (HATCH_ANGLES[pat] || (String(pat).startsWith('h:') && cleanSpec(spec))) ? pat : null);
const hatchOf = (it) => hatchId(it.fillPattern, it.hatchSpec);
// The hatch keys of a filled path primitive.
const hatchPrim = (pat, spec) => (hatchId(pat, spec) ? { hatch: pat, ...(HATCH_ANGLES[pat] ? {} : { hatchSpec: spec }) } : {});
export { HATCH_GAP };

// The outline as polygons (curves flattened).
function flattenCmds(cmds) {
  const rings = [];
  let cur = null;
  let last = null;
  for (const [op, ...pts] of cmds) {
    if (op === 'M') { cur = [pts[0]]; rings.push(cur); last = pts[0]; }
    else if (op === 'L') { cur?.push(pts[0]); last = pts[0]; }
    else if (op === 'C' && cur) {
      const [a, b, c] = pts;
      for (let i = 1; i <= 10; i++) {
        const t = i / 10;
        const u = 1 - t;
        cur.push([u * u * u * last[0] + 3 * u * u * t * a[0] + 3 * u * t * t * b[0] + t * t * t * c[0],
          u * u * u * last[1] + 3 * u * u * t * a[1] + 3 * u * t * t * b[1] + t * t * t * c[1]]);
      }
      last = c;
    }
  }
  return rings.filter((r) => r.length > 2);
}

// Lines across the shape at `deg` (as seen on the page), `gap` apart, inside it (even-odd, so
// cut-outs stay clear). Returns [[a, b], ...] in PDF points.
function hatchSegments(rings, deg, gap) {
  const t = (deg * Math.PI) / 180;
  const c = Math.cos(t);
  const s = Math.sin(t);
  const to = ([x, y]) => [x * c + y * s, -x * s + y * c]; // into the hatch's frame (lines run along x)
  const back = ([u, v]) => [u * c - v * s, u * s + v * c];
  const R = rings.map((r) => r.map(to));
  const vs = R.flat().map((p) => p[1]);
  const out = [];
  for (let v = Math.ceil(Math.min(...vs) / gap) * gap; v <= Math.max(...vs); v += gap) {
    const xs = [];
    for (const r of R) {
      for (let i = 0; i < r.length; i++) {
        const a = r[i];
        const b = r[(i + 1) % r.length];
        if ((a[1] <= v) !== (b[1] <= v)) xs.push(a[0] + ((v - a[1]) / (b[1] - a[1])) * (b[0] - a[0]));
      }
    }
    xs.sort((a, b) => a - b);
    for (let i = 0; i + 1 < xs.length; i += 2) if (xs[i + 1] - xs[i] > 0.01) out.push([back([xs[i], v]), back([xs[i + 1], v])]);
  }
  return out;
}

// Replaces each hatched path's fill with its pattern: the lines first, then the outline unfilled
// (still clickable inside). rot: the page's rotation, so the pattern is level as shown.
export function expandHatches(P, rot = 0) {
  if (!P.some((p) => p.hatch)) return P;
  const out = [];
  for (const p of P) {
    if (!p.hatch || !p.fill) { out.push(p); continue; }
    const rings = flattenCmds(p.cmds);
    const gap = p.hatchGap || HATCH_GAP;
    if (!HATCH_ANGLES[p.hatch]) {
      // A tile of its own: its lines, and its dots (small, and large ones twice as wide), at the
      // size the primitive asks for (a legend's sample is smaller).
      const op = p.fillOpacity ?? 1;
      const look = { ...(op < 1 ? { strokeOpacity: op } : {}), ...(p.blend ? { blend: p.blend } : {}) };
      const h = hatchPieces(rings, p.hatchSpec, rot, gap / HATCH_GAP);
      if (h.lines.length) out.push({ k: 'path', cmds: h.lines.flatMap(([a, b]) => [['M', a], ['L', b]]), stroke: p.fill, width: h.lineWidth, ...look });
      for (const big of [false, true]) {
        const ds = h.dots.filter((d) => d[1] === big);
        if (ds.length) out.push({ k: 'path', cmds: ds.flatMap(([q]) => [['M', q], ['L', [q[0] + 0.01, q[1]]]]), stroke: p.fill, width: h.dotWidth * (big ? 2 : 1), cap: 'round', ...look });
      }
      const { hatch, hatchGap, hatchSpec, fill, fillOpacity, ...rest } = p;
      out.push({ ...rest, hitFill: true });
      continue;
    }
    const cmds = [];
    if (p.hatch === 'dots') {
      for (const [a, b] of hatchSegments(rings, -rot, gap)) {
        const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
        const d = [(b[0] - a[0]) / len, (b[1] - a[1]) / len];
        for (let k = gap / 2; k < len; k += gap) { const q = [a[0] + d[0] * k, a[1] + d[1] * k]; cmds.push(['M', q], ['L', [q[0] + d[0] * 0.01, q[1] + d[1] * 0.01]]); }
      }
    } else {
      for (const deg of HATCH_ANGLES[p.hatch]) for (const [a, b] of hatchSegments(rings, deg - rot, gap)) cmds.push(['M', a], ['L', b]);
    }
    const op = p.fillOpacity ?? 1;
    if (cmds.length) out.push({ k: 'path', cmds, stroke: p.fill, width: p.hatch === 'dots' ? Math.max(1.2, gap / 4) : Math.max(0.5, gap / 12), cap: p.hatch === 'dots' ? 'round' : null, ...(op < 1 ? { strokeOpacity: op } : {}), ...(p.blend ? { blend: p.blend } : {}) });
    const { hatch, hatchGap, hatchSpec, fill, fillOpacity, ...rest } = p;
    out.push({ ...rest, hitFill: true });
  }
  return out;
}

// ---------- per-type primitives ----------

// Text box and callout outlines: a rectangle, or a shape drawn inside the box (CAD-style tags and
// bubbles). Each shape's text sits in the largest box that fits inside it, given as fractions of the
// box from its top-left as the page is shown: [left, top, right, bottom].
export const BOX_SHAPES = [['rect', 'Rectangle'], ['rounded', 'Rounded rectangle'], ['ellipse', 'Circle / oval'], ['diamond', 'Diamond'], ['triangle', 'Triangle'], ['hexagon', 'Hexagon'], ['octagon', 'Octagon'], ['detail', 'Detail bubble (two lines: number over sheet)'],
  ['bbcircle', 'Circle around the text (Bluebeam)'], ['bbtriangle', 'Triangle around the text (Bluebeam)'], ['bbhexagon', 'Hexagon around the text (Bluebeam)']];
// Bluebeam's own (its Shape setting): the box is the text's, with the shape drawn round it, as wide as
// the box needs (measured in Revu 21): a circle through its corners, an even triangle point up, an even
// hexagon. Saved as /Shape, so Bluebeam draws and edits them alike.
export const BLUEBEAM_SHAPES = { bbcircle: 'Circle', bbtriangle: 'Triangle', bbhexagon: 'Hexagon' };
// Its outline in points from the box's top-left (x right, y down): the box w by h, to its border's middle.
function outlineRound(shape, w0, h0, line) {
  const [w, h] = [w0 + line, h0 + line]; // (Bluebeam measures from the border's outside)
  const [cx, cy] = [w0 / 2, h0 / 2];
  if (shape === 'bbcircle') {
    const R = Math.hypot(w, h) / 2;
    return Array.from({ length: 72 }, (_, i) => { const a = (i / 72) * 2 * Math.PI; return [cx + R * Math.cos(a), cy + R * Math.sin(a)]; });
  }
  if (shape === 'bbtriangle') {
    const side = (4 * w) / 3 + (2 * h) / Math.sqrt(3);
    const base = cy + h / 2 + w / (2 * Math.sqrt(3));
    return [[cx, base - (side * Math.sqrt(3)) / 2], [cx + side / 2, base], [cx - side / 2, base]];
  }
  const R = (w + h / Math.sqrt(3)) / 2;
  return Array.from({ length: 6 }, (_, i) => { const a = (i * Math.PI) / 3; return [cx + R * Math.cos(a), cy + R * Math.sin(a)]; });
}
const BOX_INNER = { ellipse: [0.146, 0.146, 0.854, 0.854], diamond: [0.25, 0.25, 0.75, 0.75], triangle: [0.25, 0.5, 0.75, 0.97], hexagon: [0.2, 0.08, 0.8, 0.92], octagon: [0.1, 0.12, 0.9, 0.88], detail: [0.15, 0.15, 0.85, 0.85] };
const boxShapeOf = (it) => (it.type === 'text' || it.type === 'callout') && it.boxShape && it.boxShape !== 'rect' && !it.typewriter ? it.boxShape : null;
// The outline in box fractions (x right, y down), closed.
function boxOutline(shape, w, h) {
  switch (shape) {
    case 'ellipse': case 'detail': return Array.from({ length: 72 }, (_, i) => { const a = (i / 72) * 2 * Math.PI; return [0.5 + 0.5 * Math.cos(a), 0.5 + 0.5 * Math.sin(a)]; });
    case 'diamond': return [[0.5, 0], [1, 0.5], [0.5, 1], [0, 0.5]];
    case 'triangle': return [[0.5, 0], [1, 1], [0, 1]];
    case 'hexagon': return [[0, 0.5], [0.25, 0], [0.75, 0], [1, 0.5], [0.75, 1], [0.25, 1]];
    case 'octagon': { const a = 0.29; return [[a, 0], [1 - a, 0], [1, a], [1, 1 - a], [1 - a, 1], [a, 1], [0, 1 - a], [0, a]]; }
    case 'rounded': { // corners a fifth of the shorter side
      const r = Math.min(w, h) * 0.2;
      const rx = r / (w || 1);
      const ry = r / (h || 1);
      const out = [];
      for (const [cx, cy, a0] of [[1 - rx, ry, -90], [1 - rx, 1 - ry, 0], [rx, 1 - ry, 90], [rx, ry, 180]]) {
        for (let k = 0; k <= 8; k++) { const a = ((a0 + (k / 8) * 90) * Math.PI) / 180; out.push([cx + rx * Math.cos(a), cy + ry * Math.sin(a)]); }
      }
      return out;
    }
    default: return [[0, 0], [1, 0], [1, 1], [0, 1]];
  }
}
// The box's outline in page points (for drawing, and for where leaders meet it).
export function textBoxOutline(it, rot) {
  const f = frame(it.rect, rot);
  const M = frameMatrix(f.o, rot);
  if (BLUEBEAM_SHAPES[boxShapeOf(it)]) return outlineRound(boxShapeOf(it), f.w, f.h, it.noBox || it.lineStyle === 'none' ? 0 : it.width || 0).map(([x, y]) => applyM(M, [x, -y]));
  return boxOutline(boxShapeOf(it) || 'rect', f.w, f.h).map(([x, y]) => applyM(M, [x * f.w, -y * f.h]));
}
// Share of the box's height the text gets (1 for a rectangle): a shaped box grows by 1/this.
export const textBoxHeightShare = (it) => { const r = BOX_INNER[boxShapeOf(it)]; return r ? r[3] - r[1] : 1; };

export function textBoxGeometry(it, rot) {
  let f = frame(it.rect, rot);
  const inner = BOX_INNER[boxShapeOf(it)];
  if (inner) { // the text's own box, inside the shape
    const M0 = frameMatrix(f.o, rot);
    f = { o: applyM(M0, [inner[0] * f.w, -inner[1] * f.h]), w: (inner[2] - inner[0]) * f.w, h: (inner[3] - inner[1]) * f.h };
  }
  const fs = it.fontSize;
  const runs = textRuns(it);
  const pad = padOf(it);
  const maxW = Math.max(f.w - 2 * pad, fs);
  const fam = textFont(it);
  const rich = runs.length > 1 ? wrapRuns(runs, maxW, fs, fam) : null;
  const lines = rich ? rich.map((ps) => ps.map((p) => p.t).join('')) : wrapText(it.text || '', maxW, fs, !!it.bold, fam, !!it.italic);
  // (Bluebeam gives the last line just the size of its letters: its boxes are that much shorter)
  const textH = (it.lh > 0 ? (Math.max(lines.length, 1) - 1) * it.lh + 1 : Math.max(lines.length, 1) * LH) * fs + 2 * pad;
  return { f, lines, rich, textH, M: frameMatrix(f.o, rot) };
}

// How far down its box a text box's words start, by its top / middle / bottom.
function textDrop(it, g) {
  // (Bluebeam centres text a little lower)
  const free = Math.max(0, g.f.h - g.textH + (it.lh > 0 && it.vAlign === 'middle' ? 0.154 * it.fontSize : 0));
  return it.vAlign === 'middle' ? free / 2 : it.vAlign === 'bottom' ? free : 0;
}

// The shape of a text box or callout only PlanMark has (circle, diamond, detail bubble…: the shape inside
// the box), or null. No other app knows these: one redrawing such a text box draws a rectangle.
export const ownBoxShape = (it) => { const s = boxShapeOf(it); return s && it.rect && !BLUEBEAM_SHAPES[s] ? s : null; };

// Such a text box as markups every app knows, each drawn where the text box draws it: its outline (an
// ellipse or a polygon; null when it has neither a line nor a fill), a detail bubble's line across, and
// its words, a text box with no border of its own (a detail bubble's two: the first line, then the rest).
// Its leaders are textBoxLeaderLines, as ever. { outline, divider, words: [text box, …] }
export function boxShapePieces(it, rot) {
  const shape = ownBoxShape(it);
  if (!shape) return null;
  const a = ((it.angle || 0) * Math.PI) / 180;
  const c = [(it.rect[0] + it.rect[2]) / 2, (it.rect[1] + it.rect[3]) / 2];
  const turn = ([x, y]) => (it.angle ? [c[0] + (x - c[0]) * Math.cos(a) - (y - c[1]) * Math.sin(a), c[1] + (x - c[0]) * Math.sin(a) + (y - c[1]) * Math.cos(a)] : [x, y]);
  const up = { ...it, angle: 0 };
  const angle = it.angle ? { angle: it.angle } : {};
  const pick = (keys) => Object.fromEntries(keys.filter((k) => it[k] !== undefined).map((k) => [k, it[k]]));
  const common = { ...pick(['page', 'layer', 'layerKey', 'author', 'created', 'modified', 'hidden', 'locked', 'lineOpacity']), color: it.color, subject: it.subject || subjectOf(it) };
  const f = frame(it.rect, rot);
  const M = frameMatrix(f.o, rot);
  // A box given from the shape's top-left as shown, on the page: turned with the shape, about its own middle.
  const boxAt = (x, y, w, h) => {
    const [p, q] = [applyM(M, [x, -y]), applyM(M, [x + w, -(y + h)])];
    const r = [Math.min(p[0], q[0]), Math.min(p[1], q[1]), Math.max(p[0], q[0]), Math.max(p[1], q[1])];
    const m = [(r[0] + r[2]) / 2, (r[1] + r[3]) / 2];
    const t = turn(m);
    return it.angle ? [r[0] + t[0] - m[0], r[1] + t[1] - m[1], r[2] + t[0] - m[0], r[3] + t[1] - m[1]] : r;
  };
  const dash = textBoxDash(it);
  const line = dash ? { lineStyle: 'dashed', lineDash: dash.dash } : { lineStyle: 'solid' };
  const border = it.width > 0 && !it.noBox;
  const outline = !border && !(it.fill && (it.fillOpacity ?? 1) > 0) ? null : {
    ...common, ...(shape === 'ellipse' || shape === 'detail' ? { type: 'ellipse', rect: [...it.rect], ...angle } : { type: 'polygon', pts: textBoxOutline(up, rot).map(turn) }),
    width: it.width || 0, ...(border ? line : { lineStyle: 'none' }), ...pick(['fill', 'fillOpacity', 'fillPattern', 'hatchSpec', 'blend']),
    fillApart: true, // (a see-through fill under a solid line, as a text box's is)
  };
  // (id: the first goes by the text box's own, as it carries its data in a PDF)
  const { boxShape, leaders, firstLeader, joins, boxH, fill, fillPattern, hatchSpec, blend, lineStyle, linePattern, lineDash, lineScale, dash: _d, ...plain } = it;
  const words = { ...plain, type: 'text', noBox: true, fill: null, leaders: [], subject: common.subject };
  if (shape !== 'detail') {
    // (their box is just as tall as they are, where they're drawn, not middled in a taller one: Foxit
    // throws words down the page when it moves a box that says they're in its middle or at its bottom)
    const [l, t, r] = BOX_INNER[shape] || [0, 0, 1];
    const g = textBoxGeometry(it, rot);
    const { vAlign, ...top } = words;
    return { outline, divider: null, words: [{ ...top, rect: boxAt(l * f.w, t * f.h + textDrop(it, g), (r - l) * f.w, g.textH) }] };
  }
  const { rich, underline, vAlign, lh, comment, ...one } = words;
  const [top, ...rest] = String(it.text || '').split('\n');
  const pad = padOf(it);
  const w = (s) => Math.max(f.w, widthIn(textFont(it))(s, it.fontSize, !!it.bold, !!it.italic) + 2 * pad + 2);
  const at = (part, text, y) => ({ ...one, part, text, textAlign: 'center', rect: boxAt((f.w - w(text)) / 2, y * f.h + (0.35 - BASE) * it.fontSize - pad, w(text), LH * it.fontSize + 2 * pad) });
  const both = [at('top', top || '', 0.27), at('bottom', rest.join(' ').trim(), 0.73)].filter((x, i, all) => x.text || (!i && !all[1].text));
  if (comment) both[0].comment = comment;
  if (both[1]) both[1].id = `${it.id}-words2`;
  return {
    outline,
    divider: { ...common, type: 'line', width: Math.max(it.width || 0, 0.5), lineStyle: 'solid', pts: [applyM(M, [0, -f.h / 2]), applyM(M, [f.w, -f.h / 2])].map(turn) },
    words: both,
  };
}

// `env`: { rot, items } — items are needed to look up scales for measurement labels.
export function primitives(it, env) {
  const P = shapePrimitives(it, env);
  // Highlight (it.blend): the shape multiplies with the page like a highlighter, so the drawing
  // underneath stays readable through it. Text drawn with it (labels) stays normal.
  if (it.blend) for (const p of P) if (p.k === 'path') p.blend = 'multiply';
  // An AI markup it wasn't sure of: dashed, until it's kept.
  if (it.unsure) for (const p of P) if (p.k === 'path' && p.stroke && !p.dash) { const w = Math.max(1, p.width || 1); p.dash = [5 * w + 2, 3 * w + 2]; p.pattern = null; }
  return P;
}

function shapePrimitives(it, env) {
  const { rot } = env;
  const P = [];
  switch (it.type) {
    case 'line':
    case 'polyline':
      if (it.freehand) { P.push({ k: 'path', cmds: polyCmds(it.pts, false), ...strokeOf(it, { dash: null, cap: 'round' }) }); break; }
      // fall through
    case 'arrow':
      P.push(...endedLine(it, it.pts, it.startEnd || 'none', it.endEnd || (it.type === 'arrow' ? 'closed' : 'none')));
      break;
    case 'rect':
      P.push({ k: 'path', cmds: turnCmds(polyCmds(rectCorners(it.rect), true), it), ...strokeOf(it), ...fillOf(it) });
      break;
    case 'ellipse':
      P.push({ k: 'path', cmds: turnCmds(ellipseCmds(it.rect), it), ...strokeOf(it), ...fillOf(it) });
      break;
    case 'field': case 'ftext': case 'fcheck': case 'fradio': case 'fdrop': // form field outline (the PDF draws its own)
      P.push({ k: 'path', cmds: polyCmds(rectCorners(it.rect), true), stroke: '#6b7480', width: 0.75, dash: [2, 1.5], fill: '#dbe7ff', fillOpacity: 0.35, hitFill: true });
      break;
    case 'sign': // where a signature will go, while dragging
      P.push({ k: 'path', cmds: polyCmds(rectCorners(it.rect), true), stroke: '#1c62b9', width: 1.5, dash: [6, 4], fill: '#1c62b9', fillOpacity: 0.06 });
      break;
    case 'symsearch':
      P.push({ k: 'path', cmds: polyCmds(rectCorners(it.rect), true), stroke: '#e8590c', width: 1.5, dash: [4, 3], fill: '#e8590c', fillOpacity: 0.06 });
      break;
    case 'snapshot': case 'snapcontent': case 'cutcontent': case 'erasecontent':
      P.push({ k: 'path', cmds: it.pts ? polyCmds(it.pts, it.pts.length > 2) : polyCmds(rectCorners(it.rect), true), stroke: it.type === 'erasecontent' || it.type === 'cutcontent' ? '#e03131' : '#1c7ed6', width: 1.5, dash: [6, 4], fill: '#1c7ed6', fillOpacity: 0.05 });
      break;
    case 'note': { // a sticky note: a folded paper icon (its text is in the note)
      if (it.art?.parts?.length) { P.push(...noteArt(it)); break; }
      const [x0, y0, x1, y1] = [Math.min(it.rect[0], it.rect[2]), Math.min(it.rect[1], it.rect[3]), Math.max(it.rect[0], it.rect[2]), Math.max(it.rect[1], it.rect[3])];
      const w = x1 - x0;
      const h = y1 - y0;
      const f = w * 0.28; // folded corner
      P.push({ k: 'path', cmds: [['M', [x0, y0]], ['L', [x1, y0]], ['L', [x1, y1 - f]], ['L', [x1 - f, y1]], ['L', [x0, y1]], ['Z']], stroke: '#8a6d00', width: 0.8, fill: it.color || '#ffd43b', fillOpacity: 1 });
      P.push({ k: 'path', cmds: [['M', [x1 - f, y1]], ['L', [x1 - f, y1 - f]], ['L', [x1, y1 - f]]], stroke: '#8a6d00', width: 0.8 });
      for (const t of [0.62, 0.45, 0.28]) P.push({ k: 'path', cmds: [['M', [x0 + w * 0.18, y0 + h * t]], ['L', [x1 - w * 0.18, y0 + h * t]]], stroke: '#8a6d00', width: 0.8 });
      break;
    }
    case 'flag': { // a sticky page flag (like the paper ones): a colored tab whose pointed end marks the spot
      if (isPin(it)) { P.push(...pinPrims(it)); break; }
      const [x0, y0, x1, y1] = it.rect;
      const h = y1 - y0;
      const ym = (y0 + y1) / 2;
      const tip = h * 0.45;
      const glue = (x1 - x0) * 0.24; // the clear, sticky end
      const xg = x1 - glue;
      const col = it.color || '#ff6b6b';
      P.push({ k: 'path', cmds: turnCmds([['M', [x0 + 0.8, ym - 0.8]], ['L', [x0 + tip + 0.8, y0 - 0.8]], ['L', [x1 + 0.8, y0 - 0.8]], ['L', [x1 + 0.8, y1 - 0.8]], ['L', [x0 + tip + 0.8, y1 - 0.8]], ['Z']], it), fill: '#000000', fillOpacity: 0.12 }); // soft shadow
      P.push({ k: 'path', cmds: turnCmds([['M', [x0, ym]], ['L', [x0 + tip, y0]], ['L', [xg, y0]], ['L', [xg, y1]], ['L', [x0 + tip, y1]], ['Z']], it), fill: col, fillOpacity: 0.88, stroke: '#00000040', width: 0.4, hitFill: true });
      P.push({ k: 'path', cmds: turnCmds([['M', [xg, y0]], ['L', [x1, y0]], ['L', [x1, y1]], ['L', [xg, y1]], ['Z']], it), fill: col, fillOpacity: 0.28, stroke: '#00000030', width: 0.4, hitFill: true });
      const note = (it.text || '').split('\n')[0].trim();
      if (note && !rot) {
        const fs = Math.min(h * 0.5, 9);
        const room = xg - (x0 + tip) - 2;
        let t = note;
        while (t.length > 1 && textWidth(t, fs) > room) t = t.slice(0, -1);
        if (t !== note) t = `${t.slice(0, -1)}…`;
        const a = ((it.angle || 0) * Math.PI) / 180;
        const o = turnPoint(it, [x0 + tip + 1, ym - fs * 0.35]);
        P.push({ k: 'text', M: [Math.cos(a), Math.sin(a), -Math.sin(a), Math.cos(a), o[0], o[1]], fs, color: '#1d1d1d', lines: [{ u: 0, v: 0, s: t }], bg: null });
      }
      break;
    }
    case 'zoombox': // the Zoom tool's box while dragging
      P.push({ k: 'path', cmds: polyCmds(rectCorners(it.rect), true), stroke: '#1c62b9', width: 1, dash: [4, 3], fill: '#1c62b9', fillOpacity: 0.06 });
      break;
    case 'crop': // the crop tool's box (or outline) while drawing
      P.push({ k: 'path', cmds: it.pts ? polyCmds(it.pts, it.pts.length > 2) : polyCmds(rectCorners(it.rect), true), stroke: '#7048e8', width: 1.5, dash: [6, 4], fill: '#7048e8', fillOpacity: 0.06 });
      break;
    case 'link':
      P.push(...linkPrims(it, rot, env.screen));
      break;
    case 'cloud':
      P.push({ k: 'path', cmds: cloudCmds(it.pts, cloudSizeOf(it)), ...strokeOf(it), ...fillOf(it) });
      break;
    case 'polygon':
      P.push({ k: 'path', cmds: bentCmds(it.pts, it.bend, true), ...strokeOf(it), ...fillOf(it), hitFill: !!it.fill });
      break;
    case 'measure': {
      // A length: its line with end marks (it.ends: tick, slash, arrow, dot or none; it.tickSize), and,
      // dragged off to one side (it.off, PDF points across the line, like a dimension), witness lines
      // from the measured points out to it.
      const [A, B] = it.pts;
      const dx = B[0] - A[0];
      const dy = B[1] - A[1];
      const L = Math.hypot(dx, dy) || 1;
      const u = [dx / L, dy / L];
      const n = [-u[1], u[0]];
      const off = +it.off || 0;
      const sg = off < 0 ? -1 : 1;
      const p1 = off ? [A[0] + n[0] * off, A[1] + n[1] * off] : A;
      const p2 = off ? [B[0] + n[0] * off, B[1] + n[1] * off] : B;
      if (off || it.offExt > 0) { // (Bluebeam's run past the line even where it isn't offset)
        // (from the measured point to 3 points past the line, or as the other app's length has them:
        // /LLO, a gap at the point, and /LLE)
        const gap = Number.isFinite(it.offGap) ? Math.max(0, it.offGap) : 0;
        const ext = Math.max(Number.isFinite(it.offExt) ? it.offExt : 3, measureEnds(it).includes('slash') ? 7.2 : 0); // (clear of the slashes, whatever the width)
        const wit = (q, p) => [['M', [q[0] + n[0] * sg * gap, q[1] + n[1] * sg * gap]], ['L', [p[0] + n[0] * sg * ext, p[1] + n[1] * sg * ext]]];
        // (Bluebeam's are as heavy as the line)
        P.push({ k: 'path', cmds: [...wit(A, p1), ...wit(B, p2)], stroke: it.color, width: it.width ?? 1 });
      }
      if (it.cal) {
        const mid = [(p1[0] + p2[0]) / 2, (p1[1] + p2[1]) / 2];
        P.push(...lengthPrims({ ...it, hideLabel: true }, p1, p2, [n[0] * sg, n[1] * sg], '', rot), ...mlabel(it, mid, 'Calibration line', rot, it.color, { dv: 7 }));
      } else P.push(...lengthPrims(it, p1, p2, [n[0] * sg, n[1] * sg], measureInfo(env.items, it).label, rot));
      break;
    }
    case 'dim': { // dimension: witness lines out to a dimension line with arrows, and its length
      const [A, B] = it.pts;
      const C = it.pts[2] || B;
      const g = dimGeom(A, B, C);
      const w = it.width || 0.75;
      const n = [g.n[0] * g.s, g.n[1] * g.s];
      const ext = it.offExt ?? 4; // (how far the witness lines run past the dimension line)
      if (Math.abs(g.d) > 2) P.push({ k: 'path', cmds: [[A, g.a2], [B, g.b2]].flatMap(([p0, p1]) => [['M', p0], ['L', [p1[0] + n[0] * ext, p1[1] + n[1] * ext]]]), stroke: it.color, width: w });
      // (drawn as a length with arrows is, which is what Bluebeam has it as)
      const as = { id: it.id, type: 'dim', color: it.color, width: w, endSize: it.endSize, ends: 'arrow', lblSize: it.lblSize, textColor: it.textColor };
      if (Math.hypot(g.b2[0] - g.a2[0], g.b2[1] - g.a2[1]) > 1) P.push(...lengthPrims(as, g.a2, g.b2, n, it.text || measureInfo(env.items, it).label, rot));
      else P.push({ k: 'path', cmds: [['M', g.a2], ['L', g.b2]], stroke: it.color, width: w });
      break;
    }
    case 'grade': {
      const [p1, p2] = it.pts;
      const dx = p2[0] - p1[0];
      const dy = p2[1] - p1[1];
      const L = Math.hypot(dx, dy) || 1;
      const t = [(-dy / L) * 4, (dx / L) * 4];
      const tick = (p) => [['M', [p[0] + t[0], p[1] + t[1]]], ['L', [p[0] - t[0], p[1] - t[1]]]];
      P.push({ k: 'path', cmds: [['M', p1], ['L', p2], ...tick(p1), ...tick(p2)], ...strokeOf(it) });
      const info = measureInfo(env.items, it);
      P.push(...mlabel(it, [(p1[0] + p2[0]) / 2, (p1[1] + p2[1]) / 2], info.label, rot, it.color, { dv: 7 }));
      for (const e of info.ends || []) P.push(label(e.p, e.text, rot, it.textColor || it.color, { dv: -9 }));
      break;
    }
    case 'area':
    case 'volume':
      P.push({ k: 'path', cmds: polygonWithHoles(it.pts, it.cutouts, it.bend), ...strokeOf(it), ...fillOf(it) });
      if (it.pts.length > 2) {
        // (at the average of its corners, as Bluebeam has it)
        // (a curved side's points along it count too: they are the corners Bluebeam has)
        const q = hasBends(it) ? bentPoints(it.pts, it.bend, true, FINE_ARC * 4) : it.pts;
        const c = [0, 1].map((k) => q.reduce((t, p) => t + p[k], 0) / q.length);
        P.push(...revuWords(it, c, revuNumber(((m) => m.said || m.label)(measureInfo(env.items, it))), rot, { v: -labelSizeOf(it) / 2 }));
      }
      break;
    case 'cutout': // only exists while drawing a cutout
      P.push({ k: 'path', cmds: polyCmds(it.pts, true), stroke: it.color, width: 1, dash: [4, 3] });
      break;
    case 'polylength':
      if (!it.alignment && it.pts.length > 1) {
        // Each part's length in a gap in it (it.segLabels), and the total along the last part, above it.
        const fs = labelSizeOf(it);
        const pts = bentPoints(it.pts, it.bend);
        const parts = it.segLabels && !it.hideLabel ? segmentLabels(env.items, it) : [];
        const v = -0.389 * fs;
        const bent = hasBends(it);
        const cmds = parts.length && !bent
          ? parts.flatMap((g) => brokenLine(g.pts[0], g.pts[g.pts.length - 1], textWidth(g.label, fs), it.segLevel || it.lblLevel ? { rot, v, fs } : null, 0))
          : bentCmds(it.pts, it.bend, false);
        P.push({ k: 'path', cmds, ...strokeOf(it) });
        for (const g of parts) P.push(...revuWords(it, pathMidpoint(g.pts), g.label, rot, { dir: it.segLevel ? null : pathMidDir(g.pts), v, part: true }));
        const last = [pts[pts.length - 2], pts[pts.length - 1]];
        // (a name goes over it, the two clear of the line, or half a line higher over a part's length)
        const more = revuMore(it) * (parts.length ? 2 : 1);
        P.push(...revuWords(it, pathMidpoint(last), measureInfo(env.items, it).label, rot, { dir: pathMidDir(last), v: (it.width ?? 1) / 2 + (parts.length ? fs / 2 : 0) + more }));
        break;
      }
      P.push({ k: 'path', cmds: bentCmds(it.pts, it.bend, false), ...strokeOf(it) });
      // A stationing reference line: labeled with its name, not a length.
      if (it.pts.length > 1) P.push(...mlabel(it, pathMidpoint(bentPoints(it.pts, it.bend)), it.alignment.name || 'Centerline', rot, it.color, { dv: 7 }));
      break;
    case 'radius': {
      const [c, e] = it.pts;
      const r = Math.hypot(e[0] - c[0], e[1] - c[1]);
      if (!it.asDiameter && it.arcTo > 0 && it.arcTo < 359) { // (Bluebeam's: only as far round as its third point, and back to the middle)
        const a0 = Math.atan2(e[1] - c[1], e[0] - c[0]);
        P.push({ k: 'path', cmds: [['M', c], ['L', e], ...arcCmds(c, r, a0, a0 + (it.arcTo * Math.PI) / 180).slice(1), ['Z']], ...strokeOf(it) });
      } else {
        // (a diameter is measured to the outside of its circle's line, and its own line is level)
        const q = it.asDiameter ? Math.max(r / 2, r - (it.width ?? 1) / 2) : r;
        P.push({ k: 'path', cmds: ellipseCmds([c[0] - q, c[1] - q, c[0] + q, c[1] + q]), ...strokeOf(it) });
      }
      const { U: lv } = axes(rot);
      const across = it.asDiameter ? [[c[0] - lv[0] * r, c[1] - lv[1] * r], [c[0] + lv[0] * r, c[1] + lv[1] * r]] : [c, e];
      P.push({ k: 'path', cmds: polyCmds(across, false), ...strokeOf(it, { dash: null }) });
      // Along the line out from the middle, on its right: under it, or over it where the words are turned
      // round. Where the pie's other side is nearer level they are along that one, on its left.
      let out = [e[0] - c[0], e[1] - c[1]];
      let side = -1;
      if (!it.asDiameter && it.arcTo > 0 && it.arcTo < 359) {
        const t = Math.atan2(out[1], out[0]) + (it.arcTo * Math.PI) / 180;
        const other = [r * Math.cos(t), r * Math.sin(t)];
        const { U } = axes(rot);
        const level = (d) => Math.abs(d[0] * U[0] + d[1] * U[1]);
        if (level(other) > level(out) + 1e-6 * r) { out = other; side = 1; }
      }
      const at = it.asDiameter ? c : [c[0] + out[0] / 2, c[1] + out[1] / 2];
      const M = revuAlong(at, out, rot);
      const clear = 1 + (it.width ?? 1) / 2 + revuMore(it);
      const over = it.asDiameter || side * (M[0] * out[0] + M[1] * out[1]) > 0;
      const v = over ? clear : -labelSizeOf(it) - clear;
      if (r > 0) P.push(...revuWords(it, at, measureInfo(env.items, it).label.replace(/^[RØ] /, ''), rot, { dir: it.asDiameter ? null : out, v }));
      break;
    }
    case 'angle': {
      const [a, v, b] = it.pts;
      P.push({ k: 'path', cmds: polyCmds(it.pts, false), ...strokeOf(it) });
      if (!b) break; // still placing points
      const legs = Math.min(Math.hypot(a[0] - v[0], a[1] - v[1]), Math.hypot(b[0] - v[0], b[1] - v[1]));
      const r = legs / 3;
      const t1 = Math.atan2(a[1] - v[1], a[0] - v[0]);
      let t2 = Math.atan2(b[1] - v[1], b[0] - v[0]);
      if (t2 - t1 > Math.PI) t2 -= 2 * Math.PI;
      if (t1 - t2 > Math.PI) t2 += 2 * Math.PI;
      P.push({ k: 'path', cmds: arcCmds(v, r, t1, t2), ...strokeOf(it, { dash: null }) });
      const mid = (t1 + t2) / 2;
      // Its words just past the arc's middle (a seventh of its radius on), to the side the angle opens:
      // beside that point, or over or under it when the angle opens more up or down than sideways.
      const s = revuNumber(measureInfo(env.items, it).label).replace(/\s+/g, '');
      const { U, V } = axes(rot);
      const [x, y] = [Math.cos(mid) * U[0] + Math.sin(mid) * U[1], Math.cos(mid) * V[0] + Math.sin(mid) * V[1]];
      const fs = labelSizeOf(it);
      const over = Math.abs(y) > Math.abs(x) + (x > 0 ? -1e-6 : 1e-6);
      const name = revuMore(it) > 0; // (a name over it: two lines, clear of the arc the same way)
      const dx = over ? 0 : (Math.sign(x) * revuWidth(it, s)) / 2;
      const at = [v[0] + (Math.cos(mid) * r * 8) / 7 + U[0] * dx, v[1] + (Math.sin(mid) * r * 8) / 7 + U[1] * dx];
      P.push(...revuWords(it, at, s, rot, { v: fs * ((over ? Math.sign(y) * (name ? 1.187 : 0.578) : 0) - (name ? 0.3875 : 0.4225)) }));
      break;
    }
    case 'count': {
      const r = it.size || 5;
      // Each marker shows its number, always carrying on from the counts with the same subject on
      // earlier pages (page 2 starts at 4 if page 1 has 3). it.numbered === false hides the numbers.
      const all = env.items?.length ? env.items : [it];
      const n0 = it.numbered !== false ? countIndex(all, subjectOf, env.countShown).start.get(it.id) || 0 : 0;
      // env.part 'marker:N' draws just marker N (saved to a PDF, each marker is its own count item, as
      // Bluebeam keeps them); marker 0 also carries the name, if it's shown.
      const only = /^marker:(\d+)$/.exec(env.part || '');
      const one = only ? +only[1] : -1;
      it.pts.forEach((p, i) => {
        if (one >= 0 && i !== one) return;
        // (another app's marker shape, e.g. Bluebeam's check mark: its outline around the point, filled;
        // else PlanMark's dot)
        if (it.marker?.length > 2) P.push({ k: 'path', cmds: polyCmds(it.marker.map(([dx, dy]) => [p[0] + dx * markerScale(it), p[1] + dy * markerScale(it)]), true), fill: it.color, fillOpacity: 1 });
        else P.push({ k: 'path', cmds: ellipseCmds([p[0] - r, p[1] - r, p[0] + r, p[1] + r]), stroke: '#ffffff', width: 1, fill: it.color, fillOpacity: 0.9 });
        if (it.numbered !== false) {
          const s = String(n0 + i + 1);
          const fs = Math.max(7.5, r * 1.5);
          P.push(label(applyM(frameMatrix(p, rot), [r + 1 + textWidth(s, fs) / 2, -r - fs * 0.9]), s, rot, it.textColor || it.color, { fs }));
        }
      });
      // Just the running numbers by default (owner: no total on the page). Details › "Show the name
      // beside the first marker" (it.showName) puts the count's name by the first marker of that name
      // on the page (each marker is a markup of its own: only that one carries it); View › Count
      // Labels off hides those names on screen.
      const grp = countIndex(all, undefined, env.countShown).onPage(it.name || 'Count', it.page);
      // (it.showName is set on every marker of the count at once, so the name moves to the next one
      // that shows if the first is hidden)
      if (it.showName && it.pts.length && (!grp || grp.lead === it.id) && one <= 0 && !(countLabelsOff && env.screen)) {
        const p = it.pts[0];
        const s = it.name || 'Count';
        const at = applyM(frameMatrix(p, rot), [r + 4 + textWidth(s, LABEL_FS) / 2, r + 2]);
        P.push(label(at, s, rot, it.textColor || it.color));
      }
      break;
    }
    case 'stamp':
      P.push(...stampPrims(it, rot));
      break;
    case 'tsym':
      P.push(...tsymPrims(it, rot, env.items || []));
      break;
    case 'symbol': { // drawn upright in its box, then turned about the box's middle (it.angle)
      const sp = it.parts ? partsPrims(it, rot) : symbolPrims(it, rot);
      const a = ((it.angle || 0) * Math.PI) / 180;
      if (!a) { P.push(...sp); break; }
      const c = [(it.rect[0] + it.rect[2]) / 2, (it.rect[1] + it.rect[3]) / 2];
      const R = [Math.cos(a), Math.sin(a), -Math.sin(a), Math.cos(a), c[0] - c[0] * Math.cos(a) + c[1] * Math.sin(a), c[1] - c[0] * Math.sin(a) - c[1] * Math.cos(a)];
      for (const q of sp) {
        if (q.cmds) P.push({ ...q, cmds: q.cmds.map(([op, ...pts]) => [op, ...pts.map((pt) => applyM(R, pt))]) });
        else if (q.M) P.push({ ...q, M: mulM(R, q.M) });
        else P.push(q);
      }
      break;
    }
    case 'redact': // a redaction not applied yet: outlined, or solid while previewing
      for (const q of it.quads || []) {
        P.push(redactPreview
          ? { k: 'path', cmds: polyCmds(q, true), fill: it.color || '#000000', fillOpacity: 1, hitFill: true }
          : { k: 'path', cmds: polyCmds(q, true), stroke: '#e03131', width: 1, dash: [4, 2], fill: it.color || '#000000', fillOpacity: 0.18, hitFill: true });
      }
      break;
    case 'highlight': // highlighter: multiply blending keeps the text underneath fully readable
      for (const q of it.quads || []) {
        P.push({ k: 'path', cmds: it.roundEnds ? bowedCmds(q) : polyCmds(q, true), fill: it.color, fillOpacity: it.opacity ?? 1, blend: 'multiply', hitFill: true });
      }
      break;
    case 'underline': // text markup lines, along each run of selected text
    case 'strikeout':
    case 'replace': {
      const qs = it.quads || [];
      for (const q of qs) {
        const [bl, br, , tl] = q;
        const h = Math.hypot(tl[0] - bl[0], tl[1] - bl[1]);
        const at = it.type === 'underline' ? (it.squiggly ? 0.1 : 1 / 7) : 3 / 7; // (where Bluebeam has them, and as wide)
        const lift = (p) => [p[0] + (tl[0] - bl[0]) * at, p[1] + (tl[1] - bl[1]) * at];
        P.push({ k: 'path', cmds: polyCmds(q, true), hitFill: true });
        if (it.type === 'underline' && it.squiggly) { // a wavy underline (PDF /Squiggly, as Bluebeam and Foxit draw it)
          const a = lift(bl), b = lift(br);
          const len = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
          const u = [(b[0] - a[0]) / len, (b[1] - a[1]) / len];
          const v = [(tl[0] - bl[0]) / (h || 1), (tl[1] - bl[1]) / (h || 1)];
          const step = Math.max(1, h * 0.12), amp = Math.max(0.5, h * 0.06);
          const cmds = [['M', a]];
          const n = Math.max(1, Math.round(len / step)); // at least one zig, even under a single narrow letter
          for (let k = 1; k <= n; k++) {
            const t = len * k / n, off = k % 2 ? amp : -amp;
            cmds.push(['L', [a[0] + u[0] * t + v[0] * off, a[1] + u[1] * t + v[1] * off]]);
          }
          P.push({ k: 'path', cmds, stroke: it.color, width: Math.max(0.5, h * 0.05) });
        } else P.push({ k: 'path', cmds: [['M', lift(bl)], ['L', lift(br)]], stroke: it.color, width: Math.max(0.5, h / 16) });
      }
      if (it.type === 'replace' && qs.length) { // caret where the new text goes
        const [, br, tr] = qs[qs.length - 1];
        const up = [(tr[0] - br[0]) * 0.45, (tr[1] - br[1]) * 0.45];
        const along = [(up[1]) * 0.7, -(up[0]) * 0.7];
        P.push({ k: 'path', cmds: [['M', [br[0] - along[0] - up[0], br[1] - along[1] - up[1]]], ['L', br], ['L', [br[0] + along[0] - up[0], br[1] + along[1] - up[1]]]], stroke: it.color, width: 1 });
      }
      if (it.type === 'replace' && it.showNote) P.push(...replaceNotePrims(it));
      break;
    }
    case 'cloudplus': // revision cloud with a note box attached by a leader
      // (it.clouds holds any further clouds for the same note, each with its own leader.)
      // The clouds have their own fill (it.cloudFill...), apart from the note box's (it.fill).
      // env.part ('clouds' or 'note') draws just that part: saved to a PDF, the clouds and the note
      // are separate markups (grouped), as other apps keep a revision cloud and its callout.
      for (const c of env.part === 'note' || leaderPart(env.part) !== null ? [] : it.rect ? [it.pts || [], ...(it.clouds || [])] : [it.pts || []]) {
        if (c.length < 3) continue;
        const cmds = cloudCmds(c, cloudSizeOf(it));
        if (it.cloudFill) P.push({ k: 'path', cmds, ...cloudFillOf(it), hitFill: true });
        P.push({ k: 'path', cmds, ...strokeOf(it) });
      }
      if (env.part !== 'clouds' && it.rect && it.pts?.length > 2) P.push(...textBoxPrims(it, rot, leaderPart(env.part), env));
      break;
    case 'callout':
    case 'text':
      P.push(...textBoxPrims(it, rot, env.part === 'box' ? 'box' : leaderPart(env.part), env));
      break;
    case 'legend':
      P.push(...legendPrims(it, rot, env.items || []));
      break;
    default:
  }
  return expandLineTypes(expandHatches(P, rot), rot);
}

// A true-scale symbol (truescale.js), its real size from the scale of the viewport it's in. With no
// scale there, a small marked box says so.
// A symbol of your own (several markups saved as one in the Tool Library): it.parts are the markups as
// they were drawn, it.from maps the box they filled then ([0, w] across, [0, -h] down, as frame() does)
// to where they were, it.box = [w, h], it.fromRot the page's rotation then. Drawn again stretched into the
// symbol's box, upright as the page is shown, like a library symbol. Each part keeps its own colors
// unless the symbol is given one (it.color), which then paints all of it; it.width thickens every line.
const invM = (m) => {
  const d = m[0] * m[3] - m[1] * m[2] || 1;
  return [m[3] / d, -m[1] / d, -m[2] / d, m[0] / d, (m[2] * m[5] - m[3] * m[4]) / d, (m[1] * m[4] - m[0] * m[5]) / d];
};
// (always kept in proportion, in the middle of its box: so the parts it's saved as, each sized alike
// across and down, are just as it's drawn)
export function symbolPartsMatrix(it, rot) {
  const f = frame(it.rect, rot);
  const [bw, bh] = it.box;
  const s = Math.min(f.w / (bw || 1), f.h / (bh || 1));
  return mulM(frameMatrix(f.o, rot), mulM([s, 0, 0, s, (f.w - bw * s) / 2, -(f.h - bh * s) / 2], invM(it.from)));
}
const isWhite = (c) => /^#?f{6}$/i.test(c || '') || c === 'white';
function partsPrims(it, rot) {
  const T = symbolPartsMatrix(it, rot);
  const k = Math.sqrt(Math.abs(T[0] * T[3] - T[1] * T[2])) || 1;
  const wk = k * (it.width > 0 ? it.width : 1);
  const tint = (c) => (it.color && c && !isWhite(c) ? it.color : c);
  const f = frame(it.rect, rot);
  const M = frameMatrix(f.o, rot);
  // An invisible box behind it, so a click anywhere on the symbol picks it.
  const P = [{ k: 'path', cmds: polyCmds([[0, 0], [f.w, 0], [f.w, -f.h], [0, -f.h]].map((q) => applyM(M, q)), true), hitFill: true, fill: '#ffffff', fillOpacity: 0 }];
  for (const part of it.parts || []) {
    let q;
    try { q = shapePrimitives(part, { rot: it.fromRot || 0, items: [] }); } catch { continue; }
    for (const p of q) {
      if (p.k === 'path' && p.hitFill && !p.stroke && !(p.fill && p.fillOpacity !== 0)) continue; // (a part's own click area: the symbol's box is clicked)
      if (p.k === 'path') {
        P.push({ ...p, cmds: p.cmds.map(([op, ...pts]) => [op, ...pts.map((pt) => applyM(T, pt))]),
          ...(p.width != null ? { width: p.width * wk } : {}), ...(p.dash ? { dash: p.dash.map((n) => n * k) } : {}),
          ...(p.stroke ? { stroke: tint(p.stroke) } : {}), ...(p.fill ? { fill: tint(p.fill) } : {}), hitFill: false });
      } else if (p.k === 'text') { // (text frames stay unscaled: the size goes into the letters)
        const N = mulM(T, p.M);
        const s = Math.hypot(N[0], N[1]) || 1;
        P.push({ ...p, M: [N[0] / s, N[1] / s, N[2] / s, N[3] / s, N[4], N[5]], fs: p.fs * s, color: tint(p.color),
          ...(p.outline ? { outline: p.outline * s } : {}),
          lines: p.lines.map((l) => ({ ...l, u: l.u * s, v: l.v * s })),
          ...(p.bg ? { bg: { ...p.bg, r: p.bg.r.map((n) => n * s) } } : {}) });
      }
    }
  }
  return P;
}

// A symbol of your own as separate markups in place on its page (what Explode makes, and what's saved
// for other apps: one markup per part, grouped as Bluebeam groups them). Each part is moved, sized and
// turned as the symbol draws it; the symbol's color and line weight go into the parts.
const UPRIGHT_TYPES = new Set(['text', 'callout', 'symbol']); // drawn upright as the page is shown
export function symbolPieces(it, rot = 0) {
  let T = symbolPartsMatrix(it, rot);
  const ang = ((it.angle || 0) * Math.PI) / 180;
  if (ang) { // (turned about its box's middle, as drawn)
    const c = [(it.rect[0] + it.rect[2]) / 2, (it.rect[1] + it.rect[3]) / 2];
    const [cs, sn] = [Math.cos(ang), Math.sin(ang)];
    T = mulM([cs, sn, -sn, cs, c[0] - c[0] * cs + c[1] * sn, c[1] - c[0] * sn - c[1] * cs], T);
  }
  const k = Math.hypot(T[0], T[1]) || 1;
  const turn = (Math.atan2(T[1], T[0]) * 180) / Math.PI;
  const map = (q) => q && applyM(T, q);
  const tint = (c) => (it.color && c && !isWhite(c) ? it.color : c);
  const wk = it.width > 0 ? it.width : 1;
  const norm = (a) => { const d = ((a % 360) + 360) % 360; return Math.abs(d) < 1e-6 || Math.abs(d - 360) < 1e-6 ? 0 : +d.toFixed(6); };
  return (it.parts || []).map((part) => {
    const o = JSON.parse(JSON.stringify(part));
    if (o.pts) o.pts = o.pts.map(map);
    if (o.cutouts) o.cutouts = o.cutouts.map((h) => h.map(map));
    if (o.clouds) o.clouds = o.clouds.map((c) => c.map(map));
    if (o.knees) o.knees = o.knees.map(map);
    if (o.leaders) o.leaders = o.leaders.map((L) => ({ ...L, tip: map(L.tip), ...(L.knee ? { knee: map(L.knee) } : {}) }));
    if (o.firstLeader) o.firstLeader = { ...o.firstLeader, tip: map(o.firstLeader.tip), ...(o.firstLeader.path ? { path: o.firstLeader.path.map(map) } : {}) };
    if (o.rect) {
      const c = map([(o.rect[0] + o.rect[2]) / 2, (o.rect[1] + o.rect[3]) / 2]);
      let w = (o.rect[2] - o.rect[0]) * k;
      let h = (o.rect[3] - o.rect[1]) * k;
      let a = (o.angle || 0) + turn;
      if (UPRIGHT_TYPES.has(o.type)) {
        // (laid out upright as the page is shown: its width and height as shown, on this page)
        const f = frame(part.rect, it.fromRot || 0);
        const up = normRot(rot) % 180 === 0;
        [w, h] = up ? [f.w * k, f.h * k] : [f.h * k, f.w * k];
        a += normRot(it.fromRot || 0) - normRot(rot);
      }
      o.rect = [c[0] - w / 2, c[1] - h / 2, c[0] + w / 2, c[1] + h / 2];
      if (norm(a)) o.angle = norm(a); else delete o.angle;
    }
    if (o.type !== 'symbol') {
      if (o.width != null) o.width = +(o.width * k * wk).toFixed(4);
      else if (k * wk !== 1 && !isTextBox(o)) o.width = +(k * wk).toFixed(4);
    } else { // (a symbol in it: its line weight goes with its size; the whole symbol's color and weight go on it)
      if (wk !== 1) o.width = +((o.width > 0 ? o.width : 1) * wk).toFixed(4);
      if (it.color) o.color = it.color;
    }
    if (it.opacity != null && it.opacity < 1) o.opacity = +((o.opacity ?? 1) * it.opacity).toFixed(4);
    if (isTextBox(o) && k !== 1) o.pad = +(padOf(part) * k).toFixed(4);
    for (const key of ['fontSize', 'lineScale']) if (Number.isFinite(o[key])) o[key] = +(o[key] * k).toFixed(4);
    for (const key of ['color', 'textColor', 'fill']) if (o[key]) o[key] = tint(o[key]);
    return o;
  });
}

// A symbol of your own made of markups on a page (with the page's rotation): its box is theirs, upright as
// the page is shown. `base`: anything else the symbol keeps (its name, author…).
export function symbolFromPieces(list, rot = 0, base = {}) {
  const pts = primPoints(list.flatMap((x) => shapePrimitives(x, { rot, items: [] })));
  if (!pts.length) return null;
  const b = [Math.min(...pts.map((q) => q[0])), Math.min(...pts.map((q) => q[1])), Math.max(...pts.map((q) => q[0])), Math.max(...pts.map((q) => q[1]))];
  if (b[2] - b[0] < 0.5) { b[0] -= 0.5; b[2] += 0.5; } // (a single straight line still has a box)
  if (b[3] - b[1] < 0.5) { b[1] -= 0.5; b[3] += 0.5; }
  const f = frame(b, rot);
  const parts = list.map((x) => {
    const t = JSON.parse(JSON.stringify(x));
    for (const k of PART_DROP) delete t[k];
    return t;
  });
  const out = { ...base, type: 'symbol', rect: b, box: [f.w, f.h], from: frameMatrix(f.o, rot), fromRot: normRot(rot), parts };
  for (const k of ['sym', 'angle', 'color', 'width', 'opacity']) delete out[k]; // (in the parts now, if any)
  return out;
}
// What a part doesn't keep of the markup it was (its place in the document and the review).
export const PART_DROP = ['id', 'page', 'layer', 'layerKey', 'cols', 'payItem', 'payQty', 'group', 'locked', 'hidden', 'checked', 'checkedBy', 'checkedAt', 'subject', 'symPart', 'symbol',
  'author', 'created', 'modified', 'comment', 'replies', 'status', 'statusLog', 'assignee', 'due', 'photos'];
const normRot = (r) => ((Math.round((r || 0) / 90) * 90) % 360 + 360) % 360;

function tsymPrims(it, rot, items) {
  const at = it.pts?.[0];
  if (!at) return [];
  const vp = viewportAt(items, it.page, at);
  const color = it.color || '#1c62b9';
  const width = it.width ?? 0.75;
  if (!vp?.scale?.inchesPerPt) {
    const M = frameMatrix(at, rot);
    const q = (u, v) => applyM(M, [u, v]);
    return [{ k: 'path', cmds: polyCmds([q(-14, -14), q(14, -14), q(14, 14), q(-14, 14)], true), stroke: '#e03131', width: 1, dash: [3, 2], fill: '#e03131', fillOpacity: 0.06, hitFill: true },
      label(at, 'No scale here', rot, '#e03131', { fs: 7, dv: -20 })];
  }
  if (it.kind === 'scalebar') return scaleBarPrims(it, vp.scale, at, rot, color, width);
  const k = 12 / vp.scale.inchesPerPt; // points per foot
  const a = ((it.angle || 0) * Math.PI) / 180;
  const [c, sn] = [Math.cos(a), Math.sin(a)];
  const F = frameMatrix(at, rot);
  const map = ([x, y]) => applyM(F, [k * (c * x - sn * y), k * (sn * x + c * y)]);
  const g = tsGeometry(it);
  const P = [];
  const base = { stroke: color, width };
  for (const sh of g.shapes) {
    const pts = sh.pts.map(map);
    if (sh.fill) P.push({ k: 'path', cmds: polyCmds(pts, true), fill: color, fillOpacity: 1 });
    else P.push({ k: 'path', cmds: polyCmds(pts, sh.closed), ...base, hitFill: true, ...(sh.hatch ? { fill: color, fillOpacity: 1, hatch: 'diag', hatchGap: Math.max(2, k * 1.5) } : {}) });
  }
  if (g.lines.length) P.push({ k: 'path', cmds: g.lines.flatMap((ln) => polyCmds(ln.map(map), false)), ...base });
  for (const ci of g.circles) {
    const ctr = map(ci.c);
    const R = ci.r * k;
    if (ci.fill) P.push({ k: 'path', cmds: ellipseCmds([ctr[0] - R, ctr[1] - R, ctr[0] + R, ctr[1] + R]), fill: color, fillOpacity: 1 });
    else if (ci.scallop) {
      const n = Math.max(8, Math.min(24, Math.round((2 * Math.PI * R) / Math.max(6, R * 0.5))));
      const ring = Array.from({ length: n }, (_, i) => [ctr[0] + R * Math.cos((2 * Math.PI * i) / n), ctr[1] + R * Math.sin((2 * Math.PI * i) / n)]);
      P.push({ k: 'path', cmds: scallopCmds(ring, (2 * Math.PI * R) / n), ...base, hitFill: true });
    } else P.push({ k: 'path', cmds: ellipseCmds([ctr[0] - R, ctr[1] - R, ctr[0] + R, ctr[1] + R]), ...base, ...(ci.dash ? { dash: [6, 4] } : {}), hitFill: !ci.dash });
  }
  // Letters turn with the symbol but never read upside down.
  const up = c < -1e-9 || (Math.abs(c) < 1e-9 && sn < 0) ? Math.PI : 0;
  for (const t of g.texts) {
    const fs = Math.max(3, t.size * k);
    const o = map(t.at);
    const ta = a + up;
    const U = applyM(F, [Math.cos(ta), Math.sin(ta)]);
    const d = [U[0] - F[4], U[1] - F[5]];
    const tw = textWidth(t.s, fs);
    P.push({ k: 'text', M: [d[0], d[1], -d[1], d[0], o[0], o[1]], fs, color, bg: null, lines: [{ u: -tw / 2, v: -fs * 0.35, s: t.s }] });
  }
  return P;
}

// A graphic scale: the scale written out (SCALE: 1" = 40') over a bar marked in round numbers
// (0, 20', 40', 80'), sized on paper (p.len inches, about) and read from the scale it sits in, so it
// stays right when the scale changes. Drawn level as the sheet is shown, turned by it.angle.
function scaleBarPrims(it, sc, at, rot, color, width) {
  const p = it.p || {};
  const disp = sc.display || 'ft';
  const base = isMetric(disp) ? (disp === 'mm' && inchesPerPtToRatio(sc.inchesPerPt, paperUnit(it.page)) < 40 ? 'mm' : 'm') : displayBaseUnit(disp) === 'in' ? 'in' : displayBaseUnit(disp) === 'yd' ? 'yd' : 'ft';
  const unitIn = UNIT_IN[base];
  const ptPerUnit = unitIn / sc.inchesPerPt; // for one real unit, in units of the page
  const want = (Math.max(0.5, +p.len || 3) * 72) / paperUnit(it.page); // that many inches on paper, about
  // A round step for a quarter of the bar: 1, 2, 2.5 or 5 × 10ⁿ units; the bar is 0 · s · 2s · 4s.
  const raw = want / 4 / ptPerUnit;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).reduce((b, v) => (Math.abs(Math.log(v / raw)) < Math.abs(Math.log(b / raw)) ? v : b));
  const s = step * ptPerUnit;
  const L = 4 * s;
  const H = 9; // bold enough to read on a 24×36 or 30×42 sheet
  const mark = base === 'ft' ? "'" : base === 'in' ? '"' : ` ${base}`;
  const num = (v) => `${+v.toFixed(3)}`;
  const a = ((it.angle || 0) * Math.PI) / 180;
  const [c, sn] = [Math.cos(a), Math.sin(a)];
  const F = frameMatrix(at, rot);
  const map = ([x, y]) => applyM(F, [c * x - sn * y, sn * x + c * y]);
  const box = (x0, x1) => [[x0, 0], [x1, 0], [x1, H], [x0, H]].map(([x, y]) => map([x - L / 2, y - H / 2]));
  const P = [];
  // Blocks: the first quarter in two halves, then a quarter, then a half, alternating filled.
  const blocks = [[0, s / 2], [s / 2, s], [s, 2 * s], [2 * s, L]];
  blocks.forEach(([x0, x1], i) => {
    const q = box(x0, x1);
    P.push({ k: 'path', cmds: polyCmds(q, true), stroke: color, width: Math.max(1.25, width), ...(i % 2 === 0 ? { fill: color, fillOpacity: 1 } : {}), hitFill: true });
  });
  // Text level with the bar, never upside down.
  const up = c < -1e-9 || (Math.abs(c) < 1e-9 && sn < 0) ? Math.PI : 0;
  const text = (x, y, str, fs, bold) => {
    const o = map([x - L / 2, y - H / 2]);
    const ta = a + up;
    const U = applyM(F, [Math.cos(ta), Math.sin(ta)]);
    const d = [U[0] - F[4], U[1] - F[5]];
    const tw = textWidth(str, fs);
    P.push({ k: 'text', M: [d[0], d[1], -d[1], d[0], o[0], o[1]], fs, color, bg: null, bold, lines: [{ u: -tw / 2, v: -fs * 0.35, s: str }] });
  };
  const fsN = 11;
  for (const [x, v] of [[0, 0], [s / 2, step / 2], [s, step], [2 * s, 2 * step], [L, 4 * step]]) {
    if (x === s / 2 && s / 2 < textWidth(num(v), fsN) + 3) continue; // no room for the half mark's number
    text(x, -fsN * 0.95, v === 0 ? '0' : `${num(v)}${x === L || base === 'ft' || base === 'in' ? mark : ''}`, fsN);
  }
  const what = String(sc.label || '').replace(/\s*\(.*\)\s*$/, '');
  const title = String(p.title ?? 'SCALE').trim();
  if (what || title) text(L / 2, H + 11, title ? `${title}: ${what}` : what, 16, true);
  return P;
}

// Length of the short straight run where a leader leaves its box (scales with the text).
export const calloutJog = (it) => (it.fontSize || 10) * 1.5 + 4;

// Every leader of a text box, with where its jog bends. `knee` names the handle that moves the bend:
// callout arrows keep it on the leader (L.knee); a Cloud Callout keeps one per cloud (it.knees[i]).
// A turned text box (it.angle, counter-clockwise about its box's middle; text, callouts and a Cloud
// Callout's note, its clouds staying as they are):
// it's laid out upright and then turned. turnedTextBox gives that upright copy (its leaders' tips and
// bends turned back with it) and the turn that puts it in place, or null when it isn't turned.
export const textTurns = (it) => (it.type === 'text' || it.type === 'callout' || (it.type === 'cloudplus' && it.pts?.length > 2)) && !!it.rect && !!((((it.angle || 0) % 360) + 360) % 360);
export function turnedTextBox(it) {
  if (!textTurns(it)) return null;
  const a = (it.angle * Math.PI) / 180;
  const [cs, sn] = [Math.cos(a), Math.sin(a)];
  const c = [(it.rect[0] + it.rect[2]) / 2, (it.rect[1] + it.rect[3]) / 2];
  const R = [cs, sn, -sn, cs, c[0] - c[0] * cs + c[1] * sn, c[1] - c[0] * sn - c[1] * cs];
  const back = (p) => p && [c[0] + (p[0] - c[0]) * cs + (p[1] - c[1]) * sn, c[1] - (p[0] - c[0]) * sn + (p[1] - c[1]) * cs];
  const up = { ...it, angle: 0, leaders: (it.leaders || []).map((L) => ({ ...L, tip: back(L.tip), ...(L.knee ? { knee: back(L.knee) } : {}) })) };
  if (it.type === 'cloudplus') Object.assign(up, { pts: it.pts.map(back), ...(it.clouds ? { clouds: it.clouds.map((k) => k.map(back)) } : {}), ...(it.knees ? { knees: it.knees.map(back) } : {}) }); // (where its leaders to them run)
  if (it.cloudTips) { // (the leader ends Bluebeam gave it, turned back too)
    const tips = cloudTipsOf(it);
    if (tips) up.cloudTips = { tips: tips.map(back).map((t) => [t[0] - up.pts[0][0], t[1] - up.pts[0][1]]), at: cloudTipsAt(up) }; else delete up.cloudTips;
  }
  if (it.firstLeader) up.firstLeader = { ...it.firstLeader, tip: back(it.firstLeader.tip), path: it.firstLeader.path.map(back) };
  // (its own leaders' tips and bends as they're kept: turned back and again, they'd be a hair off)
  const own = new Map((it.leaders || []).map((L) => [L.id, L]));
  const place = (L) => ({ ...L, tip: own.get(L.id)?.tip || applyM(R, L.tip), bend: L.bend && (own.get(L.id)?.knee || applyM(R, L.bend)), path: L.path.map((p) => applyM(R, p)), ...(L.whole ? { whole: L.whole.map((p) => applyM(R, p)) } : {}) });
  return { up, R, turn: (p) => p && applyM(R, p), place };
}
const turnPrims = (P, R) => P.map((q) => (q.cmds ? { ...q, cmds: q.cmds.map(([op, ...pts]) => [op, ...pts.map((pt) => applyM(R, pt))]) } : q.M ? { ...q, M: mulM(R, q.M) } : q));

// Where a Cloud Callout's note and clouds are, all from its first cloud's first point (so moving the whole
// changes nothing), its bumps' size and its bends: what the leader ends Bluebeam gave it
// (it.cloudTips: { tips, at }) go by.
export function cloudTipsAt(it) {
  const [x, y] = it.pts[0];
  const rel = (p) => [p[0] - x, p[1] - y];
  return [it.rect.slice(0, 2), it.rect.slice(2, 4), ...it.pts, ...(it.clouds || []).flat(), ...(it.knees || []).filter(Boolean)].flatMap(rel).concat(cloudSizeOf(it), it.angle || 0);
}
// (within a point, and the note's box, the first four, within 4: both apps fit it to its words again)
function cloudTipsOf(it) {
  const { tips, at } = it.cloudTips || {};
  if (!tips || !at) return null;
  const now = cloudTipsAt(it);
  return now.length === at.length && now.every((v, i) => Math.abs(v - at[i]) < (i < 4 ? 4 : 1)) ? tips.map((t) => [t[0] + it.pts[0][0], t[1] + it.pts[0][1]]) : null;
}
export function textBoxLeaders(it) {
  const tt = turnedTextBox(it);
  if (tt) return textBoxLeaders(tt.up).map(tt.place);
  const out = [];
  if (it.type === 'cloudplus' && it.pts?.length > 2) {
    const mid = [(it.rect[0] + it.rect[2]) / 2, (it.rect[1] + it.rect[3]) / 2];
    // The leader ends on the scallops as drawn (the point of the scalloped line nearest the note), so
    // it touches the cloud: scallops bulge out past the cloud's outline, by different amounts along it.
    const given = cloudTipsOf(it); // (or where Bluebeam ended it)
    [it.pts, ...(it.clouds || [])].forEach((c, i) => {
      if (c.length < 3) return;
      const ring = flattenCmds(cloudCmds(c, cloudSizeOf(it)))[0] || c;
      const tip = given?.[i] || nearestOnPolygon(ring, mid);
      out.push({ id: 'cloud', knee: `cloud:${i}`, tip, bend: it.knees?.[i] || null });
    });
  }
  for (const L of it.leaders || []) out.push({ id: L.id, knee: L.id, tip: L.tip, bend: L.knee || null, ...(L.run > 0 ? { run: L.run } : {}) });
  // (run: how far a leader from Bluebeam goes straight out of the box before it bends)
  for (const L of out) L.path = leaderPath(it.rect, L.tip, L.run || calloutJog(it), L.bend, !!L.run);
  // Joined legs (it.joins: leg → the leg it joins) leave the box where that leg does, as long as both
  // would leave from the same side of the box; otherwise each goes its own way.
  if (it.joins) {
    const [x1, y1, x2, y2] = it.rect;
    const side = (p) => (Math.abs(p[0] - x1) < 1e-6 ? 'l' : Math.abs(p[0] - x2) < 1e-6 ? 'r' : Math.abs(p[1] - y1) < 1e-6 ? 'b' : Math.abs(p[1] - y2) < 1e-6 ? 't' : '');
    const own = new Map(out.map((L) => [L.knee, L.path]));
    for (const L of out) {
      const P = it.joins[L.knee] && own.get(it.joins[L.knee]);
      if (!P || P === L.path) continue;
      const s = side(L.path[0]);
      if (s && s === side(P[0])) L.path = P.map((q) => [...q]);
    }
  }
  return out;
}

// The part of a text box env.part asks for: 'note' its box and every leader (a Cloud Callout's note,
// its clouds saved apart), 'leader:N' its leader N.
const leaderPart = (part) => (part === 'note' ? null : /^leader:\d+$/.test(part || '') ? +part.slice(7) : null);

// Text box with its leaders (callouts, text boxes, Cloud Callout notes).
// only: 'box' draws the box alone (no leaders), 'first' the box with just its first leader, a number just that leader (no box): saved
// to a PDF, a callout's /CL holds one leader, so each further one is a markup of its own (grouped).
// A text box's leaders as drawn: each one's path from the box (carried on in to a shaped box's
// outline) to just before its tip, the tip, and the end drawn there. Drawing and saving to a PDF
// (each leader after the first is saved as its own line) both use this, so they agree.
// A Cloud Callout's leaders to its clouds end plain unless set; other leaders end in an arrow.
export function textBoxLeaderLines(it, rot) {
  const tt = turnedTextBox(it);
  if (tt) return textBoxLeaderLines(tt.up, rot).map(tt.place);
  const outline = boxShapeOf(it) ? textBoxOutline(it, rot) : null;
  const round = !!BLUEBEAM_SHAPES[boxShapeOf(it)];
  return textBoxLeaders(it).map((L) => {
    let { path } = L;
    if (round) { // drawn from where it leaves the shape; in the file it starts at the box, as Bluebeam's (whole)
      // (one that bends inside the shape is drawn from the box, seen through its fill, as there)
      const out = path.slice(1).some((p) => within(p, outline)) ? null : pathOutOf([...path, L.tip], outline);
      return { ...L, path: out ? out.slice(0, -1) : path, whole: path, end: it.leaderEnd || 'closed' };
    }
    // A shaped box: the leader carries on from the box's edge in to the shape's outline.
    if (outline) { const q = rayToOutline(path, it.rect, outline); if (q) path = [q, ...path]; }
    const end = it.leaderEnd || (L.id === 'cloud' && it.type === 'cloudplus' ? 'none' : 'closed');
    return { ...L, path, end };
  });
}

function textBoxPrims(it, rot, only = null, env = {}) {
  let P = textBoxPrimsOf(it, rot, only);
  if (it.lineOpacity < 1 && LINE_FADES.has(it.type)) { // (its border, leaders and words see-through; its fill has its own opacity)
    const o = Math.max(0, it.lineOpacity);
    P = P.map((p) => (p.k === 'text' ? { ...p, opacity: o } : p.stroke ? { ...p, strokeOpacity: o } : p));
  }
  const fam = textFont(it);
  if (fam?.startsWith('fam:')) return splitByLetters(P, fam);
  // A box in a font not on this computer, unchanged since its file was opened: its own drawing from
  // the file (pdfio.js keptLookShown), in place of the standard font's text, so the screen shows what
  // the file has. Its outline and leaders stay as PlanMark's (the same) for picking and editing.
  const kept = typeof only !== 'number' && only !== 'first' && keptAssetOf(it, env.looks);
  if (!kept) return typeof only === 'number' ? P : keptWords(P, it, rot, env);
  // The kept drawing has the box's fill, border and leaders too: drawn once, from it. PlanMark's own
  // outline and leaders stay only as invisible shapes to click and pick (hitOnly: no paint, on screen
  // or in a PDF).
  const xo = { k: 'xobj', asset: kept.asset, M: [1, 0, 0, 1, kept.rect[0], kept.rect[3]], w: kept.rect[2] - kept.rect[0], h: kept.rect[3] - kept.rect[1], opacity: 1 };
  const hits = P.filter((p) => p.k === 'path' && !p.deco).map((p) => ({ k: 'path', cmds: p.cmds, hitOnly: true, ...(p.fill || p.hitFill ? { hitFill: true } : {}), ...(p.leader ? { leader: p.leader } : {}) }));
  return [xo, ...hits];
}
// The same for a box of a shape only PlanMark has: the file has its words as text boxes of their own
// (boxShapePieces), so those are drawn from it, and its outline, line across and leaders are PlanMark's.
function keptWords(P, it, rot, env) {
  if (!String(it.font || '').startsWith('fam:') || !ownBoxShape(it)) return P;
  const kept = boxShapePieces(it, rot).words.map((w) => keptAssetOf(w, env.looks));
  if (!kept.every(Boolean)) return P;
  return [...P.filter((p) => p.k !== 'text' && !p.deco), ...kept.map((k) => ({ k: 'xobj', asset: k.asset, M: [1, 0, 0, 1, k.rect[0], k.rect[3]], w: k.rect[2] - k.rect[0], h: k.rect[3] - k.rect[1], opacity: 1 }))];
}
// Kept drawings (see textBoxPrims): pdfio.js answers for a document's own (env.looks); without one
// given, the app's document in front (setDefaultLooks).
let keptSource = () => null;
let defaultLooks = () => null;
export const setKeptLookSource = (fn) => { keptSource = fn; };
export const setDefaultLooks = (fn) => { defaultLooks = fn; };
export function keptAssetOf(it, looks) {
  if (!String(it?.font || '').startsWith('fam:') || textFont(it)?.startsWith('fam:')) return null;
  return keptSource(looks === undefined ? defaultLooks() : looks, it) || null;
}
// Text in an installed font, in pieces by where each letter comes from (fonts.js coverageRuns): the
// face itself, or Arimo for letters it lacks ("?" where neither has one). Each piece names the face
// file it's drawn in (face: the screen's copy of it), so the screen, the widths and the PDF agree.
function splitByLetters(P, fam) {
  const name = fam.slice(4);
  return P.flatMap((p) => {
    if (p.k !== 'text' || p.font !== fam) return [p];
    const own = { ...p, lines: [], face: faceReady(name, p.bold, p.italic)?.css || null };
    const { fakeBold, fakeItalic, ...plain } = p;
    const fb = { ...plain, font: 'fallback', lines: [], face: fallbackReady(p.bold, p.italic)?.css || null };
    for (const l of p.lines) {
      let u = l.u;
      for (const r of coverageRuns(l.s, name, p.bold, p.italic)) {
        (r.src === 'own' ? own : fb).lines.push({ u, v: l.v, s: r.s });
        u += runWidth(r, p.fs, name, p.bold, p.italic);
      }
    }
    return [own, fb].filter((x) => x.lines.length);
  });
}
// A text box's dash pattern ({ dash, cap }) when its Line style isn't solid, else null. Only the plain
// styles (a line type's letters and symbols don't fit a box's border).
// (the same dashes it's saved with, /BS /D: borderDash, so other apps redraw it alike)
function textBoxDash(it) {
  const style = lineStyleOf(it);
  if (style === 'none') return null;
  if (linePatternOf(it)) { const d = plainDashOf(it); return d ? { dash: d, cap: null } : null; } // (a line type of dashes only, as Bluebeam's)
  if (style === 'solid') return null;
  // Drawn exactly as /BS /D is written (dots as short butt dashes), so other apps draw the same.
  const d = borderDash(it);
  return d ? { dash: d, cap: null } : null;
}
function textBoxPrimsOf(it, rot, only = null) {
  const tt = turnedTextBox(it);
  if (tt) return turnPrims(textBoxPrims(tt.up, rot, only), tt.R);
  const P = [];
  const g = textBoxGeometry(it, rot);
  const shaped = boxShapeOf(it);
  const outline = shaped ? textBoxOutline(it, rot) : null;
  // A callout's or text box's Line style (dashed, dotted…): its box border and its leaders alike, as
  // Bluebeam draws a callout's one line style. (A Cloud Callout's style is its clouds'.)
  const dashed = it.type !== 'cloudplus' ? textBoxDash(it) : null;
  for (const [i, L] of textBoxLeaderLines(it, rot).entries()) {
    if (only === 'box' || (only === 'first' ? i > 0 : typeof only === 'number' && i !== only)) continue;
    const { path } = L;
    // (Bluebeam draws the leaders of a box with no border 1 point wide)
    const w = !(it.width > 0) || (it.type === 'cloudplus' && it.noBox) ? 1 : Math.max(it.width, 0.5);
    const end = lineEnd(path[path.length - 1], L.tip, L.end, it.color, w, endScale(it), { ring: true, fill: it.endFill });
    // (an open circle at the tip follows the line's dashes too; arrowheads, dots and squares stay solid)
    const ends = dashed && L.end === 'circle' ? end.prims.map((q) => ({ ...q, ...dashed })) : end.prims;
    P.push({ k: 'path', cmds: polyCmds([...path, end.base], false), stroke: it.color, width: w, ...(dashed || {}), leader: L.id === 'cloud' ? null : L.id },
      // (with no box border the leader is an arrow of its own in Bluebeam, its solid end faded with it)
      ...(it.noBox && it.type === 'callout' && it.lineOpacity < 1 ? ends.map((p) => (p.fill ? { ...p, fillOpacity: Math.max(0, it.lineOpacity) } : p)) : ends));
  }
  if (typeof only === 'number') return P;
  P.push({
    k: 'path', cmds: polyCmds(outline || rectCorners(it.rect), true), hitFill: true,
    // (it.noBox: the box drawn without its border, its leaders and a Cloud Callout's clouds keeping theirs)
    ...(it.width > 0 && !it.noBox ? { stroke: it.color, width: it.width, ...(dashed || {}) } : {}), ...fillOf(it),
  });
  const fs = it.fontSize;
  const pad = padOf(it);
  const tc = it.textColor || it.color;
  const fam = textFont(it); // (Times or Courier: widths in that family, and the text drawn in it)
  const tw = widthIn(fam);
  // (an installed family without a bold or italic face: PlanMark makes the letters thicker or slanted,
  // on screen and in the PDF alike; see fakeStyle)
  const face = fam ? { font: fam } : {};
  const look = (b, i) => ({ ...face, ...fakeStyle(fam, b, i) });
  if (shaped === 'detail') { // a line across the middle; the first line of text above it, the rest below
    const f0 = frame(it.rect, rot);
    const M0 = frameMatrix(f0.o, rot);
    P.push({ k: 'path', cmds: polyCmds([applyM(M0, [0, -f0.h / 2]), applyM(M0, [f0.w, -f0.h / 2])], false), stroke: it.color, width: Math.max(it.width, 0.5) });
    const [top, ...rest] = String(it.text || '').split('\n');
    const bottom = rest.join(' ').trim();
    const at = (str, y) => ({ u: (f0.w - tw(str, fs, !!it.bold, !!it.italic)) / 2, v: -(y * f0.h + 0.35 * fs), s: str });
    P.push({ k: 'text', M: M0, fs, color: tc, bg: null, bold: !!it.bold, italic: !!it.italic, ...look(it.bold, it.italic), lines: [at(top || '', 0.27), ...(bottom ? [at(bottom, 0.73)] : [])] });
    return P;
  }
  // Alignment: left / center / right in the box, and top / middle / bottom when the box is taller
  // than its text (a resized box).
  const lh = lineHeightOf(it);
  const dy = textDrop(it, g);
  const ux = (s) => {
    if (it.textAlign !== 'center' && it.textAlign !== 'right') return pad;
    const w = tw(s, fs, it.bold, it.italic);
    return it.textAlign === 'center' ? (g.f.w - w) / 2 : g.f.w - pad - w;
  };
  // Underline: a rule under the text, drawn as a path so the screen and the PDF match.
  const rule = (u, v, w, bold, color = tc) => P.push({ k: 'path', cmds: polyCmds([applyM(g.M, [u, v - fs * 0.13]), applyM(g.M, [u + w, v - fs * 0.13])], false), stroke: color, width: Math.max(0.5, fs * (bold ? 0.08 : 0.06)), deco: true });
  const vAt = (i) => -(dy + pad + i * fs * lh + (it.lh > 0 ? REVU_BASE : BASE) * fs);
  if (!g.rich) {
    const lines = g.lines.map((s, i) => ({ u: ux(s), v: vAt(i), s }));
    P.push({ k: 'text', M: g.M, fs, color: tc, bg: null, bold: !!it.bold, italic: !!it.italic, ...look(it.bold, it.italic), lines });
    if (it.underline) for (const l of lines) if (l.s.trim()) rule(l.u, l.v, tw(l.s, fs, it.bold, it.italic), it.bold);
    return P;
  }
  // Mixed styles: each piece placed after the one before it; one text primitive per look.
  const looks = new Map();
  g.rich.forEach((ps, i) => {
    const w = ps.reduce((a, p) => a + tw(p.t, fs, p.b, p.i), 0);
    let u = it.textAlign === 'center' ? (g.f.w - w) / 2 : it.textAlign === 'right' ? g.f.w - pad - w : pad;
    const v = vAt(i);
    for (const p of ps) {
      const pw = tw(p.t, fs, p.b, p.i);
      const key = `${+p.b}${+p.i}${p.c || ''}`;
      if (!looks.has(key)) looks.set(key, { k: 'text', M: g.M, fs, color: p.c || tc, bg: null, bold: p.b, italic: p.i, ...look(p.b, p.i), lines: [] });
      looks.get(key).lines.push({ u, v, s: p.t });
      if (p.u && p.t.trim()) rule(u, v, pw, p.b, p.c);
      u += pw;
    }
  });
  P.push(...looks.values());
  return P;
}

// Where a leader leaving the box's edge at path[0] meets the shape inside: straight in (away from the
// leader's next point), or toward the middle of the box if that misses. Null when it's already there.
const within = ([x, y], ring) => ring.reduce((c, [xi, yi], i) => { const [xj, yj] = ring[(i + ring.length - 1) % ring.length]; return (yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi ? !c : c; }, false);
// The part of a path past where it last leaves the outline (null: it ends inside it, or never crosses).
function pathOutOf(path, outline) {
  if (within(path[path.length - 1], outline)) return null;
  for (let i = path.length - 2; i >= 0; i--) {
    const [p, q] = [path[i], path[i + 1]];
    let best = -1;
    outline.forEach((a, k) => {
      const b = outline[(k + 1) % outline.length];
      const [d, e] = [[q[0] - p[0], q[1] - p[1]], [b[0] - a[0], b[1] - a[1]]];
      const den = d[0] * e[1] - d[1] * e[0];
      if (Math.abs(den) < 1e-12) return;
      const t = ((a[0] - p[0]) * e[1] - (a[1] - p[1]) * e[0]) / den;
      const u = ((a[0] - p[0]) * d[1] - (a[1] - p[1]) * d[0]) / den;
      if (t >= 0 && t <= 1 && u >= -1e-9 && u <= 1 + 1e-9) best = Math.max(best, t);
    });
    if (best >= 0) return [[p[0] + (q[0] - p[0]) * best, p[1] + (q[1] - p[1]) * best], ...path.slice(i + 1)];
  }
  return null;
}
function rayToOutline(path, rect, outline) {
  const p = path[0];
  const mid = [(rect[0] + rect[2]) / 2, (rect[1] + rect[3]) / 2];
  const dirs = [];
  if (path.length > 1) dirs.push([p[0] - path[1][0], p[1] - path[1][1]]);
  dirs.push([mid[0] - p[0], mid[1] - p[1]]);
  for (const d of dirs) {
    const L = Math.hypot(d[0], d[1]);
    if (L < 1e-9) continue;
    const u = [d[0] / L, d[1] / L];
    let best = Infinity;
    for (let i = 0; i < outline.length; i++) {
      const a = outline[i];
      const b = outline[(i + 1) % outline.length];
      const e = [b[0] - a[0], b[1] - a[1]];
      const den = u[0] * e[1] - u[1] * e[0];
      if (Math.abs(den) < 1e-12) continue;
      const t = ((a[0] - p[0]) * e[1] - (a[1] - p[1]) * e[0]) / den;
      const s2 = ((a[0] - p[0]) * u[1] - (a[1] - p[1]) * u[0]) / den;
      if (t >= -1e-6 && s2 >= -1e-6 && s2 <= 1 + 1e-6 && t < best) best = t;
    }
    if (best === Infinity) continue;
    return best < 0.05 ? null : [p[0] + u[0] * best, p[1] + u[1] * best];
  }
  return null;
}

// Closest point on a closed polygon's outline to p.
export function nearestOnPolygon(pts, p) {
  let best = pts[0];
  let bd = Infinity;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / (dx * dx + dy * dy || 1)));
    const q = [a[0] + dx * t, a[1] + dy * t];
    const d = Math.hypot(q[0] - p[0], q[1] - p[1]);
    if (d < bd) { bd = d; best = q; }
  }
  return best;
}

// Corner points (PDF space) of an upright frame: top-left, top-right, bottom-right, bottom-left.
export function frameCorners(o, w, h, rot) {
  const M = frameMatrix(o, rot);
  return [[0, 0], [w, 0], [w, -h], [0, -h]].map((p) => applyM(M, p));
}

// Stamp: a bordered box with bold text and an optional second line, or imported artwork.
// M1 then M2 as one matrix: applyM(mulM(M1, M2), p) === applyM(M1, applyM(M2, p)).
const mulM = (a, b) => [a[0] * b[0] + a[2] * b[1], a[1] * b[0] + a[3] * b[1], a[0] * b[2] + a[2] * b[3], a[1] * b[2] + a[3] * b[3],
  a[0] * b[4] + a[2] * b[5] + a[4], a[1] * b[4] + a[3] * b[5] + a[5]];

// A stamp across the whole sheet: big outlined letters in a rounded frame, corner to corner from the
// bottom left to the top right (as the sheet is shown), see-through so the drawing still reads.
function diagonalStampPrims(it, rot) {
  const f = frame(it.rect, rot);
  const { w, h } = f;
  const a = Math.atan2(h, w);
  const [cos, sin] = [Math.cos(a), Math.sin(a)];
  const text = it.text || '';
  const sub = (it.sub || '').trim();
  // Box size at a 1 pt font, then scaled so the turned box fits the sheet.
  const tw1 = textWidth(text, 1, true) || 1;
  const padX = 0.35;
  const padY = 0.3;
  const subRatio = 0.11;
  const bw1 = tw1 + 2 * padX;
  const bh1 = 0.72 + 2 * padY + (sub ? subRatio * 1.6 : 0);
  const fs = 0.94 * Math.min(w / (bw1 * cos + bh1 * sin), h / (bw1 * sin + bh1 * cos));
  const [bw, bh] = [bw1 * fs, bh1 * fs];
  // Box coordinates: origin at the box centre, u along the text, v up.
  const M = mulM(frameMatrix(f.o, rot), [cos, sin, -sin, cos, w / 2, -h / 2]);
  const r = bh * 0.22;
  const [x0, x1, y0, y1] = [-bw / 2, bw / 2, -bh / 2, bh / 2];
  const local = [
    ['M', [x0 + r, y1]], ['L', [x1 - r, y1]], ['C', [x1 - r + r * K, y1], [x1, y1 - r + r * K], [x1, y1 - r]],
    ['L', [x1, y0 + r]], ['C', [x1, y0 + r - r * K], [x1 - r + r * K, y0], [x1 - r, y0]],
    ['L', [x0 + r, y0]], ['C', [x0 + r - r * K, y0], [x0, y0 + r - r * K], [x0, y0 + r]],
    ['L', [x0, y1 - r]], ['C', [x0, y1 - r + r * K], [x0 + r - r * K, y1], [x0 + r, y1]], ['Z'],
  ];
  const opacity = it.opacity ?? 0.75;
  const lw = Math.max(2, fs * 0.045);
  const P = [{ k: 'path', cmds: local.map(([op, ...pts]) => [op, ...pts.map((p) => applyM(M, p))]), stroke: it.color, width: lw * 1.6, strokeOpacity: opacity }];
  const subFs = fs * subRatio;
  const base = sub ? -0.36 * fs + subFs * 0.8 : -0.36 * fs;
  P.push({ k: 'text', M, fs, color: it.color, bold: true, bg: null, outline: lw, opacity, lines: [{ u: -textWidth(text, fs, true) / 2, v: base, s: text }] });
  if (sub) P.push({ k: 'text', M, fs: subFs, color: it.color, bold: false, bg: null, opacity, lines: [{ u: -textWidth(sub, subFs) / 2, v: base - subFs * 1.6, s: sub }] });
  return P;
}

// A turned stamp (it.angle, degrees counter-clockwise as shown) is drawn as large as fits in its rect,
// which is the box around it as shown. it.aspect keeps its unturned width : height.
export function stampFrame(it, rot) {
  const f = frame(it.rect, rot);
  const a = ((it.angle || 0) * Math.PI) / 180;
  if (!a) return { M: frameMatrix(f.o, rot), w: f.w, h: f.h, turned: false };
  const asp = it.aspect || f.w / f.h || 1;
  const [c, s] = [Math.abs(Math.cos(a)), Math.abs(Math.sin(a))];
  const k = Math.min(f.w / (asp * c + s), f.h / (asp * s + c));
  const [w, h] = [asp * k, k];
  const M = mulM(mulM(frameMatrix(f.o, rot), [Math.cos(a), Math.sin(a), -Math.sin(a), Math.cos(a), f.w / 2, -f.h / 2]), [1, 0, 0, 1, -w / 2, h / 2]);
  return { M, w, h, turned: true };
}

// An RFI, submittal or change order pin (pins.js): a tab with its number and a point on the spot. Solid
// while it's open; white with a check once it's closed. Turned as its page was when it was put there, so
// that the point stays on the spot.
function pinPrims(it) {
  const f = frame(it.rect, it.rot || 0);
  const M = frameMatrix(f.o, it.rot || 0);
  const { label, done } = pinLook(it.pin, textWidth);
  const s = f.h / 1.5;
  const { w } = f;
  const r = s * 0.2;
  const c = w / 2;
  const a = s * 0.26; // half the point's width where it meets the tab
  const col = it.color || PIN_KINDS[it.pin.k].color;
  const path = (local) => local.map(([op, ...pts]) => [op, ...pts.map((p) => applyM(M, p))]);
  const lw = s * 0.09;
  const o = lw / 2;
  const P = [{ k: 'path', cmds: path([['M', [r, -o]], ['L', [w - r, -o]], ['C', [w - r + r * K, -o], [w - o, -r + r * K], [w - o, -r]],
    ['L', [w - o, -s + r]], ['C', [w - o, -s + r - r * K], [w - r + r * K, -s], [w - r, -s]],
    ['L', [c + a, -s]], ['L', [c, -f.h]], ['L', [c - a, -s]], ['L', [r, -s]],
    ['C', [r - r * K, -s], [o, -s + r - r * K], [o, -s + r]], ['L', [o, -r]], ['C', [o, -r + r * K], [r - r * K, -o], [r, -o]], ['Z']]),
  stroke: done ? col : '#ffffff', width: lw, fill: done ? '#ffffff' : col, fillOpacity: 1, hitFill: true }];
  const ink = done ? col : '#ffffff';
  const fs = s * 0.62;
  if (done) P.push({ k: 'path', cmds: path([['M', [s * 0.3, -s * 0.52]], ['L', [s * 0.46, -s * 0.7]], ['L', [s * 0.76, -s * 0.3]]]), stroke: ink, width: s * 0.11 });
  P.push({ k: 'text', M, fs, color: ink, bold: true, bg: null, lines: [{ u: done ? s * 0.95 : (w - textWidth(label, fs, true)) / 2, v: -s * 0.72, s: label }] });
  return P;
}

function stampPrims(it, rot) {
  if (it.kind === 'text' && it.style === 'diagonal') return diagonalStampPrims(it, rot);
  const { M, w, h, turned } = stampFrame(it, rot);
  if (it.kind === 'form') return formStampPrims(it, M, w, h);
  if (it.kind !== 'text') {
    const f = frame(it.rect, rot);
    return [{ k: 'xobj', asset: it.asset, o: f.o, w, h, rot, opacity: it.opacity ?? 1, ...(turned ? { M } : {}) }];
  }
  const op = it.opacity ?? 1;
  const r = Math.min(h * 0.14, 8);
  const local = [
    ['M', [r, 0]], ['L', [w - r, 0]], ['C', [w - r + r * K, 0], [w, -r + r * K], [w, -r]],
    ['L', [w, -h + r]], ['C', [w, -h + r - r * K], [w - r + r * K, -h], [w - r, -h]],
    ['L', [r, -h]], ['C', [r - r * K, -h], [0, -h + r - r * K], [0, -h + r]],
    ['L', [0, -r]], ['C', [0, -r + r * K], [r - r * K, 0], [r, 0]], ['Z'],
  ];
  const cmds = local.map(([op, ...pts]) => [op, ...pts.map((p) => applyM(M, p))]);
  const pad = Math.max(3, h * 0.1);
  const sub = (it.sub || '').trim();
  const room = h - 2 * pad;
  const mainFs = Math.max(4, Math.min(room * (sub ? 0.56 : 0.78), (w - 2 * pad) / (textWidth(it.text || ' ', 1, true) || 1)));
  const subFs = sub ? Math.max(3, Math.min(room * 0.27, (w - 2 * pad) / (textWidth(sub, 1) || 1))) : 0;
  const block = mainFs * 0.72 + (sub ? subFs * 1.35 : 0);
  const top = pad + (room - block) / 2;
  const line = (s, fs, bold, v) => ({
    k: 'text', M, fs, color: it.color, bold, bg: null, ...(op < 1 ? { opacity: op } : {}),
    lines: [{ u: (w - textWidth(s, fs, bold)) / 2, v, s }],
  });
  const P = [{ k: 'path', cmds, stroke: it.color, width: it.width ?? 2, hitFill: true, ...(op < 1 ? { strokeOpacity: op } : {}),
    ...(it.fill ? { fill: it.fill, fillOpacity: (it.fillOpacity ?? 1) * op } : {}) }];
  P.push(line(it.text || '', mainFs, true, -(top + mainFs * 0.72)));
  if (sub) P.push(line(sub, subFs, false, -(top + mainFs * 0.72 + subFs * 1.35)));
  return P;
}

// All points touched by a primitive list (Bézier control points included), for bounding boxes.
// ink: words by what's really drawn of them, not by the height a line of them is given.
export function primPoints(prims, ink = false) {
  const pts = [];
  for (const p of prims) {
    if (p.k === 'path') {
      const w = (p.width || 0) / 2;
      for (const c of p.cmds) for (const q of c.slice(1)) pts.push([q[0] - w, q[1] - w], [q[0] + w, q[1] + w]);
    } else if (p.k === 'xobj') {
      if (p.M) pts.push(...[[0, 0], [p.w, 0], [p.w, -p.h], [0, -p.h]].map((q) => applyM(p.M, q)));
      else pts.push(...frameCorners(p.o, p.w, p.h, p.rot));
    } else if (p.k === 'text') {
      const rs = ink ? p.lines.filter((l) => l.s.trim()).map((l) => { const b = inkOf(l.s, p.fs, p.font, p.bold, p.italic); return [l.u + b[0], l.v + b[1], l.u + b[2], l.v + b[3]]; }) : p.lines.map((l) => [l.u, l.v - p.fs * 0.3, l.u + (p.font?.startsWith?.('fam:') ? ownWidth(l.s, p.fs, p.font.slice(4), p.bold, p.italic) : p.font === 'fallback' ? runWidth({ s: l.s, src: 'fb' }, p.fs, '', p.bold, p.italic) : p.font || p.italic ? faceWidth(l.s, p.fs, p.font, p.bold, p.italic) : textWidth(l.s, p.fs, p.bold)), l.v + p.fs]);
      if (p.bg) rs.push(p.bg.r);
      for (const [u1, v1, u2, v2] of rs) pts.push(...[[u1, v1], [u2, v1], [u2, v2], [u1, v2]].map((q) => applyM(p.M, q)));
    }
  }
  return pts;
}

// Whether any of what's drawn (primitives) lies in one of the boxes ([x1, y1, x2, y2]): its lines, at
// their full weight and not in the gaps between dashes, what's inside a fill, and the whole box of any
// words or picture. Not the empty middle of an outline, nor the empty space beside a slanted line.
export function primsTouch(prims, boxes) {
  const lines = []; // { pts, w, round, closed, dash }: lines, w to each side
  const solids = []; // lists of rings, filled
  for (const p of prims) {
    if (p.k !== 'path') {
      const q = primPoints([p]);
      for (let i = 0; i + 3 < q.length; i += 4) solids.push([q.slice(i, i + 4)]);
      continue;
    }
    const rings = [];
    let at = null;
    for (const [op, ...q] of p.cmds) {
      if (op === 'M') { at = [q[0]]; rings.push(at); } else if (!at) continue;
      else if (op === 'L') at.push(q[0]);
      else if (op === 'Z') { at.push(at[0]); at.closed = true; } else if (op === 'C') {
        const a = at[at.length - 1];
        for (let k = 1; k <= 24; k++) {
          const t = k / 24; const u = 1 - t;
          at.push([0, 1].map((i) => u * u * u * a[i] + 3 * u * u * t * q[0][i] + 3 * u * t * t * q[1][i] + t * t * t * q[2][i]));
        }
      } else at.push(...q);
    }
    const dash = p.stroke && p.dash?.every((n) => n >= 0) && p.dash.some((n) => n > 0) ? p.dash : null;
    for (const pts of rings) lines.push({ pts: noRepeats(pts), w: p.stroke ? (p.width || 1) / 2 : 0, round: p.cap === 'round', closed: !!pts.closed, dash });
    if ((p.fill && p.fill !== 'none') || p.hitFill) solids.push(rings); // (hitFill: a hatch, drawn as its own lines)
  }
  for (const rings of solids) for (const pts of rings) lines.push({ pts: [...pts, pts[0]], w: 0, slack: 0, closed: true });
  return boxes.some((b) => {
    for (const l of lines) {
      if (strokeInBox(l, b) && (!l.dash || dashesOf(l.pts, l.dash).some((pts) => strokeInBox({ ...l, pts, closed: false }, b)))) return true;
    }
    // No edge in the box: it's all inside the fill, or all outside it (or in a hole). Fills go by the
    // direction their rings run (nonzero), on screen and in the PDF.
    const c = [(b[0] + b[2]) / 2, (b[1] + b[3]) / 2];
    return solids.some((rings) => rings.reduce((n, pts) => n + turnsAround(c, pts), 0) !== 0);
  });
}
// A line drawn w to each side (and a hair more: slack), its corners round, its ends round or cut
// square, against a box.
function strokeInBox({ pts, w, round, closed, slack = 0.5 }, b) {
  const r = w + slack;
  const near = ([x, y], d) => Math.hypot(Math.max(b[0] - x, 0, x - b[2]), Math.max(b[1] - y, 0, y - b[3])) <= d;
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i];
    if (near(p, round || closed || (i && i < pts.length - 1) ? r : slack)) return true;
    const q = pts[i + 1];
    if (!q || Math.min(p[0], q[0]) - r > b[2] || Math.max(p[0], q[0]) + r < b[0] || Math.min(p[1], q[1]) - r > b[3] || Math.max(p[1], q[1]) + r < b[1]) continue;
    // Apart if some direction parts them: across the page either way, along the line, or across it.
    const d = Math.hypot(q[0] - p[0], q[1] - p[1]);
    if (d < 1e-9) continue;
    const [ux, uy] = [(q[0] - p[0]) / d, (q[1] - p[1]) / d];
    const c = [(b[0] + b[2]) / 2 - p[0], (b[1] + b[3]) / 2 - p[1]];
    const [hw, hh] = [(b[2] - b[0]) / 2, (b[3] - b[1]) / 2];
    const [mx, my] = [(q[0] - p[0]) / 2, (q[1] - p[1]) / 2];
    const len = d / 2 + slack;
    if (Math.abs(c[0] - mx) > hw + Math.abs(ux) * len + Math.abs(uy) * r) continue;
    if (Math.abs(c[1] - my) > hh + Math.abs(uy) * len + Math.abs(ux) * r) continue;
    if (Math.abs(c[0] * ux + c[1] * uy - d / 2) > len + Math.abs(ux) * hw + Math.abs(uy) * hh) continue;
    if (Math.abs(c[1] * ux - c[0] * uy) > r + Math.abs(uy) * hw + Math.abs(ux) * hh) continue;
    return true;
  }
  return false;
}
// The dashes of a line, each a line of its own.
function dashesOf(pts, dash) {
  const D = dash.length % 2 ? [...dash, ...dash] : dash;
  const out = [];
  let k = 0;
  let left = D[0];
  let cur = [pts[0]];
  for (let i = 1; i < pts.length; i++) {
    const [a, b] = [pts[i - 1], pts[i]];
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    let at = 0;
    while (len - at > left) {
      at += left;
      const p = [a[0] + ((b[0] - a[0]) * at) / len, a[1] + ((b[1] - a[1]) * at) / len];
      if (cur) { cur.push(p); out.push(cur); cur = null; } else cur = [p];
      k = (k + 1) % D.length;
      left = D[k];
    }
    left -= len - at;
    if (cur) cur.push(b);
  }
  if (cur) out.push(cur);
  return out.map(noRepeats);
}
// Without points given twice in a row: a dash that ends right on a corner stops there, square, and
// doesn't turn it.
const noRepeats = (pts) => pts.filter((p, i) => !i || Math.hypot(p[0] - pts[i - 1][0], p[1] - pts[i - 1][1]) > 1e-6);
// How many times a ring goes around a point (counter-clockwise: positive).
function turnsAround(p, P) {
  let n = 0;
  for (let i = 0, j = P.length - 1; i < P.length; j = i++) {
    const [a, b] = [P[j], P[i]];
    if ((a[1] > p[1]) === (b[1] > p[1])) continue;
    if (p[0] < ((b[0] - a[0]) * (p[1] - a[1])) / (b[1] - a[1]) + a[0]) n += b[1] > a[1] ? 1 : -1;
  }
  return n;
}

// Replace Text's note: the replacement text in a small box above the end of the struck-out text.
// Drawn on screen when the markup is hovered or selected (or always, if it.showNote).
export function replaceNotePrims(it) {
  const qs = it.quads || [];
  if (!qs.length || !it.replacement) return [];
  const [bl, br, tr, tl] = qs[qs.length - 1];
  const ul = Math.hypot(br[0] - bl[0], br[1] - bl[1]) || 1;
  const vl = Math.hypot(tl[0] - bl[0], tl[1] - bl[1]) || 1;
  const U = [(br[0] - bl[0]) / ul, (br[1] - bl[1]) / ul];
  const V = [(tl[0] - bl[0]) / vl, (tl[1] - bl[1]) / vl];
  const fs = 9;
  const lines = String(it.replacement).split('\n');
  const w = Math.max(...lines.map((l) => textWidth(l, fs))) + 8;
  const h = lines.length * fs * 1.25 + 6;
  const o = [tr[0] + V[0] * (h + 5), tr[1] + V[1] * (h + 5)]; // top-left of the box
  const M = [U[0], U[1], V[0], V[1], o[0], o[1]];
  const pt = (u, v) => applyM(M, [u, v]);
  const color = it.color || '#1c62b9';
  return [
    { k: 'path', cmds: polyCmds([pt(0, 0), pt(w, 0), pt(w, -h), pt(0, -h)], true), stroke: color, width: 0.75, fill: '#ffffff', fillOpacity: 1 },
    { k: 'path', cmds: [['M', pt(0, -h)], ['L', tr]], stroke: color, width: 0.75 },
    { k: 'text', M, fs, color: '#111111', bg: null, lines: lines.map((s2, i) => ({ u: 4, v: -(3 + fs * 0.85 + i * fs * 1.25), s: s2 })) },
  ];
}

// ---------- links ----------
//
// A link's look (like Bluebeam's link appearance): invisible, a box, an underline or a highlight,
// in any color, width and line style. Invisible links show a faint box on screen only.
export const linkVisible = (it) => !!it.linkStyle && it.linkStyle !== 'none';

function linkPrims(it, rot, screen) {
  const corners = rectCorners(it.rect);
  const hit = screen ? [{ k: 'path', cmds: polyCmds(corners, true), hitFill: true }] : [];
  const color = it.color || '#1c62b9';
  const w = it.width ?? 1;
  const dash = it.lineStyle === 'dashed' ? [3 * Math.max(w, 1), 2 * Math.max(w, 1)] : null;
  switch (it.linkStyle) {
    case 'box':
      return [{ k: 'path', cmds: polyCmds(corners, true), stroke: color, width: w, dash }, ...hit];
    case 'underline': { // along the bottom of the link as the sheet is shown
      const f = frame(it.rect, rot);
      const M = frameMatrix(f.o, rot);
      const y = -f.h + w / 2;
      return [{ k: 'path', cmds: polyCmds([applyM(M, [0, y]), applyM(M, [f.w, y])], false), stroke: color, width: w, dash }, ...hit];
    }
    case 'highlight':
      return [{ k: 'path', cmds: polyCmds(corners, true), fill: color, fillOpacity: it.fillOpacity ?? 0.6, blend: 'multiply', hitFill: true }];
    default:
      return screen ? [{ k: 'path', cmds: polyCmds(corners, true), stroke: '#1c7ed6', width: 0.75, dash: [3, 2], fill: '#1c7ed6', fillOpacity: 0.08, hitFill: true }] : [];
  }
}

// ---------- markup legend ----------
//
// A table of markups, as in Bluebeam: a sample of each kind as drawn, its description (the
// markups' Subject), how many, and the total length/area/volume for measurements. It's worked out
// from the markups every time it's drawn, so it stays up to date.
//
// Where rows come from (it.source):
//   'markups' (default): markups of the same subject and look (type, color, fill, line style) share
//                        a row. Subject is the markup's own, else its tool's name, else its type.
//   'toolset':           one row per tool of a Tool Library set (a copy is kept in it.toolset, so the
//                        legend reads the same on any computer), in the set's order, counting the
//                        markups made with that tool (same subject and type), zero if none yet.
// Which markups count: it.scope 'page' (its own page), 'all', or 'pages' (it.pages, 0-based);
// it.countLayer ('' = any, '__none' = no layer, else that layer's name; NOT it.layer, which is only
// the layer the legend itself sits on, so a legend drawn while a layer is current still counts every
// layer); it.subjects [names] (only markups with those Subjects, as subjectOf names them; none = every
// subject, new ones joining by themselves). Older legends may have markups picked by hand:
// it.only [ids] (a legend of exactly those; it.onlyOut [ids] were in it and unticked), it.exclude
// [ids] (left out of this legend), m.noLegend (a markup left out of every legend).
// Rows can be renamed (it.rowNames[key]) and hidden (it.hiddenRows), sorted (it.sort: '' as found,
// 'az', 'count'), and those with nothing counted left out (it.hideEmpty).
//   'picked':            only the kinds of markup that were selected when it was made (it.picked:
//                        [{ key, name, sample }]), as Bluebeam's legend from selected markups.
// Columns: it.columns, the column keys in order ('symbol', 'desc', 'count', 'qty', or any Markups
// List column, custom ones as 'c:<id>', worked out by the app through setLegendColumnSource);
// older legends have it.legendCols { symbol, desc, count, qty } instead. it.showHeader.
// Style (all optional): color (border), width (border, 0 = none), fill (background, 'none' = clear),
// textColor, titleScale (title size vs. text), titleAlign ('left' | 'center'), titleFill and
// headFill (band colors), grid ('all' | 'rows' | 'none'), stripe (alternate row color), spacing
// (row height factor: 0.8 compact, 1 normal, 1.3 roomy).

const LEGEND_SKIP = new Set(['legend', 'viewport', 'link', 'field', 'ftext', 'fcheck', 'fradio', 'fdrop', 'crop', 'sign', 'cutout', 'snapshot', 'snapcontent', 'cutcontent', 'erasecontent']);
const LINE_LIKE = new Set(['line', 'arrow', 'polyline', 'measure', 'grade', 'polylength', 'radius', 'angle', 'underline', 'strikeout', 'replace']);

// What a markup is called in legends and lists: its Subject, else what it says, else its type.

export function subjectOf(m) {
  if (m.subject) return m.subject;
  if (m.type === 'count') return m.name || 'Count';
  if (m.type === 'underline' && m.squiggly) return 'Squiggly'; // (Bluebeam's name for it)
  if (m.type === 'stamp') return m.text || (m.kind === 'form' && m.lines?.find((l) => l.s?.trim())?.s) || m.name || 'Stamp';
  if (m.type === 'symbol') return symbolById(m.sym)?.name || 'Symbol';
  if (m.type === 'tsym') return tsName(m);
  const lt = linePatternOf(m); // a water line is "Water" in legends and lists
  if (lt?.name) return lt.name;
  return TYPE_NAMES[m.type] || m.type;
}

// The row a markup belongs to (same subject and look).
export const legendKey = (m) => [m.type, subjectOf(m), m.color, m.fill || '', m.lineStyle || '', ...(m.fill && hatchOf(m) ? [m.fillPattern] : [])].join('|');
export const legendCountable = (m) => !LEGEND_SKIP.has(m.type);

// Markups List columns other than the legend's own: the app supplies
// fn(key, markups) -> { head, text, numeric } for a row's markups, and list() -> [{ key, name }].
let extraColumns = { fn: () => null, list: () => [] };
export const setLegendColumnSource = (fn, list) => { extraColumns = { fn, list }; };
export const legendExtraColumns = () => extraColumns.list();

// Which markups count (it.only / it.exclude / m.noLegend are the user's own picks, so a markup can
// be left out of one legend, or of every legend, without changing its Subject or look).
export function legendInScope(it, m) {
  return legendScopeOf(it, m) === 1;
}
// 1: counted; 2: would be counted but was left out of this legend by hand (it.exclude, or no longer
// one of it.only's), so its row can offer it back; 0: not this legend's at all.
export function legendScopeOf(it, m) {
  if (!legendAreaOf(it, m)) return 0;
  // A legend of chosen markups lists those and nothing else (chosen by hand, so counted even if
  // left out of other legends); the ones unticked in it stay offered.
  if (it.only) return it.only.includes(m.id) ? 1 : it.onlyOut?.includes(m.id) ? 2 : 0;
  if (m.noLegend) return 2;
  if (it.exclude?.includes(m.id)) return 2;
  return 1;
}
function legendAreaOf(it, m) {
  if (LEGEND_SKIP.has(m.type) || m.id === 'draft' || m.unsure) return false; // unsure AI markups: not until kept
  if (it.scope === 'pages') { if (!(it.pages || []).includes(m.page)) return false; }
  else if (it.scope !== 'all' && m.page !== it.page) return false;
  if (it.countLayer === '__none' ? !!m.layer : it.countLayer && m.layer !== it.countLayer) return false;
  if (it.types?.length && !it.types.includes(m.type)) return false;
  if (it.subjects && !it.subjects.includes(subjectOf(m))) return false;
  return true;
}
// The markups a legend looks through: one for every page leaves out old sheets kept behind their new
// revision (their markups are on the new sheet too), unless its markups were chosen one by one.
export function legendPool(it, items) {
  if (it.scope !== 'all' || it.only) return items;
  const old = oldSheets(items);
  return old.size ? items.filter((m) => !old.has(m.page)) : items;
}
// Where a new legend of chosen Subjects counts, placed on page `at`: opts.scope 'all' (every page), or
// the pages its Subjects were picked from (opts.pages): its own page when that's where it's placed,
// else those pages, so a legend placed on another sheet still counts the sheet it was built for.
export function newLegendScope(opts, at) {
  if (opts.scope === 'all') return { scope: 'all' };
  const pages = [...new Set(opts.pages || [at])].sort((a, b) => a - b);
  return pages.length === 1 && pages[0] === at ? { scope: 'page' } : { scope: 'pages', pages };
}
// The Subjects a legend could list (its pages and layer, whatever its own Subjects pick), with how
// many of each (a count's markers one by one), in drawing order: [{ name, n }].
export function legendSubjectsOf(it, items) {
  const open = { ...it, subjects: undefined };
  const out = new Map();
  for (const m of legendPool(it, items)) {
    if (!legendAreaOf(open, m)) continue;
    const k = subjectOf(m);
    out.set(k, (out.get(k) || 0) + (m.type === 'count' ? m.pts?.length || 0 : 1));
  }
  return [...out].map(([name, n]) => ({ name, n }));
}

// Every row, hidden ones included (marked .hidden), before the hide/sort options are applied.
export function legendAllRows(it, items) {
  const groups = new Map();
  const pool = legendPool(it, items);
  const add = (g, m, sc) => {
    if (sc === 2) { g.out.push(m); return; } // left out by hand: listed (to tick back) but not counted
    g.members.push(m);
    const info = measureInfo(items, m);
    if (m.type === 'count') g.count += m.pts?.length || 0;
    else g.count += 1;
    if (info && m.type !== 'count' && m.type !== 'angle' && m.type !== 'radius' && m.type !== 'grade' && Number.isFinite(info.value)) {
      g.qty[info.unit] = (g.qty[info.unit] || 0) + info.value;
    }
  };
  if (it.source === 'toolset' && it.toolset) {
    for (const t of it.toolset.tools || []) {
      const key = `tool|${t.name}|${t.item.type}`;
      if (!groups.has(key)) groups.set(key, { key, sample: t.item, name: t.name, count: 0, qty: {}, members: [], out: [] });
    }
    for (const m of pool) {
      const sc = legendScopeOf(it, m);
      if (!sc) continue;
      const g = groups.get(`tool|${m.subject || ''}|${m.type}`);
      if (g) add(g, m, sc);
    }
  } else if (it.groupBy && LEGEND_GROUPS.some(([k]) => k === it.groupBy)) {
    // A tally: markups counted by one of their properties (status, author, color…), one row each.
    for (const m of pool) {
      const sc = legendScopeOf(it, m);
      if (!sc) continue;
      const v = groupValue(it.groupBy, m);
      const key = `by|${it.groupBy}|${v}`;
      if (!groups.has(key)) groups.set(key, { key, sample: m, name: groupNamer(it.groupBy, v, m), count: 0, qty: {}, members: [], out: [] });
      add(groups.get(key), m, sc);
    }
  } else {
    const picked = it.source === 'picked' ? it.picked || [] : null;
    for (const p of picked || []) groups.set(p.key, { key: p.key, sample: p.sample, name: p.name, count: 0, qty: {}, members: [], out: [] });
    for (const m of pool) {
      const sc = legendScopeOf(it, m);
      if (!sc) continue;
      const key = legendKey(m);
      let g = groups.get(key);
      if (!g) {
        if (picked) continue; // only the kinds that were picked
        g = { key, sample: m, name: subjectOf(m), count: 0, qty: {}, members: [], out: [] };
        groups.set(key, g);
      }
      add(g, m, sc);
    }
  }
  const hidden = new Set(it.hiddenRows || []);
  return [...groups.values()].map((g) => ({
    ...g,
    desc: it.rowNames?.[g.key] ?? g.name,
    hidden: hidden.has(g.key),
    qtyText: qtyText(g.qty),
  }));
}

// What a legend can count markups by (besides Subject and look, the default).
export const LEGEND_GROUPS = [['type', 'Kind of markup'], ['subject', 'Subject'], ['status', 'Status'], ['author', 'Author'],
  ['layer', 'Layer'], ['color', 'Color'], ['text', 'Text (stamps, notes, callouts)']];
function groupValue(by, m) {
  switch (by) {
    case 'type': return m.type;
    case 'subject': return subjectOf(m);
    case 'status': return m.status || '';
    case 'author': return m.author || '';
    case 'layer': return m.layer || '';
    case 'color': return (m.color || '').toLowerCase();
    case 'text': return String(m.type === 'stamp' ? (m.kind === 'form' ? formSummary(m) : [m.text, m.sub].filter(Boolean).join(' ')) || m.name || '' : m.text || (m.seq ? seqTextOf(m) : '')).replace(/\s+/g, ' ').trim();
    default: return '';
  }
}
// The app names the groups (status names, color names…); this default is plain.
let groupNamer = (by, v, m) => (by === 'type' ? TYPE_NAMES[v] || v : v || (by === 'status' ? 'No status' : by === 'layer' ? 'No layer' : by === 'text' ? '(no text)' : '—'));
export const setLegendGroupNamer = (fn) => { const base = groupNamer; groupNamer = (by, v, m) => fn(by, v, m) ?? base(by, v, m); };

const qtyText = (qty) => Object.entries(qty).map(([u, v]) => `${v.toLocaleString('en-US', { maximumFractionDigits: 2 })} ${u}`).join(', ');

// The totals row: every shown row's count added up, and its measurements added up per unit
// (lengths with lengths, areas with areas). Shown when there are two or more rows, unless turned
// off (it.showTotals === false).
export function legendTotals(it, rows) {
  if (it.showTotals === false || rows.length < 2) return null;
  const qty = {};
  let count = 0;
  for (const r of rows) {
    count += r.count;
    for (const [u, v] of Object.entries(r.qty)) qty[u] = (qty[u] || 0) + v;
  }
  return { desc: 'Total', count, qty, qtyText: qtyText(qty), members: rows.flatMap((r) => r.members), total: true };
}

// The rows the legend shows.
export function legendRows(it, items) {
  // A row whose markups were all left out by hand isn't shown, except where empty rows are the point
  // (a tool set's or picked kinds' rows show at 0 unless Hide rows with none is on).
  const keepEmpty = it.source === 'toolset' || it.source === 'picked';
  let rows = legendAllRows(it, items).filter((r) => !r.hidden && !(it.hideEmpty && !r.count) && (keepEmpty || !(r.out?.length && !r.members.length)));
  if (it.sort === 'az') rows = rows.sort((a, b) => a.desc.localeCompare(b.desc, undefined, { numeric: true }));
  else if (it.sort === 'count') rows = rows.sort((a, b) => b.count - a.count);
  return rows;
}

export const LEGEND_BASE_COLS = [
  { id: 'symbol', head: 'Symbol' },
  { id: 'desc', head: 'Description', text: (r) => r.desc },
  { id: 'count', head: 'Count', text: (r) => String(r.count) },
  { id: 'qty', head: 'Quantity', text: (r) => r.qtyText },
];
// The legend's column keys, in order.
export function legendColumnKeys(it) {
  if (Array.isArray(it.columns)) return it.columns;
  const on = { ...(it.legendCols || {}) };
  if (it.showQty === false) on.qty = false;
  return LEGEND_BASE_COLS.map((c) => c.id).filter((k) => on[k] !== false);
}
function legendColumn(key) {
  const base = LEGEND_BASE_COLS.find((c) => c.id === key);
  if (base) return base;
  const probe = extraColumns.fn(key, []);
  if (!probe) return null;
  const value = (r) => { const v = extraColumns.fn(key, r.members || []); return !v || (r.total && !v.numeric) ? null : v; };
  // parts: the added-up numbers behind the text ([{ v, u, d }]), for Copy as table
  return { id: key, head: probe.head, text: (r) => value(r)?.text || '', parts: (r) => value(r)?.parts || null };
}

// Size of the legend table (pt) as shown upright, and its column layout.
export function legendLayout(it, items) {
  const fs = it.fontSize || 8;
  const rows = legendRows(it, items);
  const totals = legendTotals(it, rows);
  let cols = legendColumnKeys(it).map(legendColumn).filter((c) => c && (c.id !== 'qty' || rows.some((r) => r.qtyText)));
  if (!cols.length) cols = [LEGEND_BASE_COLS[1]];
  const showHeader = it.showHeader !== false;
  const pad = fs * 0.6;
  const rowH = fs * 2 * (it.spacing || 1);
  const bw = (t) => textWidth(t, fs) * 1.08;
  const widths = cols.map((c) => (c.id === 'symbol' ? fs * 3.5 + pad * 2
    : Math.max(showHeader ? bw(c.head) : 0, ...rows.map((r) => textWidth(c.text(r), fs)), totals ? bw(c.text(totals)) : 0, fs) + pad * 2));
  const title = (it.title ?? 'Legend').trim();
  const titleFs = fs * (it.titleScale || 1.25);
  const titleH = title ? titleFs * 1.92 * Math.max(1, it.spacing || 1) : 0;
  const w = Math.max(widths.reduce((a, b) => a + b, 0), title ? textWidth(title, titleFs, true) + pad * 2 : 0);
  const grow = cols.findIndex((c) => c.id === 'desc'); // any spare width goes to the description
  widths[grow >= 0 ? grow : widths.length - 1] += w - widths.reduce((a, b) => a + b, 0);
  const headH = showHeader ? rowH : 0;
  const h = titleH + headH + rowH * (Math.max(rows.length, 1) + (totals ? 1 : 0));
  return { fs, rows, totals, cols, widths, showHeader, headH, pad, rowH, title, titleFs, titleH, w, h, showQty: cols.some((c) => c.id === 'qty') };
}

// Stamps, symbols, count markers, notes, flags and true-scale symbols: the legend shows the markup
// itself, shrunk to fit the row and kept in proportion (as Bluebeam's legend does), not just a
// patch of its color.
const LEGEND_AS_ITSELF = new Set(['stamp', 'symbol', 'count', 'note', 'flag', 'tsym']);
function legendItself(m, M, x0, y0, w, h, rot, items) {
  // A row of a tool set or of picked kinds can have a sample with no place on the sheet (the
  // tool's look, before any is placed): it gets one, as its size matters only for its proportions.
  let it;
  if (m.type === 'count') {
    it = { ...m, pts: [m.pts?.[0] || [0, 0]], numbered: false, showName: false }; // one marker, no number
  } else if (m.type === 'tsym') {
    if (!m.pts?.[0]) return null; // its size comes from the scale where it's placed
    it = { ...m, angle: 0 }; // upright in the legend
  } else {
    it = { ...m, angle: 0 }; // upright in the legend
    if (!m.rect) {
      // (a picture or review stamp not placed yet: its artwork or form isn't at hand, so it keeps the swatch)
      if (m.type === 'stamp' && m.kind !== 'text') return null;
      const sb = m.type === 'symbol' ? (m.parts ? m.box : symbolById(m.sym)?.box) : null;
      const asp = m.aspect > 0 ? m.aspect : sb?.[0] > 0 && sb?.[1] > 0 ? sb[0] / sb[1] : m.type === 'flag' ? 3 : m.type === 'note' ? 1 : 3;
      const hh = m.type === 'note' ? 20 : m.type === 'flag' ? 14 : 40;
      it.rect = rot % 180 ? [0, 0, hh, hh * asp] : [0, 0, hh * asp, hh];
    } else if (m.type === 'stamp' && m.angle) {
      // A turned stamp's rect is the box around it as turned: draw it unturned, at its own size
      // (so its border and lettering keep their proportions).
      const sf = stampFrame(m, rot);
      const [a, b] = rot % 180 ? [sf.h, sf.w] : [sf.w, sf.h];
      it.rect = [m.rect[0], m.rect[1], m.rect[0] + a, m.rect[1] + b];
    }
  }
  let prims;
  try { prims = primitives(it, { rot, items: m.type === 'tsym' ? items : [] }); } catch { return null; }
  const pts = primPoints(prims);
  if (!prims.length || !pts.length) return null;
  const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
  const [px0, py0, px1, py1] = [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
  const cell = bbox4([applyM(M, [x0, y0]), applyM(M, [x0 + w, y0 - h])]);
  const pw = px1 - px0, ph = py1 - py0;
  if (!(pw > 0 || ph > 0)) return null;
  const s = Math.min(pw > 0 ? (cell[2] - cell[0]) / pw : Infinity, ph > 0 ? (cell[3] - cell[1]) / ph : Infinity);
  if (!Number.isFinite(s) || s <= 0) return null;
  const T = [s, 0, 0, s, (cell[0] + cell[2]) / 2 - s * (px0 + px1) / 2, (cell[1] + cell[3]) / 2 - s * (py0 + py1) / 2];
  return prims.map((p) => {
    const q = { ...p };
    delete q.hitFill; // the legend's own background is what's clicked
    if (p.k === 'path') {
      q.cmds = p.cmds.map(([op, ...ps]) => [op, ...ps.map((pt) => applyM(T, pt))]);
      if (p.width) q.width = Math.max(0.25, p.width * s);
      if (p.dash) q.dash = p.dash.map((d) => Math.max(0.5, d * s));
      if (p.patternScale) q.patternScale = p.patternScale * s;
      if (p.hatchGap) q.hatchGap = Math.max(1, p.hatchGap * s);
    } else if (p.k === 'text') { // same turn, letters s times the size (as the screen draws text by fs)
      q.M = [p.M[0], p.M[1], p.M[2], p.M[3], ...applyM(T, [p.M[4], p.M[5]])];
      q.fs = p.fs * s;
      q.lines = p.lines.map((l) => ({ ...l, u: l.u * s, v: l.v * s }));
      if (p.outline) q.outline = p.outline * s;
      if (p.bg?.r) q.bg = { ...p.bg, r: p.bg.r.map((n) => n * s) };
    }
    else if (p.k === 'xobj') { q.M = mulM(T, p.M || frameMatrix(p.o, p.rot)); }
    return q;
  });
}

function legendSample(m, M, x0, y0, w, h) {
  const P2 = (u, v) => applyM(M, [x0 + u * w, y0 - v * h]);
  const color = m.type === 'highlight' ? (m.color || '#ffd43b') : m.color || '#e03131';
  const lw = Math.min(m.width ?? 1, 3);
  const pat = linePatternOf(m);
  const base = pat ? { stroke: color, width: lw, dash: null, pattern: pat, patternScale: Math.min(1, h / 7) } : { stroke: color, width: lw, dash: dashFor(lineStyleOf(m), lw) };
  if (m.type === 'highlight') return [{ k: 'path', cmds: polyCmds([P2(0, 0.25), P2(1, 0.25), P2(1, 0.75), P2(0, 0.75)], true), fill: color, fillOpacity: 0.5 }];
  if (m.type === 'count') {
    const c = P2(0.5, 0.5);
    const r = h * 0.3;
    return [{ k: 'path', cmds: ellipseCmds([c[0] - r, c[1] - r, c[0] + r, c[1] + r]), fill: color, fillOpacity: 1 }];
  }
  if (LINE_LIKE.has(m.type)) {
    const ends = m.type === 'arrow' ? lineEnd(P2(0, 0.5), P2(1, 0.5), 'closed', color, lw) : null;
    return [{ k: 'path', cmds: polyCmds([P2(0, 0.5), ends ? ends.base : P2(1, 0.5)], false), ...base }, ...(ends ? ends.prims : [])];
  }
  const box = [P2(0, 0.1), P2(1, 0.1), P2(1, 0.9), P2(0, 0.9)];
  const fill = m.fill ? { fill: m.fill, fillOpacity: m.fillOpacity ?? 1, ...(hatchOf(m) ? { ...hatchPrim(m.fillPattern, m.hatchSpec), hatchGap: Math.max(1.5, h / 5) } : {}) } : {};
  if (m.type === 'cloud' || m.type === 'cloudplus') return [{ k: 'path', cmds: scallopCmds(box, h * 0.35), ...base, ...fill }];
  if (m.type === 'ellipse') return [{ k: 'path', cmds: ellipseCmds(bbox4(box)), ...base, ...fill }];
  return [{ k: 'path', cmds: polyCmds(box, true), ...base, ...fill }];
}
const bbox4 = (pts) => [Math.min(...pts.map((p) => p[0])), Math.min(...pts.map((p) => p[1])), Math.max(...pts.map((p) => p[0])), Math.max(...pts.map((p) => p[1]))];

// Text on a dark band turns white so it stays readable.
function isDark(hex) {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex || '');
  if (!m) return false;
  const n = parseInt(m[1], 16);
  const [r, g, b] = [n >> 16, (n >> 8) & 255, n & 255].map((c) => { const v = c / 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b < 0.25;
}

function legendPrims(it, rot, items) {
  const L = legendLayout(it, items);
  const f = frame(it.rect, rot);
  const M = frameMatrix(f.o, rot);
  const at = (u, v) => applyM(M, [u, v]);
  const ink = it.textColor || '#111111';
  const grid = it.grid || 'all';
  const lineCol = '#555555';
  const box = polyCmds([at(0, 0), at(L.w, 0), at(L.w, -L.h), at(0, -L.h)], true);
  const clear = it.fill === 'none';
  // Background (also what a click on the legend hits), then bands, text and rules, border on top.
  const P = [{ k: 'path', cmds: box, fill: clear ? '#ffffff' : it.fill || '#ffffff', fillOpacity: clear ? 0 : 1, hitFill: true }];
  const band = (y1, y2, color) => P.push({ k: 'path', cmds: polyCmds([at(0, y1), at(L.w, y1), at(L.w, y2), at(0, y2)], true), fill: color, fillOpacity: 1 });
  const rule = (y, width, color = lineCol) => { if (grid !== 'none') P.push({ k: 'path', cmds: polyCmds([at(0, y), at(L.w, y)], false), stroke: color, width }); };
  const text = (u, v, s, bold = false, fs = L.fs, on = null) => ({ k: 'text', M, fs, color: isDark(on) ? '#ffffff' : ink, bold, bg: null, lines: [{ u, v, s }] });
  let y = 0;
  if (L.title) {
    if (it.titleFill) band(0, -L.titleH, it.titleFill);
    const tw = textWidth(L.title, L.titleFs, true);
    const u = it.titleAlign === 'center' ? Math.max(L.pad, (L.w - tw) / 2) : L.pad;
    P.push(text(u, -(L.titleH / 2 + L.titleFs * 0.35), L.title, true, L.titleFs, it.titleFill));
    y = -L.titleH;
    rule(y, 0.75);
  }
  const top = y;
  const xs = L.widths.reduce((a, c) => [...a, a[a.length - 1] + c], [0]);
  const base = (yy) => yy - L.rowH / 2 - L.fs * 0.32;
  if (L.showHeader) {
    if (it.headFill) band(y, y - L.rowH, it.headFill);
    L.cols.forEach((c, i) => P.push(text(xs[i] + L.pad, base(y), c.head, true, L.fs, it.headFill)));
    y -= L.rowH;
    rule(y, 0.75);
  }
  L.rows.forEach((r, n) => {
    if (it.stripe && n % 2 === 1) band(y, y - L.rowH, it.stripe);
    L.cols.forEach((c, i) => {
      if (c.id === 'symbol') {
        const cw = L.widths[i] - L.pad * 2;
        // A stamp, symbol or count marker as itself, with a little more of the row's height. Not in
        // a tally (by author, status…): one markup's look would stand for a mix of kinds.
        const tall = L.rowH * 0.8;
        // (drawn from a placed one when there is one: a tool set's row has only the tool's look)
        const sm = r.members?.find((x) => x.type === r.sample?.type) || r.sample;
        const own = !it.groupBy && LEGEND_AS_ITSELF.has(sm?.type) ? legendItself(sm, M, xs[i] + L.pad, y - (L.rowH - tall) / 2, cw, tall, rot, items) : null;
        const sh = Math.min(L.rowH * 0.6, L.fs * 1.2);
        P.push(...(own || legendSample(r.sample, M, xs[i] + L.pad, y - (L.rowH - sh) / 2, cw, sh)));
      } else P.push(text(xs[i] + L.pad, base(y), c.text(r), false, L.fs, n % 2 === 1 ? it.stripe : null));
    });
    y -= L.rowH;
    rule(y, 0.5, '#bbbbbb');
  });
  if (L.totals) {
    rule(y, 1.25);
    L.cols.forEach((c, i) => { if (c.id !== 'symbol') P.push(text(xs[i] + L.pad, base(y), c.text(L.totals), true)); });
    y -= L.rowH;
  }
  if (!L.rows.length) P.push(text(L.pad, base(y), it.source === 'toolset' ? 'No markups from this tool set yet' : 'No markups yet'));
  if (grid === 'all') for (const x of xs.slice(1, -1)) P.push({ k: 'path', cmds: polyCmds([at(x, top), at(x, -L.h)], false), stroke: lineCol, width: 0.5 });
  if ((it.width ?? 1) > 0) P.push({ k: 'path', cmds: box, stroke: it.color || '#333333', width: it.width ?? 1 });
  return P;
}
