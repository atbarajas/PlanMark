// Where a page's letters are, read by PDF.js and not by the code that rewrites pages (redact.js), so
// that one can check the other:
//   - Redact's safety check (redactChecked), both ways round. What should stay: every letter away
//     from the boxes must still be there, within a point of where it was, and the drawing must look the
//     same there. What should go: no letter,
//     line, picture or shading may be left under a box, nor a redacted word out of sight. If not, nothing is
//     handed back: the PDF stays as it was and the message says which page it was.
//   - the letters at a box's edge (cutWords): a box takes every letter it touches, whole, so a label
//     that crosses its edge loses its end. The Apply window names them first.
import * as pdfjsLib from '../vendor/pdf.min.mjs';
import { applyRedactions, polyMeetsBox, narrowView, outOfView } from './redact.js';
import { mul, apply } from './textedit.js'; // (also loads fontkit)

const { OPS } = pdfjsLib;
const { fontkit } = self;
const START = { font: null, size: 0, tc: 0, tw: 0, th: 1, tl: 0, ts: 0 };
const norm = (r) => [Math.min(r[0], r[2]), Math.min(r[1], r[3]), Math.max(r[0], r[2]), Math.max(r[1], r[3])];

// Every letter a page draws, in drawing order, also those in forms and those that don't show:
// [{ ch, x, y, quad, size, run }]; x, y: where it stands, quad: the space it takes, run: which piece
// of text it's from. (Page space, like markups. Spaces are left out.)
// unseen: it's there but can't be seen (see-through, invisible text, a layer that's off).
// Where it's known: ink: the box around what the letter really draws, hidden: a clip or the sheet's
// edge keeps it out of sight, buried: well out of it.
export async function pageLetters(pdf, index) {
  return (await readPage(pdf, index)).letters;
}

// The box around a font's letter as drawn, for text of size 1: null if it can't be told (a font that
// isn't in the PDF), or it draws nothing.
const inks = new WeakMap();
function inkBox(font, g) {
  if (!inks.has(font)) inks.set(font, new Map());
  const known = inks.get(font);
  const id = font.isType3Font ? g.operatorListId : g.fontChar;
  if (known.has(id)) return known.get(id);
  let box = null;
  try {
    if (font.isType3Font) {
      const pts = drawnBy(font.charProcOperatorList?.[id], font.fontMatrix);
      if (pts.length) box = around(pts);
    } else if (font.data) {
      font.program ||= fontkit.create(font.data);
      const b = font.program.glyphForCodePoint(id.codePointAt(0)).bbox;
      const k = 1 / font.program.unitsPerEm;
      if (b.maxX > b.minX && b.maxY > b.minY) box = [b.minX * k, b.minY * k, b.maxX * k, b.maxY * k];
    }
  } catch { /* a font that can't be read: its letters go by where they stand */ }
  known.set(id, box);
  return box;
}
const around = (pts) => { const xs = pts.map((p) => p[0]); const ys = pts.map((p) => p[1]); return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)]; };
const corners = (b) => [[b[0], b[1]], [b[2], b[1]], [b[2], b[3]], [b[0], b[3]]];
const UNIT = corners([0, 0, 1, 1]);
const PICTURES = new Set([OPS.paintImageXObject, OPS.paintInlineImageXObject, OPS.paintImageMaskXObject, OPS.paintSolidColorImageMask]);
// Points around what a letter's own little drawing paints.
function drawnBy(list, m0) {
  const pts = [];
  let m = m0;
  const stack = [];
  (list?.fnArray || []).forEach((fn, i) => {
    const a = list.argsArray[i];
    if (fn === OPS.save) stack.push(m);
    else if (fn === OPS.restore) m = stack.pop() || m;
    else if (fn === OPS.transform) m = mul(m, a);
    else if (fn === OPS.paintFormXObjectBegin) { stack.push(m); if (a[0]) m = mul(m, a[0]); }
    else if (fn === OPS.paintFormXObjectEnd) m = stack.pop() || m;
    else if (fn === OPS.constructPath) { const b = a[2]; if (b[0] <= b[2]) for (const p of corners(b)) pts.push(apply(m, p)); }
    else if (PICTURES.has(fn)) for (const p of UNIT) pts.push(apply(m, p));
  });
  return pts;
}

