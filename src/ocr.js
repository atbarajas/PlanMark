// OCR for scanned sheets. Pages are rendered in overlapping tiles (large sheets exceed what one
// image can hold at a readable resolution), each tile is recognized by the Mac host (Apple Vision),
// once upright and once turned 90° to catch vertical text, and the lines are mapped back to PDF space.
import { AnnotationMode } from '../vendor/pdf.min.mjs';

const DPI = 220;          // enough for 3/32" drawing text
const TILE = 3600;        // tile size in pixels (keeps each image well under WebKit's canvas limit)
const OVERLAP = 360;

function toBase64(canvas) {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (!blob) { reject(new Error('Couldn\'t render the page')); return; }
      const r = new FileReader();
      r.onload = () => resolve(String(r.result).split(',')[1]);
      r.onerror = () => reject(r.error);
      r.readAsDataURL(blob);
    }, 'image/png');
  });
}

function rotated90(canvas) {
  const out = document.createElement('canvas');
  out.width = canvas.height;
  out.height = canvas.width;
  const ctx = out.getContext('2d');
  ctx.translate(out.width, 0);
  ctx.rotate(Math.PI / 2);
  ctx.drawImage(canvas, 0, 0);
  return out;
}

const area = (b) => Math.max(0, b[2] - b[0]) * Math.max(0, b[3] - b[1]);
const boxOf = (quad) => {
  const xs = quad.map((p) => p[0]);
  const ys = quad.map((p) => p[1]);
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
};

// Drops lines that are (mostly) repeats of another line, e.g. from tile overlaps or the second pass.
function dedupe(lines) {
  const sorted = [...lines].sort((a, b) => b.s.length - a.s.length || b.conf - a.conf);
  const kept = [];
  for (const ln of sorted) {
    const b = boxOf(ln.quad);
    const dup = kept.some((k) => {
      const kb = boxOf(k.quad);
      const inter = [Math.max(b[0], kb[0]), Math.max(b[1], kb[1]), Math.min(b[2], kb[2]), Math.min(b[3], kb[3])];
      const overlap = area(inter) / (area(b) || 1);
      const norm = (s) => s.replace(/\s+/g, '').toLowerCase();
      return overlap > 0.6 && (norm(k.s).includes(norm(ln.s)) || overlap > 0.85);
    });
    if (!dup) kept.push(ln);
  }
  return kept;
}

// Vision's box around a line is loose (it can sit a little high or low and take in the gap
// below), and highlights follow the hidden text placed in it. So a level line's box is found again
// from the ink: the band of dark rows around it, its top (capitals and tall letters) and its baseline
// (where most letters stop; only descenders go lower). Returns the line's box in the form the
// hidden text uses (see addOcrText): bottom = baseline - 0.2 × size, top = baseline + 0.85 × size,
// with size set by the letters' height. quadPx: [bl, br, tr, tl] in pixels, y down. null: keep Vision's.
export function inkBox(ctx, quadPx, W, H) {
  const [bl, br, , tl] = quadPx;
  const h = Math.hypot(tl[0] - bl[0], tl[1] - bl[1]);
  if (h < 6 || Math.abs(br[1] - bl[1]) > h * 0.25 || br[0] <= bl[0]) return null; // level lines only
  const xs = quadPx.map((p) => p[0]);
  const ys = quadPx.map((p) => p[1]);
  const x0 = Math.max(0, Math.floor(Math.min(...xs)));
  const x1 = Math.min(W, Math.ceil(Math.max(...xs)));
  const yTop = Math.min(...ys);
  const yBot = Math.max(...ys);
  const y0 = Math.max(0, Math.floor(yTop - h * 0.5));
  const y1 = Math.min(H, Math.ceil(yBot + h * 0.5));
  if (x1 - x0 < 4 || y1 - y0 < 4) return null;
  const { data } = ctx.getImageData(x0, y0, x1 - x0, y1 - y0);
  const w = x1 - x0;
  const rows = [];
  for (let y = 0; y < y1 - y0; y++) {
    let n = 0;
    for (let x = 0, i = y * w * 4; x < w; x++, i += 4) if (data[i] * 0.3 + data[i + 1] * 0.59 + data[i + 2] * 0.11 < 140) n++;
    rows.push(n);
  }
  // The densest row inside Vision's box, then out to the blank rows on either side: the line's band.
  let peak = -1;
  for (let y = Math.max(0, Math.round(yTop - y0)); y <= Math.min(rows.length - 1, Math.round(yBot - y0)); y++) if (peak < 0 || rows[y] > rows[peak]) peak = y;
  if (peak < 0 || rows[peak] < 2) return null;
  const faint = Math.max(1, rows[peak] * 0.03);
  let top = peak;
  while (top > 0 && rows[top - 1] > faint) top--;
  let bot = peak;
  while (bot < rows.length - 1 && rows[bot + 1] > faint) bot++;
  // Baseline: up from the bottom of the band to the first row with a good share of the ink.
  let base = bot;
  while (base > top && rows[base] < rows[peak] * 0.3) base--;
  const inkH = base - top + 1;
  // Sanity: a band that ran into the next line, or a box mostly empty, keeps Vision's box.
  if (inkH < h * 0.45 || inkH > h * 1.4 || (bot - top) > h * 1.8) return null;
  const baseY = y0 + base + 1;          // the bottom edge of the baseline row
  const size = (baseY - (y0 + top)) / 0.75; // tall letters reach about 0.75 of the size
  const bY = baseY + 0.2 * size;
  const tY = baseY - 0.85 * size;
  const at = (p, y) => [p[0], y];
  return [at(bl, bY), at(br, bY), at(quadPx[2], tY), at(tl, tY)];
}

