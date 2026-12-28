// Revision overlay and change detection.
//
// The previous revision's page is drawn onto the current page through an alignment matrix T
// (previous-page PDF space -> current-page PDF space). Colors follow the usual convention:
// red = only in the previous revision (removed), green = only in the current one (added),
// black = unchanged.
import { AnnotationMode } from '../vendor/pdf.min.mjs';

export const IDENTITY = [1, 0, 0, 1, 0, 0];

export const mul = (A, B) => [
  A[0] * B[0] + A[2] * B[1], A[1] * B[0] + A[3] * B[1],
  A[0] * B[2] + A[2] * B[3], A[1] * B[2] + A[3] * B[3],
  A[0] * B[4] + A[2] * B[5] + A[4], A[1] * B[4] + A[3] * B[5] + A[5],
];

export function inv(m) {
  const det = m[0] * m[3] - m[1] * m[2];
  return [
    m[3] / det, -m[1] / det, -m[2] / det, m[0] / det,
    (m[2] * m[5] - m[3] * m[4]) / det, (m[1] * m[4] - m[0] * m[5]) / det,
  ];
}

export const apply = (m, [x, y]) => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];

// Similarity transform (move + rotate + uniform scale) taking o1->n1 and o2->n2.
export function similarity(o1, o2, n1, n2) {
  const [ox, oy] = [o2[0] - o1[0], o2[1] - o1[1]];
  const [nx, ny] = [n2[0] - n1[0], n2[1] - n1[1]];
  const d = ox * ox + oy * oy;
  if (d < 1e-9) return null;
  const ar = (nx * ox + ny * oy) / d;  // a = n / o as complex numbers
  const ai = (ny * ox - nx * oy) / d;
  return [ar, ai, -ai, ar, n1[0] - (ar * o1[0] - ai * o1[1]), n1[1] - (ai * o1[0] + ar * o1[1])];
}

// Renders `page` into a new white canvas of w×h device pixels, mapping its PDF space through
// `toDevice` (PDF -> device pixels). Annotations are left out so only the drawing is compared.
export async function renderMapped(page, w, h, toDevice) {
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const vp = page.getViewport({ scale: 1 });
  await page.render({
    canvasContext: canvas.getContext('2d', { willReadFrequently: true }),
    viewport: vp,
    transform: mul(toDevice, inv(vp.transform)),
    annotationMode: AnnotationMode.DISABLE,
    background: 'white',
  }).promise;
  return canvas;
}

const inkOf = (d, i) => 1 - (0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2]) / 255;