// How much of a shape a box covers, 0 to 1. (One with no width or height: whether its middle is in it.)
function covered(quad, r) {
  const size = (pts) => Math.abs(pts.reduce((n, p, i) => { const q = pts[(i + 1) % pts.length]; return n + p[0] * q[1] - q[0] * p[1]; }, 0)) / 2;
  const whole = size(quad);
  if (whole < 1e-6) { const x = (quad[0][0] + quad[2][0]) / 2; const y = (quad[0][1] + quad[2][1]) / 2; return x > r[0] && x < r[2] && y > r[1] && y < r[3] ? 1 : 0; }
  let left = quad;
  for (const [k, at, sign] of [[0, r[0], 1], [0, r[2], -1], [1, r[1], 1], [1, r[3], -1]]) {
    const out = [];
    left.forEach((p, i) => {
      const q = left[(i + 1) % left.length];
      const dp = (p[k] - at) * sign;
      const dq = (q[k] - at) * sign;
      if (dp >= 0) out.push(p);
      if ((dp > 0 && dq < 0) || (dp < 0 && dq > 0)) { const t = dp / (dp - dq); out.push([p[0] + t * (q[0] - p[0]), p[1] + t * (q[1] - p[1])]); }
    });
    left = out;
    if (left.length < 3) return 0;
  }
  return size(left) / whole;
}

// Whether a line from p to q runs inside a box.
function lineIn(p, q, r) {
  let t0 = 0;
  let t1 = 1;
  for (const k of [0, 1]) {
    const d = q[k] - p[k];
    if (Math.abs(d) < 1e-9) { if (p[k] <= r[k] || p[k] >= r[k + 2]) return false; continue; }
    const a = (r[k] - p[k]) / d;
    const b = (r[k + 2] - p[k]) / d;
    t0 = Math.max(t0, Math.min(a, b));
    t1 = Math.min(t1, Math.max(a, b));
  }
  return t0 < t1;
}

// A straight piece of a line as wide as it's drawn, with its end if that isn't cut square.
function lineShape(p, q, { ctm, lw, cap }, first, last) {
  const det = ctm[0] * ctm[3] - ctm[1] * ctm[2];
  if (Math.abs(det) < 1e-12) return null;
  const back = ([x, y]) => [(ctm[3] * (x - ctm[4]) - ctm[2] * (y - ctm[5])) / det, (ctm[0] * (y - ctm[5]) - ctm[1] * (x - ctm[4])) / det];
  const [a, b] = [back(p), back(q)];
  const l = Math.hypot(b[0] - a[0], b[1] - a[1]);
  if (l < 1e-9) return null;
  const h = Math.abs(lw) / 2;
  const d = [((b[0] - a[0]) / l) * h, ((b[1] - a[1]) / l) * h];
  if (cap === 2 && first) { a[0] -= d[0]; a[1] -= d[1]; }
  if (cap === 2 && last) { b[0] += d[0]; b[1] += d[1]; }
  return [[a[0] - d[1], a[1] + d[0]], [b[0] - d[1], b[1] + d[0]], [b[0] + d[1], b[1] - d[0]], [a[0] + d[1], a[1] - d[0]]].map((x) => apply(ctm, x));
}
const LINES = new Set([OPS.stroke, OPS.closeStroke, OPS.fillStroke, OPS.eoFillStroke, OPS.closeFillStroke, OPS.closeEOFillStroke]);
const CLOSED = new Set([OPS.closeStroke, OPS.closeFillStroke, OPS.closeEOFillStroke]);

// Whether shading has something under one of the boxes. ir: as PDF.js has it, m: from its space to the page.
// (Colors made by a formula run on for ever: view, what the clips let show of them.)
function shadingUnder(ir, m, boxes, view) {
  if (ir?.[0] === 'Mesh') {
    const [, , at, , figures] = ir;
    const p = (i) => apply(m, [at[i], at[i + 1]]);
    const hit = (a, b, c) => { const t = [p(a), p(b), p(c)]; return Math.abs((t[1][0] - t[0][0]) * (t[2][1] - t[0][1]) - (t[2][0] - t[0][0]) * (t[1][1] - t[0][1])) > 1e-6 && boxes.some((r) => polyMeetsBox(t, r)); };
    return figures.some(({ type, coords: c, verticesPerRow: w }) => {
      if (type !== 'lattice') { for (let i = 0; i + 2 < c.length; i += 3) if (hit(c[i], c[i + 1], c[i + 2])) return true; return false; }
      for (let i = 0; i + w < c.length; i++) if (i % w < w - 1 && (hit(c[i], c[i + 1], c[i + w]) || hit(c[i + 1], c[i + w + 1], c[i + w]))) return true;
      return false;
    });
  }
  if (ir?.[0] !== 'RadialAxial' || !view) return false;
  const v = ir[2] ? narrowView(view, [corners(norm(ir[2])).map((p) => apply(m, p))]) : view;
  return boxes.some((r) => !outOfView(v, corners(r), 0));
}

