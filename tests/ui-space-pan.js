// Holding Space to move the page, and switching to another window before letting go: the drawing
// tools have to work again on coming back. The other window gets the key's release, so PlanMark
// never hears of it. Run with `python3 serve.py` going, then: node tests/ui-space-pan.js
// (needs Playwright: NODE_PATH=$(npm root -g) if it's installed globally). Exits 1 on a failure.
const { chromium } = require('playwright');
const path = require('path');

const URL = 'http://127.0.0.1:8765/index.html';
const PDF = path.join(__dirname, '..', 'samples', 'sheet-links-test.pdf');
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
  const later = p.locator('button[value=later]'); // (Recover unsaved work? from an earlier run)
  if (await later.isVisible()) { await later.click(); await p.waitForTimeout(500); }
  await p.evaluate(() => document.activeElement?.blur());
  const box = await p.locator('#viewer').boundingBox();
  const drag = async (x, y) => {
    await p.mouse.move(box.x + x, box.y + y); await p.mouse.down();
    await p.mouse.move(box.x + x + 120, box.y + y + 80, { steps: 5 }); await p.mouse.up();
    await p.waitForTimeout(300);
  };
  const count = () => p.locator('g.item').count();
  const hand = () => p.evaluate(() => document.querySelector('#viewer').classList.contains('space'));

  // Space held: a drag moves the page and draws nothing, and let go, the tool draws again.
  await p.keyboard.press('r');
  await p.keyboard.down(' ');
  check(await hand(), 'Space held: the hand shows');
  await drag(300, 200);
  check(await count() === 0, 'Space held: a drag draws nothing');
  await p.keyboard.up(' ');
  await drag(300, 200);
  check(await count() === 1, 'Space let go: the rectangle tool draws');

  // Space held, another window in front, let go there (no keyup comes), and back.
  await p.keyboard.press('r');
  await p.keyboard.down(' ');
  await p.evaluate(() => { window.dispatchEvent(new Event('blur')); window.dispatchEvent(new Event('focus')); });
  check(!await hand(), 'back from another window: the hand is gone');
  await drag(500, 250);
  check(await count() === 2, 'back from another window: the rectangle tool draws', `${await count()} markups`);

  await b.close();
  console.log(failed ? `${failed} failed` : 'all passed');
  process.exit(failed ? 1 : 0);
})();
