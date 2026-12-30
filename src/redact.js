// True redaction: what's under each redaction box is removed from the file, not just covered.
//
// For every page with boxes, its content streams (and any forms they draw) are interpreted and
// rewritten:
//   - text: each glyph that overlaps a box is taken out; a kerning step of the same width takes its
//     place, so the text either side stays exactly where it was;
//   - linework: paths that cross a box are cut at the box edges (strokes trimmed, fills re-made as
//     the shape minus the box), so no coordinates under the box remain;
//   - images: the pixels under the box are painted over, and the image is saved anew;
//   - inline images that touch a box are dropped.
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
import { tokenize, tokenizeAsync, mul, apply, decodeStream, fontInfo, codesOf, glyphWidth } from './textedit.js';
import { splitOwned, OWNED_KEYS } from './pages.js';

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
function outsideCells(boxes, bound) {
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
// Whether a point is inside a clipping path by either of the two rules PDF has.
function insideAny(subs, [x, y]) {
  let cross = 0;
  let wind = 0;
  for (const pts of subs) {
    for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
      const [xi, yi] = pts[i];
      const [xj, yj] = pts[j];
      if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) { cross++; wind += yi > yj ? 1 : -1; }
    }
  }
  return cross % 2 === 1 || wind !== 0;
}
// What can show through the clips in force: { box, paths }. box: the box around it all; paths: the
// clips that aren't plain boxes, each a list of outlines. Never less than what shows.
export function narrowView(view, subs) {
  const all = subs.flat();
  if (!all.length) return view;
  const b = bboxOf(all);
  const v = view?.box;
  const box = v ? [Math.max(v[0], b[0]), Math.max(v[1], b[1]), Math.min(v[2], b[2]), Math.min(v[3], b[3])] : b;
  const plain = subs.length === 1 && rectOf(subs[0]);
  return { box, paths: plain ? view?.paths || [] : [...(view?.paths || []), subs] };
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
    if (insideAny(subs, mid)) return false;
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

class Job {
  constructor(doc, boxes, approxWidth) {
    this.doc = doc;
    this.boxes = boxes;        // page space
    this.approxWidth = approxWidth;
    this.images = [];          // pending pixel edits
    this.count = { glyphs: 0, paths: 0, images: 0 };
    this.uniq = 0;
    this.kinds = { text: true, graphics: true, images: true }; // what to take: Content's filters
    this.pause = null;         // background work (Snapshot's trim): awaited now and then to let the page respond
    this.ticks = 0;
    this.open = [];            // the forms being gone through, outermost first
    this.forms = 0;            // how many so far
    this.secure = false;       // a redaction: what's out of sight goes too (not for Erase, Move or Snapshot)
    this.taint = null;         // the originals something under a box was cut from (one list for the whole PDF)
    this.cut = new WeakSet();  // new contents with something of their own cut, not only in a drawing inside
    this.again = null;         // the originals (Tainted) whose pictures lose what's out of sight as well
  }
  // Drawings inside drawings inside drawings: stamps and snapshots flattened again and again go down
  // 20 levels in real files. Nothing past the limit may be left as it was: whoever asks stops then.
  // (A Snapshot's trim goes over each level twice, so it stops sooner, and is kept as a picture.)
  tooDeep(depth) { return depth >= (this.sanitize ? 12 : 64) || ++this.forms > 200000; }
  fresh(base) { this.uniq += 1; return `${base}_R${this.uniq}`; }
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
function inlineToXObject(job, seg, res) {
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
  if (dict.get(N('ImageMask'))?.toString() === 'true') throw new Error('an inline mask picture across the edge'); // (its color comes from the drawing)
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
  job.open.push(stream);
  try {
    const out = await cleanOpened(job, stream, ...rest);
    if (out && job.cut.has(out)) job.taint?.add(stream);
    return out;
  } finally { job.open.pop(); }
}
async function cleanOpened(job, stream, bb, fres, fctm, inherit, depth) {
  const n0 = job.images.length;
  let out = await rewriteContent(job, decodeStream(stream), fres, fctm, inherit, depth + 1);
  if (!job.sanitize) return out;
  await flushImages(job, n0);
  const q = [Math.min(bb[0], bb[2]), Math.min(bb[1], bb[3]), Math.max(bb[0], bb[2]), Math.max(bb[1], bb[3])];
  job.far([[q[0], q[1]], [q[2], q[3]]]);
  const own = [[-FAR, -FAR, FAR, q[1]], [-FAR, q[3], FAR, FAR], [-FAR, q[1], q[0], q[3]], [q[2], q[1], FAR, q[3]]];
  const kept = { boxes: job.boxes, fills: job.fills, isText: job.isText, took: job.took, polys: job.polys, area: job.area };
  Object.assign(job, { boxes: own, fills: own.map(() => null), isText: own.map(() => false), took: own.map(() => null), polys: null, area: q });
  const n1 = job.images.length;
  let outB;
  try {
    outB = await rewriteContent(job, out || decodeStream(stream), fres, [1, 0, 0, 1, 0, 0], { ...inherit, ...clipInto(inherit, fctm) }, depth + 1);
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
  const usePat = (rect, which = 'both') => {
    if (!job.sanitize) return;
    for (const nm of which === 'fill' ? [gs.fillPat] : which === 'stroke' ? [gs.strokePat] : [gs.fillPat, gs.strokePat]) {
      if (!nm) continue;
      const u = patUse.get(nm) || { rects: [] };
      if (rect) u.rects.push(rect);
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
    if (fills) usePat(shows(subs), 'fill');
    if (strokes) usePat(null, 'stroke');
  };
  // A path that's one plain box, as that box; else null. Only a box drawn with the re operator counts
  // (nothing added to it), and only if it's still a real rectangle on the page: any other shape,
  // even one with its points on a box's corners (a triangle, a bow tie), isn't trusted.
  const boxOfPath = (subs) => (subs.length === 1 && subs[0].re && subs[0].pts.length === 4 ? rectOf(subs[0].pts) : null);
  const meet = (r) => (r && job.area ? (() => { const c = [Math.max(r[0], job.area[0]), Math.max(r[1], job.area[1]), Math.min(r[2], job.area[2]), Math.min(r[3], job.area[3])]; return c[0] < c[2] && c[1] < c[3] ? c : null; })() : null);
  const replacedGs = new Set();  // graphics states swapped for redacted copies (their soft masks)
  const nameOf = (x) => x?.name;

  let gs = { ctm: [...ctm0], font: null, size: 12, tc: 0, tw: 0, th: 1, tl: 0, ts: 0, fillPat: null, strokePat: null, ...gs0 };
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
  // The part of a picture that the clips around it hide, as boxes and shapes to clear (null: none of it).
  const cutOff = (quad) => {
    const v = gs.view?.box;
    if (!v || (!gs.view.paths.length && boxWithin(bboxOf(quad), [v[0] - 0.5, v[1] - 0.5, v[2] + 0.5, v[3] + 0.5]))) return null;
    return { boxes: [[-FAR, -FAR, FAR, v[1]], [-FAR, v[3], FAR, FAR], [-FAR, v[1], v[0], v[3]], [v[2], v[1], FAR, v[3]]], shapes: gs.view.paths };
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
          if (gs.fillPat) hitPatterns.add(gs.fillPat);
          if (gs.strokePat) hitPatterns.add(gs.strokePat);
          job.count.glyphs += n;
          changed = true;
          cut = true;
          edits.push({ from, to, text: prefix ? prefix.trim() : '' }); // the line move of ' and " stays
        } else if (n && unseen(sq)) { changed = true; edits.push({ from, to, text: prefix ? prefix.trim() : '' }); }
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
            letters?.gone.add(code);
          } else { codesRun.push(code); letters?.kept.add(code); }
          adv += step;
        }
      }
      flush();
      tm = mul(tm, vert ? [1, 0, 0, 1, 0, -adv] : [1, 0, 0, 1, adv, 0]);
      // (text painted with a pattern: kept, and across the edge if some of it went; its shape is no box)
      if (out.some((x) => typeof x !== 'number')) usePat(null);
      if (!removed && !dropped) return;
      if (removed) {
        if (gs.fillPat) hitPatterns.add(gs.fillPat);
        if (gs.strokePat) hitPatterns.add(gs.strokePat);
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

    switch (tk.v) {
      case 'q': stack.push({ ...gs, ctm: [...gs.ctm] }); break;
      case 'Q': if (stack.length) gs = stack.pop(); break;
      case 'cm': if (nums.length === 6) gs.ctm = mul(gs.ctm, nums); break;
      case 'w': gs.lw = nums[0] ?? gs.lw; break;
      case 'Tr': if (nums[0] >= 4) gs.clipUnknown = true; break; // (text that clips)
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
      case 'cs': case 'CS': break;
      case 'scn': gs.fillPat = nameOf(a[a.length - 1]) || null; if (gs.fillPat) { usedPatterns.add(gs.fillPat); patOps.push({ name: gs.fillPat, from, to }); } break;
      case 'SCN': gs.strokePat = nameOf(a[a.length - 1]) || null; if (gs.strokePat) { usedPatterns.add(gs.strokePat); patOps.push({ name: gs.strokePat, from, to }); } break;
      case 'sc': case 'g': case 'rg': case 'k': gs.fillPat = null; break;
      case 'SC': case 'G': case 'RG': case 'K': gs.strokePat = null; break;
      // ---- graphics state: a soft mask's group is content too ----
      case 'gs': {
        const nm = nameOf(a[0]);
        const ext = nm && res?.lookupMaybe(N('ExtGState'), PDFDict)?.lookupMaybe(N(nm), PDFDict);
        const setFont = ext?.lookupMaybe(N('Font'), PDFArray);
        if (setFont?.size() === 2) { gs.font = setFont.lookupMaybe(0, PDFDict) || gs.font; gs.size = setFont.lookupMaybe(1, PDFNumber)?.asNumber() ?? gs.size; }
        gs.lw = ext?.lookupMaybe(N('LW'), PDFNumber)?.asNumber() ?? gs.lw;
        const sm = maskOf(ext);
        // (a soft mask, or see-through paint, may hide what's painted: where a pattern shows isn't known)
        const alpha = (k) => ext?.lookupMaybe(N(k), PDFNumber)?.asNumber();
        if (sm || (alpha('ca') ?? 1) < 1 || (alpha('CA') ?? 1) < 1) gs.clipUnknown = true;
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
          if (String(xo.dict.get(N('ImageMask'))) === 'true') usePat(null, 'fill');
          if (job.kinds.images && job.boxes.some((r) => polyMeetsBox(quad, r))) {
            const ref = xobjDict().get(N(name));
            const nn = job.fresh(name);
            // The page's own copy of its XObject list, made now: so the clean-up below sees it and drops
            // the unredacted original (the redacted image is added to it later under the new name).
            const target = privateXObjects();
            const cut = secure ? cutOff(quad) : null; // (what a clip hides of it goes as well: it may be what's redacted elsewhere)
            job.images.push({ ref, stream: xo, ctm: [...gs.ctm], target: () => target, name: nn, boxes: [...(cut?.boxes || []), ...job.boxes], fills: [...(cut?.boxes.map(() => null) || []), ...job.fills], ...(cut ? { shapes: cut.shapes } : {}) });
            edits.push({ from, to, text: `/${nn} Do` });
            changed = true;
            job.taint?.add(xo);
          } else if (secure && job.again?.has(xo)) {
            // (redacted elsewhere, and shown here too: what a clip hides of it here goes)
            const cut = cutOff(quad);
            if (cut) {
              const nn = job.fresh(name);
              const target = privateXObjects();
              job.images.push({ ref: xobjDict().get(N(name)), stream: xo, ctm: [...gs.ctm], target: () => target, name: nn, boxes: cut.boxes, fills: cut.boxes.map(() => null), shapes: cut.shapes });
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
            if (job.kinds.text && job.kinds.graphics && job.kinds.images && job.boxes.some((r, i) => job.fills[i] === null && boxWithin(bboxOf(quad), r))) { edits.push({ from, to, text: '' }); changed = true; break; }
          } else if (job.erase && quad && !job.boxes.some((r) => polyMeetsBox(quad, r))) break;
          // (Redact goes through forms away from the boxes too: one can hold text its own box hides,
          // such as the rest of the sheet around a snapshot, and that may lie under a redaction)
          const fres0 = xo.dict.lookupMaybe(N('Resources'), PDFDict) || res;
          const fres = fres0 ? fres0.clone(job.doc.context) : job.doc.context.obj({});
          const { ctm: _c, ...inherit } = gs;
          if (secure) {
            if (!invert(fctm) || (quad && unseen(quad))) { edits.push({ from, to, text: '' }); changed = true; break; }
            if (quad) inherit.view = narrowView(gs.view, [quad]);
          }
          // (inside, what's drawn is clipped by the form's box too)
          if (job.sanitize) Object.assign(inherit, clipWith(inherit, quad));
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
        if (job.kinds.images && take) { edits.push({ from, to, text: '' }); job.count.images++; changed = true; cut = true; }
        else if (job.sanitize && inlineIsMask(bytes.subarray(from, to))) usePat(null, 'fill'); // (an inline stencil mask kept)
        break;
      }
      // Alternate text in marked content could repeat what's removed: keep only the tag (and MCID).
      case 'BDC': {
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
          const hits = job.kinds.graphics && subs.length && job.boxes.some((r) => boxesMeet(bboxOf(subs.flatMap((sp) => sp.pts)), r));
          if (!hits && tk.v !== 'n') paintPat(tk.v, subs);
          if (hits && (tk.v !== 'n' || clipPending || !job.erase)) {
            // The path's own points under a box go, whatever it's used for: painted, a clipping path
            // (outlined text or a signature can be drawn as one), or neither.
            const inv = invert(gs.ctm);
            let text = '';
            // Wholly under one box, nothing of it is left: no need to work out what is (most of a
            // sheet, for Snapshot, which takes away everything around the area).
            const gone = !clipPending && inv && (() => { const bb = bboxOf(subs.flatMap((sp) => sp.pts)); return job.boxes.some((r) => boxWithin(bb, r)); })();
            if (clipPending) text += inv ? `${clipOutside(job, subs, inv)} ${clipOp} n ` : '0 0 0 0 re W n ';
            if (tk.v !== 'n' && !gone) text += inv ? rebuildPath(job, subs, tk.v, inv) : '';
            for (const o of pathOps) edits.push({ ...o, text: '' });
            edits.push({ from, to, text: text || 'n' });
            if (tk.v !== 'n') {
              if (gs.fillPat) hitPatterns.add(gs.fillPat);
              if (gs.strokePat) hitPatterns.add(gs.strokePat);
              if (!gone) paintPat(tk.v, subs); // (what's kept: the box's part in the area)
            }
            job.count.paths++;
            changed = true;
            cut = true;
          } else if (secure && subs.length && tk.v !== 'n' && unseen(cornersOf(bboxOf(subs.flatMap((sp) => sp.pts))), 1 + (gs.lw ?? 1) * 5 * Math.max(Math.hypot(gs.ctm[0], gs.ctm[1]), Math.hypot(gs.ctm[2], gs.ctm[3])))) {
            // (out of sight, however thick its line: only its use as a clip stays)
            if (!clipPending) for (const o of pathOps) edits.push({ ...o, text: '' });
            edits.push({ from, to, text: 'n' });
            changed = true;
          }
          if (clipPending && secure) gs.view = narrowView(gs.view, subs.map((sp) => sp.pts));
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
  // (anything its drawing holds beyond the tile is hidden), and one painted across the area's edge
  // is only kept if the area is big enough that every part of the tile shows somewhere inside it.
  if (job.sanitize) {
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
  for (const nm of hitPatterns) {
    const pat = res?.lookupMaybe(N('Pattern'), PDFDict)?.lookupMaybe(N(nm), PDFStream);
    if (!pat) continue;
    if (job.tooDeep(depth)) throw new Error('patterns nested too deep to clean');
    const made = await redactPattern(job, pat, ctm0, depth);
    if (!made) continue;
    privateRes('Pattern').set(N(nm), made);
    changed = true;
  }
  // Fonts the PDF draws itself: the letters taken go from this drawing's copy of the font as well
  // (one can draw a whole word, or a picture).
  for (const [nm, use] of type3) {
    if (typeof nm !== 'string' || ![...use.gone].some((c) => !use.kept.has(c))) continue;
    privateRes('Font').set(N(nm), type3Without(job, use.dict, use.kept));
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

// ---------- fonts the PDF draws itself (Type 3) ----------

const encodingOf = (font) => { const e = font.lookup(N('Encoding')); return e instanceof PDFDict ? e : null; };
// The drawing of each letter: Map(code → its name).
function type3Names(ctx, font) {
  const out = new Map();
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

// A copy of such a font with only the letters in `kept` (a Set of codes).
function type3Without(job, font, kept) {
  const ctx = job.doc.context;
  const copy = font.clone(ctx);
  const names = new Map([...type3Names(ctx, font)].filter(([c]) => kept.has(c)));
  const procs = ctx.obj({});
  for (const nm of names.values()) { const p = font.lookupMaybe(N('CharProcs'), PDFDict)?.get(nm); if (p) procs.set(nm, p); }
  copy.set(N('CharProcs'), procs);
  copy.set(N('Encoding'), ctx.obj({ Type: 'Encoding', Differences: [...names].sort((x, y) => x[0] - y[0]).flat() }));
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
  for (const cell of outsideCells(job.boxes, [bb[0] - 1, bb[1] - 1, bb[2] + 1, bb[3] + 1])) {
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
async function redactPattern(job, pat, base, depth) {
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
  const sub = Object.create(job);
  Object.assign(sub, { boxes, fills, isText: boxes.map(() => false), took: boxes.map(() => null), polys: null, fresh: (b) => job.fresh(b) });
  const pres0 = pat.dict.lookupMaybe(N('Resources'), PDFDict);
  const pres = pres0 ? pres0.clone(ctx) : ctx.obj({});
  const out = await rewriteContent(sub, decodeStream(pat), pres, toPage, {}, depth + 1);
  if (!out) return null;
  if (job.cut.has(out)) job.taint?.add(pat);
  const made = ctx.flateStream(out, {});
  for (const [k, v] of pat.dict.entries()) if (!NOT_COPIED.includes(k.asString().slice(1))) made.dict.set(k, v);
  made.dict.set(N('Resources'), pres);
  return ctx.register(made);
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
  // Kept only if one of the kept shapes is a filled box (its part in the area, inside the clip) that
  // holds a whole step of the tile, so every part of the tile shows; else not sure (a picture
  // instead): strokes, text, masks, other shapes and clips don't count.
  if (!use.rects.some((A) => holdsStep(A, inv, xs, ys))) throw new Error('a pattern whose tile isn\'t sure to show whole in what\'s kept');
  const cell = [Math.min(bb[0], bb[2]), Math.min(bb[1], bb[3]), Math.max(bb[0], bb[2]), Math.max(bb[1], bb[3])];
  job.far([[cell[0], cell[1]], [cell[2], cell[3]]]);
  const own = [[-FAR, -FAR, FAR, cell[1]], [-FAR, cell[3], FAR, FAR], [-FAR, cell[1], cell[0], cell[3]], [cell[2], cell[1], FAR, cell[3]]];
  const pres0 = pat.dict.lookupMaybe(N('Resources'), PDFDict);
  const pres = pres0 ? pres0.clone(ctx) : ctx.obj({});
  const kept = { boxes: job.boxes, fills: job.fills, isText: job.isText, took: job.took, polys: job.polys, area: job.area };
  Object.assign(job, { boxes: own, fills: own.map(() => null), isText: own.map(() => false), took: own.map(() => null), polys: null, area: cell });
  const n0 = job.images.length;
  let out;
  try {
    out = await rewriteContent(job, decodeStream(pat), pres, [1, 0, 0, 1, 0, 0], { clipBox: cell }, depth + 1);
    await flushImages(job, n0);
  } finally { Object.assign(job, kept); }
  if (!out) return null;
  const made = ctx.flateStream(out, {});
  for (const [k, v] of pat.dict.entries()) if (!NOT_COPIED.includes(k.asString().slice(1))) made.dict.set(k, v);
  made.dict.set(N('Resources'), pres);
  return ctx.register(made);
}

// The painted path minus the boxes, written back in the path's own (user) space.
function rebuildPath(job, subs, op, inv) {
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
    for (const cell of outsideCells(job.boxes, bound)) {
      for (const sp of subs) {
        if (sp.pts.length < 3) continue;
        const poly = clipPolyToBox(sp.pts, cell);
        if (poly.length < 3) continue;
        s += `${pt(poly[0])} m ${poly.slice(1).map((p) => `${pt(p)} l`).join(' ')} h `;
      }
    }
    if (s) out += `${s}${evenOdd ? 'f*' : 'f'} `;
  }
  if (strokes) {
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

// ---------- images ----------

// Renders an image XObject at its own pixel size (via PDF.js, so every encoding works), paints
// over the boxes, and stores it as a new image.
async function redactImage(job, im) {
  const { doc } = job;
  const W0 = doc.context.lookup(im.stream.dict.get(N('Width')))?.asNumber?.() || 1;
  const H0 = doc.context.lookup(im.stream.dict.get(N('Height')))?.asNumber?.() || 1;
  const k = Math.min(1, Math.sqrt(120e6 / (W0 * H0)));
  const W = Math.max(1, Math.round(W0 * k));
  const H = Math.max(1, Math.round(H0 * k));
  const tmp = await PDFDocument.create();
  const copied = PDFObjectCopier.for(doc.context, tmp.context).copy(im.ref);
  const page = tmp.addPage([W, H]);
  page.node.set(N('Resources'), tmp.context.obj({ XObject: { Im: copied } }));
  page.node.set(N('Contents'), tmp.context.register(tmp.context.stream(`q ${W} 0 0 ${H} 0 0 cm /Im Do Q`)));
  const bytes = await tmp.save();
  const pdf = await pdfjsLib.getDocument({ data: bytes, isEvalSupported: false }).promise;
  const pg = await pdf.getPage(1);
  const vp = pg.getViewport({ scale: 1 });
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  await pg.render({ canvasContext: ctx, viewport: vp, background: 'rgba(0,0,0,0)' }).promise;
  pdf.destroy();
  // Boxes in the image's unit square → pixels (y down).
  const inv = invert(im.ctm);
  if (!inv) return; // (never: a flat image isn't sent here)
  const boxes = im.boxes || job.boxes;
  const fills = im.fills || job.fills;
  // (each box cut to the picture's own extent first: the same pixels, without huge numbers)
  const ext = bboxOf([[0, 0], [1, 0], [1, 1], [0, 1]].map((p) => apply(im.ctm, p)));
  boxes.forEach((r0, bi) => {
    const r = [Math.max(r0[0], ext[0] - 1), Math.max(r0[1], ext[1] - 1), Math.min(r0[2], ext[2] + 1), Math.min(r0[3], ext[3] + 1)];
    if (r[0] >= r[2] || r[1] >= r[3]) return;
    const css = `rgb(${(fills[bi] || [1, 1, 1]).map((v) => Math.round(v * 255)).join(',')})`; // erased: paper white
    ctx.fillStyle = css;
    ctx.strokeStyle = css;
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
    const mask = document.createElement('canvas');
    mask.width = W;
    mask.height = H;
    const mc = mask.getContext('2d');
    mc.fillStyle = '#fff';
    mc.fillRect(0, 0, W, H);
    mc.globalCompositeOperation = 'destination-out';
    mc.beginPath();
    for (const pts of subs) pts.map((p) => apply(inv, p)).forEach(([u, v], i) => (i ? mc.lineTo(u * W, (1 - v) * H) : mc.moveTo(u * W, (1 - v) * H)));
    mc.closePath();
    mc.lineWidth = 2;
    mc.fill('nonzero');
    mc.fill('evenodd');
    mc.stroke();
    ctx.drawImage(mask, 0, 0);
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

// The originals something under a box was cut from, by what they hold: a second copy of one counts too.
class Tainted {
  constructor() { this.list = []; this.seen = new Set(); this.known = new Map(); }
  add(stream) {
    if (this.seen.has(stream)) return;
    this.seen.add(stream);
    const b = contentsOf(stream);
    if (b.length > 8) this.list.push(b); // (a few bytes, such as a lone q, say nothing)
    this.known.clear();
  }
  has(stream) {
    if (!this.list.length || !(stream instanceof PDFStream)) return false;
    if (!this.known.has(stream)) {
      const b = contentsOf(stream);
      this.known.set(stream, this.list.some((t) => t.length === b.length && t.every((v, i) => v === b[i])));
    }
    return this.known.get(stream);
  }
}
// What PlanMark keeps on a page beside its drawing: the markups flattened into it, as they were (their
// words too), and where the read text is. No use once the drawing is written anew.
const KEPT_COPIES = ['PMFlat', 'PMOcr'];
const contentsOf = (stream) => (stream instanceof PDFRawStream ? stream.contents : stream.getContents());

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
const NAMED = { Do: 'XObject', gs: 'ExtGState', scn: 'Pattern', SCN: 'Pattern', Tf: 'Font', BDC: 'Properties', DP: 'Properties' };
function namesIn(bytes, exact) {
  if (exact) {
    const used = { XObject: new Set(), ExtGState: new Set(), Pattern: new Set(), Font: new Set(), Properties: new Set() };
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
  return { XObject: all, ExtGState: all, Pattern: all, Font: all, Properties: all };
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
    const used = { XObject: new Set(), ExtGState: new Set(), Pattern: new Set(), Font: new Set(), Properties: new Set() };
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
          if (k === 'XObject' || k === 'Pattern') draws(v);
          else if (k === 'ExtGState' && v instanceof PDFDict) draws(maskOf(v)?.lookup(N('G')));
          else if (k === 'Font' && isType3(v)) {
            const procs = v.lookupMaybe(N('CharProcs'), PDFDict)?.values().map((p) => ctx.lookup(p)).filter((p) => p instanceof PDFStream) || [];
            const own = v.lookup(N('Resources'));
            if (own instanceof PDFDict) {
              if (inside.has(v)) { for (const y of inside.get(v)) mine.add(y); continue; }
              const its = new Set();
              inside.set(v, its);
              const made = go(procs, own, sure, its);
              if (made) v.set(N('Resources'), made);
              for (const y of its) mine.add(y);
            } else queue.push(...procs);
          }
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
    const lists = res instanceof PDFDict && ['XObject', 'Pattern', 'ExtGState', 'Font'].some((k) => {
      const d = res.lookup(N(k));
      return d instanceof PDFDict && d.values().some((v) => { const o = ctx.lookup(v); return k === 'ExtGState' ? !!maskOf(o) : k === 'Font' ? isType3(o) : o instanceof PDFStream; });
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
      const looks = an.lookup(N('AP'));
      if (!(looks instanceof PDFDict)) continue;
      const states = looks.values().map((v) => ctx.lookup(v)).flatMap((v) => (v instanceof PDFStream ? [v] : v instanceof PDFDict ? v.values().map((x) => ctx.lookup(x)) : []));
      for (const st of states) {
        if (!(st instanceof PDFStream)) continue;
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

function overlayOps(job, page, boxes, fontName) {
  let s = '';
  boxes.forEach((x, i) => {
    if (!job.fills[i]) return; // erased, no box
    const [r, g, b] = job.fills[i];
    s += `q ${fmt(r)} ${fmt(g)} ${fmt(b)} rg ${fmt(x[0])} ${fmt(x[1])} ${fmt(x[2] - x[0])} ${fmt(x[3] - x[1])} re f Q\n`;
  });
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
// Content). opts: { overlayText, approxWidth, keepAnnots (leave markups and form fields alone), hidden
// (the document's properties, bookmarks and attached files go too: see removeHidden) }.
// Returns { bytes, count }; with hidden, count.hidden is { properties, bookmarks, attachments }.
// background: work in short spells, letting the page respond in between (Snapshot trims this way
// after it's already on the clipboard, so nothing waits on it).
export async function applyRedactions(bytes, byPage, opts = {}) {
  const pause = opts.background ? pauser() : null;
  try { return await redactNow(bytes, byPage, opts, pause); } finally { pause?.close(); }
}

async function redactNow(bytes, byPage, { overlayText = '', approxWidth, keepAnnots = false, polys = null, kinds = null, sanitize = false, area = null, whole = false, hidden = false } = {}, pause = null) {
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
    job.area = area && norm4(area); // (and what's kept, for its patterns)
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
    const out = (await rewriteContent(job, all, res, [1, 0, 0, 1, 0, 0], secure ? { view: inView(page) } : {})) || all;
    if (secure && job.cut.has(out)) for (const st of streams) taint.add(st);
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
      if (o instanceof PDFStream && taint.has(o) && !drawn.has(o)) throw new Error('A copy of what you redacted is kept in a part of this PDF that PlanMark can\'t clean.');
    }
    total.again = [...on].filter(([, list]) => [...list].some((o) => taint.has(o))).map(([i]) => i);
    total.cleaned = again.cleaned;
    total.sheets = new Map([...byPage.keys(), ...again.cleaned].map((i) => [i, inView(doc.getPage(i)).box])); // (for the check: the sheet's edges)
  }
  sweep(doc);
  if (hidden) { total.hidden = removeHidden(doc); sweep(doc); }
  return { bytes: await doc.save({ useObjectStreams: false }), count: total };
}

// After the boxes: what's never drawn goes, and where a page still draws an original something was cut
// from, what's out of sight there goes too (it can be the very thing redacted). What shows, stays.
async function cleanCopies(doc, nodes, taint, inView, approxWidth) {
  let found = tidy(doc, nodes);
  const cleaned = [];
  const isImage = (o) => o.dict.get(N('Subtype'))?.toString() === '/Image';
  for (const [index, list] of found.on) {
    const page = doc.getPage(index);
    const { node } = page;
    // (a page gone over already has lost what's out of sight, all but the hidden parts of its pictures)
    if (![...list].some((o) => taint.has(o) && (!nodes.has(node) || isImage(o)))) continue;
    const job = new Job(doc, [], approxWidth);
    Object.assign(job, { secure: true, again: taint, fills: [], isText: [], took: [] });
    const res = node.lookupMaybe(N('Resources'), PDFDict)?.clone(doc.context) || doc.context.obj({});
    const sp = splitOwned(node);
    const streams = sp ? sp.mid.map((r) => doc.context.lookup(r)) : pageStreams(doc, node);
    const out = await rewriteContent(job, joinStreams(streams), res, [1, 0, 0, 1, 0, 0], { view: inView(page) });
    if (!out) continue;
    for (const im of job.images) await redactImage(job, im);
    const ref = doc.context.register(doc.context.flateStream(out));
    node.set(N('Contents'), sp ? doc.context.obj([...sp.pre, ref, ...sp.post]) : ref);
    node.set(N('Resources'), res);
    for (const k of KEPT_COPIES) node.delete(N(k));
    cleaned.push(index);
  }
  if (cleaned.length) found = tidy(doc, nodes);
  return { ...found, cleaned };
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
