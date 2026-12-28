// Symbol search: draw a box around one symbol (a hydrant, an inlet, a sign) and find every other one
// like it, on this sheet or across the set, for a Count.
//
// The page is drawn as a picture (no markups), the symbol cut out of it, and every place on the page
// compared with it (normalized cross-correlation of the ink). To be quick it searches a half-size
// picture first, skipping places whose amount of ink is nothing like the symbol's, then checks each
// likely spot at full size. Turned copies (90°, 180°, 270°) and mirror images can be searched too.
import { AnnotationMode } from '../vendor/pdf.min.mjs';

const MAX_PX = 10e6; // largest page picture, in pixels

// The scale to draw pages at so the symbol (its box, in PDF points) is about `px` pixels across.
export function searchScale(rect, pageW, pageH, px = 40) {
  const side = Math.max(Math.abs(rect[2] - rect[0]), Math.abs(rect[3] - rect[1]), 1);
  return Math.max(0.25, Math.min(px / side, 8, Math.sqrt(MAX_PX / (pageW * pageH))));
}

// The page as ink (0 paper .. 1 black), as shown (rotation applied), at `scale`.
export async function pageInk(pdfPage, scale) {
  const vp = pdfPage.getViewport({ scale });
  const w = Math.ceil(vp.width);
  const h = Math.ceil(vp.height);
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, w, h);
  // 'print' draws without waiting for screen refreshes, so a long search keeps going while PlanMark
  // is behind another window. No markups: just the drawing.
  await pdfPage.render({ canvasContext: ctx, viewport: vp, intent: 'print', annotationMode: AnnotationMode.DISABLE }).promise;
  const px = ctx.getImageData(0, 0, w, h).data;
  canvas.width = 1; // let the big canvas go
  const ink = new Float32Array(w * h);
  for (let i = 0, j = 0; i < ink.length; i++, j += 4) ink[i] = 1 - (0.299 * px[j] + 0.587 * px[j + 1] + 0.114 * px[j + 2]) / 255;
  return { w, h, data: ink, vp };
}

// Half size (each pixel the average of four).
export function halve(img) {
  const w = img.w >> 1;
  const h = img.h >> 1;
  const d = new Float32Array(w * h);
  const s = img.data;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = 2 * y * img.w + 2 * x;
      d[y * w + x] = (s[i] + s[i + 1] + s[i + img.w] + s[i + img.w + 1]) / 4;
    }
  }
  return { w, h, data: d };
}

// A piece of a picture: x, y, w, h in its pixels (clamped).
export function crop(img, x, y, w, h) {
  x = Math.max(0, Math.floor(x)); y = Math.max(0, Math.floor(y));
  w = Math.min(img.w - x, Math.ceil(w)); h = Math.min(img.h - y, Math.ceil(h));
  const d = new Float32Array(Math.max(0, w * h));
  for (let r = 0; r < h; r++) d.set(img.data.subarray((y + r) * img.w + x, (y + r) * img.w + x + w), r * w);
  return { w: Math.max(0, w), h: Math.max(0, h), data: d };
}

// The symbol trimmed to its ink (a loose box doesn't matter), with a pixel of paper around it.
export function trimToInk(t, thresh = 0.25) {
  let x0 = t.w; let y0 = t.h; let x1 = -1; let y1 = -1;
  for (let y = 0; y < t.h; y++) for (let x = 0; x < t.w; x++) if (t.data[y * t.w + x] > thresh) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
  if (x1 < 0) return null;
  return { img: crop(t, x0 - 1, y0 - 1, x1 - x0 + 3, y1 - y0 + 3), dx: x0 - 1, dy: y0 - 1 };
}

// Turned a quarter turn clockwise, n times; mirrored left-right first if `mirror`.
export function turned(t, n, mirror = false) {
  let cur = t;
  if (mirror) {
    const d = new Float32Array(t.data.length);
    for (let y = 0; y < t.h; y++) for (let x = 0; x < t.w; x++) d[y * t.w + x] = t.data[y * t.w + (t.w - 1 - x)];
    cur = { w: t.w, h: t.h, data: d };
  }
  for (let k = 0; k < (n % 4); k++) {
    const d = new Float32Array(cur.data.length);
    const { w, h } = cur;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) d[x * h + (h - 1 - y)] = cur.data[y * w + x];
    cur = { w: h, h: w, data: d };
  }
  return cur;
}

// Softened a little (1-2-1 in each direction), so a line half a pixel off still lines up: thin CAD
// lines are about a pixel wide, and the same symbol never falls on exactly the same pixels twice.
export function soften(img) {
  const { w, h } = img;
  const a = new Float32Array(w * h);
  const b = new Float32Array(w * h);
  const s = img.data;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      a[i] = (s[i - (x > 0)] + 2 * s[i] + s[i + (x < w - 1)]) / 4;
    }
  }
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      b[i] = (a[y > 0 ? i - w : i] + 2 * a[i] + a[y < h - 1 ? i + w : i]) / 4;
    }
  }
  return { w, h, data: b };
}

// Running sums, so the ink in any window is four lookups.
function integrals(img) {
  const W = img.w + 1;
  const S = new Float64Array(W * (img.h + 1));
  const Q = new Float64Array(W * (img.h + 1));
  for (let y = 0; y < img.h; y++) {
    let rs = 0;
    let rq = 0;
    for (let x = 0; x < img.w; x++) {
      const v = img.data[y * img.w + x];
      rs += v; rq += v * v;
      S[(y + 1) * W + x + 1] = S[y * W + x + 1] + rs;
      Q[(y + 1) * W + x + 1] = Q[y * W + x + 1] + rq;
    }
  }
  const box = (A, x, y, w, h) => A[(y + h) * W + x + w] - A[y * W + x + w] - A[(y + h) * W + x] + A[y * W + x];
  return { sum: (x, y, w, h) => box(S, x, y, w, h), sq: (x, y, w, h) => box(Q, x, y, w, h) };
}

