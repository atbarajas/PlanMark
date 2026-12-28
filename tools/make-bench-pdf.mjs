#!/usr/bin/env node
// Makes made-up PDFs for tools/view-bench.js (nobody's real drawings, so they can be shared and kept):
//
//   node tools/make-bench-pdf.mjs bench/plans-200.pdf 200          200 ARCH D sheets of dense linework
//   node tools/make-bench-pdf.mjs bench/spec-1500.pdf 1500 --spec  a 1,500-page letter-size spec book
//
// Plan sheets: 1,500 random lines (add a third number for more or fewer) and 60 small labels each.
// The bench/ folder is left out of git.
import { PDFDocument, rgb, StandardFonts } from '../vendor/pdf-lib.esm.min.js';
import fs from 'fs';

const args = process.argv.slice(2);
const spec = args.includes('--spec');
const [out, nPages = '200', nLines = '1500'] = args.filter((a) => a !== '--spec');
if (!out) { console.error('Usage: node tools/make-bench-pdf.mjs out.pdf [pages] [lines] [--spec]'); process.exit(2); }
const doc = await PDFDocument.create();
const font = await doc.embedFont(spec ? StandardFonts.TimesRoman : StandardFonts.Helvetica);
let seed = 7;
const r = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
for (let p = 0; p < +nPages; p++) {
  if (spec) {
    const pg = doc.addPage([612, 792]);
    for (let l = 0; l < 45; l++) pg.drawText(`SECTION 33 ${p} - ${l} The Contractor shall furnish all labor, materials and equipment.`, { x: 54, y: 740 - l * 15, size: 9, font });
    continue;
  }
  const pg = doc.addPage([2592, 1728]);
  for (let i = 0; i < +nLines; i++) {
    const x = r() * 2592;
    const y = r() * 1728;
    pg.drawLine({ start: { x, y }, end: { x: x + (r() - 0.5) * 300, y: y + (r() - 0.5) * 300 }, thickness: 0.3 + r(), color: rgb(0, 0, 0) });
  }
  for (let i = 0; i < 60; i++) pg.drawText(`STA ${p}+${i} WATER VALVE`, { x: r() * 2400, y: r() * 1700, size: 6, font });
  pg.drawText(`SHEET C-${p + 1}`, { x: 2300, y: 60, size: 24, font });
}
fs.mkdirSync(new URL('.', `file://${process.cwd()}/${out}`).pathname, { recursive: true });
fs.writeFileSync(out, await doc.save());
console.log(`${out}: ${nPages} ${spec ? 'spec' : 'plan'} pages`);
