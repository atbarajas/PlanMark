// Pay items on any markup (not just measurements): a rectangle on an LS item counts 1, on an SY item
// it needs its quantity typed; the Markups List's Pay quantity column; clicked through in the real app.
// Run with `python3 serve.py` going, then: node tests/ui-pay-any.js. Exits 1 on a failure.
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
  p.on('dialog', (d) => d.dismiss());
  await p.goto(URL);
  await p.setInputFiles('#fileInput', PDF);
  await p.waitForTimeout(3000);
  const later = p.locator('button[value=later]');
  if (await later.isVisible()) { await later.click(); await p.waitForTimeout(500); }

  // The bid schedule, pasted from Excel.
  p.evaluate(() => window.planmarkHost.command('payItems'));
  await p.waitForSelector('#payItemsDlg[open]');
  await p.evaluate(() => {
    const t = document.querySelector('#piPaste');
    const dt = new DataTransfer();
    dt.setData('text/plain', '12\tTraffic control\tLS\t1\t5000\n20\tAC dig-out\tSY\t100\t45');
    t.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
  });
  await p.waitForTimeout(200);
  await p.click('#payItemsDlg button[value=ok]');
  await p.waitForTimeout(300);

  // A rectangle, selected, its Details open.
  await p.evaluate(() => document.activeElement?.blur());
  const box = await p.locator('#viewer').boundingBox();
  await p.keyboard.press('r');
  await p.mouse.move(box.x + 200, box.y + 200); await p.mouse.down();
  await p.mouse.move(box.x + 320, box.y + 280, { steps: 5 }); await p.mouse.up();
  await p.waitForTimeout(300);
  await p.mouse.click(box.x + 700, box.y + 120); await p.waitForTimeout(200);
  await p.keyboard.press('v');
  await p.mouse.move(box.x + 180, box.y + 180); await p.mouse.down();
  await p.mouse.move(box.x + 340, box.y + 300, { steps: 5 }); await p.mouse.up();
  await p.waitForTimeout(400);
  await p.evaluate(() => document.querySelector('[data-tab="props"],[data-ltab="props"]')?.click());
  await p.waitForTimeout(300);
  await p.evaluate(() => document.querySelector('#props [data-ptab="details"]')?.click());
  await p.waitForTimeout(200);
  check(await p.$('#pyItem') !== null, 'a rectangle has a Pay item card');

  // On the LS item: counts as 1.
  await p.$eval('#pyItem', (s) => { s.value = '12'; s.dispatchEvent(new Event('change')); });
  await p.waitForTimeout(300);
  let card = await p.$eval('#props .pay', (e) => e.textContent.replace(/\s+/g, ' '));
  check(/\$5,000\.00\s*\/ LS\s*Amount\s*\$5,000\.00/.test(card) && await p.$eval('#pyQty', (i) => i.placeholder) === '1', 'LS item: counts 1 LS, $5,000', card.slice(0, 200));
  check(await p.$('#pyQty') !== null, 'a Quantity box (not a measurement)');

  // On the SY item: no quantity yet, then 12.5 typed.
  await p.$eval('#pyItem', (s) => { s.value = '20'; s.dispatchEvent(new Event('change')); });
  await p.waitForTimeout(300);
  card = await p.$eval('#props .pay', (e) => e.textContent.replace(/\s+/g, ' '));
  check(/type how much/.test(card), 'SY item: asks for the quantity', card.slice(0, 200));
  await p.$eval('#pyQty', (i) => { i.value = '12.5'; i.dispatchEvent(new Event('change')); });
  await p.waitForTimeout(300);
  card = await p.$eval('#props .pay', (e) => e.textContent.replace(/\s+/g, ' '));
  check(/Amount\s*\$562\.50/.test(card), 'typed 12.5 SY: $562.50', card.slice(0, 200));
  if (process.env.SHOT) { await p.setViewportSize({ width: 1400, height: 900 }); await p.locator('#props .pay').screenshot({ path: process.env.SHOT }); }

  // Moved to the LS item: the 12.5 typed in SY doesn't carry over.
  await p.$eval('#pyItem', (s) => { s.value = '12'; s.dispatchEvent(new Event('change')); });
  await p.waitForTimeout(300);
  card = await p.$eval('#props .pay', (e) => e.textContent.replace(/\s+/g, ' '));
  check(await p.$eval('#pyQty', (i) => i.value) === '' && /Amount\s*\$5,000\.00/.test(card), 'another item: the typed quantity is cleared (1 LS, $5,000)', card.slice(0, 200));

  // Undo (twice) takes the item change, then the quantity, back.
  await p.mouse.click(box.x + 700, box.y + 120);
  for (let i = 0; i < 2; i++) { await p.keyboard.press(process.platform === 'darwin' ? 'Meta+z' : 'Control+z'); await p.waitForTimeout(300); }

  // The pay estimate counts it.
  p.evaluate(() => window.planmarkHost.command('payEstimate'));
  await p.waitForTimeout(1200);
  const est = await p.evaluate(() => document.querySelector('#peBody')?.textContent.replace(/\s+/g, ' ') || '');
  check(/AC dig-out/.test(est), 'pay estimate lists the items', est.slice(0, 200));
  check(/1 with no quantity typed/.test(est), 'after undo, the rectangle has no quantity again', est.slice(0, 300));

  await b.close();
  console.log(failed ? `${failed} failed` : 'all passed');
  process.exit(failed ? 1 : 0);
})();