// A page read by PDF.js: { letters (see pageLetters), left }. left: what `boxes` have under them that isn't
// text: 'lines', 'a picture' or 'shading', or null. The boxes' own fill doesn't count, nor a picture of one color.
async function readPage(pdf, index, boxes = [], sheet = null) {
  const page = await pdf.getPage(index + 1);
  const layers = await pdf.getOptionalContentConfig();
  const marked = []; // (marked content open: whether each is a layer that's off)
  const clear = (v) => v < 0.004;
  const { fnArray, argsArray } = await page.getOperatorList({ annotationMode: pdfjsLib.AnnotationMode.DISABLE });
  const fonts = new Map();
  for (let i = 0; i < fnArray.length; i++) {
    const names = fnArray[i] === OPS.setFont ? [argsArray[i][0]] : fnArray[i] === OPS.setGState ? argsArray[i][0].filter(([k]) => k === 'Font').map(([, v]) => v[0]) : [];
    for (const nm of names) if (nm && !fonts.has(nm)) fonts.set(nm, await new Promise((ok) => { page.commonObjs.get(nm, ok); }));
  }
  const out = [];
  let left = null;
  let clip = false;
  let evenOdd = false;
  // (a little inside each box: what ends right at its edge isn't under it)
  const inner = boxes.filter((r) => Math.min(r[2] - r[0], r[3] - r[1]) > 2).map((r) => [r[0] + 0.5, r[1] + 0.5, r[2] - 0.5, r[3] - 0.5]);
  const shading = (id) => new Promise((ok) => { (id.startsWith('g_') ? page.commonObjs : page.objs).get(id, ok); });
  const path = (ops, c) => {
    // Its outlines, in points along the way (a curve by its ends and the points that shape it).
    const subs = [];
    let k = 0;
    const next = () => { const p = apply(gs.ctm, [c[k], c[k + 1]]); k += 2; return p; };
    for (const op of ops) {
      if (op === OPS.moveTo) subs.push([next()]);
      else if (op === OPS.rectangle) { const [x, y, w, h] = c.slice(k, k + 4); k += 4; subs.push(corners([x, y, x + w, y + h]).map((p) => apply(gs.ctm, p))); subs[subs.length - 1].box = true; } else if (op === OPS.closePath) continue;
      else { if (!subs.length) subs.push([]); const n = op === OPS.lineTo ? 1 : op === OPS.curveTo ? 3 : 2; for (let i = 0; i < n; i++) { const p = next(); p.off = i < n - 1; subs[subs.length - 1].push(p); } }
    }
    return subs;
  };
  const underBox = (subs, line, closed) => {
    if (left || !inner.length) return;
    const own = subs.length === 1 && subs[0].box && around(subs[0]);
    if (own && boxes.some((r) => own[0] >= r[0] - 0.1 && own[1] >= r[1] - 0.1 && own[2] <= r[2] + 0.1 && own[3] <= r[3] + 0.1)) return; // (a box's own fill)
    for (const pts of subs) {
      const on = pts.filter((p) => !p.off);
      if (pts.box || (closed && on.length > 2)) on.push(on[0]);
      for (let i = 1; i < on.length; i++) {
        if (inner.some((r) => lineIn(on[i - 1], on[i], r))) { left = 'lines'; return; }
        // (a line is as wide as it's drawn: its sides count too)
        const wide = line && lineShape(on[i - 1], on[i], gs, i === 1 && !closed, i === on.length - 1 && !closed);
        if (wide && inner.some((r) => polyMeetsBox(wide, r))) { left = 'lines'; return; }
      }
    }
  };
  let drawing = null; // the path being drawn, until it's painted or made a clip
  let gs = { ...START, tr: 0, ca: 1, CA: 1, gone: false, lw: 1, cap: 0, ctm: [1, 0, 0, 1, 0, 0], base: [1, 0, 0, 1, 0, 0], view: { box: sheet || page.view, paths: [] } };
  const stack = [];
  let tm = [1, 0, 0, 1, 0, 0];
  let tlm = tm;
  let run = 0;
  const save = () => stack.push({ ...gs });
  const restore = () => { if (stack.length) gs = stack.pop(); };
  const line = (x, y) => { tlm = mul(tlm, [1, 0, 0, 1, x, y]); tm = tlm; };
  // (there, but not to be seen: see-through, invisible text, or on a layer that's off)
  const unseen = (font) => {
    if (gs.gone || marked.includes(true)) return true;
    if (font.isType3Font) return clear(gs.ca);
    const how = gs.tr % 4;
    return how === 3 || (how === 0 ? clear(gs.ca) : how === 1 ? clear(gs.CA) : clear(gs.ca) && clear(gs.CA));
  };
  const show = (glyphs) => {
    const font = fonts.get(gs.font);
    if (!font || !glyphs) return;
    const em = gs.size * (font.fontMatrix?.[0] || 0.001);
    const trm = mul(gs.ctm, tm);
    const down = !!font.vertical;
    let at = 0; // along the line
    run++;
    for (const g of glyphs) {
      if (typeof g === 'number') { at -= (g / 1000) * gs.size * (down ? 1 : gs.th); continue; }
      if (!g) continue;
      const more = gs.tc + (g.isSpace ? gs.tw : 0);
      let quad; let step; let o;
      if (down) {
        const v = g.vmetric || font.defaultVMetrics || [-1000, 0, 0];
        const cell = v[0] * em; // (down the page: negative)
        step = cell + more;
        const half = (g.width * em) / 2 + gs.size * 0.1;
        o = [0, at];
        quad = [[-half, at + cell], [half, at + cell], [half, at], [-half, at]];
      } else {
        const w = g.width * em * gs.th;
        step = w + more * gs.th;
        o = [at, gs.ts];
        quad = [[at, gs.ts - gs.size * 0.25], [at + w, gs.ts - gs.size * 0.25], [at + w, gs.ts + gs.size * 0.95], [at, gs.ts + gs.size * 0.95]];
      }
      const ch = g.unicode || g.fontChar || '';
      if (!g.isSpace && ch.trim()) {
        const [x, y] = apply(trm, o);
        const q = quad.map((p) => apply(trm, p));
        const b = down ? null : inkBox(font, g);
        const ink = b && corners(b).map((p) => apply(trm, [at + p[0] * gs.size * gs.th, gs.ts + p[1] * gs.size]));
        const shape = (font.isType3Font && ink) || q;
        // (drawn with no width or no height at all: it shows nothing)
        const none = Math.abs((trm[0] * trm[3] - trm[1] * trm[2]) * gs.size * gs.size * gs.th) < 1e-6;
        const size = Math.hypot(q[3][0] - q[0][0], q[3][1] - q[0][1]) / 1.2;
        out.push({ ch, x, y, quad: q, size, run, ink, blank: !!font.isType3Font && !b, unseen: unseen(font), hidden: none || outOfView(gs.view, shape, 0.25), buried: none || outOfView(gs.view, shape, 0.6 + 0.35 * size) });
      }
      at += step;
    }
    tm = mul(tm, down ? [1, 0, 0, 1, 0, at] : [1, 0, 0, 1, at, 0]);
  };
  for (let i = 0; i < fnArray.length; i++) {
    const a = argsArray[i];
    switch (fnArray[i]) {
      case OPS.save: save(); break;
      case OPS.restore: restore(); break;
      case OPS.transform: gs.ctm = mul(gs.ctm, a); break;
      case OPS.paintFormXObjectBegin: save(); if (a[0]) gs.ctm = mul(gs.ctm, a[0]); gs.base = gs.ctm; if (a[1]) gs.view = narrowView(gs.view, [corners(a[1]).map((p) => apply(gs.ctm, p))]); break;
      // (its matrix comes again with the form inside it, its edge only here)
      case OPS.beginGroup: save(); if (clear(gs.ca)) gs.gone = true; gs.ca = 1; gs.CA = 1; if (a[0]?.bbox) { const m = a[0].matrix ? mul(gs.ctm, a[0].matrix) : gs.ctm; gs.view = narrowView(gs.view, [corners(a[0].bbox).map((p) => apply(m, p))]); } break;
      case OPS.clip: case OPS.eoClip: clip = true; evenOdd = fnArray[i] === OPS.eoClip; break;
      case OPS.setTextRenderingMode: [gs.tr] = a; break;
      case OPS.beginMarkedContent: marked.push(false); break;
      case OPS.beginMarkedContentProps: marked.push(a[0] === 'OC' && !layers.isVisible(a[1])); break;
      case OPS.endMarkedContent: marked.pop(); break;
      case OPS.setLineWidth: [gs.lw] = a; break;
      case OPS.setLineCap: [gs.cap] = a; break;
      case OPS.constructPath: drawing = [...(drawing || []), ...path(a[0], a[1])]; break;
      case OPS.stroke: case OPS.closeStroke: case OPS.fill: case OPS.eoFill: case OPS.fillStroke: case OPS.eoFillStroke:
      case OPS.closeFillStroke: case OPS.closeEOFillStroke: case OPS.endPath:
        if (drawing && fnArray[i] !== OPS.endPath) underBox(drawing, LINES.has(fnArray[i]), CLOSED.has(fnArray[i]));
        if (clip && drawing) gs.view = narrowView(gs.view, drawing, evenOdd);
        clip = false; drawing = null; break;
      case OPS.shadingFill:
        if (!left && inner.length && a[0] && shadingUnder(await shading(a[0]), gs.ctm, inner, gs.view)) left = 'shading';
        break;
      // (shading as a color: where it's painted is checked with the shapes; its own numbers, here)
      case OPS.setFillColorN: case OPS.setStrokeColorN:
        if (!left && inner.length && a[0] === 'Shading' && shadingUnder(await shading(a[1]), a[2] ? mul(gs.base, a[2]) : gs.base, inner, null)) left = 'shading';
        break;
      case OPS.paintImageXObject: case OPS.paintInlineImageXObject:
        if (!left && await pictureUnder(page, a[0], gs.ctm, inner)) left = 'a picture';
        break;
      case OPS.paintFormXObjectEnd: case OPS.endGroup: restore(); break;
      case OPS.setGState: for (const [k, v] of a[0]) { if (k === 'Font') [gs.font, gs.size] = v; else if (k === 'LW') gs.lw = v; else if (k === 'LC') gs.cap = v; else if (k === 'ca' || k === 'CA') gs[k] = v; } break;
      case OPS.beginText: tm = [1, 0, 0, 1, 0, 0]; tlm = tm; break;
      case OPS.setFont: [gs.font, gs.size] = a; break;
      case OPS.setCharSpacing: [gs.tc] = a; break;
      case OPS.setWordSpacing: [gs.tw] = a; break;
      case OPS.setHScale: gs.th = a[0] / 100; break;
      case OPS.setLeading: [gs.tl] = a; break;
      case OPS.setTextRise: [gs.ts] = a; break;
      case OPS.setTextMatrix: tlm = Array.from(Array.isArray(a[0]) ? a[0] : a); tm = tlm; break;
      case OPS.moveText: line(a[0], a[1]); break;
      case OPS.setLeadingMoveText: gs.tl = -a[1]; line(a[0], a[1]); break;
      case OPS.nextLine: line(0, -gs.tl); break;
      case OPS.showText: show(a[0]); break;
      default:
    }
  }
  page.cleanup();
  return { letters: out, left };
}

