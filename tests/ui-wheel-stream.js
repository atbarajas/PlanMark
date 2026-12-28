// The Mac app with a mouse wheel: a smooth-scrolling wheel's stream of small scroll events zooms one
// step per click, not one per event (it made the zoom fly from 1500% to 8% in a tenth of a second),
// while separate clicks still zoom a step each. Clicked through in the real app: run with
// `python3 serve.py` going, then: node tests/ui-wheel-stream.js
// (needs Playwright: NODE_PATH=$(npm root -g) if it's installed globally). Exits 1 on a failure.
const { chromium } = require('playwright');
const path = require('path');

const URL = 'http://127.0.0.1:8765/index.html';
const PDF = path.join(__dirname, '..', 'samples', 'sample-plan.pdf');
let failed = 0;
const check = (ok, name, info) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${info ? ` (${info})` : ''}`); if (!ok) failed++; };

(async () => {
  const b = await chromium.launch();
  const p = await b.newPage({ viewport: { width: 1400, height: 800 } });
  p.on('pageerror', (e) => { console.log('page error:', e.message); failed++; });
  await p.addInitScript(() => {
    localStorage.setItem('planmark.wheelMode', JSON.stringify('zoom'));
    localStorage.setItem('planmark.wheelStep', JSON.stringify('fast')); // 1.3× a click
    window.__wheelPad = false; // (what the Mac app says for a mouse wheel)
  });
  await p.goto(URL);
  await p.setInputFiles('#fileInput', PDF);
  await p.waitForTimeout(3000);
  const later = p.locator('button[value=later]');
  if (await later.isVisible()) { await later.click(); await p.waitForTimeout(500); }
  const box = await p.locator('#viewer').boundingBox();
  const cx = box.x + box.width / 2, cy = box.y + box.height / 2;
  const zoom = async () => parseFloat(await p.locator('#zoomLabel').textContent());
  // events: [dy, ms to wait before it]; then waits for the zoom to settle and gives the zoom ratio.
  const send = async (events) => {
    const z0 = await zoom();
    await p.evaluate(async ({ cx, cy, events }) => {
      const v = document.querySelector('#viewer');
      for (const [dy, wait] of events) {
        if (wait) await new Promise((r) => setTimeout(r, wait));
        v.dispatchEvent(new WheelEvent('wheel', { bubbles: true, cancelable: true, deltaY: dy, deltaMode: 0, clientX: cx, clientY: cy }));
      }
    }, { cx, cy, events });
    await p.waitForTimeout(600);
    return (await zoom()) / z0;
  };
  const steps = (k) => Math.round(Math.log(k) / Math.log(1.3));
  // One click of a smooth-scrolling wheel: 12 small events 4 ms apart (48 in all).
  const smooth = Array.from({ length: 12 }, (_, i) => [-4, i ? 4 : 0]);
  let k = await send(smooth);
  check(steps(k) === 1, 'a smooth-scrolling click zooms one step in', `${steps(k)} steps`);
  k = await send(smooth.map(([dy, w]) => [-dy, w]));
  check(steps(k) === -1, 'and one step out', `${steps(k)} steps`);
  // Three separate slow clicks (12 each, 150 ms apart): three steps.
  k = await send([[-12, 0], [-12, 150], [-12, 150]]);
  check(steps(k) === 3, 'separate clicks zoom a step each', `${steps(k)} steps`);
  // A fast spin's flood: 25 big events about 4 ms apart. Before: 25 steps (1.3^25). Now at most one
  // step per 50 ms of the flood (however long the browser took to send it).
  const flood = Array.from({ length: 25 }, (_, i) => [200, i ? 3 : 0]);
  const t0 = Date.now();
  k = await send(flood);
  const most = 1 + Math.floor((Date.now() - t0 - 600) / 50);
  check(steps(k) <= -1 && -steps(k) <= most, 'a quick spin zooms steadily, not 25 steps at once', `${steps(k)} steps, at most ${most}`);
  // A big click then a tiny tail 20 ms apart for 60 ms (inside the stream): still one step, the click's size
  // isn't counted again.
  k = await send([[-150, 0], [-1, 20], [-1, 20], [-1, 20]]);
  check(steps(k) === 1, 'a big click and its small tail zoom one step', `${steps(k)} steps`);
  await b.close();
  process.exit(failed ? 1 : 0);
})();
