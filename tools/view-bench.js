#!/usr/bin/env node
// PlanMark viewing benchmark: how a PDF opens and how zooming it feels, in headless Chromium against
// the dev server (python3 serve.py). tools/render-bench.js times the drawing engines on one page; this
// times the viewer around them.
//
//   cold open      import, pages laid out, first page drawn, every page in sight drawn (ms)
//   zoom gestures  pinches and Ctrl + scroll, in and out, in Single page and Continuous. Each one starts
//                  from the same view (zoom and spot, set and checked first) and must reach the zoom
//                  asked for. Measured: frame times (median, 95th percentile, worst), long tasks, the
//                  slowest relayout (from the app's own zoom log), blank frames (a page in sight with a
//                  part not covered by a finished, visible drawing), drift of the spot under the fingers
//                  (px), and time from the fingers lifting until the app says every page in sight is
//                  drawn and sharp (its own drawing records, not a guess from the page)
//   memory         canvas pixels held (MB) and the JavaScript heap (MB), after the zooms
//
//   node tools/view-bench.js [file.pdf] [--viewer old|new] [--markups N] [--heavy] [--runs N] [--json out.json]
//                            [--baseline old.json] [--slack 15] [--url http://127.0.0.1:8765]
//
// file.pdf   a PDF under this folder (default samples/sample-plan.pdf). Made-up sets to share:
//            node tools/make-bench-pdf.mjs bench/plans-200.pdf 200 (bench/ is left out of git)
// --viewer   old (default) or new: Preferences › Mouse & zoom › New page viewer (test)
// --markups  add this many markups to the sheet the gestures are on first
// --heavy    treat every sheet as heavy (slow to draw), as big civil sheets are on a Mac (the new
//            viewer then keeps pictures at zoom steps and draws an exact one once a zoom stops:
//            time to sharp includes it, as viewSettled waits for every drawing)
// --runs     gestures of each kind to take the middle of (default 3)
// --json     write the result there (to keep as a baseline)
// --baseline compare with an earlier result. Only a result of the same schema, PDF (by its SHA-256),
//            settings and benchmark code is compared (exit 3 otherwise). A timing more than --slack
//            percent worse, a blank frame or drift over 2 px that wasn't there before: listed, exit 1.
//
// Exit codes: 0 all measured (and no worse) · 1 worse than the baseline · 2 a measurement failed or
// couldn't be taken (each one is named: nothing is left out or filled in) · 3 baseline not comparable.
//
// Where these numbers come from: headless Chromium, drawing with PDF.js (no macOS or Windows engine
// here), gestures made up by the script (Safari's gesture events, Ctrl + wheel events). They compare
// one version of PlanMark with another on the same computer. They are not Mac numbers: on a Mac, the
// drawing report (⌘K › Drawing report) has the zoom lines from real gestures.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const SCHEMA = 2;
const STEPS = 20;
const VIEWPORT = { width: 1600, height: 1000 };
const SETTLE_MS = 6000;
// The gestures: a pinch to 2.2× and back, Ctrl + scroll in and out (20 steps each).
const GESTURES = [
  { name: 'pinch in', kind: 'pinch', amount: 2.2 },
  { name: 'pinch out', kind: 'pinch', amount: 1 / 2.2 },
  { name: 'ctrl in', kind: 'ctrl', amount: -5 },
  { name: 'ctrl out', kind: 'ctrl', amount: 5 },
];
// Starting view: the middle sheet, its middle under the gesture point, at this much of the fitted zoom
// (lowered when the zoom asked for would pass the closest zoom allowed).
const START = { fit: 1.2, fx: 0.5, fy: 0.5, px: 0.5, py: 0.5 }; // (px, py: the gesture point, as shares of the view)

const med = (a) => { const s = [...a].sort((x, y) => x - y); return s.length ? s[s.length >> 1] : null; };
const pct = (a, p) => { const s = [...a].sort((x, y) => x - y); return s.length ? s[Math.min(s.length - 1, Math.floor(s.length * p))] : null; };
const sha = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

// ---- in the page ----