// Whether a picture still shows something under one of the boxes: anything but one plain color.
async function pictureUnder(page, img, ctm, boxes) {
  const at = UNIT.map((p) => apply(ctm, p));
  const mine = boxes.filter((r) => polyMeetsBox(at, r));
  if (!mine.length) return false;
  const im = typeof img === 'string' ? await new Promise((ok) => { (img.startsWith('g_') ? page.commonObjs : page.objs).get(img, ok); }) : img;
  if (!im) return false; // (one that can't be drawn at all)
  const src = im.bitmap || bitmapOf(im);
  if (!src) return false;
  for (const r of mine) {
    // The box's part of the picture, on a small canvas: at most 400 dots along it.
    const e = around(at);
    // (in from the edge by more than a dot of the picture, which the edge's own color runs into)
    const by = 1.5 * Math.max(Math.hypot(ctm[0], ctm[1]) / im.width, Math.hypot(ctm[2], ctm[3]) / im.height);
    const b = [Math.max(r[0], e[0]) + by, Math.max(r[1], e[1]) + by, Math.min(r[2], e[2]) - by, Math.min(r[3], e[3]) - by];
    if (b[2] - b[0] <= 0 || b[3] - b[1] <= 0) continue;
    const k = 400 / Math.max(b[2] - b[0], b[3] - b[1]);
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round((b[2] - b[0]) * k));
    c.height = Math.max(1, Math.round((b[3] - b[1]) * k));
    const x = c.getContext('2d', { willReadFrequently: true });
    x.imageSmoothingEnabled = false;
    x.setTransform(...mul(mul([k, 0, 0, -k, -b[0] * k, b[3] * k], ctm), [1 / im.width, 0, 0, -1 / im.height, 0, 1]));
    x.drawImage(src, 0, 0);
    const d = x.getImageData(0, 0, c.width, c.height).data;
    // (a turned picture leaves see-through corners: only what's painted counts)
    let first = -1;
    for (let i = 0; i < d.length; i += 4) {
      if (d[i + 3] < 250) continue;
      if (first < 0) first = i;
      else if (Math.max(Math.abs(d[i] - d[first]), Math.abs(d[i + 1] - d[first + 1]), Math.abs(d[i + 2] - d[first + 2])) > 6) return true;
    }
  }
  return false;
}
function bitmapOf({ data, width, height, kind }) {
  if (!data) return null;
  const c = document.createElement('canvas');
  c.width = width;
  c.height = height;
  const x = c.getContext('2d');
  const px = x.createImageData(width, height);
  const { GRAYSCALE_1BPP, RGB_24BPP } = pdfjsLib.ImageKind;
  const row = (width + 7) >> 3;
  for (let i = 0, n = width * height; i < n; i++) {
    const o = i * 4;
    if (kind === GRAYSCALE_1BPP) { const v = (data[Math.floor(i / width) * row + ((i % width) >> 3)] >> (7 - ((i % width) & 7))) & 1 ? 255 : 0; px.data[o] = v; px.data[o + 1] = v; px.data[o + 2] = v; px.data[o + 3] = 255; } else {
      const by = kind === RGB_24BPP ? 3 : 4;
      for (let j = 0; j < 3; j++) px.data[o + j] = data[i * by + j];
      px.data[o + 3] = by === 4 ? data[i * 4 + 3] : 255;
    }
  }
  x.putImageData(px, 0, 0);
  return c;
}

