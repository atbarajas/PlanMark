// Print layout: how the chosen pages go onto sheets of paper, and the print-ready PDF made from it.
//
// Everything is worked out here, in points (1/72 in), so the preview, the printer and "Save as PDF"
// get the same sheets: each output page is exactly the paper size, and the printer prints it at
// 100% with no scaling of its own.
//
// A page's "display" box is the page as you see it (rotation applied, origin bottom-left, y up), at its
// real size: a PDF can say its units are bigger than a point (/UserUnit), which counts here.

import { PDFDocument, PDFName, StandardFonts, rgb, pushGraphicsState, popGraphicsState, concatTransformationMatrix, drawObject, rectangle, clip, endPath, setGraphicsState, setFillingGrayscaleColor, fill } from '../vendor/pdf-lib.esm.min.js';
import { dropUnreachable, pruneResources, pageUnit, shownBox } from './pdfio.js';

export const PAPERS = [ // when the printer can't say which papers it takes (and for Save as PDF)
  { id: 'letter', name: 'Letter (8.5 × 11 in)', w: 612, h: 792 },
  { id: 'legal', name: 'Legal (8.5 × 14 in)', w: 612, h: 1008 },
  { id: 'tabloid', name: 'Tabloid (11 × 17 in)', w: 792, h: 1224 },
  { id: 'archC', name: 'ARCH C (18 × 24 in)', w: 1296, h: 1728 },
  { id: 'ansiC', name: 'ANSI C (17 × 22 in)', w: 1224, h: 1584 },
  { id: 'ansiD', name: 'ANSI D (22 × 34 in)', w: 1584, h: 2448 },
  { id: 'archD', name: 'ARCH D (24 × 36 in)', w: 1728, h: 2592 },
  { id: 'ansiE', name: 'ANSI E (34 × 44 in)', w: 2448, h: 3168 },
  { id: 'archE', name: 'ARCH E (36 × 48 in)', w: 2592, h: 3456 },
  { id: 'a4', name: 'A4 (210 × 297 mm)', w: 595.28, h: 841.89 },
  { id: 'a3', name: 'A3 (297 × 420 mm)', w: 841.89, h: 1190.55 },
  { id: 'a1', name: 'A1 (594 × 841 mm)', w: 1683.78, h: 2383.94 },
  { id: 'a0', name: 'A0 (841 × 1189 mm)', w: 2383.94, h: 3370.39 },
];

// The grid for n pages per sheet: [columns, rows] on a portrait sheet (turned for landscape).
const GRIDS = { 2: [1, 2], 4: [2, 2], 6: [2, 3], 8: [2, 4], 9: [3, 3], 16: [4, 4] };
const NUP_GAP = 7.2; // 0.1 in between pages on a sheet
export const MAX_SHEETS = 2000; // more tiles than this is a typing slip, not a print