// Recognizes the text on one PDF.js page. `recognize(base64png)` returns Vision lines.
// Resolves to [{ s, quad: [bl, br, tr, tl] in PDF space, conf }].
export async function ocrPage(pdfPage, recognize, { vertical = true, onProgress } = {}) {
  const vp = pdfPage.getViewport({ scale: DPI / 72 });
  const W = Math.ceil(vp.width);
  const H = Math.ceil(vp.height);
  const xs = [];
  const ys = [];
  for (let x = 0; x < W; x += TILE - OVERLAP) { xs.push(x); if (x + TILE >= W) break; }
  for (let y = 0; y < H; y += TILE - OVERLAP) { ys.push(y); if (y + TILE >= H) break; }
  const jobs = ys.flatMap((y) => xs.map((x) => [x, y]));
  const lines = [];
  let done = 0;
  for (const [tx, ty] of jobs) {
    const tw = Math.min(TILE, W - tx);
    const th = Math.min(TILE, H - ty);
    const tile = document.createElement('canvas');
    tile.width = tw;
    tile.height = th;
    await pdfPage.render({
      canvasContext: tile.getContext('2d'), viewport: vp, transform: [1, 0, 0, 1, -tx, -ty],
      annotationMode: AnnotationMode.DISABLE, background: 'white',
    }).promise;
    const tileCtx = tile.getContext('2d', { willReadFrequently: true });
    const passes = [{ canvas: tile, map: ([nx, ny]) => [tx + nx * tw, ty + ny * th], upright: true }];
    if (vertical) {
      // In the 90° clockwise image, (x2, y2) came from tile point (y2, th - x2).
      passes.push({ canvas: rotated90(tile), map: ([nx, ny]) => [tx + ny * tw, ty + th - nx * th] });
    }
    for (const pass of passes) {
      const found = await recognize(await toBase64(pass.canvas));
      for (const ln of found || []) {
        const text = String(ln.text || '').trim();
        if (!text) continue;
        // Upright pass: the line's box from the ink (in tile pixels), else Vision's.
        const px = pass.upright ? inkBox(tileCtx, ln.quad.map(([nx, ny]) => [nx * tw, ny * th]), tw, th) : null;
        const quad = px ? px.map(([x, y]) => vp.convertToPdfPoint(tx + x, ty + y)) : ln.quad.map((p) => vp.convertToPdfPoint(...pass.map(p)));
        lines.push({ s: text, conf: ln.conf ?? 1, quad });
      }
      onProgress?.(++done / (jobs.length * passes.length));
    }
  }
  return dedupe(lines);
}

// Recognizes the text in one small area of a page (PDF rect [x0, y0, x1, y1]), e.g. the numbers on
// a scale bar. Same result shape as ocrPage.
export async function ocrRegion(pdfPage, rect, recognize, dpi = 300) {
  const vp = pdfPage.getViewport({ scale: dpi / 72 });
  const a = vp.convertToViewportPoint(rect[0], rect[1]);
  const b = vp.convertToViewportPoint(rect[2], rect[3]);
  const x = Math.max(0, Math.floor(Math.min(a[0], b[0])));
  const y = Math.max(0, Math.floor(Math.min(a[1], b[1])));
  const w = Math.min(Math.ceil(vp.width) - x, Math.ceil(Math.abs(b[0] - a[0])));
  const h = Math.min(Math.ceil(vp.height) - y, Math.ceil(Math.abs(b[1] - a[1])));
  if (w < 4 || h < 4) return [];
  const tile = document.createElement('canvas');
  tile.width = Math.min(w, TILE);
  tile.height = Math.min(h, TILE);
  await pdfPage.render({
    canvasContext: tile.getContext('2d'), viewport: vp, transform: [1, 0, 0, 1, -x, -y],
    annotationMode: AnnotationMode.DISABLE, background: 'white',
  }).promise;
  const found = await recognize(await toBase64(tile));
  return (found || []).map((ln) => ({
    s: String(ln.text || '').trim(), conf: ln.conf ?? 1,
    quad: ln.quad.map(([nx, ny]) => vp.convertToPdfPoint(x + nx * tile.width, y + ny * tile.height)),
  })).filter((ln) => ln.s);
}
