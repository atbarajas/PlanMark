// Fill on/off from the color menu only (no None/Fill switch), clicked through in the real app.
// Run with `python3 serve.py` going, then: node tests/ui-fill-none.js. Exits 1 on a failure.
const { chromium } = require('playwright');
const path = require('path');

const URL = 'http://127.0.0.1:8765/index.html';
const PDF = path.join(__dirname, '..', 'samples', 'sample-plan.pdf');
let failed = 0;
const check = (ok, name, info) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${info ? ` (${info})` : ''}`); if (!ok) failed++; };

(async () => {
  const b = await chromium.launch();
  const p = await b.newPage({ viewport: { width: 1400, height: 900 } });
  p.on('pageerror', (e) => { console.log('page error:', e.message); failed++; });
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
  await p.keyboard.press('v');
  await p.mouse.click(box.x + 300, box.y + 240); await p.waitForTimeout(400);

  const card = () => p.evaluate(() => {
    const c = document.querySelector('#props .pcard.appear');
    if (!c) return null;
    const rows = [...c.querySelectorAll('.prow')].map((r) => r.firstElementChild.textContent);
    return { rows, toggle: !!c.querySelector('#apFill, #apCFill, .pseg'), btn: c.querySelector('#apFColorBtn')?.textContent.trim() };
  });
  const fillOf = () => p.evaluate(() => { const s = document.querySelector('g.item [fill]:not([fill="none"])'); return s ? s.getAttribute('fill') : null; });
  const sbar = () => p.evaluate(() => ({ checkVisible: !!document.querySelector('#sFill')?.checkVisibility(), label: document.querySelector('#sFillLbl')?.textContent }));

  let c = await card();
  check(c && !c.toggle, 'Details: no None/Fill switch', JSON.stringify(c));
  check(c && c.rows.includes('Fill') && !c.rows.includes('Fill color') && !c.rows.includes('Fill opacity'), 'no fill: one Fill row, no opacity row', JSON.stringify(c?.rows));
  check(c && /None/.test(c.btn), 'no fill: the Fill button says None', c?.btn);
  const s = await sbar();
  check(!s.checkVisible && s.label === 'Fill', 'Style bar: no Fill check box, the name stays', JSON.stringify(s));

  // Picking a color turns the fill on (20% opacity the first time).
  await p.$eval('#apFColorBtn', (e) => e.click()); await p.waitForTimeout(100);
  await p.$eval('.cpop .cpgrid .cpsw[data-c]', (e) => e.click()); await p.waitForTimeout(400);
  c = await card();
  check(c && c.rows.includes('Fill opacity'), 'a color turns the fill on: opacity row shows', JSON.stringify(c?.rows));
  check(!!(await fillOf()), 'the rectangle is filled');
  check(await p.$eval('#apFillOp', (e) => e.value) === '20', 'first fill is 20% opacity', await p.$eval('#apFillOp', (e) => e.value));

  // "None (no fill)" turns it off.
  await p.$eval('#apFColorBtn', (e) => e.click()); await p.waitForTimeout(100);
  await p.$eval('.cpop .cpnone', (e) => e.click()); await p.waitForTimeout(400);
  c = await card();
  check(c && !c.rows.includes('Fill opacity') && /None/.test(c.btn), 'None turns the fill off', JSON.stringify(c));
  check(!(await fillOf()), 'the rectangle has no fill');

  // Style bar: its Fill button does the same (None off, a color on), with no check box.
  await p.$eval('#sFillBtn', (e) => e.click()); await p.waitForTimeout(100);
  await p.$eval('.cpop .cpgrid .cpsw[data-c]', (e) => e.click()); await p.waitForTimeout(400);
  check(!!(await fillOf()) && await p.$eval('#sFill', (e) => e.checked), 'Style bar: a color turns the fill on');
  await p.$eval('#sFillBtn', (e) => e.click()); await p.waitForTimeout(100);
  await p.$eval('.cpop .cpnone', (e) => e.click()); await p.waitForTimeout(400);
  check(!(await fillOf()) && !(await p.$eval('#sFill', (e) => e.checked)), 'Style bar: None turns the fill off');

  // Several selected: a new fill color keeps each markup's own opacity (a new fill starts at 20%).
  // A second rectangle (no fill, as the first is now), then the first gets a 60% fill.
  await p.keyboard.press('r');
  await p.mouse.move(box.x + 500, box.y + 200); await p.mouse.down();
  await p.mouse.move(box.x + 600, box.y + 280, { steps: 5 }); await p.mouse.up();
  await p.waitForTimeout(300);
  await p.keyboard.press('v'); await p.keyboard.press('Escape');
  await p.mouse.click(box.x + 300, box.y + 240); await p.waitForTimeout(400);
  await p.$eval('#apFColorBtn', (e) => e.click()); await p.waitForTimeout(100);
  await p.$eval('.cpop .cpgrid .cpsw[data-c]', (e) => e.click()); await p.waitForTimeout(400);
  await p.$eval('#apFillOp', (e) => { e.value = '60'; e.dispatchEvent(new Event('change')); }); await p.waitForTimeout(300);
  const before = await p.evaluate(() => [...document.querySelectorAll('g.item')].map((g) => g.querySelector('[fill]:not([fill="none"])')?.getAttribute('fill-opacity') ?? null));
  check(JSON.stringify(before.slice().sort()) === JSON.stringify(['0.6', null].sort()), 'set up: one at 60%, one with no fill', JSON.stringify(before));
  await p.keyboard.press('Control+a'); await p.waitForTimeout(400);
  await p.$eval('#apFColorBtn', (e) => e.click()); await p.waitForTimeout(100);
  await p.$eval('.cpop .cpgrid .cpsw[data-c]:nth-child(5)', (e) => e.click()); await p.waitForTimeout(400);
  const ops = await p.evaluate(() => [...document.querySelectorAll('g.item')].map((g) => g.querySelector('[fill]:not([fill="none"])')?.getAttribute('fill-opacity') ?? null));
  check(ops.length === 2 && ops.includes('0.6') && ops.includes('0.2'), 'several selected: each keeps its own opacity (60% stays, the new fill is 20%)', JSON.stringify(ops));

  await b.close();
  console.log(failed ? `${failed} failed` : 'all passed');
  process.exit(failed ? 1 : 0);
})();