// (fontExtraProperties: keeps the font programs, for inkBox)
const openPdf = (bytes) => pdfjsLib.getDocument({ data: bytes.slice(), isEvalSupported: false, fontExtraProperties: true }).promise;

// The letters of `before` that `after` doesn't have in the same place (each of `after` counts once).
// `slack`: how far, in points, one may be from where it was.
export function movedLetters(before, after, slack = 1) {
  const cell = (v) => Math.floor(v / (2 * slack));
  const grid = new Map();
  for (const g of after) {
    const k = `${g.ch}|${cell(g.x)}|${cell(g.y)}`;
    if (grid.has(k)) grid.get(k).push(g); else grid.set(k, [g]);
  }
  const used = new Set();
  return before.filter((g) => {
    let best = null; let d = slack;
    for (let i = -1; i <= 1; i++) {
      for (let j = -1; j <= 1; j++) {
        for (const o of grid.get(`${g.ch}|${cell(g.x) + i}|${cell(g.y) + j}`) || []) {
          const far = Math.hypot(o.x - g.x, o.y - g.y);
          if (far <= d && !used.has(o)) { d = far; best = o; }
        }
      }
    }
    if (best) used.add(best);
    return !best;
  });
}

// Whether a letter is close enough to a box that the box may take it (a hair more than touching).
const nearBox = (g, boxes, by = 0.5) => boxes.some((r) => [g.quad, g.ink].some((q) => q && polyMeetsBox(q, [r[0] - by, r[1] - by, r[2] + by, r[3] + by])));
// Whether a box covers a letter, well over its edge: a third of where it stands, or of what it draws.
const underBox = (g, boxes) => boxes.some((r) => covered(g.quad, r) > 1 / 3 || (g.ink && covered(g.ink, r) > 1 / 3));

