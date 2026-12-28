// A letter from review comments, as a PDF: an RFI, a plan check comment letter or a punch list.
// A header block (to, from, project, date, subject), an opening paragraph, then the comments
// numbered, each with its sheet and (optionally) status, who it's assigned to and the replies,
// then a closing. US Letter, portrait, with page numbers.
//
// letterPdf({ kind, project, to, from, date, subject, intro, closing, items: [{ sheet, subject,
//   text, status, assigned, due, replies: [{ author, text }] }], details })

import { PDFDocument, StandardFonts, rgb } from '../vendor/pdf-lib.esm.min.js';
import { sanitizeText } from './fonts.js';
import { wrap } from './summary.js';

export const LETTER_KINDS = {
  rfi: { title: 'Request for Information', intro: 'Please review the following questions and provide a response or clarification.', closing: 'Please respond at your earliest convenience. Thank you.' },
  comments: { title: 'Plan Check Comments', intro: 'We have reviewed the plans and have the following comments. Please address each comment and resubmit.', closing: 'Please call if you have any questions about these comments.' },
  punch: { title: 'Punch List', intro: 'The following items were noted and need to be completed or corrected.', closing: 'Please notify us when these items are complete.' },
};

const W = 612; const H = 792; const M = 54;
const INK = rgb(0.11, 0.14, 0.17);
const MUTED = rgb(0.42, 0.45, 0.5);
const LINE = rgb(0.8, 0.83, 0.87);

export async function letterPdf({ kind = 'rfi', project = '', to = '', from = '', date = '', subject = '', intro, closing, items = [], details = true }) {
  const k = LETTER_KINDS[kind] || LETTER_KINDS.rfi;
  const doc = await PDFDocument.create();
  doc.setTitle(sanitizeText(`${k.title}${project ? ` - ${project}` : ''}`));
  const f = await doc.embedFont(StandardFonts.Helvetica);
  const fb = await doc.embedFont(StandardFonts.HelveticaBold);
  let page; let y;
  const newPage = () => { page = doc.addPage([W, H]); y = H - M; };
  const need = (h) => { if (y - h < M + 24) newPage(); };
  const text = (s, x, size, font = f, color = INK) => page.drawText(sanitizeText(String(s)), { x, y, size, font, color });
  const para = (s, size = 10.5, font = f, indent = 0, color = INK, lh = 14) => {
    for (const line of wrap(font, s, size, W - 2 * M - indent)) { need(lh); y -= lh; text(line, M + indent, size, font, color); }
  };
  newPage();
  y -= 6; text(k.title, M, 20, fb); y -= 10;
  page.drawLine({ start: { x: M, y: y - 4 }, end: { x: W - M, y: y - 4 }, thickness: 1, color: LINE });
  y -= 12;
  for (const [label, val] of [['Project', project], ['To', to], ['From', from], ['Date', date], ['Subject', subject]]) {
    if (!val) continue;
    const lines = wrap(f, val, 10.5, W - 2 * M - 70);
    lines.forEach((line, i) => { need(15); y -= 15; if (!i) text(`${label}:`, M, 10.5, fb, MUTED); text(line, M + 70, 10.5); });
  }
  y -= 14;
  para(intro ?? k.intro);
  y -= 6;
  items.forEach((it, i) => {
    need(40);
    y -= 12;
    const sheet = it.sheet ? (/^(sheet|page|pg\.?|p\.)\s*/i.test(it.sheet) ? it.sheet.replace(/^p\.\s*/i, 'Page ') : `Sheet ${it.sheet}`) : '';
    const head = `${i + 1}.  ${sheet}${it.subject ? `${it.sheet ? ' · ' : ''}${it.subject}` : ''}`;
    para(head, 10.5, fb);
    para(it.text || '(no text)', 10.5, f, 18);
    if (details) {
      const meta = [it.status && `Status: ${it.status}`, it.assigned && `Assigned to: ${it.assigned}`, it.due && `Due: ${it.due}`].filter(Boolean).join('  ·  ');
      if (meta) para(meta, 9, f, 18, MUTED, 12);
      for (const r of it.replies || []) para(`${r.author ? `${r.author}: ` : ''}${r.text}`, 9.5, f, 30, MUTED, 12.5);
    }
  });
  y -= 16;
  para(closing ?? k.closing);
  if (from) { y -= 18; para(from); }
  const pages = doc.getPages();
  pages.forEach((p, i) => p.drawText(`${k.title}${project ? ` · ${sanitizeText(project)}` : ''}   Page ${i + 1} of ${pages.length}`, { x: M, y: M / 2, size: 8, font: f, color: MUTED }));
  return doc.save();
}
