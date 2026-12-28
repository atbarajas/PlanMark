// Turning a text box with its rotate handle, clicked through in the real app (main.js isn't covered
// by tests/index.html). Run with `python3 serve.py` going, then: node tests/ui-turned-text.js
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
    return Array.from(await exportPdf(await d.save(), [{ id: 'tt', type: 'text', page: 0, rect: [200, 500, 360, 530], text: 'Turn me', fontSize: 12, color: '#1c7ed6', width: 1, fill: '#ffffff', fillOpacity: 1, leaders: [] }]));
  });
  await p.goto(URL);
  await p.setInputFiles('#fileInput', { name: 'turn-test.pdf', mimeType: 'application/pdf', buffer: Buffer.from(made) });
  await p.waitForTimeout(3000);
  const later = p.locator('button[value=later]'); // (Recover unsaved work? from an earlier run)
  if (await later.isVisible() || await later.waitFor({ timeout: 3000 }).then(() => true, () => false)) { await later.click(); await p.waitForTimeout(500); }
  await p.evaluate(() => document.activeElement?.blur());
  await p.keyboard.press('v');
  const item = p.locator('g.item.text').first();
  const before = await item.boundingBox();
  await p.mouse.click(before.x + before.width / 2, before.y + before.height / 2); await p.waitForTimeout(300);
  const rot = p.locator('.h.rot');
  check(await rot.count() === 1, 'a selected text box has a rotate handle');
  const h = await rot.boundingBox();
  const c = [before.x + before.width / 2, before.y + before.height / 2];
  // Drag the handle from above the middle round to its right: a quarter turn clockwise (as seen).
  await p.mouse.move(h.x + h.width / 2, h.y + h.height / 2); await p.mouse.down();
  await p.mouse.move(c[0] + 120, c[1], { steps: 8 }); await p.mouse.up();
  await p.waitForTimeout(400);
  const after = await p.locator('g.item.text').first().boundingBox();
  check(after.height > after.width, 'turned a quarter: now taller than wide', JSON.stringify([before, after].map((r) => [Math.round(r.width), Math.round(r.height)])));
  check(await p.locator('polygon.sel-outline').count() === 1, 'its selection outline turns with it');
  check(await p.locator('.h.tb').count() === 0, 'no upright resize handles while turned');
  // Typing in it: the typing box turns too.
  await p.mouse.click(c[0], c[1]); await p.waitForTimeout(400);
  // (Return types in the selected box. Read straight away: in a headless browser the format bar
  // showing refits the page, which puts the typing box away.)
  await p.evaluate(() => { window.__seen = []; new MutationObserver((ms) => ms.forEach((m) => m.addedNodes.forEach((n) => n.classList?.contains('ctext') && window.__seen.push(n.style.transform)))).observe(document.body, { childList: true, subtree: true }); });
  await p.keyboard.press('Enter'); await p.waitForTimeout(200);
  const tf = await p.evaluate(() => (window.__seen.length ? window.__seen[0] || 'no transform' : 'no typing box'));
  check(/rotate\(/.test(tf), 'the typing box is turned too', tf);
  await p.keyboard.press('Escape'); await p.waitForTimeout(300);
  await b.close();
  console.log(failed ? `${failed} failed` : 'all ok');
  process.exit(failed ? 1 : 0);
})();
