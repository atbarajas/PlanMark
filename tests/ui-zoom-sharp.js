// After a zoom ends, the sheet sharpens right away (it used to wait ~0.15 s more after a pinch and
// ~0.3 s after Ctrl + scroll, which showed as a blur). Clicked through in the real app: run with
// `python3 serve.py` going, then: node tests/ui-zoom-sharp.js [file.pdf]
// (needs Playwright: NODE_PATH=$(npm root -g) if it's installed globally). Exits 1 on a failure.
const { chromium } = require('playwright');
const path = require('path');

const URL = 'http://127.0.0.1:8765/index.html';
const PDF = process.argv[2] || path.join(__dirname, '..', 'samples', 'sample-plan.pdf');
let failed = 0;
const check = (ok, name, info) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${info ? ` (${info})` : ''}`); if (!ok) failed++; };

(async () => {
  const b = await chromium.launch();
  const p = await b.newPage({ viewport: { width: 1432, height: 786 }, deviceScaleFactor: 2 });
  p.on('pageerror', (e) => { console.log('page error:', e.message); failed++; });
  await p.goto(URL);
  await p.setInputFiles('#fileInput', PDF);
  await p.waitForTimeout(3000);
  const later = p.locator('button[value=later]'); // (Recover unsaved work? from an earlier run)
  if (await later.isVisible()) { await later.click(); await p.waitForTimeout(500); }
  // Each new page picture (canvas) put in: when it landed.
  await p.evaluate(() => {
    window.__landed = [];
    new MutationObserver((ms) => { for (const m of ms) for (const n of m.addedNodes) if (n.tagName === 'CANVAS') window.__landed.push(performance.now()); })
      .observe(document.querySelector('#viewer'), { childList: true, subtree: true });
  });
  const box = await p.locator('#viewer').boundingBox();
  const cx = box.x + box.width / 2, cy = box.y + box.height / 2;
  // A Mac pinch (the gesture events Safari sends): ms from the fingers lifting to the last picture.
  // hold: ms the fingers stay still before lifting.
  const pinch = (to, hold = 0) => p.evaluate(async ({ cx, cy, to, hold }) => {
    const v = document.querySelector('#viewer');
    const fire = (t, s) => { const e = new Event(t, { bubbles: true, cancelable: true }); Object.assign(e, { scale: s, clientX: cx, clientY: cy }); v.dispatchEvent(e); };
    fire('gesturestart', 1);
    for (let i = 1; i <= 14; i++) { fire('gesturechange', 1 + (to - 1) * i / 14); await new Promise((r) => requestAnimationFrame(r)); }
    if (hold) await new Promise((r) => setTimeout(r, hold));
    window.__landed = [];
    const t0 = performance.now();
    fire('gestureend', to);
    await new Promise((r) => setTimeout(r, 1000));
    return window.__landed.length ? Math.round(window.__landed[window.__landed.length - 1] - t0) : null;
  }, { cx, cy, to, hold });
  // Ctrl + scroll zooming: ms from the last step to the last picture.
  const wheel = (dir) => p.evaluate(async ({ cx, cy, dir }) => {
    const v = document.querySelector('#viewer');
    for (let i = 0; i < 12; i++) { v.dispatchEvent(new WheelEvent('wheel', { bubbles: true, cancelable: true, ctrlKey: true, deltaY: dir * 4, deltaMode: 0, clientX: cx, clientY: cy })); await new Promise((r) => requestAnimationFrame(r)); }
    window.__landed = [];
    const t0 = performance.now();
    await new Promise((r) => setTimeout(r, 1000));
    return window.__landed.length ? Math.round(window.__landed[window.__landed.length - 1] - t0) : null;
  }, { cx, cy, dir });
  const med = (a) => { const s = a.filter((x) => x != null).sort((x, y) => x - y); return s[s.length >> 1]; };
  const pin = [], wh = [];
  for (let i = 0; i < 3; i++) { pin.push(await pinch(1.5)); pin.push(await pinch(0.66)); }
  for (let i = 0; i < 3; i++) { wh.push(await wheel(-1)); wh.push(await wheel(1)); }
  check(pin.every((x) => x != null), 'a pinch redraws the sheet', pin.join(' '));
  check(med(pin) < 100, 'a pinch sharpens without a wait', `median ${med(pin)} ms, was ~170`);
  check(wh.every((x) => x != null), 'Ctrl + scroll redraws the sheet', wh.join(' '));
  check(med(wh) < 260, 'Ctrl + scroll sharpens once the scrolling stops', `median ${med(wh)} ms, was ~325`);
  // The picture on screen is drawn for the zoom shown (not a stretched one): the whole-page picture,
  // or on a sheet too big for one, the sharp close-up of the part on screen over it.
  const sharp = () => p.evaluate(() => {
    const pg = document.querySelector('.page'); const r = pg.getBoundingClientRect(); const dpr = devicePixelRatio;
    const base = [...pg.querySelectorAll('canvas')].find((c) => !c.classList.contains('detail'));
    if (base && Math.abs(base.width / dpr - r.width) < 3) return 'whole';
    const d = pg.querySelector('canvas.detail'); if (!d) return null;
    const k = r.width / pg.offsetWidth; // (1 unless magnified)
    return Math.abs(d.width / dpr - d.getBoundingClientRect().width / k) < 3 ? 'close-up' : null;
  });
  check(await sharp(), 'the picture fits the page at the zoom shown');
  // Fingers held still a moment before lifting: still sharpens (and promptly). Laid out at every step,
  // the sheet may already be sharp before the fingers lift (no new picture then: none needed).
  const held = [await pinch(1.5, 250), await pinch(0.66, 250)];
  check(held.every((x) => x == null || x < 100), 'a pinch held before lifting sharpens without a wait', held.map((x) => x ?? 'sharp already').join(', '));
  check(await sharp(), 'held pinch: the picture fits the page at the zoom shown');
  // Zoomed far in, where a sheet is too big for one picture: the sharp close-up comes promptly.
  for (let i = 0; i < 3; i++) await pinch(1.9);
  const deep = await pinch(1.9);
  const how = await sharp();
  check(how === 'close-up', 'zoomed far in: drawn as a sharp close-up', `${how}, ${deep} ms`);
  check(deep != null && deep < 250, 'zoomed far in: the close-up comes without the scroll wait', `${deep} ms`);
  await b.close();
  process.exit(failed ? 1 : 0);
})();
