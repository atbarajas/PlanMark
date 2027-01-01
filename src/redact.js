// True redaction: what's under each redaction box is removed from the file, not just covered.
//
// For every page with boxes, its content streams (and any forms they draw) are interpreted and
// rewritten:
//   - text: each glyph that overlaps a box is taken out; a kerning step of the same width takes its
//     place, so the text either side stays exactly where it was;
//   - linework: paths that cross a box are cut at the box edges (strokes trimmed, fills re-made as
//     the shape minus the box), so no coordinates under the box remain;
//   - images: the pixels under the box are painted over, and the image is saved anew;
//   - inline images that touch a box are made images of their own, then treated the same way.
// Markups and form fields over a box are deleted, as are the page's thumbnail, editing data
// (/PieceInfo), and alternate/accessibility text that could repeat what was removed. Then a filled
// box (with optional overlay text) is drawn, and objects nothing refers to any more are swept out of
// the file so the old content can't be recovered from it.
//
// What nobody can see could hold a copy of what was redacted, so a redaction (job.secure) also:
//   - takes out what a clip or the sheet's edge hides on the pages it goes over;
//   - drops drawings, patterns and the like that are listed in the file but never drawn (tidy);
//   - looks at every original something was cut from (job.taint): it may only stay in the file where
//     another place still shows it. Otherwise it throws, and nothing is redacted.
//
// Boxes are { rect: [x1, y1, x2, y2] in PDF page space (unrotated, like markups), fill: [r, g, b] }.
import {
  PDFDocument, PDFName, PDFArray, PDFDict, PDFNumber, PDFRef, PDFStream, PDFRawStream, PDFObjectCopier,
  PDFString, PDFHexString, StandardFonts,
} from '../vendor/pdf-lib.esm.min.js';
import * as pdfjsLib from '../vendor/pdf.min.mjs';
import { tokenize, tokenizeAsync, mul, apply, decodeStream, decodeText, fontInfo, codesOf, glyphNameText, glyphWidth } from './textedit.js';
import { splitOwned, OWNED_KEYS } from './pages.js';
import { unpredict } from './reduce.js';

const N = (s) => PDFName.of(s);
const fmt = (n) => (Math.abs(n) < 1e-9 ? '0' : String(+n.toFixed(4)));
const enc = new TextEncoder();
const latin1 = (b) => { let s = ''; for (let i = 0; i < b.length; i += 8192) s += String.fromCharCode(...b.subarray(i, i + 8192)); return s; };
const hex = (bytes) => `<${[...bytes].map((v) => v.toString(16).padStart(2, '0')).join('')}>`;

function invert(m) {
  const det = m[0] * m[3] - m[1] * m[2];
  if (Math.abs(det) < 1e-12) return null;
  return [m[3] / det, -m[1] / det, -m[2] / det, m[0] / det, (m[2] * m[5] - m[3] * m[4]) / det, (m[1] * m[4] - m[0] * m[5]) / det];
}

// ---------- geometry ----------

// (a plain loop: this runs for every letter and line on a sheet, and big sheets have hundreds of thousands)
function bboxOf(pts) {
  let x0 = Infinity; let y0 = Infinity; let x1 = -Infinity; let y1 = -Infinity;
  for (const p of pts) {
    if (p[0] < x0) x0 = p[0];
    if (p[0] > x1) x1 = p[0];
    if (p[1] < y0) y0 = p[1];
    if (p[1] > y1) y1 = p[1];
  }
  return [x0, y0, x1, y1];
}
// Is box `a` wholly inside box `r`?
const boxWithin = (a, r) => a[0] >= r[0] && a[2] <= r[2] && a[1] >= r[1] && a[3] <= r[3];
const boxesMeet = (a, b) => a[0] < b[2] && a[2] > b[0] && a[1] < b[3] && a[3] > b[1];

// Does a convex polygon overlap an axis-aligned box? (separating axis test)
export function polyMeetsBox(poly, r) {
  const bb = bboxOf(poly);
  if (!boxesMeet(bb, r)) return false;
  if (boxWithin(bb, r)) return true; // (wholly inside: no need to test its sides)
  const box = [[r[0], r[1]], [r[2], r[1]], [r[2], r[3]], [r[0], r[3]]];
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % poly.length];
    const nx = a[1] - b[1];
    const ny = b[0] - a[0];
    if (!nx && !ny) continue; // (the same point twice: no side)
    const proj = (pts) => pts.map((p) => p[0] * nx + p[1] * ny);
    const P = proj(poly);
    const B = proj(box);
    if (Math.max(...P) <= Math.min(...B) || Math.max(...B) <= Math.min(...P)) return false;
  }
  return true;
}

// Parts of the segment a→b that lie outside every box, as [t0, t1] ranges.
function outsideRanges(a, b, boxes) {
  const inside = [];
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  for (const r of boxes) {
    let t0 = 0;
    let t1 = 1;
    const clip = (p, q) => {
      if (Math.abs(p) < 1e-12) return q >= 0;
      const t = q / p;
      if (p < 0) { if (t > t1) return false; if (t > t0) t0 = t; } else { if (t < t0) return false; if (t < t1) t1 = t; }
      return true;
    };
    if (clip(-dx, a[0] - r[0]) && clip(dx, r[2] - a[0]) && clip(-dy, a[1] - r[1]) && clip(dy, r[3] - a[1]) && t1 > t0) inside.push([t0, t1]);
  }
  inside.sort((x, y) => x[0] - y[0]);
  const out = [];
  let t = 0;
  for (const [s, e] of inside) { if (s > t) out.push([t, s]); t = Math.max(t, e); }
  if (t < 1) out.push([t, 1]);
  return out;
}

// The page outside the boxes, as rectangles (a grid on the box edges, merged along each row).
// (exact: that hair never reaches into a box, for an outline's cuts, whose boxes are pieces of what goes)
function outsideCells(boxes, bound, exact = false) {
  const xs = [...new Set([bound[0], bound[2], ...boxes.flatMap((r) => [r[0], r[2]])])].filter((x) => x >= bound[0] && x <= bound[2]).sort((a, b) => a - b);
  const ys = [...new Set([bound[1], bound[3], ...boxes.flatMap((r) => [r[1], r[3]])])].filter((y) => y >= bound[1] && y <= bound[3]).sort((a, b) => a - b);
  const cells = [];
  for (let j = 0; j + 1 < ys.length; j++) {
    let run = null;
    for (let i = 0; i + 1 < xs.length; i++) {
      const c = [xs[i], ys[j], xs[i + 1], ys[j + 1]];
      const mid = [(c[0] + c[2]) / 2, (c[1] + c[3]) / 2];
      const covered = boxes.some((r) => mid[0] > r[0] && mid[0] < r[2] && mid[1] > r[1] && mid[1] < r[3]);
      if (covered) { if (run) cells.push(run); run = null; continue; }
      if (run) run[2] = c[2]; else run = c;
    }
    if (run) cells.push(run);
  }
  // A hair of overlap between neighbouring cells hides seams in fills.
  const e = 0.03;
  if (exact) {
    const free = (strip) => !boxes.some((r) => boxesMeet(strip, r));
    return cells.map((c) => {
      const x0 = free([c[0] - e, c[1], c[0], c[3]]) ? c[0] - e : c[0];
      const x1 = free([c[2], c[1], c[2] + e, c[3]]) ? c[2] + e : c[2];
      return [x0, free([x0, c[1] - e, x1, c[1]]) ? c[1] - e : c[1], x1, free([x0, c[3], x1, c[3] + e]) ? c[3] + e : c[3]];
    });
  }
  return cells.map((c) => [c[0] - e, c[1] - e, c[2] + e, c[3] + e]);
}

// Sutherland–Hodgman: a polygon clipped to an axis-aligned box.
function clipPolyToBox(poly, r) {
  let out = poly;
  const edges = [
    [(p) => p[0] >= r[0], (a, b) => { const t = (r[0] - a[0]) / (b[0] - a[0]); return [r[0], a[1] + t * (b[1] - a[1])]; }],
    [(p) => p[0] <= r[2], (a, b) => { const t = (r[2] - a[0]) / (b[0] - a[0]); return [r[2], a[1] + t * (b[1] - a[1])]; }],
    [(p) => p[1] >= r[1], (a, b) => { const t = (r[1] - a[1]) / (b[1] - a[1]); return [a[0] + t * (b[0] - a[0]), r[1]]; }],
    [(p) => p[1] <= r[3], (a, b) => { const t = (r[3] - a[1]) / (b[1] - a[1]); return [a[0] + t * (b[0] - a[0]), r[3]]; }],
  ];
  for (const [inside, cross] of edges) {
    const src = out;
    out = [];
    for (let i = 0; i < src.length; i++) {
      const cur = src[i];
      const prev = src[(i + src.length - 1) % src.length];
      if (inside(cur)) { if (!inside(prev)) out.push(cross(prev, cur)); out.push(cur); } else if (inside(prev)) out.push(cross(prev, cur));
    }
    if (!out.length) break;
  }
  return out;
}

function flattenCurve(p0, p1, p2, p3) {
  const len = Math.hypot(p1[0] - p0[0], p1[1] - p0[1]) + Math.hypot(p2[0] - p1[0], p2[1] - p1[1]) + Math.hypot(p3[0] - p2[0], p3[1] - p2[1]);
  const n = Math.max(4, Math.min(64, Math.ceil(len / 2)));
  const pts = [];
  for (let k = 1; k <= n; k++) {
    const t = k / n;
    const u = 1 - t;
    pts.push([
      u * u * u * p0[0] + 3 * u * u * t * p1[0] + 3 * u * t * t * p2[0] + t * t * t * p3[0],
      u * u * u * p0[1] + 3 * u * u * t * p1[1] + 3 * u * t * t * p2[1] + t * t * t * p3[1],
    ]);
  }
  return pts;
}

// Whether two convex shapes come within `gap` of each other (a line counts as a shape of two points).
function convexMeet(A, B, gap = 0) {
  for (const S of [A, B]) {
    for (let i = 0; i < S.length; i++) {
      const a = S[i];
      const b = S[(i + 1) % S.length];
      const dx = b[0] - a[0];
      const dy = b[1] - a[1];
      const len = Math.hypot(dx, dy);
      if (len < 1e-9) continue;
      for (const [nx, ny] of S.length === 2 ? [[-dy / len, dx / len], [dx / len, dy / len]] : [[-dy / len, dx / len]]) {
        let a0 = Infinity; let a1 = -Infinity; let b0 = Infinity; let b1 = -Infinity;
        for (const p of A) { const v = p[0] * nx + p[1] * ny; if (v < a0) a0 = v; if (v > a1) a1 = v; }
        for (const p of B) { const v = p[0] * nx + p[1] * ny; if (v < b0) b0 = v; if (v > b1) b1 = v; }
        if (a0 > b1 + gap || b0 > a1 + gap) return false;
      }
    }
  }
  return true;
}
// Whether a point is inside a path (its outlines; evenOdd: which of the PDF's two rules it goes by).
function insidePath(subs, [x, y]) {
  let cross = 0;
  let wind = 0;
  for (const pts of subs) {
    for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
      const [xi, yi] = pts[i];
      const [xj, yj] = pts[j];
      if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) { cross++; wind += yi > yj ? 1 : -1; }
    }
  }
  return subs.evenOdd ? cross % 2 === 1 : wind !== 0;
}
const shapeOf = (subs, evenOdd) => Object.assign([...subs], { evenOdd });
// What can show through the clips in force: { box, paths }. box: the box around it all; paths: the
// clips that aren't plain boxes, each a list of outlines (evenOdd: clipped with W*). Never less than
// what shows.
export function narrowView(view, subs, evenOdd = false) {
  const all = subs.flat();
  if (!all.length) return view;
  const b = bboxOf(all);
  const v = view?.box;
  const box = v ? [Math.max(v[0], b[0]), Math.max(v[1], b[1]), Math.min(v[2], b[2]), Math.min(v[3], b[3])] : b;
  const plain = subs.length === 1 && rectOf(subs[0]);
  return { box, paths: plain ? view?.paths || [] : [...(view?.paths || []), shapeOf(subs, evenOdd)] };
}
// Whether a convex shape is wholly out of sight, by more than `gap`.
export function outOfView(view, quad, gap) {
  if (!view) return false;
  const v = view.box;
  if (v[2] - v[0] < -gap || v[3] - v[1] < -gap) return true; // (clips that don't meet: nothing shows)
  const b = bboxOf(quad);
  if (b[0] > v[2] + gap || b[2] < v[0] - gap || b[1] > v[3] + gap || b[3] < v[1] - gap) return true;
  const mid = [(quad[0][0] + quad[2][0]) / 2, (quad[0][1] + quad[2][1]) / 2];
  return view.paths.some((subs) => {
    if (insidePath(subs, mid)) return false;
    for (const pts of subs) {
      for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
        const p = pts[j];
        const q = pts[i];
        if (Math.max(p[0], q[0]) < b[0] - gap || Math.min(p[0], q[0]) > b[2] + gap || Math.max(p[1], q[1]) < b[1] - gap || Math.min(p[1], q[1]) > b[3] + gap) continue;
        if (convexMeet([p, q], quad, gap)) return false;
      }
    }
    return true;
  });
}
const cornersOf = (b) => [[b[0], b[1]], [b[2], b[1]], [b[2], b[3]], [b[0], b[3]]];

// ---------- content rewriting ----------

// What a cleaned copy of a drawing doesn't take over from the original: how it was squeezed, and what
// apps keep beside it (which can be the whole drawing again).
const NOT_COPIED = ['Filter', 'DecodeParms', 'DL', 'F', 'FFilter', 'FDecodeParms', 'Length', 'PieceInfo', 'Metadata', 'OPI', 'Ref', 'AF'];
// A graphics state's soft mask, if it sets one (/SMask /None, which turns one off, is a name).
const maskOf = (ext) => { const m = ext instanceof PDFDict ? ext.lookup(N('SMask')) : null; return m instanceof PDFDict ? m : null; };
// A name as it's written in a drawing.
const pdfName = (s) => [...s].map((c) => (/[!-~]/.test(c) && !'#/()<>[]{}%'.includes(c) ? c : `#${(c.charCodeAt(0) & 255).toString(16).padStart(2, '0')}`)).join('');

const PAINT = new Set(['S', 's', 'f', 'F', 'f*', 'B', 'B*', 'b', 'b*', 'n']);
const BUILD = new Set(['m', 'l', 'c', 'v', 'y', 'h', 're']);

// How far out the boxes around an area reach (page or form space). A Snapshot's trim (sanitize)
// can only be sure of what's inside that reach: anything drawn at or beyond FAR_SURE makes it stop
// (and the snapshot is kept as a picture instead), rather than be kept outside every box.
export const FAR = 1e7;
const FAR_SURE = FAR / 2;

const norm4 = (r) => [Math.min(r[0], r[2]), Math.min(r[1], r[3]), Math.max(r[0], r[2]), Math.max(r[1], r[3])];

const namesGiven = new WeakMap(); // PDF -> the highest number in a name like Im1_R7
function nextName(doc) {
  if (!namesGiven.has(doc)) {
    let top = 0;
    const stack = doc.context.enumerateIndirectObjects().map(([, o]) => o);
    while (stack.length) {
      const o = stack.pop();
      const d = o instanceof PDFStream ? o.dict : o;
      if (d instanceof PDFArray) { for (const v of d.asArray()) if (v instanceof PDFDict || v instanceof PDFArray) stack.push(v); }
      if (!(d instanceof PDFDict)) continue;
      for (const [k, v] of d.entries()) {
        const m = /_R(\d{1,9})$/.exec(k.asString());
        if (m) top = Math.max(top, +m[1]);
        if (v instanceof PDFDict || v instanceof PDFArray) stack.push(v);
      }
    }
    namesGiven.set(doc, top);
  }
  const n = namesGiven.get(doc) + 1;
  namesGiven.set(doc, n);
  return n;
}

class Job {
  constructor(doc, boxes, approxWidth) {
    this.doc = doc;
    this.boxes = boxes;        // page space
    this.approxWidth = approxWidth;
    this.images = [];          // pending pixel edits
    this.count = { glyphs: 0, paths: 0, images: 0 };
    this.kinds = { text: true, graphics: true, images: true }; // what to take: Content's filters
    this.pause = null;         // background work (Snapshot's trim): awaited now and then to let the page respond
    this.ticks = 0;
    this.open = [];            // the forms being gone through, outermost first
    this.forms = 0;            // how many so far
    this.secure = false;       // a redaction: what's out of sight goes too (not for Erase, Move or Snapshot)
    this.taint = null;         // the originals something under a box was cut from (one list for the whole PDF)
    this.cut = new WeakSet();  // new contents with something of their own cut, not only in a drawing inside
    this.trim = false;         // going through one of those originals: what's out of sight of its lines and shapes goes
    this.ghosts = [];          // (going through copies: where the boxes were on the originals around, for what can't be seen)
    this.haunted = [];         // (all of those there were, for the check)
    this.again = null;         // the originals (Tainted) whose pictures lose what's out of sight as well
  }
  // Drawings inside drawings inside drawings: stamps and snapshots flattened again and again go down
  // 20 levels in real files. Nothing past the limit may be left as it was: whoever asks stops then.
  // (A Snapshot's trim goes over each level twice, so it stops sooner, and is kept as a picture.)
  tooDeep(depth) { return depth >= (this.sanitize ? 12 : 64) || ++this.forms > 200000; }
  aim(boxes) {
    this.boxes = boxes;
    if (this.fills.length !== boxes.length) { this.fills = boxes.map(() => null); this.isText = boxes.map(() => false); this.took = boxes.map(() => null); }
  }
  haunt(boxes) { this.ghosts = [...this.ghosts, ...boxes]; this.haunted.push(...boxes); }
  // (a name nothing in the PDF has yet: not from an earlier pass, nor from a redaction before this one)
  fresh(base) { return `${base}_R${nextName(this.doc)}`; }
  // (sanitize: stops on anything drawn beyond the boxes' reach, see FAR)
  far(pts) {
    if (this.sanitize && pts.some((p) => !(Math.abs(p[0]) < FAR_SURE && Math.abs(p[1]) < FAR_SURE))) throw new Error('something is drawn too far out to be sure of');
  }
  // Area boxes take every glyph they touch. Boxes made from a text selection take whole glyphs
  // whose middle is inside (selections are approximate), and shrink to fit what they took.
  glyphHit(quad) {
    const c = [(quad[0][0] + quad[2][0]) / 2, (quad[0][1] + quad[2][1]) / 2];
    let hit = false;
    this.boxes.forEach((r, i) => {
      const yes = this.isText[i] ? c[0] > r[0] && c[0] < r[2] && c[1] > r[1] && c[1] < r[3] : polyMeetsBox(quad, r);
      if (!yes) return;
      hit = true;
      if (this.isText[i]) {
        const b = bboxOf(quad);
        const u = this.took[i];
        this.took[i] = u ? [Math.min(u[0], b[0]), Math.min(u[1], b[1]), Math.max(u[2], b[2]), Math.max(u[3], b[3])] : b;
      }
    });
    // Polygon areas (Cut / Erase content in a polygon): letters whose middle is inside go too.
    if (!hit && this.polys?.some((poly) => insidePoly(poly, c))) hit = true;
    return hit;
  }
}

function insidePoly(poly, [x, y]) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i];
    const [xj, yj] = poly[j];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

// An inline picture (BI … ID data EI, `seg`) as an image XObject (a stream) with the same data:
// its short keys and names written out, a named color space taken from `res`. Throws for what
// can't be written out for sure (the snapshot is then kept as a picture).
const INLINE_KEYS = { BPC: 'BitsPerComponent', CS: 'ColorSpace', D: 'Decode', DP: 'DecodeParms', F: 'Filter', H: 'Height', IM: 'ImageMask', I: 'Interpolate', W: 'Width' };
const INLINE_NAMES = { AHx: 'ASCIIHexDecode', A85: 'ASCII85Decode', LZW: 'LZWDecode', Fl: 'FlateDecode', RL: 'RunLengthDecode', CCF: 'CCITTFaxDecode', DCT: 'DCTDecode', G: 'DeviceGray', RGB: 'DeviceRGB', CMYK: 'DeviceCMYK', I: 'Indexed' };
function inlineToXObject(job, seg, res, masks = false) {
  const ctx = job.doc.context;
  const toks = tokenize(seg.subarray(2)); // (after BI)
  const id = toks.findIndex((t) => t.t === 'op' && t.v === 'ID');
  if (id < 0) throw new Error('an inline picture that can\'t be read');
  const dataFrom = 2 + toks[id].e + 1; // (one white-space byte after ID)
  let dataTo = seg.length - 2; // (before EI)
  if ([0, 9, 10, 12, 13, 32].includes(seg[dataTo - 1])) dataTo--;
  // The dictionary's tokens as pdf-lib objects.
  let i = 0;
  const value = () => {
    const t = toks[i++];
    if (!t) throw new Error('an inline picture that can\'t be read');
    if (t.t === 'name') return N(INLINE_NAMES[t.v] || t.v);
    if (t.t === 'num') return PDFNumber.of(t.v);
    if (t.t === 'str') return PDFHexString.of([...t.v].map((b) => b.toString(16).padStart(2, '0')).join(''));
    if (t.t === 'op' && (t.v === 'true' || t.v === 'false')) return ctx.obj(t.v === 'true');
    if (t.t === 'op' && t.v === 'null') return ctx.obj(null);
    if (t.t === '[') { const a = []; while (toks[i] && toks[i].t !== ']') a.push(value()); i++; return ctx.obj(a); }
    if (t.t === '<<') {
      const d = ctx.obj({});
      while (toks[i] && toks[i].t !== '>>') { const k = toks[i++]; if (k.t !== 'name') throw new Error('an inline picture that can\'t be read'); d.set(N(INLINE_KEYS[k.v] || k.v), value()); }
      i++;
      return d;
    }
    throw new Error('an inline picture that can\'t be read');
  };
  const dict = ctx.obj({ Type: 'XObject', Subtype: 'Image' });
  while (i < id) {
    const k = toks[i++];
    if (k.t !== 'name') throw new Error('an inline picture that can\'t be read');
    const key = INLINE_KEYS[k.v] || k.v;
    let v = value();
    if (key === 'L' || key === 'Length') continue;
    // (a color space by name: the content's own, from its resources)
    if (key === 'ColorSpace' && v instanceof PDFName && !['/DeviceGray', '/DeviceRGB', '/DeviceCMYK', '/Indexed'].includes(v.asString())) {
      const cs = res?.lookupMaybe(N('ColorSpace'), PDFDict)?.get(v);
      if (!cs) throw new Error('an inline picture in a color space that can\'t be found');
      v = cs;
    }
    dict.set(N(key), v);
  }
  if (!masks && dict.get(N('ImageMask'))?.toString() === 'true') throw new Error('an inline mask picture across the edge'); // (its color comes from the drawing)
  if (!dict.get(N('Width')) || !dict.get(N('Height'))) throw new Error('an inline picture that can\'t be read');
  return PDFRawStream.of(dict, seg.slice(dataFrom, dataTo));
}

// Whether an inline picture (BI ... EI) is a stencil mask, read from its real dictionary (comments,
// any length). Throws if the dictionary can't be read, so the snapshot becomes a picture.
function inlineIsMask(seg) {
  const toks = tokenize(seg.subarray(2)); // (after BI)
  const id = toks.findIndex((t) => t.t === 'op' && t.v === 'ID');
  if (id < 0) throw new Error('an inline picture that can\'t be read');
  let i = 0;
  const skip = () => { // one value
    const t = toks[i++];
    if (!t || i > id) throw new Error('an inline picture that can\'t be read');
    if (t.t === '[') { while (i < id && toks[i].t !== ']') skip(); if (i >= id) throw new Error('an inline picture that can\'t be read'); i++; return t; }
    if (t.t === '<<') { while (i < id && toks[i].t !== '>>') { if (toks[i].t !== 'name') throw new Error('an inline picture that can\'t be read'); i++; skip(); } if (i >= id) throw new Error('an inline picture that can\'t be read'); i++; return t; }
    if (t.t === 'name' || t.t === 'num' || t.t === 'str' || (t.t === 'op' && ['true', 'false', 'null'].includes(t.v))) return t;
    throw new Error('an inline picture that can\'t be read');
  };
  let mask = false;
  while (i < id) {
    const k = toks[i++];
    if (k.t !== 'name') throw new Error('an inline picture that can\'t be read');
    const v = skip();
    if ((INLINE_KEYS[k.v] || k.v) === 'ImageMask') {
      if (v.t !== 'op' || (v.v !== 'true' && v.v !== 'false')) throw new Error('an inline picture that can\'t be read');
      mask = v.v === 'true';
    }
  }
  return mask;
}

// Four points that are the four different corners of their bounding box, each edge straight across
// or straight up (a real, non-flat rectangle): that box; else null.
function rectOf(pts) {
  if (pts.length !== 4) return null;
  const b = bboxOf(pts);
  const tol = 1e-6 * Math.max(1, ...b.map(Math.abs));
  if (!(b[2] - b[0] > tol && b[3] - b[1] > tol)) return null;
  const near = (x, y) => Math.abs(x - y) <= tol;
  const corner = (p) => { const cx = near(p[0], b[0]) ? 0 : near(p[0], b[2]) ? 1 : -1; const cy = near(p[1], b[1]) ? 0 : near(p[1], b[3]) ? 1 : -1; return cx < 0 || cy < 0 ? -1 : cx + 2 * cy; };
  const cs = pts.map(corner);
  if (cs.includes(-1) || new Set(cs).size !== 4) return null;
  for (let k = 0; k < 4; k++) { const d = cs[k] ^ cs[(k + 1) % 4]; if (d !== 1 && d !== 2) return null; } // (next corner along one side, not across)
  return b;
}

// The clip state (gs.clipBox, gs.clipUnknown) narrowed by a quad (page space): exact if it's a box.
function clipWith(g, quad) {
  if (g.clipUnknown) return { clipUnknown: true };
  const b = rectOf(quad);
  if (!b) return { clipUnknown: true };
  const c = g.clipBox;
  return { clipBox: c ? [Math.max(b[0], c[0]), Math.max(b[1], c[1]), Math.min(b[2], c[2]), Math.min(b[3], c[3])] : b };
}
// The same clip state in another space (m: from there to here).
function clipInto(g, m) {
  if (g.clipUnknown) return { clipUnknown: true, clipBox: null };
  if (!g.clipBox) return { clipBox: null };
  const inv = invert(m);
  if (!inv) return { clipUnknown: true, clipBox: null };
  const c = g.clipBox;
  return { clipBox: null, ...clipWith({}, [[c[0], c[1]], [c[2], c[1]], [c[2], c[3]], [c[0], c[3]]].map((p) => apply(inv, p))) };
}

// What shows (gs.view, see narrowView) in another space (m: from there to here).
function viewInto(view, m) {
  const inv = view && invert(m);
  if (!inv) return null;
  const to = (pts) => pts.map((p) => apply(inv, p));
  const v = narrowView(null, [to(cornersOf(view.box))]);
  return { box: v.box, paths: [...v.paths, ...view.paths.map((subs) => shapeOf(subs.map(to), subs.evenOdd))] };
}

// Pictures waiting to be redacted (job.images from `from` on) done now: their new names are then in
// the resource lists they go in (so a second pass over the same content finds them, and its own
// copy of those lists keeps them).
async function flushImages(job, from) {
  const list = job.images.splice(from);
  for (const im of list) await redactImage(job, im);
}

// A form's (or soft mask group's) content, cleaned: what's under the boxes goes. On a Snapshot's
// trim (sanitize) twice: what's outside the area (on the page), then what's outside the group's own
// box, in its own space (so a turned or slanted one is cut exactly too); pictures in it are redacted
// between and after the passes. Returns the new content, or null if nothing changed.
async function cleanGroup(job, stream, ...rest) {
  const { trim, ghosts } = job;
  const [, , fctm] = rest;
  job.open.push(stream);
  try {
    job.trim = !!job.again?.tainted(stream);
    if (job.trim) job.haunt(job.again.cutsIn(stream, fctm));
    const out = await cleanOpened(job, stream, ...rest);
    if (out && job.cut.has(out)) job.taint?.add(stream, job.boxes, fctm);
    return out;
  } finally { job.open.pop(); job.trim = trim; job.ghosts = ghosts; }
}
async function cleanOpened(job, stream, bb, fres, fctm, inherit, depth) {
  const n0 = job.images.length;
  let out = await rewriteContent(job, decodeStream(stream), fres, fctm, inherit, depth + 1);
  if (!job.sanitize) return out;
  await flushImages(job, n0);
  if (job.tilesDone) return out; // (an outline's cuts: cleaned to its own box the first time through)
  const q = [Math.min(bb[0], bb[2]), Math.min(bb[1], bb[3]), Math.max(bb[0], bb[2]), Math.max(bb[1], bb[3])];
  job.far([[q[0], q[1]], [q[2], q[3]]]);
  const own = [[-FAR, -FAR, FAR, q[1]], [-FAR, q[3], FAR, FAR], [-FAR, q[1], q[0], q[3]], [q[2], q[1], FAR, q[3]]];
  const kept = { boxes: job.boxes, fills: job.fills, isText: job.isText, took: job.took, polys: job.polys, area: job.area };
  Object.assign(job, { boxes: own, fills: own.map(() => null), isText: own.map(() => false), took: own.map(() => null), polys: null, area: q });
  const n1 = job.images.length;
  let outB;
  try {
    outB = await rewriteContent(job, out || decodeStream(stream), fres, [1, 0, 0, 1, 0, 0], { ...inherit, ...clipInto(inherit, fctm), view: viewInto(inherit.view, fctm) }, depth + 1);
    await flushImages(job, n1);
  } finally { Object.assign(job, kept); }
  return outB || out;
}

