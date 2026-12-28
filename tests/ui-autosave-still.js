// The recovery copy (autosave) waits until the drawing is left still: making and handing over a copy of
// a big set held a zoom going on at the time for a moment (a periodic "hiccup" while working).
// Here: markups are drawn, then the view is zoomed for 9 s (past the 5 s pause after an edit): no copy
// is made while zooming and no frame is held up; once it's left still the copy is written.
// Run with `python3 serve.py` going: node tests/ui-autosave-still.js [pdf]
// (needs Playwright: NODE_PATH=$(npm root -g) if it's installed globally).
const { chromium } = require('playwright');
const path = require('path');

const URL = 'http://127.0.0.1:8765/index.html';
const PDF = process.argv[2] || path.join(__dirname, '..', 'samples', 'scanned-sample.pdf');
let failed = 0;
const check = (ok, name, info) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${info ? ` (${info})` : ''}`); if (!ok) failed++; };

(async () => {
  const b = await chromium.launch();
  const p = await b.newPage({ viewport: { width: 1600, height: 900 } });
  p.on('pageerror', (e) => { console.log('page error:', e.message); failed++; });
  // Every recovery copy handed over, and when.
  await p.addInitScript(() => {
    window.__copies = [];
    const of = window.fetch;
    window.fetch = function (u, o) {
      if (String(u).includes('__host') && String(o?.body || '').includes('"recoverySave"')) window.__copies.push(performance.now());
      return of.apply(this, arguments);
    };
  });
  await p.goto(URL);
  const later = p.locator('button[value=later]');
  await p.waitForTimeout(800);
  if (await later.isVisible()) await later.click();
  await p.setInputFiles('#fileInput', PDF);
  await p.waitForTimeout(3000);
  if (await later.isVisible()) await later.click();
  const box = await p.locator('#viewer').boundingBox();
  for (let i = 0; i < 3; i++) {
    await p.keyboard.press('r');
    await p.mouse.move(box.x + 200 + i * 60, box.y + 200); await p.mouse.down();
    await p.mouse.move(box.x + 250 + i * 60, box.y + 260, { steps: 4 }); await p.mouse.up();
  }
  await p.keyboard.press('Escape');
  const r = await p.evaluate(async ({ box }) => {
    const v = document.querySelector('#viewer');
    const x = box.x + box.width / 2, y = box.y + box.height / 2;
    const start = performance.now();
    let last = start, worst = 0, n = 0, dir = -4;
    while (performance.now() - start < 9000) {
      await new Promise((res) => requestAnimationFrame(res));
      const now = performance.now();
      worst = Math.max(worst, now - last);
      last = now;
      if (++n % 60 === 0) dir = -dir;
      v.dispatchEvent(new WheelEvent('wheel', { bubbles: true, cancelable: true, ctrlKey: true, deltaY: dir, deltaMode: 0, clientX: x, clientY: y }));
    }
    const during = window.__copies.filter((t) => t >= start).length;
    const stop = performance.now();
    while (performance.now() - stop < 6000 && !window.__copies.some((t) => t >= stop)) await new Promise((res) => setTimeout(res, 100));
    const after = window.__copies.find((t) => t >= stop);
    return { during, worst: Math.round(worst), after: after == null ? null : Math.round(after - stop) };
  }, { box });
  check(r.during === 0, 'no recovery copy is made while zooming', `${r.during} made`);
  check(r.worst < 200, 'no frame held up while zooming', `longest ${r.worst} ms`);
  check(r.after != null && r.after >= 1400, 'the copy is made once the drawing is left still', r.after == null ? 'none' : `${r.after} ms after`);
  await b.close();
  console.log(failed ? `${failed} failed` : 'all ok');
  process.exit(failed ? 1 : 0);
})();
