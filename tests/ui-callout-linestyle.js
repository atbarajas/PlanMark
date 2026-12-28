// Line style on callouts, clicked through in the real app: a callout takes Dashed (its box and leader
// drawn dashed), its Style list has no "No border" or line types, and with a rectangle selected too,
// "No border" or a line type goes to the rectangle only.
// Run with `python3 serve.py` going, then: node tests/ui-callout-linestyle.js. Exits 1 on a failure.
const { chromium } = require('playwright');

const URL = 'http://127.0.0.1:8765/index.html';
let failed = 0;
const check = (ok, name, info) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${info ? ` (${info})` : ''}`); if (!ok) failed++; };

(async () => {
  const b = await chromium.launch();
  const p = await b.newPage({ viewport: { width: 1400, height: 900 } });
  p.on('pageerror', (e) => { console.log('page error:', e.message); failed++; });
  await p.addInitScript(() => localStorage.setItem('planmark.styleBar', JSON.stringify('top')));
  await p.goto('http://127.0.0.1:8765/tests/icons.html').catch(() => {});
  await p.waitForLoadState('networkidle').catch(() => {});
  const made = await p.evaluate(async () => {
    const { exportPdf } = await import('/src/pdfio.js'); const { initFonts } = await import('/src/fonts.js'); await initFonts();
    const { PDFDocument } = await import('/vendor/pdf-lib.esm.min.js');
    const d = await PDFDocument.create(); d.addPage([612, 792]);
    return Array.from(await exportPdf(await d.save(), [
      { id: 'co', type: 'callout', page: 0, fontSize: 12, color: '#d0021b', width: 1, fill: '#ffffff', fillOpacity: 1, rect: [250, 600, 400, 630], text: 'Callout', leaders: [{ id: 'l', tip: [120, 700] }] },
      { id: 're', type: 'rect', page: 0, color: '#1971c2', width: 1, rect: [100, 200, 220, 300] },
    ]));
  });
  await p.goto(URL);
  await p.setInputFiles('#fileInput', { name: 'callout-style.pdf', mimeType: 'application/pdf', buffer: Buffer.from(made) });
  await p.waitForTimeout(3000);
  const later = p.locator('button[value=later]');
  if (await later.isVisible() || await later.waitFor({ timeout: 3000 }).then(() => true, () => false)) { await later.click(); await p.waitForTimeout(500); }
  await p.evaluate(() => document.activeElement?.blur());
  await p.keyboard.press('v');
  // (its lines: an arrowhead, filled in its line's color, is never dashed)
  const dashes = (cls) => p.evaluate((c) => [...document.querySelectorAll(`g.item.${c} path`)].filter((e) => e.getAttribute('stroke') && e.getAttribute('stroke') !== 'none' && e.getAttribute('fill') !== e.getAttribute('stroke')).map((e) => e.getAttribute('stroke-dasharray') || ''), cls);
  const r = await p.locator('g.item.callout path[fill="#ffffff"]').first().boundingBox();
  const target = [r.x + r.width - 10, r.y + r.height / 2];
  await p.mouse.move(target[0] - 5, target[1]); await p.waitForTimeout(100);
  await p.mouse.click(...target); await p.waitForTimeout(400);
  if (!(await p.locator('#sLineStyle').isVisible())) { await p.mouse.click(...target); await p.waitForTimeout(400); }
  const sel = p.locator('#sLineStyle');
  check(await sel.isVisible(), 'callout: Style bar shows Line style');
  const opts = await sel.evaluate((s) => [...s.options].map((o) => o.value));
  check(opts.includes('dashed') && !opts.includes('none') && !opts.some((v) => v.startsWith('lt:')), 'callout: plain styles only', opts.join(','));
  await sel.selectOption('dashed'); await p.waitForTimeout(400);
  const d1 = await dashes('callout');
  check(d1.length >= 2 && d1.every((x) => x), 'callout: box and leader dashed', JSON.stringify(d1));
  // Both selected: "No border" (offered for the rectangle) goes to the rectangle only.
  await p.keyboard.press(process.platform === 'darwin' ? 'Meta+a' : 'Control+a'); await p.waitForTimeout(400);
  const force = (v) => sel.evaluate((s, val) => { if (![...s.options].some((o) => o.value === val)) s.add(new Option(val, val)); s.value = val; s.dispatchEvent(new Event('change')); }, v);
  await force('none'); await p.waitForTimeout(400);
  const d2 = await dashes('callout');
  check(d2.length === d1.length && d2.every((x) => x), 'callout kept its dashes (no "No border")', JSON.stringify(d2));
  check((await dashes('rect')).length === 0, 'rectangle took No border');
  await force('lt:gas'); await p.waitForTimeout(400);
  const d3 = await dashes('callout');
  check(d3.length === d1.length && d3.every((x) => x), 'callout kept its dashes (no line type)', JSON.stringify(d3));
  // Format Painter from the rectangle onto the callout, with the rectangle on a line type and then on
  // No border: the callout's dashes stay.
  const rr = await p.locator('g.item.rect path').first().boundingBox();
  for (const v of ['lt:gas', 'none']) {
    await p.keyboard.press(process.platform === 'darwin' ? 'Meta+a' : 'Control+a'); await p.waitForTimeout(300);
    await force(v); await p.waitForTimeout(300);
    await p.keyboard.press('Escape'); await p.waitForTimeout(200);
    await p.mouse.click(rr.x + 1, rr.y + rr.height / 2); await p.waitForTimeout(400);
    const rs = await p.evaluate(() => document.querySelector('#sLineStyle').value);
    check(rs === v, `rectangle selected, on ${v}`, rs);
    await p.keyboard.press(process.platform === 'darwin' ? 'Meta+Shift+c' : 'Control+Shift+c'); await p.waitForTimeout(300);
    check(await p.evaluate(() => document.querySelector('#viewer').classList.contains('painting')), 'Format Painter on');
    await p.mouse.click(...target); await p.waitForTimeout(400);
    await p.keyboard.press('Escape'); await p.waitForTimeout(200);
    const d4 = await dashes('callout');
    check(d4.length === d1.length && d4.every((x) => x), `callout kept its dashes (painted from the rectangle on ${v})`, JSON.stringify(d4));
  }
  await b.close();
  console.log(failed ? `${failed} failed` : 'all ok');
  process.exit(failed ? 1 : 0);
})();
