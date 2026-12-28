// A Mac pinch begun with the fingers over a markup zooms as far as one over bare sheet.
// WebKit sends a pinch's later steps to the element it began on; the markups are drawn again at each
// zoom step, so that element left the page and the steps after the first never reached the view (a
// pinch over a markup stopped after a step or two). This sends the steps the way WebKit does.
// Run with `python3 serve.py` going: node tests/ui-pinch-on-markup.js (NODE_PATH=$(npm root -g)).
const { chromium } = require('playwright');
const path = require('path');

const URL = 'http://127.0.0.1:8765/index.html';
const PDF = path.join(__dirname, '..', 'samples', 'sample-plan.pdf');
let failed = 0;
const check = (ok, name, info) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${info ? ` (${info})` : ''}`); if (!ok) failed++; };

(async () => {
  const b = await chromium.launch();
  const p = await b.newPage({ viewport: { width: 1400, height: 887 } });
  p.on('pageerror', (e) => { console.log('page error:', e.message); failed++; });
  await p.addInitScript(() => localStorage.setItem('planmark.styleBar', JSON.stringify('top')));
  await p.goto(URL);
  await p.setInputFiles('#fileInput', PDF);
  await p.waitForTimeout(3000);
  const later = p.locator('button[value=later]');
  if (await later.isVisible()) { await later.click(); await p.waitForTimeout(500); }
  await p.evaluate(() => document.activeElement?.blur());
  const box = await p.locator('#viewer').boundingBox();
  // a rectangle markup to pinch over
  await p.keyboard.press('r');
  await p.mouse.move(box.x + 300, box.y + 200); await p.mouse.down();
  await p.mouse.move(box.x + 450, box.y + 300, { steps: 5 }); await p.mouse.up();
  await p.waitForTimeout(400);
  await p.keyboard.press('Escape'); await p.keyboard.press('v');
  await p.mouse.click(box.x + 600, box.y + 600); // (nothing selected)
  await p.waitForTimeout(300);
  // x, y: where the fingers are. The steps all go to what was under them at the start.
  const pinch = (x, y, to) => p.evaluate(async ({ x, y, to }) => {
    const t = document.elementFromPoint(x, y);
    const what = t.closest('g.item') ? 'markup' : t.tagName.toLowerCase();
    const frame = () => new Promise((r) => requestAnimationFrame(r));
    const z0 = parseFloat(document.querySelector('#zoomLabel').textContent);
    const fire = (type, s) => { const e = new Event(type, { bubbles: true, cancelable: true }); Object.assign(e, { scale: s, clientX: x, clientY: y }); t.dispatchEvent(e); };
    fire('gesturestart', 1);
    for (let i = 1; i <= 14; i++) { fire('gesturechange', 1 + (to - 1) * i / 14); await frame(); }
    fire('gestureend', to);
    await new Promise((r) => setTimeout(r, 500));
    return { what, gone: !t.isConnected, k: parseFloat(document.querySelector('#zoomLabel').textContent) / z0 };
  }, { x, y, to });
  // the rectangle's edge (a markup's stroke) is under the fingers
  const edge = await p.evaluate(() => { const r = document.querySelector('g.item').getBoundingClientRect(); return [r.left + 1.5, r.top + r.height / 2]; });
  const m = await pinch(edge[0], edge[1], 2);
  check(m.what === 'markup', 'the pinch begins over the markup', m.what);
  check(m.gone, 'the markup is drawn again while zooming (its old element taken off)');
  check(m.k > 1.8, 'a pinch over a markup zooms the whole way', `x${m.k.toFixed(2)} of x2`);
  const o = await pinch(box.x + 700, box.y + 500, 0.5);
  check(o.k < 0.6, 'a pinch over bare sheet zooms the whole way', `x${o.k.toFixed(2)} of x0.5`);
  await b.close();
  process.exit(failed ? 1 : 0);
})();
