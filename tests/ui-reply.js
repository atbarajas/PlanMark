// Replying from the right-click menu, clicked through in the real app (main.js isn't covered by
// tests/index.html). Run with `python3 serve.py` going, then: node tests/ui-reply.js
// (needs Playwright: NODE_PATH=$(npm root -g) if it's installed globally). Exits 1 on a failure.
const { chromium } = require('playwright');
const path = require('path');

const URL = 'http://127.0.0.1:8765/index.html';
const PDF = path.join(__dirname, '..', 'samples', 'sample-plan.pdf');
let failed = 0;
const check = (ok, name, info) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${info ? ` (${info})` : ''}`); if (!ok) failed++; };

(async () => {
  const b = await chromium.launch();
  const p = await b.newPage({ viewport: { width: 1400, height: 900 } });
  p.on('pageerror', (e) => check(false, 'no page errors', e.message));
  // The Review section folded in Details: Reply from the menu must still show the reply box.
  await p.addInitScript(() => { localStorage.setItem('planmark.styleBar', JSON.stringify('top')); localStorage.setItem('planmark.detailsClosed', JSON.stringify(['review'])); });
  await p.goto(URL);
  await p.setInputFiles('#fileInput', PDF);
  await p.waitForTimeout(2500);
  const later = p.locator('button[value=later]');
  if (await later.count()) await later.first().click().catch(() => {});
  await p.keyboard.press('r');
  await p.mouse.move(600, 600); await p.mouse.down(); await p.mouse.move(720, 680, { steps: 5 }); await p.mouse.up();
  await p.waitForTimeout(500);
  await p.mouse.click(600, 640, { button: 'right' });
  await p.waitForTimeout(400);
  await p.getByText('Reply', { exact: true }).first().click();
  await p.waitForTimeout(500);
  check(await p.locator('#rvReply').isVisible(), 'the reply box shows (Review section unfolded)');
  check(await p.evaluate(() => document.activeElement?.id) === 'rvReply', 'and is ready to type in');
  check(await p.locator('#rvSend').isDisabled(), 'the Reply button waits for words');
  await p.keyboard.type('Test reply');
  check(!(await p.locator('#rvSend').isDisabled()), 'typing turns the Reply button on');
  await p.locator('#rvSend').click();
  await p.waitForTimeout(500);
  check((await p.locator('.review .thread').innerText()).includes('Test reply'), 'the reply is in the thread');
  await b.close();
  process.exit(failed ? 1 : 0);
})();