// Whether a letter reaches well out of the boxes that take it: its middle line does, at either end.
const sticksOut = (g, boxes) => [[0, 3], [1, 2]].some(([a, b]) => {
  const x = (g.quad[a][0] + g.quad[b][0]) / 2; const y = (g.quad[a][1] + g.quad[b][1]) / 2; const by = 0.1 * g.size;
  return !boxes.some((r) => x >= r[0] - by && x <= r[2] + by && y >= r[1] - by && y <= r[3] + by);
});

// A page drawn small (at most 1500 dots along it), without its markups: { d (its dots), w, h, vp }.
async function pictureOf(pdf, index) {
  const page = await pdf.getPage(index + 1);
  const one = page.getViewport({ scale: 1 });
  const vp = page.getViewport({ scale: Math.min(2, 1500 / Math.max(one.width, one.height)) });
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(vp.width));
  c.height = Math.max(1, Math.round(vp.height));
  const x = c.getContext('2d', { willReadFrequently: true });
  await page.render({ canvasContext: x, viewport: vp, background: '#fff', annotationMode: pdfjsLib.AnnotationMode.DISABLE }).promise;
  const d = x.getImageData(0, 0, c.width, c.height).data;
  page.cleanup();
  return { d, w: c.width, h: c.height, vp };
}
// Whether a page's drawing looks different away from `areas` (boxes on the page): a line, a fill or a
// picture that went, or came. (Not a dot here and there: edges can come out a shade or a dot apart.)
async function drawingChanged(was, now, index, areas) {
  const [A, B] = [await pictureOf(was, index), await pictureOf(now, index)];
  const { w, h } = A;
  if (B.w !== w || B.h !== h) return true;
  const skip = new Uint8Array(w * h);
  for (const r of areas) {
    const b = around(corners(r).map((p) => A.vp.convertToViewportPoint(...p)));
    for (let y = Math.max(0, Math.floor(b[1]) - 3); y < Math.min(h, b[3] + 3); y++) skip.fill(1, y * w + Math.max(0, Math.floor(b[0]) - 3), y * w + Math.max(0, Math.min(w, Math.ceil(b[2]) + 3)));
  }
  const far = (P, i, Q, j) => Math.max(Math.abs(P[i] - Q[j]), Math.abs(P[i + 1] - Q[j + 1]), Math.abs(P[i + 2] - Q[j + 2]));
  // Whether Q shows P's dot, there or within two dots: about its color, or a line where P has one.
  // (PDF.js can draw the same thin line thicker or fainter in one file than in the other.)
  const near = (P, x, y, Q) => {
    const lo = [[255, 255, 255], [255, 255, 255]]; const hi = [[0, 0, 0], [0, 0, 0]];
    for (let v = Math.max(0, y - 2); v <= Math.min(h - 1, y + 2); v++) {
      for (let u = Math.max(0, x - 2); u <= Math.min(w - 1, x + 2); u++) {
        if (far(P, (y * w + x) * 4, Q, (v * w + u) * 4) < 60) return true;
        [P, Q].forEach((I, n) => { for (let c = 0; c < 3; c++) { const t = I[(v * w + u) * 4 + c]; lo[n][c] = Math.min(lo[n][c], t); hi[n][c] = Math.max(hi[n][c], t); } });
      }
    }
    const [inP, inQ] = [0, 1].map((n) => Math.max(...hi[n].map((t, c) => t - lo[n][c])));
    return inP > 24 && inQ > 24 && inQ > 0.15 * inP;
  };
  const tiles = new Map();
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      if (skip[i] || far(A.d, i * 4, B.d, i * 4) < 90 || (near(A.d, x, y, B.d) && near(B.d, x, y, A.d))) continue;
      const k = (y >> 4) * w + (x >> 4);
      const n = (tiles.get(k) || 0) + 1;
      if (n >= 12) return true;
      tiles.set(k, n);
    }
  }
  return false;
}