// Each frame: every page in sight, sampled on a 5×5 grid over its part in sight. At each point the
// page's visible canvases there (own CSS and every ancestor's: display, visibility, opacity,
// content-visibility) are taken top first, in stacking order. The top one decides: a finished drawing
// at its present size (the app's drawing records) covers the point; one with no finished drawing (being
// drawn again from white, resized, or new) hides what's under it, unless it is see-through at that
// point (its pixel read back, only in that case), when the next one down decides. A point with no
// finished drawing on top: a blank frame. Returns the first one found ({ page, why }) or null.
function blankNow() {
  const st = window.planmark.state;
  const v = document.querySelector('#viewer');
  const vr = v.getBoundingClientRect();
  const vis = (el) => (el.checkVisibility ? el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true, contentVisibilityAuto: true }) : !!el.getClientRects().length);
  // Stacking: of two elements under one page, the children of their nearest shared ancestor are
  // compared by CSS painting layer: negative z-index, then not positioned (static), then positioned
  // with z-index auto or 0, then positive z-index (by its value); in the same layer, document order
  // (later paints on top).
  const z = (el) => {
    const cs = getComputedStyle(el);
    const positioned = cs.position !== 'static';
    const zi = positioned && cs.zIndex !== 'auto' ? Number(cs.zIndex) : 0;
    if (zi < 0) return [0, zi];
    if (!positioned) return [1, 0];
    return zi === 0 ? [2, 0] : [3, zi];
  };
  const chain = (el, top) => { const c = []; for (let e = el; e && e !== top; e = e.parentElement) c.unshift(e); return c; };
  const above = (a, b, top) => {
    const ca = chain(a, top); const cb = chain(b, top);
    let i = 0;
    while (i < ca.length && i < cb.length && ca[i] === cb[i]) i++;
    const x = ca[i] || a; const y = cb[i] || b;
    const zx = z(x); const zy = z(y);
    const d = zx[0] - zy[0] || zx[1] - zy[1];
    if (d) return d > 0;
    return !!(y.compareDocumentPosition(x) & Node.DOCUMENT_POSITION_FOLLOWING);
  };
  const seeThrough = (c, r, x, y) => {
    if (!c.width || !c.height || !r.width || !r.height) return true; // (nothing to show: hides nothing)
    try {
      const ctx = c.getContext('2d');
      if (!ctx) return false;
      // (clamped both ways: a point up to half a pixel outside the canvas reads its edge pixel, not
      // the transparent black a read outside it gives)
      const px = Math.max(0, Math.min(c.width - 1, Math.floor((x - r.left) / r.width * c.width)));
      const py = Math.max(0, Math.min(c.height - 1, Math.floor((y - r.top) / r.height * c.height)));
      return ctx.getImageData(px, py, 1, 1).data[3] === 0;
    } catch { return false; }
  };
  let inView = 0;
  for (const pv of st.pages) {
    if (st.viewMode === 'single' && pv.index !== st.currentPage) continue;
    const r = pv.el.getBoundingClientRect();
    if (!r.width || !r.height) return { page: pv.index + 1, why: 'page hidden (no size)' }; // (pages always have a size, far or not)
    if (r.bottom <= vr.top || r.top >= vr.bottom || r.right <= vr.left || r.left >= vr.right) continue;
    inView++;
    if (!vis(pv.el)) return { page: pv.index + 1, why: 'page hidden' };
    const x0 = Math.max(r.left, vr.left); const x1 = Math.min(r.right, vr.right);
    const y0 = Math.max(r.top, vr.top); const y1 = Math.min(r.bottom, vr.bottom);
    const all = [...pv.el.querySelectorAll('canvas')];
    const shown = all.filter(vis);
    if (!shown.some((c) => window.planmark.canvasDrawn(c))) return { page: pv.index + 1, why: all.length && shown.length < all.length ? 'picture hidden' : 'no finished picture' };
    const pics = shown.sort((a, b) => (above(a, b, pv.el) ? -1 : 1)).map((c) => ({ c, r: c.getBoundingClientRect(), done: window.planmark.canvasDrawn(c) }));
    for (let i = 0; i < 5; i++) {
      for (let j = 0; j < 5; j++) {
        const x = x0 + (x1 - x0) * (i + 0.5) / 5; const y = y0 + (y1 - y0) * (j + 0.5) / 5;
        let why = 'part not covered';
        for (const q of pics) {
          if (!(x >= q.r.left - 0.5 && x <= q.r.right + 0.5 && y >= q.r.top - 0.5 && y <= q.r.bottom + 0.5)) continue;
          if (q.done) { why = null; break; }
          if (seeThrough(q.c, q.r, x, y)) continue;
          why = 'unfinished picture on top';
          break;
        }
        if (why) return { page: pv.index + 1, why };
      }
    }
  }
  if (st.pages.length && !inView) return { page: null, why: 'no page in view' };
  return null;
}

