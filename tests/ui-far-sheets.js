// Sheets far from view (main.js): in a long set, only the sheets around the view have what's on them
// laid out; the others show their empty box. Run in both viewers (the current one and Preferences ›
// Mouse & zoom › New page viewer), on a 120-page set of mixed sizes with turned pages and form fields
// on pages 2, 60 and 100. Checked:
// - far sheets are marked, and a markup on one is still there and sized for the zoom when it comes back
// - nothing in sight is ever left hidden: in the very next frame after a scroll bar jump or a fast zoom
//   out, and after a page picked in Single page, Continuous / Single switches and a tab switch
// - mixed sizes and turned pages: each page's markup layer matches its own size when it comes back
// - Tab / Shift+Tab between form fields on sheets far apart: the far sheet is shown and its field
//   focused, in Continuous and Single page, and what was typed is kept
// - split view: the long set in one side, another document in the other, each side's sheets show
// Run with `python3 serve.py` going, then: node tests/ui-far-sheets.js
// (needs Playwright: NODE_PATH=$(npm root -g) if it's installed globally).
const { chromium } = require('playwright');
const fs = require('fs');
const os = require('os');
const path = require('path');

const URL = 'http://127.0.0.1:8765/index.html';
let failed = 0;
let prefix = '';
const check = (ok, name, info) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${prefix}${name}${info ? ` (${info})` : ''}`); if (!ok) failed++; };

// Pages: letter, ARCH D and tabloid in turn; every 7th page turned a quarter; text fields on pages 2
// (two), 60 (one and a check box) and 100 (one).
async function makePdf(p) {
  const bytes = await p.evaluate(async () => {
    const { PDFDocument, StandardFonts, degrees } = await import('/vendor/pdf-lib.esm.min.js');
    const d = await PDFDocument.create();
    const f = await d.embedFont(StandardFonts.Helvetica);
    const form = d.getForm();
    const sizes = [[612, 792], [2592, 1728], [792, 1224]];
    for (let i = 0; i < 120; i++) {
      const pg = d.addPage(sizes[i % 3]);
      pg.drawText(`Page ${i + 1}`, { x: 60, y: 60, size: 30, font: f });
      if (i % 7 === 3) pg.setRotation(degrees(90));
      const field = (name, y) => form.createTextField(name).addToPage(pg, { x: 100, y, width: 200, height: 24, font: f });
      if (i === 1) { field('p2a', 400); field('p2b', 340); }
      if (i === 59) { field('p60', 400); form.createCheckBox('p60check').addToPage(pg, { x: 100, y: 300, width: 18, height: 18 }); }
      if (i === 99) field('p100', 400);
    }
    return Array.from(await d.save());
  });
  const file = path.join(os.tmpdir(), 'far-sheets.pdf');
  fs.writeFileSync(file, Buffer.from(bytes));
  return file;
}

async function run(b, viewer) {
  prefix = `[${viewer} viewer] `;
  const p = await b.newPage({ viewport: { width: 1400, height: 900 } });
  p.on('pageerror', (e) => { console.log(`${prefix}page error:`, e.message); failed++; });
  await p.addInitScript((v2) => { localStorage.setItem('planmark.openZoom', JSON.stringify('fit')); localStorage.setItem('planmark.viewer2', JSON.stringify(v2)); }, viewer === 'new');
  await p.goto(URL);
  const file = await makePdf(p);
  await p.setInputFiles('#fileInput', file);
  await p.waitForFunction(() => window.planmark?.state?.pages?.length === 120);
  await p.waitForTimeout(1500);
  const later = p.locator('button[value=later]');
  if (await later.isVisible()) { await later.click(); await p.waitForTimeout(300); }
  await p.evaluate(() => window.planmark.setViewMode('continuous'));
  await p.waitForTimeout(800);

  // A markup on page 100 (far from the top).
  await p.evaluate(async () => {
    const call = (id, method, params) => window.planmarkMCP.handle(JSON.stringify({ jsonrpc: '2.0', id, method, params }));
    await call(1, 'initialize', { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'test', version: '1' } });
    await call(2, 'tools/call', { name: 'create_markups', arguments: { markups: [{ type: 'rect', page: 100, rect: [100, 100, 300, 300] }] } });
  });
  await p.waitForTimeout(500);

  // What's in sight now (each page whose box meets the view): any still far, or with its picture hidden.
  const inSight = () => p.evaluate(() => {
    const st = window.planmark.state;
    const v = document.querySelector('#viewer').getBoundingClientRect();
    const shown = st.pages.filter((pv) => { const r = pv.el.getBoundingClientRect(); return r.width && r.bottom > v.top && r.top < v.bottom && r.right > v.left && r.left < v.right; });
    return { n: shown.length, far: shown.filter((pv) => pv.el.classList.contains('far')).map((pv) => pv.index + 1), hidden: shown.filter((pv) => getComputedStyle(pv.canvas).display === 'none').map((pv) => pv.index + 1) };
  });
  // The same, in the very next frame after `act` (before the page watcher reports).
  const nextFrame = (act) => p.evaluate(async (act) => {
    const st = window.planmark.state;
    const v = document.querySelector('#viewer');
    new Function('st', 'v', act)(st, v); // eslint-disable-line no-new-func
    await new Promise((r) => requestAnimationFrame(r));
    const vr = v.getBoundingClientRect();
    const shown = st.pages.filter((pv) => { const r = pv.el.getBoundingClientRect(); return r.width && r.bottom > vr.top && r.top < vr.bottom && r.right > vr.left && r.left < vr.right; });
    return { n: shown.length, far: shown.filter((pv) => pv.far || pv.el.classList.contains('far')).map((pv) => pv.index + 1) };
  }, act);
  const scrollTo = (n) => p.evaluate((i) => { const st = window.planmark.state; const v = document.querySelector('#viewer'); v.scrollTop += st.pages[i].el.getBoundingClientRect().top - v.getBoundingClientRect().top - 24; }, n - 1);
  // A page's markup layer against its own laid-out size.
  const layers = (n) => p.evaluate((i) => { const pv = window.planmark.state.pages[i]; return { far: !!pv.far, rot: pv.rotate, w: +pv.svg.getAttribute('width'), h: +pv.svg.getAttribute('height'), vw: pv.vp.width, vh: pv.vp.height, boxW: pv.el.offsetWidth, boxH: pv.el.offsetHeight }; }, n - 1);
  const sized = (l) => !l.far && Math.abs(l.w - l.vw) < 0.5 && Math.abs(l.h - l.vh) < 0.5 && Math.abs(l.boxW - l.vw) < 1.5 && Math.abs(l.boxH - l.vh) < 1.5;

  const start = await p.evaluate(() => { const st = window.planmark.state; return { far: st.pages.filter((pv) => pv.far).length, near: st.pages.filter((pv) => !pv.far).length }; });
  check(start.far > 80 && start.near >= 2, 'far sheets are marked, the ones around the view are not', `${start.far} far, ${start.near} near`);
  // "Far" means about three screens away, not just off screen: scrolled into the middle of the set,
  // the sheets one to two screens above and below the view still show.
  await p.evaluate(() => { const v = document.querySelector('#viewer'); v.scrollTop = v.scrollHeight / 3; });
  await p.waitForTimeout(600);
  const ring = await p.evaluate(() => {
    const v = document.querySelector('#viewer').getBoundingClientRect();
    const out = { near: [], far: [] };
    for (const pv of window.planmark.state.pages) {
      const r = pv.el.getBoundingClientRect();
      const gap = r.top > v.bottom ? (r.top - v.bottom) / v.height : r.bottom < v.top ? (v.top - r.bottom) / v.height : 0;
      if (gap > 0.2 && gap < 1.8) out.near.push([pv.index + 1, +gap.toFixed(1), !pv.far]);
      if (gap > 4) out.far.push(!!pv.far);
    }
    return out;
  });
  check(ring.near.length >= 2 && ring.near.every((x) => x[2]) && ring.far.length > 0 && ring.far.every(Boolean), 'sheets 0.2-1.8 screens off the view still show, ones over 4 screens away are far', JSON.stringify({ near: ring.near, far: ring.far.length }));
  const s0 = await inSight();
  check(s0.n > 0 && !s0.far.length && !s0.hidden.length, 'every sheet in sight shows', JSON.stringify(s0));
  check((await layers(100)).far, 'page 100 is far');

  // Zoomed in a little while page 100 was far, then the scroll bar dragged far down.
  await p.evaluate(() => { const v = document.querySelector('#viewer'); const r = v.getBoundingClientRect(); for (let i = 0; i < 3; i++) v.dispatchEvent(new WheelEvent('wheel', { bubbles: true, cancelable: true, ctrlKey: true, deltaY: -20, deltaMode: 0, clientX: r.left + 300, clientY: r.top + 300 })); });
  await p.waitForTimeout(500);
  const jump = await nextFrame('v.scrollTop = v.scrollHeight * 0.55;');
  check(jump.n > 0 && !jump.far.length, 'a scroll bar jump: the sheets there show in the very next frame', JSON.stringify(jump));
  await scrollTo(100);
  await p.waitForTimeout(600);
  const l100 = await layers(100);
  check(sized(l100), 'page 100 back: its markup layer sized for the zoom it was laid out at meanwhile', JSON.stringify(l100));
  const shapes = await p.evaluate(() => window.planmark.state.pages[99].svg.querySelectorAll('rect, path, polygon').length);
  check(shapes > 0, 'page 100\'s markup is there', `${shapes} shapes`);

  // Mixed sizes and turned pages: each one's layers match its own size as it comes back.
  for (const n of [46, 47, 48, 53]) { // (46: turned letter; 47: ARCH D; 48: tabloid; 53: turned tabloid)
    await scrollTo(n);
    await p.waitForTimeout(400);
    const l = await layers(n);
    check(sized(l), `page ${n} (${['letter', 'ARCH D', 'tabloid'][(n - 1) % 3]}${l.rot ? `, turned ${l.rot}°` : ''}): layers sized to the page`, JSON.stringify(l));
  }

  // Form fields across far sheets (Continuous): Tab from page 2's last field to page 60's, Shift+Tab back.
  await scrollTo(1);
  await p.waitForTimeout(700);
  const field = (n, k = 0) => p.locator(`.page[data-index="${n - 1}"] .formlayer :is(input, select, textarea)`).nth(k);
  const focusInfo = () => p.evaluate(() => {
    const a = document.activeElement;
    const pg = a?.closest?.('.page');
    const st = window.planmark.state;
    const pv = pg && st.pages[+pg.dataset.index];
    const vr = document.querySelector('#viewer').getBoundingClientRect();
    const r = a?.getBoundingClientRect?.();
    return { page: pv ? pv.index + 1 : null, far: pv ? !!pv.far : null, onScreen: !!r && r.width > 0 && r.top >= vr.top && r.bottom <= vr.bottom, values: { ...st.formValues } };
  });
  check(await p.evaluate(() => window.planmark.state.pages[59].far), 'page 60 (form fields) starts far');
  await field(2, 1).click();
  await p.keyboard.type('second');
  await p.keyboard.press('Tab');
  await p.waitForTimeout(600);
  let fi = await focusInfo();
  check(fi.page === 60 && !fi.far && fi.onScreen, 'Tab from page 2\'s last field: page 60 shown, its first field focused', JSON.stringify({ ...fi, values: undefined }));
  check(fi.values.p2b === 'second', 'what was typed on page 2 is kept', JSON.stringify(fi.values));
  await p.keyboard.type('sixty');
  await p.keyboard.press('Shift+Tab');
  await p.waitForTimeout(600);
  fi = await focusInfo();
  check(fi.page === 2 && fi.onScreen, 'Shift+Tab from page 60\'s first field: back to page 2\'s last field', JSON.stringify({ ...fi, values: undefined }));
  check(fi.values.p60 === 'sixty' && fi.values.p2b === 'second', 'both values kept', JSON.stringify(fi.values));
  // Within a sheet the browser's own order still works (page 60: text field, then check box).
  await p.keyboard.press('Tab');
  await p.waitForTimeout(600);
  await p.keyboard.press('Tab');
  await p.waitForTimeout(200);
  fi = await focusInfo();
  check(fi.page === 60 && (await p.evaluate(() => document.activeElement.type)) === 'checkbox', 'Tab within page 60: on to its check box', JSON.stringify({ ...fi, values: undefined }));
  await p.keyboard.press('Tab');
  await p.waitForTimeout(600);
  fi = await focusInfo();
  check(fi.page === 100 && fi.onScreen, 'Tab from page 60\'s check box: page 100\'s field', JSON.stringify({ ...fi, values: undefined }));

  // The form's last field: no sheet after it has fields, so Tab goes on as it always does (to the next
  // thing on the page that takes focus), keeping what was typed; the same once every sheet is known.
  await p.evaluate(() => { window.__tabPrevented = []; addEventListener('keydown', (e) => { if (e.key === 'Tab') window.__tabPrevented.push(e.defaultPrevented); }); });
  const outside = () => p.evaluate(() => { const a = document.activeElement; return { body: a === document.body, inForm: !!a?.closest?.('.formlayer'), tag: a?.tagName, id: a?.id, after: !!(document.querySelector('#viewer').compareDocumentPosition(a) & Node.DOCUMENT_POSITION_FOLLOWING) }; });
  await p.keyboard.type('hundred');
  await p.keyboard.press('Tab');
  await p.waitForTimeout(800);
  let o = await outside();
  check(!o.body && !o.inForm && o.after, 'Tab from the form\'s last field (sheets after it not read yet, the field rebuilt when its value went in): on to the next thing after the view that takes focus', JSON.stringify(o));
  check((await focusInfo()).values.p100 === 'hundred', '... what was typed there is kept');
  await field(100).click();
  await p.keyboard.press('Tab');
  await p.waitForTimeout(300);
  o = await outside();
  const prevented = await p.evaluate(() => window.__tabPrevented.at(-1));
  check(prevented === false && !o.body && !o.inForm, 'Tab from the last field (every sheet after it known): the browser\'s own Tab, not taken over', JSON.stringify({ prevented, ...o }));
  await scrollTo(1);
  await p.waitForTimeout(500);
  await field(2, 0).click();
  await p.keyboard.press('Shift+Tab');
  await p.waitForTimeout(300);
  o = await outside();
  check(!o.body && !o.inForm && (await p.evaluate(() => window.__tabPrevented.at(-1))) === false, 'Shift+Tab from the form\'s first field: the browser\'s own, focus not lost', JSON.stringify(o));

  // Called off: while the next sheet is still being looked for (page 30's annotations held back), a
  // click on another field, or focus moved elsewhere, wins: nothing is focused later. Values kept.
  const hold = () => p.evaluate(() => {
    const pv = window.planmark.state.pages[29];
    pv.annotsLoading = null; pv.annotsFailed = undefined;
    pv.pdfPage.__ga ??= pv.pdfPage.getAnnotations.bind(pv.pdfPage);
    pv.pdfPage.getAnnotations = () => new Promise((r) => { window.__release = () => r([]); });
  });
  await hold();
  await field(2, 1).click();
  await p.keyboard.press('Control+a');
  await p.keyboard.type('held');
  await p.keyboard.press('Tab');
  await p.waitForTimeout(300);
  const waiting = await p.evaluate(() => document.activeElement?.closest?.('.page')?.dataset.index);
  check(waiting === '1', 'while the next sheet is looked for, the field left keeps focus', waiting);
  await field(2, 0).click();
  await p.evaluate(() => window.__release());
  await p.waitForTimeout(600);
  fi = await focusInfo();
  check(fi.page === 2 && (await p.evaluate(() => document.activeElement.closest('.formlayer') && document.activeElement === document.querySelectorAll('.page[data-index="1"] .formlayer input')[0])), 'a click on another field meanwhile: Tab called off, focus stays where clicked', JSON.stringify({ ...fi, values: undefined }));
  check(fi.values.p2b === 'held', '... and what was typed is kept', JSON.stringify(fi.values));
  await hold();
  await field(2, 1).click();
  await p.keyboard.press('Tab');
  await p.waitForTimeout(300);
  await p.evaluate(() => document.querySelector('#pgNum').focus());
  await p.evaluate(() => window.__release());
  await p.waitForTimeout(600);
  check(await p.evaluate(() => document.activeElement.id === 'pgNum'), 'focus moved elsewhere meanwhile: Tab called off');
  await hold();
  await field(2, 1).click();
  await p.keyboard.press('Tab');
  await p.waitForTimeout(300);
  await p.keyboard.press('x');
  await p.evaluate(() => window.__release());
  await p.waitForTimeout(600);
  fi = await focusInfo();
  check(fi.page === 2, 'another key meanwhile: Tab called off', JSON.stringify({ ...fi, values: undefined }));
  await p.evaluate(() => { const pv = window.planmark.state.pages[29]; pv.pdfPage.getAnnotations = pv.pdfPage.__ga; pv.annotsLoading = null; document.activeElement.blur(); });

  // A sheet between whose only field can't take focus (read-only PlanMark field on page 30): Tab goes on past it.
  await p.evaluate(() => {
    const st = window.planmark.state;
    st.items.push({ id: 'ro30', type: 'field', ftype: 'text', page: 29, rect: [100, 400, 300, 424], name: 'ro30', readOnly: true, color: '#6b7480' });
    for (const pv of st.pages.slice(2, 59)) { pv.annotsLoading = null; pv.annotsFailed = undefined; }
  });
  await scrollTo(1);
  await p.waitForTimeout(500);
  await field(2, 1).click();
  await p.keyboard.press('Tab');
  await p.waitForTimeout(800);
  fi = await focusInfo();
  check(fi.page === 60 && fi.onScreen, 'a sheet between with only a read-only field: Tab goes on to page 60', JSON.stringify({ ...fi, values: undefined }));
  await scrollTo(30);
  await p.waitForTimeout(700);
  check(await p.evaluate(() => !!document.querySelector('.page[data-index="29"] .formlayer input[disabled]')), '... that field is on page 30 all the same, switched off');
  await p.evaluate(() => { const st = window.planmark.state; st.items.splice(st.items.findIndex((it) => it.id === 'ro30'), 1); for (const pv of st.pages) { pv.formKey = ''; } });

  // A sheet between whose field turns out not to take focus once made (switched off as it's drawn): the
  // field left keeps focus while it's looked at, then Tab goes on to page 60, the value typed kept.
  await p.evaluate(() => {
    const st = window.planmark.state;
    st.items.push({ id: 'off30', type: 'field', ftype: 'text', page: 29, rect: [100, 400, 300, 424], name: 'off30', color: '#6b7480' });
    for (const pv of st.pages.slice(2, 59)) { pv.annotsLoading = null; pv.annotsFailed = undefined; pv.formKey = ''; }
    // (switched off the moment page 30's fields are drawn: the drawing goes through innerHTML)
    const d = Object.getOwnPropertyDescriptor(Element.prototype, 'innerHTML');
    window.__offUndo = () => Object.defineProperty(Element.prototype, 'innerHTML', d);
    Object.defineProperty(Element.prototype, 'innerHTML', { ...d, set(v) { d.set.call(this, v); if (this.classList?.contains('formlayer') && this.closest('.page')?.dataset.index === '29') { const a = document.activeElement; if (window.__heldAt30 == null) window.__heldAt30 = a === document.body ? 'body' : a?.closest?.('.page')?.dataset.index ?? a?.tagName; for (const x of this.querySelectorAll('input')) x.disabled = true; } } });
    window.__focusLog = []; window.__heldAt30 = null;
    window.__fl = (e) => window.__focusLog.push(e.target === document.body ? 'body' : e.target.closest?.('.page')?.dataset.index ?? e.target.tagName);
    addEventListener('focusin', window.__fl, true);
  });
  await scrollTo(1);
  await p.waitForTimeout(500);
  await field(2, 1).click();
  await p.keyboard.press('Control+a');
  await p.keyboard.type('kept');
  await p.keyboard.press('Tab');
  await p.waitForTimeout(900);
  fi = await focusInfo();
  const held = await p.evaluate(() => window.__heldAt30);
  const flog = await p.evaluate(() => { removeEventListener('focusin', window.__fl, true); window.__offUndo(); const st = window.planmark.state; st.items.splice(st.items.findIndex((it) => it.id === 'off30'), 1); st.pages[29].formKey = ''; return window.__focusLog; });
  check(fi.page === 60 && fi.values.p2b === 'kept', 'a sheet between whose only field can\'t take focus once made: Tab goes on to page 60, value kept', JSON.stringify({ ...fi, values: fi.values.p2b }));
  check(held === '1', '... page 2\'s field still had focus while page 30 was looked at', String(held));
  check(flog.at(-1) === '59', '... and focus then went to page 60\'s field', JSON.stringify(flog));

  // The next place to go after the form skips controls switched off by a <fieldset disabled> or [inert].
  await scrollTo(100);
  await p.waitForTimeout(500);
  await p.evaluate(() => {
    const st = window.planmark.state;
    for (const pv of st.pages.slice(100)) { pv.annotsLoading = null; pv.annotsFailed = undefined; }
    const box = document.createElement('div');
    box.id = 'offStops';
    box.innerHTML = '<fieldset disabled><button id="offA">a</button></fieldset><div inert><button id="offB">b</button></div>';
    st.pages[99].el.append(box);
  });
  await field(100).click();
  await p.keyboard.press('Tab');
  await p.waitForTimeout(800);
  o = await outside();
  check(!o.body && !o.inForm && !['offA', 'offB'].includes(o.id) && o.after, 'Tab past the form: controls in a disabled fieldset or an inert part are skipped', JSON.stringify(o));
  await p.evaluate(() => document.querySelector('#offStops').remove());

  // Zoomed far out quickly (Ctrl + scroll, big steps): every sheet now in sight shows in the next frame.
  const out = await nextFrame('const r = v.getBoundingClientRect(); for (let i = 0; i < 6; i++) v.dispatchEvent(new WheelEvent(\'wheel\', { bubbles: true, cancelable: true, ctrlKey: true, deltaY: 400, deltaMode: 0, clientX: r.left + 200, clientY: r.top + 200 }));');
  await p.waitForTimeout(400);
  const out2 = await inSight();
  check(!out.far.length, 'zoomed far out: no far sheet in sight in the next frame', JSON.stringify(out));
  check(out2.n > 3 && !out2.far.length && !out2.hidden.length, 'zoomed far out: every sheet in sight shows', JSON.stringify(out2));

  // The same in Single page: the sheet with the next field becomes the one shown.
  await p.evaluate(() => window.planmark.setViewMode('single'));
  await p.fill('#pgNum', '2');
  await p.press('#pgNum', 'Enter');
  await p.waitForTimeout(700);
  await field(2, 1).click();
  await p.keyboard.press('Tab');
  await p.waitForTimeout(700);
  fi = await focusInfo();
  const curPage = await p.evaluate(() => window.planmark.state.currentPage + 1);
  check(fi.page === 60 && curPage === 60 && !fi.far && fi.onScreen, 'Single page: Tab shows page 60 and focuses its field', JSON.stringify({ ...fi, values: undefined, curPage }));
  check(await p.locator('.page[data-index="59"] .formlayer input').first().inputValue({ timeout: 3000 }).catch(() => null) === 'sixty', 'page 60\'s field shows its value');
  await p.evaluate(() => document.activeElement.blur());

  // Single page: a sheet picked far down the set shows at once.
  await p.fill('#pgNum', '77');
  await p.press('#pgNum', 'Enter');
  await p.waitForTimeout(400);
  const cur = await p.evaluate(() => { const st = window.planmark.state; const pv = st.pages[st.currentPage]; return { page: st.currentPage + 1, far: pv.far, shown: getComputedStyle(pv.canvas).display !== 'none' }; });
  check(cur.page === 77 && !cur.far && cur.shown, 'Single page: page 77 picked, shown at once', JSON.stringify(cur));
  await p.evaluate(() => window.planmark.setViewMode('continuous'));
  await p.waitForTimeout(600);
  const back = await inSight();
  check(back.n > 0 && !back.far.length && !back.hidden.length, 'back to Continuous: every sheet in sight shows', JSON.stringify(back));

  // Another file in a new tab, then back: the sheets in sight show at once.
  const n0 = await p.evaluate(() => window.planmark.state.pages.length);
  await p.setInputFiles('#fileInput', path.join(__dirname, '..', 'samples', 'sample-plan.pdf'));
  await p.waitForFunction((n) => window.planmark.state.pages.length !== n, n0);
  await p.waitForTimeout(800);
  await p.locator('.tab .tname', { hasText: 'far-sheets' }).click();
  const sw = await p.evaluate(async () => {
    await new Promise((r) => requestAnimationFrame(r));
    const st = window.planmark.state;
    const vr = document.querySelector('#viewer').getBoundingClientRect();
    const shown = st.pages.filter((pv) => { const r = pv.el.getBoundingClientRect(); return r.width && r.bottom > vr.top && r.top < vr.bottom; });
    return { pages: st.pages.length, n: shown.length, far: shown.filter((pv) => pv.far).map((pv) => pv.index + 1) };
  });
  check(sw.pages === 120 && sw.n > 0 && !sw.far.length, 'back to this tab: the sheets in sight show at once', JSON.stringify(sw));

  // Split view: the long set on one side, the sample plan on the other. Each side's sheets show, and
  // scrolling the long set's side far down shows the sheets there.
  await p.click('#btnSplit');
  await p.waitForTimeout(1200);
  const sides = () => p.evaluate(() => {
    const out = [];
    for (const v of document.querySelectorAll('#viewer, #viewer2')) {
      if (!v.getBoundingClientRect().width) continue;
      const vr = v.getBoundingClientRect();
      const pages = [...v.querySelectorAll('.page')].filter((el) => { const r = el.getBoundingClientRect(); return r.width && r.bottom > vr.top && r.top < vr.bottom && r.right > vr.left && r.left < vr.right; });
      out.push({ id: v.id, all: v.querySelectorAll('.page').length, n: pages.length, far: pages.filter((el) => el.classList.contains('far')).map((el) => +el.dataset.index + 1) });
    }
    return out;
  });
  let sv = await sides();
  check(sv.length === 2 && sv.every((s) => s.n > 0 && !s.far.length), 'split view: both sides show their sheets', JSON.stringify(sv));
  // (the other side clicked first, so the long set's side is the one not in front)
  await p.evaluate(() => { const o = [...document.querySelectorAll('#viewer, #viewer2')].find((v) => v.querySelectorAll('.page').length !== 120); o?.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })); });
  await p.waitForTimeout(300);
  await p.evaluate(() => { for (const v of document.querySelectorAll('#viewer, #viewer2')) if (v.querySelectorAll('.page').length === 120) v.scrollTop = v.scrollHeight * 0.7; });
  await p.waitForTimeout(500);
  sv = await sides();
  const long = sv.find((s) => s.all === 120);
  check(long && long.n > 0 && !long.far.length, 'split view: the long set scrolled far down shows its sheets there', JSON.stringify(sv));
  const sideBefore = long?.id;
  await p.click('#btnSplit');
  await p.waitForTimeout(800);
  await p.locator('.tab .tname', { hasText: 'far-sheets' }).first().click();
  await p.waitForTimeout(800);
  // Split view closed: the long set's sheets are judged from the side it's on now (it may have moved).
  const after = await p.evaluate(() => {
    const host = [...document.querySelectorAll('.pages')].find((h) => h.querySelectorAll('.page').length === 120);
    const v = host.closest('#viewer, #viewer2');
    const vr = v.getBoundingClientRect();
    const out = { side: v.id, inSight: 0, inSightFar: 0, away: 0, awayNear: 0 };
    for (const el of host.querySelectorAll('.page')) {
      const r = el.getBoundingClientRect();
      const gap = r.top > vr.bottom ? (r.top - vr.bottom) / vr.height : r.bottom < vr.top ? (vr.top - r.bottom) / vr.height : 0;
      const far = el.classList.contains('far');
      if (!gap && r.right > vr.left && r.left < vr.right) { out.inSight++; if (far) out.inSightFar++; }
      if (gap > 4) { out.away++; if (!far) out.awayNear++; }
    }
    return out;
  });
  check(after.inSight > 0 && !after.inSightFar && after.away > 0 && !after.awayNear, `split view closed (long set on ${sideBefore} -> ${after.side}): sheets in sight show, sheets over 4 screens away are far`, JSON.stringify(after));
  await p.close();
}

(async () => {
  const b = await chromium.launch();
  for (const viewer of ['old', 'new']) await run(b, viewer);
  await b.close();
  console.log(failed ? `\n${failed} failed` : '\nall passed');
  process.exit(failed ? 1 : 0);
})();
