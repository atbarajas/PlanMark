// Click-through check that every toolbar you turn on can be seen, in a real browser: on a laptop-size
// window the Toolbars style wraps its rows (and a toolbar wider than the window wraps its buttons), a
// toolbar docked somewhere out of sight shows unticked and ticking it brings it to the top, and
// right-clicking blank space in the toolbar area opens the toolbar menu in every toolbar style.
// Run: python3 serve.py (port 8765), then: node tests/ui-toolbar-overflow.js
// Needs Playwright (require('playwright')). Exits 1 if a check fails.
const { chromium } = require('playwright');

const URL = process.env.PLANMARK_URL || 'http://127.0.0.1:8765/index.html';
let failed = 0;
const check = (cond, what) => { console.log(`${cond ? 'ok  ' : 'FAIL'} ${what}`); if (!cond) failed++; };
const LAYOUT = {
  top: [['select', 'markup', 'markup.shapes', 'modify', 'measure', 'scale', 'civil'], ['align', 'home.clipboard', 'markup.lines', 'markup.text-markup']],
  bottom: [['zoom']], left: [], right: [], railL: [], railR: [], panelL: [], panelR: [['review']],
};

(async () => {
  const b = await chromium.launch();
  const p = await b.newPage({ viewport: { width: 1280, height: 760 } });
  await p.addInitScript((lay) => {
    if (sessionStorage.getItem('tbOverflowSeeded')) return; // only the first load: later reloads keep what the test changed
    sessionStorage.setItem('tbOverflowSeeded', '1');
    localStorage.setItem('planmark.toolbar', JSON.stringify('bars'));
    localStorage.setItem('planmark.barsLocked', 'true');
    localStorage.setItem('planmark.barsLayout', JSON.stringify(lay));
    localStorage.setItem('planmark.barsFloat', JSON.stringify([{ id: 'view', x: 500, y: 400 }]));
    localStorage.setItem('planmark.rightOpen', 'false');
  }, LAYOUT);
  await p.goto(URL);
  await p.waitForSelector('#tools', { state: 'attached' });
  await p.waitForTimeout(600);
  if (await p.$('#recoverDlg[open]')) { await p.click('#recoverDlg button[value=later]'); await p.waitForTimeout(100); }

  // Every toolbar and every button in it lies inside the window (nothing past the right edge).
  const fits = () => p.evaluate(() => {
    const out = { bars: 0, past: [] };
    for (const t of document.querySelectorAll('#tools .tbar')) {
      out.bars++;
      for (const el of [t, ...t.querySelectorAll('button')]) {
        const r = el.getBoundingClientRect();
        if (r.width && (r.right > innerWidth + 1 || r.left < -1)) { out.past.push(t.dataset.tb); break; }
      }
    }
    return out;
  });
  for (const w of [1280, 1000, 700, 420]) {
    await p.setViewportSize({ width: w, height: 760 });
    await p.waitForTimeout(150);
    const f = await fits();
    check(f.bars >= 10 && !f.past.length, `${w} px wide: all ${f.bars} toolbars inside the window${f.past.length ? ` (past the edge: ${f.past.join(', ')})` : ''}`);
    const room = await p.evaluate(() => { const t = document.querySelector('#tools').getBoundingClientRect(); const z = document.querySelector('#tbDock-bottom').getBoundingClientRect(); return { top: t.height, bottomIn: z.bottom <= innerHeight + 1 && z.height > 0 }; });
    check(room.top <= 760 * 0.4 + 1 && room.bottomIn, `${w} px wide: the top toolbars take at most 40% of the height (${Math.round(room.top)} px) and the bottom ones stay in view`);
  }
  // On a narrow, short window the top area scrolls down to its last toolbar.
  await p.setViewportSize({ width: 420, height: 500 });
  await p.waitForTimeout(150);
  const last = await p.evaluate(() => { const t = document.querySelector('#tools'); t.scrollTop = t.scrollHeight; const b = [...t.querySelectorAll('.tbar')].pop().getBoundingClientRect(); const r = t.getBoundingClientRect(); return t.scrollHeight > t.clientHeight && b.bottom <= r.bottom + 1 && b.top >= r.top - 1; });
  check(last, '420 × 500 window: the top toolbars scroll and the last one can be reached');
  // A toolbar scrolled out of the top area's view is still ticked, and clicking it turns it off.
  await p.evaluate(() => { document.querySelector('#tools').scrollTop = 0; });
  const lastId = await p.evaluate(() => [...document.querySelectorAll('#tools .tbar')].pop().dataset.tb);
  const g0 = await p.$eval('#tools .tbar', (el) => { const r = el.getBoundingClientRect(); return { x: r.left + 3, y: r.top + r.height / 2 }; });
  await p.mouse.click(g0.x, g0.y, { button: 'right' });
  await p.waitForTimeout(80);
  const lastRow = await p.evaluate((id) => { const b = document.querySelector(`#ctxMenu button[data-act="tb:${id}"]`); return b ? !!b.querySelector('.ck svg') : null; }, lastId);
  check(lastRow === true, 'a toolbar scrolled out of view in the top area is still ticked');
  await p.click(`#ctxMenu button[data-act="tb:${lastId}"]`);
  await p.waitForTimeout(150);
  check(await p.evaluate((id) => !document.querySelector(`.tbar[data-tb="${id}"]`), lastId), 'clicking it turns it off');
  // (Back on for the rest of the test.)
  await p.mouse.click(g0.x, g0.y, { button: 'right' });
  await p.waitForTimeout(80);
  await p.click(`#ctxMenu button[data-act="tb:${lastId}"]`);
  await p.waitForTimeout(150);
  await p.evaluate(() => { document.querySelector('#tools').scrollTop = 0; });
  await p.setViewportSize({ width: 1280, height: 760 });
  await p.waitForTimeout(150);

  // The toolbar menu: Review is docked on the right panel, which is closed: unticked. Ticking it
  // brings it to the top, where it can be seen.
  const openMenu = async (x, y) => { await p.mouse.click(x, y, { button: 'right' }); await p.waitForTimeout(80); };
  const row = (name) => p.evaluate((n) => {
    const m = document.querySelector('#ctxMenu');
    const r = [...m.querySelectorAll('button[data-act]')].find((x) => x.querySelector('.ml')?.textContent === n);
    return r ? { ticked: !!r.querySelector('.ck svg'), act: r.dataset.act } : null;
  }, name);
  const grip = await p.$eval('#tools .tbar', (el) => { const r = el.getBoundingClientRect(); return { x: r.left + 3, y: r.top + r.height / 2 }; });
  await openMenu(grip.x, grip.y);
  check((await row('Alignment'))?.ticked, 'Alignment (on screen) is ticked');
  const rv = await row('Review');
  check(rv && !rv.ticked, 'Review, docked on a closed panel, is unticked');
  await p.click(`#ctxMenu button[data-act="${rv.act}"]`);
  await p.waitForTimeout(150);
  const rvOn = await p.evaluate(() => {
    const t = document.querySelector('#tools .tbar[data-tb="review"]');
    if (!t) return null;
    const r = t.getBoundingClientRect();
    return { w: r.width, inside: r.right <= innerWidth + 1 && r.bottom <= innerHeight };
  });
  check(rvOn && rvOn.w > 0 && rvOn.inside, 'ticking Review brings it to the top toolbar area, in view');
  await openMenu(grip.x, grip.y);
  check((await row('Review'))?.ticked, 'Review is ticked now');
  await p.keyboard.press('Escape');
  await p.mouse.click(640, 600);

  // Blank space in the bottom dock's row and the floating toolbar's title bar: the toolbar menu too.
  for (const [sel, what] of [['#tbDock-bottom .tbrow', 'the bottom row'], ['#tbFloat .tbf-name', 'a floating toolbar']]) {
    const pt = await p.evaluate((s) => { const el = document.querySelector(s); const r = el.getBoundingClientRect(); return { x: s.includes('tbrow') ? r.right - 5 : r.left + 5, y: r.top + r.height / 2 }; }, sel);
    await p.mouse.click(pt.x, pt.y, { button: 'right' });
    await p.waitForTimeout(80);
    check(await p.evaluate(() => !document.querySelector('#ctxMenu').hidden && document.querySelector('#ctxMenu').textContent.includes('Toolbar style')), `right-click blank space in ${what} opens the toolbar menu`);
    await p.keyboard.press('Escape');
    await p.mouse.click(640, 600);
  }
  // A document tab keeps its own menu.
  await p.setInputFiles('#fileInput', 'samples/sample-plan.pdf');
  await p.waitForSelector('.tab[data-sid]', { state: 'attached' });
  await p.waitForTimeout(500);
  const tab = await p.$eval('.tab[data-sid]', (el) => { const r = el.getBoundingClientRect(); return { x: r.left + 10, y: r.top + r.height / 2 }; });
  await p.mouse.click(tab.x, tab.y, { button: 'right' });
  await p.waitForTimeout(80);
  check(await p.evaluate(() => { const m = document.querySelector('#ctxMenu'); return !m.hidden && m.textContent.includes('Close Tab') && !m.textContent.includes('Toolbar style'); }), 'right-click a document tab still opens the tab menu');
  await p.keyboard.press('Escape');
  await p.mouse.click(640, 600);

  // Right-click blank space in the toolbar area: the toolbar menu, with Toolbar style ›, in every style.
  const blankMenu = async (sel, where) => {
    const pt = await p.evaluate(([s, w]) => {
      const el = document.querySelector(s);
      if (!el || !el.getClientRects().length) return null;
      const r = el.getBoundingClientRect();
      return w === 'right' ? { x: r.right - 3, y: r.top + r.height / 2 } : w === 'left' ? { x: r.left + 3, y: r.top + r.height / 2 } : { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    }, [sel, where]);
    if (!pt) return { shown: false, why: `${sel} not shown` };
    await p.mouse.click(pt.x, pt.y, { button: 'right' });
    await p.waitForTimeout(80);
    const m = await p.evaluate(() => { const m = document.querySelector('#ctxMenu'); return { shown: !m.hidden, style: m.textContent.includes('Toolbar style') }; });
    await p.keyboard.press('Escape');
    await p.mouse.click(640, 600);
    await p.waitForTimeout(50);
    return m;
  };
  const setStyle = async (v) => { await p.evaluate((x) => { localStorage.setItem('planmark.toolbar', JSON.stringify(x)); }, v); await p.reload(); await p.waitForSelector('#tools', { state: 'attached' }); await p.waitForTimeout(500); if (await p.$('#recoverDlg[open]')) { await p.click('#recoverDlg button[value=later]'); await p.waitForTimeout(100); } };
  for (const style of ['bars', 'ribbon', 'mac']) {
    if (style !== 'bars') await setStyle(style);
    // (The Mac style's toolbar fills the title bar's middle, its tools centered: its blank left end.)
    const spacer = style === 'mac' ? await blankMenu('.appbar > #tools', 'left') : await blankMenu('.appbar > .spacer');
    check(spacer.shown && spacer.style, `${style}: right-click blank title bar space opens the toolbar menu`);
    const brand = await blankMenu('.appbar > .brand');
    check(brand.shown && brand.style, `${style}: right-click the app name in the title bar opens the toolbar menu`);
    if (style === 'ribbon') {
      const cats = await blankMenu('#cats', 'right');
      check(cats.shown && cats.style, 'ribbon: right-click blank space by the ribbon tabs opens the toolbar menu');
    }
  }

  await b.close();
  console.log(failed ? `${failed} failed` : 'all passed');
  process.exit(failed ? 1 : 0);
})();
