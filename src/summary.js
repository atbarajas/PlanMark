// Markup summary report as a PDF: a title block, then a table of markups (optionally grouped, with
// subtotals and a grand total, and a snapshot of each markup), repeated headers and page numbers.
//
// sections: [{ title, rows: [{ cells: { key: text }, snapshot?: { png, w, h } }], subtotal?: { key: text } }]
// columns:  [{ key, name, align: 'left' | 'right' }]

import { PDFDocument, StandardFonts, rgb } from '../vendor/pdf-lib.esm.min.js';
import { sanitizeText } from './fonts.js';

const PAGE = [792, 612]; // US Letter, landscape
const M = 36;
const FS = 8.5;
const LH = 10.5;
const PADX = 4;
const SNAP_W = 96;
const SNAP_H = 64;
const INK = rgb(0.11, 0.14, 0.17);
const MUTED = rgb(0.42, 0.45, 0.5);
const LINE = rgb(0.85, 0.87, 0.9);
const HEAD_BG = rgb(0.93, 0.95, 0.98);
const GROUP_BG = rgb(0.9, 0.93, 0.99);
const ZEBRA = rgb(0.975, 0.978, 0.985);

// Breaks text into lines that fit `width` (long words are split).
export function wrap(font, text, size, width) {
  const out = [];
  for (const para of sanitizeText(String(text ?? '')).split('\n')) {
    let line = '';
    for (const word of para.split(/\s+/).filter(Boolean)) {
      let w = word;
      while (font.widthOfTextAtSize(w, size) > width && w.length > 1) { // split a too-long word
        let n = w.length - 1;
        while (n > 1 && font.widthOfTextAtSize(w.slice(0, n), size) > width) n--;
        if (line) { out.push(line); line = ''; }
        out.push(w.slice(0, n));
        w = w.slice(n);
      }
      const next = line ? `${line} ${w}` : w;
      if (font.widthOfTextAtSize(next, size) > width && line) { out.push(line); line = w; } else line = next;
    }
    out.push(line);
  }
  return out.length ? out : [''];
}