// Interprets content (bytes) drawn with `ctm` and `res` (resources dict) and returns the rewritten
// bytes, or null if nothing under the boxes was found. May add XObjects to `res` (a private copy).
async function rewriteContent(job, bytes, res, ctm0, gs0, depth = 0) {
  const toks = job.pause ? await tokenizeAsync(bytes, job.pause) : tokenize(bytes);
  const edits = []; // { from, to, text }
  const fontCache = new Map();
  const fonts = () => res?.lookupMaybe(N('Font'), PDFDict);
  // (nm: its name in the resources, or the font itself where a graphics state sets it)
  const getFont = (nm) => {
    if (!fontCache.has(nm)) {
      const d = nm instanceof PDFDict ? nm : fonts()?.lookupMaybe(N(nm), PDFDict);
      fontCache.set(nm, d ? fontInfo(d, job.approxWidth) : { baseFont: '', widths: new Map(), dw: 500, codeLen: 1 });
    }
    return fontCache.get(nm);
  };
  let xobjs = null; // the XObject dict, copied on first change
  const xobjDict = () => res?.lookupMaybe(N('XObject'), PDFDict);
  const privateXObjects = () => {
    if (!xobjs) {
      xobjs = xobjDict()?.clone(job.doc.context) || job.doc.context.obj({});
      res.set(N('XObject'), xobjs);
    }
    return xobjs;
  };
  // Private copies of other resource lists, made on first change like the XObjects'.
  const privates = new Map();
  const privateRes = (key) => {
    if (!privates.has(key)) {
      const d = res?.lookupMaybe(N(key), PDFDict)?.clone(job.doc.context) || job.doc.context.obj({});
      res.set(N(key), d);
      privates.set(key, d);
    }
    return privates.get(key);
  };
  const hitPatterns = new Set(); // tiling patterns painted where a box is: their tiles are redacted too
  // (a Snapshot's trim: every pattern named, with where (scn), and how what's kept paints with it:
  // kept at all, across the area's edge, and the boxes of the kept shapes that are plain boxes)
  const usedPatterns = new Set();
  const patOps = [];
  const patUse = new Map();
  // Something kept paints with the pattern(s) in force. rect: where it shows the pattern for sure
  // (a filled plain box's part in the area and inside the clip), or null if that isn't known.
  // shape: the filled path itself and what the clips leave of it ({ subs, view }), if that's known.
  const usePat = (rect, which = 'both', shape = null) => {
    if (!job.sanitize) return;
    for (const nm of which === 'fill' ? [gs.fillPat] : which === 'stroke' ? [gs.strokePat] : [gs.fillPat, gs.strokePat]) {
      if (!nm) continue;
      const u = patUse.get(nm) || { rects: [], shapes: [], unsure: false };
      if (rect) u.rects.push(rect);
      if (shape) u.shapes.push(shape); else u.unsure = true;
      patUse.set(nm, u);
    }
  };
  // Where a filled path shows for sure: one plain box, in the area, inside the clip in force (a clip
  // or mask that isn't a plain box: not known).
  const shows = (subs) => {
    const b = boxOfPath(subs);
    if (!b || gs.clipUnknown) return null;
    const c = meet(b);
    if (!c) return null;
    const k = gs.clipBox ? [Math.max(c[0], gs.clipBox[0]), Math.max(c[1], gs.clipBox[1]), Math.min(c[2], gs.clipBox[2]), Math.min(c[3], gs.clipBox[3])] : c;
    return k[0] < k[2] && k[1] < k[3] ? k : null;
  };
  // A painting op's pattern use: the fill shows where `shows` says; a stroke's place isn't known.
  const paintPat = (op, subs) => {
    const fills = ['f', 'F', 'f*', 'B', 'B*', 'b', 'b*'].includes(op);
    const strokes = ['S', 's', 'B', 'B*', 'b', 'b*'].includes(op);
    const sure = job.sanitize && gs.fillPat && gs.view && !gs.maybeHidden && gs.seenFill >= 0.05;
    if (fills) usePat(shows(subs), 'fill', sure ? { subs: shapeOf(subs.map((sp) => sp.pts), op.endsWith('*')), view: gs.view } : null);
    if (strokes) usePat(null, 'stroke');
  };
  // A path that's one plain box, as that box; else null. Only a box drawn with the re operator counts
  // (nothing added to it), and only if it's still a real rectangle on the page: any other shape,
  // even one with its points on a box's corners (a triangle, a bow tie), isn't trusted.
  const boxOfPath = (subs) => (subs.length === 1 && subs[0].re && subs[0].pts.length === 4 ? rectOf(subs[0].pts) : null);
  const meet = (r) => (r && job.area ? (() => { const c = [Math.max(r[0], job.area[0]), Math.max(r[1], job.area[1]), Math.min(r[2], job.area[2]), Math.min(r[3], job.area[3])]; return c[0] < c[2] && c[1] < c[3] ? c : null; })() : null);
  const replacedGs = new Set();  // graphics states swapped for redacted copies (their soft masks)
  const nameOf = (x) => x?.name;

  let gs = { ctm: [...ctm0], font: null, size: 12, tc: 0, tw: 0, th: 1, tl: 0, ts: 0, fillPat: null, strokePat: null, lw: 1, cap: 0, join: 0, miter: 10, dash: null, ink: { space: '', color: '0 g' }, tr: 0, gone: false, seen: 1, seenFill: 1, ...gs0 };
  const here = edits; // (which drawing's lists a name is from: this one's)
  const stack = [];
  let tm = [1, 0, 0, 1, 0, 0];
  let tlm = [1, 0, 0, 1, 0, 0];
  let path = [];      // subpaths of page-space points: { pts, closed }
  let pathOps = [];   // byte ranges of the construction ops
  let clipPending = false;
  let clipOp = 'W';
  let changed = false;
  let cut = false;    // (something under a box went, from this very content)
  const secure = job.secure;
  const unseen = (quad, gap = 0.5) => secure && outOfView(gs.view, quad, gap);
  // The part of a picture that the clips around it hide, as the shapes it's cut to (null: none of it).
  const cutOff = (quad) => {
    const v = gs.view?.box;
    if (!v || (!gs.view.paths.length && boxWithin(bboxOf(quad), [v[0] - 0.5, v[1] - 0.5, v[2] + 0.5, v[3] + 0.5]))) return null;
    return [[cornersOf(v)], ...gs.view.paths];
  };
  // Whether what an operator paints is there but can't be seen: see-through all the way, invisible text, on
  // a layer that's off, or in a group that's one of these.
  const layers = []; // (marked content open here: whether each is a layer that's off)
  const clear = (v) => v < 0.004;
  const unseenBy = (op) => {
    if (!secure) return false;
    const off = gs.gone || layers.includes(true);
    const [f, l] = [off || clear(gs.seenFill), off || clear(gs.seen)];
    if (/^(S|s)$/.test(op)) return l;
    if (/^(f|F|f\*|BI…EI|sh)$/.test(op)) return f;
    if (/^[Bb]\*?$/.test(op)) return f && l;
    if (op === 'Do') return f;
    if (/^(Tj|TJ|'|")$/.test(op)) {
      if (getFont(gs.font || '').subtype === 'Type3') return f;
      const how = gs.tr % 4;
      return how === 3 || (how === 0 ? f : how === 1 ? l : f && l);
    }
    return false;
  };
  let ghost = false; // (this operator's)
  // This drawing has something that shows only in part (see cleanCopies).
  const partly = () => { const top = job.open[job.open.length - 1]; if (top) (job.taint || job.again)?.partly.add(top); };
  const hatched = new Map(); // tiling patterns -> where they show: [{ subs, view }]
  const hatch = (nm, subs, evenOdd = false) => {
    if (!secure || !nm || !subs.length || ghost) return;
    if (nm.hatch) { nm.hatch(subs, evenOdd, gs.view); return; } // (set by the drawing around this one)
    if (!hatched.has(nm)) hatched.set(nm, []);
    hatched.get(nm).push({ subs: shapeOf(subs, evenOdd), box: bboxOf(subs.flat()), view: gs.view });
  };
  // Something painted with a pattern lost what a box covers of it: so will the pattern's tile.
  const hitPattern = (nm) => { if (nm?.hit) nm.hit(); else if (nm) hitPatterns.add(nm); };
  // What a drawing inside this one starts with, where that has a name only this one's lists know.
  const lent = (g) => {
    const pat = (nm) => (typeof nm === 'string' ? {
      hit: () => hitPatterns.add(nm),
      hatch: (subs, evenOdd, view) => { if (!hatched.has(nm)) hatched.set(nm, []); hatched.get(nm).push({ subs: shapeOf(subs, evenOdd), box: bboxOf(subs.flat()), view }); },
    } : nm);
    return { ...g, fillPat: pat(g.fillPat), strokePat: pat(g.strokePat), font: typeof g.font === 'string' ? fonts()?.lookupMaybe(N(g.font), PDFDict) || null : g.font };
  };
  const type3 = new Map(); // fonts the PDF draws itself -> { kept, gone }: the letters still used, and taken

  let operands = [];
  let firstTok = null;
  const containers = [];
  for (const tk of toks) {
    if (job.pause && (++job.ticks & 4095) === 0) await job.pause();
    if (firstTok === null && tk.t !== 'op') firstTok = tk;
    if (tk.t === '[' || tk.t === '<<') { containers.push({ kind: tk.t, items: [], s: tk.s }); continue; }
    if (tk.t === ']' || tk.t === '>>') {
      const c = containers.pop();
      const v = c?.kind === '<<' ? { dict: c.items, s: c.s, e: tk.e } : { arr: c?.items || [] };
      if (containers.length) containers[containers.length - 1].items.push(v); else operands.push(v);
      continue;
    }
    if (tk.t !== 'op') {
      const v = tk.t === 'name' ? { name: tk.v } : tk.v;
      if (containers.length) containers[containers.length - 1].items.push(v); else operands.push(v);
      continue;
    }
    const a = operands;
    const from = firstTok ? firstTok.s : tk.s;
    const to = tk.e;
    operands = [];
    firstTok = null;
    const nums = a.filter((x) => typeof x === 'number');
    const P = (x, y) => apply(gs.ctm, [x, y]);
    const cur = () => path[path.length - 1];

    const show = (items, opName, prefix) => {
      const font = gs.font ? getFont(gs.font) : getFont('');
      const trm = mul(gs.ctm, tm);
      // Codes this can't split into glyphs for sure (a CMap of mixed code lengths, vertical writing
      // with its own metrics): where they are isn't known exactly, so the whole string goes if a box
      // is anywhere it could reach (each code at most a full em, in any direction).
      if (font.unsure) {
        const n = items.reduce((k, it) => k + (typeof it === 'number' ? 0 : it.length), 0);
        // TJ's numbers move the text too (often far: a jump to the next column).
        const jumps = items.reduce((k, it) => k + (typeof it === 'number' ? Math.abs(it) / 1000 : 0), 0);
        const reach = gs.size * (n + 1 + jumps) * Math.max(1, Math.abs(gs.th)) + Math.abs(gs.tc) * n + Math.abs(gs.tw) * n + Math.abs(gs.ts);
        const sq = [[-reach, -reach], [reach, -reach], [reach, reach], [-reach, reach]].map((p) => apply(trm, p));
        job.far(sq);
        if (!(job.kinds.text && n && job.boxes.some((r) => polyMeetsBox(sq, r)))) usePat(null);
        if (job.kinds.text && n && job.boxes.some((r) => polyMeetsBox(sq, r))) {
          hitPattern(gs.fillPat);
          hitPattern(gs.strokePat);
          job.count.glyphs += n;
          changed = true;
          cut = true;
          edits.push({ from, to, text: prefix ? prefix.trim() : '' }); // the line move of ' and " stays
        } else if (n && unseen(sq)) { changed = true; edits.push({ from, to, text: prefix ? prefix.trim() : '' }); } else if (n) { hatch(gs.fillPat, [sq]); hatch(gs.strokePat, [sq]); }
        return; // (the text position after it isn't known either; nothing after it in this BT depends on it being exact)
      }
      let adv = 0;
      let removed = 0; // (under a box)
      let dropped = 0; // (out of sight)
      let ink = null;
      let letters = null;
      if (secure && font.subtype === 'Type3') {
        const fd = gs.font instanceof PDFDict ? gs.font : fonts()?.lookupMaybe(N(gs.font), PDFDict);
        ink = (code) => type3Ink(job, fd, code, res);
        if (!type3.has(gs.font)) type3.set(gs.font, { kept: new Set(), gone: new Set(), dict: fd });
        letters = type3.get(gs.font);
      }
      const out = []; // strings (Uint8Array chunks of codes) and numbers
      let codesRun = [];
      const flush = () => { if (codesRun.length) { out.push(codesRun); codesRun = []; } };
      const vert = !!font.vertical; // vertical writing: glyphs go down the page, centred on the line
      const unit = vert ? gs.size : gs.size * gs.th;
      for (const item of items) {
        if (typeof item === 'number') { flush(); out.push(item); adv += vert ? (item / 1000) * gs.size : (-item / 1000) * gs.size * gs.th; continue; }
        for (const code of codesOf(item, font)) {
          const w = (glyphWidth(font, code) / 1000) * gs.size;
          const space = font.codeLen === 1 && code === 32 ? gs.tw : 0;
          let quad; let step;
          if (vert) {
            // (counted down the page, where the PDF counts up: so spacing above zero draws letters
            // closer, and a TJ number above zero moves them on)
            const cell = (font.vAdvance / 1000) * gs.size;
            step = cell - gs.tc - space;
            const y0 = -adv - cell; const y1 = -adv;
            const x0 = -w / 2 - gs.size * 0.1; const x1 = w / 2 + gs.size * 0.1;
            quad = [[x0, y0], [x1, y0], [x1, y1], [x0, y1]].map((p) => apply(trm, p));
          } else {
            step = (w + gs.tc + space) * gs.th;
            const dx = w * gs.th; // negative with a mirrored (negative) Tz
            const x0 = Math.min(adv, adv + dx);
            const x1 = Math.max(adv, adv + dx, x0 + 0.01);
            const y0 = gs.ts - gs.size * 0.25;
            const y1 = gs.ts + gs.size * 0.95;
            quad = [[x0, y0], [x1, y0], [x1, y1], [x0, y1]].map((p) => apply(trm, p));
          }
          job.far(quad);
          // A font the PDF draws itself can draw a letter anywhere, not only where the text stands:
          // it's taken by either.
          const drawn = ink?.(code);
          const inkQuad = drawn && cornersOf(drawn).map(([x, y]) => apply(trm, [adv + x * gs.size * gs.th, gs.ts + y * gs.size]));
          const hit = job.kinds.text && (unit || secure) && [job.glyphHit(quad), inkQuad && job.glyphHit(inkQuad)].some(Boolean);
          const hide = !hit && secure && (inkQuad ? unseen(inkQuad) : unseen(quad, 0.5 + 0.3 * Math.hypot(quad[3][0] - quad[0][0], quad[3][1] - quad[0][1]) / 1.2));
          if (hit || hide) {
            flush();
            if (unit) out.push(((vert ? step : -step) * 1000) / unit);
            else out.push({ step }); // (text of no size or no width: a number moves it nowhere)
            if (hit) removed++; else dropped++;
            if (letters && !letters.gone.has(code)) { letters.gone.add(code); (job.taint || job.again)?.addLetter(job.doc.context, letters.dict, code, res); }
          } else { codesRun.push(code); letters?.kept.add(code); hatch(gs.fillPat, [quad]); if (gs.strokePat !== gs.fillPat) hatch(gs.strokePat, [quad]); }
          adv += step;
        }
      }
      flush();
      tm = mul(tm, vert ? [1, 0, 0, 1, 0, -adv] : [1, 0, 0, 1, adv, 0]);
      // (text painted with a pattern: kept, and across the edge if some of it went; its shape is no box)
      if (out.some((x) => typeof x !== 'number')) usePat(null);
      if (!removed && !dropped) return;
      if (removed) {
        hitPattern(gs.fillPat);
        hitPattern(gs.strokePat);
        cut = true;
      }
      job.count.glyphs += removed;
      changed = true;
      // Text of no size still moves on by its letter spacing: said once, in a size a number works in.
      if (!unit) {
        const kept = out.filter((x) => Array.isArray(x)).map((x) => hex(font.codeLen === 2 ? x.flatMap((c) => [c >> 8, c & 255]) : x));
        const moved = out.reduce((n, x) => n + (x.step || 0), 0);
        const at = vert ? 1 : gs.th;
        const jump = moved && at && typeof gs.font === 'string' ? ` /${pdfName(gs.font)} 1 Tf [${fmt(((vert ? 1 : -1) * moved * 1000) / at)}] TJ /${pdfName(gs.font)} ${fmt(gs.size)} Tf` : '';
        edits.push({ from, to, text: `${prefix}[${kept.join(' ')}] TJ${jump}` });
        return;
      }
      // Merge neighbouring numbers; write the codes back with the font's code length.
      const parts = [];
      for (const x of out) {
        if (typeof x === 'number') { if (typeof parts[parts.length - 1] === 'number') parts[parts.length - 1] += x; else parts.push(x); continue; }
        const b = font.codeLen === 2 ? x.flatMap((c) => [c >> 8, c & 255]) : x;
        parts.push(hex(b));
      }
      const arr = parts.map((x) => (typeof x === 'number' ? fmt(x) : x)).join(' ');
      edits.push({ from, to, text: `${prefix}[${arr}] TJ` });
    };
    const nextLine = () => { tlm = mul(tlm, [1, 0, 0, 1, 0, -gs.tl]); tm = [...tlm]; };
    ghost = unseenBy(tk.v);
    if (ghost) partly();
    // (going through copies: one that can't be seen loses what the boxes took from the original)
    if (job.again) job.aim(ghost ? job.ghosts : []);

    switch (tk.v) {
      case 'q': stack.push({ ...gs, ctm: [...gs.ctm] }); break;
      case 'Q': if (stack.length) gs = stack.pop(); break;
      case 'cm': if (nums.length === 6) gs.ctm = mul(gs.ctm, nums); break;
      case 'w': gs.lw = nums[0] ?? gs.lw; break;
      case 'J': gs.cap = nums[0] ?? 0; break;
      case 'j': gs.join = nums[0] ?? 0; break;
      case 'M': gs.miter = nums[0] ?? 10; break;
      case 'd': gs.dash = dashOf(a[0]?.arr, nums[0]); break;
      case 'Tr': gs.tr = nums[0] ?? 0; if (nums[0] >= 4) { gs.clipUnknown = true; gs.maybeHidden = true; } break; // (text that clips)
      // ---- text ----
      case 'BT': tm = [1, 0, 0, 1, 0, 0]; tlm = [1, 0, 0, 1, 0, 0]; break;
      case 'Tf': gs.font = a[0]?.name ?? null; gs.size = nums[0] ?? gs.size; break;
      case 'Tc': gs.tc = nums[0] ?? 0; break;
      case 'Tw': gs.tw = nums[0] ?? 0; break;
      case 'Tz': gs.th = (nums[0] ?? 100) / 100; break;
      case 'TL': gs.tl = nums[0] ?? 0; break;
      case 'Ts': gs.ts = nums[0] ?? 0; break;
      case 'Td': tlm = mul(tlm, [1, 0, 0, 1, nums[0], nums[1]]); tm = [...tlm]; break;
      case 'TD': gs.tl = -nums[1]; tlm = mul(tlm, [1, 0, 0, 1, nums[0], nums[1]]); tm = [...tlm]; break;
      case 'Tm': if (nums.length === 6) { tlm = [...nums]; tm = [...nums]; } break;
      case 'T*': nextLine(); break;
      case 'Tj': if (a[0] instanceof Uint8Array) show([a[0]], 'Tj', ''); break;
      case 'TJ': if (a[0]?.arr) show(a[0].arr.filter((x) => typeof x === 'number' || x instanceof Uint8Array), 'TJ', ''); break;
      case "'": nextLine(); if (a[0] instanceof Uint8Array) show([a[0]], "'", 'T* '); break;
      case '"':
        gs.tw = nums[0] ?? gs.tw; gs.tc = nums[1] ?? gs.tc; nextLine();
        if (a[2] instanceof Uint8Array) show([a[2]], '"', `${fmt(gs.tw)} Tw ${fmt(gs.tc)} Tc T* `);
        break;
      // ---- paths ----
      case 'm': path.push({ pts: [P(nums[0], nums[1])], closed: false }); pathOps.push({ from, to }); break;
      case 'l': if (!cur()) path.push({ pts: [P(nums[0], nums[1])], closed: false }); else cur().pts.push(P(nums[0], nums[1])); pathOps.push({ from, to }); break;
      case 'c': case 'v': case 'y': {
        const sp = cur();
        if (sp) {
          const p0u = sp.pts[sp.pts.length - 1];
          let c1; let c2; let p3;
          if (tk.v === 'c') { c1 = P(nums[0], nums[1]); c2 = P(nums[2], nums[3]); p3 = P(nums[4], nums[5]); }
          else if (tk.v === 'v') { c1 = p0u; c2 = P(nums[0], nums[1]); p3 = P(nums[2], nums[3]); }
          else { c1 = P(nums[0], nums[1]); c2 = P(nums[2], nums[3]); p3 = c2; }
          sp.pts.push(...flattenCurve(p0u, c1, c2, p3));
        }
        pathOps.push({ from, to });
        break;
      }
      case 'h': if (cur()) cur().closed = true; pathOps.push({ from, to }); break;
      case 're': {
        const [x, y, w, h] = nums;
        path.push({ pts: [P(x, y), P(x + w, y), P(x + w, y + h), P(x, y + h)], closed: true, re: true });
        pathOps.push({ from, to });
        break;
      }
      case 'W': case 'W*': clipPending = true; clipOp = tk.v; pathOps.push({ from, to }); break;
      // ---- colour: which tiling pattern fills and strokes ----
      case 'cs': break;
      case 'CS': {
        const nm = nameOf(a[0]) || '';
        const cs = /^(Device(Gray|RGB|CMYK)|Pattern)$/.test(nm) ? null : res?.lookupMaybe(N('ColorSpace'), PDFDict)?.get(N(nm));
        gs.ink = { space: `/${pdfName(nm)} cs `, color: '', cs: cs || null, csOf: here };
        break;
      }
      case 'scn': gs.fillPat = nameOf(a[a.length - 1]) || null; if (gs.fillPat) { usedPatterns.add(gs.fillPat); patOps.push({ name: gs.fillPat, from, to }); } break;
      case 'SCN': gs.ink = { ...gs.ink, color: `${latin1(bytes.subarray(from, tk.s))} scn`, patOf: nameOf(a[a.length - 1]) ? here : null }; gs.strokePat = nameOf(a[a.length - 1]) || null; if (gs.strokePat) { usedPatterns.add(gs.strokePat); patOps.push({ name: gs.strokePat, from, to }); } break;
      case 'sc': case 'g': case 'rg': case 'k': gs.fillPat = null; break;
      case 'SC': gs.ink = { ...gs.ink, color: `${latin1(bytes.subarray(from, tk.s))} scn`, patOf: null }; gs.strokePat = null; break;
      case 'G': case 'RG': case 'K': gs.ink = { space: '', color: `${nums.map(fmt).join(' ')} ${tk.v.toLowerCase()}` }; gs.strokePat = null; break;
      // ---- graphics state: a soft mask's group is content too ----
      case 'gs': {
        const nm = nameOf(a[0]);
        const ext = nm && res?.lookupMaybe(N('ExtGState'), PDFDict)?.lookupMaybe(N(nm), PDFDict);
        const setFont = ext?.lookupMaybe(N('Font'), PDFArray);
        if (setFont?.size() === 2) { gs.font = setFont.lookupMaybe(0, PDFDict) || gs.font; gs.size = setFont.lookupMaybe(1, PDFNumber)?.asNumber() ?? gs.size; }
        const said = (k) => ext?.lookupMaybe(N(k), PDFNumber)?.asNumber();
        gs.lw = said('LW') ?? gs.lw;
        gs.cap = said('LC') ?? gs.cap;
        gs.join = said('LJ') ?? gs.join;
        gs.miter = said('ML') ?? gs.miter;
        gs.seen = said('CA') ?? gs.seen;
        gs.seenFill = said('ca') ?? gs.seenFill;
        const bm = ext?.lookup(N('BM'));
        if (bm) gs.blend = !/^\[? ?\/(Normal|Compatible)\b/.test(String(bm));
        const dash = ext?.lookupMaybe(N('D'), PDFArray);
        if (dash?.size() === 2) gs.dash = dashOf(dash.lookupMaybe(0, PDFArray)?.asArray().map((x) => job.doc.context.lookup(x)?.asNumber?.()), dash.lookupMaybe(1, PDFNumber)?.asNumber());
        const sm = maskOf(ext);
        // (a soft mask, or see-through paint, may hide what's painted: where a pattern shows isn't known)
        const alpha = (k) => ext?.lookupMaybe(N(k), PDFNumber)?.asNumber();
        if (sm || (alpha('ca') ?? 1) < 1 || (alpha('CA') ?? 1) < 1) gs.clipUnknown = true;
        if (sm) gs.maybeHidden = true;
        const grp = sm?.lookupMaybe(N('G'), PDFStream);
        if (!grp) break;
        if (job.tooDeep(depth)) throw new Error('soft masks nested too deep to clean');
        if (job.open.includes(grp)) throw new Error('a soft mask that draws itself');
        // The mask is in the coordinates in force when it's set.
        const gm = grp.dict.lookupMaybe(N('Matrix'), PDFArray)?.asArray().map((x) => job.doc.context.lookup(x).asNumber()) || [1, 0, 0, 1, 0, 0];
        const gctm = mul(gs.ctm, gm);
        const gres0 = grp.dict.lookupMaybe(N('Resources'), PDFDict);
        const gres = gres0 ? gres0.clone(job.doc.context) : job.doc.context.obj({});
        // (a Snapshot's trim: cleaned like a form, outside the area and outside its own box)
        const gbb = grp.dict.lookupMaybe(N('BBox'), PDFArray)?.asArray().map((x) => job.doc.context.lookup(x).asNumber());
        if (job.sanitize && (!gbb || gbb.length !== 4 || !invert(gctm))) throw new Error('a soft mask without a box');
        const out = await cleanGroup(job, grp, gbb, gres, gctm, {}, depth);
        if (!out) break;
        const g2 = job.doc.context.flateStream(out, {});
        for (const [k, v] of grp.dict.entries()) if (!NOT_COPIED.includes(k.asString().slice(1))) g2.dict.set(k, v);
        g2.dict.set(N('Resources'), gres);
        const sm2 = sm.clone(job.doc.context);
        sm2.set(N('G'), job.doc.context.register(g2));
        const ext2 = ext.clone(job.doc.context);
        ext2.set(N('SMask'), sm2);
        const nn = job.fresh(nm);
        privateRes('ExtGState').set(N(nn), job.doc.context.register(ext2));
        replacedGs.add(nm);
        edits.push({ from, to, text: `/${nn} gs` });
        changed = true;
        break;
      }
      // ---- shading: colors that run over all that the clips leave open ----
      case 'sh': {
        if (!secure) break;
        const nm = nameOf(a[0]);
        const shade = nm && res?.lookupMaybe(N('Shading'), PDFDict)?.lookup(N(nm));
        const inv = invert(gs.ctm);
        if (!shade || !inv) break;
        if (job.again && ghost) job.aim([...job.ghosts, ...job.again.cutsIn(shade, gs.ctm)]);
        // (one that can't be seen: only what the boxes took goes, not all of it)
        const made = shadeOutside(job, shade, gs.ctm, inv, [{ view: gs.view }]);
        if (!made) break;
        if (made.cut) { job.count.paths++; cut = true; }
        changed = true;
        let text = '';
        let nn = pdfName(nm);
        if (made.ref) { nn = job.fresh('Sh'); privateRes('Shading').set(N(nn), made.ref); }
        if (made.ref || made.clip) text = made.clip ? `q ${made.clip} W n /${nn} sh Q` : `/${nn} sh`;
        edits.push({ from, to, text });
        break;
      }
      // ---- external objects ----
      case 'Do': {
        const name = a[0]?.name;
        const xo = name && xobjDict()?.lookupMaybe(N(name), PDFStream);
        if (!xo) break;
        const sub = xo.dict.lookupMaybe(N('Subtype'), PDFName)?.asString();
        if (sub === '/Image') {
          const quad = [[0, 0], [1, 0], [1, 1], [0, 1]].map((p) => apply(gs.ctm, p));
          job.far(quad);
          if (secure && (!invert(gs.ctm) || unseen(quad))) { edits.push({ from, to, text: '' }); changed = true; break; }
          if (!invert(gs.ctm)) { // a flat transform draws nothing: drop it rather than keep it
            if (job.kinds.images && job.boxes.some((r) => boxesMeet(bboxOf(quad).map((v, i) => v + (i < 2 ? -0.01 : 0.01)), r))) { edits.push({ from, to, text: '' }); changed = true; }
            break;
          }
          // (a Snapshot's trim: one wholly outside its area isn't kept as a blank copy, it just goes)
          if (job.sanitize && job.kinds.images && job.boxes.some((r, i) => job.fills[i] === null && boxWithin(bboxOf(quad), r))) { edits.push({ from, to, text: '' }); changed = true; break; }
          // (Snapshot Content leaving pictures out: what's left of one is all in the area, so it all goes)
          if (job.whole && job.kinds.images && job.boxes.some((r) => polyMeetsBox(quad, r))) { edits.push({ from, to, text: '' }); job.count.images++; changed = true; break; }
          // (a stencil mask is painted in the fill color: maybe a pattern; where it shows isn't known)
          if (String(xo.dict.get(N('ImageMask'))) === 'true') {
            usePat(null, 'fill');
            hatch(gs.fillPat, [quad]);
            if (secure && job.boxes.some((r) => polyMeetsBox(quad, r))) hitPattern(gs.fillPat);
          }
          if (secure && layerOff(job.doc, xo.dict.lookup(N('OC')))) ghost = true;
          if (job.again && ghost) job.aim([...job.ghosts, ...job.again.cutsIn(xo, gs.ctm)]);
          if (job.kinds.images && job.boxes.some((r) => polyMeetsBox(quad, r))) {
            const ref = xobjDict().get(N(name));
            const nn = job.fresh(name);
            // The page's own copy of its XObject list, made now: so the clean-up below sees it and drops
            // the unredacted original (the redacted image is added to it later under the new name).
            const target = privateXObjects();
            const cut = secure ? cutOff(quad) : null; // (what a clip hides of it goes as well: it may be what's redacted elsewhere)
            job.images.push({ ref, stream: xo, ctm: [...gs.ctm], target: () => target, name: nn, boxes: [...job.boxes], fills: [...job.fills], shapes: cut });
            edits.push({ from, to, text: `/${nn} Do` });
            changed = true;
            job.taint?.add(xo, job.boxes, gs.ctm);
          } else if (secure && job.again?.has(xo)) {
            // (redacted elsewhere, and shown here too: what a clip hides of it here goes)
            const cut = cutOff(quad);
            if (cut) {
              const nn = job.fresh(name);
              const target = privateXObjects();
              job.images.push({ ref: xobjDict().get(N(name)), stream: xo, ctm: [...gs.ctm], target: () => target, name: nn, boxes: [], fills: [], shapes: cut });
              edits.push({ from, to, text: `/${nn} Do` });
              changed = true;
            }
          }
        } else if (sub === '/Form') {
          if (job.tooDeep(depth)) throw new Error('The drawings on this page are nested too deep to clean.');
          // (one that draws itself, straight or through others: viewers don't draw it again)
          if (job.open.includes(xo)) {
            if (job.sanitize) throw new Error('a form that draws itself');
            edits.push({ from, to, text: '' });
            changed = true;
            break;
          }
          const mat = xo.dict.lookupMaybe(N('Matrix'), PDFArray)?.asArray().map((n) => job.doc.context.lookup(n).asNumber()) || [1, 0, 0, 1, 0, 0];
          const bb = xo.dict.lookupMaybe(N('BBox'), PDFArray)?.asArray().map((n) => job.doc.context.lookup(n).asNumber());
          const fctm = mul(gs.ctm, mat);
          const quad = bb?.length === 4 && [[bb[0], bb[1]], [bb[2], bb[1]], [bb[2], bb[3]], [bb[0], bb[3]]].map((p) => apply(fctm, p));
          // A Snapshot's trim (sanitize): a form's content counts wherever it draws, not only inside
          // its box (it may hold instructions outside it, hidden by the box). So every form is cleaned
          // twice (see cleanGroup).
          if (job.sanitize) {
            if (!quad || !invert(fctm)) throw new Error('a form without a box');
            job.far(quad);
            // (an outline's cuts: everything was cleaned to its form's own box already, so one that isn't
            // near the cut stays as it is)
            if (job.tilesDone && !job.boxes.some((r) => polyMeetsBox(quad, r))) break;
            if (job.kinds.text && job.kinds.graphics && job.kinds.images && job.boxes.some((r, i) => job.fills[i] === null && boxWithin(bboxOf(quad), r))) { edits.push({ from, to, text: '' }); changed = true; break; }
          } else if (job.erase && quad && !job.boxes.some((r) => polyMeetsBox(quad, r))) break;
          // (Redact goes through forms away from the boxes too: one can hold text its own box hides,
          // such as the rest of the sheet around a snapshot, and that may lie under a redaction)
          const fres0 = xo.dict.lookupMaybe(N('Resources'), PDFDict) || res;
          const fres = fres0 ? fres0.clone(job.doc.context) : job.doc.context.obj({});
          const { ctm: _c, ...inherit } = secure ? lent(gs) : gs;
          if (secure) {
            if (layers.includes(true) || layerOff(job.doc, xo.dict.lookup(N('OC')))) inherit.gone = true;
            // (a group is made by itself, then painted with the see-through set around it)
            if (xo.dict.has(N('Group'))) { if (clear(gs.seenFill)) inherit.gone = true; inherit.seen = 1; inherit.seenFill = 1; }
            if (!invert(fctm) || (quad && unseen(quad))) { edits.push({ from, to, text: '' }); changed = true; break; }
            if (quad) inherit.view = narrowView(gs.view, [quad]);
          }
          // (inside, what's drawn is clipped by the form's box too)
          if (job.sanitize) { Object.assign(inherit, clipWith(inherit, quad)); if (gs.view) inherit.view = narrowView(gs.view, [quad]); }
          usePat(null); // (a form drawn with a pattern as the color: it may paint with it, anywhere in it)
          let out = await cleanGroup(job, xo, bb, fres, fctm, inherit, depth);
          // (one that uses its surroundings' fonts and drawings gets its own list of them: theirs will change)
          if (!out && secure && !xo.dict.lookupMaybe(N('Resources'), PDFDict)) out = decodeStream(xo);
          if (!out) break;
          const dict = xo.dict.clone(job.doc.context);
          for (const k of NOT_COPIED) dict.delete(N(k));
          dict.set(N('Resources'), fres);
          const made = job.doc.context.flateStream(out, {});
          for (const [k, v] of dict.entries()) made.dict.set(k, v);
          const copy = job.doc.context.register(made);
          (job.taint || job.again)?.madeFrom(made, xo);
          const nn = job.fresh(name);
          privateXObjects().set(N(nn), copy);
          edits.push({ from, to, text: `/${nn} Do` });
          changed = true;
        }
        break;
      }
      case 'BI…EI': {
        const quad = [[0, 0], [1, 0], [1, 1], [0, 1]].map((p) => apply(gs.ctm, p));
        // A small picture inside the content can't be trimmed like a normal one: redacting removes it
        // whenever it's touched; erasing (or moving) only when it's wholly inside, so erasing near one
        // doesn't wipe out all of it.
        const inside = (p) => job.boxes.some((r) => p[0] >= r[0] - 0.5 && p[0] <= r[2] + 0.5 && p[1] >= r[1] - 0.5 && p[1] <= r[3] + 0.5);
        // (a Snapshot's trim: one reaching outside the area goes, so none of it is kept unseen)
        if (unseen(quad)) { edits.push({ from, to, text: '' }); changed = true; break; }
        const take = job.erase && !job.sanitize ? quad.every(inside) : job.boxes.some((r) => polyMeetsBox(quad, r));
        // (a Snapshot's trim: an inline picture partly inside is made a picture of its own (an image
        // XObject) and its pixels outside are whitened, like any picture: what shows of it is kept,
        // nothing outside is)
        if (job.sanitize) {
          job.far(quad);
          if (take && !job.whole && invert(gs.ctm) && !job.boxes.some((r, i) => job.fills[i] === null && boxWithin(bboxOf(quad), r))) {
            const xo = inlineToXObject(job, bytes.subarray(from, to), res);
            const nn = job.fresh('Inline');
            const target = privateXObjects();
            job.images.push({ ref: job.doc.context.register(xo), stream: xo, ctm: [...gs.ctm], target: () => target, name: nn, boxes: [...job.boxes], fills: [...job.fills] });
            edits.push({ from, to, text: `/${nn} Do` });
            changed = true;
            break;
          }
        }
        // (a redaction: one partly under a box, or partly hidden in a drawing redacted elsewhere, is made
        // a picture of its own as well, and loses only that)
        const hidden = secure && invert(gs.ctm) ? cutOff(quad) : null;
        if (secure && gs.fillPat && inlineIsMask(bytes.subarray(from, to))) { hatch(gs.fillPat, [quad]); if (take) hitPattern(gs.fillPat); }
        if (secure && invert(gs.ctm) && (take ? !job.boxes.some((r) => boxWithin(bboxOf(quad), r)) : job.trim && hidden)) {
          let xo;
          try { xo = inlineToXObject(job, bytes.subarray(tk.s, to), res, true); } catch { throw new Error('This page has a small picture that PlanMark can\'t read, so it can\'t take out only part of it.'); }
          const nn = job.fresh('Inline');
          const target = privateXObjects();
          job.images.push({ ref: job.doc.context.register(xo), stream: xo, ctm: [...gs.ctm], target: () => target, name: nn, boxes: [...job.boxes], fills: [...job.fills], shapes: hidden });
          edits.push({ from, to, text: `/${nn} Do` });
          changed = true;
          cut ||= take;
          break;
        }
        if (secure && !take && hidden) partly();
        if (job.kinds.images && take) { edits.push({ from, to, text: '' }); job.count.images++; changed = true; cut = true; }
        else if (job.sanitize && inlineIsMask(bytes.subarray(from, to))) usePat(null, 'fill'); // (an inline stencil mask kept)
        break;
      }
      // Alternate text in marked content could repeat what's removed: keep only the tag (and MCID).
      case 'BMC': layers.push(false); break;
      case 'EMC': layers.pop(); break;
      case 'BDC': {
        layers.push(secure && nameOf(a[0]) === 'OC' && layerOff(job.doc, res?.lookupMaybe(N('Properties'), PDFDict)?.lookup(N(nameOf(a[1]) || ''))));
        const d = a.find((x) => x?.dict);
        if (d) {
          const keys = d.dict.filter((x, i) => i % 2 === 0 && x?.name).map((x) => x.name);
          if (keys.some((k) => ['ActualText', 'Alt', 'E'].includes(k))) {
            const i = d.dict.findIndex((x) => x?.name === 'MCID');
            const mcid = i >= 0 && typeof d.dict[i + 1] === 'number' ? ` <</MCID ${d.dict[i + 1]}>>` : ' <<>>';
            edits.push({ from, to, text: `/${a[0]?.name || 'Span'}${mcid} BDC` });
            changed = true;
          }
        } else if (nameOf(a[1])) {
          // Its properties named from the resources' /Properties (/Span /MC0 BDC): a cleaned copy.
          const pd = res?.lookupMaybe(N('Properties'), PDFDict)?.lookupMaybe(N(a[1].name), PDFDict);
          if (pd && ['ActualText', 'Alt', 'E'].some((k) => pd.has(N(k)))) {
            const clean = pd.clone(job.doc.context);
            for (const k of ['ActualText', 'Alt', 'E']) clean.delete(N(k));
            privateRes('Properties').set(N(a[1].name), job.doc.context.register(clean));
            changed = true;
          }
        }
        break;
      }
      default:
        if (PAINT.has(tk.v)) {
          const subs = path.filter((sp) => sp.pts.length);
          for (const sp of subs) job.far(sp.pts);
          const lines = (secure || job.sanitize) && /^[SsBb]/.test(tk.v);
          // (a redaction, a Snapshot's trim: a line counts as wide as it's drawn, corners and ends too)
          const wide = lines ? halfWidth(gs) * Math.max(1.5, gs.join === 0 ? gs.miter : 1) : 0;
          const ink = subs.length ? bboxOf(subs.flatMap((sp) => sp.pts)).map((v, i) => v + (i < 2 ? -wide : wide)) : null;
          const hits = job.kinds.graphics && subs.length && job.boxes.some((r) => boxesMeet(ink, r));
          if (secure && tk.v !== 'n' && subs.length) {
            if (!/^[Ss]$/.test(tk.v)) hatch(gs.fillPat, subs.map((sp) => sp.pts), tk.v.endsWith('*'));
            const inv = lines && gs.strokePat && invert(gs.ctm);
            if (inv) hatch(gs.strokePat, strokeShapes(subs, tk.v, gs, inv));
            if (!job.trim && gs.view && (gs.view.paths.length || !boxWithin(ink, gs.view.box))) partly();
          }
          let trimmed = null;
          if (!hits && tk.v !== 'n') paintPat(tk.v, subs);
          if (hits && (tk.v !== 'n' || clipPending || !job.erase)) {
            // The path's own points under a box go, whatever it's used for: painted, a clipping path
            // (outlined text or a signature can be drawn as one), or neither.
            const inv = invert(gs.ctm);
            let text = '';
            // Wholly under one box, nothing of it is left: no need to work out what is (most of a
            // sheet, for Snapshot, which takes away everything around the area).
            const gone = !clipPending && inv && (() => { const bb = ink; return job.boxes.some((r) => boxWithin(bb, r)); })();
            // (painted first: the clip it also makes is for what comes after it)
            if (tk.v !== 'n' && !gone) text += inv ? `${rebuildPath(job, subs, tk.v, inv, secure || job.sanitize ? { gs, privateRes, here } : null)} ` : '';
            if (clipPending) text += inv ? `${clipOutside(job, subs, inv)} ${clipOp} n ` : '0 0 0 0 re W n ';
            for (const o of pathOps) edits.push({ ...o, text: '' });
            edits.push({ from, to, text: text || 'n' });
            if (tk.v !== 'n') {
              hitPattern(gs.fillPat);
              hitPattern(gs.strokePat);
              if (!gone) paintPat(tk.v, subs); // (what's kept: the box's part in the area)
            }
            job.count.paths++;
            changed = true;
            cut = true;
          } else if (secure && subs.length && tk.v !== 'n' && unseen(cornersOf(ink), 1)) {
            // (out of sight, however thick its line: only its use as a clip stays)
            if (!clipPending) for (const o of pathOps) edits.push({ ...o, text: '' });
            edits.push({ from, to, text: 'n' });
            changed = true;
          } else if (job.trim && subs.length && (trimmed = trimPath(subs, tk.v, gs)) !== null) {
            // (one that's a clip as well stays that, as it is)
            if (!clipPending) for (const o of pathOps) edits.push({ ...o, text: '' });
            else if (trimmed) edits.push({ from: pathOps[0].from, to: pathOps[0].from, text: trimmed }); // (painted before it)
            edits.push({ from, to, text: clipPending || !trimmed ? 'n' : trimmed });
            changed = true;
          }
          if (clipPending && (secure || (job.sanitize && gs.view))) gs.view = narrowView(gs.view, subs.map((sp) => sp.pts), clipOp === 'W*');
          if (clipPending && job.sanitize && !subs.length) gs.maybeHidden = true; // (a clip with nothing in it)
          // (the clip from here on: a plain box narrows it; any other shape, not known)
          if (clipPending && job.sanitize) {
            const b = boxOfPath(subs);
            if (!b) gs.clipUnknown = true;
            else gs.clipBox = gs.clipBox ? [Math.max(b[0], gs.clipBox[0]), Math.max(b[1], gs.clipBox[1]), Math.min(b[2], gs.clipBox[2]), Math.min(b[3], gs.clipBox[3])] : b;
          }
          path = [];
          pathOps = [];
          clipPending = false;
        } else if (!BUILD.has(tk.v) && tk.v !== 'W' && tk.v !== 'W*') {
          // Anything else ends a path being built without painting it.
        }
    }
  }
  // A Snapshot's trim: a tiling pattern's tile isn't cut by the area (the painted shapes are: the
  // hatching shows where they do, inside). Each pattern named is cleaned to its own tile box instead
  // (anything its drawing holds beyond the tile is hidden), and it's only kept if every part of the
  // tile shows somewhere in what's kept, or once the parts that show nowhere are taken out of it.
  if (job.sanitize && job.tilesDone) hitPatterns.clear(); // (a later cut of the same area: see redactNow)
  else if (job.sanitize) {
    for (const nm of usedPatterns) {
      const u = patUse.get(nm);
      // (nothing kept paints with it: it goes, and so does setting it)
      if (!u) {
        if (res?.lookupMaybe(N('Pattern'), PDFDict)?.get(N(nm))) privateRes('Pattern').delete(N(nm));
        for (const o of patOps) if (o.name === nm) edits.push({ from: o.from, to: o.to, text: '' });
        changed = true;
        continue;
      }
      const pat = res?.lookupMaybe(N('Pattern'), PDFDict)?.lookupMaybe(N(nm), PDFStream);
      if (!pat) continue; // (a shading pattern: no drawing of its own)
      if (depth >= 12) throw new Error('patterns nested too deep to clean');
      // (kept: only if some kept filled box shows a whole step of its tile; else a picture)
      const made = await sanitizePattern(job, pat, ctm0, depth, u);
      if (!made) continue;
      privateRes('Pattern').set(N(nm), made);
      changed = true;
    }
    hitPatterns.clear();
  }
  // Tiling patterns painted where a box is: their tiles are redacted where they fall under a box.
  // (and one that nothing seen is painted with, when it's a copy: it loses what the original did)
  if (job.again) for (const nm of usedPatterns) if (!hatched.get(nm)?.length && job.again.has(res?.lookupMaybe(N('Pattern'), PDFDict)?.lookup(N(nm)))) hitPatterns.add(nm);
  for (const nm of hitPatterns) {
    const pat = res?.lookupMaybe(N('Pattern'), PDFDict)?.lookup(N(nm));
    if (!(pat instanceof PDFStream)) continue; // (a shading pattern: below)
    if (job.tooDeep(depth)) throw new Error('patterns nested too deep to clean');
    const made = await redactPattern(job, pat, ctm0, depth, secure ? hatched.get(nm) || [] : null);
    if (!made) continue;
    privateRes('Pattern').set(N(nm), made);
    changed = true;
  }
  // Shading patterns: a mesh loses its part under the boxes, wherever it's painted.
  if (secure) {
    for (const nm of usedPatterns) {
      const pat = res?.lookupMaybe(N('Pattern'), PDFDict)?.lookup(N(nm));
      const shade = pat instanceof PDFDict ? pat.lookup(N('Shading')) : null;
      if (!shade) continue;
      const M = mul(ctm0, pat.lookupMaybe(N('Matrix'), PDFArray)?.asArray().map((x) => job.doc.context.lookup(x).asNumber()) || [1, 0, 0, 1, 0, 0]);
      const inv = invert(M);
      const seen = hatched.get(nm) || [];
      if (job.again) job.aim(seen.length ? [] : job.again.cutsIn(shade, M));
      const made = inv && shadeOutside(job, shade, M, inv, seen.length ? seen : [{ view: null }], true);
      if (!made) continue;
      const p2 = pat.clone(job.doc.context);
      p2.set(N('Shading'), made.ref);
      privateRes('Pattern').set(N(nm), job.doc.context.register(p2));
      changed = true;
      if (made.cut) cut = true;
    }
  }
  // Fonts the PDF draws itself: the letters taken go from this drawing's copy of the font as well
  // (one can draw a whole word, or a picture).
  for (const [nm, use] of type3) {
    (job.taint || job.again)?.sawLetters(job.doc.context, use.dict, use.kept);
    if (![...use.gone].some((c) => !use.kept.has(c))) continue;
    const left = type3Without(job, use.dict, use.kept, use.gone);
    // (one set by a graphics state, or by the drawing around this one: see dropLetters)
    if (typeof nm === 'string') privateRes('Font').set(N(nm), left);
  }
  if (!changed) return null;
  edits.sort((x, y) => x.from - y.from);
  // (a sheet can have hundreds of thousands of edits, most the same few words: each written once)
  const said = new Map();
  const words = (t) => { let w = said.get(t); if (!w) { w = enc.encode(` ${t} `); said.set(t, w); } return w; };
  let total = 0;
  let at = 0;
  for (const e of edits) {
    if (e.from < at) continue; // overlapping (shouldn't happen)
    total += e.from - at + words(e.text).length;
    at = e.to;
  }
  total += bytes.length - at;
  const outBytes = new Uint8Array(total);
  let o = 0;
  at = 0;
  for (const e of edits) {
    if (e.from < at) continue;
    outBytes.set(bytes.subarray(at, e.from), o);
    o += e.from - at;
    const w = words(e.text);
    outBytes.set(w, o);
    o += w.length;
    at = e.to;
  }
  outBytes.set(bytes.subarray(at), o);
  // The originals of anything replaced (unredacted images and forms) must not stay listed, or
  // they'd be kept in the file: drop every XObject the new content no longer draws.
  if (xobjs) {
    const used = new Set();
    const t = tokenize(outBytes);
    t.forEach((tk, i) => { if (tk.t === 'op' && tk.v === 'Do' && t[i - 1]?.t === 'name') used.add(t[i - 1].v); });
    for (const [k] of xobjs.entries()) if (!used.has(k.asString().slice(1))) xobjs.delete(k);
  }
  // Graphics states swapped for redacted copies: the originals (unredacted soft masks) go if unused.
  if (replacedGs.size && privates.has('ExtGState')) {
    const used = new Set();
    const t = tokenize(outBytes);
    t.forEach((tk, i) => { if (tk.t === 'op' && tk.v === 'gs' && t[i - 1]?.t === 'name') used.add(t[i - 1].v); });
    for (const nm of replacedGs) if (!used.has(nm)) privates.get('ExtGState').delete(N(nm));
  }
  if (cut) job.cut.add(outBytes);
  return outBytes;
}

// ---------- layers ----------

// Whether a layer (or a rule about several) is off as the PDF opens.
const offLayers = new WeakMap();
function layerOff(doc, oc) {
  if (!(oc instanceof PDFDict)) return false;
  const ctx = doc.context;
  if (!offLayers.has(doc)) {
    const D = doc.catalog.lookup(N('OCProperties'))?.lookup?.(N('D'));
    const list = (k) => { const v = D instanceof PDFDict ? D.lookup(N(k)) : null; return new Set(v instanceof PDFArray ? v.asArray().map((x) => ctx.lookup(x)) : []); };
    offLayers.set(doc, { all: D instanceof PDFDict && D.get(N('BaseState'))?.toString() === '/OFF', on: list('ON'), off: list('OFF') });
  }
  const { all, on, off } = offLayers.get(doc);
  const isOff = (g) => off.has(g) || (all && !on.has(g));
  if (oc.get(N('Type'))?.toString() !== '/OCMD') return isOff(oc);
  const rule = (x, deep) => { // (/VE: true if it shows)
    const v = ctx.lookup(x);
    if (!(v instanceof PDFArray)) return !isOff(v);
    if (deep > 20) return true;
    const [op, ...rest] = v.asArray();
    const how = ctx.lookup(op)?.toString();
    return how === '/Not' ? !rule(rest[0], deep + 1) : how === '/And' ? rest.every((y) => rule(y, deep + 1)) : rest.some((y) => rule(y, deep + 1));
  };
  if (oc.lookup(N('VE')) instanceof PDFArray) return !rule(oc.get(N('VE')), 0);
  const g = oc.lookup(N('OCGs'));
  const groups = (g instanceof PDFArray ? g.asArray().map((x) => ctx.lookup(x)) : [g]).filter((x) => x instanceof PDFDict);
  if (!groups.length) return false;
  const how = oc.get(N('P'))?.toString();
  return !(how === '/AllOn' ? !groups.some(isOff) : how === '/AnyOff' ? groups.some(isOff) : how === '/AllOff' ? groups.every(isOff) : !groups.every(isOff));
}

// ---------- shading ----------

// Tables of colors that shading runs through: its functions that are lists of samples.
const isTable = (o) => o instanceof PDFStream && o.dict.lookupMaybe(N('FunctionType'), PDFNumber)?.asNumber() === 0;
function tablesOf(ctx, shade) {
  const out = [];
  const go = (f, deep) => {
    const o = ctx.lookup(f);
    if (deep > 5 || !o) return;
    if (o instanceof PDFArray) for (const x of o.asArray()) go(x, deep + 1);
    else if (isTable(o)) out.push(o);
    else if (o instanceof PDFDict && o.has(N('Functions'))) go(o.get(N('Functions')), deep + 1);
  };
  go((shade instanceof PDFStream ? shade.dict : shade).get(N('Function')), 0);
  return out;
}
// A function of one number that keeps only the colors it gives within `spans` ([[from, to]]): the others become
// the nearest of those. Returns the same one if it has no others.
function tableWithin(ctx, given, spans) {
  const f = ctx.lookup(given);
  if (f instanceof PDFArray) { const list = f.asArray().map((x) => tableWithin(ctx, x, spans)); return list.every((x, i) => x === f.get(i)) ? given : ctx.obj(list); }
  const d = f instanceof PDFStream ? f.dict : f;
  if (!(d instanceof PDFDict)) return given;
  const nums = (k) => d.lookupMaybe(N(k), PDFArray)?.asArray().map((x) => ctx.lookup(x).asNumber());
  const dom = nums('Domain') || [0, 1];
  if (dom.length !== 2) return given;
  const mine = spans.map(([a, b]) => [Math.max(dom[0], Math.min(dom[1], a)), Math.max(dom[0], Math.min(dom[1], b))]);
  const near = (used, i) => used.reduce((best, x) => (Math.abs(x - i) < Math.abs(best - i) ? x : best), used[0]);
  if (isTable(f)) {
    const [size] = nums('Size');
    const enc0 = nums('Encode') || [0, size - 1];
    const each = d.lookup(N('BitsPerSample')).asNumber() * (nums('Range').length / 2);
    const at = (t) => enc0[0] + ((t - dom[0]) * (enc0[1] - enc0[0])) / (dom[1] - dom[0] || 1);
    const by = d.lookupMaybe(N('Order'), PDFNumber)?.asNumber() === 3 ? 1 : 0;
    const keep = new Set();
    for (const s of mine) { const [a, b] = s.map(at).sort((x, y) => x - y); for (let i = Math.max(0, Math.floor(a + 1e-6) - by); i <= Math.min(size - 1, Math.ceil(b - 1e-6) + by); i++) keep.add(i); }
    if (keep.size >= size) return given;
    const used = [...keep].sort((a, b) => a - b);
    const from = decodeStream(f);
    const out = new Uint8Array(Math.ceil((size * each) / 8));
    const get = (k) => (from[k >> 3] >> (7 - (k & 7))) & 1;
    if (used.length) for (let i = 0; i < size; i++) { const j = keep.has(i) ? i : near(used, i); for (let k = 0; k < each; k++) if (get(j * each + k)) out[(i * each + k) >> 3] |= 128 >> ((i * each + k) & 7); }
    if (from.length >= out.length && out.every((v, i) => v === from[i])) return given;
    const made = ctx.flateStream(out, {});
    for (const [k, v] of d.entries()) if (!NOT_COPIED.includes(k.asString().slice(1))) made.dict.set(k, v);
    return ctx.register(made);
  }
  const list = d.lookup(N('Functions'));
  if (!(list instanceof PDFArray)) return given;
  const cuts = [dom[0], ...(nums('Bounds') || []), dom[1]];
  const e = nums('Encode');
  const parts = list.asArray().map((x, i) => {
    const [a, b] = [cuts[i], cuts[i + 1]];
    const at = (t) => e[i * 2] + ((t - a) * (e[i * 2 + 1] - e[i * 2])) / (b - a || 1);
    const its = mine.filter(([p, q]) => q >= a && p <= b).map(([p, q]) => [at(Math.max(p, a)), at(Math.min(q, b))].sort((x, y) => x - y));
    return its.length ? tableWithin(ctx, x, its) : null;
  });
  const used = parts.map((x, i) => (x ? i : -1)).filter((i) => i >= 0);
  if (!used.length || parts.every((x, i) => x === list.get(i))) return given;
  const made = d.clone(ctx);
  made.set(N('Functions'), ctx.obj(parts.map((x, i) => x || parts[near(used, i)])));
  return ctx.register(made);
}
// Where something shows, as boxes on the page within `bound`: [{ box, sure }], shown: see shadeOutside. Edges of
// clips that aren't plain boxes are followed to about a point. null: it all shows.
function cellsShown(shown, bound) {
  const views = shown.map((s) => (s.subs ? narrowView(s.view, s.subs, s.subs.evenOdd) : s.box ? narrowView(s.view, [cornersOf(s.box)]) : s.view));
  if (views.some((v) => !v)) return null;
  const least = Math.max(1, Math.max(bound[2] - bound[0], bound[3] - bound[1]) / 400);
  const out = [];
  let work = 3e6;
  // (each view with only the edges of its clips that are near)
  const all = views.map((v) => ({ box: v.box, paths: v.paths.map((subs) => ({ subs, edges: subs.flatMap((pts) => pts.map((p, i) => [p, pts[(i + 1) % pts.length]])) })) }));
  const go = (b, list) => {
    const q = cornersOf(b);
    const mid = [(b[0] + b[2]) / 2, (b[1] + b[3]) / 2];
    const some = [];
    for (const v of list) {
      if (!(v.box[0] < b[2] && v.box[2] > b[0] && v.box[1] < b[3] && v.box[3] > b[1])) continue;
      let whole = boxWithin(b, v.box);
      const paths = [];
      let hidden = false;
      for (const { subs, edges } of v.paths) {
        work -= edges.length + 20;
        const mine = edges.filter(([x, y]) => Math.max(x[0], y[0]) >= b[0] && Math.min(x[0], y[0]) <= b[2] && Math.max(x[1], y[1]) >= b[1] && Math.min(x[1], y[1]) <= b[3] && convexMeet([x, y], q));
        if (mine.length) { paths.push({ subs, edges: mine }); whole = false; } else if (!insidePath(subs, mid)) { hidden = true; break; }
      }
      if (hidden) continue;
      if (whole) { out.push(b); return; }
      some.push({ box: v.box, paths });
    }
    if (!some.length) return;
    if (work < 0) throw new Error('This page has shading behind a clip too detailed for PlanMark to follow.');
    if (!some.some((v) => v.paths.length)) { // (plain boxes: exactly)
      const u = bboxOf(some.flatMap((v) => [[Math.max(b[0], v.box[0]), Math.max(b[1], v.box[1])], [Math.min(b[2], v.box[2]), Math.min(b[3], v.box[3])]]));
      if (some.length === 1 || Math.max(b[2] - b[0], b[3] - b[1]) <= least) { out.push(u); return; }
    }
    if (Math.max(b[2] - b[0], b[3] - b[1]) <= least) { out.push(b); return; }
    const w = b[2] - b[0] > b[3] - b[1];
    go(w ? [b[0], b[1], mid[0], b[3]] : [b[0], b[1], b[2], mid[1]], some);
    go(w ? [mid[0], b[1], b[2], b[3]] : [b[0], mid[1], b[2], b[3]], some);
  };
  go(bound, all);
  return out;
}
// How far along a gradient the parts of the page in `cells` are: [[from, to]] of what goes in its function.
function spansOf(ctx, dict, inv, cells) {
  const nums = (k) => dict.lookupMaybe(N(k), PDFArray)?.asArray().map((x) => ctx.lookup(x).asNumber());
  const c = nums('Coords');
  const dom = nums('Domain') || [0, 1];
  const ext = dict.lookupMaybe(N('Extend'), PDFArray)?.asArray().map((x) => String(ctx.lookup(x)) === 'true') || [false, false];
  const axial = dict.lookup(N('ShadingType')).asNumber() === 2;
  const place = ([x, y]) => {
    if (axial) { const [dx, dy] = [c[2] - c[0], c[3] - c[1]]; const l = dx * dx + dy * dy; return l ? ((x - c[0]) * dx + (y - c[1]) * dy) / l : 0; }
    // (the last circle of the row that goes through the point)
    const [dx, dy, dr] = [c[3] - c[0], c[4] - c[1], c[5] - c[2]];
    const [px, py] = [x - c[0], y - c[1]];
    const A = dx * dx + dy * dy - dr * dr;
    const B = px * dx + py * dy + c[2] * dr;
    const C = px * px + py * py - c[2] * c[2];
    let roots;
    if (Math.abs(A) < 1e-9) roots = B ? [C / (2 * B)] : [];
    else { const q = B * B - A * C; roots = q < 0 ? [] : [(B + Math.sqrt(q)) / A, (B - Math.sqrt(q)) / A]; }
    return roots.filter((s) => c[2] + s * dr >= 0 && (s >= 0 || ext[0]) && (s <= 1 || ext[1])).sort((a, b) => b - a)[0] ?? null;
  };
  const out = [];
  for (const b of cells) {
    const n = axial ? 1 : Math.max(2, Math.min(64, Math.ceil(Math.max(b[2] - b[0], b[3] - b[1]) / 4)));
    const row = Array.from({ length: n + 1 }, (_, j) => Array.from({ length: n + 1 }, (_x, i) => place(apply(inv, [b[0] + ((b[2] - b[0]) * i) / n, b[1] + ((b[3] - b[1]) * j) / n]))));
    for (let j = 0; j < n; j++) {
      for (let i = 0; i < n; i++) {
        const v = [row[j][i], row[j][i + 1], row[j + 1][i], row[j + 1][i + 1]].filter((x) => x !== null).map((x) => Math.min(1, Math.max(0, x)));
        if (!v.length) continue;
        // (between the points of a round one it can go a little further)
        const more = axial ? 0 : 0.25 * (Math.max(...v) - Math.min(...v)) + 1e-3;
        out.push([Math.min(...v) - more, Math.max(...v) + more].map((s) => dom[0] + Math.min(1, Math.max(0, s)) * (dom[1] - dom[0])));
      }
    }
  }
  return out;
}

// The numbers a mesh is made of, as triangles: [[{ p: [x, y], c: [colors] } x 3]]. Curved patches are cut into
// small ones. null: it can't be read.
function meshTriangles(stream) {
  const ctx = stream.dict.context;
  const num = (k) => stream.dict.lookupMaybe(N(k), PDFNumber)?.asNumber();
  const D = stream.dict.lookupMaybe(N('Decode'), PDFArray)?.asArray().map((x) => ctx.lookup(x).asNumber());
  const [type, bx, bc, bf] = ['ShadingType', 'BitsPerCoordinate', 'BitsPerComponent', 'BitsPerFlag'].map(num);
  if (!D || D.length < 6 || !bx || !bc || (type !== 5 && !bf)) return null;
  const b = decodeStream(stream);
  const comps = (D.length - 4) / 2;
  let at = 0;
  const end = b.length * 8;
  const bits = (n) => { let v = 0; for (let k = n; k > 0;) { const take = Math.min(k, 8 - (at & 7)); v = v * 2 ** take + ((b[at >> 3] >> (8 - (at & 7) - take)) & (2 ** take - 1)); at += take; k -= take; } return v; };
  const value = (n, i) => D[i] + (bits(n) * (D[i + 1] - D[i])) / (2 ** n - 1);
  const point = () => { const x = value(bx, 0); return [x, value(bx, 2)]; };
  const color = () => Array.from({ length: comps }, (_, i) => value(bc, 4 + i * 2));
  const even = () => { at = Math.ceil(at / 8) * 8; };
  const out = [];
  const room = (n) => at + n <= end;
  if (type === 4) {
    const size = bf + 2 * bx + comps * bc;
    let t = [];
    while (room(size)) {
      const f = bits(bf) & 3;
      const v = { p: point(), c: color() };
      even();
      if (t.length < 3) t.push(v); else if (f === 0) t = [v]; else t = f === 1 ? [t[1], t[2], v] : [t[0], t[2], v];
      if (t.length === 3) out.push(t);
      if (out.length > 1e6) return null;
    }
    return out;
  }
  if (type === 5) {
    const w = num('VerticesPerRow');
    if (!(w >= 2)) return null;
    let last = null;
    while (room(w * (2 * bx + comps * bc))) {
      const row = [];
      for (let i = 0; i < w; i++) { row.push({ p: point(), c: color() }); even(); }
      for (let i = 0; last && i + 1 < w; i++) out.push([last[i], last[i + 1], row[i]], [last[i + 1], row[i + 1], row[i]]);
      last = row;
      if (out.length > 1e6) return null;
    }
    return out;
  }
  // Patches: 12 points around the edge (from a corner, along each side in turn) and 4 inside, in rows here.
  const RING = [[0, 0], [0, 1], [0, 2], [0, 3], [1, 3], [2, 3], [3, 3], [3, 2], [3, 1], [3, 0], [2, 0], [1, 0], [1, 1], [1, 2], [2, 2], [2, 1]];
  const all = type === 7 ? 16 : 12;
  let ring = null;
  let cols = null;
  while (room(bf)) {
    const f = bits(bf) & 3;
    if (f && !ring) return null;
    const had = f ? 4 : 0;
    if (!room((all - had) * 2 * bx + (f ? 2 : 4) * comps * bc)) break;
    const pts = f ? [0, 1, 2, 3].map((i) => ring[(f * 3 + i) % 12]) : [];
    while (pts.length < all) pts.push(point());
    const cs = f ? [cols[f], cols[(f + 1) % 4]] : [];
    while (cs.length < 4) cs.push(color());
    even();
    ring = pts;
    cols = cs;
    const P = [[], [], [], []];
    RING.forEach(([i, j], k) => { P[i][j] = pts[k]; });
    if (type === 6) {
      const q = (i, j) => P[i][j];
      const mid = (a, b1, b2, c1, c2, d1, d2, e) => [0, 1].map((k) => (-4 * a[k] + 6 * (b1[k] + b2[k]) - 2 * (c1[k] + c2[k]) + 3 * (d1[k] + d2[k]) - e[k]) / 9);
      P[1][1] = mid(q(0, 0), q(0, 1), q(1, 0), q(0, 3), q(3, 0), q(3, 1), q(1, 3), q(3, 3));
      P[1][2] = mid(q(0, 3), q(0, 2), q(1, 3), q(0, 0), q(3, 3), q(3, 2), q(1, 0), q(3, 0));
      P[2][1] = mid(q(3, 0), q(3, 1), q(2, 0), q(3, 3), q(0, 0), q(0, 1), q(2, 3), q(0, 3));
      P[2][2] = mid(q(3, 3), q(3, 2), q(2, 3), q(3, 0), q(0, 3), q(0, 2), q(2, 0), q(0, 0));
    }
    const K = 12;
    const B = (t) => [(1 - t) ** 3, 3 * t * (1 - t) ** 2, 3 * t * t * (1 - t), t ** 3];
    const net = [];
    for (let i = 0; i <= K; i++) {
      net.push([]);
      for (let j = 0; j <= K; j++) {
        const [u, v] = [B(i / K), B(j / K)];
        const p = [0, 0];
        for (let x = 0; x < 4; x++) for (let y = 0; y < 4; y++) { p[0] += u[x] * v[y] * P[x][y][0]; p[1] += u[x] * v[y] * P[x][y][1]; }
        net[i].push({ p, c: cs[0].map((_, k) => ((K - i) * ((K - j) * cs[0][k] + j * cs[1][k]) + i * ((K - j) * cs[3][k] + j * cs[2][k])) / (K * K)) });
      }
    }
    for (let i = 0; i < K; i++) for (let j = 0; j < K; j++) out.push([net[i][j], net[i][j + 1], net[i + 1][j]], [net[i][j + 1], net[i + 1][j + 1], net[i + 1][j]]);
    if (out.length > 1e6) return null;
  }
  return out;
}
// Triangles as a mesh of its own, like `from` in all else.
function meshOf(job, from, tris) {
  const ctx = job.doc.context;
  const pts = tris.flatMap((t) => t.map((v) => v.p));
  const b = bboxOf(pts);
  const D = from.dict.lookup(N('Decode')).asArray().slice(4).map((x) => ctx.lookup(x).asNumber());
  const comps = D.length / 2;
  const size = 9 + 2 * comps;
  const out = new Uint8Array(tris.length * 3 * size);
  const view = new DataView(out.buffer);
  const part = (v, lo, hi) => (hi === lo ? 0 : Math.min(1, Math.max(0, (v - lo) / (hi - lo))));
  tris.flat().forEach((v, i) => {
    const o = i * size;
    view.setUint32(o + 1, Math.round(part(v.p[0], b[0], b[2]) * 0xffffffff));
    view.setUint32(o + 5, Math.round(part(v.p[1], b[1], b[3]) * 0xffffffff));
    for (let k = 0; k < comps; k++) view.setUint16(o + 9 + k * 2, Math.round(part(v.c[k], D[k * 2], D[k * 2 + 1]) * 65535));
  });
  const made = ctx.flateStream(out, {});
  for (const [k, v] of from.dict.entries()) if (![...NOT_COPIED, 'VerticesPerRow'].includes(k.asString().slice(1))) made.dict.set(k, v);
  const set = { ShadingType: 4, BitsPerCoordinate: 32, BitsPerComponent: 16, BitsPerFlag: 8, Decode: [b[0], b[2], b[1], b[3], ...D] };
  for (const [k, v] of Object.entries(set)) made.dict.set(N(k), ctx.obj(v));
  return ctx.register(made);
}

// A shading minus the boxes: null if it has nothing under them. M: from its space to the page (inv: back).
// shown: where it shows, [{ view, box (of the shape painted with it, if any) }]. pattern: used as a color.
// Returns { cut, clip (what to clip it to) or ref (what to draw in its place) }; neither: nothing's left.
function shadeOutside(job, shade, M, inv, shown, pattern = false) {
  const ctx = job.doc.context;
  const dict = shade instanceof PDFStream ? shade.dict : shade;
  const bb = dict.lookupMaybe(N('BBox'), PDFArray)?.asArray().map((x) => ctx.lookup(x).asNumber());
  const edge = bb?.length === 4 ? norm4(bb) : null;
  if (!isMesh(shade)) {
    // Its colors come from a formula, all over the plane: it's clipped. (One whose formula is a table of
    // colors both ways is a picture; a table one way loses the colors that don't show.)
    const tables = tablesOf(ctx, shade);
    const picture = dict.lookupMaybe(N('ShadingType'), PDFNumber)?.asNumber() === 1 && tables.length > 0;
    const known = tables.some((t) => job.again?.has(t));
    if (pattern && picture && job.boxes.length) throw new Error('This page has a shaded pattern that PlanMark can\'t take only part of.');
    if (pattern && !tables.length) return null; // (the shapes painted with it are cut)
    const far = { box: [-1e5, -1e5, 1e5, 1e5], paths: [] };
    const where = shown.map((x) => ({ ...x, view: edge ? narrowView(x.view || far, [cornersOf(edge).map((p) => apply(M, p))]) : x.view || far }));
    const box = bboxOf(where.flatMap(({ view: v, box: x }) => (x ? [[Math.max(v.box[0], x[0]), Math.max(v.box[1], x[1])], [Math.min(v.box[2], x[2]), Math.min(v.box[3], x[3])]] : [[v.box[0], v.box[1]], [v.box[2], v.box[3]]])));
    if (box[0] >= box[2] || box[1] >= box[3]) return pattern ? null : { cut: false };
    // (clips that aren't plain boxes: where they are is only known roughly, so any box near counts)
    const hit = job.boxes.some((r) => boxesMeet(box, r));
    if (!hit && !known) return null;
    const cells = hit ? outsideCells(job.boxes, box) : [box];
    if (!cells.length && !pattern) { for (const t of tables) job.taint?.add(t); return { cut: picture }; }
    if (picture) { if (!hit) return null; throw new Error('This page has a shaded picture that PlanMark can\'t take only part of.'); }
    const made = {};
    if (tables.length) {
      const seen = (cellsShown(where, box) || [box]).flatMap((c) => outsideCells(job.boxes, c));
      const f = tableWithin(ctx, dict.get(N('Function')), spansOf(ctx, dict, inv, seen));
      if (f !== dict.get(N('Function'))) { const d2 = dict.clone(ctx); d2.set(N('Function'), f); made.ref = ctx.register(d2); if (hit) for (const t of tables) job.taint?.add(t); }
    }
    if (pattern || !hit) return made.ref ? { cut: hit, ref: made.ref } : null;
    return { cut: !!made.ref, ...made, clip: cells.map((c) => cornersOf(c).map((p, i) => { const q = apply(inv, p); return `${fmt(q[0])} ${fmt(q[1])} ${i ? 'l' : 'm'}`; }).join(' ') + ' h').join(' ') };
  }
  // (a great many places, such as every letter of a text: the box around them all)
  if (shown.length > 200) shown = [{ box: bboxOf(shown.flatMap((s) => [[s.box[0], s.box[1]], [s.box[2], s.box[3]]])), view: null }];
  const near = job.trim || job.again?.has(shade) || job.taint?.has(shade);
  if (!job.boxes.length && !near) return null;
  const tris = meshTriangles(shade);
  if (!tris) throw new Error('This page has shading that PlanMark can\'t read.');
  const onPage = (t) => t.map((v) => apply(M, v.p));
  const under = tris.some((t) => { const q = onPage(t); return job.boxes.some((r) => polyMeetsBox(q, r)); });
  if (!under && !near) return null;
  // What's under a box goes, and what doesn't show anywhere.
  const all = bboxOf(tris.flatMap(onPage));
  let cells = cellsShown(shown, all);
  if (cells?.length === 1 && boxWithin(all, cells[0])) cells = null;
  if (cells && cells.length * tris.length > 2e7) throw new Error('This page has shading behind a clip too detailed for PlanMark to follow.');
  const back = (p) => apply(inv, p);
  const left = [];
  let changed = false;
  for (const t of tris) {
    let parts = [t.map((v) => v.p)];
    if (edge && !parts[0].every((p) => p[0] >= edge[0] && p[0] <= edge[2] && p[1] >= edge[1] && p[1] <= edge[3])) { parts = [clipPolyToBox(parts[0], edge)]; changed = true; }
    parts = parts.filter((q) => q.length > 2).map((q) => q.map((p) => apply(M, p)));
    if (parts[0] && cells) {
      const b = bboxOf(parts[0]);
      const mine = cells.filter((c) => boxesMeet(b, c));
      if (!mine.some((c) => boxWithin(b, c))) { parts = mine.map((c) => clipPolyToBox(parts[0], c)).filter((q) => q.length > 2); changed = true; }
    }
    parts = parts.flatMap((q) => {
      if (!job.boxes.some((r) => polyMeetsBox(q, r))) return [q];
      changed = true;
      const b = bboxOf(q);
      return outsideCells(job.boxes, [b[0] - 1, b[1] - 1, b[2] + 1, b[3] + 1]).map((c) => clipPolyToBox(q, c)).filter((x) => x.length > 2);
    });
    const [A, B, C] = t.map((v) => v.p);
    const det = (B[0] - A[0]) * (C[1] - A[1]) - (C[0] - A[0]) * (B[1] - A[1]);
    if (!det) { changed = true; continue; } // (a line: it paints nothing)
    const at = (page) => { const p = back(page); const u = ((p[0] - A[0]) * (C[1] - A[1]) - (C[0] - A[0]) * (p[1] - A[1])) / det; const v = ((B[0] - A[0]) * (p[1] - A[1]) - (p[0] - A[0]) * (B[1] - A[1])) / det; return { p, c: t[0].c.map((c, k) => c + u * (t[1].c[k] - c) + v * (t[2].c[k] - c)) }; };
    for (const q of parts) { const vs = q.map(at); for (let i = 1; i + 1 < vs.length; i++) left.push([vs[0], vs[i], vs[i + 1]]); }
  }
  if (!changed) return null;
  if (under) job.taint?.add(shade, job.boxes, M);
  if (left.length) {
    const ref = meshOf(job, shade, left);
    // (colors out of a table: only the ones still used)
    const f = dict.get(N('Function'));
    if (f && tablesOf(ctx, shade).length) {
      ctx.lookup(ref).dict.set(N('Function'), tableWithin(ctx, f, left.map((t) => { const v = t.map((x) => x.c[0]); return [Math.min(...v), Math.max(...v)]; })));
      if (under) for (const t of tablesOf(ctx, shade)) job.taint?.add(t);
    }
    return { cut: under, ref };
  }
  // (nothing left: as a color, one that paints nothing)
  return { cut: under, ref: pattern ? meshOf(job, shade, [[0, 1, 2].map(() => ({ p: back([0, 0]), c: tris[0][0].c.map(() => 0) }))]) : null };
}

// ---------- fonts the PDF draws itself (Type 3) ----------

const encodingOf = (font) => { const e = font.lookup(N('Encoding')); return e instanceof PDFDict ? e : null; };
// The names of accented letters: Eacute. And of a few letters that aren't in glyphNameText's list.
const MARKS = { '\u0301': 'acute', '\u0300': 'grave', '\u0302': 'circumflex', '\u0303': 'tilde', '\u0308': 'dieresis', '\u030a': 'ring', '\u0327': 'cedilla', '\u030c': 'caron' };
const MORE_NAMES = { ß: 'germandbls', Æ: 'AE', æ: 'ae', Ø: 'Oslash', ø: 'oslash', Œ: 'OE', œ: 'oe', Ð: 'Eth', ð: 'eth', Þ: 'Thorn', þ: 'thorn', ı: 'dotlessi', '¡': 'exclamdown', '¿': 'questiondown', '«': 'guillemotleft', '»': 'guillemotright', '‹': 'guilsinglleft', '›': 'guilsinglright', ª: 'ordfeminine', º: 'ordmasculine', '¹': 'onesuperior', '²': 'twosuperior', '³': 'threesuperior', '¬': 'logicalnot', '¤': 'currency', '¦': 'brokenbar', ƒ: 'florin', '‰': 'perthousand', '´': 'acute', '¨': 'dieresis', '¯': 'macron', '¸': 'cedilla', ˆ: 'circumflex', '˜': 'tilde' };
// The drawing of each letter: Map(code → its name): what /Differences says, and for the rest the
// font's base encoding, as far as the font has a drawing by that name.
function type3Names(ctx, font) {
  const out = new Map();
  const byText = new Map();
  for (const k of font.lookupMaybe(N('CharProcs'), PDFDict)?.keys() || []) {
    const nm = nameText(k);
    byText.set(`/${nm}`, k);
    const t = glyphNameText(nm);
    if (t && !byText.has(t)) byText.set(t, k);
  }
  const e = font.lookup(N('Encoding'));
  const base = e instanceof PDFName ? e : encodingOf(font)?.lookup(N('BaseEncoding'));
  const { diff: _d, glyphNames: _g, toUnicode: _u, ...plain } = fontInfo(font);
  plain.std = !base || base.toString() === '/StandardEncoding';
  for (let c = 32; c < 256; c++) {
    const t = decodeText(plain, [c]);
    const [letter, mark] = [...t.normalize('NFD')];
    const k = byText.get(t) || byText.get(`/${MORE_NAMES[t]}`) || (MARKS[mark] && byText.get(`/${letter}${MARKS[mark]}`));
    if (k) out.set(c, k);
  }
  const diffs = encodingOf(font)?.lookupMaybe(N('Differences'), PDFArray);
  let code = 0;
  for (const x of diffs?.asArray() || []) {
    const v = ctx.lookup(x);
    if (v instanceof PDFNumber) code = v.asNumber(); else if (v instanceof PDFName) out.set(code++, v);
  }
  return out;
}

// The box around what a letter draws, for text of size 1 (or null: it draws nothing).
const inkSeen = new WeakMap();
function type3Ink(job, font, code, res) {
  if (!font) return null;
  if (!inkSeen.has(font)) inkSeen.set(font, { names: type3Names(job.doc.context, font), boxes: new Map() });
  const { names, boxes } = inkSeen.get(font);
  if (!boxes.has(code)) {
    const nm = names.get(code);
    const proc = nm && font.lookupMaybe(N('CharProcs'), PDFDict)?.lookupMaybe(nm, PDFStream);
    const m = font.lookupMaybe(N('FontMatrix'), PDFArray)?.asArray().map((x) => job.doc.context.lookup(x).asNumber()) || [0.001, 0, 0, 0.001, 0, 0];
    const pts = [];
    if (proc) inkOf(job, proc, font.lookupMaybe(N('Resources'), PDFDict) || res, m, pts, 0);
    boxes.set(code, pts.length ? bboxOf(pts) : null);
  }
  return boxes.get(code);
}
// Points around all that a drawing paints, clips left aside (so never less than what shows).
function inkOf(job, stream, res, ctm0, into, depth) {
  if (depth > 12) throw new Error('This page has text in a font nested too deep to check.');
  const ctx = job.doc.context;
  let g = { m: ctm0, lw: 1, size: 0, tl: 0 };
  const stack = [];
  let tm = [1, 0, 0, 1, 0, 0];
  let path = [];
  let a = [];
  const put = (pts, m) => { for (const p of pts) into.push(apply(m, p)); };
  const unit = [[0, 0], [1, 0], [1, 1], [0, 1]];
  for (const tk of tokenize(decodeStream(stream))) {
    if (tk.t !== 'op') { a.push(tk); continue; }
    const n = a.filter((x) => x.t === 'num').map((x) => x.v);
    const name = a.find((x) => x.t === 'name')?.v;
    switch (tk.v) {
      case 'q': stack.push({ ...g }); break;
      case 'Q': if (stack.length) g = stack.pop(); break;
      case 'cm': if (n.length === 6) g.m = mul(g.m, n); break;
      case 'w': g.lw = n[0] ?? g.lw; break;
      case 'm': case 'l': case 'c': case 'v': case 'y': for (let i = 0; i + 1 < n.length; i += 2) path.push(apply(g.m, [n[i], n[i + 1]])); break;
      case 're': path.push(...cornersOf([n[0], n[1], n[0] + n[2], n[1] + n[3]]).map((p) => apply(g.m, p))); break;
      case 'BI…EI': put(unit, g.m); break;
      case 'sh': into.push([-FAR, -FAR], [FAR, FAR]); break; // (it fills whatever the clip is)
      case 'Do': {
        const x = name && res?.lookupMaybe(N('XObject'), PDFDict)?.lookupMaybe(N(name), PDFStream);
        if (!x) break;
        if (x.dict.get(N('Subtype'))?.toString() === '/Image') { put(unit, g.m); break; }
        const mat = x.dict.lookupMaybe(N('Matrix'), PDFArray)?.asArray().map((v) => ctx.lookup(v).asNumber());
        inkOf(job, x, x.dict.lookupMaybe(N('Resources'), PDFDict) || res, mat ? mul(g.m, mat) : g.m, into, depth + 1);
        break;
      }
      // Text in another font: anywhere it could reach.
      case 'BT': tm = [1, 0, 0, 1, 0, 0]; break;
      case 'Tf': g.size = n[0] ?? g.size; break;
      case 'TL': g.tl = n[0] ?? 0; break;
      case 'Td': case 'TD': tm = mul(tm, [1, 0, 0, 1, n[0], n[1]]); break;
      case 'T*': tm = mul(tm, [1, 0, 0, 1, 0, -g.tl]); break;
      case 'Tm': if (n.length === 6) tm = n; break;
      case 'Tj': case 'TJ': case "'": case '"': {
        const r = Math.abs(g.size) * (1 + a.reduce((k, x) => k + (x.t === 'str' ? x.v.length : x.t === 'num' ? Math.abs(x.v) / 1000 : 0), 0));
        put([[-r, -r], [r, -r], [r, r], [-r, r]], mul(g.m, tm));
        break;
      }
      default:
        if (!PAINT.has(tk.v)) break;
        if (tk.v !== 'n' && path.length) {
          const b = bboxOf(path);
          const by = /^[SsBb]/.test(tk.v) ? (g.lw / 2) * Math.max(Math.hypot(g.m[0], g.m[1]), Math.hypot(g.m[2], g.m[3])) : 0;
          into.push([b[0] - by, b[1] - by], [b[2] + by, b[3] + by]);
        }
        path = [];
    }
    a = [];
  }
}

// A copy of such a font with only the letters in `kept`, without those in `gone` (Sets of codes).
function type3Without(job, font, kept, gone) {
  const ctx = job.doc.context;
  const copy = font.clone(ctx);
  const all = type3Names(ctx, font);
  const names = new Map([...all].filter(([c]) => kept.has(c)));
  const had = font.lookupMaybe(N('CharProcs'), PDFDict);
  const procs = ctx.obj({});
  for (const nm of names.values()) { const p = had?.get(nm); if (p) procs.set(nm, p); }
  // Drawings whose code isn't known may be those of a letter that stays (then they stay as well), but
  // never of one that goes.
  const known = new Set([...all.values()].map(String));
  const others = (had?.entries() || []).filter(([k]) => !known.has(String(k)));
  if (others.length && [...gone].some((c) => !all.has(c))) throw new Error('This page has letters PlanMark can\'t tell apart in a font the PDF draws itself.');
  if ([...kept].some((c) => !all.has(c))) for (const [k, p] of others) procs.set(k, p);
  copy.set(N('CharProcs'), procs);
  const e = font.lookup(N('Encoding'));
  const base = e instanceof PDFName ? e : encodingOf(font)?.lookup(N('BaseEncoding'));
  copy.set(N('Encoding'), ctx.obj({ Type: 'Encoding', ...(base instanceof PDFName ? { BaseEncoding: base } : {}), Differences: [...names].sort((x, y) => x[0] - y[0]).flat() }));
  const says = fontInfo(font).toUnicode;
  copy.delete(N('ToUnicode'));
  const words = says ? [...kept].filter((c) => says.get(c)) : [];
  if (words.length) {
    const h = (v, n) => v.toString(16).padStart(n, '0');
    const rows = words.map((c) => `<${h(c, 2)}> <${[...Array(says.get(c).length).keys()].map((i) => h(says.get(c).charCodeAt(i), 4)).join('')}>`);
    let t = '/CIDInit /ProcSet findresource begin 12 dict begin begincmap 1 begincodespacerange <00> <ff> endcodespacerange\n';
    for (let i = 0; i < rows.length; i += 100) t += `${Math.min(100, rows.length - i)} beginbfchar\n${rows.slice(i, i + 100).join('\n')}\nendbfchar\n`;
    copy.set(N('ToUnicode'), ctx.register(ctx.flateStream(`${t}endcmap end end`)));
  }
  return ctx.register(copy);
}

// A clipping path minus the boxes (its parts outside them), in the path's own space: the points
// under a box aren't kept. What's under a box is covered by it anyway.
function clipOutside(job, subs, inv) {
  const U = (p) => apply(inv, p);
  const pt = (p) => { const q = U(p); return `${fmt(q[0])} ${fmt(q[1])}`; };
  const all = subs.flatMap((sp) => sp.pts);
  const bb = bboxOf(all);
  let s = '';
  for (const cell of outsideCells(job.boxes, [bb[0] - 1, bb[1] - 1, bb[2] + 1, bb[3] + 1], job.tilesDone)) {
    for (const sp of subs) {
      if (sp.pts.length < 3) continue;
      const poly = clipPolyToBox(sp.pts, cell);
      if (poly.length < 3) continue;
      s += `${pt(poly[0])} m ${poly.slice(1).map((p) => `${pt(p)} l`).join(' ')} h `;
    }
  }
  return s || `${pt(bb.slice(0, 2))} m h`; // nothing left: clip to nothing
}

// A tiling pattern's cell, redacted wherever a copy of it falls under a box (the boxes are moved by
// whole tile steps onto the cell; with very many copies, the whole cell's content goes).
// shown (for a redaction): where the pattern is painted, [{ subs, box, view }]. A tile that shows whole
// away from the boxes holds nothing that's only under them, so it stays; else what goes from it is what
// shows nowhere.
async function redactPattern(job, pat, base, depth, shown = null) {
  const ctx = job.doc.context;
  const nums = (k) => pat.dict.lookupMaybe(N(k), PDFArray)?.asArray().map((x) => ctx.lookup(x).asNumber());
  const M = nums('Matrix') || [1, 0, 0, 1, 0, 0];
  const bb = nums('BBox');
  const xs = Math.abs(pat.dict.lookupMaybe(N('XStep'), PDFNumber)?.asNumber() || 0);
  const ys = Math.abs(pat.dict.lookupMaybe(N('YStep'), PDFNumber)?.asNumber() || 0);
  if (!bb) return null;
  const toPage = mul(base, M);
  const inv = invert(toPage);
  if (!inv) return null;
  if (job.again && !shown?.length) return tileOutside(job, pat, job.again.cutsIn(pat, [1, 0, 0, 1, 0, 0]), null, [1, 0, 0, 1, 0, 0], depth, true);
  const cell = [Math.min(bb[0], bb[2]), Math.min(bb[1], bb[3]), Math.max(bb[0], bb[2]), Math.max(bb[1], bb[3])];
  const cellPage = bboxOf([[cell[0], cell[1]], [cell[2], cell[1]], [cell[2], cell[3]], [cell[0], cell[3]]].map((p) => apply(toPage, p)));
  const boxes = []; const fills = [];
  let tooMany = false;
  job.boxes.forEach((r, bi) => {
    const pr = bboxOf([[r[0], r[1]], [r[2], r[1]], [r[2], r[3]], [r[0], r[3]]].map((p) => apply(inv, p)));
    const span = (lo, hi, c0, c1, step) => (step > 1e-9 ? [Math.ceil((lo - c1) / step), Math.floor((hi - c0) / step)] : [0, 0]);
    const [i0, i1] = span(pr[0], pr[2], cell[0], cell[2], xs);
    const [j0, j1] = span(pr[1], pr[3], cell[1], cell[3], ys);
    if ((i1 - i0 + 1) * (j1 - j0 + 1) > 400) { tooMany = true; return; }
    for (let i = i0; i <= i1; i++) {
      for (let j = j0; j <= j1; j++) {
        // A shift of (i·XStep, j·YStep) in pattern space is this shift on the page.
        const dx = toPage[0] * i * xs + toPage[2] * j * ys;
        const dy = toPage[1] * i * xs + toPage[3] * j * ys;
        const b = [r[0] - dx, r[1] - dy, r[2] - dx, r[3] - dy];
        if (boxesMeet(b, cellPage)) { boxes.push(b); fills.push(job.fills?.[bi] ?? [0, 0, 0]); }
      }
    }
  });
  if (tooMany) { boxes.length = 0; fills.length = 0; boxes.push([cellPage[0] - 1, cellPage[1] - 1, cellPage[2] + 1, cellPage[3] + 1]); fills.push([0, 0, 0]); }
  if (!boxes.length) return null;
  if (shown) {
    const hidden = hiddenInTile({ cell, xs, ys, toPage, inv }, boxes, job.boxes, shown);
    if (!hidden.length) return null;
    boxes.splice(0, boxes.length, ...hidden);
    fills.splice(0, fills.length, ...hidden.map(() => null));
  }
  const at = shown ? [1, 0, 0, 1, 0, 0] : toPage; // (those are in the tile's own space)
  return tileOutside(job, pat, boxes, fills, at, depth, !!shown);
}
// A pattern's tile without what's in `boxes` (at: from the tile's space to theirs).
async function tileOutside(job, pat, boxes, fills, at, depth, now) {
  if (!boxes.length) return null;
  const ctx = job.doc.context;
  const sub = Object.create(job);
  Object.assign(sub, { boxes, fills: fills || boxes.map(() => null), isText: boxes.map(() => false), took: boxes.map(() => null), polys: null, again: null, taint: job.taint, fresh: (b) => job.fresh(b) });
  const pres0 = pat.dict.lookupMaybe(N('Resources'), PDFDict);
  const pres = pres0 ? pres0.clone(ctx) : ctx.obj({});
  const n0 = job.images.length;
  const out = await rewriteContent(sub, decodeStream(pat), pres, at, {}, depth + 1);
  if (now && out) for (const im of job.images.splice(n0)) await redactImage(sub, im);
  if (!out) return null;
  if (job.cut.has(out)) job.taint?.add(pat, boxes, at);
  const made = ctx.flateStream(out, {});
  for (const [k, v] of pat.dict.entries()) if (!NOT_COPIED.includes(k.asString().slice(1))) made.dict.set(k, v);
  made.dict.set(N('Resources'), pres);
  return ctx.register(made);
}

// The parts of a pattern's tile (boxes in its own space) that are under a box in some copy of it and show
// in none. under: the boxes moved onto the tile; boxes: where they are; shown: see redactPattern.
function hiddenInTile({ cell, xs, ys, toPage, inv }, under, boxes, shown) {
  const sees = (p) => shown.some((s) => p[0] >= s.box[0] && p[0] <= s.box[2] && p[1] >= s.box[1] && p[1] <= s.box[3] && insidePath(s.subs, p) && !outOfView(s.view, [p, p, p, p], 0))
    && !boxes.some((r) => p[0] > r[0] && p[0] < r[2] && p[1] > r[1] && p[1] < r[3]);
  // The copies of the tile that are painted at all (as steps from the first).
  const steps = new Map();
  for (const s of shown) {
    const v = s.view?.box;
    const b = bboxOf(cornersOf(v ? [Math.max(v[0], s.box[0]), Math.max(v[1], s.box[1]), Math.min(v[2], s.box[2]), Math.min(v[3], s.box[3])] : s.box).map((p) => apply(inv, p)));
    const span = (lo, hi, c0, c1, step) => (step > 1e-9 ? [Math.ceil((lo - c1) / step), Math.floor((hi - c0) / step)] : [0, 0]);
    const [i0, i1] = span(b[0], b[2], cell[0], cell[2], xs);
    const [j0, j1] = span(b[1], b[3], cell[1], cell[3], ys);
    for (let i = i0; i <= i1 && steps.size < 4000; i++) for (let j = j0; j <= j1 && steps.size < 4000; j++) steps.set(`${i},${j}`, [i * xs, j * ys]);
  }
  const at = (p, [dx, dy]) => apply(toPage, [p[0] + dx, p[1] + dy]);
  const [w, h] = [cell[2] - cell[0], cell[3] - cell[1]];
  const dots = [];
  for (let i = 0; i < 7; i++) for (let j = 0; j < 7; j++) dots.push([cell[0] + w * (0.01 + (0.98 * i) / 6), cell[1] + h * (0.01 + (0.98 * j) / 6)]);
  for (const d of steps.values()) if (!boxes.some((r) => polyMeetsBox(cornersOf(cell).map((p) => at(p, d)), r)) && dots.every((p) => sees(at(p, d)))) return [];
  // Else bit by bit.
  const mine = under.map((r) => bboxOf(cornersOf(r).map((p) => apply(inv, p))));
  const cuts = (k) => [...new Set([...Array(17).keys()].map((i) => cell[k] + ((cell[k + 2] - cell[k]) * i) / 16).concat(mine.flatMap((b) => [b[k], b[k + 2]]).filter((v) => v > cell[k] && v < cell[k + 2])))].sort((a, b) => a - b).slice(0, 200);
  const [X, Y] = [cuts(0), cuts(1)];
  let bits = [];
  for (let i = 0; i + 1 < X.length; i++) {
    for (let j = 0; j + 1 < Y.length; j++) {
      const c = [X[i], Y[j], X[i + 1], Y[j + 1]];
      const q = cornersOf(c).map((p) => apply(toPage, p));
      if (under.some((r) => polyMeetsBox(q, r))) bits.push(c);
    }
  }
  let work = 3e6;
  for (const d of steps.values()) {
    if (!bits.length || (work -= bits.length * 9 * shown.length) < 0) break;
    bits = bits.filter((c) => { for (const u of [0.1, 0.5, 0.9]) for (const v of [0.1, 0.5, 0.9]) if (sees(at([c[0] + (c[2] - c[0]) * u, c[1] + (c[3] - c[1]) * v], d))) return false; return true; });
  }
  return bits;
}

// A Snapshot's trim: a tiling pattern (used in content drawn with `base`) cleaned to its own tile box.
// use: how what's kept paints with it (see rewriteContent's usePat).
// Whether the box A (page space), in the pattern's space (inv), holds a whole XStep x YStep.
function holdsStep(A, inv, xs, ys) {
  const q = [[A[0], A[1]], [A[2], A[1]], [A[2], A[3]], [A[0], A[3]]].map((p) => apply(inv, p));
  const u = [q[1][0] - q[0][0], q[1][1] - q[0][1]];
  const v = [q[3][0] - q[0][0], q[3][1] - q[0][1]];
  const flat = (w) => Math.abs(w[0]) < 1e-9 * Math.hypot(...w) || Math.abs(w[1]) < 1e-9 * Math.hypot(...w);
  if (flat(u) && flat(v)) { const b = bboxOf(q); return b[2] - b[0] >= xs && b[3] - b[1] >= ys; } // (a box there too)
  const area = Math.abs(u[0] * v[1] - u[1] * v[0]); // (turned: a circle that holds the step fits in it)
  return Math.min(area / Math.hypot(...u), area / Math.hypot(...v)) >= Math.hypot(xs, ys);
}

// Whether any of a convex shape (page space) shows in a painted shape ({ subs, view }: see usePat):
// only ever true too often, as each clip is looked at by itself. `all`: whether the whole of it does.
function partShows({ subs, view }, quad, all = false) {
  const b = bboxOf(quad);
  const v = view.box;
  if (all ? !boxWithin(b, v) : !(v[2] > v[0] && v[3] > v[1] && polyMeetsBox(quad, v))) return false;
  const mid = [quad.reduce((n, p) => n + p[0], 0) / quad.length, quad.reduce((n, p) => n + p[1], 0) / quad.length];
  const crossed = (pts) => pts.some((p, i) => {
    const q = pts[(i + 1) % pts.length];
    return Math.max(p[0], q[0]) >= b[0] && Math.min(p[0], q[0]) <= b[2] && Math.max(p[1], q[1]) >= b[1] && Math.min(p[1], q[1]) <= b[3] && convexMeet([p, q], quad);
  });
  return [subs, ...view.paths].every((s) => (all ? insidePath(s, mid) && !s.some(crossed) : insidePath(s, mid) || s.some(crossed)));
}
// The copies of a tile that can show in `shapes`, as [shape, dx, dy] (in its own space). Too many to go
// through: it stops, and the snapshot is kept as a picture (`few`: only the first of them, for looking).
function* tileCopies({ cell, xs, ys, inv }, shapes, few = false) {
  let left = few ? 20000 : 60000;
  for (const s of shapes) {
    const b = bboxOf(s.subs.flat());
    const v = s.view.box;
    const c = [Math.max(b[0], v[0]), Math.max(b[1], v[1]), Math.min(b[2], v[2]), Math.min(b[3], v[3])];
    if (!(c[2] > c[0] && c[3] > c[1])) continue;
    const q = bboxOf(cornersOf(c).map((p) => apply(inv, p)));
    for (let i = Math.ceil((q[0] - cell[2]) / xs); i <= Math.floor((q[2] - cell[0]) / xs); i++) {
      for (let j = Math.ceil((q[1] - cell[3]) / ys); j <= Math.floor((q[3] - cell[1]) / ys); j++) {
        if (!left--) { if (few) return; throw new Error('a pattern repeated too often to check'); }
        yield [s, i * xs, j * ys];
      }
    }
  }
}
const tileQuad = ({ toPage }, c, dx, dy) => cornersOf(c).map((p) => apply(toPage, [p[0] + dx, p[1] + dy]));
function wholeTileShows(tile, shapes) {
  for (const [s, dx, dy] of tileCopies(tile, shapes, true)) if (partShows(s, tileQuad(tile, tile.cell, dx, dy), true)) return true;
  return false;
}
// For a tile of nothing but plain lines and shapes in plain colors (ordinary hatching): its drawing with
// only what shows in some copy of it. Each line is followed through every copy, across its width, and
// keeps the lengths where some of it does. A filled shape or a thick line stays if all of it shows in
// one copy, goes if none does in any, and otherwise it isn't sure (it throws: a picture instead).
// Anything else in it (text, pictures, drawings, patterns, dashes, graphics states, clips): null.
const TILE_OPS = new Set(['q', 'Q', 'cm', 'w', 'J', 'j', 'M', 'd', 'i', 'ri', ...PAINT, ...BUILD, 'W', 'W*', 'g', 'G', 'rg', 'RG', 'k', 'K', 'cs', 'CS', 'sc', 'SC', 'scn', 'SCN']);
function shownOfTile(bytes, tile, shapes) {
  const { cell, toPage } = tile;
  const copies = [...tileCopies(tile, shapes)].map(([s, dx, dy]) => {
    const own = tileQuad(tile, cell, dx, dy);
    const paths = [s.subs, [cornersOf(s.view.box)], [own], ...s.view.paths];
    const b = paths.reduce((v, l) => { const q = bboxOf(l.flat()); return [Math.max(v[0], q[0]), Math.max(v[1], q[1]), Math.min(v[2], q[2]), Math.min(v[3], q[3])]; }, [-Infinity, -Infinity, Infinity, Infinity]);
    return { s, dx, dy, paths, b, sides: paths.reduce((n, l) => n + l.reduce((m, pts) => m + pts.length, 0), 0) };
  }).filter(({ b }) => b[2] > b[0] && b[3] > b[1]);
  let work = 2e8;
  const spend = (n) => { if ((work -= n) < 0) throw new Error('a pattern painted in too many pieces to check'); };
  // The parts of a line (in the tile) that show in one copy.
  const shownIn = (c, a, b) => {
    spend(5);
    const p = apply(toPage, [a[0] + c.dx, a[1] + c.dy]);
    const q = apply(toPage, [b[0] + c.dx, b[1] + c.dy]);
    if (Math.max(p[0], q[0]) < c.b[0] || Math.min(p[0], q[0]) > c.b[2] || Math.max(p[1], q[1]) < c.b[1] || Math.min(p[1], q[1]) > c.b[3]) return [];
    spend(c.sides);
    const d = [q[0] - p[0], q[1] - p[1]];
    const ts = [0, 1];
    for (const path of c.paths) {
      for (const pts of path) {
        for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
          const e = [pts[i][0] - pts[j][0], pts[i][1] - pts[j][1]];
          const k = d[0] * e[1] - d[1] * e[0];
          if (Math.abs(k) < 1e-12) continue;
          const f = [pts[j][0] - p[0], pts[j][1] - p[1]];
          const t = (f[0] * e[1] - f[1] * e[0]) / k;
          const u = (f[0] * d[1] - f[1] * d[0]) / k;
          if (t > 0 && t < 1 && u > -1e-6 && u < 1 + 1e-6) ts.push(t);
        }
      }
    }
    ts.sort((x, y) => x - y);
    spend(c.sides * ts.length);
    const out = [];
    for (let i = 0; i + 1 < ts.length; i++) {
      if (ts[i + 1] - ts[i] < 1e-9) continue;
      const t = (ts[i] + ts[i + 1]) / 2;
      const mid = [p[0] + d[0] * t, p[1] + d[1] * t];
      if (c.paths.every((path) => insidePath(path, mid))) out.push([ts[i], ts[i + 1]]);
    }
    return out;
  };
  const full = (l) => l.length === 1 && l[0][0] === 0 && l[0][1] === 1;
  // Whether a box of the tile shows: all of it in one copy, none in any, or neither's sure.
  const shows = (b) => {
    const c = [Math.max(b[0], cell[0]), Math.max(b[1], cell[1]), Math.min(b[2], cell[2]), Math.min(b[3], cell[3])];
    if (c[2] < c[0] || c[3] < c[1]) return false;
    let some = false;
    for (const k of copies) {
      spend(k.sides * 4);
      const quad = tileQuad(tile, c, k.dx, k.dy);
      if (!partShows(k.s, quad)) continue;
      if (partShows(k.s, quad, true)) return true;
      some = true;
    }
    if (some) throw new Error('a pattern whose tile isn\'t sure to show whole in what\'s kept');
    return false;
  };
  // What shows of each piece of a line: [t0, t1] ranges.
  const along = (sp, op, gs, inv) => {
    const size = scaleOf(gs.ctm) * scaleOf(toPage);
    const h = Math.max(Math.abs(gs.lw) / 2, 0.05 / size); // (in the space its width is in)
    const steps = Math.max(1, Math.ceil((h * size) / 0.25));
    const P = (p) => apply(gs.ctm, p);
    const pts = lineOf(sp, op);
    const u = pts.map((p) => apply(inv, p));
    const dir = u.slice(1).map((b, i) => { const l = Math.hypot(b[0] - u[i][0], b[1] - u[i][1]); return l > 1e-9 ? [(b[0] - u[i][0]) / l, (b[1] - u[i][1]) / l, l] : null; });
    const parts = dir.map((d, i) => {
      if (!d) return [];
      let got = [];
      for (const c of copies) {
        for (let k = -steps; k <= steps && !full(got); k++) {
          const n = [(-d[1] * h * k) / steps, (d[0] * h * k) / steps];
          const more = shownIn(c, P([u[i][0] + n[0], u[i][1] + n[1]]), P([u[i + 1][0] + n[0], u[i + 1][1] + n[1]]));
          if (more.length) got = joinRanges([...got, ...more]);
        }
        if (full(got)) break;
      }
      return got;
    });
    keepEnds(parts, dir, u, isClosed(sp, op), gs, h, size, (p, to) => to.some((q) => copies.some((c) => shownIn(c, P(p), P(q)).length)));
    return parts;
  };
  let gs = { ctm: [1, 0, 0, 1, 0, 0], lw: 1, cap: 0, join: 0, miter: 10, dash: null };
  const stack = [];
  let a = [];
  let path = [];
  let text = ''; // (the path as it was drawn)
  let clip = false;
  let out = '';
  for (const tk of tokenize(bytes)) {
    if (tk.t !== 'op') { a.push(tk); continue; }
    const op = tk.v;
    if (!TILE_OPS.has(op)) return null;
    const nums = a.filter((x) => x.t === 'num').map((x) => x.v);
    if (/^(scn|SCN)$/.test(op) && a.some((x) => x.t === 'name')) return null;
    if (op === 'd' && a.filter((x) => x.t === 'num').slice(0, -1).some((x) => x.v > 0)) return null;
    const said = `${latin1(bytes.subarray(a[0]?.s ?? tk.s, tk.e))}\n`;
    a = [];
    const P = (x, y) => apply(gs.ctm, [x, y]);
    const cur = path[path.length - 1];
    if (BUILD.has(op) || op === 'W' || op === 'W*') text += said;
    if (op === 'q') stack.push(gs);
    else if (op === 'Q') gs = stack.pop() || gs;
    else if (op === 'cm') { if (nums.length !== 6) return null; gs = { ...gs, ctm: mul(gs.ctm, nums) }; } else if (op === 'w') gs = { ...gs, lw: nums[0] ?? gs.lw };
    else if (op === 'J') gs = { ...gs, cap: nums[0] ?? 0 };
    else if (op === 'j') gs = { ...gs, join: nums[0] ?? 0 };
    else if (op === 'M') gs = { ...gs, miter: nums[0] ?? 10 };
    else if (op === 'm' || (op === 'l' && !cur)) path.push({ pts: [P(nums[0], nums[1])], closed: false });
    else if (op === 'l') cur.pts.push(P(nums[0], nums[1]));
    else if (op === 're') { const [x, y, w, h] = nums; path.push({ pts: [P(x, y), P(x + w, y), P(x + w, y + h), P(x, y + h)], closed: true }); } else if (op === 'h') { if (cur) cur.closed = true; } else if (op === 'W' || op === 'W*') clip = true;
    else if (BUILD.has(op)) {
      if (!cur) return null;
      const p0 = cur.pts[cur.pts.length - 1];
      const n = nums.length === 6 ? nums : op === 'v' ? [null, null, ...nums] : [...nums, nums[2], nums[3]];
      cur.pts.push(...flattenCurve(p0, n[0] === null ? p0 : P(n[0], n[1]), P(n[2], n[3]), P(n[4], n[5])));
    }
    if (!PAINT.has(op)) { if (!BUILD.has(op) && op !== 'W' && op !== 'W*') out += said; continue; }
    const subs = path;
    const was = text;
    const clips = clip;
    path = []; text = ''; clip = false;
    if (clips) {
      // (a clip that hides nothing of the tile: its own box. Any other could hide what's kept)
      const b = op === 'n' && subs.length === 1 && rectOf(subs[0].pts);
      if (!b || !boxWithin(cell, b)) return null;
      continue;
    }
    if (op === 'n' || !subs.length) continue;
    const inv = invert(gs.ctm);
    if (!inv) return null;
    const fills = !/^[Ss]$/.test(op);
    const strokes = /^[SsBb]/.test(op);
    const thin = !fills && halfWidth(gs) * scaleOf(toPage) <= 2;
    const pt = (p) => { const q = apply(inv, p); return `${fmt(q[0])} ${fmt(q[1])}`; };
    if (thin) {
      const lines = subs.map((sp) => ({ ...sp, pts: apartPoints(sp, op) }));
      // (a line of no length: a dot as wide as the line, if its ends are round or square)
      const dot = (sp, i) => { const [x, y] = sp.pts[0]; const by = halfWidth(gs) * 1.5; return gs.cap && subs[i].pts.length > 1 && shows([x - by, y - by, x + by, y + by]); };
      const parts = lines.map((sp, i) => (sp.pts.length > 1 ? along(sp, op, gs, inv) : dot(sp, i) ? [[[0, 1]]] : []));
      if (parts.every((l) => l.length && l.every(full))) { out += `${was}${op}\n`; continue; }
      lines.forEach((sp, i) => {
        if (!parts[i].some((l) => l.length)) return;
        if (sp.pts.length < 2) { out += `${pt(sp.pts[0])} m ${pt(sp.pts[0])} l S\n`; return; }
        let k = 0;
        out += `${strokeParts([sp], op, gs, inv, () => parts[i][k++]).text}\n`;
      });
      continue;
    }
    // (shapes of one path that don't touch are each looked at by themselves)
    const boxes = subs.map((sp) => { const b = bboxOf(sp.pts); const by = strokes ? Math.max(1.5 * halfWidth(gs), reachOf(sp, op, gs)) : 0; return [b[0] - by, b[1] - by, b[2] + by, b[3] + by]; });
    const apart = subs.length < 300 && boxes.every((b, i) => !boxes.some((c, j) => j > i && boxesMeet(b, c)));
    const sets = apart ? subs.map((sp, i) => [[sp], boxes[i]]) : [[subs, bboxOf(boxes.flatMap((b) => [[b[0], b[1]], [b[2], b[3]]]))]];
    const kept = sets.filter(([, b]) => shows(b));
    if (kept.length === sets.length) out += `${was}${op}\n`;
    else if (kept.length) out += `${kept.flatMap(([l]) => l).map((sp) => `${pt(sp.pts[0])} m ${sp.pts.slice(1).map((p) => `${pt(p)} l`).join(' ')}${sp.closed ? ' h' : ''}`).join('\n')}\n${op}\n`;
  }
  return enc.encode(out);
}

async function sanitizePattern(job, pat, base, depth, use) {
  const ctx = job.doc.context;
  const nums = (k) => pat.dict.lookupMaybe(N(k), PDFArray)?.asArray().map((x) => ctx.lookup(x).asNumber());
  const M = nums('Matrix') || [1, 0, 0, 1, 0, 0];
  const bb = nums('BBox');
  const xs = Math.abs(pat.dict.lookupMaybe(N('XStep'), PDFNumber)?.asNumber() || 0);
  const ys = Math.abs(pat.dict.lookupMaybe(N('YStep'), PDFNumber)?.asNumber() || 0);
  const toPage = mul(base, M);
  const inv = invert(toPage);
  if (!bb || bb.length !== 4 || !inv || !(xs > 0) || !(ys > 0)) throw new Error('a pattern that can\'t be checked');
  const cell = [Math.min(bb[0], bb[2]), Math.min(bb[1], bb[3]), Math.max(bb[0], bb[2]), Math.max(bb[1], bb[3])];
  job.far([[cell[0], cell[1]], [cell[2], cell[3]]]);
  // Kept as it is if every part of the tile shows: one of the kept shapes is a filled box (its part in
  // the area, inside the clip) that holds a whole step of it, or a whole copy of it shows in a shape of
  // any kind. Else, for plain hatching (a tile of nothing but lines and shapes), only what shows of it
  // is kept. Otherwise not sure (a picture instead): strokes, text and masks don't count.
  let drawing = null;
  if (!use.rects.some((A) => holdsStep(A, inv, xs, ys))) {
    const tile = { cell, xs, ys, toPage, inv };
    if (!wholeTileShows(tile, use.shapes)) {
      drawing = use.unsure ? null : shownOfTile(decodeStream(pat), tile, use.shapes);
      if (!drawing) throw new Error('a pattern whose tile isn\'t sure to show whole in what\'s kept');
    }
  }
  const own = [[-FAR, -FAR, FAR, cell[1]], [-FAR, cell[3], FAR, FAR], [-FAR, cell[1], cell[0], cell[3]], [cell[2], cell[1], FAR, cell[3]]];
  const pres0 = pat.dict.lookupMaybe(N('Resources'), PDFDict);
  const pres = pres0 ? pres0.clone(ctx) : ctx.obj({});
  const kept = { boxes: job.boxes, fills: job.fills, isText: job.isText, took: job.took, polys: job.polys, area: job.area };
  Object.assign(job, { boxes: own, fills: own.map(() => null), isText: own.map(() => false), took: own.map(() => null), polys: null, area: cell });
  const n0 = job.images.length;
  let out;
  try {
    out = await rewriteContent(job, drawing || decodeStream(pat), pres, [1, 0, 0, 1, 0, 0], { clipBox: cell, view: { box: cell, paths: [] } }, depth + 1);
    await flushImages(job, n0);
  } finally { Object.assign(job, kept); }
  if (!out && !drawing) return null;
  const made = ctx.flateStream(out || drawing, {});
  for (const [k, v] of pat.dict.entries()) if (!NOT_COPIED.includes(k.asString().slice(1))) made.dict.set(k, v);
  made.dict.set(N('Resources'), pres);
  return ctx.register(made);
}

// The painted path minus the boxes, written back in the path's own (user) space.
// (wide, for a redaction or a Snapshot's trim: lines count as wide as they're drawn, see strokesOutside)
function rebuildPath(job, subs, op, inv, wide = null) {
  const U = (p) => apply(inv, p);
  const pt = (p) => { const q = U(p); return `${fmt(q[0])} ${fmt(q[1])}`; };
  const fills = ['f', 'F', 'f*', 'B', 'B*', 'b', 'b*'].includes(op);
  const strokes = ['S', 's', 'B', 'B*', 'b', 'b*'].includes(op);
  const evenOdd = op.endsWith('*');
  let out = '';
  if (fills) {
    const all = subs.flatMap((sp) => sp.pts);
    const bb = bboxOf(all);
    const bound = [bb[0] - 1, bb[1] - 1, bb[2] + 1, bb[3] + 1];
    let s = '';
    for (const cell of outsideCells(job.boxes, bound, job.tilesDone)) {
      for (const sp of subs) {
        if (sp.pts.length < 3) continue;
        const poly = clipPolyToBox(sp.pts, cell);
        if (poly.length < 3) continue;
        s += `${pt(poly[0])} m ${poly.slice(1).map((p) => `${pt(p)} l`).join(' ')} h `;
      }
    }
    if (s) out += `${s}${evenOdd ? 'f*' : 'f'} `;
  }
  if (strokes && wide) out += strokesOutside(job, subs, op, inv, wide);
  else if (strokes) {
    let s = '';
    for (const sp of subs) {
      const pts = (op === 's' || op === 'b' || op === 'b*' || sp.closed) && sp.pts.length > 2 ? [...sp.pts, sp.pts[0]] : sp.pts;
      let open = false;
      let last = null;
      for (let i = 0; i + 1 < pts.length; i++) {
        const a = pts[i];
        const b = pts[i + 1];
        for (const [t0, t1] of outsideRanges(a, b, job.boxes)) {
          const p0 = [a[0] + (b[0] - a[0]) * t0, a[1] + (b[1] - a[1]) * t0];
          const p1 = [a[0] + (b[0] - a[0]) * t1, a[1] + (b[1] - a[1]) * t1];
          if (!open || !last || Math.hypot(p0[0] - last[0], p0[1] - last[1]) > 1e-6) s += `${pt(p0)} m `;
          s += `${pt(p1)} l `;
          open = true;
          last = p1;
        }
        if (outsideRanges(a, b, job.boxes).at(-1)?.[1] !== 1) open = false;
      }
    }
    if (s) out += `${s}S `;
  }
  return out || 'n';
}

// ---------- lines as wide as they're drawn ----------

const dashOf = (list, from) => { const d = (list || []).filter((x) => typeof x === 'number').map(Math.abs); return d.some((x) => x > 0) ? { list: d, from: from || 0 } : null; };
const scaleOf = (m) => Math.max(Math.hypot(m[0], m[1]), Math.hypot(m[2], m[3]));
const halfWidth = (gs) => (Math.abs(gs.lw) / 2) * scaleOf(gs.ctm); // (on the page)
const isClosed = (sp, op) => sp.closed || op === 's' || op === 'b' || op === 'b*';
// A closed or open line's points, the first again at the end of a closed one.
const lineOf = (sp, op) => (isClosed(sp, op) && sp.pts.length > 2 ? [...sp.pts, sp.pts[0]] : sp.pts);

// A line's dashes: their lengths (on, off, on…), which one it starts in and how much of that is left. A
// dash of no length right at the start counts: with round ends it's a dot.
function dashStart({ list: d, from }) {
  const list = d.length % 2 ? [...d, ...d] : d;
  const all = list.reduce((x, y) => x + y, 0);
  let k = 0;
  let left = ((from % all) + all) % all;
  while (left >= list[k] && (left > 1e-9 || list[k] > 0 || k % 2)) { left -= list[k]; k = (k + 1) % list.length; }
  return { list, all, k, left: list[k] - left };
}

// Everything a stroke paints, as shapes on the page with straight sides (all wound the same way): its
// pieces, dashes, corners and ends. inv: from the page to the space the line's width is in.
function strokeShapes(subs, op, gs, inv) {
  const h = Math.abs(gs.lw) / 2;
  const out = [];
  const put = (pts) => {
    const q = pts.map((p) => apply(gs.ctm, p));
    let turn = 0;
    q.forEach((p, i) => { const n = q[(i + 1) % q.length]; turn += p[0] * n[1] - n[0] * p[1]; });
    if (Math.abs(turn) > 1e-9) out.push(turn < 0 ? q.reverse() : q);
  };
  const round = (c) => put(Array.from({ length: 48 }, (_, i) => [c[0] + h * Math.cos((i * Math.PI) / 24), c[1] + h * Math.sin((i * Math.PI) / 24)]));
  for (const sp of subs) {
    const pts = [];
    for (const p of lineOf(sp, op).map((x) => apply(inv, x))) if (!pts.length || Math.hypot(p[0] - pts[pts.length - 1][0], p[1] - pts[pts.length - 1][1]) > 1e-9) pts.push(p);
    if (pts.length === 1) {
      const [x, y] = pts[0];
      if (gs.cap === 1) round(pts[0]); else if (gs.cap === 2) put([[x - h, y - h], [x + h, y - h], [x + h, y + h], [x - h, y + h]]);
      continue;
    }
    if (pts.length < 2) continue;
    const closed = isClosed(sp, op);
    const dir = [];
    for (let i = 0; i + 1 < pts.length; i++) { const l = Math.hypot(pts[i + 1][0] - pts[i][0], pts[i + 1][1] - pts[i][1]); dir.push([(pts[i + 1][0] - pts[i][0]) / l, (pts[i + 1][1] - pts[i][1]) / l, l]); }
    const cap = (p, d, sign) => {
      if (gs.cap === 1) round(p);
      else if (gs.cap === 2) { const e = [p[0] + sign * d[0] * h, p[1] + sign * d[1] * h]; put([[p[0] - d[1] * h, p[1] + d[0] * h], [e[0] - d[1] * h, e[1] + d[0] * h], [e[0] + d[1] * h, e[1] - d[0] * h], [p[0] + d[1] * h, p[1] - d[0] * h]]); }
    };
    const corner = (p, a, b) => {
      const cr = a[0] * b[1] - a[1] * b[0];
      const co = a[0] * b[0] + a[1] * b[1];
      if (Math.abs(cr) < 1e-9 && co > 0) return;
      if (gs.join === 1 && co < 0.97) { round(p); return; }
      const side = cr > 0 ? -1 : 1; // (the outside of the bend)
      const n1 = [-a[1] * side * h, a[0] * side * h];
      const n2 = [-b[1] * side * h, b[0] * side * h];
      const tip = [];
      const half = Math.sqrt(Math.max(0, (1 + co) / 2)); // (1 / how far the point reaches, in half widths)
      if (gs.join === 0 && half > 1e-6 && 1 / half <= gs.miter) tip.push([p[0] + (n1[0] + n2[0]) / (1 + co), p[1] + (n1[1] + n2[1]) / (1 + co)]);
      put([p, [p[0] + n1[0], p[1] + n1[1]], ...tip, [p[0] + n2[0], p[1] + n2[1]]]);
    };
    // Along the line, dash by dash.
    let { list, all, k, left } = gs.dash ? dashStart(gs.dash) : { list: null, k: 0, left: Infinity };
    if (list) {
      if (dir.reduce((n, d) => n + d[2], 0) / all > 20000) throw new Error('A dashed line on this page has too many dashes to go through.');
    }
    const firstOn = k % 2 === 0;
    if (firstOn && !(closed && !list)) cap(pts[0], dir[0], -1);
    dir.forEach((d, i) => {
      let at = 0;
      while (at < d[2] - 1e-9) {
        const go = Math.min(left, d[2] - at);
        const p = [pts[i][0] + d[0] * at, pts[i][1] + d[1] * at];
        const q = [p[0] + d[0] * go, p[1] + d[1] * go];
        if (k % 2 === 0) put([[p[0] - d[1] * h, p[1] + d[0] * h], [q[0] - d[1] * h, q[1] + d[0] * h], [q[0] + d[1] * h, q[1] - d[0] * h], [p[0] + d[1] * h, p[1] - d[0] * h]]);
        at += go;
        left -= go;
        while (left <= 1e-9) { if (k % 2 === 0) cap(q, d, 1); k = (k + 1) % list.length; left = list[k]; if (k % 2 === 0) cap(q, d, -1); }
      }
      if (k % 2) return;
      if (i + 1 < dir.length) corner(pts[i + 1], d, dir[i + 1]);
      else if (closed && firstOn) corner(pts[0], d, dir[0]);
      else cap(pts[i + 1], d, 1);
    });
  }
  return out;
}

// How far from its middle a line paints: half its width, or as far as its sharpest corner goes.
function reachOf(sp, op, gs) {
  const h = halfWidth(gs);
  let far = h;
  if (gs.join === 0) {
    const p = lineOf(sp, op);
    for (let i = 1; i < p.length; i++) {
      const n = i + 1 < p.length ? p[i + 1] : isClosed(sp, op) ? p[1] : null;
      if (!n) continue;
      const a = [p[i][0] - p[i - 1][0], p[i][1] - p[i - 1][1]];
      const b = [n[0] - p[i][0], n[1] - p[i][1]];
      const half = Math.sqrt(Math.max(0, (1 + (a[0] * b[0] + a[1] * b[1]) / ((Math.hypot(...a) * Math.hypot(...b)) || 1)) / 2));
      if (half > 1e-6 && 1 / half <= gs.miter) far = Math.max(far, h / half);
    }
  }
  return far;
}

// What two lists of [t0, t1] ranges have in common.
const meetRanges = (A, B) => A.flatMap(([x, y]) => B.map(([p, q]) => [Math.max(x, p), Math.min(y, q)]).filter(([p, q]) => q > p));
// A line's points, without those right on the one before.
function apartPoints(sp, op) {
  const same = (p, q) => Math.hypot(p[0] - q[0], p[1] - q[1]) < 1e-9 * Math.max(1, Math.abs(p[0]), Math.abs(p[1]));
  const pts = sp.pts.filter((p, i) => !i || !same(p, sp.pts[i - 1]));
  if (pts.length > 2 && isClosed(sp, op) && same(pts[0], pts[pts.length - 1])) pts.pop();
  return pts;
}
// [t0, t1] ranges put in order, those that meet made one.
function joinRanges(list) {
  const out = [];
  for (const [t0, t1] of list.sort((x, y) => x[0] - y[0])) {
    const last = out[out.length - 1];
    if (last && t0 <= last[1] + 1e-6) last[1] = Math.max(last[1], t1); else out.push([t0, t1]);
  }
  for (const k of out) { if (k[0] < 1e-6) k[0] = 0; if (k[1] > 1 - 1e-6) k[1] = 1; }
  return out;
}

// A path made of the parts of lines that `keeps(a, b)` lets stay ([t0, t1] ranges of each piece),
// stroked: a dashed one's dashes stay where they were.
function strokeParts(subs, op, gs, inv, keeps) {
  const pt = (p) => { const q = apply(inv, p); return `${fmt(q[0])} ${fmt(q[1])}`; };
  let s = '';
  let cutAny = false;
  const dash = (at) => `[${gs.dash.list.map(fmt).join(' ')}] ${fmt(at)} d `;
  for (const sp of subs) {
    const pts = lineOf(sp, op);
    const parts = pts.slice(1).map((b, i) => keeps(pts[i], b));
    const whole = parts.every((l) => l.length === 1 && l[0][0] <= 0 && l[0][1] >= 1);
    if (!whole) cutAny = true;
    if (whole) {
      if (pts.length < 2 && !sp.pts.length) continue;
      s += `${gs.dash ? dash(gs.dash.from) : ''}${pt(sp.pts[0])} m ${sp.pts.slice(1).map((p) => `${pt(p)} l`).join(' ')} ${isClosed(sp, op) ? 'h ' : ''}${gs.dash ? 'S ' : ''}`;
      continue;
    }
    let gone = 0; // (how far along the line, in its own space)
    let open = false;
    const end = () => { if (open && gs.dash) s += 'S '; open = false; };
    let order = parts.map((list, i) => [list, i]);
    // (a closed one, still there where it starts and ends, goes round from a gap: that corner stays joined)
    if (!gs.dash && isClosed(sp, op) && parts[0][0]?.[0] <= 1e-9 && parts[parts.length - 1].at(-1)?.[1] >= 1 - 1e-9) {
      const k = parts.findIndex((l) => !(l.length === 1 && l[0][0] <= 1e-9 && l[0][1] >= 1 - 1e-9));
      const from = (l) => l[0] <= 1e-9;
      order = [[parts[k].filter((l) => !from(l)), k], ...order.slice(k + 1), ...order.slice(0, k), [parts[k].filter(from), k]];
    }
    order.forEach(([list, i]) => {
      const a = pts[i];
      const b = pts[i + 1];
      const on = (t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
      const [u, v] = [apply(inv, a), apply(inv, b)];
      const len = Math.hypot(v[0] - u[0], v[1] - u[1]);
      for (const [t0, t1] of list) {
        if (!open || t0 > 1e-9) { end(); s += `${gs.dash ? dash(gs.dash.from + gone + len * t0) : ''}${pt(on(t0))} m `; open = true; }
        s += `${pt(on(t1))} l `;
        if (t1 < 1 - 1e-9) end();
      }
      if (!list.length) end();
      gone += len;
    });
    end();
  }
  if (s && gs.dash) s += dash(gs.dash.from); else if (s) s += 'S ';
  return { text: s, cutAny };
}

// A dashed line's dashes, each a line of its own (a dash of no length: a dot), where it was.
function dashesOf(sp, op, gs, inv) {
  const pts = apartPoints(sp, op);
  const u = (isClosed(sp, op) ? [...pts, pts[0]] : pts).map((p) => apply(inv, p));
  let { list, all, k, left } = dashStart(gs.dash);
  const long = u.slice(1).reduce((n, b, i) => n + Math.hypot(b[0] - u[i][0], b[1] - u[i][1]), 0);
  if (long / all > 20000) throw new Error('A dashed line on this page has too many dashes to go through.');
  const out = [];
  let now = u.length && k % 2 === 0 ? [u[0]] : null;
  const end = () => { if (now) out.push({ pts: now.map((p) => apply(gs.ctm, p)), closed: false }); now = null; };
  u.slice(1).forEach((b, i) => {
    const a = u[i];
    const l = Math.hypot(b[0] - a[0], b[1] - a[1]);
    for (let at = 0; at < l - 1e-9;) {
      const go = Math.min(left, l - at);
      at += go;
      left -= go;
      const q = [a[0] + ((b[0] - a[0]) * at) / l, a[1] + ((b[1] - a[1]) * at) / l];
      now?.push(q);
      while (left <= 1e-9) { end(); k = (k + 1) % list.length; left = list[k]; if (k % 2 === 0) now = left > 1e-9 ? [q] : [q, q]; }
    }
  });
  end();
  return out;
}

// Corners and ends of a line reach further than the line does: if some of one shows where the line beside
// it doesn't, a hair of the line stays there, to draw it. parts: what stays of each piece of it; dir, u:
// those pieces' directions and lengths, and its points (in the space its width is in); h: half its
// width; size: how big that space is on the page; seen(p, to): whether any of the lines from p shows.
function keepEnds(parts, dir, u, closed, gs, h, size, seen) {
  const around = (p) => Array.from({ length: 16 }, (_, i) => [p[0] + h * Math.cos((i * Math.PI) / 8), p[1] + h * Math.sin((i * Math.PI) / 8)]);
  const hair = (i, end) => { const t = Math.min(0.5, Math.max(0.02 / size, 0.001) / dir[i][2]); parts[i] = joinRanges([...parts[i], end ? [1 - t, 1] : [0, t]]); };
  const at = (i, end) => parts[i].some((r) => (end ? r[1] === 1 : r[0] === 0));
  const real = dir.map((d, i) => (d ? i : -1)).filter((i) => i >= 0);
  if (!real.length) return;
  const cap = (i, end) => {
    if (!gs.cap || at(i, end)) return;
    const [d, p] = [dir[i], u[end ? i + 1 : i]];
    const e = end ? h : -h;
    const to = [p[0] + d[0] * e, p[1] + d[1] * e];
    const corners = [[to[0] - d[1] * h, to[1] + d[0] * h], [to[0] + d[1] * h, to[1] - d[0] * h]];
    if (gs.cap === 1 ? seen(p, around(p)) : seen(p, [to, ...corners]) || seen(corners[0], [corners[1]])) hair(i, end);
  };
  if (!closed) cap(real[0], false);
  real.forEach((i, n) => {
    const next = n + 1 < real.length ? real[n + 1] : closed ? real[0] : -1;
    if (next < 0) { cap(i, true); return; }
    if (at(i, true) && at(next, false)) return;
    const [a, b, p] = [dir[i], dir[next], u[i + 1]];
    const cr = a[0] * b[1] - a[1] * b[0];
    const co = a[0] * b[0] + a[1] * b[1];
    const side = cr > 0 ? -1 : 1;
    const n1 = [p[0] - a[1] * side * h, p[1] + a[0] * side * h];
    const n2 = [p[0] - b[1] * side * h, p[1] + b[0] * side * h];
    const half = Math.sqrt(Math.max(0, (1 + co) / 2));
    // (a sharp one: from its point back along both sides and its middle)
    const tip = gs.join === 0 && half > 1e-6 && 1 / half <= gs.miter ? [p[0] + (n1[0] + n2[0] - 2 * p[0]) / (1 + co), p[1] + (n1[1] + n2[1] - 2 * p[1]) / (1 + co)] : null;
    if (tip ? seen(tip, [p, n1, n2]) : seen(p, gs.join === 1 ? around(p) : [n1, n2, [(n1[0] + n2[0]) / 2, (n1[1] + n2[1]) / 2]])) { hair(i, true); hair(next, false); }
  });
}

// A redaction's strokes minus the boxes. Thin lines are cut where they enter a box. A thicker one that
// any part of reaches under a box is made a filled shape, so that all of it outside stays and none of
// it inside does. (A Snapshot's trim: the same, but a thin line stays wherever any of its width is
// outside the boxes, so that nothing that shows in the snapshot is lost.)
function strokesOutside(job, subs, op, inv, { gs, privateRes, here }) {
  // (an outline's cuts are made in spaces of their own, turned or slanted: widths are the page's)
  const onPage = job.space ? { ...gs, ctm: mul(invert(job.space), gs.ctm) } : gs;
  const h = halfWidth(onPage);
  const toPage = job.space && invert(job.space);
  // The parts of a line that are under no box.
  const clear = (p, q) => {
    let out = outsideRanges(p, q, job.boxes);
    // (outside all of an outline's cuts, not only this one: else a line along where two of them meet,
    // one side of it in each, would stay)
    for (const c of job.cuts || []) {
      if (!out.length) break;
      const to = mul(c.m, toPage);
      out = meetRanges(out, outsideRanges(apply(to, p), apply(to, q), [c.box]));
    }
    return out;
  };
  // A redaction's thin lines: what neither side of it, nor its middle, has under a box.
  const thin = (list) => strokeParts(list, op, gs, inv, (a, b) => {
    const l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
    const n = [(-(b[1] - a[1]) / l) * h, ((b[0] - a[0]) / l) * h];
    let keep = [[0, 1]];
    for (const k of [0, 1, -1]) keep = meetRanges(keep, clear([a[0] + n[0] * k, a[1] + n[1] * k], [b[0] + n[0] * k, b[1] + n[1] * k]));
    return keep;
  }).text;
  // A Snapshot's: what its middle or either side of it has outside them, and its ends and corners.
  const P = (p) => apply(gs.ctm, p);
  const w = Math.abs(gs.lw) / 2;
  const partsOf = (sp) => {
    const u = lineOf(sp, op).map((p) => apply(inv, p));
    const dir = u.slice(1).map((b, i) => { const l = Math.hypot(b[0] - u[i][0], b[1] - u[i][1]); return l > 1e-9 ? [(b[0] - u[i][0]) / l, (b[1] - u[i][1]) / l, l] : null; });
    const parts = dir.map((d, i) => (d ? joinRanges([0, w, -w].flatMap((k) => clear(P([u[i][0] - d[1] * k, u[i][1] + d[0] * k]), P([u[i + 1][0] - d[1] * k, u[i + 1][1] + d[0] * k])))) : []));
    keepEnds(parts, dir, u, isClosed(sp, op), gs, w, scaleOf(onPage.ctm), (p, to) => {
      const [a, ...l] = [p, ...to].map(P);
      const b = bboxOf([a, ...l]);
      return !job.boxes.some((r) => boxWithin(b, r)) && l.some((q) => clear(a, q).length);
    });
    // (each dash has ends of its own)
    return gs.dash && gs.cap ? parts.map((l, i) => (dir[i] ? joinRanges(l.map(([t0, t1]) => [Math.max(0, t0 - w / dir[i][2]), Math.min(1, t1 + w / dir[i][2])])) : l)) : parts;
  };
  const fineText = (list) => {
    const all = [];
    const lines = list.map((sp) => { const l = { ...sp, pts: apartPoints(sp, op) }; all.push(...partsOf(l)); return l; });
    return strokeParts(lines, op, gs, inv, () => all.shift()).text;
  };
  const asDrawn = (list) => `${list.map((sp) => `${pt(sp.pts[0])} m ${sp.pts.slice(1).map((p) => `${pt(p)} l`).join(' ')}${isClosed(sp, op) ? ' h' : ''}`).join(' ')} S `;
  const pt = (p) => { const q = apply(inv, p); return `${fmt(q[0])} ${fmt(q[1])}`; };
  if (!job.sanitize && h <= 0.5) return thin(subs);
  // (a Snapshot's: a part with no length draws a dot if its ends are round or square, or else nothing;
  // and nothing if its dashes start with a gap)
  const dot = (sp) => apartPoints(sp, op).length < 2;
  if (job.sanitize) subs = subs.filter((sp) => !dot(sp) || (gs.cap && !(gs.dash && dashStart(gs.dash).k % 2) && (sp.pts.length > 1 || isClosed(sp, op))));
  if (!subs.length) return '';
  // (a Snapshot's: one whose middle is all outside the boxes loses nothing, and stays as it is)
  const still = job.sanitize ? subs.filter((sp) => lineOf(sp, op).every((b, i, l) => { if (!i && l.length > 1) return true; const k = outsideRanges(l[Math.max(0, i - 1)], b, job.boxes); return k.length === 1 && k[0][0] === 0 && k[0][1] === 1; })) : [];
  if (still.length === subs.length) return asDrawn(subs);
  // See-through (or blended) lines painted at once must stay so, or they'd be darker where they cross:
  // all of them as lines, or all of them as one shape.
  const once = job.sanitize && (gs.seen < 1 || gs.blend || gs.maybeHidden);
  // The thinnest lines (0 wide is as thin as a screen or printer can draw) have to stay lines: a shape
  // that thin is next to nothing, or nothing.
  if (job.sanitize && h < 0.05) {
    // (dashes cut one by one are painted one by one, so they're made lines without dashes first)
    if (once && gs.dash) {
      const text = strokesOutside(job, subs.flatMap((sp) => (dot(sp) ? [sp] : dashesOf(sp, op, gs, inv))), 'S', inv, { gs: { ...gs, dash: null }, privateRes, here });
      return text && `[] 0 d ${text}[${gs.dash.list.map(fmt).join(' ')}] ${fmt(gs.dash.from)} d `;
    }
    const dots = subs.filter(dot);
    if (dots.length) {
      subs = subs.filter((sp) => !dot(sp));
      const shown = dots.map((sp) => sp.pts[0]).filter(([x, y]) => !job.boxes.some((b) => x >= b[0] && x <= b[2] && y >= b[1] && y <= b[3]));
      const text = subs.length ? strokesOutside(job, subs, op, inv, { gs, privateRes, here }) : '';
      const at = shown.map((p) => `${pt(p)} m ${pt(p)} l `).join('');
      return at && !(once && /^[-.\d]/.test(text)) ? `${at}S ${text}` : at + text; // (painted at once, where it's lines)
    }
  }
  // (and a thin line with a long sharp corner, or a dot, is as a thick one)
  let fine = job.sanitize && h <= 0.5 ? subs.filter((sp) => apartPoints(sp, op).length > 1 && reachOf({ ...sp, pts: toPage ? sp.pts.map((p) => apply(toPage, p)) : sp.pts }, op, onPage) <= 1) : [];
  if (fine.length === subs.length && (!once || !gs.dash)) return fineText(subs);
  if (once) fine = [];
  const plain = [];
  let s = '';
  for (const sp of subs) {
    if (fine.includes(sp)) continue;
    if (!once && still.includes(sp)) { plain.push(sp); continue; }
    const shapes = strokeShapes([sp], op, gs, inv);
    const under = (p) => job.boxes.some((r) => polyMeetsBox(p, r));
    if (!once && !shapes.some(under)) { plain.push(sp); continue; }
    const put = (poly) => { if (poly.length > 2) s += `${pt(poly[0])} m ${poly.slice(1).map((p) => `${pt(p)} l`).join(' ')} h `; };
    for (const p of shapes) {
      if (!under(p)) { put(p); continue; }
      const b = bboxOf(p);
      for (const cell of outsideCells(job.boxes, [b[0] - 1, b[1] - 1, b[2] + 1, b[3] + 1], job.tilesDone)) put(clipPolyToBox(p, cell));
    }
  }
  let out = (plain.length ? strokeParts(plain, op, gs, inv, () => [[0, 1]]).text : '') + (fine.length ? fineText(fine) : '');
  if (s) {
    let alpha = '';
    if (gs.seen !== gs.seenFill) { const nm = job.fresh('GS'); privateRes('ExtGState').set(N(nm), job.doc.context.obj({ Type: 'ExtGState', ca: gs.seen })); alpha = `/${nm} gs `; }
    // (a color kind named by the drawing around this one: listed here as well, under a name of its own)
    let { space } = gs.ink;
    if (gs.ink.patOf && gs.ink.patOf !== here) throw new Error('This page has a thick patterned line that PlanMark can\'t cut.');
    if (gs.ink.cs && gs.ink.csOf !== here) { const nm = job.fresh('CS'); privateRes('ColorSpace').set(N(nm), gs.ink.cs); space = `/${nm} cs `; }
    out += `q ${alpha}${space}${gs.ink.color} ${s}f Q `;
  }
  return out;
}

// A path with what the clips in force hide of it cut away, or null if they hide none of it. (For
// drawings something was redacted from elsewhere: the hidden end of a line may be just that.)
function trimPath(subs, op, gs) {
  const inv = invert(gs.ctm);
  const { view } = gs;
  if (!inv || !view || op === 'n') return null;
  let cutAny = false;
  const grow = (b, by) => [b[0] - by, b[1] - by, b[2] + by, b[3] + by];
  const fill = () => {
    const b = bboxOf(subs.flatMap((sp) => sp.pts));
    const v = grow(view.box, 1);
    const at = [Math.max(b[0] - 1, v[0]), Math.max(b[1] - 1, v[1]), Math.min(b[2] + 1, v[2]), Math.min(b[3] + 1, v[3])];
    let cells = [at];
    let some = !boxWithin(b, v);
    if (view.paths.length) {
      const n = 24;
      cells = [];
      for (let j = 0; j < n; j++) {
        let run = null;
        for (let i = 0; i < n; i++) {
          const c = [at[0] + ((at[2] - at[0]) * i) / n, at[1] + ((at[3] - at[1]) * j) / n, at[0] + ((at[2] - at[0]) * (i + 1)) / n, at[1] + ((at[3] - at[1]) * (j + 1)) / n];
          if (outOfView(view, cornersOf(c), 0.5)) { run = null; some = true; continue; }
          if (run) run[2] = c[2]; else { run = c; cells.push(run); }
        }
      }
    }
    if (some) cutAny = true;
    const pt = (p) => { const q = apply(inv, p); return `${fmt(q[0])} ${fmt(q[1])}`; };
    let s = '';
    if (!some) for (const sp of subs) s += `${pt(sp.pts[0])} m ${sp.pts.slice(1).map((p) => `${pt(p)} l`).join(' ')} h `;
    // (a hair of overlap between neighbouring cells hides seams)
    else for (const c of cells.length > 1 && !op.endsWith('*') ? cells.map((x) => grow(x, 0.03)) : cells) for (const sp of subs) { const poly = sp.pts.length > 2 ? clipPolyToBox(sp.pts, c) : []; if (poly.length > 2) s += `${pt(poly[0])} m ${poly.slice(1).map((p) => `${pt(p)} l`).join(' ')} h `; }
    return s;
  };
  let out = '';
  if (!/^[Ss]$/.test(op)) { const s = fill(); if (s) out += `${s}${op.endsWith('*') ? 'f*' : 'f'} `; }
  if (/^[SsBb]/.test(op)) {
    const h = halfWidth(gs);
    for (const sp of subs) {
      const far = Math.max(1.5 * h, reachOf(sp, op, gs));
      const by = 1 + far;
      const v = grow(view.box, by);
      const around = [[-FAR, -FAR, FAR, v[1]], [-FAR, v[3], FAR, FAR], [-FAR, v[1], v[0], v[3]], [v[2], v[1], FAR, v[3]]];
      const got = strokeParts([sp], op, gs, inv, (a, b) => {
        const list = outsideRanges(a, b, around);
        if (!view.paths.length) return list;
        // Halved until each piece shows, is hidden, or is short.
        const on = (t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
        const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
        const short = Math.max(2, len / 256);
        const keep = [];
        const go = (t0, t1) => {
          const [p, q] = [on(t0), on(t1)];
          if (outOfView(view, [p, p, q, q], by)) return;
          if ((t1 - t0) * len > short) { const m = (t0 + t1) / 2; go(t0, m); go(m, t1); return; }
          if (keep.length && Math.abs(keep[keep.length - 1][1] - t0) < 1e-9) keep[keep.length - 1][1] = t1; else keep.push([t0, t1]);
        };
        for (const [t0, t1] of list) go(t0, t1);
        return keep;
      });
      if (got.cutAny) cutAny = true;
      out += got.text;
    }
  }
  return cutAny ? out : null;
}

// ---------- images ----------

// Renders an image XObject at its own pixel size (via PDF.js, so every encoding works), paints
// over the boxes, and stores it as a new image.
async function redactImage(job, im) {
  const { doc } = job;
  const W0 = doc.context.lookup(im.stream.dict.get(N('Width')))?.asNumber?.() || 1;
  const H0 = doc.context.lookup(im.stream.dict.get(N('Height')))?.asNumber?.() || 1;
  const k = Math.min(1, Math.sqrt(120e6 / (W0 * H0)));
  let W = Math.max(1, Math.round(W0 * k));
  let H = Math.max(1, Math.round(H0 * k));
  const tmp = await PDFDocument.create();
  const copied = PDFObjectCopier.for(doc.context, tmp.context).copy(im.ref);
  const page = tmp.addPage([W, H]);
  page.node.set(N('Resources'), tmp.context.obj({ XObject: { Im: copied } }));
  page.node.set(N('Contents'), tmp.context.register(tmp.context.stream(`q ${W} 0 0 ${H} 0 0 cm /Im Do Q`)));
  const bytes = await tmp.save();
  const pdf = await pdfjsLib.getDocument({ data: bytes, isEvalSupported: false }).promise;
  const pg = await pdf.getPage(1);
  const vp = pg.getViewport({ scale: 1 });
  let canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  let ctx = canvas.getContext('2d', { willReadFrequently: true });
  await pg.render({ canvasContext: ctx, viewport: vp, background: 'rgba(0,0,0,0)' }).promise;
  pdf.destroy();
  // A coarse picture (dots wider than a point) gets finer ones first, so a box cuts it at its own edge
  // and not a whole dot further.
  if (job.secure) {
    const fine = [[im.ctm[0], im.ctm[1], W], [im.ctm[2], im.ctm[3], H]].map(([x, y, n]) => { const dot = Math.hypot(x, y) / n; return dot > 1 ? Math.min(Math.ceil(dot * 2), Math.ceil(4000 / n)) : 1; });
    if (fine[0] > 1 || fine[1] > 1) {
      const big = document.createElement('canvas');
      big.width = W * fine[0];
      big.height = H * fine[1];
      const bc = big.getContext('2d', { willReadFrequently: true });
      bc.imageSmoothingEnabled = false;
      bc.drawImage(canvas, 0, 0, big.width, big.height);
      [canvas, ctx, W, H] = [big, bc, big.width, big.height];
    }
  }
  // Boxes in the image's unit square → pixels (y down).
  const inv = invert(im.ctm);
  if (!inv) return; // (never: a flat image isn't sent here)
  const boxes = im.boxes || job.boxes;
  const fills = im.fills || job.fills;
  // A stencil mask is painted in the color in force: it stays a mask, with nothing to paint there.
  const mask = String(im.stream.dict.get(N('ImageMask'))) === 'true';
  // (each box cut to the picture's own extent first: the same pixels, without huge numbers)
  const ext = bboxOf([[0, 0], [1, 0], [1, 1], [0, 1]].map((p) => apply(im.ctm, p)));
  boxes.forEach((r0, bi) => {
    const r = [Math.max(r0[0], ext[0] - 1), Math.max(r0[1], ext[1] - 1), Math.min(r0[2], ext[2] + 1), Math.min(r0[3], ext[3] + 1)];
    if (r[0] >= r[2] || r[1] >= r[3]) return;
    const css = `rgb(${(fills[bi] || [1, 1, 1]).map((v) => Math.round(v * 255)).join(',')})`; // erased: paper white
    ctx.fillStyle = css;
    ctx.strokeStyle = css;
    if (mask) ctx.globalCompositeOperation = 'destination-out';
    const corners = [[r[0], r[1]], [r[2], r[1]], [r[2], r[3]], [r[0], r[3]]].map((p) => apply(inv, p)).map(([u, v]) => [u * W, (1 - v) * H]);
    ctx.beginPath();
    corners.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
    ctx.closePath();
    ctx.lineWidth = 2;
    ctx.fill();
    ctx.stroke();
  });
  // (and what's outside each of the shapes it's cut to, if any: white. A hair is left at their edge.)
  for (const subs of im.shapes || []) {
    const hides = document.createElement('canvas');
    hides.width = W;
    hides.height = H;
    const mc = hides.getContext('2d');
    mc.fillStyle = '#fff';
    mc.fillRect(0, 0, W, H);
    mc.globalCompositeOperation = 'destination-out';
    // (what shows, and one dot more all around it)
    for (const [dx, dy] of [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]]) {
      mc.beginPath();
      for (const pts of subs) { pts.map((p) => apply(inv, p)).forEach(([u, v], i) => (i ? mc.lineTo(u * W + dx, (1 - v) * H + dy) : mc.moveTo(u * W + dx, (1 - v) * H + dy))); mc.closePath(); }
      mc.fill(subs.evenOdd ? 'evenodd' : 'nonzero');
    }
    if (mask) ctx.globalCompositeOperation = 'destination-out';
    ctx.drawImage(hides, 0, 0);
  }
  const data = ctx.getImageData(0, 0, W, H).data;
  let gray = true;
  let alpha = false;
  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 3] !== 255) alpha = true;
    if (gray && (data[i] !== data[i + 1] || data[i] !== data[i + 2])) gray = false;
    if (alpha && !gray) break;
  }
  const ch = gray ? 1 : 3;
  const px = new Uint8Array(W * H * ch);
  const am = alpha ? new Uint8Array(W * H) : null;
  for (let i = 0, j = 0, q = 0; i < data.length; i += 4, q++) {
    px[j++] = data[i];
    if (!gray) { px[j++] = data[i + 1]; px[j++] = data[i + 2]; }
    if (am) am[q] = data[i + 3];
  }
  const dict = { Type: 'XObject', Subtype: 'Image', Width: W, Height: H, BitsPerComponent: 8, ColorSpace: gray ? 'DeviceGray' : 'DeviceRGB', Filter: 'FlateDecode' };
  const image = async (raw, d) => {
    const z = await deflate(raw);
    if (z) return doc.context.register(doc.context.stream(z, d));
    const { Filter: _f, ...rest } = d;
    return doc.context.register(doc.context.flateStream(raw, rest));
  };
  if (mask) {
    const row = Math.ceil(W / 8);
    const bits = new Uint8Array(row * H).fill(255); // (1: not painted)
    for (let i = 3, n = 0; i < data.length; i += 4, n++) if (data[i] > 127) bits[Math.floor(n / W) * row + ((n % W) >> 3)] &= ~(128 >> ((n % W) & 7));
    im.target().set(N(im.name), await image(bits, { Type: 'XObject', Subtype: 'Image', Width: W, Height: H, BitsPerComponent: 1, ImageMask: true, Filter: 'FlateDecode' }));
    job.count.images++;
    return;
  }
  if (am) dict.SMask = await image(am, { Type: 'XObject', Subtype: 'Image', Width: W, Height: H, BitsPerComponent: 8, ColorSpace: 'DeviceGray', Filter: 'FlateDecode' });
  const ref = await image(px, dict);
  im.target().set(N(im.name), ref);
  job.count.images++;
}