// One gesture, from its starting view. Returns its numbers, or { error } (never a made-up number).
async function gestureInPage({ g, steps, settleMs, box, start }) {
  const st = window.planmark.state;
  const v = document.querySelector('#viewer');
  const x = box.x + box.width * start.px; const y = box.y + box.height * start.py;
  const frame = () => new Promise((r) => requestAnimationFrame(r));
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  // The starting view, then everything in sight drawn before timing starts.
  const sv = window.planmark.benchView({ page: start.page, zoom: start.zoom, fx: start.fx, fy: start.fy, clientX: x, clientY: y });
  if (sv.error) return { error: `starting view: ${sv.error}` };
  if (Math.abs(sv.zoom / start.zoom - 1) > 0.01) return { error: `starting view: zoom ${sv.zoom.toFixed(3)} instead of ${start.zoom.toFixed(3)}` };
  if (sv.off > 2) return { error: `starting view: the spot is ${sv.off.toFixed(1)} px from the gesture point (the end of a scroll)` };
  const t0 = performance.now();
  while (!window.planmark.viewSettled().settled) { if (performance.now() - t0 > settleMs) return { error: `starting view never finished drawing: ${window.planmark.viewSettled().pending.join(', ')}` }; await wait(20); }
  await wait(150);
  const pg = st.pages[start.page].el;
  const spot = () => { const r = pg.getBoundingClientRect(); return [(x - r.left) / r.width, (y - r.top) / r.height]; };
  const want = spot();
  const logFrom = performance.now(); // (zoom lines logged from here on: drawLog is a ring, so not by index)
  const ltBefore = window.__longTasks.length;
  const z0 = st.zoom;
  const gaps = []; let last = 0; let on = true; let ended = 0; let drift = 0;
  let blankGesture = 0; let blankSettle = 0; let firstBlank = null;
  const tick = (t) => {
    if (!on) return;
    if (last) gaps.push([t - last, !!ended]);
    last = t;
    const b = window.__benchBlankNow();
    if (b) { if (ended) blankSettle++; else blankGesture++; firstBlank ??= b; }
    if (!ended) { const [a, c] = spot(); drift = Math.max(drift, Math.abs(a - want[0]) * pg.offsetWidth, Math.abs(c - want[1]) * pg.offsetHeight); }
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
  if (g.kind === 'pinch') {
    const fire = (type, s) => { const e = new Event(type, { bubbles: true, cancelable: true }); Object.assign(e, { scale: s, clientX: x, clientY: y }); v.dispatchEvent(e); };
    fire('gesturestart', 1);
    for (let i = 1; i <= steps; i++) { fire('gesturechange', 1 + (g.amount - 1) * i / steps); await frame(); }
    fire('gestureend', g.amount);
  } else {
    for (let i = 0; i < steps; i++) { v.dispatchEvent(new WheelEvent('wheel', { bubbles: true, cancelable: true, ctrlKey: true, deltaY: g.amount, deltaMode: 0, clientX: x, clientY: y })); await frame(); }
  }
  ended = performance.now();
  const doneBefore = window.planmark.viewSettled().done;
  // Sharp again: the app says nothing is left to draw and every page in sight is drawn for the zoom
  // and sharp. The time is when the last drawing finished (0 only if none was needed and the app
  // says the pages are already sharp). Not settled in time: a failed measurement.
  let sharpMs = null; let sharpHow = null; let pending = null; let caps = [];
  await wait(50); // (the app's own wait to see the gesture has stopped)
  for (;;) {
    await frame();
    const s = window.planmark.viewSettled();
    if (s.settled && !s.exact?.length) { // (the new viewer's exact picture of a heavy sheet too: see --heavy)
      const drew = s.done > doneBefore && s.lastDone > ended;
      sharpMs = drew ? Math.round(s.lastDone - ended) : 0;
      sharpHow = drew ? 'drawn' : 'already sharp';
      caps = s.caps || []; // (as sharp as the canvas limit allows there: said, not hidden)
      break;
    }
    if (performance.now() - ended > settleMs) { pending = [...s.pending, ...(s.exact || [])]; break; }
  }
  for (let i = 0; i < 3; i++) await frame();
  on = false;
  const z1 = st.zoom;
  const log = window.planmark.zoomNotes.filter((e) => e.t >= Math.floor(logFrom));
  const lt = window.__longTasks.slice(ltBefore);
  const out = {
    zoomFrom: z0, zoomTo: z1, ratio: z1 / z0, max: sv.max, min: sv.min,
    frames: gaps.filter(([, after]) => !after).map(([d]) => d), drift,
    blankGesture, blankSettle, firstBlank,
    relayoutMs: log.length ? Math.max(...log.map((e) => parseFloat(e.slowestRelayout))) : null,
    zoomLogLines: log.length,
    longTasks: lt.length, longestTask: Math.round(lt.reduce((m, e) => Math.max(m, e[1]), 0)),
    sharpMs, sharpHow, ...(caps.length ? { sharpCaps: caps } : {}),
  };
  if (pending) out.error = `not sharp ${settleMs} ms after the gesture: ${pending.join(', ')}`;
  return out;
}

// ---- in Node ----

// Checks one gesture's numbers. Returns a reason it can't count, or null.
function rejectGesture(g, r, steps) {
  if (r.error) return r.error;
  if (r.frames.length < steps - 1) return `only ${r.frames.length} frames for ${steps} steps`;
  if (r.relayoutMs == null || !Number.isFinite(r.relayoutMs)) return 'the app logged no relayout for it';
  if (r.sharpMs == null) return 'no time to sharp';
  const atLimit = Math.abs(r.zoomTo - r.max) < 1e-3 * r.max || Math.abs(r.zoomTo - r.min) < 1e-3 * r.min;
  if (atLimit) return `held at the zoom limit (${Math.round(r.zoomTo * 100)}%)`;
  const want = expectedRatio(g, steps);
  if (Math.abs(r.ratio / want - 1) > RATIO_TOLERANCE) return `zoomed ×${r.ratio.toFixed(3)} instead of ×${want.toFixed(3)} (more than ${RATIO_TOLERANCE * 100}% off)`;
  return null;
}
// The zoom a gesture should end at, as a multiple of where it started: a pinch, its fingers' scale; a
// Ctrl + scroll (a trackpad pinch as Chromium sends it: wheel events with Ctrl, pixel steps), the app's
// own rate for it, e^(−0.01 per pixel), so 20 steps of −5 px is e ≈ ×2.718 and of +5 px, 1/e.
const CTRL_RATE = 0.01; // (src/main.js: zoomSmooth(zoomTarget() * Math.exp(-dy * (pinch ? 0.01 : 0.0025))))
const RATIO_TOLERANCE = 0.05;
function expectedRatio(g, steps) {
  return g.kind === 'pinch' ? g.amount : Math.exp(-g.amount * steps * CTRL_RATE);
}

// The numbers of several runs of one gesture: each run must count.
function summarize(g, rs, steps) {
  const bad = rs.map((r) => rejectGesture(g, r, steps)).filter(Boolean);
  if (bad.length) return { error: bad[0], failedRuns: bad.length };
  const frames = rs.flatMap((r) => r.frames);
  return {
    zoomed: +med(rs.map((r) => r.ratio)).toFixed(2),
    from: Math.round(rs[0].zoomFrom * 1000) / 10,
    frameMedian: +med(frames).toFixed(1), frameP95: +pct(frames, 0.95).toFixed(1), frameWorst: +Math.max(...frames).toFixed(1),
    relayoutMs: Math.round(med(rs.map((r) => r.relayoutMs))),
    longTasks: rs.reduce((n, r) => n + r.longTasks, 0), longestTask: Math.max(...rs.map((r) => r.longestTask)),
    blankGesture: rs.reduce((n, r) => n + r.blankGesture, 0), blankSettle: rs.reduce((n, r) => n + r.blankSettle, 0),
    firstBlank: rs.find((r) => r.firstBlank)?.firstBlank || null,
    driftPx: +Math.max(...rs.map((r) => r.drift)).toFixed(1),
    sharpMs: med(rs.map((r) => r.sharpMs)), sharpHow: [...new Set(rs.map((r) => r.sharpHow))].join('/'),
    ...(rs.some((r) => r.sharpCaps) ? { sharpCapped: rs.find((r) => r.sharpCaps).sharpCaps[0] } : {}),
  };
}

// The starting zoom for a gesture in this view mode: START.fit × the fitted zoom, lowered so the zoom
// the gesture asks for stays within the limits. Null if it can't.
function startZoom(g, fit, lim) {
  const top = g.kind === 'pinch' ? Math.max(1, g.amount) : g.amount < 0 ? 3.2 : 1; // (Ctrl + scroll: up to about ×3)
  let z = fit * START.fit;
  if (g.amount < 1 && g.kind === 'pinch') z = fit * START.fit / g.amount; // (out: from where "in" ends)
  if (g.kind === 'ctrl' && g.amount > 0) z = fit * START.fit * 3;
  z = Math.min(z, lim.max / (top * 1.05));
  const bottom = g.kind === 'pinch' ? Math.min(1, g.amount) : g.amount < 0 ? 1 : 1 / 3.2;
  if (z * bottom < lim.min * 1.05) return null;
  return z;
}

// The page-side helpers the gestures use, put in every page before it loads.
const installHelpers = (p) => p.addInitScript(`window.__benchBlankNow = ${blankNow.toString()};`);

async function openDoc(p, { url, file, viewer, markups, heavy = false }) {
  await installHelpers(p);
  await p.addInitScript((v2) => {
    localStorage.setItem('planmark.viewer2', JSON.stringify(v2));
    localStorage.setItem('planmark.openZoom', JSON.stringify('fit'));
    window.__longTasks = [];
    try { new PerformanceObserver((l) => { for (const e of l.getEntries()) window.__longTasks.push([e.startTime, e.duration]); }).observe({ type: 'longtask', buffered: true }); } catch { /* not here */ }
  }, viewer === 'new');
  await p.goto(`${url}/index.html`);
  await p.waitForFunction(() => window.planmark?.openBytes && window.planmark.viewSettled);
  const later = p.locator('button[value=later]');
  if (await later.isVisible().catch(() => false)) await later.click();
  const t0 = Date.now();
  await p.setInputFiles('#fileInput', file);
  const opened = await p.waitForFunction(() => window.planmark.openTimes[0]?.allShown != null, null, { timeout: 120000 }).then(() => true, () => false);
  if (!opened) throw new Error('the PDF never finished opening (no allShown time)');
  const open = await p.evaluate(() => ({ ...window.planmark.openTimes[0] }));
  open.wall = Date.now() - t0;
  for (const k of ['import', 'loaded', 'shown', 'firstPage', 'allShown']) if (!Number.isFinite(open[k])) throw new Error(`open time "${k}" is missing`);
  const pages = await p.evaluate((heavy) => { const st = window.planmark.state; if (heavy) for (const pv of st.pages) pv.heavy = true; return st.pages.length; }, heavy);
  const page = Math.floor(pages / 2);
  if (markups) {
    const made = await p.evaluate(async ({ n, page }) => {
      const pv = window.planmark.state.pages[page];
      const W = pv.base.width; const H = pv.base.height;
      let seed = 3; const r = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
      const kinds = ['rect', 'cloud', 'polyline', 'measure'];
      const list = Array.from({ length: n }, (_, i) => {
        const type = kinds[i % kinds.length]; const x = 40 + r() * (W - 200); const y = 40 + r() * (H - 200); const w = 20 + r() * 120; const h = 20 + r() * 80;
        return type === 'polyline' || type === 'measure' ? { type, page: page + 1, points: type === 'measure' ? [[x, y], [x + w, y + h]] : [[x, y], [x + w, y], [x + w, y + h], [x + w / 2, y + h * 1.4]] } : { type, page: page + 1, rect: [x, y, x + w, y + h] };
      });
      const call = (id, method, params) => window.planmarkMCP.handle(JSON.stringify({ jsonrpc: '2.0', id, method, params }));
      await call(1, 'initialize', { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'view-bench', version: '1' } });
      for (let i = 0; i < list.length; i += 250) await call(2 + i, 'tools/call', { name: 'create_markups', arguments: { markups: list.slice(i, i + 250) } });
      return window.planmark.state.items.filter((it) => it.page === page).length;
    }, { n: markups, page });
    if (made < markups) throw new Error(`only ${made} of ${markups} markups were made`);
  }
  return { open, pages, page };
}