// pages: [{ w, h }] display sizes of the pages being printed, in print order.
// o: {
//   paper: { w, h } (either way round), margins: { l, t, r, b } (as the sheet is printed),
//   orient: 'auto' | 'portrait' | 'landscape',
//   mode: 'scale' | 'tile' | 'nup',
//   scale: 'fit' | 'actual' | 'shrink' | 'custom', percent (custom and tile), center (default true),
//   nup: 2 | 4 | 6 | 8 | 9 | 16, nupOrder: 'across' | 'down', overlap (tile, points),
//   region: [x, y, w, h] of the one page to print (Current view), reverse,
// }
// Returns sheets: [{ w, h, places: [{ i, s, x, y, clip: [x, y, w, h] }], label }]: page i's display
// point (u, v) prints at (x + s*u, y + s*v) on the sheet, showing only its clip box.
export function layoutSheets(pages, o) {
  const pw = Math.min(o.paper.w, o.paper.h);
  const ph = Math.max(o.paper.w, o.paper.h);
  const m = { l: 0, t: 0, r: 0, b: 0, ...o.margins };
  const sheetOf = (land) => (land ? { w: ph, h: pw } : { w: pw, h: ph });
  const area = (sh) => ({ x: m.l, y: m.b, w: Math.max(1, sh.w - m.l - m.r), h: Math.max(1, sh.h - m.t - m.b) });
  const pick = (wide) => (o.orient === 'landscape' ? true : o.orient === 'portrait' ? false : wide);
  const box = (i) => (o.region && pages.length === 1 ? o.region : [0, 0, pages[i].w, pages[i].h]);
  const center = o.center !== false;
  const sheets = [];

  if (o.mode === 'nup') {
    const n = GRIDS[o.nup] ? o.nup : 4;
    // Which way round suits these pages better: the one whose cells fit the first page bigger.
    const fitIn = (land) => {
      const sh = sheetOf(land); const a = area(sh);
      const [c, r] = land ? [GRIDS[n][1], GRIDS[n][0]] : GRIDS[n];
      const cw = (a.w - NUP_GAP * (c - 1)) / c; const ch = (a.h - NUP_GAP * (r - 1)) / r;
      const p = pages[0] || { w: 612, h: 792 };
      return { sh, a, c, r, cw, ch, k: Math.min(cw / p.w, ch / p.h) };
    };
    const g = o.orient === 'landscape' ? fitIn(true) : o.orient === 'portrait' ? fitIn(false) : [fitIn(false), fitIn(true)].sort((x, y) => y.k - x.k)[0];
    for (let at = 0; at < pages.length; at += n) {
      const places = [];
      for (let j = 0; j < n && at + j < pages.length; j++) {
        const i = at + j;
        const col = o.nupOrder === 'down' ? Math.floor(j / g.r) : j % g.c;
        const row = o.nupOrder === 'down' ? j % g.r : Math.floor(j / g.c);
        const [bx, by, bw, bh] = box(i);
        const s = Math.min(g.cw / bw, g.ch / bh);
        const cx = g.a.x + col * (g.cw + NUP_GAP) + (g.cw - bw * s) / 2;
        const cy = g.a.y + g.a.h - row * (g.ch + NUP_GAP) - g.ch + (g.ch - bh * s) / 2;
        places.push({ i, s, x: cx - bx * s, y: cy - by * s, clip: [bx, by, bw, bh] });
      }
      sheets.push({ ...g.sh, places, label: '' });
    }
  } else if (o.mode === 'tile') {
    const s = Math.max(0.01, (+o.percent || 100) / 100);
    const count = (land, W, H) => {
      const a = area(sheetOf(land));
      // The overlap is at most half a tile, so each tile always moves on by at least half.
      const ov = Math.min(Math.max(0, +o.overlap || 0), a.w / 2, a.h / 2);
      const step = (len, room) => Math.max(1, Math.ceil((len - ov) / (room - ov)));
      return { land, a, ov, cols: step(W, a.w), rows: step(H, a.h) };
    };
    const plans = pages.map((p, i) => {
      const [, , bw, bh] = box(i);
      const W = bw * s; const H = bh * s;
      return o.orient === 'landscape' ? count(true, W, H) : o.orient === 'portrait' ? count(false, W, H) : [count(false, W, H), count(true, W, H)].sort((x, y) => x.cols * x.rows - y.cols * y.rows)[0];
    });
    // Counted before any are made: a huge % (or tiny margins) would otherwise make millions.
    const total = plans.reduce((t, c) => t + c.cols * c.rows, 0);
    if (total > MAX_SHEETS) { const none = []; none.tooMany = total; return none; }
    pages.forEach((p, i) => {
      const [bx, by, bw, bh] = box(i);
      const W = bw * s; const H = bh * s;
      const c = plans[i];
      const ov = c.ov;
      const sh = sheetOf(c.land);
      for (let r = 0; r < c.rows; r++) {
        for (let k = 0; k < c.cols; k++) {
          const x0 = k * (c.a.w - ov); // from the page's left, at print size
          const top = H - r * (c.a.h - ov); // from the page's bottom, at print size
          const w = Math.min(c.a.w, W - x0);
          const h = Math.min(c.a.h, top);
          if (w <= 0.5 || h <= 0.5) continue;
          // That piece's top-left corner goes to the printable area's top-left corner.
          const x = c.a.x - x0 - bx * s;
          const y = c.a.y + c.a.h - top - by * s;
          sheets.push({ ...sh, places: [{ i, s, x, y, clip: [bx + x0 / s, by + (top - h) / s, w / s, h / s] }], label: `${String.fromCharCode(65 + (r % 26))}${k + 1}`, tile: { row: r, col: k, rows: c.rows, cols: c.cols } });
        }
      }
    });
  } else {
    pages.forEach((p, i) => {
      const [bx, by, bw, bh] = box(i);
      const sh = sheetOf(pick(bw > bh));
      const a = area(sh);
      const fit = Math.min(a.w / bw, a.h / bh);
      const s = o.scale === 'actual' ? 1 : o.scale === 'shrink' ? Math.min(1, fit) : o.scale === 'custom' ? Math.max(0.01, (+o.percent || 100) / 100) : fit;
      const x = center ? a.x + (a.w - bw * s) / 2 : a.x;
      const y = center ? a.y + (a.h - bh * s) / 2 : a.y + a.h - bh * s;
      sheets.push({ ...sh, places: [{ i, s, x: x - bx * s, y: y - by * s, clip: [bx, by, bw, bh] }], label: '' });
    });
  }
  if (o.reverse) sheets.reverse();
  return sheets;
}