// A pause() that gives the page a turn once ~12 ms have gone by since the last. (A message to itself,
// not a timer: timers slow right down in a window that's in the background, as PlanMark's is when
// you switch to another app to paste.)
function pauser() {
  let last = performance.now();
  const ch = new MessageChannel();
  let waiting = null;
  ch.port1.onmessage = () => { const w = waiting; waiting = null; w?.(); };
  const pause = async () => {
    if (performance.now() - last < 12) return;
    await new Promise((ok) => { waiting = ok; ch.port2.postMessage(0); });
    last = performance.now();
  };
  pause.close = () => { ch.port1.close(); ch.port2.close(); };
  return pause;
}

async function deflate(bytes) {
  if (typeof CompressionStream === 'function') {
    const cs = new CompressionStream('deflate');
    const out = new Response(new Blob([bytes]).stream().pipeThrough(cs)).arrayBuffer();
    return new Uint8Array(await out);
  }
  return null; // the caller falls back to pdf-lib's own compression
}

// ---------- the document ----------

// Removes from the file every object nothing refers to any more (old content, replaced images…).
function sweep(doc) {
  const ctx = doc.context;
  const seen = new Set();
  const visit = (obj) => {
    const stack = [obj];
    while (stack.length) {
      const o = stack.pop();
      if (!o) continue;
      if (o instanceof PDFRef) {
        const key = o.toString();
        if (seen.has(key)) continue;
        seen.add(key);
        stack.push(ctx.lookup(o));
      } else if (o instanceof PDFDict) for (const [, v] of o.entries()) stack.push(v);
      else if (o instanceof PDFArray) for (const v of o.asArray()) stack.push(v);
      else if (o instanceof PDFStream) stack.push(o.dict);
    }
  };
  const t = ctx.trailerInfo;
  for (const k of ['Root', 'Info', 'Encrypt', 'ID']) if (t[k.toLowerCase()] || t[k]) visit(t[k.toLowerCase()] || t[k]);
  let removed = 0;
  for (const [ref] of ctx.enumerateIndirectObjects()) if (!seen.has(ref.toString())) { ctx.delete(ref); removed++; }
  return removed;
}

