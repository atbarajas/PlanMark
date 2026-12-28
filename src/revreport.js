// Revision report: what changed when new revisions were added to a drawing set.
//
// Page 1 lists every sheet that was added or revised (old rev -> new rev, how many areas changed,
// how many markups came along, whether the drawing had moved and was lined up, and the markups that
// sit where the drawing changed, which are the ones to check). Then one page per revised sheet: the
// two revisions overlaid (red = removed, green = added, black = unchanged) with each changed area
// boxed and numbered, and the carried markups to check boxed in blue.
import { PDFDocument, StandardFonts, rgb } from '../vendor/pdf-lib.esm.min.js';
import { sanitizeText } from './fonts.js';
import { mul, renderMapped, composite, changeBoxes, mergeBoxes } from './compare.js';
import { normRect } from './geometry.js';

const M = 36;
const RED = rgb(0.85, 0.15, 0.15);
const BLUE = rgb(0.1, 0.4, 0.85);
const GREY = rgb(0.4, 0.42, 0.45);
const HEAD_BG = rgb(0.93, 0.95, 0.98);
const ZEBRA = rgb(0.975, 0.978, 0.985);

// Finds the changed areas between two revisions, in new-page PDF points. T: old page -> new page.
// Also returns the overlay picture (a canvas) and how PDF points map onto it.
export async function sheetChanges(oldPage, newPage, T, { longSide = 2000 } = {}) {
  const base = newPage.getViewport({ scale: 1 });
  const s = Math.min(3, longSide / Math.max(base.width, base.height));
  const vp = newPage.getViewport({ scale: s });
  const w = Math.ceil(vp.width);
  const h = Math.ceil(vp.height);
  const [a, b] = await Promise.all([renderMapped(newPage, w, h, vp.transform), renderMapped(oldPage, w, h, mul(vp.transform, T))]);
  const pad = 4;
  const rects = mergeBoxes(changeBoxes(a, b).map(([x1, y1, x2, y2]) => {
    const r = normRect(vp.convertToPdfPoint(x1, y1), vp.convertToPdfPoint(x2, y2));
    return [r[0] - pad, r[1] - pad, r[2] + pad, r[3] + pad];
  }), 24).sort((p, q) => q[3] - p[3] || p[0] - q[0]); // top to bottom, then left to right
  const out = document.createElement('canvas');
  composite(out, a, b, 'overlay');
  return { rects, canvas: out, vp };
}

const overlaps = (r, q) => r[0] <= q[2] && q[0] <= r[2] && r[1] <= q[3] && q[1] <= r[3];

// Carried markups that sit on (or within 1/4" of) a changed area. boxOf(it) -> [x1, y1, x2, y2].
export function markupsToCheck(items, rects, boxOf) {
  return items.filter((it) => {
    const b = boxOf(it);
    return b && rects.some((r) => overlaps([b[0] - 18, b[1] - 18, b[2] + 18, b[3] + 18], r));
  });
}

const clean = (t) => sanitizeText(String(t ?? ''));

function fit(font, text, size, width) {
  let t = clean(text);
  if (font.widthOfTextAtSize(t, size) <= width) return t;
  while (t.length > 1 && font.widthOfTextAtSize(`${t}...`, size) > width) t = t.slice(0, -1);
  return `${t}...`;
}

// "moved 1/2" right, 1/4" up" in inches on paper (72 points to the inch).
export function movedText(al) {
  if (!al || !al.how || al.how === 'same') return '';
  const inch = (pt) => {
    const v = Math.abs(pt) / 72;
    if (v < 0.03) return '';
    const q = Math.round(v * 16) / 16;
    const whole = Math.floor(q);
    let num = Math.round((q - whole) * 16);
    let den = 16;
    while (num && num % 2 === 0) { num /= 2; den /= 2; }
    return `${whole || ''}${whole && num ? ' ' : ''}${num ? `${num}/${den}` : ''}${!whole && !num ? '1/16' : ''}"`;
  };
  const parts = [];
  if (inch(al.dx)) parts.push(`${inch(al.dx)} ${al.dx > 0 ? 'right' : 'left'}`);
  if (inch(al.dy)) parts.push(`${inch(al.dy)} ${al.dy > 0 ? 'up' : 'down'}`);
  if (Math.abs(al.scale - 1) >= 0.001) parts.push(`${al.scale > 1 ? 'enlarged' : 'reduced'} ${Math.abs((al.scale - 1) * 100).toFixed(1)}%`);
  return parts.length ? `moved ${parts.join(', ')}` : '';
}

