// New viewer, heavy sheets: their kept pictures are drawn at a zoom step (up to 19% past the zoom) and
// shrunk to fit; once the zoom stops, the part in view is drawn once more at the zoom itself (exactPart),
// on top. Checks:
// - at a zoom between steps: an exact picture on top, drawn for this zoom, as sharp as the screen,
//   covering the view; thin lines crisper than shrunk from the step's pictures
// - at a zoom that is a step: none needed
// - zoomed again / moved: the old one goes, a new one comes for the new zoom / view
// - the current viewer: none (unchanged)
// Run with `python3 serve.py` going, then: node tests/ui-exact-settle.js
const { chromium } = require('playwright');
const path = require('path');
const B = require('../tools/view-bench.js');

const URL = 'http://127.0.0.1:8765';
const FILE = path.join(__dirname, '..', 'bench', 'plans-20.pdf');
const FALLBACK = path.join(__dirname, '..', 'samples', 'sample-plan.pdf');
let failed = 0;
const check = (ok, name, info) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${info ? ` (${info})` : ''}`); if (!ok) failed++; };
const file = require('fs').existsSync(FILE) ? FILE : FALLBACK;

async function open(b, viewer, heavy) {
  const p = await b.newPage({ viewport: { width: 1300, height: 850 } });
  p.on('pageerror', (e) => { console.log(`page error (${viewer}):`, e.message); failed++; });
  const doc = await B.openDoc(p, { url: URL, file, viewer, markups: 0 });
  await B.setMode(p, 'single');
  await p.evaluate((heavy) => { for (const pv of window.planmark.state.pages) pv.heavy = heavy; }, heavy);
  const box = await p.locator('#viewer').boundingBox();
  return { p, page: doc.page, x: box.x + box.width / 2, y: box.y + box.height / 2, box };
}
// To a zoom (the same spot of the sheet in the middle), then until drawn and (new viewer) exact.
async function view(o, zoom, fx = 0.5, fy = 0.5) {
  await o.p.evaluate(({ page, zoom, x, y, fx, fy }) => window.planmark.benchView({ page, zoom, fx, fy, clientX: x, clientY: y }), { page: o.page, zoom, x: o.x, y: o.y, fx, fy });
  await o.p.waitForFunction(() => { const s = window.planmark.viewSettled(); return s.settled && !s.exact.length; }, null, { timeout: 30000 });
  await o.p.waitForTimeout(150);
}
const state = (o) => o.p.evaluate(() => {
  const st = window.planmark.state;
  const pv = st.pages[st.currentPage];
  const d = pv.detail;
  const canvases = [...pv.el.children].filter((c) => c.tagName === 'CANVAS');
  const q = d?.getBoundingClientRect();
  const vr = document.querySelector('#viewer').getBoundingClientRect();
  return {
    zoom: st.zoom, heavy: pv.heavy, lowRes: pv.lowRes, dpr: window.devicePixelRatio || 1,
    exact: !!d, zoomOf: d ? +d.dataset.zoom : null, ratio: d ? +d.dataset.ratio : null, onTop: !!d && canvases[canvases.length - 1] === d,
    perPx: d ? Math.min(d.width / q.width, d.height / q.height) : null,
    covers: !!d && q.left <= Math.max(vr.left, pv.el.getBoundingClientRect().left) + 1.5 && q.right >= Math.min(vr.right, pv.el.getBoundingClientRect().right) - 1.5
      && q.top <= Math.max(vr.top, pv.el.getBoundingClientRect().top) + 1.5 && q.bottom >= Math.min(vr.bottom, pv.el.getBoundingClientRect().bottom) - 1.5,
    kept: (pv.dcache || []).filter((e) => e.canvas.isConnected).length,
  };
});
const shot = async (o) => o.p.screenshot({ clip: { x: o.box.x + 100, y: o.box.y + 100, width: o.box.width - 200, height: o.box.height - 200 } });

(async () => {
  const b = await chromium.launch();
  const Z = 1.1; // (between steps 1.0 and 1.189)
  // Heavy sheet, new viewer.
  const h = await open(b, 'new', true);
  await view(h, Z);
  let s = await state(h);
  check(s.lowRes && s.kept > 0, 'heavy sheet: shown with kept pictures at a zoom step', JSON.stringify(s));
  check(s.exact && Math.abs(s.zoomOf - s.zoom) < 1e-9 && s.ratio >= s.dpr - 0.01, 'heavy sheet: an exact picture drawn for the zoom shown, as sharp as the screen', JSON.stringify(s));
  check(s.onTop && s.covers && s.perPx >= s.dpr - 0.02, 'heavy sheet: the exact picture is on top, covers the view, one canvas pixel per screen pixel', JSON.stringify(s));
  const heavyShot = await shot(h);
  // (the kept pictures alone, the exact one hidden a moment: what it looked like before)
  await h.p.evaluate(() => { const st = window.planmark.state; st.pages[st.currentPage].detail.style.visibility = 'hidden'; });
  const steppedShot = await shot(h);
  await h.p.evaluate(() => { const st = window.planmark.state; st.pages[st.currentPage].detail.style.visibility = ''; });
  // A zoom that is a step: its kept pictures are exact already.
  await view(h, 2 ** 0.25);
  s = await state(h);
  check(!s.exact, 'heavy sheet at a zoom step: no exact picture needed (the old one gone)', JSON.stringify(s));
  // Another zoom between steps, then the view moved: a new one for each.
  await view(h, 1.3);
  s = await state(h);
  check(s.exact && Math.abs(s.zoomOf - 1.3) < 1e-9 && s.covers, 'zoomed again: a new exact picture for the new zoom', JSON.stringify(s));
  await view(h, 1.3, 0.3, 0.35);
  s = await state(h);
  check(s.exact && s.covers, 'moved: the exact picture covers the new view', JSON.stringify(s));
  // Thin lines: shrunk from the step's pictures they're grayed; drawn at the zoom itself they're as dark
  // as the engine draws them at that size. Dark pixels (RGB sum under 200) counted in each.
  const dark = (x) => h.p.evaluate(async (b64) => {
    const im = await createImageBitmap(await (await fetch(`data:image/png;base64,${b64}`)).blob());
    const c = new OffscreenCanvas(im.width, im.height); const g = c.getContext('2d'); g.drawImage(im, 0, 0);
    const a = g.getImageData(0, 0, im.width, im.height).data;
    let n = 0;
    for (let i = 0; i < a.length; i += 4) if (a[i] + a[i + 1] + a[i + 2] < 200) n++;
    return n;
  }, x.toString('base64'));
  const dExact = await dark(heavyShot);
  const dStep = await dark(steppedShot);
  check(dExact > dStep * 1.2, 'heavy sheet: thin lines crisper with the exact picture than shrunk from the step\'s pictures', `${dExact} dark pixels, step pictures alone ${dStep}`);
  // ---- an exact picture still being drawn when the view moves on ----
  // Exact drawings held back (the step's pictures drawn as usual): each can be let finish, or is
  // cancelled by the app.
  await h.p.evaluate(() => {
    window.__held = [];
    window.__renderGate = (pv, canvas, opts, raw) => {
      if (!window.__holdExact || !canvas.dataset.zoom) return raw(pv, canvas, opts);
      let ok; let no;
      const e = { cancelled: false, x0: +canvas.dataset.x0, promise: new Promise((res, rej) => { ok = res; no = rej; }) };
      e.finish = () => raw(pv, canvas, opts).promise.then(ok, no);
      e.cancel = () => { e.cancelled = true; no(new Error('cancelled')); };
      e.fail = () => no(new Error('drawing failed')); // (a drawing that fails by itself)
      window.__held.push(e);
      return e;
    };
  });
  const move = (fx, fy, zoom = 1.3) => h.p.evaluate(({ page, zoom, x, y, fx, fy }) => window.planmark.benchView({ page, zoom, fx, fy, clientX: x, clientY: y }), { page: h.page, zoom, x: h.x, y: h.y, fx, fy });
  const held = () => h.p.evaluate(() => window.__held.map((e) => e.cancelled));
  const idle = async () => { await h.p.waitForTimeout(450); };
  await view(h, 1.3, 0.3, 0.35); // (view 1, with its exact picture)
  const d1 = await h.p.evaluate(() => { const st = window.planmark.state; const d = st.pages[st.currentPage].detail; d.dataset.mark = 'view1'; return d.dataset.x0; });
  await h.p.evaluate(() => { window.__holdExact = true; });
  await move(0.7, 0.65); // (view 2: its exact picture starts, held)
  await idle();
  check((await held()).length === 1 && (await held())[0] === false, 'moved: an exact picture for the new view is being drawn', JSON.stringify(await held()));
  await move(0.3, 0.35); // (back to view 1, whose exact picture is still up)
  await idle();
  check((await held())[0] === true, 'moved back before it finished: the drawing for the other view is stopped', JSON.stringify(await held()));
  await h.p.evaluate(() => window.__held[0].finish().catch(() => {})); // (even if it finished after all)
  await h.p.waitForTimeout(300);
  s = await state(h);
  const mark = await h.p.evaluate(() => { const st = window.planmark.state; return st.pages[st.currentPage].detail?.dataset.mark; });
  check(mark === 'view1' && s.covers && s.onTop, 'moved back: this view keeps its own exact picture (not replaced by the other view\'s)', `${mark} ${d1} ${JSON.stringify(s)}`);
  // Zoomed to a step while one is being drawn: stopped, none kept.
  await move(0.7, 0.65);
  await idle();
  const n1 = (await held()).length;
  await move(0.7, 0.65, 2 ** 0.25);
  await h.p.waitForFunction(() => window.planmark.viewSettled().settled, null, { timeout: 30000 });
  await idle();
  const hs = await held();
  s = await state(h);
  check(n1 === 2 && hs[1] === true && !s.exact, 'zoomed to a step while one was being drawn: stopped, none left up', `${JSON.stringify(hs)} ${JSON.stringify(s)}`);
  // The zoom moved on while an exact picture was being drawn, and nothing stopped the drawing (the
  // page's own picture is only laid out again for the new zoom): finished, it isn't put up, as it was
  // drawn for the zoom left.
  await move(0.6, 0.4, 1.3);
  await idle();
  await idle();
  const nz = (await held()).length;
  const late = await h.p.evaluate(async () => {
    const st = window.planmark.state; const pv = st.pages[st.currentPage];
    const was = { zoom: st.zoom, rendered: pv.renderedZoom, detail: pv.detail };
    st.zoom = pv.renderedZoom = 1.31; // (as a zoom's layout leaves them)
    await window.__held[window.__held.length - 1].finish().catch(() => {});
    await new Promise((r) => setTimeout(r, 200));
    const out = { up: pv.detail !== was.detail && !!pv.detail, of: pv.detail?.dataset.zoom, task: !!pv.exactTask, canvas: !!pv.exactCanvas, detailTask: !!pv.detailTask };
    st.zoom = was.zoom; pv.renderedZoom = was.rendered;
    return out;
  });
  check(nz === 3 && (await held())[2] === false && !late.up && !late.task && !late.canvas && !late.detailTask, 'zoom moved on while one was being drawn: drawn for the zoom left, it isn\'t put up', `${nz} ${JSON.stringify(late)}`);
  // Back at the zoom the sheet's whole picture was drawn sharp for, while an exact picture for the zoom
  // left is being drawn: it's stopped, none left up.
  await move(0.62, 0.42, 1.3);
  await idle();
  await idle();
  const nb = (await held()).length;
  const zBase = await h.p.evaluate(() => { const st = window.planmark.state; const pv = st.pages[st.currentPage]; pv.baseRatio = Math.max(pv.baseRatio, window.devicePixelRatio || 1); return pv.baseZoom; }); // (taken as drawn sharp)
  await move(0.62, 0.42, zBase);
  await h.p.waitForFunction(() => window.planmark.viewSettled().settled, null, { timeout: 30000 }).catch(() => {});
  await idle();
  const hz = await held();
  s = await state(h);
  check(nb === 4 && hz.length === 4 && hz[3] === true && s.lowRes === false && !s.exact, 'back at the zoom of a sharp whole picture while one was being drawn: stopped, none left up', `${zBase} ${nb} ${JSON.stringify(hz)} ${JSON.stringify(s)}`);
  // An exact drawing that fails by itself: not waited on for good; asked for again, it's drawn.
  await move(0.4, 0.45, 1.3);
  await idle();
  await idle(); // (the step's pictures, then the exact one started and held)
  const nf = (await held()).length;
  await h.p.evaluate(() => { window.__held[window.__held.length - 1].fail(); window.__holdExact = false; });
  await h.p.waitForTimeout(100);
  const marks = await h.p.evaluate(() => { const st = window.planmark.state; const pv = st.pages[st.currentPage]; return { task: !!pv.exactTask, canvas: !!pv.exactCanvas, detailTask: !!pv.detailTask }; });
  check(nf === 5 && !marks.task && !marks.canvas && !marks.detailTask, 'an exact drawing that failed: no longer counted as on its way', `${nf} ${JSON.stringify(marks)}`);
  await h.p.evaluate(() => { document.querySelector('#viewer').scrollTop += 1; });
  const again = await h.p.waitForFunction(() => { const v = window.planmark.viewSettled(); return v.settled && !v.exact.length; }, null, { timeout: 15000 }).then(() => true, () => false);
  s = await state(h);
  check(again && s.exact && s.covers && s.onTop, 'an exact drawing that failed: drawn again when asked for', JSON.stringify(s));
  // A step picture put over the exact one (as one drawn after it is): the exact one is put back on top.
  await view(h, 1.3, 0.5, 0.5);
  await h.p.evaluate(() => {
    const st = window.planmark.state; const pv = st.pages[st.currentPage];
    const e = pv.dcache.find((k) => k.canvas.isConnected);
    pv.detail.after(e.canvas);
    document.querySelector('#viewer').scrollTop += 1;
  });
  check((await h.p.evaluate(() => window.planmark.viewSettled().exact.length)) === 1, 'a step picture over the exact one: not counted as exact', '');
  await h.p.waitForFunction(() => { const v = window.planmark.viewSettled(); return v.settled && !v.exact.length; }, null, { timeout: 30000 });
  s = await state(h);
  check(s.exact && s.onTop, 'a step picture over the exact one: the exact one is put back on top', JSON.stringify(s));
  // Another sheet shown: the sheet left doesn't keep its exact picture.
  const left = await h.p.evaluate(async () => {
    const st = window.planmark.state; const was = st.pages[st.currentPage];
    const next = st.pages[st.currentPage + 1];
    next.heavy = true;
    window.planmark.benchView({ page: next.index, zoom: 1.3, fx: 0.5, fy: 0.5, clientX: 600, clientY: 400 });
    window.__was = was.index;
    return was.index;
  });
  await h.p.waitForFunction(() => { const v = window.planmark.viewSettled(); return v.settled && !v.exact.length; }, null, { timeout: 30000 });
  const kept = await h.p.evaluate(() => { const st = window.planmark.state; const was = st.pages[window.__was]; return { detail: !!was.detail, now: !!st.pages[st.currentPage].detail }; });
  check(!kept.detail && kept.now, 'another sheet shown: the sheet left lets its exact picture go, the new one has its own', `${left} ${JSON.stringify(kept)}`);
  // A light sheet shown next (nothing kept at zoom steps there): the heavy sheet left still lets its exact picture go.
  const left2 = await h.p.evaluate(() => {
    const st = window.planmark.state; const was = st.pages[st.currentPage];
    const next = st.pages[st.currentPage + 1];
    next.heavy = false;
    window.__was = was.index;
    const had = !!was.detail;
    window.planmark.benchView({ page: next.index, zoom: 1.3, fx: 0.5, fy: 0.5, clientX: 600, clientY: 400 });
    return had;
  });
  await h.p.waitForFunction(() => window.planmark.viewSettled().settled, null, { timeout: 30000 });
  await idle();
  const kept2 = await h.p.evaluate(() => { const st = window.planmark.state; const was = st.pages[window.__was]; return { detail: !!was.detail, task: !!was.exactTask, nowHeavy: st.pages[st.currentPage].heavy }; });
  check(left2 && !kept2.detail && !kept2.task && kept2.nowHeavy === false, 'a light sheet shown next: the heavy sheet left lets its exact picture go', JSON.stringify(kept2));
  await h.p.evaluate(() => { const st = window.planmark.state; st.pages[st.currentPage].heavy = true; });
  h.page = await h.p.evaluate(() => window.planmark.state.currentPage);
  // After a pinch and after Ctrl + scroll (the gesture paths): the exact picture comes once they stop.
  for (const kind of ['pinch', 'ctrl']) {
    await view(h, 1.0, 0.5, 0.5);
    await h.p.evaluate(async ({ x, y, kind }) => {
      const v = document.querySelector('#viewer');
      const frame = () => new Promise((r) => requestAnimationFrame(r));
      if (kind === 'pinch') {
        const fire = (type, sc) => { const e = new Event(type, { bubbles: true, cancelable: true }); Object.assign(e, { scale: sc, clientX: x, clientY: y }); v.dispatchEvent(e); };
        fire('gesturestart', 1);
        for (let i = 1; i <= 10; i++) { fire('gesturechange', 1 + 0.33 * i / 10); await frame(); }
        fire('gestureend', 1.33);
      } else {
        for (let i = 0; i < 6; i++) { v.dispatchEvent(new WheelEvent('wheel', { bubbles: true, cancelable: true, ctrlKey: true, deltaY: -5, deltaMode: 0, clientX: x, clientY: y })); await frame(); }
      }
    }, { x: h.x, y: h.y, kind });
    const got = await h.p.waitForFunction(() => { const v = window.planmark.viewSettled(); return v.settled && !v.exact.length; }, null, { timeout: 30000 }).then(() => true, () => false);
    s = await state(h);
    check(got && s.exact && Math.abs(s.zoomOf - s.zoom) < 1e-9 && s.covers && s.onTop && Math.abs(s.zoom - 1) > 0.05, `after a ${kind === 'pinch' ? 'pinch' : 'Ctrl + scroll'}: the exact picture comes once it stops`, JSON.stringify(s));
  }
  // The current viewer: unchanged, no exact picture on heavy sheets.
  const o = await open(b, 'old', true);
  await o.p.evaluate(({ page, zoom, x, y }) => window.planmark.benchView({ page, zoom, fx: 0.5, fy: 0.5, clientX: x, clientY: y }), { page: o.page, zoom: Z, x: o.x, y: o.y });
  await o.p.waitForFunction(() => window.planmark.viewSettled().settled, null, { timeout: 30000 });
  await o.p.waitForTimeout(400);
  s = await state(o);
  check(!s.exact, 'current viewer: no exact picture (unchanged)', JSON.stringify(s));
  await b.close();
  console.log(failed ? `\n${failed} failed` : '\nall passed');
  process.exit(failed ? 1 : 0);
})();
