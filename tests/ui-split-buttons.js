// The split view buttons in the bottom bar: one view, side by side, one above the other, and Sync.
// Run with `python3 serve.py` going, then: node tests/ui-split-buttons.js
// (needs Playwright: NODE_PATH=$(npm root -g) if it's installed globally). Exits 1 on a failure.
// SHOT=folder saves pictures there.
const { chromium } = require('playwright');
const path = require('path');

const URL = 'http://127.0.0.1:8765/index.html';
const PDF = path.join(__dirname, '..', 'samples', 'sample-plan.pdf');
const PDF2 = path.join(__dirname, '..', 'samples', 'sheet-links-test.pdf');
let failed = 0;
const check = (ok, name, info) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${info ? ` (${info})` : ''}`); if (!ok) failed++; };

(async () => {
  const b = await chromium.launch();
  const ctx = await b.newContext({ viewport: { width: 1500, height: 900 }, deviceScaleFactor: process.env.SHOT ? 2 : 1 });
  const p = await ctx.newPage();
  p.setDefaultTimeout(8000);
  p.on('pageerror', (e) => { console.log('page error:', e.message); failed++; });
  const shot = async (n) => { if (process.env.SHOT) { await p.waitForTimeout(800); await p.screenshot({ path: path.join(process.env.SHOT, `${n}.png`) }); } };
  const later = async () => { const l = p.locator('button[value=later]'); if (await l.isVisible()) { await l.click(); await p.waitForTimeout(500); } };
  const go = async (which) => { await p.click(`#splitGrp [data-split="${which}"]`); await p.waitForTimeout(700); };
  // What's lit in the bottom bar, where the two sides are, and whether each side's sheet fits in it.
  const look = () => p.evaluate(() => {
    const r = (q) => { const el = document.querySelector(q); return el.offsetParent ? el.getBoundingClientRect() : null; };
    const [a, c] = [r('#pcol1'), r('#pcol2')];
    const fits = (q) => { const v = document.querySelector(q); const pg = [...v.querySelectorAll('.pages:not([hidden]) .page')].find((x) => x.offsetParent); if (!pg) return false; const g = pg.getBoundingClientRect(), w = v.getBoundingClientRect(); return g.left >= w.left - 1 && g.right <= w.right + 1 && g.top >= w.top - 1 && g.bottom <= w.bottom + 1; };
    const centered = (q) => { const v = document.querySelector(q); const pg = [...v.querySelectorAll('.pages:not([hidden]) .page')].find((x) => x.offsetParent); if (!pg) return false; const g = pg.getBoundingClientRect(), w = v.getBoundingClientRect(); return Math.abs(g.left + g.right - w.left - w.right) < 30 && Math.abs(g.top + g.bottom - w.top - w.bottom) < 60; };
    return {
      lit: [...document.querySelectorAll('#splitGrp [data-split].active')].map((x) => x.dataset.split).join(),
      sync: document.querySelector('#splitSync').disabled ? 'off' : document.querySelector('#splitSync').classList.contains('active'),
      way: !c ? 'one' : c.left >= a.right - 1 ? 'side' : c.top >= a.bottom - 1 ? 'stack' : '?',
      even: !c || (Math.abs(a.width - c.width) <= 4 && Math.abs(a.height - c.height) <= 4),
      top: document.querySelector('#btnSplit').classList.contains('active'),
      centered1: centered('#viewer'), fit1: fits('#viewer'), fit2: !!c && fits('#viewer2'),
    };
  });
  const is = (o, way, extra = true) => o.lit === way && o.way === way && o.even && o.top === (way !== 'one') && extra;

  await p.goto(URL);
  await p.setInputFiles('#fileInput', PDF);
  await p.waitForTimeout(2500);
  await later();
  // One PDF, zoomed in, and the empty side clicked: the PDF's side is still fitted when the split changes.
  let o;
  await go('side');
  for (let i = 0; i < 3; i++) { await p.click('#zoomIn'); await p.waitForTimeout(250); }
  await p.locator('#viewer2').click({ position: { x: 8, y: 60 } }); await p.waitForTimeout(400);
  for (const way of ['stack', 'side']) {
    await go(way); o = await look();
    check(is(o, way, o.fit1 && o.centered1), `the empty side in use, split ${way}: the sheet on the other side fits`, JSON.stringify(o));
  }
  await p.locator('#viewer').click({ position: { x: 8, y: 60 } }); await p.waitForTimeout(400);
  await go('one');

  await p.setInputFiles('#fileInput', PDF2);
  await p.waitForTimeout(2500);
  o = await look();
  check(is(o, 'one', o.sync === 'off'), 'one view to start with, Sync not to be clicked', JSON.stringify(o));
  await shot('one view');

  await go('side'); o = await look();
  check(is(o, 'side', o.fit1 && o.fit2 && o.sync === true), 'side by side: both sheets fit their side', JSON.stringify(o));
  await shot('side by side');
  await go('stack'); o = await look();
  check(is(o, 'stack', o.fit1 && o.fit2), 'straight to one above the other: both sheets fit', JSON.stringify(o));
  await shot('one above the other');
  await go('stack'); o = await look();
  check(is(o, 'stack'), 'clicking the one in use changes nothing');

  await p.locator('#ptabs1 .tab').first().click({ button: 'right' });
  check(/Move to bottom side/.test(await p.innerText('#ctxMenu')), 'a tab\'s menu says bottom, not right', (await p.innerText('#ctxMenu')).replace(/\n/g, ' | '));
  await p.keyboard.press('Escape');

  // Sync here, in the tab row and in the bottom bar are the same switch.
  await p.click('#splitSync'); await p.waitForTimeout(200);
  check((await look()).sync === false && /Sync off/.test(await p.innerText('.psync')), 'Sync turned off here shows in the tab row too');
  await go('side'); o = await look();
  check(is(o, 'side', o.fit1 && o.fit2), 'back to side by side with Sync off: both sheets fit', JSON.stringify(o));
  await p.click('.psync'); await p.waitForTimeout(200);
  check((await look()).sync === true, 'Sync turned on in the tab row lights the button here');

  // The other ways in: the top bar's button and the keys, which split the way used last.
  await go('stack');
  await p.click('#btnSplit'); await p.waitForTimeout(700); o = await look();
  check(is(o, 'one'), 'the top bar\'s button unsplits', JSON.stringify(o));
  await p.evaluate(() => document.activeElement?.blur());
  await p.keyboard.press('Control+\\'); await p.waitForTimeout(700); o = await look();
  check(is(o, 'stack'), 'the key splits again the way used last', JSON.stringify(o));

  // From the bottom side: one view keeps the document being worked in.
  await p.locator('#viewer2').click({ position: { x: 8, y: 60 } }); await p.waitForTimeout(400);
  const name = await p.innerText('#ptabs2 .tab.active .tname');
  await go('one'); o = await look();
  check(is(o, 'one') && await p.innerText('#tabbar .tab.active .tname') === name, 'one view keeps the document being worked in', name);

  // Nothing in the bottom bar overlaps or runs out of it, at any window width.
  for (const w of [1900, 1500, 1430, 1400, 1300, 1200, 1100, 1000, 900, 800]) {
    await p.setViewportSize({ width: w, height: 900 }); await p.waitForTimeout(150);
    const bad = await p.evaluate(() => {
      const bar = document.querySelector('#viewbar').getBoundingClientRect();
      const els = [...document.querySelectorAll('#viewbar button, #viewbar input, #zoomLabel, #pgCount')].filter((x) => x.offsetParent && getComputedStyle(x).visibility !== 'hidden');
      const rs = els.map((x) => ({ id: x.id || x.dataset.split || x.dataset.sb, r: x.getBoundingClientRect() })).sort((x, y) => x.r.left - y.r.left);
      return rs.filter((x, i) => x.r.right > bar.right + 1 || (i && x.r.left < rs[i - 1].r.right - 1)).map((x) => x.id).join();
    });
    check(!bad, `bottom bar at ${w} px`, bad);
  }

  // Remembered at the next start.
  await p.setViewportSize({ width: 1500, height: 900 });
  await p.reload(); await p.waitForTimeout(1500); await later();
  await p.click('#btnSplit'); await p.waitForTimeout(500);
  check((await look()).way === 'stack', 'the way used last is remembered');

  await b.close();
  console.log(failed ? `${failed} failed` : 'all ok');
  process.exit(failed ? 1 : 0);
})();
