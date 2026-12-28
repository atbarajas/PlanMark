// A mouse wheel's click zooms one step at once, laid out for real, with the spot under the pointer
// kept under it: never shown magnified first. (In the Mac app, zooming out from far in near a sheet's
// corner showed a dark window and then a blank part of the sheet: the screen jumped.) Clicked through
// in the real app: run with `python3 serve.py` going, then: node tests/ui-wheel-click-zoom.js
// (needs Playwright: NODE_PATH=$(npm root -g) if it's installed globally). Exits 1 on a failure.
const { chromium } = require('playwright');
const path = require('path');

const URL = 'http://127.0.0.1:8765/index.html';
const PDF = path.join(__dirname, '..', 'samples', 'sample-plan.pdf');
let failed = 0;
const check = (ok, name, info) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${info ? ` (${info})` : ''}`); if (!ok) failed++; };

(async () => {
  const b = await chromium.launch();
  const p = await b.newPage({ viewport: { width: 1840, height: 887 } });
  p.on('pageerror', (e) => { console.log('page error:', e.message); failed++; });
  await p.addInitScript(() => {
    localStorage.setItem('planmark.wheelMode', JSON.stringify('zoom'));
    localStorage.setItem('planmark.wheelStep', JSON.stringify('fast'));
    window.__wheelPad = false; // (the Mac app, a mouse wheel)
  });
  await p.goto(URL);
  await p.setInputFiles('#fileInput', PDF);
  await p.waitForTimeout(3000);
  const later = p.locator('button[value=later]');
  if (await later.isVisible()) { await later.click(); await p.waitForTimeout(500); }
  const box = await p.locator('#viewer').boundingBox();
  // clicks: [x, y (parts of the window), dy, ms before]. Watches every frame: any magnifying of the
  // pages, and where on the page the pointer is (its part of the page's width and height).
  const run = (clicks) => p.evaluate(async ({ box, clicks }) => {
    const v = document.querySelector('#viewer');
    const pages = document.querySelector('#pages');
    const pg = document.querySelector('.page');
    const zoom = () => parseFloat(document.querySelector('#zoomLabel').textContent);
    let cur = null, on = true, magnified = 0, worst = 0;
    const spot = () => { const r = pg.getBoundingClientRect(); return [(cur.x - r.left) / r.width, (cur.y - r.top) / r.height]; };
    let want = null;
    const tick = () => {
      if (!on) return;
      if (pages.style.transform) magnified++;
      if (cur && want) { const [fx, fy] = spot(); worst = Math.max(worst, Math.abs(fx - want[0]) * pg.offsetWidth, Math.abs(fy - want[1]) * pg.offsetHeight); }
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
    const z0 = zoom();
    for (const [fx, fy, dy, wait] of clicks) {
      if (wait) await new Promise((r) => setTimeout(r, wait));
      cur = { x: box.x + box.width * fx, y: box.y + box.height * fy };
      want = spot();
      v.dispatchEvent(new WheelEvent('wheel', { bubbles: true, cancelable: true, deltaY: dy, deltaMode: 0, clientX: cur.x, clientY: cur.y }));
    }
    await new Promise((r) => setTimeout(r, 500));
    on = false;
    return { magnified, worst: Math.round(worst), k: zoom() / z0 };
  }, { box, clicks });
  // Far in, toward the sheet's bottom right corner.
  let r = await run(Array.from({ length: 7 }, () => [0.9, 0.9, -13, 150]));
  check(r.k > 5, 'seven clicks zoom far in', `x${r.k.toFixed(2)}`);
  check(r.magnified === 0, 'zooming in is never shown magnified', `${r.magnified} frames`);
  // (from the whole sheet in the window: it's centred until it's bigger than the window)
  r = await run([[0.9, 0.9, -13, 0], [0.9, 0.9, -13, 150]]);
  check(r.worst <= 2, 'zooming in further keeps the spot under the pointer', `${r.worst} px off`);
  // Two quick clicks out, the pointer moving a little between them (as in the owner's recording).
  r = await run([[0.9, 0.9, 13, 0], [0.92, 0.91, 13, 50]]);
  check(Math.abs(r.k - 1 / 1.69) < 0.02, 'two clicks out zoom two steps', `x${r.k.toFixed(2)}`);
  check(r.magnified === 0, 'zooming out is never shown magnified', `${r.magnified} frames`);
  check(r.worst <= 2, 'zooming out keeps the spot under the pointer', `${r.worst} px off`);
  // A quick spin (a wheel that sends whole clicks, as on Windows): four clicks in one frame are one
  // zoom of four steps, and it still keeps the spot.
  await p.evaluate(() => { delete window.__wheelPad; });
  r = await run(Array.from({ length: 4 }, () => [0.9, 0.9, 120, 0]));
  check(Math.abs(r.k - 1 / 1.3 ** 4) < 0.02, 'four clicks in one frame zoom four steps', `x${r.k.toFixed(3)}, want x${(1 / 1.3 ** 4).toFixed(3)}`);
  check(r.magnified === 0 && r.worst <= 2, 'a spin out keeps the spot, never magnified', `${r.magnified} frames, ${r.worst} px off`);
  await b.close();
  process.exit(failed ? 1 : 0);
})();
