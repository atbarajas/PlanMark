// Format Painter and what a line's ends are filled with, clicked through in the real app: a usual arrow
// painted onto a hollow one fills it, and a hollow or yellow one is painted as it is. A rectangle's look
// leaves an arrow's fill alone.
// Run with `python3 serve.py` going, then: node tests/ui-painter-ends.js. Exits 1 on a failure.
const { chromium } = require('playwright');

const URL = 'http://127.0.0.1:8765/index.html';
let failed = 0;
const check = (ok, name, info) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${info ? ` (${info})` : ''}`); if (!ok) failed++; };

(async () => {
  const b = await chromium.launch();
  const p = await b.newPage({ viewport: { width: 1400, height: 900 } });
  p.on('pageerror', (e) => { console.log('page error:', e.message); failed++; });
  await p.goto('http://127.0.0.1:8765/tests/icons.html').catch(() => {});
  await p.waitForLoadState('networkidle').catch(() => {});
  const made = await p.evaluate(async () => {
    const { exportPdf } = await import('/src/pdfio.js'); const { initFonts } = await import('/src/fonts.js'); await initFonts();
    const { PDFDocument } = await import('/vendor/pdf-lib.esm.min.js');
    const d = await PDFDocument.create(); d.addPage([612, 792]);
    const arrow = (id, y, more) => ({ id, type: 'arrow', page: 0, color: '#1971c2', width: 2, pts: [[100, y], [400, y]], ...more });
    return Array.from(await exportPdf(await d.save(), [
      arrow('usual', 700), arrow('hollow', 660, { endFill: 'none' }), arrow('yellow', 620, { endFill: '#ffff00' }), arrow('other', 580, { endFill: 'none' }),
      { id: 're', type: 'rect', page: 0, color: '#1971c2', width: 1, rect: [100, 450, 400, 520] },
    ]));
  });
  await p.goto(URL);
  await p.setInputFiles('#fileInput', { name: 'painter-ends.pdf', mimeType: 'application/pdf', buffer: Buffer.from(made) });
  await p.waitForTimeout(3000);
  const later = p.locator('button[value=later]');
  if (await later.isVisible() || await later.waitFor({ timeout: 3000 }).then(() => true, () => false)) { await later.click(); await p.waitForTimeout(500); }
  await p.evaluate(() => document.activeElement?.blur());
  await p.keyboard.press('v');
  const fillOf = (id) => p.evaluate((i) => window.planmark.state.items.find((x) => x.id === i)?.endFill, id);
  const boxes = await p.evaluate(() => { const o = {}; for (const g of document.querySelectorAll('g.item')) { const r = g.getBoundingClientRect(); o[g.dataset.id] = [r.x, r.y, r.width, r.height]; } return o; });
  // (on an arrow's line, away from its head; on a rectangle's left side)
  const at = (id) => { const [x, y, w, h] = boxes[id]; return id === 're' ? [x + 1, y + h / 2] : [x + w / 3, y + h / 2]; };
  const mod = process.platform === 'darwin' ? 'Meta' : 'Control';
  const paint = async (from, to) => {
    await p.mouse.click(...at(from)); await p.waitForTimeout(300);
    await p.keyboard.press(`${mod}+Shift+c`); await p.waitForTimeout(200);
    check(await p.evaluate(() => document.querySelector('#viewer').classList.contains('painting')), `Format Painter on, from ${from}`);
    await p.mouse.click(...at(to)); await p.waitForTimeout(300);
    await p.keyboard.press('Escape'); await p.keyboard.press('Escape'); await p.waitForTimeout(200);
  };
  await paint('re', 'hollow');
  check(await fillOf('hollow') === 'none', 'a rectangle\'s look leaves a hollow arrow hollow', await fillOf('hollow'));
  await paint('usual', 'hollow');
  check(await fillOf('hollow') === undefined, 'a usual arrow painted onto a hollow one: filled', String(await fillOf('hollow')));
  await paint('yellow', 'usual');
  check(await fillOf('usual') === '#ffff00', 'a yellow one painted onto a usual one: yellow', String(await fillOf('usual')));
  await paint('other', 'yellow');
  check(await fillOf('yellow') === 'none', 'a hollow one painted onto a yellow one: hollow', String(await fillOf('yellow')));
  await b.close();
  console.log(failed ? `${failed} failed` : 'all ok');
  process.exit(failed ? 1 : 0);
})();