// A page's form as drawn in display space: its user-space point (u, v) -> display (x, y), for the
// page's crop box [bx, by, w0, h0], /Rotate r (clockwise) and unit (points per unit, see pageUnit).
export function displayMatrix(r, box, unit = 1) {
  return turnMatrix(r, box).map((v) => v * unit);
}
function turnMatrix(r, [bx, by, w0, h0]) {
  switch (((r % 360) + 360) % 360) {
    case 90: return [0, -1, 1, 0, -by, w0 + bx];
    case 180: return [-1, 0, 0, -1, w0 + bx, h0 + by];
    case 270: return [0, 1, -1, 0, h0 + by, -bx];
    default: return [1, 0, 0, 1, -bx, -by];
  }
}

// What a PDF of printed sheets keeps of the document's own settings: its layers, colors, language and title.
const SHEETS_KEEP = new Set(['Type', 'Pages', 'Version', 'Extensions', 'OCProperties', 'OutputIntents', 'Lang', 'Metadata']);

// The print-ready PDF: one page per sheet, the paper's size. bytes holds the pages being printed,
// in print order (pages[i] is its page i). grayscale: every color printed as its gray.
// labels: a small note in the bottom margin of each sheet ("title · page 3 · tile B2").
//
// The sheets are made inside the same document as the pages (then the pages are taken out), so
// each sheet draws the very same page objects: the drawing's layers keep the shown/hidden settings
// printPdf gave them (/OCProperties), which a new document wouldn't have.
export async function imposePdf(bytes, sheets, { grayscale = false, labels = null } = {}) {
  const out = await PDFDocument.load(bytes, { updateMetadata: false });
  pruneResources(out); // each page's own resources, so a page left out takes its scans with it
  const srcPages = out.getPages();
  const nSrc = srcPages.length;
  const forms = new Map();
  const formOf = async (i) => {
    if (!forms.has(i)) {
      const pg = srcPages[i];
      if (!pg.node.Contents()) { forms.set(i, null); return null; } // a blank page: nothing to draw
      const cb = shownBox(pg);
      // An identity matrix: the form keeps the page's own coordinates and displayMatrix moves it
      // (pdf-lib would otherwise shift it by the crop box's corner too, so it'd move twice).
      const f = await out.embedPage(pg, { left: cb.x, bottom: cb.y, right: cb.x + cb.width, top: cb.y + cb.height }, [1, 0, 0, 1, 0, 0]);
      await f.embed(); // now, while the page is still in the document (its inherited resources)
      forms.set(i, { f, M: displayMatrix(pg.getRotation().angle || 0, [cb.x, cb.y, cb.width, cb.height], pageUnit(pg)) });
    }
    return forms.get(i);
  };
  for (const sh of sheets) for (const p of sh.places) await formOf(p.i);
  // Labels in the standard font: letters it hasn't got (道, emoji…) print as "?".
  const font = labels ? await out.embedFont(StandardFonts.Helvetica) : null;
  const ok = new Map();
  const writable = (t) => [...String(t)].map((ch) => {
    if (!ok.has(ch)) { try { font.encodeText(ch); ok.set(ch, true); } catch { ok.set(ch, false); } }
    return ok.get(ch) ? ch : '?';
  }).join('');
  for (const [n, sh] of sheets.entries()) {
    const page = out.addPage([sh.w, sh.h]);
    for (const p of sh.places) {
      const form = forms.get(p.i);
      if (!form) continue;
      const { f, M } = form;
      const name = page.node.newXObject('Pg', f.ref);
      const [cx, cy, cw, ch] = p.clip;
      const [a, b, c, d, e, g] = M;
      page.pushOperators(
        pushGraphicsState(),
        rectangle(p.x + cx * p.s, p.y + cy * p.s, cw * p.s, ch * p.s), clip(), endPath(),
        concatTransformationMatrix(p.s * a, p.s * b, p.s * c, p.s * d, p.s * e + p.x, p.s * g + p.y),
        drawObject(name),
        popGraphicsState(),
      );
    }
    if (grayscale) {
      // A white sheet over everything in the Saturation blend mode keeps each color's lightness and
      // drops its color: what's under it prints as gray, and white paper stays white.
      const gs = page.node.newExtGState('GS', out.context.obj({ Type: 'ExtGState', BM: 'Saturation' }));
      page.pushOperators(pushGraphicsState(), setGraphicsState(gs), setFillingGrayscaleColor(1), rectangle(0, 0, sh.w, sh.h), fill(), popGraphicsState());
    }
    const text = labels?.(sh, n);
    if (text && font) page.drawText(writable(text), { x: 18, y: 6, size: 6, font, color: rgb(0.35, 0.35, 0.35) });
  }
  // The original pages out. The document keeps only what drawing the sheets needs: what pointed at the
  // pages (bookmarks, links, the form) goes, and so does every list kept for the whole PDF.
  for (let k = 0; k < nSrc; k++) out.removePage(0);
  for (const [key] of out.catalog.entries()) if (!SHEETS_KEEP.has(key.decodeText())) out.catalog.delete(key);
  // And everything only those pages used, so the saved sheets hold nothing but what they show.
  dropUnreachable(out);
  return out.save();
}