export async function summaryPdf({ title, subtitle = [], columns, sections, grand, snapshots = false }) {
  const doc = await PDFDocument.create();
  doc.setTitle(title);
  doc.setCreator('PlanMark');
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const tableW = PAGE[0] - 2 * M - (snapshots ? SNAP_W + PADX * 2 : 0);

  // Column widths: natural width of the header and cells, capped, then scaled to the page.
  const natural = columns.map((c) => {
    let w = bold.widthOfTextAtSize(sanitizeText(c.name), FS) + PADX * 2;
    for (const s of sections) {
      for (const r of [...s.rows.map((x) => x.cells), s.subtotal, grand].filter(Boolean)) {
        const t = sanitizeText(String(r[c.key] ?? ''));
        w = Math.max(w, Math.min(230, font.widthOfTextAtSize(t, FS) + PADX * 2));
      }
    }
    return Math.max(36, w);
  });
  const sum = natural.reduce((a, b) => a + b, 0);
  const widths = natural.map((w) => (w * tableW) / sum);
  const x0 = M + (snapshots ? SNAP_W + PADX * 2 : 0);
  const colX = widths.map((_, i) => x0 + widths.slice(0, i).reduce((a, b) => a + b, 0));

  const pages = [];
  let page;
  let y;
  const newPage = (first) => {
    page = doc.addPage(PAGE);
    pages.push(page);
    y = PAGE[1] - M;
    if (first) {
      page.drawText(sanitizeText(title), { x: M, y: y - 16, size: 16, font: bold, color: INK });
      y -= 24;
      for (const line of subtitle) {
        page.drawText(sanitizeText(line), { x: M, y: y - 9, size: 9, font, color: MUTED });
        y -= 12;
      }
      y -= 8;
    }
    header();
  };
  const header = () => {
    const h = LH + 8;
    page.drawRectangle({ x: M, y: y - h, width: PAGE[0] - 2 * M, height: h, color: HEAD_BG });
    if (snapshots) page.drawText('Snapshot', { x: M + PADX, y: y - h + 6, size: FS, font: bold, color: INK });
    columns.forEach((c, i) => {
      const t = wrap(bold, c.name, FS, widths[i] - PADX * 2)[0];
      const tx = c.align === 'right' ? colX[i] + widths[i] - PADX - bold.widthOfTextAtSize(t, FS) : colX[i] + PADX;
      page.drawText(t, { x: tx, y: y - h + 6, size: FS, font: bold, color: INK });
    });
    y -= h;
  };
  const ensure = (h) => { if (y - h < M + 18) newPage(false); };

  // One table row; `kind` is 'row', 'group', 'subtotal' or 'grand'.
  let zebra = false;
  const row = async (cells, kind, snap) => {
    const f = kind === 'row' ? font : bold;
    const lines = columns.map((c, i) => wrap(f, cells[c.key] ?? '', FS, widths[i] - PADX * 2));
    const textH = Math.max(...lines.map((l) => l.length)) * LH;
    const h = Math.max(textH, snap ? SNAP_H : 0) + 8;
    ensure(h);
    const bg = kind === 'subtotal' || kind === 'grand' ? HEAD_BG : kind === 'row' && zebra ? ZEBRA : null;
    if (bg) page.drawRectangle({ x: M, y: y - h, width: PAGE[0] - 2 * M, height: h, color: bg });
    page.drawLine({ start: { x: M, y: y - h }, end: { x: PAGE[0] - M, y: y - h }, thickness: 0.5, color: LINE });
    if (snap) {
      const img = await doc.embedPng(snap.png);
      const s = Math.min(SNAP_W / snap.w, SNAP_H / snap.h);
      page.drawImage(img, { x: M + PADX + (SNAP_W - snap.w * s) / 2, y: y - 4 - SNAP_H + (SNAP_H - snap.h * s) / 2, width: snap.w * s, height: snap.h * s });
      page.drawRectangle({ x: M + PADX, y: y - 4 - SNAP_H, width: SNAP_W, height: SNAP_H, borderColor: LINE, borderWidth: 0.5 });
    }
    columns.forEach((c, i) => {
      lines[i].forEach((t, k) => {
        const tx = c.align === 'right' ? colX[i] + widths[i] - PADX - f.widthOfTextAtSize(t, FS) : colX[i] + PADX;
        page.drawText(t, { x: tx, y: y - 4 - FS - k * LH + 1, size: FS, font: f, color: INK });
      });
    });
    y -= h;
    if (kind === 'row') zebra = !zebra;
  };

  newPage(true);
  for (const s of sections) {
    if (s.title) {
      const h = LH + 10;
      ensure(h + LH + 10); // keep a group title with its first row
      page.drawRectangle({ x: M, y: y - h, width: PAGE[0] - 2 * M, height: h, color: GROUP_BG });
      page.drawText(sanitizeText(`${s.title}  (${s.rows.length})`), { x: M + PADX, y: y - h + 7, size: 9.5, font: bold, color: INK });
      y -= h;
      zebra = false;
    }
    for (const r of s.rows) await row(r.cells, 'row', snapshots ? r.snapshot : null);
    if (s.subtotal) await row(s.subtotal, 'subtotal');
  }
  if (grand) await row(grand, 'grand');
  if (!sections.some((s) => s.rows.length)) page.drawText('No markups to report.', { x: M, y: y - 20, size: 10, font, color: MUTED });

  pages.forEach((p, i) => {
    const t = sanitizeText(`${title}  ·  page ${i + 1} of ${pages.length}`);
    p.drawText(t, { x: PAGE[0] - M - font.widthOfTextAtSize(t, 8), y: M - 14, size: 8, font, color: MUTED });
  });
  return doc.save();
}
