// Every way of zooming lays the pages out at once, with the spot under the pointer (or the fingers)
// kept there: a Mac pinch, Ctrl + scroll (a trackpad's pinch elsewhere) and a mouse wheel. Never shown
// magnified (a CSS scale) in between: in the Mac app that in-between lost the spot and blanked the
// drawing. Clicked through in the real app: run with `python3 serve.py` going, then:
// node tests/ui-zoom-simple.js (needs Playwright: NODE_PATH=$(npm root -g) if it's installed globally).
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
  await p.goto(URL);
  await p.setInputFiles('#fileInput', PDF);
  await p.waitForTimeout(3000);
  const later = p.locator('button[value=later]');
  if (await later.isVisible()) { await later.click(); await p.waitForTimeout(500); }
  const box = await p.locator('#viewer').boundingBox();
  // kind: 'pinch' (Safari's gesture events, scale to) or 'ctrl' (Ctrl + small scroll steps, dy each).
  // Every frame: any magnifying, and how far the spot that was under the pointer has moved from it.
  const zoom = (kind, amount, fx = 0.8, fy = 0.8) => p.evaluate(async ({ box, kind, amount, fx, fy }) => {
    const v = document.querySelector('#viewer');
    const pages = document.querySelector('#pages');
    const pg = document.querySelector('.page');
    const x = box.x + box.width * fx, y = box.y + box.height * fy;
    const spot = () => { const r = pg.getBoundingClientRect(); return [(x - r.left) / r.width, (y - r.top) / r.height]; };
    const want = spot();
    let on = true, magnified = 0, worst = 0;
    const tick = () => {
      if (!on) return;
      if (pages.style.transform) magnified++;
      const [a, c] = spot();
      worst = Math.max(worst, Math.abs(a - want[0]) * pg.offsetWidth, Math.abs(c - want[1]) * pg.offsetHeight);
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
    const frame = () => new Promise((r) => requestAnimationFrame(r));
    const z0 = parseFloat(document.querySelector('#zoomLabel').textContent);
    if (kind === 'pinch') {
      const fire = (t, s) => { const e = new Event(t, { bubbles: true, cancelable: true }); Object.assign(e, { scale: s, clientX: x, clientY: y }); v.dispatchEvent(e); };
      fire('gesturestart', 1);
      for (let i = 1; i <= 14; i++) { fire('gesturechange', 1 + (amount - 1) * i / 14); await frame(); }
      fire('gestureend', amount);
    } else {
      for (let i = 0; i < 14; i++) { v.dispatchEvent(new WheelEvent('wheel', { bubbles: true, cancelable: true, ctrlKey: true, deltaY: amount, deltaMode: 0, clientX: x, clientY: y })); await frame(); }
    }
    await new Promise((r) => setTimeout(r, 600));
    on = false;
    return { magnified, worst: Math.round(worst), k: parseFloat(document.querySelector('#zoomLabel').textContent) / z0 };
  }, { box, kind, amount, fx, fy });
  // In far enough first (the whole sheet in the window is centred, so its spot can't stay put).
  await zoom('pinch', 3, 0.5, 0.5);
  for (const [kind, amount, name] of [['pinch', 2.5, 'a pinch in'], ['pinch', 0.5, 'a pinch out'], ['ctrl', -6, 'Ctrl + scroll in'], ['ctrl', 6, 'Ctrl + scroll out']]) {
    const r = await zoom(kind, amount);
    check(Math.abs(r.k - 1) > 0.2, `${name} zooms`, `x${r.k.toFixed(2)}`);
    check(r.magnified === 0, `${name}: never shown magnified`, `${r.magnified} frames`);
    check(r.worst <= 2, `${name}: the spot under the pointer stays under it`, `${r.worst} px off`);
  }
  // Panned in the middle of a scroll-zoom (before it settles), the pointer not moved: the next steps zoom
  // around what's under the pointer now, not snap back to where the pan started.
  const panned = await p.evaluate(async ({ box }) => {
    const v = document.querySelector('#viewer');
    const pg = document.querySelector('.page');
    const x = box.x + box.width * 0.6, y = box.y + box.height * 0.6;
    const frame = () => new Promise((r) => requestAnimationFrame(r));
    const step = (dy) => v.dispatchEvent(new WheelEvent('wheel', { bubbles: true, cancelable: true, ctrlKey: true, deltaY: dy, deltaMode: 0, clientX: x, clientY: y }));
    const spot = () => { const r = pg.getBoundingClientRect(); return [(x - r.left) / r.width, (y - r.top) / r.height]; };
    for (let i = 0; i < 4; i++) { step(-6); await frame(); }
    await frame();
    v.scrollLeft += 150; v.scrollTop += 120;
    await frame();
    const want = spot();
    for (let i = 0; i < 4; i++) { step(-6); await frame(); }
    await new Promise((r) => setTimeout(r, 400));
    const got = spot();
    return Math.round(Math.max(Math.abs(got[0] - want[0]) * pg.offsetWidth, Math.abs(got[1] - want[1]) * pg.offsetHeight));
  }, { box });
  check(panned <= 2, 'a pan in the middle of Ctrl + scroll zooming is kept', `${panned} px off`);
  await b.close();
  process.exit(failed ? 1 : 0);
})();
