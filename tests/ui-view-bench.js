// tools/view-bench.js must never report a number it didn't measure. Checked here, against the real app:
// - blank frames: a page in sight with its sheet hidden as "far" (.page.far), hidden by an ancestor
//   (visibility, display), faded to nothing (opacity), or showing a canvas with no finished drawing,
//   is blank; a normally drawn page is not; a sheet made far in the middle of a gesture is counted
// - time to sharp: drawings held back after the fingers lift time out and fail (no number), and
//   so does a starting view that never finishes drawing
// - gestures: one held at the zoom limit, one that barely zooms, one with no relayout logged, a
//   failed view mode switch, and a starting zoom the limits don't allow are all rejected
// - baselines: another schema, PDF, setting or version of the benchmark isn't compared
// Run with `python3 serve.py` going, then: node tests/ui-view-bench.js
// (needs Playwright: NODE_PATH=$(npm root -g) if it's installed globally).
const { chromium } = require('playwright');
const path = require('path');
const bench = require('../tools/view-bench.js');

const URL = 'http://127.0.0.1:8765';
let failed = 0;
const check = (ok, name, info) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${info ? ` (${info})` : ''}`); if (!ok) failed++; };

(async () => {
  const b = await chromium.launch();
  const p = await b.newPage({ viewport: { width: 1600, height: 1000 } });
  p.on('pageerror', (e) => { console.log('page error:', e.message); failed++; });
  const doc = await bench.openDoc(p, { url: URL, file: path.join(__dirname, '..', 'samples', 'sheet-links-test.pdf'), viewer: 'old', markups: 0 });
  await bench.setMode(p, 'single');
  const box = await p.locator('#viewer').boundingBox();
  await p.waitForFunction(() => window.planmark.viewSettled().settled, null, { timeout: 10000 });

  // ---- blank frames ----
  const blank = (setup, undo) => p.evaluate(({ setup, undo }) => {
    const st = window.planmark.state;
    const pv = st.pages[st.currentPage];
    new Function('pv', setup)(pv); // eslint-disable-line no-new-func
    const r = window.__benchBlankNow();
    new Function('pv', undo)(pv); // eslint-disable-line no-new-func
    return r;
  }, { setup, undo });
  check((await blank('', '')) === null, 'a drawn page in sight is not blank');
  let r = await blank("pv.el.classList.add('far')", "pv.el.classList.remove('far')");
  check(r?.why === 'picture hidden', 'a page in sight hidden as far (.page.far) is blank', JSON.stringify(r));
  r = await blank("document.querySelector('#pages').style.visibility = 'hidden'", "document.querySelector('#pages').style.visibility = ''");
  check(!!r, 'hidden by an ancestor (visibility) is blank', JSON.stringify(r));
  r = await blank("pv.el.parentElement.style.opacity = '0'", "pv.el.parentElement.style.opacity = ''");
  check(!!r, 'faded to nothing by an ancestor (opacity) is blank', JSON.stringify(r));
  r = await blank("pv.canvas.style.display = 'none'; pv.el.querySelectorAll('canvas.detail').forEach((c) => { c.style.display = 'none'; })", "pv.canvas.style.display = ''; pv.el.querySelectorAll('canvas.detail').forEach((c) => { c.style.display = ''; })");
  check(!!r, 'its picture hidden (display) is blank', JSON.stringify(r));
  r = await blank("pv.__c = pv.canvas; const c = document.createElement('canvas'); c.width = pv.canvas.width; c.height = pv.canvas.height; pv.canvas.replaceWith(c); pv.__n = c;", 'pv.__n.replaceWith(pv.__c);');
  check(r?.why === 'no finished picture', 'a canvas with no finished drawing is blank', JSON.stringify(r));
  // Stacking: an unfinished canvas on top hides the finished page under it (PDF.js fills white first).
  const over = (fill, zi) => `const c = document.createElement('canvas'); c.className = 'detail'; c.width = 200; c.height = 200; c.style.cssText = 'left:0;top:0;width:100%;height:100%${zi ? `;z-index:${zi}` : ''}'; ${fill ? "const x = c.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, 200, 200);" : ''} pv.el.appendChild(c); pv.__o = c;`;
  r = await blank(over(true), 'pv.__o.remove();');
  check(r?.why === 'unfinished picture on top', 'an unfinished white close-up over a finished page is blank', JSON.stringify(r));
  r = await blank(over(false), 'pv.__o.remove();');
  check(r === null, 'an unfinished see-through canvas over a finished page is not blank', JSON.stringify(r));
  r = await blank(`${over(true, -1)} pv.canvas.style.zIndex = '0';`, "pv.__o.remove(); pv.canvas.style.zIndex = '';");
  check(r === null, 'an unfinished white canvas under the finished page is not blank', JSON.stringify(r));
  r = await blank(`${over(true)} pv.__o.style.cssText = 'left:0;top:0;width:30%;height:30%';`, 'pv.__o.remove();');
  check(r?.why === 'unfinished picture on top', 'an unfinished white close-up over part of a finished page is blank', JSON.stringify(r));
  // Painting layers, not only document order: an absolutely placed unfinished canvas BEFORE the page's
  // picture still paints over it when that picture isn't positioned.
  r = await blank(`${over(true)} pv.el.prepend(pv.__o); pv.__pos = pv.canvas.style.position; pv.canvas.style.position = 'static';`, 'pv.__o.remove(); pv.canvas.style.position = pv.__pos;');
  check(r?.why === 'unfinished picture on top', 'an unfinished white canvas placed (absolute) before an unplaced (static) finished one is on top: blank', JSON.stringify(r));
  // A canvas with no pixels shows nothing, so it hides nothing.
  r = await blank(`${over(true)} pv.__o.width = 0; pv.__o.height = 0;`, 'pv.__o.remove();');
  check(r === null, 'an unfinished canvas with no pixels (0 x 0) over a finished page is not blank', JSON.stringify(r));
  // A sample point just outside an unfinished white canvas (within the half pixel allowed) reads its
  // edge, not the transparent nothing outside it.
  r = await blank(`
    const v = document.querySelector('#viewer').getBoundingClientRect(); const pr = pv.el.getBoundingClientRect();
    const x0 = Math.max(pr.left, v.left); const x1 = Math.min(pr.right, v.right);
    const sx = x0 + (x1 - x0) * 0.1; // (the first column of sample points)
    ${over(true)} pv.__o.style.cssText = 'top:0;height:100%;left:' + (sx - pr.left + 0.3) + 'px;width:20px';`, 'pv.__o.remove();');
  check(r?.why === 'unfinished picture on top', 'a sample point a third of a pixel left of an unfinished white canvas reads its edge: blank', JSON.stringify(r));
  // The page itself hidden, or no page in view at all.
  r = await blank("pv.el.style.display = 'none';", "pv.el.style.display = '';");
  check(r?.why === 'page hidden (no size)', 'the page shown hidden (display none) is blank, not skipped', JSON.stringify(r));
  r = await blank("pv.el.style.contentVisibility = 'hidden';", "pv.el.style.contentVisibility = '';");
  check(!!r, 'the page\'s content hidden (content-visibility) is blank', JSON.stringify(r));
  r = await blank("document.querySelector('#pages').style.transform = 'translateY(50000px)';", "document.querySelector('#pages').style.transform = '';");
  check(r?.why === 'no page in view', 'no page in view at all is blank', JSON.stringify(r));
  r = await blank("pv.__w = pv.canvas.width; pv.canvas.width = pv.canvas.width + 1;", '');
  check(!!r, 'a picture resized since it was drawn (cleared) is blank', JSON.stringify(r));
  // (put the page back: drawn again)
  await p.evaluate(() => {
    const st = window.planmark.state;
    for (const pv of st.pages) pv.renderedZoom = 0;
    const z = st.zoom;
    window.planmark.benchView({ page: st.currentPage, zoom: z * 1.1, clientX: 0, clientY: 0 });
    window.planmark.benchView({ page: st.currentPage, zoom: z, clientX: 0, clientY: 0 });
  });
  await p.waitForFunction(() => window.planmark.viewSettled().settled, null, { timeout: 10000 });

  const page = await p.evaluate(() => window.planmark.state.currentPage);
  const lim = await p.evaluate((page) => window.planmark.benchView({ page, zoom: window.planmark.state.zoom, clientX: 0, clientY: 0 }), page);
  const start = { ...bench.START, page, zoom: lim.fitPage * 1.2 };
  const pinchIn = bench.GESTURES[0];
  // A sheet made far in the middle of a pinch: counted.
  await p.evaluate(() => {
    const v = document;
    const once = () => {
      v.removeEventListener('gesturechange', once, true);
      const st = window.planmark.state;
      const el = st.pages[st.currentPage].el;
      el.classList.add('far');
      setTimeout(() => el.classList.remove('far'), 120);
    };
    v.addEventListener('gesturechange', once, true);
  });
  let gr = await p.evaluate(bench.gestureInPage, { g: pinchIn, steps: 20, settleMs: 6000, box, start });
  check(gr.blankGesture + gr.blankSettle > 0, 'a sheet made far during a gesture: blank frames counted', `${gr.blankGesture} + ${gr.blankSettle}${gr.error ? `, ${gr.error}` : ''}`);
  // A normal pinch: measured, and no blank frames.
  gr = await p.evaluate(bench.gestureInPage, { g: pinchIn, steps: 20, settleMs: 6000, box, start });
  check(!bench.rejectGesture(pinchIn, gr, 20) && gr.blankGesture === 0 && gr.sharpMs > 0 && gr.sharpHow === 'drawn', 'a normal pinch is measured: drawn sharp, no blank frames', JSON.stringify({ e: bench.rejectGesture(pinchIn, gr, 20), b: gr.blankGesture, s: gr.sharpMs, how: gr.sharpHow }));

  // ---- time to sharp: drawings held back ----
  await p.evaluate(() => {
    window.__hold = false;
    window.__renderGate = (pv, c, o, raw) => (window.__hold ? { promise: new Promise(() => {}), cancel() {} } : raw(pv, c, o));
    document.querySelector('#viewer').addEventListener('gesturestart', () => { window.__hold = window.__holdNext; }, true);
    window.__holdNext = true;
  });
  gr = await p.evaluate(bench.gestureInPage, { g: pinchIn, steps: 20, settleMs: 2500, box, start });
  check(gr.sharpMs === null && /not sharp/.test(gr.error || ''), 'drawings held back after the gesture: no time to sharp, it fails', gr.error);
  check(!!bench.rejectGesture(pinchIn, gr, 20), '... and the gesture is rejected');
  // A starting view that never finishes drawing: fails before any gesture.
  await p.evaluate(() => { window.__hold = true; });
  gr = await p.evaluate(bench.gestureInPage, { g: pinchIn, steps: 20, settleMs: 1500, box, start: { ...start, zoom: start.zoom * 1.7 } });
  check(/starting view never finished drawing/.test(gr.error || ''), 'a starting view that never finishes drawing fails', gr.error);
  await p.evaluate(() => { window.__hold = false; window.__holdNext = false; delete window.__renderGate; });

  // ---- gestures that don't count ----
  const ok = { frames: Array(20).fill(16.7), relayoutMs: 3, sharpMs: 100, zoomFrom: 1, zoomTo: 2.2, ratio: 2.2, max: 64, min: 0.05 };
  check(bench.rejectGesture(pinchIn, ok, 20) === null, 'a full pinch counts');
  check(/zoom limit/.test(bench.rejectGesture(pinchIn, { ...ok, zoomTo: 1.35, ratio: 1.35, max: 1.35 }, 20) || ''), 'a pinch held at the zoom limit is rejected');
  check(/instead of/.test(bench.rejectGesture(pinchIn, { ...ok, zoomTo: 1.02, ratio: 1.02 }, 20) || ''), 'a pinch that barely zooms is rejected');
  const ctrlIn = bench.GESTURES[2]; const ctrlOut = bench.GESTURES[3];
  check(Math.abs(bench.expectedRatio(ctrlIn, 20) - Math.E) < 1e-9, 'a Ctrl + scroll in of 20 × 5 px should zoom ×e (2.718)');
  check(/instead of ×2\.718/.test(bench.rejectGesture(ctrlIn, { ...ok, ratio: 1.6 }, 20) || ''), 'a Ctrl + scroll in that zooms ×1.6 when ×2.718 is expected is rejected', bench.rejectGesture(ctrlIn, { ...ok, ratio: 1.6 }, 20));
  check(/instead of/.test(bench.rejectGesture(ctrlIn, { ...ok, ratio: 1.1 }, 20) || ''), 'a Ctrl + scroll that barely zooms is rejected');
  check(bench.rejectGesture(ctrlIn, { ...ok, ratio: 2.72 }, 20) === null && bench.rejectGesture(ctrlIn, { ...ok, ratio: Math.E * 1.04 }, 20) === null, 'a Ctrl + scroll in within 5% of ×2.718 counts');
  check(!!bench.rejectGesture(ctrlIn, { ...ok, ratio: Math.E * 1.06 }, 20), '... but not 6% over');
  check(bench.rejectGesture(ctrlOut, { ...ok, ratio: 1 / Math.E }, 20) === null && /instead of ×0\.368/.test(bench.rejectGesture(ctrlOut, { ...ok, ratio: 0.6 }, 20) || ''), 'Ctrl + scroll out: ×1/e counts, ×0.6 is rejected');
  check(/no relayout/.test(bench.rejectGesture(pinchIn, { ...ok, relayoutMs: null }, 20) || ''), 'no relayout logged: rejected');
  check(/frames/.test(bench.rejectGesture(pinchIn, { ...ok, frames: [16.7, 16.7] }, 20) || ''), 'too few frames: rejected');
  check(/no time to sharp/.test(bench.rejectGesture(pinchIn, { ...ok, sharpMs: null }, 20) || ''), 'no time to sharp: rejected');
  const sum = bench.summarize(pinchIn, [ok, { ...ok, error: 'not sharp 6000 ms after the gesture: page 1 not sharp' }], 20);
  check(!!sum.error && sum.frameMedian === undefined, 'one failed run: the gesture has no numbers, only the error', JSON.stringify(sum));
  check(bench.startZoom(pinchIn, 1, { min: 0.5, max: 1 }) === null, 'a starting zoom the limits don\'t allow: none (not measured)');
  check(Math.abs(bench.startZoom(pinchIn, 1, { min: 0.05, max: 64 }) - 1.2) < 1e-9, 'the usual starting zoom: 1.2 × fitted');
  check(bench.startZoom(pinchIn, 1, { min: 0.05, max: 2 }) <= 2 / (2.2 * 1.05) + 1e-9, 'near the limit: started lower, so the pinch fits');
  let threw = null;
  try { await bench.setMode(p, 'sideways'); } catch (e) { threw = e.message; }
  check(/couldn't switch/.test(threw || ''), 'an unknown view mode throws', threw);
  threw = null;
  const was = await p.evaluate(() => window.planmark.state.viewMode);
  await p.evaluate(() => { window.__svm = window.planmark.setViewMode; window.planmark.setViewMode = () => {}; });
  try { await bench.setMode(p, was === 'single' ? 'continuous' : 'single'); } catch (e) { threw = e.message; }
  await p.evaluate(() => { window.planmark.setViewMode = window.__svm; });
  check(/couldn't switch/.test(threw || ''), 'a view mode switch that doesn\'t happen throws', threw);

  // ---- baselines ----
  const fp = bench.fingerprintOf({ bytes: Buffer.from('a'), pages: 1, viewer: 'old', markups: 0, runs: 3, browser: 'X' });
  const res = (f) => ({ schema: bench.SCHEMA, fingerprint: f, open: {}, zooms: {}, memory: {} });
  check(bench.notComparable(res(fp), res(fp)) === null, 'the same PDF and settings: comparable');
  check(/schema/.test(bench.notComparable({ ...res(fp), schema: 1 }, res(fp)) || ''), 'another schema: not compared');
  check(/PDF/.test(bench.notComparable(res(fp), res(bench.fingerprintOf({ bytes: Buffer.from('b'), pages: 1, viewer: 'old', markups: 0, runs: 3, browser: 'X' }))) || ''), 'another PDF (same name or not): not compared');
  check(/settings/.test(bench.notComparable(res(fp), res({ ...fp, config: { ...fp.config, viewer: 'new' } })) || ''), 'another viewer: not compared');
  check(/version of this benchmark/.test(bench.notComparable(res(fp), res({ ...fp, benchSha256: 'x' })) || ''), 'another version of the benchmark: not compared');
  check(/browser/.test(bench.notComparable(res(fp), res({ ...fp, browser: 'Y' })) || ''), 'another browser: not compared');
  let code = null;
  try { bench.compare(res(fp), { ...res(fp), schema: 1 }); } catch (e) { code = e.code; }
  check(code === 3, 'compare() refuses with code 3');
  check(doc.pages === 3, 'opened the 3-page sample');

  await b.close();
  console.log(failed ? `\n${failed} failed` : '\nall passed');
  process.exit(failed ? 1 : 0);
})();