// applyRedactions, checked: on each page it changed, the letters away from the boxes have to be where
// they were, and nothing may be left under a box. Throws (naming the page: `nameOf(index)`) if not, so
// nothing of it is used.
export async function redactChecked(bytes, byPage, { nameOf = (i) => `page ${i + 1}`, redact = applyRedactions, ...opts } = {}) {
  const asItWas = 'Nothing was redacted, and the PDF is as it was.';
  let result;
  try { result = await redact(bytes, byPage, opts); } catch (err) { throw new Error(`${asItWas} ${err.message}`, { cause: err }); }
  const was = await openPdf(bytes);
  const now = await openPdf(result.bytes);
  const label = (opts.overlayText || '').replace(/\s/g, '');
  try {
    for (const index of new Set([...byPage.keys(), ...(result.count?.cleaned || [])])) {
      const boxes = (byPage.get(index) || []).map((b) => norm(b.rect)).filter((r) => r[2] - r[0] > 1e-6 && r[3] - r[1] > 1e-6);
      const sheet = result.count?.sheets?.get(index);
      const { letters: before } = await readPage(was, index, [], sheet);
      const { letters: after, left } = await readPage(now, index, boxes, sheet);
      // (what's out of sight may go: a redaction takes it out)
      // (nor does one in a font the PDF draws itself count, if it draws nothing there)
      // (nor one that can't be seen, where a box took something from another copy of the same drawing)
      const ghosts = result.count?.ghosts?.get(index) || [];
      const lost = movedLetters(before.filter((g) => !g.hidden && !g.blank && !nearBox(g, boxes) && !(g.unseen && nearBox(g, ghosts))), after.filter((g) => !g.blank));
      if (lost.length) {
        const words = lost.slice(0, 24).map((g) => g.ch).join('');
        throw new Error(`${asItWas} On ${nameOf(index)}, ${lost.length === 1 ? 'a letter' : `${lost.length} letters`} outside the boxes would have moved or gone (“${words}${lost.length > 24 ? '…' : ''}”). Try a box around all of that text, or take that page's marks off to redact the others.`);
      }
      // The same for the drawing. (A letter a box touches goes whole: it can reach out of the box.)
      const whole = before.filter((g) => nearBox(g, boxes)).map((g) => { const b = around([...g.quad, ...(g.ink || [])]); const by = 0.35 * g.size; return [b[0] - by, b[1] - by, b[2] + by, b[3] + by]; });
      if (await drawingChanged(was, now, index, [...boxes, ...whole])) throw new Error(`${asItWas} On ${nameOf(index)}, part of the drawing outside the boxes would have changed. Try the box a little bigger or smaller, or take that page's marks off to redact the others.`);
      // The words written on the boxes come last: they're ours.
      let end = after.length;
      if (label) {
        for (let n = 0; n < boxes.length && end; n++) {
          let from = end;
          while (from && after[from - 1].run === after[end - 1].run) from--;
          if (after.slice(from, end).map((g) => g.ch).join('') !== label) break;
          end = from;
        }
      }
      const still = after.slice(0, end).filter((g) => underBox(g, boxes));
      const kept = still.length ? 'text' : left || (hiddenCopy(before.filter((g) => underBox(g, boxes)), after) ? 'a hidden copy of the text' : null);
      if (kept) throw new Error(`${asItWas} On ${nameOf(index)}, ${kept} under a box would have stayed in the file. PlanMark can't redact this page safely.`);
    }
  } finally { was.destroy(); now.destroy(); }
  return result;
}
// Whether a piece of text that went is still there where nobody sees it (three letters or more).
function hiddenCopy(gone, after) {
  const words = (list) => { const by = new Map(); for (const g of list) by.set(g.run, (by.get(g.run) || '') + g.ch); return [...by.values()]; };
  const out = new Set(words(gone).filter((w) => w.length > 2));
  if (!out.size) return false;
  return words(after.filter((g) => g.buried)).some((w) => [...out].some((o) => w.includes(o)));
}

