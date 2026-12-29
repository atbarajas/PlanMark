// Which PlanMark markups a redaction deletes, clicked through in the real app: those it touches, with
// how many said before and after, and a nearby one with a note pointed out.
// Run with `python3 serve.py` going, then: node tests/ui-redact-markups.js. Exits 1 on a failure.
const { chromium } = require('playwright');

const BASE = 'http://127.0.0.1:8765';
let failed = 0;
const check = (ok, name, info) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${info ? ` (${info})` : ''}`); if (!ok) failed++; };

(async () => {
  const b = await chromium.launch();
  const p = await b.newPage({ viewport: { width: 1400, height: 900 } });
  p.on('pageerror', (e) => { console.log('page error:', e.message); failed++; });
  p.on('dialog', (d) => d.accept());
  await p.goto(`${BASE}/tests/icons.html`).catch(() => {});
  // The box to redact is x 40-220, y 285-340 (PDF points) on a 600 x 400 page.
  let made = await p.evaluate(async () => {
    const { exportPdf } = await import('/src/pdfio.js'); const { initFonts } = await import('/src/fonts.js'); await initFonts();
    const { PDFDocument } = await import('/vendor/pdf-lib.esm.min.js');
    const d = await PDFDocument.create(); d.addPage([600, 400]);
    const look = { page: 0, color: '#2f9e44', width: 2, lineStyle: 'solid' };
    return Array.from(await exportPdf(await d.save(), [
      { ...look, id: 'around', type: 'polyline', pts: [[20, 380], [20, 50], [400, 50]], text: '' }, // the box is within its reach only
      { ...look, id: 'across', type: 'polyline', pts: [[230, 395], [130, 310], [230, 200]] },
      { ...look, id: 'inside', type: 'rect', rect: [60, 300, 80, 320] },
      { ...look, id: 'noted', type: 'rect', rect: [10, 200, 500, 390], comment: 'What it says' }, // around it, with a note
      { ...look, id: 'far', type: 'rect', rect: [450, 60, 550, 120], comment: 'Elsewhere' },
    ]));
  });
  const ids = () => p.evaluate(() => [...document.querySelectorAll('#viewer .page svg g.item[data-id]')].map((g) => g.dataset.id).sort().join());
  const open = async () => {
    await p.goto(`${BASE}/index.html`);
    await p.waitForTimeout(800);
    const later = p.locator('button[value=later]');
    if (await later.isVisible()) { await later.click(); await p.waitForTimeout(300); }
    await p.setInputFiles('#fileInput', { name: 'Plan.pdf', mimeType: 'application/pdf', buffer: Buffer.from(made) });
    await p.waitForTimeout(2000);
    await p.evaluate(() => document.activeElement?.blur());
    const pg = await p.locator('#viewer .page').first().boundingBox();
    const k = pg.width / 600;
    await p.keyboard.press('Shift+R');
    await p.mouse.move(pg.x + 40 * k, pg.y + 60 * k); await p.mouse.down();
    await p.mouse.move(pg.x + 220 * k, pg.y + 115 * k, { steps: 6 }); await p.mouse.up();
    await p.waitForTimeout(400);
    await p.click('#rdApply'); await p.waitForTimeout(300);
    await p.uncheck('#rdCopy');
  };
  const go = async () => {
    await p.click('#redactDlg button[value=ok]');
    await p.waitForFunction(() => /Save to make it permanent/.test(document.querySelector('#hint').textContent), null, { timeout: 20000 });
    await p.waitForTimeout(300);
    return p.locator('#hint').textContent();
  };
  await open();
  const label = await p.locator('label:has(#rdMarkups)').innerText();
  check(/touch the boxes\s*\(2\)/.test(label), 'the window says how many will go', label);
  let said = await go();
  let left = await ids();
  check(left === 'around,far,noted', 'only the two it touches go; the line around it stays', left);
  check(/2 PlanMark markups/.test(said), 'and it says so', said);
  check(/1 markup at or around the boxes was kept/.test(said), 'the one around it with a note is pointed out');
  await p.evaluate(() => { planmarkHost.command('undo'); }); await p.waitForTimeout(1500);
  left = (await ids()).split(',').length;
  check(left === 6, 'undo brings them all back, with the mark', left);

  await open();
  if (process.argv[2]) await p.locator('#redactDlg').screenshot({ path: process.argv[2] });
  await p.uncheck('#rdMarkups');
  said = await go();
  left = await ids();
  check(left === 'across,around,far,inside,noted', 'unticked: all stay', left);
  check(!/PlanMark markup/.test(said) && /3 markups at or around the boxes were kept/.test(said), 'and those are pointed out', said);

  // Round 2: names, subjects and turned stamps. (The box to redact stays the same.)
  made = await p.evaluate(async () => {
    const { exportPdf } = await import('/src/pdfio.js'); const { initFonts } = await import('/src/fonts.js'); await initFonts();
    const { PDFDocument } = await import('/vendor/pdf-lib.esm.min.js');
    const d = await PDFDocument.create(); d.addPage([600, 400]);
    const look = { page: 0, color: '#2f9e44', width: 2, lineStyle: 'solid' };
    const count = { ...look, type: 'count', name: 'Hidden vault', size: 5, showName: true };
    const stamp = { ...look, type: 'stamp', kind: 'text', text: 'OK', angle: 45, aspect: 1 };
    return Array.from(await exportPdf(await d.save(), [
      { ...count, id: 'c1', pts: [[100, 312]] }, // in the box
      { ...count, id: 'c2', pts: [[22, 310]] }, // beside it: its name would run into the box
      { ...count, id: 'c3', pts: [[500, 100]] },
      { ...look, id: 'subject', type: 'rect', rect: [5, 200, 510, 392], subject: 'Hidden vault' },
      { ...look, id: 'plain', type: 'rect', rect: [3, 190, 520, 396] },
      { ...stamp, id: 'stampoff', rect: [222, 280, 302, 360] }, // (turned: its corner points at the box, 2 pt off)
      { ...stamp, id: 'stampon', rect: [200, 230, 260, 290] }, // its box overlaps the redaction's corner; its corners don't
    ]));
  });
  await open();
  said = await go();
  left = await ids();
  check(left === 'c2,c3,plain,stampoff,stampon,subject', 'only the marker in the box goes; turned stamps beside it stay', left);
  check(/1 PlanMark markup\b/.test(said) && /4 markups at or around the boxes were kept/.test(said), 'the other markers of that name, the subject and the stamp in reach are pointed out', said);
  const words = await p.evaluate(() => [...document.querySelectorAll('#viewer .page svg g.item[data-id^=c] text')].map((t) => t.textContent).join('|'));
  check(!/vault/.test(words), 'the redacted name does not come up beside the next marker', words);
  await p.evaluate(() => { planmarkHost.command('undo'); }); await p.waitForTimeout(1500);
  const back = await p.evaluate(() => [...document.querySelectorAll('#viewer .page svg g.item[data-id=c1] text')].map((t) => t.textContent).join('|'));
  check(/vault/.test(back), 'undo brings the name back', back);

  await b.close();
  console.log(failed ? `${failed} failed` : 'All passed');
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
