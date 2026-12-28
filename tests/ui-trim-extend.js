// Trim and Extend, AutoCAD-style: the first click picks the boundary line, then each line clicked is
// cut back to it (Trim, the clicked side goes) or stretched until it meets it (Extend). Enter instead
// of a boundary makes every line a boundary. Clicked through in the real app.
// Run with `python3 serve.py` going, then: node tests/ui-trim-extend.js
// (needs Playwright: NODE_PATH=$(npm root -g) if it's installed globally). Exits 1 on a failure.
const { chromium } = require('playwright');
const path = require('path');

const URL = 'http://127.0.0.1:8765/index.html';
const PDF = path.join(__dirname, '..', 'samples', 'sample-plan.pdf');
let failed = 0;
const check = (ok, name, info) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${info ? ` (${info})` : ''}`); if (!ok) failed++; };
const near = (a, b, tol = 3) => Math.abs(a - b) <= tol;

(async () => {
  const b = await chromium.launch();
  const ctx = await b.newContext({ viewport: { width: 1400, height: 900 } });
  await ctx.addInitScript(() => {
    if (sessionStorage.getItem('pmInit')) return;
    sessionStorage.setItem('pmInit', '1');
    localStorage.setItem('planmark.styleBar', JSON.stringify('top'));
    localStorage.setItem('planmark.snap', JSON.stringify(false));
    localStorage.setItem('planmark.snapMarkups', JSON.stringify(false));
    localStorage.setItem('planmark.snapTrack', JSON.stringify(false));
    localStorage.setItem('planmark.snapPolar', JSON.stringify(0));
  });
  const p = await ctx.newPage();
  p.on('pageerror', (e) => { console.log('page error:', e.message); failed++; });
  await p.goto(URL);
  await p.setInputFiles('#fileInput', PDF);
  await p.waitForTimeout(3000);
  const later = p.locator('button[value=later]');
  if (await later.isVisible()) { await later.click(); await p.waitForTimeout(500); }
  await p.evaluate(() => document.activeElement?.blur());
  const box = await p.locator('#viewer').boundingBox();
  const at = (x, y) => [box.x + x, box.y + y];
  const hint = () => p.evaluate(() => document.querySelector('#hint').textContent);
  // Each line markup's ends on screen (from its outline's box), in drawing order.
  const lines = () => p.evaluate(() => {
    const v = document.querySelector('#viewer').getBoundingClientRect();
    return [...document.querySelectorAll('g.item')].map((g) => { const r = (g.querySelector('path, line') || g).getBoundingClientRect(); return { x0: r.x - v.x, y0: r.y - v.y, x1: r.right - v.x, y1: r.bottom - v.y }; });
  });
  const line = async (x0, y0, x1, y1) => {
    await p.keyboard.press('l');
    await p.mouse.move(...at(x0, y0));
    await p.keyboard.down('Control');
    await p.mouse.down();
    await p.mouse.move(...at(x1, y1), { steps: 8 });
    await p.mouse.up();
    await p.keyboard.up('Control');
    await p.waitForTimeout(250);
    await p.keyboard.press('Escape');
    await p.waitForTimeout(150);
  };
  const click = async (x, y) => {
    await p.mouse.move(...at(x - 6, y - 6));
    await p.mouse.move(...at(x, y), { steps: 4 });
    await p.waitForTimeout(150);
    await p.mouse.down();
    await p.mouse.up();
    await p.waitForTimeout(300);
  };
  const start = async (cmd) => { await p.evaluate((c) => window.planmarkHost.command(`tool:act:modify:${c}`), cmd); await p.waitForTimeout(250); };

  await line(400, 150, 400, 350); // 0: the boundary
  await line(200, 250, 330, 250); // 1: to extend (falls short)
  await line(200, 300, 520, 300); // 2: to trim (crosses it)
  await line(470, 200, 560, 200); // 3: to extend from its far side (left end reaches back)
  await line(200, 390, 330, 390); // 4: below the boundary's end: reaches where it would be carried on
  const L0 = await lines();
  check(L0.length === 5, 'five lines drawn', JSON.stringify(L0.map((l) => [l.x0, l.x1].map(Math.round))));

  // Extend: boundary first, then the line.
  await start('cadextend');
  check(/boundary/i.test(await hint()), 'Extend asks for the boundary first', await hint());
  await click(400, 220);
  check(/line to extend/i.test(await hint()), 'then for the line to extend', await hint());
  check(await p.locator('path.modpv.bound').count() >= 1, 'the boundary stays highlighted');
  await click(260, 250); // the middle of the line: still reaches the boundary
  let L = await lines();
  check(near(L[1].x1, 400) && near(L[1].x0, L0[1].x0), 'Extend: the line now ends at the boundary', `${Math.round(L[1].x0)}-${Math.round(L[1].x1)}`);
  await click(540, 200); // clicked near its far end: the other end is the one that reaches
  L = await lines();
  check(near(L[3].x0, 400) && near(L[3].x1, L0[3].x1), 'Extend: the end that faces the boundary is the one stretched', `${Math.round(L[3].x0)}-${Math.round(L[3].x1)}`);
  await click(260, 390);
  L = await lines();
  check(near(L[4].x1, 400), 'Extend: a boundary too short counts as carried on', `${Math.round(L[4].x0)}-${Math.round(L[4].x1)}`);
  await click(260, 300); // a line that already crosses the boundary: nothing to stretch
  L = await lines();
  check(near(L[2].x0, L0[2].x0) && near(L[2].x1, L0[2].x1), 'Extend leaves a line that already crosses alone', `${Math.round(L[2].x0)}-${Math.round(L[2].x1)}`);
  await p.keyboard.press('Escape');

  // Trim: boundary first, then the side to cut away.
  await start('cadtrim');
  check(/boundary/i.test(await hint()), 'Trim asks for the boundary first', await hint());
  await click(400, 330);
  check(/cut away/i.test(await hint()), 'then for the part to cut away', await hint());
  await p.mouse.move(...at(470, 300), { steps: 4 });
  await p.waitForTimeout(200);
  check(await p.locator('path.modpv.cut').count() === 1, 'shows in red the part that would go');
  await click(470, 300);
  L = await lines();
  check(L.length === 5 && near(L[2].x0, L0[2].x0) && near(L[2].x1, 400), 'Trim: the clicked side is cut back to the boundary', `${Math.round(L[2].x0)}-${Math.round(L[2].x1)}`);
  check(near(L[0].y0, L0[0].y0) && near(L[0].y1, L0[0].y1), 'the boundary itself is untouched', JSON.stringify([L0[0], L[0]]));
  await p.keyboard.press('Meta+z'); await p.keyboard.press('Control+z');
  await p.waitForTimeout(300);
  await p.keyboard.press('Escape');

  // Enter instead of a boundary: the quick way (every line is a boundary).
  await start('cadtrim');
  await p.keyboard.press('Enter');
  await p.waitForTimeout(150);
  check(/every line|lines that cross/i.test(await hint()) && !/boundary/i.test(await hint()), 'Enter: every line is a boundary', await hint());
  await p.keyboard.press('Escape');

  // Undone, then a line clicked straight away (no mouse move first): that click mustn't make it the
  // new boundary; it asks for one.
  await line(610, 420, 690, 420); // 5: a line under the spot clicked after the undo
  await line(650, 380, 650, 460); // 6: a boundary to undo
  await start('cadextend');
  await click(650, 445);
  check(/line to extend/i.test(await hint()), 'boundary picked (to undo)');
  await p.mouse.move(...at(630, 420), { steps: 4 }); // over line 5, before the undo
  await p.waitForTimeout(200);
  await p.keyboard.press('Control+z');
  await p.waitForTimeout(300);
  await p.mouse.down(); await p.mouse.up(); // the same spot as before: no move
  await p.waitForTimeout(300);
  check(/boundary is gone|click the boundary/i.test(await hint()), 'clicked right after undo: still asks for a boundary', await hint());
  check(await p.locator('path.modpv.bound').count() === 0, 'and the line under the click wasn\'t taken as the boundary');
  await click(625, 420); // moved onto it: one click picks it as the new boundary
  check(/line to extend/i.test(await hint()) && await p.locator('path.modpv.bound').count() === 1, 'after a move, one click picks the new boundary', await hint());
  await p.keyboard.press('Escape');
  await p.keyboard.press('Control+z'); // (line 5 away again, for the next part)
  await p.waitForTimeout(300);

  // A boundary that's undone away while the command is on: it asks for a new one.
  await line(450, 420, 560, 420); // 5: to extend
  await line(600, 380, 600, 460); // 6: its boundary (drawn last, so undo takes it away)
  await start('cadextend');
  await click(600, 440);
  check(/line to extend/i.test(await hint()), 'boundary picked');
  await p.keyboard.press('Control+z');
  await p.waitForTimeout(300);
  await p.mouse.move(...at(500, 420), { steps: 4 });
  await p.waitForTimeout(200);
  check(/boundary is gone|click the boundary/i.test(await hint()), 'undone boundary: asks for a new one', await hint());
  check(await p.locator('path.modpv.bound').count() === 0, 'no highlight left where it was');
  await click(500, 420);
  L = await lines();
  check(near(L[5].x1, 560), 'and nothing is stretched to the boundary that\'s gone', `${Math.round(L[5].x0)}-${Math.round(L[5].x1)}`);
  await p.keyboard.press('Escape');

  console.log(failed ? `${failed} failed` : 'all passed');
  await b.close();
  process.exit(failed ? 1 : 0);
})();