// rows: [{ number, title, oldRev, newRev, isNew, carried, al, rects, check: [names], canvas, vp }]
export async function revisionReportPdf({ setName, date, rows }) {
  const doc = await PDFDocument.create();
  doc.setTitle(`${setName} - Revision report ${date}`);
  doc.setCreator('PlanMark');
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const W = 1224;
  const H = 792;
  const revised = rows.filter((r) => !r.isNew);

  // ---- the list ----
  const cols = [
    { name: 'Sheet', w: 80, get: (r) => r.number },
    { name: 'Title', w: 250, get: (r) => r.title },
    { name: 'Revision', w: 110, get: (r) => (r.isNew ? `New (Rev ${r.newRev || '-'})` : `${r.oldRev || '-'} to ${r.newRev || '-'}`) },
    { name: 'Changed areas', w: 95, get: (r) => (r.isNew ? '' : r.rects ? String(r.rects.length) : 'not checked') },
    { name: 'Markups carried', w: 100, get: (r) => (r.isNew ? '' : String(r.carried ?? 0)) },
    { name: 'Drawing moved', w: 190, get: (r) => (r.isNew ? '' : movedText(r.al) ? `${movedText(r.al)}; lined up` : r.al?.how === null ? 'could not tell' : 'no') },
    { name: 'Markups to check', w: W - 2 * M - 825, get: (r) => (r.check?.length ? r.check.join(', ') : '') },
  ];
  const FS = 9;
  const RH = 18;
  let page;
  let y;
  const header = () => {
    page = doc.addPage([W, H]);
    y = H - M;
    page.drawText(clean(`Revision report - ${setName}`), { x: M, y: y - 16, size: 18, font: bold });
    y -= 34;
    const n = revised.length;
    const k = rows.length - n;
    const lines = [
      `Issue date ${date}. ${n} revised sheet${n === 1 ? '' : 's'}${k ? `, ${k} new sheet${k === 1 ? '' : 's'}` : ''}.`,
      'Changed areas are found by overlaying each new revision on the one before it. Markups to check are carried markups on or next to a change.',
    ];
    for (const t of lines) { page.drawText(clean(t), { x: M, y: y - 10, size: 10, font, color: GREY }); y -= 15; }
    y -= 8;
    page.drawRectangle({ x: M, y: y - RH, width: W - 2 * M, height: RH, color: HEAD_BG });
    let x = M;
    for (const c of cols) { page.drawText(clean(c.name), { x: x + 4, y: y - 12.5, size: FS, font: bold }); x += c.w; }
    y -= RH;
  };
  header();
  rows.forEach((r, i) => {
    // A long "to check" list wraps onto more lines.
    const last = cols[cols.length - 1];
    const words = clean(last.get(r)).split(' ');
    const wrapped = [];
    let line = '';
    for (const wd of words) {
      const next = line ? `${line} ${wd}` : wd;
      if (line && font.widthOfTextAtSize(next, FS) > last.w - 8) { wrapped.push(line); line = wd; } else line = next;
    }
    wrapped.push(line);
    const lines = wrapped.slice(0, 4);
    const rh = Math.max(RH, 6 + lines.length * 11);
    if (y - rh < M) header();
    if (i % 2) page.drawRectangle({ x: M, y: y - rh, width: W - 2 * M, height: rh, color: ZEBRA });
    let x = M;
    cols.forEach((c, ci) => {
      if (ci === cols.length - 1) lines.forEach((t, li) => page.drawText(t, { x: x + 4, y: y - 12.5 - li * 11, size: FS, font, color: BLUE }));
      else page.drawText(fit(ci === 0 ? bold : font, c.get(r), FS, c.w - 8), { x: x + 4, y: y - 12.5, size: FS, font: ci === 0 ? bold : font, color: ci === 3 && r.rects?.length ? RED : rgb(0, 0, 0) });
      x += c.w;
    });
    y -= rh;
  });
  if (!rows.length) page.drawText('Nothing was added.', { x: M, y: y - 14, size: 10, font });

  // ---- one page per revised sheet ----
  for (const r of revised) {
    if (!r.canvas) continue;
    const portrait = r.canvas.height > r.canvas.width;
    const [pw, ph] = portrait ? [H, W] : [W, H];
    const pg = doc.addPage([pw, ph]);
    const top = ph - M;
    pg.drawText(fit(bold, `${r.number}  ${r.title || ''}`, 16, pw - 2 * M), { x: M, y: top - 14, size: 16, font: bold });
    const facts = [`Rev ${r.oldRev || '-'} to Rev ${r.newRev || '-'}`, `${r.rects.length} changed area${r.rects.length === 1 ? '' : 's'}`];
    if (r.carried) facts.push(`${r.carried} markup${r.carried === 1 ? '' : 's'} carried`);
    if (movedText(r.al)) facts.push(`drawing ${movedText(r.al)} (markups lined up)`);
    pg.drawText(fit(font, facts.join('  |  '), 10, pw - 2 * M), { x: M, y: top - 30, size: 10, font, color: GREY });
    let below = top - 40;
    if (r.check?.length) {
      pg.drawText(fit(font, `Check: ${r.check.join(', ')}`, 10, pw - 2 * M), { x: M, y: below - 10, size: 10, font, color: BLUE });
      below -= 16;
    }
    const legendY = M - 4;
    pg.drawText('Red: only in the old revision (removed)   Green: only in the new one (added)   Black: unchanged   Red boxes: changed areas   Blue boxes: markups to check',
      { x: M, y: legendY, size: 8, font, color: GREY });
    // The overlay picture, with the changes and markups to check drawn onto it.
    const c = r.canvas;
    const ctx = c.getContext('2d');
    const toPx = (q) => {
      const [a, b] = r.vp.convertToViewportPoint(q[0], q[1]);
      const [d, e] = r.vp.convertToViewportPoint(q[2], q[3]);
      return [Math.min(a, d), Math.min(b, e), Math.abs(d - a), Math.abs(e - b)];
    };
    const lw = Math.max(2, c.width / 700);
    ctx.lineWidth = lw;
    ctx.font = `bold ${Math.round(lw * 9)}px Helvetica, Arial, sans-serif`;
    for (const q of r.checkBoxes || []) { ctx.strokeStyle = 'rgba(26,102,217,0.9)'; ctx.setLineDash([lw * 3, lw * 2]); ctx.strokeRect(...toPx(q)); }
    ctx.setLineDash([]);
    r.rects.forEach((q, i) => {
      const [x, yy, w, h] = toPx(q);
      ctx.strokeStyle = 'rgba(217,38,38,0.95)';
      ctx.strokeRect(x, yy, w, h);
      const label = String(i + 1);
      const tw = ctx.measureText(label).width + lw * 4;
      ctx.fillStyle = 'rgba(217,38,38,0.95)';
      ctx.fillRect(x, Math.max(0, yy - lw * 11), tw, lw * 11);
      ctx.fillStyle = '#fff';
      ctx.fillText(label, x + lw * 2, Math.max(lw * 9, yy - lw * 2));
    });
    const jpg = await doc.embedJpg(await (await new Promise((res) => c.toBlob(res, 'image/jpeg', 0.82))).arrayBuffer());
    const boxW = pw - 2 * M;
    const boxH = below - 8 - (legendY + 12);
    const k = Math.min(boxW / c.width, boxH / c.height);
    pg.drawRectangle({ x: M + (boxW - c.width * k) / 2 - 0.5, y: legendY + 12 + (boxH - c.height * k) / 2 - 0.5, width: c.width * k + 1, height: c.height * k + 1, borderColor: rgb(0.8, 0.8, 0.82), borderWidth: 0.5 });
    pg.drawImage(jpg, { x: M + (boxW - c.width * k) / 2, y: legendY + 12 + (boxH - c.height * k) / 2, width: c.width * k, height: c.height * k });
  }
  return doc.save();
}
