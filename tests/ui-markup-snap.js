// Snapping to markups drawn on the page (midpoints of their sides, centres, quadrants, crossings),
// clicked through in the real app. Run with `python3 serve.py` going, then: node tests/ui-markup-snap.js
// (needs Playwright: NODE_PATH=$(npm root -g) if it's installed globally). Exits 1 on a failure.
const { chromium } = require('playwright');
const path = require('path');

const URL = 'http://127.0.0.1:8765/index.html';
const PDF = path.join(__dirname, '..', 'samples', 'sample-plan.pdf');
let failed = 0;
const check = (ok, name, info) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${info ? ` (${info})` : ''}`); if (!ok) failed++; };

async function run(pdfSnap) {
  const b = await chromium.launch();
  const p = await b.newPage({ viewport: { width: 1400, height: 900 } });
  p.on('pageerror', (e) => { console.log('page error:', e.message); failed++; });
  await p.addInitScript((on) => {
    localStorage.setItem('planmark.styleBar', JSON.stringify('top'));
    localStorage.setItem('planmark.snap', JSON.stringify(on));
    localStorage.setItem('planmark.snapMarkups', JSON.stringify(true));
    localStorage.setItem('planmark.snapTrack', JSON.stringify(false));
    localStorage.setItem('planmark.snapPolar', JSON.stringify(0));
  }, pdfSnap);
  await p.goto(URL);
  await p.setInputFiles('#fileInput', PDF);
  await p.waitForTimeout(3000);
  const later = p.locator('button[value=later]'); // (Recover unsaved work? from an earlier run)
  if (await later.isVisible()) { await later.click(); await p.waitForTimeout(500); }
  await p.evaluate(() => document.activeElement?.blur());
  const box = await p.locator('#viewer').boundingBox();
  const drag = async (k, x, y, w, h) => {
    await p.keyboard.press(k);
    await p.mouse.move(box.x + x, box.y + y, { modifiers: [] });
    await p.keyboard.down('Control'); // (placed freely: nothing under it to snap to)
    await p.mouse.down();
    await p.mouse.move(box.x + x + w, box.y + y + h, { steps: 6 });
    await p.mouse.up();
    await p.keyboard.up('Control');
    await p.waitForTimeout(300);
  };
  const snapAt = async (x, y) => {
    await p.mouse.move(box.x + x - 6, box.y + y - 6);
    await p.mouse.move(box.x + x, box.y + y, { steps: 3 });
    await p.waitForTimeout(150);
    return p.evaluate(() => document.querySelector('.snapmark text')?.textContent || '');
  };
  const tag = pdfSnap ? 'with Snap to PDF on' : 'markups only';
  await drag('r', 300, 200, 160, 100); // a rectangle markup: sides' middles at (380, 200), (460, 250)…
  await drag('e', 560, 200, 120, 80); // an ellipse markup: centre (620, 240)
  await p.keyboard.press('l');
  await p.waitForTimeout(200);
  check(await snapAt(381, 202) === 'Midpoint', `${tag}: middle of a rectangle's top side`, await snapAt(381, 202));
  check(await snapAt(459, 251) === 'Midpoint', `${tag}: middle of a rectangle's right side`, await snapAt(459, 251));
  check(await snapAt(301, 201) === 'Markup point', `${tag}: a rectangle's corner still wins at the corner`, await snapAt(301, 201));
  check(await snapAt(381, 249) === 'Center', `${tag}: the rectangle's centre`, await snapAt(381, 249));
  check(await snapAt(619, 241) === 'Center', `${tag}: the ellipse's centre`, await snapAt(619, 241));
  check(await snapAt(621, 202) === 'Quadrant', `${tag}: the ellipse's top`, await snapAt(621, 202));
  // (With the drawing on, a drawing line may cross the side right there.)
  const onSide = await snapAt(330, 203);
  check(onSide === 'On line' || (pdfSnap && onSide === 'Intersection'), `${tag}: anywhere on a rectangle's side`, onSide);
  // A line markup drawn across the rectangle: where it crosses the rectangle's side.
  await p.keyboard.press('Escape');
  await drag('l', 340, 150, 0, 200);
  await p.keyboard.press('l');
  await p.waitForTimeout(200);
  check(await snapAt(341, 201) === 'Intersection', `${tag}: where a line markup crosses the rectangle`, await snapAt(341, 201));
  check(await snapAt(341, 251) === 'Midpoint', `${tag}: the line markup's middle`, await snapAt(341, 251));
  await b.close();
}

(async () => {
  await run(false);
  await run(true);
  console.log(failed ? `${failed} failed` : 'all passed');
  process.exit(failed ? 1 : 0);
})();
