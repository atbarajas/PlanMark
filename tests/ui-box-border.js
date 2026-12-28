// Box border on/off for callouts and Cloud Callouts, clicked through in the real app: the Style bar's
// "Box border" check box takes the border off the text box only (the leader and clouds keep theirs).
// Run with `python3 serve.py` going, then: node tests/ui-box-border.js. Exits 1 on a failure.
const { chromium } = require('playwright');

const URL = 'http://127.0.0.1:8765/index.html';
let failed = 0;
const check = (ok, name, info) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${info ? ` (${info})` : ''}`); if (!ok) failed++; };

(async () => {
  const b = await chromium.launch();
  const p = await b.newPage({ viewport: { width: 1400, height: 900 } });
  p.on('pageerror', (e) => { console.log('page error:', e.message); failed++; });
  await p.addInitScript(() => localStorage.setItem('planmark.styleBar', JSON.stringify('top')));
  // A sheet with a callout and a Cloud Callout (made by PlanMark's own saving code).
  await p.goto('http://127.0.0.1:8765/tests/icons.html').catch(() => {});
  const made = await p.evaluate(async () => {
    const { exportPdf } = await import('/src/pdfio.js'); const { initFonts } = await import('/src/fonts.js'); await initFonts();
    const { PDFDocument } = await import('/vendor/pdf-lib.esm.min.js');
    const d = await PDFDocument.create(); d.addPage([612, 792]);
    const look = { page: 0, fontSize: 12, color: '#d0021b', width: 2, fill: '#ffffff', fillOpacity: 1 };
    return Array.from(await exportPdf(await d.save(), [
      { id: 'co', type: 'callout', ...look, rect: [250, 600, 400, 630], text: 'Callout', leaders: [{ id: 'l', tip: [120, 700] }] },
      { id: 'cp', type: 'cloudplus', ...look, pts: [[100, 200], [220, 200], [220, 300], [100, 300]], rect: [300, 350, 450, 380], text: 'Cloud note', leaders: [] },
    ]));
  });
  await p.goto(URL);
  await p.setInputFiles('#fileInput', { name: 'box-border.pdf', mimeType: 'application/pdf', buffer: Buffer.from(made) });
  await p.waitForTimeout(3000);
  const later = p.locator('button[value=later]');
  if (await later.isVisible() || await later.waitFor({ timeout: 3000 }).then(() => true, () => false)) { await later.click(); await p.waitForTimeout(500); }
  await p.evaluate(() => document.activeElement?.blur());
  await p.keyboard.press('v');
  // The item's stroked paths: how many, and whether the box (the filled one) has a stroke.
  const look = (cls) => p.evaluate((c) => {
    const g = document.querySelector(`g.item.${c}`);
    const ps = [...g.querySelectorAll('path')];
    const box = ps.find((e) => e.getAttribute('fill') === '#ffffff');
    return { box: !!box, boxStroke: box ? (box.getAttribute('stroke') || 'none') : null, strokes: ps.filter((e) => e !== box && e.getAttribute('stroke') && e.getAttribute('stroke') !== 'none').length };
  }, cls);
  for (const [cls, name] of [['callout', 'callout'], ['cloudplus', 'Cloud Callout']]) {
    const before = await look(cls);
    check(before.box && before.boxStroke !== 'none', `${name}: box has a border at first`, JSON.stringify(before));
    const r = await p.locator(`g.item.${cls} path[fill="#ffffff"]`).first().boundingBox(); // (its box)
    const target = [r.x + r.width - 10, r.y + r.height / 2];
    await p.keyboard.press('Escape');
    await p.mouse.move(target[0] - 5, target[1]); await p.waitForTimeout(100); // (the first click on a fresh sheet is taken as a focus click)
    await p.mouse.click(...target); await p.waitForTimeout(400);
    if (!(await p.locator('#sNoBox').isVisible())) { await p.mouse.click(...target); await p.waitForTimeout(400); }
    const cb = p.locator('#sNoBox');
    check(await cb.isVisible(), `${name}: Style bar shows Box border`);
    check(await cb.isChecked(), `${name}: ticked (border on)`);
    await cb.uncheck(); await p.waitForTimeout(400);
    const after = await look(cls);
    check(after.boxStroke === 'none', `${name}: box border gone`, JSON.stringify(after));
    check(after.strokes >= 1 && after.strokes === before.strokes, `${name}: leader${cls === 'cloudplus' ? ' and cloud' : ''} keep their line`, JSON.stringify([before, after]));
    await p.keyboard.press('Control+z'); await p.waitForTimeout(300);
    check((await look(cls)).boxStroke !== 'none', `${name}: undo brings the border back`);
    await cb.uncheck().catch(() => {}); await p.waitForTimeout(300);
  }
  // A rectangle has no Box border setting.
  await p.keyboard.press('Escape');
  await p.keyboard.press('r');
  const vb = await p.locator('#viewer').boundingBox();
  await p.mouse.move(vb.x + 700, vb.y + 500); await p.mouse.down(); await p.mouse.move(vb.x + 800, vb.y + 560, { steps: 4 }); await p.mouse.up();
  await p.waitForTimeout(300);
  check(!(await p.locator('#sNoBox').isVisible()), 'rectangle: no Box border setting');
  await b.close();
  console.log(failed ? `${failed} failed` : 'all ok');
  process.exit(failed ? 1 : 0);
})();