// Draws the overlay composite of two same-size canvases into `out`.
export function composite(out, curCanvas, prevCanvas, mode) {
  const w = curCanvas.width;
  const h = curCanvas.height;
  out.width = w;
  out.height = h;
  const ctx = out.getContext('2d');
  if (mode === 'previous') { ctx.drawImage(prevCanvas, 0, 0); return; }
  if (mode === 'current') { ctx.drawImage(curCanvas, 0, 0); return; }
  const cur = curCanvas.getContext('2d').getImageData(0, 0, w, h).data;
  const prev = prevCanvas.getContext('2d').getImageData(0, 0, w, h).data;
  const img = ctx.createImageData(w, h);
  const o = img.data;
  for (let i = 0; i < o.length; i += 4) {
    const n = inkOf(cur, i);
    const p = inkOf(prev, i);
    o[i] = 255 * (1 - n);                 // previous-only ink keeps red
    o[i + 1] = 255 * (1 - p);             // current-only ink keeps green
    o[i + 2] = 255 * (1 - Math.max(n, p));
    o[i + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
}

// Ink mask (1 = drawn) with a square dilation of `r` pixels, to tolerate anti-aliasing and
// sub-pixel misalignment between revisions.
function inkMask(canvas, threshold, r) {
  const { width: w, height: h } = canvas;
  const d = canvas.getContext('2d').getImageData(0, 0, w, h).data;
  const m = new Uint8Array(w * h);
  for (let i = 0, j = 0; j < m.length; i += 4, j++) m[j] = inkOf(d, i) > threshold ? 1 : 0;
  if (!r) return m;
  const tmp = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    let run = -1e9;
    for (let x = 0; x < w; x++) { if (m[y * w + x]) run = x; tmp[y * w + x] = x - run <= r ? 1 : 0; }
    run = 1e9;
    for (let x = w - 1; x >= 0; x--) { if (m[y * w + x]) run = x; if (run - x <= r) tmp[y * w + x] = 1; }
  }
  const out = new Uint8Array(w * h);
  for (let x = 0; x < w; x++) {
    let run = -1e9;
    for (let y = 0; y < h; y++) { if (tmp[y * w + x]) run = y; out[y * w + x] = y - run <= r ? 1 : 0; }
    run = 1e9;
    for (let y = h - 1; y >= 0; y--) { if (tmp[y * w + x]) run = y; if (run - y <= r) out[y * w + x] = 1; }
  }
  return out;
}

// Finds changed regions between two same-size renders. Returns pixel boxes [x1, y1, x2, y2].
export function changeBoxes(curCanvas, prevCanvas, { cell = 10, minPixels = 12, tolerance = 2 } = {}) {
  const { width: w, height: h } = curCanvas;
  const cur = inkMask(curCanvas, 0.35, 0);
  const prev = inkMask(prevCanvas, 0.35, 0);
  const curWide = inkMask(curCanvas, 0.2, tolerance);
  const prevWide = inkMask(prevCanvas, 0.2, tolerance);
  const gw = Math.ceil(w / cell);
  const gh = Math.ceil(h / cell);
  const counts = new Uint32Array(gw * gh);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      if ((cur[i] && !prevWide[i]) || (prev[i] && !curWide[i])) counts[((y / cell) | 0) * gw + ((x / cell) | 0)]++;
    }
  }
  const hot = new Uint8Array(gw * gh);
  for (let i = 0; i < hot.length; i++) hot[i] = counts[i] >= 3 ? 1 : 0;
  // Group hot cells that are within two cells of each other.
  const seen = new Uint8Array(gw * gh);
  const boxes = [];
  for (let start = 0; start < hot.length; start++) {
    if (!hot[start] || seen[start]) continue;
    const queue = [start];
    seen[start] = 1;
    let [x1, y1, x2, y2] = [1e9, 1e9, -1, -1];
    let total = 0;
    while (queue.length) {
      const c = queue.pop();
      const cx = c % gw;
      const cy = (c / gw) | 0;
      total += counts[c];
      x1 = Math.min(x1, cx); y1 = Math.min(y1, cy); x2 = Math.max(x2, cx); y2 = Math.max(y2, cy);
      for (let dy = -2; dy <= 2; dy++) {
        for (let dx = -2; dx <= 2; dx++) {
          const nx = cx + dx;
          const ny = cy + dy;
          if (nx < 0 || ny < 0 || nx >= gw || ny >= gh) continue;
          const n = ny * gw + nx;
          if (hot[n] && !seen[n]) { seen[n] = 1; queue.push(n); }
        }
      }
    }
    if (total >= minPixels) boxes.push([x1 * cell, y1 * cell, Math.min(w, (x2 + 1) * cell), Math.min(h, (y2 + 1) * cell)]);
  }
  return boxes;
}

// Merges boxes that overlap or sit within `gap` of each other (any units), so one design change
// gets one cloud instead of several fragments.
export function mergeBoxes(boxes, gap) {
  const out = boxes.map((b) => [...b]);
  let merged = true;
  while (merged) {
    merged = false;
    for (let i = 0; i < out.length && !merged; i++) {
      for (let j = i + 1; j < out.length; j++) {
        const a = out[i];
        const b = out[j];
        if (a[0] - gap <= b[2] && b[0] - gap <= a[2] && a[1] - gap <= b[3] && b[1] - gap <= a[3]) {
          out[i] = [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[2], b[2]), Math.max(a[3], b[3])];
          out.splice(j, 1);
          merged = true;
          break;
        }
      }
    }
  }
  return out;
}
