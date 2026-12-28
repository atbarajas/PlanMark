// Details panel tabs (Look / Measure / Details), the lock beside the name, Quick colors and the
// Duplicate / Hide / Delete row, clicked through in the real app.
// Run with `python3 serve.py` going, then: node tests/ui-details-tabs.js. Exits 1 on a failure.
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
  await p.goto(URL);
  await p.setInputFiles('#fileInput', PDF);
  await p.waitForTimeout(3000);
  const later = p.locator('button[value=later]');
  if (await later.isVisible()) { await later.click(); await p.waitForTimeout(500); }
  await p.evaluate(() => document.activeElement?.blur());
  await p.evaluate(() => document.querySelector('[data-tab="props"],[data-ltab="props"]')?.click());
  await p.waitForTimeout(400);
  const box = await p.locator('#viewer').boundingBox();
  const pick = async (x1, y1, x2, y2) => {
    await p.mouse.click(box.x + 700, box.y + 120); await p.waitForTimeout(200);
    await p.keyboard.press('v');
    await p.mouse.move(box.x + x1, box.y + y1); await p.mouse.down();
    await p.mouse.move(box.x + x2, box.y + y2, { steps: 5 }); await p.mouse.up();
    await p.waitForTimeout(500);
  };
  const tabs = () => p.evaluate(() => [...document.querySelectorAll('#props .pmtabs [data-ptab]')].map((x) => x.dataset.ptab + (x.classList.contains('on') ? '*' : '')));
  const visibleSecs = () => p.evaluate(() => [...document.querySelectorAll('#props .pmtab:not([hidden]) .psec')].map((s) => s.dataset.sec));

  // A rectangle: Look and Details, no Measure.
  await p.keyboard.press('r');
  await p.mouse.move(box.x + 200, box.y + 200); await p.mouse.down();
  await p.mouse.move(box.x + 320, box.y + 280, { steps: 5 }); await p.mouse.up();
  await p.waitForTimeout(300);
  await pick(180, 180, 340, 300);
  let t = await tabs();
  check(JSON.stringify(t) === JSON.stringify(['look*', 'details']), 'rectangle: Look and Details tabs, Look first', JSON.stringify(t));
  let s = await visibleSecs();
  check(s[0] === 'quick' && s.includes('appearance') && s.includes('layout') && s.includes('defaults') && !s.includes('review'), 'Look tab: quick colors, appearance, position, defaults', JSON.stringify(s));
  check(await p.$eval('#apColorBtn .pccol', (e) => e.textContent) !== '', 'the color button names the color', await p.$eval('#apColorBtn .pccol', (e) => e.textContent));
  const acts = await p.evaluate(() => [...document.querySelectorAll('#props .pactions button')].map((x) => x.textContent.trim()));
  check(JSON.stringify(acts) === JSON.stringify(['Duplicate', 'Hide', 'Delete']), 'Duplicate, Hide, Delete at the bottom', JSON.stringify(acts));

  // Quick colors set the line color.
  const want = await p.$eval('#props .pqsw[data-c="#2f9e44"]', (e) => e.dataset.c);
  await p.click('#props .pqsw[data-c="#2f9e44"]'); await p.waitForTimeout(300);
  check(await p.$eval('#apColorBtn .pccol', (e) => e.textContent) === 'Green', 'Quick color: the rectangle turns green', want);
  check(await p.evaluate(() => !!document.querySelector('g.item [stroke="#2f9e44"]')), 'Quick color: drawn green on the sheet');

  // Details tab: general and review; the choice is kept for the next markup.
  await p.click('#props [data-ptab="details"]'); await p.waitForTimeout(200);
  s = await visibleSecs();
  check(s.includes('general') && s.includes('review') && !s.includes('appearance'), 'Details tab: general and review', JSON.stringify(s));

  // The lock beside the name.
  await p.click('#paLock'); await p.waitForTimeout(300);
  check(await p.$eval('#paLock', (e) => e.classList.contains('on')), 'lock button locks it');
  await p.click('#paLock'); await p.waitForTimeout(300);
  check(!(await p.$eval('#paLock', (e) => e.classList.contains('on'))), 'and unlocks it');

  // An area: Measure tab; the Details tab picked before is still the one open.
  // (Escape with Details focused would close it: click the sheet first)
  await p.mouse.click(box.x + 700, box.y + 120); await p.waitForTimeout(200);
  await p.keyboard.press('Shift+Alt+A');
  for (const [x, y] of [[450, 350], [600, 350], [600, 450]]) { await p.mouse.click(box.x + x, box.y + y); await p.waitForTimeout(120); }
  await p.mouse.dblclick(box.x + 450, box.y + 450); await p.waitForTimeout(400);
  await pick(430, 330, 620, 470);
  t = await tabs();
  check(JSON.stringify(t) === JSON.stringify(['look', 'measure', 'details*']), 'area: Look, Measure and Details, Details kept', JSON.stringify(t));
  await p.click('#props [data-ptab="measure"]'); await p.waitForTimeout(200);
  s = await visibleSecs();
  check(s[0] === 'content' && s.includes('pay'), 'Measure tab: the measurement and pay item', JSON.stringify(s));

  // Duplicate makes a second area.
  const n0 = await p.evaluate(() => document.querySelectorAll('g.item').length);
  await p.click('#paDup'); await p.waitForTimeout(400);
  check(await p.evaluate(() => document.querySelectorAll('g.item').length) === n0 + 1, 'Duplicate adds a copy');

  // Fill opacity is a slider now, and still saves the number.
  await p.click('#props [data-ptab="look"]'); await p.waitForTimeout(200);
  const has = await p.$('#apFillOp');
  if (has) {
    await p.$eval('#apFillOp', (e) => { e.value = '40'; e.dispatchEvent(new Event('input')); e.dispatchEvent(new Event('change')); }); await p.waitForTimeout(300);
    check(await p.$eval('#apFillOp', (e) => e.type === 'range' && e.value === '40'), 'fill opacity slider set to 40%');
  } else check(false, 'area has a fill opacity slider');

  await b.close();
  console.log(failed ? `${failed} failed` : 'all passed');
  process.exit(failed ? 1 : 0);
})();