// Words across the edge of an area box: [{ page, word, gone }], gone: the letters that go (all of them,
// for one letter half in the box, or a line the box's edge runs along). (Not for marks made from a
// text selection: those take what was selected.)
export async function cutWords(bytes, byPage) {
  const out = [];
  const pdf = await openPdf(bytes);
  try {
    for (const [index, list] of byPage) {
      const boxes = list.filter((b) => !b.text).map((b) => norm(b.rect)).filter((r) => r[2] > r[0] && r[3] > r[1]);
      if (!boxes.length) continue;
      const taken = list.filter((b) => b.text).map((b) => norm(b.rect));
      let word = [];
      const end = () => {
        const gone = word.filter((g) => boxes.some((r) => polyMeetsBox(g.quad, r)));
        const kept = word.filter((g) => !gone.includes(g) && !nearBox(g, taken, 0));
        if (gone.length && (kept.length || gone.some((g) => sticksOut(g, boxes)))) out.push({ page: index, word: word.map((g) => g.ch).join(''), gone: gone.map((g) => g.ch).join('') });
        word = [];
      };
      for (const g of await pageLetters(pdf, index)) {
        const p = word[word.length - 1];
        // (the next letter of the same word starts about where the last one ended)
        if (p && Math.hypot(g.quad[0][0] - p.quad[1][0], g.quad[0][1] - p.quad[1][1]) > 0.2 * Math.max(g.size, p.size)) end();
        word.push(g);
      }
      end();
    }
  } finally { pdf.destroy(); }
  return out;
}
