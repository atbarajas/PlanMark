// A text box's Font (Helvetica, Times, Courier), clicked through in the real app: the Style bar and
// the Details panel. Run with `python3 serve.py` going, then: node tests/ui-text-font.js
// (needs Playwright: NODE_PATH=$(npm root -g) if it's installed globally). Exits 1 on a failure.
const { chromium } = require('playwright');

const URL = 'http://127.0.0.1:8765/index.html';
let failed = 0;
const check = (ok, name, info) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${info ? ` (${info})` : ''}`); if (!ok) failed++; };

(async () => {
  const b = await chromium.launch();
  const p = await b.newPage({ viewport: { width: 1400, height: 900 } });
  p.on('pageerror', (e) => { console.log('page error:', e.message); failed++; });
  await p.addInitScript(() => localStorage.setItem('planmark.styleBar', JSON.stringify('top')));
  // A sheet with one upright text box on it (made by PlanMark's own saving code).
  await p.goto('http://127.0.0.1:8765/tests/icons.html').catch(() => {});
  const made = await p.evaluate(async () => {
    const { exportPdf } = await import('/src/pdfio.js'); const { initFonts } = await import('/src/fonts.js'); await initFonts();
    const { PDFDocument } = await import('/vendor/pdf-lib.esm.min.js');
    const d = await PDFDocument.create(); d.addPage([612, 792]);
    return Array.from(await exportPdf(await d.save(), [{ id: 'tt', type: 'text', page: 0, rect: [200, 500, 360, 530], text: 'Font check words', fontSize: 12, color: '#1c7ed6', width: 1, fill: '#ffffff', fillOpacity: 1, leaders: [] }]));
  });
  await p.goto(URL);
  await p.setInputFiles('#fileInput', { name: 'font-test.pdf', mimeType: 'application/pdf', buffer: Buffer.from(made) });
  await p.waitForTimeout(3000);
  const later = p.locator('button[value=later]'); // (Recover unsaved work? from an earlier run)
  if (await later.isVisible() || await later.waitFor({ timeout: 3000 }).then(() => true, () => false)) { await later.click(); await p.waitForTimeout(500); }
  await p.evaluate(() => document.activeElement?.blur());
  await p.keyboard.press('v');
  const item = p.locator('g.item.text').first();
  const box = await item.boundingBox();
  await p.mouse.click(box.x + box.width / 2, box.y + box.height / 2); await p.waitForTimeout(400);
  const face = p.locator('#sFace');
  check(await face.isVisible(), 'the Style bar shows a Font choice for a text box');
  check(await face.inputValue() === 'helv', 'it starts on Helvetica');
  check((await face.locator('option').allTextContents()).join(',') === 'Helvetica,Times,Courier', 'Helvetica, Times and Courier');
  await face.selectOption('times'); await p.waitForTimeout(400);
  const fam = await p.evaluate(() => document.querySelector('g.item.text text')?.getAttribute('style') || '');
  check(/Times/.test(fam), 'the text is drawn in Times', fam);
  check(await p.locator('#apFont').count() === 1, 'the Details panel has a Font row too');
  check(await p.locator('#apFont').inputValue() === 'times', 'showing Times');
  await p.locator('#apFont').selectOption('cour', { force: true }); await p.waitForTimeout(400);
  const fam2 = await p.evaluate(() => document.querySelector('g.item.text text')?.getAttribute('style') || '');
  check(/Courier/.test(fam2), 'Courier picked in Details', fam2);
  check(await face.inputValue() === 'cour', 'the Style bar follows');
  await p.locator('#apFont').selectOption('helv', { force: true }); await p.waitForTimeout(400);
  const fam3 = await p.evaluate(() => document.querySelector('g.item.text text')?.getAttribute('style') || '');
  check(!/Times|Courier/.test(fam3), 'and back to Helvetica', fam3);
  // Installed fonts (a stand-in for the Mac's list: the bundled Tinos, served as an installed family).
  check(await face.locator('optgroup').count() === 1, 'no host here: only the standard fonts');
  await face.selectOption('times'); await p.waitForTimeout(400);
  const fontB64 = require('fs').readFileSync(require('path').join(__dirname, '../vendor/fonts/tinos-regular.ttf')).toString('base64');
  const q = await b.newPage({ viewport: { width: 1400, height: 900 } });
  q.on('pageerror', (e) => { console.log('page error:', e.message); failed++; });
  await q.addInitScript((b64) => {
    localStorage.setItem('planmark.styleBar', JSON.stringify('top'));
    window.planmarkWinHost = { postMessage: async (m) => (m.cmd === 'fonts' ? [{ family: 'Tinos', style: 'Regular', ps: 'Tinos-Regular' }, { family: 'Zed Sans', style: 'Bold', ps: 'ZedSans-Bold' }] : m.cmd === 'fontData' ? b64 : undefined) };
  }, fontB64);
  await q.goto(URL);
  await q.setInputFiles('#fileInput', { name: 'font-test2.pdf', mimeType: 'application/pdf', buffer: Buffer.from(made) });
  await q.waitForTimeout(3000);
  const later2 = q.locator('button[value=later]');
  if (await later2.isVisible().catch(() => false)) { await later2.click(); await q.waitForTimeout(500); }
  await q.evaluate(() => document.activeElement?.blur());
  await q.keyboard.press('v');
  const box2 = await q.locator('g.item.text').first().boundingBox();
  await q.mouse.click(box2.x + box2.width / 2, box2.y + box2.height / 2); await q.waitForTimeout(400);
  const face2 = q.locator('#sFace');
  const names = await face2.locator('option').allTextContents();
  check(names.includes('Tinos') && names.includes('Zed Sans'), 'installed families listed after the standard ones', names.join(','));
  await face2.selectOption('fam:Tinos'); await q.waitForTimeout(500);
  // Once the font's file is read, the screen draws that very file (as the PDF gets it).
  await q.waitForFunction(() => /PMFace-Tinos-Regular/.test(document.querySelector('g.item.text text')?.getAttribute('style') || ''), null, { timeout: 5000 }).catch(() => {});
  const fam4 = await q.evaluate(() => document.querySelector('g.item.text text')?.getAttribute('style') || '');
  check(/PMFace-Tinos-Regular/.test(fam4), 'drawn in the installed font\'s own file', fam4);
  check(await q.evaluate(() => [...document.fonts].some((f) => f.family.replace(/"/g, '') === 'PMFace-Tinos-Regular' && f.status === 'loaded')), 'that file is loaded as a page font');
  check(await q.locator('#apFont').inputValue() === 'fam:Tinos', 'Details shows it too');
  if (process.env.SHOT) { await face2.click(); await q.waitForTimeout(300); await q.screenshot({ path: process.env.SHOT }); await q.keyboard.press('Escape'); }
  // A file saved where Tinos is installed, opened on a computer without it: the box shows its own
  // saved drawing (a picture of it), until its words are changed.
  const r = await b.newPage({ viewport: { width: 1400, height: 900 } });
  r.on('pageerror', (e) => { console.log('page error:', e.message); failed++; });
  await r.addInitScript(() => localStorage.setItem('planmark.styleBar', JSON.stringify('top')));
  await r.goto('http://127.0.0.1:8765/tests/icons.html').catch(() => {});
  const madeT = await r.evaluate(async () => {
    const { exportPdf } = await import('/src/pdfio.js'); const fonts = await import('/src/fonts.js'); await fonts.initFonts();
    const { PDFDocument } = await import('/vendor/pdf-lib.esm.min.js');
    await fonts.useInstalledFonts([{ family: 'Tinos', style: 'Regular', ps: 'Tinos-Regular' }], async () => new Uint8Array(await (await fetch('/vendor/fonts/tinos-regular.ttf')).arrayBuffer()));
    const d = await PDFDocument.create(); d.addPage([612, 792]);
    return Array.from(await exportPdf(await d.save(), [{ id: 'kt', type: 'text', page: 0, rect: [200, 500, 360, 530], text: 'Saved in Tinos', fontSize: 12, color: '#1c7ed6', width: 1, fill: '#ffffff', fillOpacity: 1, leaders: [], font: 'fam:Tinos' }]));
  });
  await r.goto(URL);
  await r.setInputFiles('#fileInput', { name: 'kept-test.pdf', mimeType: 'application/pdf', buffer: Buffer.from(madeT) });
  await r.waitForTimeout(3000);
  const later3 = r.locator('button[value=later]');
  if (await later3.isVisible() || await later3.waitFor({ timeout: 3000 }).then(() => true, () => false)) { await later3.click(); await r.waitForTimeout(500); }
  await r.waitForTimeout(1500);
  const shown = await r.evaluate(() => { const g = document.querySelector('g.item.text'); return { img: !!g?.querySelector('image'), text: g?.querySelector('text')?.textContent || '' }; });
  check(shown.img && !shown.text, 'a box whose font isn\'t here shows its saved drawing', JSON.stringify(shown));
  await r.evaluate(() => document.activeElement?.blur());
  await r.keyboard.press('v');
  const kbox = await r.locator('g.item.text').first().boundingBox();
  await r.mouse.click(kbox.x + kbox.width / 2, kbox.y + kbox.height / 2); await r.waitForTimeout(400);
  check(/Tinos \(not on this computer\)/.test((await r.locator('#sFace option:checked').textContent()) || ''), 'the Font list says it isn\'t on this computer');
  await r.locator('#sFace').selectOption('times'); await r.waitForTimeout(500);
  const after = await r.evaluate(() => { const g = document.querySelector('g.item.text'); return { img: !!g?.querySelector('image'), text: g?.querySelector('text')?.textContent || '', style: g?.querySelector('text')?.getAttribute('style') || '' }; });
  check(!after.img && /Saved in Tinos/.test(after.text) && /Times/.test(after.style), 'changed (Times picked): redrawn, as it will be saved', JSON.stringify(after));
  await b.close();
  console.log(failed ? `${failed} failed` : 'all ok');
  process.exit(failed ? 1 : 0);
})();