// Switches view mode and checks the screen shows it (not just the setting): throws if it didn't happen.
async function setMode(p, mode) {
  if (mode !== 'single' && mode !== 'continuous') throw new Error(`couldn't switch to ${mode} (not a view mode)`);
  const got = await p.evaluate(async (mode) => {
    window.planmark.setViewMode(mode);
    await new Promise((r) => setTimeout(r, 600));
    const pages = document.querySelector('#pages');
    const shown = pages.classList.contains('single') ? 'single' : 'continuous';
    return window.planmark.state.viewMode === shown ? shown : `${window.planmark.state.viewMode}, screen shows ${shown}`;
  }, mode);
  if (got !== mode) throw new Error(`couldn't switch to ${mode} (still ${got})`);
}

// One gesture kind in one mode, `runs` times, each from the same starting view.
async function measure(p, { g, mode, page, runs, steps = STEPS, settleMs = SETTLE_MS }) {
  const box = await p.locator('#viewer').boundingBox();
  const lim = await p.evaluate(({ page }) => { const st = window.planmark.state; const v = window.planmark.benchView({ page, zoom: st.zoom, clientX: 0, clientY: 0 }); return v; }, { page });
  const fit = mode === 'single' ? lim.fitPage : lim.fitWidth;
  const z = startZoom(g, fit, lim);
  if (!z) return { error: `can't zoom ×${g.kind === 'pinch' ? g.amount.toFixed(2) : '3'} within this mode's limits (${Math.round(lim.min * 100)}-${Math.round(lim.max * 100)}%)` };
  const rs = [];
  for (let i = 0; i < runs; i++) rs.push(await p.evaluate(gestureInPage, { g, steps, settleMs, box, start: { ...START, page, zoom: z } }));
  return summarize(g, rs, steps);
}

