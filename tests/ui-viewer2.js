// The new page viewer (Preferences › Mouse & zoom › New page viewer): with many markups a pinch keeps
// up (markups scaled as drawn, not built again each step), they're built again once it stops, and the
// page never goes blank while zooming.
// Run with serve.py running: node tests/ui-viewer2.js
const { chromium } = require('playwright');
const path = require('path');
const URL = process.env.PM_URL || 'http://127.0.0.1:8765/index.html';
const PDF = process.argv[2] || path.join(__dirname, '..', 'samples', 'sample-plan.pdf');
const N = 1500;
let failed = 0;
const check = (ok, name, info = '') => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${info ? ` (${info})` : ''}`); if (!ok) failed++; };
(async () => {
  const b = await chromium.launch();
  const ctx = await b.newContext({ viewport: { width: 1432, height: 786 }, deviceScaleFactor: 2 });
  await ctx.addInitScript(() => localStorage.setItem('planmark.viewer2', 'true'));
  const p = await ctx.newPage();
  p.on('pageerror', (e) => { console.log('page error:', e.message); failed++; });
  await p.goto(URL);
  await p.setInputFiles('#fileInput', PDF);
  await p.waitForTimeout(3000);
  const later = p.locator('button[value=later]');
  if (await later.isVisible()) { await later.click(); await p.waitForTimeout(500); }
  // Markups made the way an AI app makes them (the same as drawn by hand once made).
  const made = await p.evaluate(async (N) => {
    const call = (id, method, params) => window.planmarkMCP.handle(JSON.stringify({ jsonrpc: '2.0', id, method, params }));
    await call(1, 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } });
    const markups = [];
    for (let i = 0; i < N; i++) {
      const x = 40 + (i % 50) * 30, y = 40 + Math.floor(i / 50) * 30;
      const k = i % 4;
      if (k === 0) markups.push({ type: 'rect', page: 1, rect: [x, y, x + 20, y + 14] });
      else if (k === 1) markups.push({ type: 'cloud', page: 1, points: [[x, y], [x + 20, y], [x + 20, y + 16], [x, y + 16]] });
      else if (k === 2) markups.push({ type: 'polyline', page: 1, points: [[x, y], [x + 10, y + 14], [x + 20, y + 4]] });
      else markups.push({ type: 'text', page: 1, points: [[x, y + 12]], text: `N${i}` });
    }
    await call(2, 'tools/call', { name: 'create_markups', arguments: { markups } });
    return window.planmark.state.items.length;
  }, N);
  check(made >= N, 'markups made', String(made));
  await p.waitForTimeout(1500);
  const box = await p.locator('#viewer').boundingBox();
  const r = await p.evaluate(async ({ x, y }) => {
    const v = document.querySelector('#viewer');
    const frame = () => new Promise((res) => requestAnimationFrame(res));
    const fire = (t, s) => { const e = new Event(t, { bubbles: true, cancelable: true }); Object.assign(e, { scale: s, clientX: x, clientY: y }); v.dispatchEvent(e); };
    const pg = document.querySelector('.page');
    const sv = pg.querySelector('svg.overlay');
    const out = { steps: [], blank: 0, scaled: 0 };
    fire('gesturestart', 1);
    let t = performance.now();
    for (let i = 1; i <= 24; i++) {
      fire('gesturechange', 1 + 2 * i / 24);
      await frame();
      const n = performance.now(); out.steps.push(n - t); t = n;
      if (![...pg.querySelectorAll('canvas')].some((c) => c.width > 0 && c.isConnected)) out.blank++;
      // (scaled by viewBox, or, this many markups, as a whole layer by a CSS transform)
      if (sv.getAttribute('viewBox') || /scale/.test(sv.style.transform)) out.scaled++;
    }
    fire('gestureend', 3);
    await new Promise((res) => setTimeout(res, 1500));
    out.after = sv.getAttribute('viewBox') || sv.style.transform || null;
    out.nodes = sv.childElementCount;
    out.steps.sort((a, b) => a - b);
    out.median = Math.round(out.steps[out.steps.length >> 1]);
    return out;
  }, { x: box.x + box.width / 2, y: box.y + box.height / 2 });
  check(r.blank === 0, 'the page is never blank while zooming', `${r.blank} blank steps`);
  check(r.scaled >= 20, 'markups are scaled as drawn while the pinch goes on', `${r.scaled} of 24 steps`);
  check(r.after == null && r.nodes > 0, 'markups are drawn again for the zoom once it stops');
  // (Chromium here: ~85 ms a step when every markup was built again at each step)
  check(r.median < 50, 'a pinch over 1,500 markups keeps up', `median ${r.median} ms a step`);
  await b.close();
  process.exit(failed ? 1 : 0);
})();
