// New viewer, a sheet with many markups: while a pinch goes on, its markup layers are scaled as a
// whole (a CSS transform on their own layer), not drawn again each step; a sheet with few keeps the
// viewBox scaling. Once the pinch ends, the markups are drawn for the zoom again (no transform left),
// they sit where the page's own drawing is, and can be picked as before.
// Run with `python3 serve.py` going, then: node tests/ui-zoom-many-markups.js
const { chromium } = require('playwright');
const path = require('path');
const B = require('../tools/view-bench.js');

const URL = 'http://127.0.0.1:8765';
const FILE = path.join(__dirname, '..', 'samples', 'sample-plan.pdf');
let failed = 0;
const check = (ok, name, info) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${info ? ` (${info})` : ''}`); if (!ok) failed++; };

// The page's markup layers as they are now.
const layers = () => {
  const pv = window.planmark.state.pages[window.planmark.state.currentPage];
  return [...pv.el.querySelectorAll(':scope > svg:not(.snaplayer)')].map((l) => ({
    cls: l.getAttribute('class'), viewBox: l.getAttribute('viewBox'), transform: l.style.transform, width: l.style.width, willChange: l.style.willChange,
  }));
};

(async () => {
  const b = await chromium.launch();
  for (const [n, flat] of [[400, true], [20, false]]) {
    const p = await b.newPage({ viewport: { width: 1300, height: 850 } });
    p.on('pageerror', (e) => { console.log(`page error (${n} markups):`, e.message); failed++; });
    const doc = await B.openDoc(p, { url: URL, file: FILE, viewer: 'new', markups: n });
    const box = await p.locator('#viewer').boundingBox();
    const x = box.x + box.width / 2;
    const y = box.y + box.height / 2;
    await p.evaluate(({ page, x, y }) => window.planmark.benchView({ page, zoom: 0.5, fx: 0.5, fy: 0.5, clientX: x, clientY: y }), { page: doc.page, x, y });
    await p.waitForFunction(() => window.planmark.viewSettled().settled, null, { timeout: 20000 });
    const tag = `${n} markups`;
    // A pinch held part way.
    await p.evaluate(async ({ x, y }) => {
      const v = document.querySelector('#viewer');
      const fire = (type, s) => { const e = new Event(type, { bubbles: true, cancelable: true }); Object.assign(e, { scale: s, clientX: x, clientY: y }); v.dispatchEvent(e); };
      window.__fire = fire;
      fire('gesturestart', 1);
      for (let i = 1; i <= 12; i++) { fire('gesturechange', 1 + 1.2 * i / 12); await new Promise((r) => requestAnimationFrame(r)); }
      await new Promise((r) => requestAnimationFrame(r));
    }, { x, y });
    const mid = await p.evaluate(layers);
    // Where a markup's corner is on screen, against where its point on the page is (they must agree mid-pinch).
    const off = await p.evaluate(() => {
      const st = window.planmark.state;
      const pv = st.pages[st.currentPage];
      const it = st.items.find((m) => m.page === pv.index && m.type === 'rect');
      const g = pv.svg.querySelector(`[data-id="${CSS.escape(it.id)}"] rect:not(.hit)`) || pv.svg.querySelector(`[data-id="${CSS.escape(it.id)}"]`);
      const gr = g.getBoundingClientRect();
      const pr = pv.el.getBoundingClientRect();
      const pts = [[it.rect[0], it.rect[1]], [it.rect[2], it.rect[3]]].map(([a, c]) => pv.vp.convertToViewportPoint(a, c));
      const left = pr.left + Math.min(pts[0][0], pts[1][0]);
      const top = pr.top + Math.min(pts[0][1], pts[1][1]);
      return Math.max(Math.abs(gr.left - left), Math.abs(gr.top - top));
    });
    const over = mid.find((l) => /overlay/.test(l.cls || ''));
    if (flat) {
      check(!!over?.transform && /scale/.test(over.transform) && over.willChange === 'transform' && !over.viewBox, `${tag}: mid-pinch, the markup layer is scaled as a whole`, JSON.stringify(over));
      check(mid.every((l) => !l.viewBox), `${tag}: no layer scaled by viewBox`, JSON.stringify(mid));
    } else {
      check(!!over?.viewBox && !over.transform, `${tag}: mid-pinch, few markups keep the viewBox scaling`, JSON.stringify(over));
    }
    check(off < 3, `${tag}: mid-pinch, the markups stay on their spot of the page`, `${off.toFixed(2)} px`);
    if (flat) {
      // A layer added part way through the pinch gets the same box as the others (scaled from its corner).
      const added = await p.evaluate(async ({ x, y }) => {
        const st = window.planmark.state;
        const pv = st.pages[st.currentPage];
        const l = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
        l.setAttribute('class', 'overlay test-added');
        pv.el.appendChild(l);
        window.__fire('gesturechange', 2.3);
        await new Promise((r) => requestAnimationFrame(r));
        await new Promise((r) => requestAnimationFrame(r));
        const out = { origin: l.style.transformOrigin, width: l.style.width, transform: l.style.transform, other: pv.svg.style.width };
        return out;
      }, { x, y });
      check(/^0(px)? 0(px)?$/.test(added.origin) && added.width === added.other && /scale/.test(added.transform), `${tag}: a layer added mid-pinch is scaled from its corner like the others`, JSON.stringify(added));
    }
    // The pinch over: drawn for the zoom again, nothing scaled.
    await p.evaluate(() => window.__fire('gestureend', 2.2));
    await p.waitForFunction(() => window.planmark.viewSettled().settled, null, { timeout: 20000 });
    await p.waitForTimeout(300);
    const after = await p.evaluate(layers); // (a layer added mid-pinch included)
    check(after.every((l) => !l.viewBox && !l.transform && !l.width && !l.willChange), `${tag}: after the pinch, the layers are drawn for the zoom (nothing scaled)`, JSON.stringify(after));
    const fresh = await p.evaluate(() => { const st = window.planmark.state; const pv = st.pages[st.currentPage]; return { drawn: pv.overlayZoom === st.zoom, scaled: !!pv.ovScaled, flat: !!pv.ovFlat }; });
    check(fresh.drawn && !fresh.scaled && !fresh.flat, `${tag}: drawn at the new zoom`, JSON.stringify(fresh));
    // A markup picked by a click on its line, after the pinch (a busy sheet: one is surely in view).
    if (flat) {
      const at = await p.evaluate(() => {
        const st = window.planmark.state;
        const pv = st.pages[st.currentPage];
        const vr = document.querySelector('#viewer').getBoundingClientRect();
        for (const it of st.items.filter((m) => m.page === pv.index && m.type === 'rect')) {
          const g = pv.svg.querySelector(`[data-id="${CSS.escape(it.id)}"]`);
          const r = g?.getBoundingClientRect();
          if (!r || r.left < vr.left + 20 || r.right > vr.right - 20 || r.top < vr.top + 20 || r.bottom > vr.bottom - 20) continue;
          const x = r.left + 1;
          const y = r.top + r.height / 2;
          const hit = document.elementFromPoint(x, y)?.closest('[data-id]');
          if (hit?.getAttribute('data-id') === it.id) return { id: it.id, x, y };
        }
        return null;
      });
      if (at) {
        await p.mouse.click(at.x, at.y);
        await p.waitForTimeout(200);
        const sel = await p.evaluate(() => window.planmark.state.sel?.id);
        check(sel === at.id, `${tag}: a markup is picked by a click after the pinch`, `${sel} / ${at.id}`);
      } else check(false, `${tag}: a markup in view to click after the pinch`);
    }
    await p.close();
  }
  await b.close();
  console.log(failed ? `\n${failed} failed` : '\nall passed');
  process.exit(failed ? 1 : 0);
})();