function fingerprintOf({ bytes, pages, viewer, markups, heavy = false, runs, browser }) {
  const benchCode = fs.readFileSync(__filename);
  return {
    pdfSha256: sha(bytes), pdfBytes: bytes.length, pages,
    config: { viewer, markups, ...(heavy ? { heavy } : {}), runs, steps: STEPS, viewport: VIEWPORT, gestures: GESTURES, start: START, settleMs: SETTLE_MS },
    benchSha256: sha(benchCode), browser,
  };
}

// What makes two results comparable, or why not.
function notComparable(a, b) {
  if (a.schema !== SCHEMA || b.schema !== SCHEMA) return `schema ${a.schema} vs ${b.schema} (this benchmark writes ${SCHEMA})`;
  const fa = a.fingerprint; const fb = b.fingerprint;
  if (!fa || !fb) return 'no fingerprint';
  if (fa.pdfSha256 !== fb.pdfSha256) return 'another PDF (SHA-256 differs)';
  if (JSON.stringify(fa.config) !== JSON.stringify(fb.config)) return 'other settings (viewer, markups, runs, gestures or window)';
  if (fa.benchSha256 !== fb.benchSha256) return 'another version of this benchmark';
  if (fa.browser !== fb.browser) return `another browser (${fa.browser} vs ${fb.browser})`;
  return null;
}