// What's needed to compare a template quickly: its ink pixels, sum and spread.
function prep(t) {
  const n = t.w * t.h;
  let s = 0; let q = 0;
  const idx = [];
  const val = [];
  for (let i = 0; i < n; i++) { const v = t.data[i]; s += v; q += v * v; if (v > 0.02) { idx.push((i / t.w | 0) * 1e5 + (i % t.w)); val.push(v); } }
  const norm = Math.sqrt(Math.max(q - (s * s) / n, 1e-9));
  return { t, n, s, norm, offs: idx.map((k) => [k % 1e5, Math.floor(k / 1e5)]), val };
}

// The match score (−1..1) of template p with the picture at x, y. I: the picture's running sums,
// or null to add up the window directly (for the few checks made at full size).
function scoreAt(img, I, p, x, y) {
  const { w, h } = p.t;
  if (x < 0 || y < 0 || x + w > img.w || y + h > img.h) return -1;
  let S;
  let Q;
  if (I) { S = I.sum(x, y, w, h); Q = I.sq(x, y, w, h); } else {
    S = 0; Q = 0;
    for (let r = 0; r < h; r++) { const o = (y + r) * img.w + x; for (let c = 0; c < w; c++) { const v = img.data[o + c]; S += v; Q += v * v; } }
  }
  const v = Q - (S * S) / p.n;
  if (v < 1e-6) return -1;
  let dot = 0;
  const d = img.data;
  for (let k = 0; k < p.val.length; k++) dot += p.val[k] * d[(y + p.offs[k][1]) * img.w + x + p.offs[k][0]];
  return (dot - (p.s * S) / p.n) / (p.norm * Math.sqrt(v));
}

// Every place on `page` (fine picture) where one of `templates` (fine) matches with a score of at
// least `min`. Returns [{ x, y, w, h, score, o }] in fine pixels (top-left, size), best first,
// none overlapping much. onProgress(0..1); shouldStop() ends early.
const NEIGHBOURS = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [-1, -1], [1, -1], [-1, 1]];

// A moment for the screen (a message, which a window in the background doesn't slow down like a timer).
const breathe = () => new Promise((r) => { const c = new MessageChannel(); c.port1.onmessage = () => r(); c.port2.postMessage(0); });

export async function findMatches(page, templates, { min = 0.8, onProgress, shouldStop } = {}) {
  let lastBreath = performance.now();
  page = soften(page);
  templates = templates.map(soften);
  const coarse = halve(page);
  const Ic = integrals(coarse);
  const cand = [];
  for (let o = 0; o < templates.length; o++) {
    const pf = prep(templates[o]);
    const pc = prep(halve(templates[o]));
    if (pc.t.w < 3 || pc.t.h < 3) continue;
    const { w, h } = pc.t;
    const coarseMin = Math.max(0.4, min - 0.2);
    for (let y = 0; y + h <= coarse.h; y++) {
      if (performance.now() - lastBreath > 80) { // let the screen update now and then
        onProgress?.((o + y / coarse.h) / templates.length);
        await breathe();
        lastBreath = performance.now();
        if (shouldStop?.()) return [];
      }
      for (let x = 0; x + w <= coarse.w; x++) {
        const S = Ic.sum(x, y, w, h);
        if (S < pc.s * 0.6 - 1 || S > pc.s * 1.6 + 1) continue; // nothing like as much ink
        const sc = scoreAt(coarse, Ic, pc, x, y);
        if (sc < coarseMin) continue;
        // A local best only (the neighbours scored lower).
        if (scoreAt(coarse, Ic, pc, x + 1, y) > sc || scoreAt(coarse, Ic, pc, x, y + 1) > sc || scoreAt(coarse, Ic, pc, x - 1, y) > sc || scoreAt(coarse, Ic, pc, x, y - 1) > sc) continue;
        // Full size: climb to the best spot nearby (a few steps of a pixel).
        let bx = 2 * x;
        let by = 2 * y;
        let bs = scoreAt(page, null, pf, bx, by);
        for (let step = 0; step < 6; step++) {
          let moved = false;
          for (const [dx, dy] of NEIGHBOURS) {
            const s2 = scoreAt(page, null, pf, bx + dx, by + dy);
            if (s2 > bs) { bs = s2; bx += dx; by += dy; moved = true; break; }
          }
          if (!moved) break;
        }
        if (bs >= min) cand.push({ x: bx, y: by, w: pf.t.w, h: pf.t.h, score: bs, o });
      }
    }
  }
  // Best first; drop any that overlap a better one by much (the same symbol found twice).
  cand.sort((a, b) => b.score - a.score);
  const out = [];
  for (const c of cand) {
    const cx = c.x + c.w / 2;
    const cy = c.y + c.h / 2;
    if (out.some((k) => Math.abs(k.x + k.w / 2 - cx) < Math.min(k.w, c.w) * 0.6 && Math.abs(k.y + k.h / 2 - cy) < Math.min(k.h, c.h) * 0.6)) continue;
    out.push(c);
  }
  onProgress?.(1);
  return out;
}
