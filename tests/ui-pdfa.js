// Save As › "PDF/A archive copy", clicked through in the real app: a rectangle is drawn, the copy is
// saved, and it comes out flattened and marked PDF/A-2b. Run with `python3 serve.py` going, then:
// node tests/ui-pdfa.js [folder to keep the saved copy in]. Exits 1 on a failure.
// (To check the copy with veraPDF: verapdf -f 2b "<folder>/sample-plan (PDF-A).pdf".)
const { chromium } = require('playwright');
const path = require('path');
const fs = require('fs');

const URL = 'http://127.0.0.1:8765/index.html';
const PDF = path.join(__dirname, '..', 'samples', 'sample-plan.pdf');
let failed = 0;
const check = (ok, name, info) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${info ? ` (${info})` : ''}`); if (!ok) failed++; };

(async () => {
  const b = await chromium.launch();
  const p = await b.newPage({ viewport: { width: 1400, height: 900 } });
  p.on('pageerror', (e) => { console.log('page error:', e.message); failed++; });
  p.on('dialog', async (d) => { console.log('alert:', d.message()); await d.dismiss(); });
  await p.addInitScript(() => localStorage.setItem('planmark.styleBar', JSON.stringify('top')));
  await p.goto(URL);
  await p.setInputFiles('#fileInput', PDF);
  await p.waitForTimeout(3000);
  const later = p.locator('button[value=later]');
  if (await later.isVisible()) { await later.click(); await p.waitForTimeout(500); }
  await p.evaluate(() => document.activeElement?.blur());
  const box = await p.locator('#viewer').boundingBox();
  await p.keyboard.press('r');
  await p.mouse.move(box.x + 300, box.y + 200); await p.mouse.down();
  await p.mouse.move(box.x + 420, box.y + 280, { steps: 5 }); await p.mouse.up();
  await p.waitForTimeout(300);
  await p.keyboard.press('Escape');

  await p.evaluate(() => { window.__saved = null; window.__exportSink = (bytes, name) => { window.__saved = { name, bytes: Array.from(bytes) }; }; });
  await p.evaluate(() => { planmarkHost.command('saveAs'); });
  await p.waitForSelector('#saveAsDlg[open]');
  await p.selectOption('#saFormat', 'pdfa');
  const shown = await p.evaluate(() => ({ hint: document.querySelector('#saHint').textContent, pages: !document.querySelector('#saPageOpts').hidden, markups: !document.querySelector('#saMarkRow').hidden, dpi: !document.querySelector('#saDpiRow').hidden }));
  check(/PDF\/A-2b/.test(shown.hint), 'the hint says what a PDF/A copy is', shown.hint.slice(0, 60));
  check(shown.pages && shown.markups && !shown.dpi, 'pages and markups can be picked; no image resolution', JSON.stringify(shown));
  await p.click('#saOk');
  await p.waitForFunction(() => window.__saved, null, { timeout: 60000 });
  const saved = await p.evaluate(() => window.__saved);
  check(saved.name === 'sample-plan (PDF-A).pdf', 'saved under a "(PDF-A)" name', saved.name);
  const bytes = Buffer.from(saved.bytes);
  const text = bytes.toString('latin1');
  check(text.startsWith('%PDF-1.7'), 'a PDF 1.7 file');
  check(text.includes('<pdfaid:part>2</pdfaid:part>') && text.includes('<pdfaid:conformance>B</pdfaid:conformance>'), 'marked PDF/A-2b');
  check(text.includes('/GTS_PDFA1'), 'with its output intent');
  check(!/\/Subtype\s*\/Square/.test(text), 'the rectangle is drawn in, not a markup');
  const keep = process.argv[2];
  if (keep) { fs.writeFileSync(path.join(keep, saved.name), bytes); console.log('kept', path.join(keep, saved.name)); }
  await b.close();
  process.exit(failed ? 1 : 0);
})();