// Worse than the baseline: a list of what. Throws if not comparable.
function compare(old, cur, slack = 15) {
  const why = notComparable(old, cur);
  if (why) { const e = new Error(`Not comparable: ${why}.`); e.code = 3; throw e; }
  const worse = [];
  const cmp = (name, a, b, min = 5) => { if (a != null && b != null && b > a * (1 + slack / 100) && b - a > min) worse.push(`${name}: ${a} -> ${b}`); };
  for (const k of ['loaded', 'shown', 'firstPage', 'allShown']) cmp(`open ${k}`, old.open[k], cur.open[k], 20);
  for (const [k, z] of Object.entries(cur.zooms)) {
    const o = old.zooms[k];
    if (z.error && !o?.error) { worse.push(`${k}: couldn't be measured now (${z.error})`); continue; }
    if (!o || o.error || z.error) continue;
    for (const m of ['frameMedian', 'frameP95', 'relayoutMs', 'sharpMs']) cmp(`${k} ${m}`, o[m], z[m]);
    if (z.blankGesture + z.blankSettle > o.blankGesture + o.blankSettle) worse.push(`${k} blank frames: ${o.blankGesture + o.blankSettle} -> ${z.blankGesture + z.blankSettle}`);
    if (z.driftPx > 2 && z.driftPx > o.driftPx + 0.5) worse.push(`${k} drift: ${o.driftPx} -> ${z.driftPx} px`);
  }
  cmp('canvas memory', old.memory.canvasMB, cur.memory.canvasMB, 20);
  return worse;
}