// The originals something under a box was cut from, by what they hold: a second copy of one counts too,
// also squeezed or spaced differently.
class Tainted {
  constructor() {
    this.seen = new Set();
    this.marks = new Set();       // what each holds, as a short number
    this.cuts = new Map();        // and what was taken from it: the boxes, in its own space
    this.sizes = new Set();       // the pictures' sizes (so only pictures of one of them are unpacked)
    this.from = new WeakMap();    // a cleaned copy -> what it's a copy of
    this.partly = new Set();      // drawings with something in them that shows only in part
    this.visible = new Set();     // the drawings of letters that are known to show
    this.letters = null;          // the drawings of letters taken, of fonts the PDF draws itself (another such list)
  }
  // boxes: what was taken from it, to: from its own space to theirs.
  add(stream, boxes = [], to = [1, 0, 0, 1, 0, 0]) {
    const inv = boxes.length && markOf(stream) && invert(to);
    if (inv) {
      const had = this.cuts.get(markOf(stream)) || new Map();
      for (const r of boxes) { const b = bboxOf(cornersOf(r).map((p) => apply(inv, p))); had.set(b.map((v) => v.toFixed(3)).join(), b); }
      this.cuts.set(markOf(stream), had);
    }
    if (this.seen.has(stream)) return;
    this.seen.add(stream);
    const m = markOf(stream);
    if (!m) return; // (a few bytes, such as a lone q, say nothing)
    this.marks.add(m);
    if (sizeOf(stream)) this.sizes.add(sizeOf(stream));
  }
  // Where it, or the original it's a copy of, had something taken: boxes in the space m leads to.
  cutsIn(stream, m) {
    const out = [];
    for (let s = stream, n = 0; s && n < 50; s = this.from.get(s), n++) for (const b of this.cuts.get(markOf(s))?.values() || []) out.push(bboxOf(cornersOf(b).map((p) => apply(m, p))));
    return out;
  }
  has(stream) {
    if (!this.marks.size || !(stream instanceof PDFStream)) return false;
    const size = sizeOf(stream);
    return (!size || this.sizes.has(size)) && this.marks.has(markOf(stream));
  }
  // A letter's drawing. (Not one of the originals itself: a letter is on many pages. A picture in it is.)
  addLetter(ctx, font, code, res) {
    const nm = font && type3Names(ctx, font).get(code);
    const proc = nm && font.lookupMaybe(N('CharProcs'), PDFDict)?.lookupMaybe(nm, PDFStream);
    if (!proc) return;
    this.letters ||= new Tainted();
    this.letters.add(proc);
    const list = (font.lookupMaybe(N('Resources'), PDFDict) || res)?.lookupMaybe(N('XObject'), PDFDict);
    for (const n of list ? namesIn(decodeStream(proc), true).XObject : []) { const x = list.lookup(N(n)); if (x instanceof PDFStream && String(x.dict.get(N('ImageMask'))) !== 'true') this.add(x); }
  }
  sawLetters(ctx, font, codes) {
    const names = font && codes.size ? type3Names(ctx, font) : null;
    for (const c of names ? codes : []) { const p = names.has(c) && font.lookupMaybe(N('CharProcs'), PDFDict)?.lookup(names.get(c)); if (p instanceof PDFStream) this.visible.add(markOf(p) || p); }
  }
  hasLetter(proc) { return !!this.letters && (this.letters.seen.has(proc) || this.letters.has(proc)); }
  // One of them, or a copy of one that was already cleaned of something.
  tainted(stream) { for (let s = stream, n = 0; s && n < 50; s = this.from.get(s), n++) if (this.has(s)) return true; return false; }
  madeFrom(copy, original) { this.from.set(copy, original); if (this.partly.has(original)) this.partly.add(copy); }
}
const isMesh = (o) => o instanceof PDFStream && o.dict.has(N('ShadingType'));
const sizeOf = (st) => (st.dict.get(N('Subtype'))?.toString() === '/Image' ? `${st.dict.lookup(N('Width'))}x${st.dict.lookup(N('Height'))}` : null);
const marksSeen = new WeakMap();
function markOf(stream) {
  if (!marksSeen.has(stream)) {
    // (pictures and meshes byte for byte; a drawing by what it says, however that's written)
    const plain = !!sizeOf(stream) || isMesh(stream) || isTable(stream);
    marksSeen.set(stream, null); // (one that draws itself)
    const b = unpacked(stream);
    let h1 = 2166136261; let h2 = 5381; let n = 0;
    const put = (v) => { h1 = Math.imul(h1 ^ v, 16777619); h2 = (Math.imul(h2, 33) + v) | 0; n++; };
    if (plain) for (let i = 0; i < b.length; i++) put(b[i]);
    else {
      const list = stream.dict.lookup(N('Resources'))?.lookup?.(N('XObject'));
      saidIn(b, put, (nm) => {
        const x = list instanceof PDFDict ? list.lookup(N(nm)) : null;
        const n0 = n;
        for (const c of (x instanceof PDFStream && markOf(x)) || '?') put(c.charCodeAt(0));
        n = n0; // (its length is the drawing's own)
      });
    }
    marksSeen.set(stream, n > 8 ? `${plain ? 'i' : 'd'}${n}:${h1 >>> 0}:${h2 >>> 0}` : null);
  }
  return marksSeen.get(stream);
}
// A drawing's bytes, one by one to put(), written one way whatever way they came: blanks, new lines and
// comments left out (one blank before each word or number), numbers and text the shortest way. Names are left
// out: the same font or picture can have another one. What a named drawing is, draws(name) adds.
function saidIn(b, put, draws) {
  let name = '';
  const n = b.length;
  const blank = (c) => c === 32 || c === 10 || c === 13 || c === 9 || c === 0 || c === 12;
  const ends = (c) => blank(c) || c === 40 || c === 41 || c === 60 || c === 62 || c === 91 || c === 93 || c === 123 || c === 125 || c === 47 || c === 37;
  const digit = (c) => c >= 48 && c <= 57;
  const nib = (c) => (digit(c) ? c - 48 : (c | 32) >= 97 && (c | 32) <= 102 ? (c | 32) - 87 : -1);
  let i = 0;
  while (i < n) {
    const c = b[i];
    if (blank(c)) { i++; continue; }
    if (c === 37) { while (i < n && b[i] !== 10 && b[i] !== 13) i++; continue; }
    if (c === 40) { // (text)
      put(40);
      let deep = 1;
      for (i++; i < n; i++) {
        let v = b[i];
        if (v === 92) {
          v = b[++i];
          if (v >= 48 && v <= 55) {
            v -= 48;
            for (let k = 0; k < 2 && b[i + 1] >= 48 && b[i + 1] <= 55; k++) v = v * 8 + b[++i] - 48;
            put(v & 255);
          } else if (v === 13) { if (b[i + 1] === 10) i++; } else if (v !== 10 && i < n) put({ 110: 10, 114: 13, 116: 9, 98: 8, 102: 12 }[v] ?? v);
          continue;
        }
        if (v === 40) deep++; else if (v === 41 && --deep === 0) { i++; break; }
        put(v);
      }
      put(41);
      continue;
    }
    if (c === 60 && b[i + 1] !== 60) { // <text>
      put(40);
      let had = -1;
      for (i++; i < n && b[i] !== 62; i++) { const v = nib(b[i]); if (v < 0) continue; if (had < 0) had = v; else { put(had * 16 + v); had = -1; } }
      if (had >= 0) put(had * 16);
      put(41);
      i++;
      continue;
    }
    if (c !== 47 && ends(c)) { put(c); i++; continue; }
    let e = i + 1;
    while (e < n && !ends(b[e])) e++;
    // (a number: digits and one point, a sign before them)
    let k = c === 43 || c === 45 ? i + 1 : i;
    const from = k;
    while (k < e && digit(b[k])) k++;
    const point = k;
    if (k < e && b[k] === 46) { k++; while (k < e && digit(b[k])) k++; }
    put(32);
    if (k === e && k - from > (point < e ? 1 : 0)) {
      let a = from;
      while (a < point && b[a] === 48) a++;
      let z = e;
      if (point < e) { while (z > point + 1 && b[z - 1] === 48) z--; if (z === point + 1) z = point; }
      if (a === point && z <= point) put(48);
      else { if (c === 45) put(45); for (let x = a; x < z; x++) put(b[x]); }
    } else if (c === 47) { put(47); name = latin1(b.subarray(i + 1, e)).replace(/#([0-9a-fA-F]{2})/g, (_, h) => String.fromCharCode(parseInt(h, 16))); } else for (let x = i; x < e; x++) put(b[x]);
    if (e - i === 2 && c === 68 && b[i + 1] === 111) draws(name);
    // (a small picture inside the drawing: its own bytes as they are, up to its end)
    if (e - i === 2 && c === 73 && b[i + 1] === 68) {
      for (e++; e < n && !(b[e] === 69 && b[e + 1] === 73 && blank(b[e - 1]) && (e + 2 >= n || ends(b[e + 2]))); e++) put(b[e]);
    }
    i = e;
  }
}
// What a stream holds, out of every wrapping but a picture's own kind (JPEG and the like).
const PLAIN_FILTERS = new Set(['/FlateDecode', '/Fl', '/LZWDecode', '/LZW', '/ASCII85Decode', '/A85', '/ASCIIHexDecode', '/AHx', '/RunLengthDecode', '/RL']);
function unpacked(stream) {
  const kept = stream instanceof PDFRawStream ? stream.contents : stream.getContents();
  if (!(stream instanceof PDFRawStream)) { try { return decodeStream(stream.dict.has(N('Filter')) ? PDFRawStream.of(stream.dict, kept) : stream); } catch { return kept; } }
  const ctx = stream.dict.context;
  const list = (k) => { const v = stream.dict.lookup(N(k)); return v instanceof PDFArray ? v.asArray().map((x) => ctx.lookup(x)) : v ? [v] : []; };
  const filters = list('Filter');
  let n = 0;
  while (n < filters.length && PLAIN_FILTERS.has(filters[n].toString())) n++;
  if (!n) return kept;
  try {
    const dict = stream.dict.clone(ctx);
    dict.set(N('Filter'), ctx.obj(filters.slice(0, n)));
    const out = decodeStream(PDFRawStream.of(dict, kept));
    const how = list('DecodeParms')[n - 1];
    const num = (k, d) => (how instanceof PDFDict && how.lookup(N(k)) instanceof PDFNumber ? how.lookup(N(k)).asNumber() : d);
    return unpredict(out, { predictor: num('Predictor', 1), colors: num('Colors', 1), bpc: num('BitsPerComponent', 8), columns: num('Columns', 1) }) || out;
  } catch { return kept; }
}
// What PlanMark keeps on a page beside its drawing: the markups flattened into it, as they were (their
// words too), and where the read text is. No use once the drawing is written anew.
const KEPT_COPIES = ['PMFlat', 'PMOcr'];

// Pages can take their resources from the page tree above them, which then keeps everything it lists.
// Each page gets its own list instead (the same one, until it's changed).
function ownResources(doc) {
  const key = N('Resources');
  for (const { node } of doc.getPages()) {
    const r = node.get(key) ? null : node.getInheritableAttribute(key);
    if (r) node.set(key, r);
  }
  const seen = new Set();
  const stack = [doc.catalog.lookup(N('Pages'))];
  while (stack.length) {
    const d = stack.pop();
    if (!(d instanceof PDFDict) || seen.has(d)) continue;
    seen.add(d);
    const kids = d.lookup(N('Kids'));
    if (!(kids instanceof PDFArray)) continue; // (a page)
    d.delete(key);
    for (const k of kids.asArray()) stack.push(doc.context.lookup(k));
  }
}

const pageStreams = (doc, node) => {
  const c = node.lookup(N('Contents'));
  return (c instanceof PDFArray ? c.asArray().map((r) => doc.context.lookup(r)) : [c]).filter((x) => x instanceof PDFStream);
};
function joinStreams(streams) {
  const parts = streams.flatMap((st) => [decodeStream(st), enc.encode('\n')]);
  const all = new Uint8Array(parts.reduce((n, c) => n + c.length, 0));
  let o = 0;
  for (const c of parts) { all.set(c, o); o += c.length; }
  return all;
}

// The names a drawing uses, by what they name. exact: read properly. Otherwise every name in it counts
// for everything: for pages that aren't redacted, where a drawing that's damaged halfway must not
// lose what it draws after that.
const NAMED = { sh: 'Shading', Do: 'XObject', gs: 'ExtGState', scn: 'Pattern', SCN: 'Pattern', Tf: 'Font', BDC: 'Properties', DP: 'Properties' };
function namesIn(bytes, exact) {
  if (exact) {
    const used = { XObject: new Set(), ExtGState: new Set(), Pattern: new Set(), Shading: new Set(), Font: new Set(), Properties: new Set() };
    let last = null;
    for (const tk of tokenize(bytes)) {
      if (tk.t === 'name') last = tk.v; // (the name nearest the operator: a font's size comes after it)
      else if (tk.t === 'op') { if (last !== null && NAMED[tk.v]) used[NAMED[tk.v]].add(last); last = null; }
    }
    return used;
  }
  const all = new Set();
  const end = (c) => c <= 32 || c === 47 || c === 40 || c === 41 || c === 60 || c === 62 || c === 91 || c === 93 || c === 123 || c === 125 || c === 37;
  for (let i = bytes.indexOf(47); i >= 0; i = bytes.indexOf(47, i + 1)) {
    let e = i + 1;
    while (e < bytes.length && !end(bytes[e])) e++;
    if (e - i < 200) all.add(latin1(bytes.subarray(i + 1, e)).replace(/#([0-9a-fA-F]{2})/g, (_, h) => String.fromCharCode(parseInt(h, 16))));
  }
  return { XObject: all, ExtGState: all, Pattern: all, Shading: all, Font: all, Properties: all };
}

// Drops what's listed in the PDF for its pages to draw but that they never do, on every page and in
// the drawings inside them: it can be an old copy of what was redacted, and no viewer shows it.
// exact: the pages (nodes) gone over. Returns { drawn, on }: every drawing and picture that is used, and
// for each page (its number) the ones there.
function tidy(doc, exact) {
  const ctx = doc.context;
  const drawn = new Set();
  const on = new Map();
  const isType3 = (d) => d instanceof PDFDict && d.get(N('Subtype'))?.toString() === '/Type3';
  // One list of resources, used by `streams`: gone through, and what isn't used taken off it. Returns
  // the new list, or null if it stays as it is.
  const inside = new Map(); // what's drawn in each drawing with a list of its own -> a Set
  const go = (streams, res, sure, mine) => {
    const used = { XObject: new Set(), ExtGState: new Set(), Pattern: new Set(), Shading: new Set(), Font: new Set(), Properties: new Set() };
    const queue = [...streams];
    const met = new Set();
    let all = false; // (something can't be read: everything stays)
    const list = (k) => res?.lookup(N(k));
    // Something drawn from this list: with one of its own it's gone through by itself, else it shares this.
    const draws = (x) => {
      if (!(x instanceof PDFStream) || met.has(x)) return;
      met.add(x);
      drawn.add(x);
      mine.add(x);
      if (x.dict.get(N('Subtype'))?.toString() === '/Image') return;
      const own = x.dict.lookup(N('Resources'));
      if (!(own instanceof PDFDict)) { queue.push(x); return; }
      if (!inside.has(x)) {
        const its = new Set();
        inside.set(x, its);
        const made = go([x], own, sure, its);
        if (made) x.dict.set(N('Resources'), made);
      }
      for (const y of inside.get(x)) mine.add(y);
    };
    // A font whose letters are drawings: with a list of its own it's gone through by itself as well.
    const letters = (v) => {
      if (!isType3(v)) return;
      const procs = v.lookupMaybe(N('CharProcs'), PDFDict)?.values().map((p) => ctx.lookup(p)).filter((p) => p instanceof PDFStream) || [];
      const own = v.lookup(N('Resources'));
      if (!(own instanceof PDFDict)) { if (!met.has(v)) queue.push(...procs); met.add(v); return; }
      if (!inside.has(v)) {
        const its = new Set();
        inside.set(v, its);
        const made = go(procs, own, sure, its);
        if (made) v.set(N('Resources'), made);
      }
      for (const y of inside.get(v)) mine.add(y);
    };
    while (queue.length) {
      const st = queue.pop();
      let names;
      try { names = namesIn(decodeStream(st), sure); } catch { all = true; continue; }
      for (const k of Object.keys(used)) {
        const d = list(k);
        if (!(d instanceof PDFDict)) continue;
        for (const nm of names[k]) {
          if (used[k].has(nm) || !d.has(N(nm))) continue;
          used[k].add(nm);
          const v = d.lookup(N(nm));
          const mesh = k === 'Shading' ? v : k === 'Pattern' && v instanceof PDFDict ? v.lookup(N('Shading')) : null;
          for (const x of mesh instanceof PDFStream ? [mesh, ...tablesOf(ctx, mesh)] : mesh instanceof PDFDict ? tablesOf(ctx, mesh) : []) { drawn.add(x); mine.add(x); }
          if (k === 'XObject' || k === 'Pattern') draws(v);
          else if (k === 'ExtGState' && v instanceof PDFDict) { draws(maskOf(v)?.lookup(N('G'))); const f = v.lookup(N('Font')); if (f instanceof PDFArray && f.size()) letters(f.lookup(0)); } else if (k === 'Font') letters(v);
        }
      }
    }
    if (all || !res) return null;
    let made = null;
    for (const k of Object.keys(used)) {
      const d = list(k);
      if (!(d instanceof PDFDict)) continue;
      // (Fonts: only ones the PDF draws itself hold drawings. Properties: only where names are read properly.)
      const go1 = [...d.entries()].filter(([nm, v]) => !used[k].has(nameText(nm)) && (k === 'Font' ? isType3(ctx.lookup(v)) : k !== 'Properties' || sure));
      if (!go1.length) continue;
      made ||= res.clone(ctx);
      const left = d.clone(ctx);
      for (const [nm] of go1) left.delete(nm);
      made.set(N(k), left);
    }
    return made;
  };
  doc.getPages().forEach(({ node }, i) => {
    const mine = new Set();
    on.set(i, mine);
    const streams = pageStreams(doc, node);
    for (const s of streams) { drawn.add(s); mine.add(s); }
    const res = node.lookup(N('Resources'));
    const lists = res instanceof PDFDict && ['XObject', 'Pattern', 'Shading', 'ExtGState', 'Font'].some((k) => {
      const d = res.lookup(N(k));
      return d instanceof PDFDict && d.values().some((v) => { const o = ctx.lookup(v); return k === 'ExtGState' ? !!maskOf(o) || (o instanceof PDFDict && o.has(N('Font'))) : k === 'Font' ? isType3(o) : o instanceof PDFStream || k === 'Shading' || o?.has?.(N('Shading')); });
    });
    if (lists || exact.has(node)) {
      const made = go(streams, res instanceof PDFDict ? res : null, exact.has(node), mine);
      if (made) node.set(N('Resources'), made);
    }
    // What markups look like (one that's never shown doesn't count).
    const annots = node.lookup(N('Annots'));
    for (const ref of annots instanceof PDFArray ? annots.asArray() : []) {
      const an = ctx.lookup(ref);
      if (!(an instanceof PDFDict) || (an.lookupMaybe(N('F'), PDFNumber)?.asNumber() ?? 0) & 2) continue;
      for (const { stream: st, used } of looksOf(ctx, an)) {
        if (!used) continue;
        drawn.add(st);
        mine.add(st);
        const own = st.dict.lookup(N('Resources'));
        if (!(own instanceof PDFDict)) continue;
        if (!inside.has(st)) {
          const its = new Set();
          inside.set(st, its);
          const made = go([st], own, false, its);
          if (made) st.dict.set(N('Resources'), made);
        }
        for (const y of inside.get(st)) mine.add(y);
      }
    }
  });
  return { drawn, on };
}
const nameText = (nm) => nm.asString().slice(1).replace(/#([0-9a-fA-F]{2})/g, (_, h) => String.fromCharCode(parseInt(h, 16)));

// What a markup can look like: [{ stream, used (it's the one that shows), drop(), swap(ref) }].
function looksOf(ctx, an) {
  const ap = an.lookup(N('AP'));
  if (!(ap instanceof PDFDict)) return [];
  const out = [];
  const state = an.lookup(N('AS'))?.toString();
  for (const [k, v] of ap.entries()) {
    const o = ctx.lookup(v);
    const normal = k.toString() === '/N';
    if (o instanceof PDFStream) out.push({ stream: o, used: normal, drop: () => ap.delete(k), swap: (ref) => ap.set(k, ref) });
    else if (o instanceof PDFDict) for (const [nm, x] of o.entries()) { const st = ctx.lookup(x); if (st instanceof PDFStream) out.push({ stream: st, used: normal && nm.toString() === state, drop: () => o.delete(nm), swap: (ref) => o.set(nm, ref) }); }
  }
  return out;
}

function overlayOps(job, page, boxes, fontName) {
  let s = '';
  boxes.forEach((x, i) => {
    if (!job.fills[i]) return; // erased, no box
    const [r, g, b] = job.fills[i];
    s += `q ${fmt(r)} ${fmt(g)} ${fmt(b)} rg ${fmt(x[0])} ${fmt(x[1])} ${fmt(x[2] - x[0])} ${fmt(x[3] - x[1])} re f Q\n`;
  });
  // (a path the page, or a drawing on it, began and never painted would be filled along with the first box)
  if (s) s = `q 0 0 m n Q\n${s}`;
  const text = (job.overlayText || '').trim();
  if (text && fontName) {
    const rot = (((page.getRotation().angle % 360) + 360) % 360);
    const [c, sn] = [[1, 0], [0, 1], [-1, 0], [0, -1]][rot / 90] || [1, 0];
    boxes.forEach((x, i) => {
      if (!job.fills[i]) return;
      const [r, g, b] = job.fills[i];
      const light = 0.299 * r + 0.587 * g + 0.114 * b < 0.5;
      const w = rot % 180 ? x[3] - x[1] : x[2] - x[0];
      const h = rot % 180 ? x[2] - x[0] : x[3] - x[1];
      const tw = job.font.widthOfTextAtSize(text, 1);
      const fs = Math.min(h * 0.7, (w * 0.9) / tw, 14);
      if (fs < 3) return;
      const u = (w - tw * fs) / 2;
      const v = (h - fs * 0.7) / 2;
      // Shown (u, v) inside the box → page space.
      const at = rot === 90 ? [x[2] - v, x[1] + u] : rot === 180 ? [x[2] - u, x[3] - v] : rot === 270 ? [x[0] + v, x[3] - u] : [x[0] + u, x[1] + v];
      s += `q ${light ? '1 1 1' : '0 0 0'} rg BT /${fontName} ${fmt(fs)} Tf ${c} ${sn} ${-sn} ${c} ${fmt(at[0])} ${fmt(at[1])} Tm ${job.font.encodeText(text).toString()} Tj ET Q\n`;
    });
  }
  return s;
}

// byPage: Map(pageIndex → [{ rect, fill }]); fill null erases without drawing a box (Erase
// Content). A Snapshot's trim: { sanitize, area (what's kept, a box), outline (or a polygon in it), cuts
// (its slanted sides: see outlineCuts in content.js) }. opts: { overlayText, approxWidth, keepAnnots (leave markups and form fields alone), hidden
// (the document's properties, bookmarks and attached files go too: see removeHidden) }.
// Returns { bytes, count }; with hidden, count.hidden is { properties, bookmarks, attachments }.
// background: work in short spells, letting the page respond in between (Snapshot trims this way
// after it's already on the clipboard, so nothing waits on it).
export async function applyRedactions(bytes, byPage, opts = {}) {
  const pause = opts.background ? pauser() : null;
  try { return await redactNow(bytes, byPage, opts, pause); } finally { pause?.close(); }
}

async function redactNow(bytes, byPage, { overlayText = '', approxWidth, keepAnnots = false, polys = null, kinds = null, sanitize = false, area = null, outline = null, cuts = [], whole = false, hidden = false } = {}, pause = null) {
  const doc = await PDFDocument.load(bytes, { updateMetadata: false });
  const font = overlayText ? await doc.embedFont(StandardFonts.HelveticaBold) : null;
  const total = { glyphs: 0, paths: 0, images: 0, annots: 0 };
  const touched = new Set();
  // A redaction (not Erase, Move or Snapshot): see the top of this file.
  const secure = !keepAnnots && !sanitize && !whole && !kinds && !polys && [...byPage.values()].some((l) => l.some((b) => b.fill !== null));
  const taint = secure ? new Tainted() : null;
  const nodes = new Set();
  if (secure) ownResources(doc);
  const inView = (page) => { const m = page.getMediaBox(); return { box: norm4([m.x, m.y, m.x + m.width, m.y + m.height]), paths: [] }; };
  for (const [index, given] of byPage) {
    // (a box with no height or width covers nothing, so it takes nothing: not the text it runs along)
    const boxes0 = given.filter(({ rect: r }) => Math.abs(r[2] - r[0]) > 1e-6 && Math.abs(r[3] - r[1]) > 1e-6);
    const boxes = boxes0.map(({ rect: r }) => [Math.min(r[0], r[2]), Math.min(r[1], r[3]), Math.max(r[0], r[2]), Math.max(r[1], r[3])]);
    if (!boxes.length && !polys) continue;
    const page = doc.getPage(index);
    touched.add(page.ref.toString());
    const job = new Job(doc, boxes, approxWidth);
    job.pause = pause;
    job.polys = polys;
    job.sanitize = sanitize; // (a Snapshot's trim: see the forms, above)
    job.area = area && !outline ? norm4(area) : null; // (and what's kept, for its patterns)
    job.whole = whole; // (pictures touching a box go whole)
    if (kinds) Object.assign(job.kinds, kinds);
    job.fills = boxes0.map((b) => (b.fill === null ? null : b.fill || [0, 0, 0]));
    job.isText = boxes0.map((b) => !!b.text);
    job.erase = keepAnnots; // Erase / Move / Snapshot, not a redaction
    job.took = boxes0.map(() => null);
    job.overlayText = overlayText;
    job.font = font;
    job.secure = secure;
    job.taint = taint;
    const node = page.node;
    nodes.add(node);
    const res0 = doc.context.lookupMaybe(node.getInheritableAttribute(N('Resources')), PDFDict);
    const res = res0 ? res0.clone(doc.context) : doc.context.obj({});
    // Erase / Move leave PlanMark's crop, header and watermark pieces as they are (so they can still be
    // removed). A redaction goes through everything: a header could hold the very text redacted.
    const sp = keepAnnots ? splitOwned(node) : null;
    const streams = sp ? sp.mid.map((r) => doc.context.lookup(r)) : pageStreams(doc, node);
    const all = joinStreams(streams);
    // (a Snapshot's trim: what shows of it is what's in the area, and in its outline if that isn't a box)
    const shown = area && { box: norm4(area), paths: outline ? [shapeOf([outline], true)] : [] };
    let out = (await rewriteContent(job, all, res, [1, 0, 0, 1, 0, 0], secure ? { view: inView(page) } : shown ? { view: shown } : {})) || all;
    // The sides of an outline that slant: each cut is a box in a space of its own, turned or slanted so
    // that its sides run along the outline's. The drawing is gone through once for each, as if it were
    // drawn in that space, so lines, letters and pictures are cut there just as at a straight side.
    // (the hatch tiles are done: they were looked at with the whole outline, above)
    if (cuts.length) {
      await flushImages(job, 0);
      job.tilesDone = true;
      job.cuts = cuts;
      job.area = null;
      for (const { m, box } of cuts) {
        Object.assign(job, { space: m, boxes: [box], fills: [null], isText: [false], took: [null] });
        out = (await rewriteContent(job, out, res, m, {})) || out;
        await flushImages(job, 0);
      }
      Object.assign(job, { space: null, cuts: null, boxes, fills: boxes0.map(() => null), isText: boxes0.map(() => false), took: boxes0.map(() => null) });
    }
    if (secure && job.cut.has(out)) for (const st of streams) taint.add(st, boxes);
    for (const im of job.images) await redactImage(job, im);
    // Balance any q the drawing left open, then draw the boxes.
    const depth = qDepth(out);
    let fontName = null;
    if (font) {
      const fdict = doc.context.lookupMaybe(res.get(N('Font')), PDFDict)?.clone(doc.context) || doc.context.obj({});
      fontName = 'PMRedact';
      fdict.set(N(fontName), font.ref);
      res.set(N('Font'), fdict);
    }
    // A text box is drawn over exactly the glyphs it took (kept to the box's height).
    const drawn = boxes.map((r, i) => (job.isText[i] && job.took[i] ? [job.took[i][0], Math.min(r[1], job.took[i][1]), job.took[i][2], Math.max(r[3], job.took[i][3])] : r));
    const tail = enc.encode(`\n${'Q '.repeat(depth + 1)}\n${overlayOps(job, page, drawn, fontName)}`);
    const body = new Uint8Array(2 + out.length + tail.length);
    body.set(enc.encode('q\n'), 0);
    body.set(out, 2);
    body.set(tail, 2 + out.length);
    // (in the background, compressed by the browser, off the page)
    const z = pause ? await deflate(body) : null;
    const bodyRef = doc.context.register(z ? doc.context.stream(z, { Filter: 'FlateDecode' }) : doc.context.flateStream(body));
    node.set(N('Contents'), sp ? doc.context.obj([...sp.pre, bodyRef, ...sp.post]) : bodyRef);
    if (secure) for (const k of KEPT_COPIES) node.delete(N(k));
    if (!sp) for (const k of OWNED_KEYS) node.delete(N(k)); // merged into the drawing now: nothing separate to take out
    node.set(N('Resources'), res);
    for (const k of ['Thumb', 'PieceInfo', 'Metadata']) node.delete(N(k)); // private copies an editing app kept, the page's own XMP
    // Markups and form fields over a box go too.
    const annots = keepAnnots ? null : node.lookup(N('Annots'));
    if (annots instanceof PDFArray) {
      // Links over a box go as well (their address may be the very text redacted), and so does
      // anything tied to a markup that goes: its pop-up note and replies to it.
      const gone = [];
      let keep = [];
      for (const ref of annots.asArray()) {
        const an = doc.context.lookup(ref);
        const rect = an?.lookupMaybe?.(N('Rect'), PDFArray)?.asArray().map((n) => doc.context.lookup(n).asNumber());
        const hit = rect && boxes.some((r) => boxesMeet([Math.min(rect[0], rect[2]), Math.min(rect[1], rect[3]), Math.max(rect[0], rect[2]), Math.max(rect[1], rect[3])], r));
        if (hit) { total.annots++; gone.push(ref); } else keep.push(ref);
      }
      const isGone = (v) => v instanceof PDFRef && gone.some((g) => g.toString() === v.toString());
      for (let more = true; more;) {
        more = false;
        keep = keep.filter((ref) => {
          const an = doc.context.lookup(ref);
          const tied = an instanceof PDFDict && (isGone(an.get(N('Parent'))) || isGone(an.get(N('IRT'))));
          if (tied) { gone.push(ref); more = true; }
          return !tied;
        });
      }
      // What goes is emptied too: something else in the file (the tags of a tagged PDF, the form's
      // field list) may still point at it, and must find nothing of what was under the box.
      for (const ref of gone) {
        const an = doc.context.lookup(ref);
        if (!(an instanceof PDFDict)) continue;
        // A form field's value, wherever up the field tree it's kept.
        for (let f = an.lookupMaybe(N('Parent'), PDFDict), n = 0; f && n < 50; f = f.lookupMaybe(N('Parent'), PDFDict), n++) for (const k of ['V', 'DV']) f.delete(N(k));
        for (const [k] of an.entries()) if (!['/Type', '/Subtype', '/Rect', '/P', '/F'].includes(k.asString())) an.delete(k);
      }
      if (keep.length) node.set(N('Annots'), doc.context.obj(keep)); else node.delete(N('Annots'));
    }
    total.glyphs += job.count.glyphs;
    total.paths += job.count.paths;
    total.images += job.count.images;
  }
  cleanDocument(doc, touched);
  if (secure) {
    const again = await cleanCopies(doc, nodes, taint, inView, approxWidth);
    sweep(doc);
    const { drawn, on } = again;
    // Nothing may still hold what was cut from it, unless a page shows it.
    for (const [, o] of doc.context.enumerateIndirectObjects()) {
      if (o instanceof PDFStream && !drawn.has(o) && taint.has(o)) throw new Error('A copy of what you redacted is kept in a part of this PDF that PlanMark can\'t clean.');
    }
    total.again = [...on].filter(([, list]) => [...list].some((o) => taint.has(o))).map(([i]) => i);
    total.cleaned = again.cleaned;
    total.ghosts = again.ghosts; // (for the check: where what can't be seen may have gone)
    total.sheets = new Map([...byPage.keys(), ...again.cleaned].map((i) => [i, inView(doc.getPage(i)).box])); // (for the check: the sheet's edges)
  }
  sweep(doc);
  if (hidden) { total.hidden = removeHidden(doc); sweep(doc); }
  return { bytes: await doc.save({ useObjectStreams: false }), count: total };
}

// After the boxes: what's never drawn goes, and where a page still draws an original something was cut
// from, what's out of sight there goes too (it can be the very thing redacted). What shows, stays.
// Where each letter of the fonts the PDF draws itself is shown: Map(font → Map(code → Set of where)), where:
// a page's number, or a markup's look (its stream).
function lettersShown(doc) {
  const ctx = doc.context;
  const fonts = new Map();
  let where = null;
  let met = null; // what was gone through for it: stream → [[resources, font it starts with]]
  const isType3 = (d) => d instanceof PDFDict && d.get(N('Subtype'))?.toString() === '/Type3';
  const inside = (st, res, font) => {
    const had = met.get(st) || [];
    if (had.some(([r, f]) => r === res && f === font)) return;
    had.push([res, font]);
    met.set(st, had);
    let bytes;
    try { bytes = decodeStream(st); } catch { return; }
    walk(bytes, res, font);
  };
  const walk = (bytes, res, font0) => {
    const of = (k, nm) => (nm ? res?.lookupMaybe(N(k), PDFDict)?.lookup(N(nm)) : null);
    let font = font0;
    const stack = [];
    let name = null;
    let strs = [];
    for (const tk of tokenize(bytes)) {
      if (tk.t === 'name') { name = tk.v; continue; }
      if (tk.t === 'str') { strs.push(tk.v); continue; }
      if (tk.t !== 'op') continue;
      if (tk.v === 'q') stack.push(font);
      else if (tk.v === 'Q') { if (stack.length) font = stack.pop(); } else if (tk.v === 'Tf') font = of('Font', name) || null;
      else if (tk.v === 'gs') {
        const ext = of('ExtGState', name);
        const set = ext instanceof PDFDict ? ext.lookup(N('Font')) : null;
        if (set instanceof PDFArray && set.size()) font = set.lookup(0) || font;
        const g = maskOf(ext)?.lookup(N('G'));
        if (g instanceof PDFStream) inside(g, g.dict.lookupMaybe(N('Resources'), PDFDict) || res, null);
      } else if (tk.v === 'Do' || tk.v === 'scn' || tk.v === 'SCN') {
        const x = of(tk.v === 'Do' ? 'XObject' : 'Pattern', name);
        if (x instanceof PDFStream && !sizeOf(x)) inside(x, x.dict.lookupMaybe(N('Resources'), PDFDict) || res, tk.v === 'Do' ? font : null);
      } else if (strs.length && /^(Tj|TJ|'|")$/.test(tk.v) && isType3(font)) {
        if (!fonts.has(font)) fonts.set(font, new Map());
        const codes = fonts.get(font);
        for (const v of strs) {
          for (const c of v) {
            if (!codes.has(c)) codes.set(c, new Set());
            if (codes.get(c).has(where)) continue;
            codes.get(c).add(where);
            const nm = namesOf(font).get(c);
            const proc = nm && font.lookupMaybe(N('CharProcs'), PDFDict)?.lookup(nm);
            if (proc instanceof PDFStream) inside(proc, font.lookupMaybe(N('Resources'), PDFDict) || res, null);
          }
        }
      }
      name = null;
      strs = [];
    }
  };
  const known = new Map();
  const namesOf = (font) => { if (!known.has(font)) known.set(font, type3Names(ctx, font)); return known.get(font); };
  doc.getPages().forEach(({ node }, i) => {
    where = i;
    met = new Map();
    walk(joinStreams(pageStreams(doc, node)), node.lookupMaybe(N('Resources'), PDFDict), null);
    const annots = node.lookup(N('Annots'));
    for (const ref of annots instanceof PDFArray ? annots.asArray() : []) {
      const an = ctx.lookup(ref);
      // (a markup that never shows, or a look not in use, isn't somewhere a letter shows)
      if (!(an instanceof PDFDict) || (an.lookupMaybe(N('F'), PDFNumber)?.asNumber() ?? 0) & 2) continue;
      for (const { stream: st, used } of looksOf(ctx, an)) { if (!used) continue; where = st; met = new Map(); inside(st, st.dict.lookupMaybe(N('Resources'), PDFDict), null); }
    }
  });
  return fonts;
}
// Where a letter that was taken is still drawn (see lettersShown): Map(where → Set of their drawings).
function takenShown(doc, taint, fonts) {
  const out = new Map();
  for (const [font, codes] of fonts) {
    const names = type3Names(doc.context, font);
    const procs = font.lookupMaybe(N('CharProcs'), PDFDict);
    for (const [c, at] of codes) {
      const p = names.has(c) && procs?.lookup(names.get(c));
      if (!(p instanceof PDFStream) || !taint.hasLetter(p)) continue;
      for (const w of at) { if (!out.has(w)) out.set(w, new Set()); out.get(w).add(markOf(p) || p); }
    }
  }
  return out;
}
// Every such font in the PDF that has the drawing of a letter that was taken keeps only the letters
// shown somewhere, whatever names it (a page, a graphics state, a markup). Returns the pages it's on.
function dropLetters(doc, taint) {
  const ctx = doc.context;
  const fonts = lettersShown(doc);
  const pages = new Set();
  const seen = new Set();
  const stack = ctx.enumerateIndirectObjects().map(([, o]) => o);
  while (stack.length) {
    const o = stack.pop();
    if (o instanceof PDFArray) { stack.push(...o.asArray().filter((x) => x instanceof PDFDict || x instanceof PDFArray)); continue; }
    const d = o instanceof PDFStream ? o.dict : o;
    if (!(d instanceof PDFDict) || seen.has(d)) continue;
    seen.add(d);
    for (const v of d.values()) if (v instanceof PDFDict || v instanceof PDFArray) stack.push(v);
    if (d.get(N('Subtype'))?.toString() !== '/Type3') continue;
    const procs = d.lookup(N('CharProcs'));
    if (!(procs instanceof PDFDict) || !procs.values().some((p) => taint.hasLetter(ctx.lookup(p)))) continue;
    const shown = fonts.get(d) || new Map();
    const names = type3Names(ctx, d);
    const kept = new Set(shown.keys());
    // (all of them show somewhere: it stays as it is)
    const drawn = new Set([...kept].map((c) => names.has(c) && procs.lookup(names.get(c))));
    if (procs.values().every((p) => drawn.has(ctx.lookup(p)) || !taint.hasLetter(ctx.lookup(p)))) continue;
    const left = ctx.lookup(type3Without({ doc }, d, kept, new Set([...names.keys()].filter((c) => !kept.has(c)))));
    // (the letters whose codes aren't known can only stay if none of them was taken)
    const sure = new Set([...kept].map((c) => String(names.get(c))));
    for (const [k, p] of left.lookup(N('CharProcs')).entries()) if (!sure.has(String(k)) && taint.hasLetter(ctx.lookup(p))) throw new Error('This page has letters PlanMark can\'t tell apart in a font the PDF draws itself.');
    for (const [k, v] of left.entries()) d.set(k, v);
    if (!left.has(N('ToUnicode'))) d.delete(N('ToUnicode'));
    inkSeen.delete(d);
    for (const at of shown.values()) for (const w of at) if (typeof w === 'number') pages.add(w);
  }
  return pages;
}

async function cleanCopies(doc, nodes, taint, inView, approxWidth) {
  const letters = taint.letters ? takenShown(doc, taint, lettersShown(doc)) : new Map();
  let found = tidy(doc, nodes);
  const cleaned = [];
  const ghosts = new Map();
  const isImage = (o) => !!sizeOf(o) || isMesh(o) || isTable(o);
  for (const [index, list] of found.on) {
    const page = doc.getPage(index);
    const { node } = page;
    // (a letter that was taken, not yet seen to show anywhere: here it may be out of sight as well)
    // (a page gone over already has lost what's out of sight, all but the hidden parts of its pictures,
    // lines and shapes)
    if (![...list].some((o) => (!nodes.has(node) || isImage(o) ? taint.has(o) : taint.partly.has(o) && taint.tainted(o))) && (nodes.has(node) || ![...(letters.get(index) || [])].some((p) => !taint.visible.has(p)))) continue;
    const job = new Job(doc, [], approxWidth);
    Object.assign(job, { secure: true, again: taint, fills: [], isText: [], took: [] });
    const res = node.lookupMaybe(N('Resources'), PDFDict)?.clone(doc.context) || doc.context.obj({});
    const sp = splitOwned(node);
    const streams = sp ? sp.mid.map((r) => doc.context.lookup(r)) : pageStreams(doc, node);
    job.trim = streams.some((st) => taint.tainted(st));
    if (job.trim) job.haunt(streams.flatMap((st) => taint.cutsIn(st, [1, 0, 0, 1, 0, 0])));
    const out = await rewriteContent(job, joinStreams(streams), res, [1, 0, 0, 1, 0, 0], { view: inView(page) });
    if (!out) continue;
    for (const im of job.images) await redactImage(job, im);
    const ref = doc.context.register(doc.context.flateStream(out));
    node.set(N('Contents'), sp ? doc.context.obj([...sp.pre, ref, ...sp.post]) : ref);
    node.set(N('Resources'), res);
    for (const k of KEPT_COPIES) node.delete(N(k));
    cleaned.push(index);
    ghosts.set(index, job.haunted);
  }
  const looks = await cleanLooks(doc, taint, approxWidth, letters);
  // (the pages whose fonts lost letters are checked too: nothing that shows may be missing)
  if (taint.letters) for (const i of dropLetters(doc, taint)) if (!cleaned.includes(i)) cleaned.push(i);
  if (cleaned.length || looks || taint.letters) found = tidy(doc, nodes);
  return { ...found, cleaned, ghosts };
}

// The same for what markups look like: looks that aren't in use and hold such an original go, and one in
// use loses what its own edge hides. Returns whether any changed.
async function cleanLooks(doc, taint, approxWidth, letters = new Map()) {
  const ctx = doc.context;
  const holds = new Map(); // a drawing -> whether it is, or draws, one of the originals
  const has = (st) => {
    if (holds.has(st)) return holds.get(st);
    holds.set(st, false);
    const seen = new Set();
    const stack = [st];
    let found = false;
    while (stack.length && !found) {
      const o = ctx.lookup(stack.pop());
      if (!o || seen.has(o)) continue;
      seen.add(o);
      if (o instanceof PDFStream) { if (taint.has(o)) found = true; const r = o.dict.get(N('Resources')); if (r) stack.push(r); if (o.dict.get(N('SMask'))) stack.push(o.dict.get(N('SMask'))); } else if (o instanceof PDFDict) stack.push(...o.values());
      else if (o instanceof PDFArray) stack.push(...o.asArray());
    }
    holds.set(st, found);
    return found;
  };
  let changed = false;
  for (const { node } of doc.getPages()) {
    const annots = node.lookup(N('Annots'));
    for (const ref of annots instanceof PDFArray ? annots.asArray() : []) {
      const an = ctx.lookup(ref);
      if (!(an instanceof PDFDict)) continue;
      for (const look of looksOf(ctx, an)) {
        const st = look.stream;
        if (!has(st) && !letters.has(st)) continue;
        if (!look.used) { look.drop(); changed = true; continue; }
        const bb = st.dict.lookupMaybe(N('BBox'), PDFArray)?.asArray().map((n) => ctx.lookup(n).asNumber());
        if (bb?.length !== 4) continue;
        const job = new Job(doc, [], approxWidth);
        Object.assign(job, { secure: true, again: taint, fills: [], isText: [], took: [] });
        const res = st.dict.lookupMaybe(N('Resources'), PDFDict)?.clone(ctx) || ctx.obj({});
        const out = await cleanGroup(job, st, bb, res, [1, 0, 0, 1, 0, 0], { view: { box: norm4(bb), paths: [] } }, 0);
        if (!out) continue;
        for (const im of job.images) await redactImage(job, im);
        const made = ctx.flateStream(out, {});
        for (const [k, v] of st.dict.entries()) if (!NOT_COPIED.includes(k.asString().slice(1))) made.dict.set(k, v);
        made.dict.set(N('Resources'), res);
        look.swap(ctx.register(made));
        changed = true;
      }
    }
  }
  return changed;
}

const qDepth = (b) => {
  let d = 0;
  for (const tk of tokenize(b)) if (tk.t === 'op') { if (tk.v === 'q') d++; else if (tk.v === 'Q' && d > 0) d--; }
  return d;
};

// What a PDF carries besides its pages, any of which can repeat what was redacted: its properties
// (title, author, subject, keywords… and every XMP metadata stream), its bookmarks, and its attached
// files (the document's own and those pinned to a page). The sweep after this drops what they held.
// Returns how many of each there were (properties: true or false).
function removeHidden(doc) {
  const ctx = doc.context;
  const count = { properties: false, bookmarks: 0, attachments: 0 };
  const cat = doc.catalog;

  const info = ctx.lookup(ctx.trailerInfo.Info);
  if (info instanceof PDFDict && info.keys().length) count.properties = true;
  delete ctx.trailerInfo.Info;

  // (each entry once: a damaged outline can loop)
  const seen = new Set();
  const stack = [cat.lookup(N('Outlines'))?.get?.(N('First'))];
  while (stack.length) {
    const ref = stack.pop();
    const d = ctx.lookup(ref);
    if (!(d instanceof PDFDict) || seen.has(d)) continue;
    seen.add(d);
    stack.push(d.get(N('Next')), d.get(N('First')));
  }
  count.bookmarks = seen.size;
  cat.delete(N('Outlines'));
  if (['/UseOutlines', '/UseAttachments'].includes(cat.lookup(N('PageMode'))?.toString())) cat.delete(N('PageMode')); // (would open an empty panel)

  // Attachments pinned to a page (with their pop-up notes and replies). They're emptied too: a tagged
  // PDF's tags may still point at them.
  const gone = new Set();
  const pinned = [];
  const empty = (an) => { for (const [k] of an.entries()) if (!['/Type', '/Subtype', '/Rect', '/P', '/F'].includes(k.asString())) an.delete(k); };
  for (const page of doc.getPages()) {
    const annots = page.node.lookup(N('Annots'));
    if (!(annots instanceof PDFArray)) continue;
    const list = annots.asArray();
    const is = (v) => v instanceof PDFRef && gone.has(v.toString());
    let keep = list.filter((ref) => {
      const an = ctx.lookup(ref);
      if (!(an instanceof PDFDict) || an.lookup(N('Subtype'))?.toString() !== '/FileAttachment') return true;
      if (ref instanceof PDFRef) gone.add(ref.toString());
      const spec = an.lookup(N('FS'));
      if (spec instanceof PDFDict) pinned.push(spec);
      empty(an);
      return false;
    });
    for (let n = -1; n !== keep.length;) {
      n = keep.length;
      keep = keep.filter((ref) => {
        const an = ctx.lookup(ref);
        const tied = an instanceof PDFDict && (is(an.get(N('Parent'))) || is(an.get(N('IRT'))));
        if (tied) { if (ref instanceof PDFRef) gone.add(ref.toString()); empty(an); }
        return !tied;
      });
    }
    if (keep.length === list.length) continue;
    if (keep.length) page.node.set(N('Annots'), ctx.obj(keep)); else page.node.delete(N('Annots'));
  }

  // Everything else that can hold a file or metadata: these hang on pages, pictures, links, videos and
  // tags, not just on the document.
  const dicts = new Set(pinned);
  const walk = [cat, ...pinned, ...ctx.enumerateIndirectObjects().map(([, o]) => o)];
  const visited = new Set();
  while (walk.length) {
    const o = walk.pop();
    if (visited.has(o)) continue;
    visited.add(o);
    const d = o instanceof PDFStream ? o.dict : o;
    if (d instanceof PDFDict) dicts.add(d);
    const inside = d instanceof PDFDict ? d.values() : d instanceof PDFArray ? d.asArray() : [];
    for (const v of inside) if (v instanceof PDFDict || v instanceof PDFArray) walk.push(v);
  }
  cat.lookupMaybe(N('Names'), PDFDict)?.delete(N('EmbeddedFiles'));
  cat.delete(N('Collection')); // (a portfolio's list of its files)
  // Lists whose keys are names somebody chose: a font or drawing called /EF or /Metadata, or an app
  // called that keeping its data on a page, is just that. What's in such a list isn't one itself,
  // whatever it's called (a font named /Font is a font).
  const holders = new Map(); // a list -> what holds it
  const mayList = (d, keys) => {
    for (const k of keys) {
      const v = d.lookup(N(k));
      if (v instanceof PDFDict) { if (holders.has(v)) holders.get(v).push(d); else holders.set(v, [d]); }
    }
  };
  for (const d of dicts) {
    mayList(d, ['Font', 'XObject', 'ExtGState', 'ColorSpace', 'Pattern', 'Shading', 'Properties', 'CharProcs', 'PieceInfo']);
    const ap = d.lookup(N('AP'));
    if (ap instanceof PDFDict) mayList(ap, ['N', 'R', 'D']); // (a check box's looks, by the name of each state)
  }
  const known = new Map();
  const isList = (d) => {
    if (!holders.has(d)) return false;
    if (!known.has(d)) { known.set(d, false); known.set(d, holders.get(d).some((h) => !isList(h))); }
    return known.get(d);
  };
  const things = [...dicts].filter((d) => !isList(d));

  // A file's description lets go of the file inside the PDF, the files related to it, and its name and notes.
  const files = new Set();
  const emptied = new Set();
  const FORMS = ['F', 'UF', 'DOS', 'Mac', 'Unix'];
  const isText = (v) => v instanceof PDFString || v instanceof PDFHexString;
  const typeOf = (d, k = 'Type') => d.lookup(N(k))?.toString();
  const isSpec = (d) => /^\/F(ile[sS]pec)?$/.test(typeOf(d) || '') || isText(d.lookup(N('F'))) || isText(d.lookup(N('UF')));
  for (const d of things) {
    const ef = d.lookup(N('EF'));
    const held = ef instanceof PDFDict ? FORMS.filter((k) => ef.lookup(N(k)) instanceof PDFStream) : [];
    if (!held.length) continue;
    files.add(ef.get(N(held[0])).toString()); // (two entries for one file count once)
    const all = isSpec(d);
    for (const [k] of d.entries()) if (all ? k.asString() !== '/Type' : [...FORMS, 'EF', 'RF', 'Desc', 'CI', 'Thumb', 'ID'].includes(k.asString().slice(1))) d.delete(k);
    d.set(N('F'), PDFString.of(''));
    emptied.add(d);
  }

  // Videos and sounds kept as files: what's left names them in several places.
  const clear = (d) => { if (d instanceof PDFDict) for (const [k] of d.entries()) d.delete(k); };
  const listed = (v) => (v instanceof PDFArray ? v.asArray().map((x) => ctx.lookup(x)).filter((x) => x instanceof PDFDict) : []);
  const stopped = new Set(); // annotations whose video went
  for (const d of things) {
    const media = d.lookup(N('RichMediaContent'));
    if (!(media instanceof PDFDict) || !media.has(N('Assets'))) continue;
    for (const c of listed(media.lookup(N('Configurations')))) {
      for (const i of listed(c.lookup(N('Instances')))) { clear(i.lookup(N('Params'))); clear(i); }
      clear(c);
    }
    d.delete(N('RichMediaContent')); d.delete(N('RichMediaSettings')); // (the settings point back into it)
    stopped.add(d);
  }
  // (a rendition plays a clip, a clip may be a section of another, and a selector picks among renditions)
  const playsFile = (d, n = 0) => {
    if (!(d instanceof PDFDict) || n > 20) return false;
    const s = typeOf(d, 'S');
    if (s === '/MCD') return emptied.has(d.lookup(N('D')));
    if (s === '/MCS') return playsFile(d.lookup(N('D')), n + 1);
    if (s === '/MR') return playsFile(d.lookup(N('C')), n + 1);
    return s === '/SR' && listed(d.lookup(N('R'))).some((r) => playsFile(r, n + 1));
  };
  const tree = cat.lookupMaybe(N('Names'), PDFDict);
  const byName = tree?.lookup(N('Renditions'));
  if (emptied.size && byName instanceof PDFDict) {
    const left = [];
    const seenNodes = new Set();
    const read = (node) => {
      if (!(node instanceof PDFDict) || seenNodes.has(node)) return;
      seenNodes.add(node);
      const list = node.lookup(N('Names'));
      if (list instanceof PDFArray) for (let i = 0; i + 1 < list.size(); i += 2) if (!playsFile(list.lookup(i + 1))) left.push(list.get(i), list.get(i + 1));
      for (const k of listed(node.lookup(N('Kids')))) read(k);
    };
    read(byName);
    if (left.length) tree.set(N('Renditions'), ctx.obj({ Names: left })); else tree.delete(N('Renditions'));
  }

  const opensFile = (d) => { // an action that opened or played a file that went
    const s = typeOf(d, 'S');
    if (s === '/RichMediaExecute') return stopped.has(d.lookup(N('TA')));
    if (!['/GoToE', '/GoToR', '/Launch', '/Thread', '/ImportData'].includes(s)) return false;
    if (d.has(N('F'))) return emptied.has(d.lookup(N('F'))); // (another PDF, even a file inside it, is still there)
    const to = s === '/GoToE' && d.lookup(N('T'));
    return to instanceof PDFDict && typeOf(to, 'R') !== '/P'; // (/P: the PDF this one is itself attached to)
  };
  for (const d of things) {
    if (emptied.has(d)) continue;
    const af = d.lookup(N('AF'));
    if (af instanceof PDFDict ? isSpec(af) : listed(af).some(isSpec)) d.delete(N('AF'));
    if (d.lookup(N('Metadata')) instanceof PDFStream) { if (d === cat) count.properties = true; d.delete(N('Metadata')); }
    // It does nothing now, and doesn't name the file.
    if (opensFile(d)) {
      for (const [k] of d.entries()) if (!['/Type', '/Next'].includes(k.asString())) d.delete(k);
      d.set(N('S'), N('Named')); d.set(N('N'), N('None'));
    }
    if (playsFile(d)) { d.delete(N('N')); d.delete(N('Alt')); }
    // Tags let go of an attachment's note, and lose the words that stood for it.
    const k = d.lookup(N('K'));
    const kids = k instanceof PDFArray ? k.asArray() : k instanceof PDFDict ? [d.get(N('K'))] : [];
    const left = gone.size ? kids.filter((x) => {
      const o = ctx.lookup(x);
      const obj = o instanceof PDFDict && o.get(N('Obj'));
      return !(obj instanceof PDFRef && gone.has(obj.toString()));
    }) : kids;
    if (left.length === kids.length) continue;
    if (left.length) d.set(N('K'), ctx.obj(left)); else d.delete(N('K'));
    d.delete(N('T'));
    for (let e = d, n = 0; e instanceof PDFDict && n < 100; e = e.lookup(N('P')), n++) for (const w of ['Alt', 'ActualText', 'E']) e.delete(N(w));
  }
  count.attachments = files.size;
  return count;
}

// Form fields whose widgets were removed; alternate text in the structure tree for touched pages;
// XMP metadata that carries a thumbnail.
function cleanDocument(doc, touched) {
  const ctx = doc.context;
  const live = new Set();
  for (const p of doc.getPages()) {
    const a = p.node.lookup(N('Annots'));
    if (a instanceof PDFArray) for (const r of a.asArray()) live.add(r.toString());
  }
  const form = doc.catalog.lookupMaybe(N('AcroForm'), PDFDict);
  // An XFA form keeps every field's value again as XML: it goes (the form still works as an AcroForm).
  if (form && touched.size) form.delete(N('XFA'));
  // Editing data an app kept for the whole document (it can hold full copies of the pages).
  if (touched.size) doc.catalog.delete(N('PieceInfo'));
  const fields = form?.lookupMaybe(N('Fields'), PDFArray);
  if (fields) {
    const keepField = (ref) => {
      const f = ctx.lookup(ref);
      const kids = f?.lookupMaybe?.(N('Kids'), PDFArray);
      if (kids) {
        const k = kids.asArray().filter(keepField);
        if (!k.length) return false;
        f.set(N('Kids'), ctx.obj(k));
        return true;
      }
      return live.has(ref.toString()) || !f?.get?.(N('Rect'));
    };
    form.set(N('Fields'), ctx.obj(fields.asArray().filter(keepField)));
  }
  // Alternate text in the structure tree: an element's /Pg may be its own, inherited from above, or
  // only on its marked-content and object references below. Any element on a redacted page, or
  // with anything below it there, or whose page can't be told, loses its alternate text.
  const tree = doc.catalog.lookupMaybe(N('StructTreeRoot'), PDFDict);
  if (tree && touched.size) {
    const seen = new Set();
    const STRIP = ['Alt', 'ActualText', 'E'];
    // Iterative post-order walk: [element, inherited page, kids visited?]
    const stack = [[tree, null, false]];
    const onTouched = new Map(); // element -> true when it or anything below is on a redacted page (or unknown)
    while (stack.length) {
      const top = stack[stack.length - 1];
      const [el, pg0, done] = top;
      const pg = el.get(N('Pg'))?.toString() || pg0;
      const kidsOf = () => {
        const k = el.lookup(N('K'));
        return k instanceof PDFArray ? k.asArray().map((x) => ctx.lookup(x)) : k instanceof PDFDict ? [k] : k != null ? [k] : [];
      };
      if (!done) {
        top[2] = true;
        if (seen.has(el)) { stack.pop(); continue; }
        seen.add(el);
        for (const kid of kidsOf()) if (kid instanceof PDFDict && kid !== el && !seen.has(kid) && !['/MCR', '/OBJR'].includes(kid.get(N('Type'))?.toString())) stack.push([kid, pg, false]);
        continue;
      }
      stack.pop();
      let hit = !pg || touched.has(pg);
      for (const kid of kidsOf()) {
        if (!(kid instanceof PDFDict)) continue; // an MCID on this element's own page
        const t = kid.get(N('Type'))?.toString();
        if (t === '/MCR' || t === '/OBJR') { const kp = kid.get(N('Pg'))?.toString() || pg; if (!kp || touched.has(kp)) hit = true; }
        else if (onTouched.get(kid)) hit = true;
      }
      onTouched.set(el, hit);
      if (hit && el !== tree) for (const k of STRIP) el.delete(N(k));
    }
  }
  const meta = doc.catalog.lookupMaybe(N('Metadata'), PDFStream);
  if (meta) {
    const s = latin1(decodeStream(meta));
    if (/xmpGImg:image|xmp:Thumbnails/.test(s)) doc.catalog.delete(N('Metadata'));
  }
}

export { PDFString, PDFHexString, PDFNumber, PDFRawStream };
