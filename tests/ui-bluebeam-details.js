// Things Bluebeam sets that PlanMark shows and changes, clicked through in the real app: words of two
// colors in one text box, an Opacity, a note's icon, and what a circle and a volume show.
// Run with `python3 serve.py` going, then: node tests/ui-bluebeam-details.js
// (needs Playwright: NODE_PATH=$(npm root -g) if it's installed globally). Exits 1 on a failure.
const { chromium } = require('playwright');

let failed = 0;
const check = (ok, name, info) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${info ? ` (${info})` : ''}`); if (!ok) failed++; };

(async () => {
  const b = await chromium.launch();
  const p = await b.newPage({ viewport: { width: 1400, height: 1000 } });
  p.on('pageerror', (e) => { console.log('page error:', e.message); failed++; });
  await p.goto('http://127.0.0.1:8765/tests/icons.html').catch(() => {});
  const made = await p.evaluate(async () => {
    const { exportPdf } = await import('/src/pdfio.js'); const { initFonts } = await import('/src/fonts.js'); await initFonts();
    const { PDFDocument } = await import('/vendor/pdf-lib.esm.min.js');
    const d = await PDFDocument.create(); d.addPage([612, 792]);
    const it = (o) => ({ page: 0, color: '#d0021b', width: 1, ...o });
    return Array.from(await exportPdf(await d.save(), [
      it({ id: 'vp', type: 'viewport', rect: [0, 0, 612, 792], scale: { inchesPerPt: 1 / 6, display: 'ft-in', label: '1 in = 1 ft' } }),
      it({ id: 'tt', type: 'text', rect: [100, 600, 300, 640], text: 'red and blue', rich: [{ t: 'red and ' }, { t: 'blue', c: '#0000ff' }], fontSize: 12, textColor: '#d0021b', fill: '#ffffff', fillOpacity: 1, leaders: [], lineOpacity: 0.5 }),
      it({ id: 'r1', type: 'rect', rect: [100, 200, 180, 250], lineOpacity: 0.5 }), it({ id: 'el', type: 'ellipse', rect: [220, 200, 300, 250] }),
      it({ id: 'ci', type: 'radius', pts: [[200, 450], [272, 450]], asDiameter: true }),
      it({ id: 'vo', type: 'volume', pts: [[350, 400], [450, 400], [450, 500], [350, 500]], depth: 24, fill: '#ffcc00', fillOpacity: 0.3 }),
      it({ id: 'no', type: 'note', rect: [400, 600, 420, 618], color: '#ffff00', text: 'hi', icon: 'Star', pinned: true, art: { w: 20, h: 18, parts: [{ cmds: [['M', [2, 2]], ['L', [18, 2]], ['L', [10, 16]], ['Z']], fill: '', stroke: '#000000', width: 0.6 }] } }),
    ]));
  });
  await p.goto('http://127.0.0.1:8765/index.html');
  await p.setInputFiles('#fileInput', { name: 'bluebeam-details.pdf', mimeType: 'application/pdf', buffer: Buffer.from(made) });
  await p.waitForTimeout(2500);
  const later = p.locator('button[value=later]'); // (Recover unsaved work? from an earlier run)
  if (await later.isVisible()) { await later.click(); await p.waitForTimeout(400); }
  await p.evaluate(() => document.activeElement?.blur());
  await p.keyboard.press('v');
  p.setDefaultTimeout(8000);
  const item = (id) => p.evaluate((k) => JSON.parse(JSON.stringify(window.planmark.state.items.find((i) => i.id === k))), id);
  const pick = async (cls, dx = 0.5, dy = 0.5) => { const r = await p.locator(`g.item.${cls}`).first().boundingBox(); await p.mouse.click(r.x + r.width * dx, r.y + r.height * dy); await p.waitForTimeout(400); return r; };
  const words = (cls) => p.evaluate((c) => [...document.querySelectorAll(`g.item.${c} text`)].map((t) => [t.getAttribute('fill'), t.textContent, t.getAttribute('opacity')]), cls);

  eq(await words('text'), [['#d0021b', 'red and ', '0.5'], ['#0000ff', 'blue', '0.5']], 'two colors, both see-through');
  // Typed in: the blue words stay blue, and what is typed after them is blue too.
  let r = await p.locator('g.item.text').first().boundingBox();
  await p.mouse.dblclick(r.x + r.width / 2, r.y + r.height / 2); await p.waitForTimeout(500);
  check(await p.locator('[data-note-editor]').count() === 1, 'its typing box opens');
  await p.keyboard.type(' sky');
  await p.keyboard.press('Escape'); await p.waitForTimeout(500);
  let t = await item('tt');
  eq([t.text, t.rich], ['red and blue sky', [{ t: 'red and ' }, { t: 'blue sky', c: '#0000ff' }]], 'typed after the blue words');
  // Its Opacity, set back to 100% in Details.
  await pick('text');
  const op = p.locator('#apLineOp');
  check(await op.count() === 1, 'Details shows its Opacity');
  const setOp = async (v) => { await p.locator('#apLineOp').evaluate((e, x) => { e.value = x; e.dispatchEvent(new Event('input')); e.dispatchEvent(new Event('change')); }, v); await p.waitForTimeout(400); };
  await setOp(100);
  eq([...new Set((await words('text')).map((w) => w[2]))], [null], 'set to 100%');
  for (const v of [50, 100, 25, 100]) { await setOp(v); eq([(await item('tt')).lineOpacity, await p.locator('#apLineOp').count()], [v / 100, 1], `and to ${v}%, the slider still there`); }
  // One color for the whole box.
  await p.evaluate(() => { const c = document.querySelector('#sTextColor, #apTColor'); if (c) { c.value = '#008000'; c.dispatchEvent(new Event('input')); c.dispatchEvent(new Event('change')); } }); await p.waitForTimeout(400);
  t = await item('tt');
  eq([t.textColor, t.rich], ['#008000', undefined], 'one color picked for all of it');
  // A note's own icon, in its color.
  eq(await p.evaluate(() => [...document.querySelectorAll('g.item.note path')].filter((e) => /^#/.test(e.getAttribute('fill') || '')).map((e) => e.getAttribute('fill'))), ['#ffff00'], 'a note drawn with Bluebeam\'s icon');
  // A circle: its circumference; a volume: its depth.
  await pick('radius', 0.15, 0.5);
  await p.locator('#pDia').selectOption('c', { force: true }); await p.waitForTimeout(400);
  eq((await words('radius')).map((w) => w[1]), ['C = 6\'-3 3/8"'], 'a circle\'s circumference');
  await pick('volume', 0.2, 0.2);
  await p.locator('#pShows').selectOption('depth', { force: true }); await p.waitForTimeout(400);
  eq((await words('volume')).map((w) => w[1]), ['D = 2\'-0"'], 'a volume\'s depth');
  check(/cu yd|cu ft/.test(await p.locator('.value').first().innerText()), 'its volume still in Details');
  // Two at once, one of them see-through: both take it, and what's drawn next doesn't.
  const edge = (cls) => p.evaluate((c) => { const l = document.querySelector(`g.item.${c} path[stroke^="#"]`); const b = l.getBBox(); const m = l.getScreenCTM(); return [b.x * m.a + m.e, (b.y + b.height / 2) * m.d + m.f]; }, cls); // (its left side, on its line)
  await p.mouse.click(...await edge('rect'));
  await p.keyboard.down('Shift'); await p.mouse.click(...await edge('ellipse')); await p.keyboard.up('Shift'); await p.waitForTimeout(400);
  await setOp(40);
  eq([(await item('r1')).lineOpacity, (await item('el')).lineOpacity], [0.4, 0.4], 'two markups at once');
  await p.keyboard.press('Escape'); await p.keyboard.press('Escape');
  await p.keyboard.press('r'); await p.waitForTimeout(200);
  r = await p.locator('g.item.rect').first().boundingBox();
  await p.mouse.move(r.x, r.y + 120); await p.mouse.down(); await p.mouse.move(r.x + 60, r.y + 160, { steps: 4 }); await p.mouse.up(); await p.waitForTimeout(400);
  eq(await p.evaluate(() => { const l = window.planmark.state.items.filter((i) => i.type === 'rect'); return [l.length, l.at(-1).lineOpacity ?? 1]; }), [2, 1], 'the next one drawn is solid');
  await b.close();
  console.log(failed ? `${failed} failed` : 'All passed');
  process.exit(failed ? 1 : 0);

  function eq(got, want, name) { check(JSON.stringify(got) === JSON.stringify(want), name, JSON.stringify(got)); }
})();