async function main() {
  const { chromium } = require('playwright');
  const fail = (code, msg) => { console.error(msg); process.exit(code); };
  const args = process.argv.slice(2);
  const opt = (k, d) => {
    const i = args.indexOf(`--${k}`);
    if (i < 0) return d;
    const v = args[i + 1];
    if (v == null || v.startsWith('--')) fail(2, `--${k} needs a value.`);
    args.splice(i, 2);
    return v;
  };
  const viewer = opt('viewer', 'old');
  if (!['old', 'new'].includes(viewer)) fail(2, '--viewer is old or new.');
  const markups = Math.max(0, Number(opt('markups', 0)) | 0);
  // --heavy: every sheet treated as heavy (slow to draw), as on a Mac with big civil sheets, where
  // the new viewer keeps pictures at zoom steps and draws an exact one once a zoom stops.
  const hi = args.indexOf('--heavy');
  const heavy = hi >= 0;
  if (heavy) args.splice(hi, 1);
  const runs = Math.max(1, Math.min(20, Number(opt('runs', 3)) | 0));
  const slack = Math.max(1, Number(opt('slack', 15)));
  const jsonOut = opt('json', null);
  const baseline = opt('baseline', null);
  const url = opt('url', 'http://127.0.0.1:8765');
  const unknown = args.filter((a) => a.startsWith('--'));
  if (unknown.length) fail(2, `Unknown option: ${unknown.join(' ')}`);
  const root = path.resolve(__dirname, '..');
  const file = path.resolve(args[0] || 'samples/sample-plan.pdf');
  if (!fs.existsSync(file)) fail(2, `No such PDF: ${file}`);
  const old = baseline ? JSON.parse(fs.readFileSync(baseline, 'utf8')) : null;
  const bytes = fs.readFileSync(file);

  const b = await chromium.launch();
  const browser = `Chromium ${b.version()} headless`;
  const p = await b.newPage({ viewport: VIEWPORT });
  const pageErrors = [];
  p.on('pageerror', (e) => pageErrors.push(e.message));
  let doc;
  try { doc = await openDoc(p, { url, file, viewer, markups, heavy }); } catch (e) { await b.close(); fail(2, `Couldn't open: ${e.message}`); }
  const cdp = await p.context().newCDPSession(p);
  await cdp.send('Performance.enable');
  const metrics = async () => Object.fromEntries((await cdp.send('Performance.getMetrics')).metrics.map((m) => [m.name, m.value]));
  const zooms = {};
  const errors = [];
  for (const mode of ['single', 'continuous']) {
    try { await setMode(p, mode); } catch (e) { errors.push(e.message); for (const g of GESTURES) zooms[`${mode} ${g.name}`] = { error: e.message }; continue; }
    for (const g of GESTURES) {
      const m0 = await metrics();
      const z = await measure(p, { g, mode, page: doc.page, runs });
      const m1 = await metrics();
      if (!z.error) {
        // Where the time went (Chrome's counters, ms a gesture, until sharp): scripts, style, layout, the rest (painting mostly).
        const d = (k) => Math.round(((m1[k] || 0) - (m0[k] || 0)) * 1000 / runs);
        Object.assign(z, { scriptMs: d('ScriptDuration'), styleMs: d('RecalcStyleDuration'), layoutMs: d('LayoutDuration') });
        z.otherMs = Math.max(0, d('TaskDuration') - z.scriptMs - z.styleMs - z.layoutMs);
      } else errors.push(`${mode} ${g.name}: ${z.error}`);
      zooms[`${mode} ${g.name}`] = z;
    }
  }
  const memory = await p.evaluate(() => {
    let px = 0;
    for (const c of document.querySelectorAll('.pages canvas')) px += c.width * c.height;
    return { canvasMB: Math.round(px * 4 / 1e6), heapMB: performance.memory ? Math.round(performance.memory.usedJSHeapSize / 1e6) : null };
  });
  await b.close();
  errors.push(...pageErrors.map((m) => `page error: ${m}`));

  const result = {
    schema: SCHEMA,
    fingerprint: fingerprintOf({ bytes, pages: doc.pages, viewer, markups, heavy, runs, browser }),
    environment: { browser, engine: 'PDF.js (no macOS or Windows engine here)', native: false, note: 'Chromium numbers, made-up gestures: not a Mac measurement' },
    file: path.relative(root, file).split(path.sep).join('/'), pages: doc.pages, page: doc.page + 1, viewer, markups, runs,
    open: doc.open, zooms, memory, errors,
  };
  const t = (o) => Object.entries(o).filter(([k]) => k !== 'firstBlank').map(([k, v]) => `${k}=${v}`).join(' ');
  console.log(`${result.file} · ${doc.pages} pages · ${(bytes.length / 1e6).toFixed(1)} MB · ${markups} markups · ${viewer} viewer · gestures on page ${doc.page + 1} · ${browser} (not a Mac measurement)`);
  console.log(`open (ms)  ${t(doc.open)}`);
  for (const [k, z] of Object.entries(zooms)) console.log(`${k.padEnd(22)} ${z.error ? `NOT MEASURED: ${z.error}` : t(z)}${z.firstBlank ? ` firstBlank=p${z.firstBlank.page}:${z.firstBlank.why}` : ''}`);
  console.log(`memory     ${t(memory)}`);
  if (jsonOut) fs.writeFileSync(jsonOut, JSON.stringify(result, null, 2));
  if (errors.length) { console.log(`\n${errors.length} measurement(s) failed:\n  ${errors.join('\n  ')}`); }
  if (old) {
    let worse;
    try { worse = compare(old, result, slack); } catch (e) { fail(e.code || 3, e.message); }
    if (worse.length) { console.log(`\nWorse than the baseline (over ${slack}%):\n  ${worse.join('\n  ')}`); process.exit(1); }
    console.log('\nNo worse than the baseline.');
  }
  process.exit(errors.length ? 2 : 0);
}

module.exports = { installHelpers, expectedRatio, RATIO_TOLERANCE, SCHEMA, STEPS, GESTURES, START, blankNow, gestureInPage, rejectGesture, summarize, startZoom, openDoc, setMode, measure, fingerprintOf, notComparable, compare };
if (require.main === module) main().catch((e) => { console.error(e); process.exit(2); });
