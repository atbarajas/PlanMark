// window.planmark.viewSettled (what tools/view-bench.js times "sharp again" by) must only say settled
// when the view really is sharp, by the renderer's own rules. Checked in both viewers:
// - a light sheet zoomed in deep (its whole picture rough on purpose): settled once its sharp part is
//   drawn; not settled with that part hidden, covering only part of the view, or drawn for another
//   screen scale (devicePixelRatio changed, its redraw held back)
// - a heavy sheet's kept pictures: settled once drawn; not with one hidden or covering only part
// - on a 4x screen, where the canvas size limit keeps the sharp part below the screen's scale: settled,
//   with the cap named in `caps` (light and heavy sheets), not reported as pending forever
// Run with `python3 serve.py` going, then: node tests/ui-view-settled.js
const { chromium } = require('playwright');
const path = require('path');
const bench = require('../tools/view-bench.js');

const URL = 'http://127.0.0.1:8765';
const FILE = path.join(__dirname, '..', 'samples', 'sheet-links-test.pdf');
let failed = 0;
let prefix = '';
const check = (ok, name, info) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${prefix}${name}${info ? ` (${info})` : ''}`); if (!ok) failed++; };

async function open(b, viewer, scale = 1, size = { width: 1600, height: 1000 }) {
  const ctx = await b.newContext({ viewport: size, deviceScaleFactor: scale });
  const p = await ctx.newPage();
  p.on('pageerror', (e) => { console.log(`${prefix}page error:`, e.message); failed++; });
  await bench.openDoc(p, { url: URL, file: FILE, viewer, markups: 0 });
  await bench.setMode(p, 'single');
  return { ctx, p };
}
const settled = (p, ms = 15000) => p.waitForFunction(() => window.planmark.viewSettled().settled, null, { timeout: ms }).then(() => true, () => false);
const state = (p) => p.evaluate(() => window.planmark.viewSettled());
// Zoom the current page to `times` its fitted zoom around its middle (heavy: treated as a heavy sheet).
const zoomIn = (p, times, heavy = false) => p.evaluate(({ times, heavy }) => {
  const st = window.planmark.state;
  const pv = st.pages[st.currentPage];
  if (heavy) { pv.heavy = true; pv.renderedZoom = 0; }
  const v = document.querySelector('#viewer').getBoundingClientRect();
  const fit = window.planmark.benchView({ page: st.currentPage, zoom: st.zoom, clientX: 0, clientY: 0 }).fitPage;
  return window.planmark.benchView({ page: st.currentPage, zoom: fit * times, fx: 0.5, fy: 0.5, clientX: v.left + v.width / 2, clientY: v.top + v.height / 2 });
}, { times, heavy });
// From now on, each kept (zoomed-in) picture finishes at half its size: drawn, but not sharp enough.
const halfSharp = (p, axes = 'wh') => p.evaluate((axes) => {
  window.__renderGate = (pv, canvas, opts, raw) => {
    const t = raw(pv, canvas, opts);
    return { promise: t.promise.then((v) => { if (canvas !== pv.canvas) { if (axes.includes('w')) canvas.width = Math.max(1, canvas.width >> 1); if (axes.includes('h')) canvas.height = Math.max(1, canvas.height >> 1); } return v; }), cancel: () => t.cancel?.() };
  };
  const st = window.planmark.state;
  const pv = st.pages[st.currentPage];
  for (const e of pv.dcache || []) e.canvas.remove();
  pv.dcache = [];
}, axes);
// The kept pictures there now: all finished (the app's own drawing records) and shown, none drawing.
const keptDone = (p) => p.evaluate(() => {
  const st = window.planmark.state;
  const pv = st.pages[st.currentPage];
  const on = (pv.dcache || []).filter((e) => e.canvas.isConnected);
  return { n: on.length, drawn: on.every((e) => window.planmark.canvasDrawn(e.canvas)), drawing: window.planmark.viewSettled().pending.filter((x) => /drawing|to start/.test(x)) };
});
const cur = (p, fn) => p.evaluate(`(() => { const st = window.planmark.state; const pv = st.pages[st.currentPage]; return (${fn})(pv); })()`);

async function run(b, viewer) {
  prefix = `[${viewer} viewer] `;
  let { ctx, p } = await open(b, viewer);
  check(await settled(p), 'opened: settled');

  // ---- a light sheet, deep in ----
  await zoomIn(p, 14);
  const ok = await settled(p);
  const lt = await cur(p, '(pv) => ({ lowRes: pv.lowRes, heavy: pv.heavy, detail: !!pv.detail })');
  check(ok && lt.lowRes && lt.heavy === false && lt.detail, 'light sheet deep in: rough whole picture + sharp part, settled', JSON.stringify({ ok, ...lt, s: await state(p) }));
  await cur(p, "(pv) => { pv.detail.style.display = 'none'; }");
  let s = await state(p);
  check(!s.settled && /sharp part hidden/.test(s.pending.join()), 'its sharp part hidden: not settled', s.pending.join());
  await cur(p, "(pv) => { pv.detail.style.display = ''; pv.__w = pv.detail.style.width; pv.detail.style.width = '1%'; }");
  s = await state(p);
  check(!s.settled && /doesn't cover/.test(s.pending.join()), 'its sharp part covering only part of the view: not settled', s.pending.join());
  await cur(p, '(pv) => { pv.detail.style.width = pv.__w; pv.__x1 = pv.detail.dataset.x1; pv.detail.dataset.x1 = String(+pv.detail.dataset.x0 + 5); }');
  s = await state(p);
  check(!s.settled && /doesn't cover/.test(s.pending.join()), '... or drawn for only part of what the renderer covers: not settled', s.pending.join());
  await cur(p, '(pv) => { pv.detail.dataset.x1 = pv.__x1; }');
  check((await state(p)).settled, 'put back: settled');
  // The screen's scale changes (a window moved to a sharper screen), redraws held back: not settled.
  await p.evaluate(() => { window.__renderGate = () => ({ promise: new Promise(() => {}), cancel() {} }); });
  const cdp = await ctx.newCDPSession(p);
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1600, height: 1000, deviceScaleFactor: 2, mobile: false });
  await p.waitForTimeout(300);
  s = await state(p);
  check(s.dpr === 2 && !s.settled, 'screen scale now 2x, nothing redrawn yet: not settled', JSON.stringify({ dpr: s.dpr, pending: s.pending }));
  await p.evaluate(() => { delete window.__renderGate; window.planmark.state.pages.forEach((pv) => { pv.renderedZoom = 0; }); window.dispatchEvent(new Event('resize')); });
  await zoomIn(p, 14.01);
  check(await settled(p), '... drawn again for 2x: settled', (await state(p)).pending.join());
  await cdp.send('Emulation.clearDeviceMetricsOverride');
  await ctx.close();

  // ---- a heavy sheet's kept pictures ----
  ({ ctx, p } = await open(b, viewer));
  await zoomIn(p, 6, true);
  const hk = await settled(p);
  const hv = await cur(p, '(pv) => ({ lowRes: pv.lowRes, kept: (pv.dcache || []).filter((e) => e.canvas.isConnected).length })');
  check(hk && hv.lowRes && hv.kept > 0, 'heavy sheet: kept sharp pictures drawn, settled', JSON.stringify({ hk, ...hv, s: await state(p) }));
  await cur(p, "(pv) => { for (const e of pv.dcache) if (e.canvas.isConnected) e.canvas.style.visibility = 'hidden'; }");
  s = await state(p);
  check(!s.settled && /not drawn at this zoom step/.test(s.pending.join()), 'its kept pictures hidden: not settled', s.pending.join());
  await cur(p, "(pv) => { for (const e of pv.dcache) { e.canvas.style.visibility = ''; e.__f = e.f; e.f = [e.f[0], e.f[1], (e.f[0] + e.f[2]) / 2, e.f[3]]; } }");
  s = await state(p);
  check(!s.settled && /not drawn at this zoom step/.test(s.pending.join()), 'its kept pictures covering only part of the view: not settled', s.pending.join());
  await cur(p, '(pv) => { for (const e of pv.dcache) e.f = e.__f; }');
  check((await state(p)).settled, 'put back: settled');
  // Where the kept pictures actually sit on screen counts, not only what they say they cover.
  await cur(p, "(pv) => { for (const e of pv.dcache) if (e.canvas.isConnected) { e.__css = e.canvas.style.cssText; e.canvas.style.width = '1%'; } }");
  s = await state(p);
  check(!s.settled && /not drawn at this zoom step/.test(s.pending.join()), 'its kept pictures shrunk on screen to 1% wide: not settled', s.pending.join());
  await cur(p, "(pv) => { for (const e of pv.dcache) if (e.__css != null) { e.canvas.style.cssText = e.__css; e.canvas.style.transform = 'translate(40px, 0)'; } }");
  s = await state(p);
  check(!s.settled && /not drawn at this zoom step/.test(s.pending.join()), '... or moved 40 px off their place: not settled', s.pending.join());
  await cur(p, '(pv) => { for (const e of pv.dcache) if (e.__css != null) e.canvas.style.cssText = e.__css; }');
  check((await state(p)).settled, 'put back: settled');
  // Kept pictures finished but drawn at half the sharpness they are shown at: not settled.
  await halfSharp(p);
  await zoomIn(p, 6.5, true);
  await p.waitForTimeout(2500);
  s = await state(p);
  let kd = await keptDone(p);
  check(kd.n > 0 && kd.drawn && !kd.drawing.length, '... (those kept pictures are all finished and shown, nothing still drawing)', JSON.stringify(kd));
  check(!s.settled && /not drawn at this zoom step/.test(s.pending.join()), 'kept pictures finished at half the sharpness needed: not settled', s.pending.join());
  // ... or at half the height only.
  await halfSharp(p, 'h');
  await zoomIn(p, 6.6, true);
  await p.waitForTimeout(2500);
  s = await state(p);
  kd = await keptDone(p);
  check(kd.n > 0 && kd.drawn && !kd.drawing.length && !s.settled && /not drawn at this zoom step/.test(s.pending.join()), 'kept pictures finished at full width but half height: not settled', JSON.stringify({ kd, pending: s.pending }));
  await ctx.close();

  // ---- the page itself hidden, or no page in view ----
  ({ ctx, p } = await open(b, viewer));
  await cur(p, "(pv) => { pv.el.style.display = 'none'; }");
  s = await state(p);
  check(!s.settled && /hidden \(no size\)/.test(s.pending.join()), 'Single page: the page shown hidden (display none): not settled', s.pending.join());
  await cur(p, "(pv) => { pv.el.style.display = ''; pv.el.style.contentVisibility = 'hidden'; }");
  s = await state(p);
  check(!s.settled && /hidden/.test(s.pending.join()), '... its content hidden (content-visibility): not settled', s.pending.join());
  await cur(p, "(pv) => { pv.el.style.contentVisibility = ''; }");
  await bench.setMode(p, 'continuous');
  await settled(p);
  await p.evaluate(() => { document.querySelector('#viewer .pages').style.transform = 'translateY(50000px)'; });
  s = await state(p);
  check(!s.settled && s.pending.includes('no page in view'), 'Continuous: every page moved out of the view: not settled, "no page in view"', s.pending.join());
  await ctx.close();

  // ---- a 4x screen: the canvas size limit caps the sharpness ----
  ({ ctx, p } = await open(b, viewer, 4, { width: 2400, height: 1500 })); // (big enough that the view's sharp part passes the canvas limit)
  await zoomIn(p, 14);
  const ck = await settled(p, 30000);
  s = await state(p);
  check(ck && s.caps.some((c) => /sharp part at .*canvas limit/.test(c)), 'light sheet on a 4x screen: settled, the canvas limit named', JSON.stringify({ ck, pending: s.pending, caps: s.caps }));
  await zoomIn(p, 8, true);
  const hc = await settled(p, 30000);
  s = await state(p);
  check(hc && s.caps.some((c) => /kept picture at .*canvas limit/.test(c)), 'heavy sheet on a 4x screen: settled, the canvas limit named', JSON.stringify({ hc, pending: s.pending, caps: s.caps }));
  // Capped kept pictures drawn below even the capped sharpness: not settled (the cap isn't a free pass).
  await halfSharp(p);
  await zoomIn(p, 8.5, true);
  await p.waitForTimeout(4000);
  s = await state(p);
  const kc = await keptDone(p);
  check(kc.n > 0 && kc.drawn && !kc.drawing.length, '... (those capped kept pictures are all finished and shown, nothing still drawing)', JSON.stringify(kc));
  check(!s.settled && !s.caps.length && /not drawn at this zoom step/.test(s.pending.join()), '... its capped kept pictures finished at half that: not settled', JSON.stringify({ pending: s.pending, caps: s.caps }));
  await ctx.close();
}

(async () => {
  const b = await chromium.launch();
  for (const v of ['old', 'new']) await run(b, v);
  await b.close();
  console.log(failed ? `\n${failed} failed` : '\nall passed');
  process.exit(failed ? 1 : 0);
})();
