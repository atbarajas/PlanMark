// The Modify commands (Trim, Extend, Break…) stay lit in the toolbar while they're in use, as the
// drawing tools do, in every toolbar style; and a Mac toolbar group shows the one used last.
// Run with `python3 serve.py` going, then: node tests/ui-modify-active.js
// (needs Playwright: NODE_PATH=$(npm root -g) if it's installed globally). Exits 1 on a failure.
const { chromium } = require('playwright');
const path = require('path');

const URL = 'http://127.0.0.1:8765/index.html';
const PDF = path.join(__dirname, '..', 'samples', 'sample-plan.pdf');
let failed = 0;
const check = (ok, name, info) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${info ? ` (${info})` : ''}`); if (!ok) failed++; };

const open = async (b, stored) => {
  const ctx = await b.newContext({ viewport: { width: 1500, height: 900 } });
  await ctx.addInitScript((s) => {
    if (sessionStorage.getItem('pmInit')) return;
    sessionStorage.setItem('pmInit', '1');
    for (const [k, v] of Object.entries(s)) localStorage.setItem(`planmark.${k}`, JSON.stringify(v));
  }, stored);
  const p = await ctx.newPage();
  p.setDefaultTimeout(8000);
  p.on('pageerror', (e) => { console.log('page error:', e.message); failed++; });
  await p.goto(URL);
  await p.setInputFiles('#fileInput', PDF);
  await p.waitForTimeout(3000);
  const later = p.locator('button[value=later]');
  if (await later.isVisible()) { await later.click(); await p.waitForTimeout(500); }
  await p.evaluate(() => document.activeElement?.blur());
  // What's lit, by reference: every toolbar, the side bars and the Toolbars style's docks.
  p.lit = (where = '#tools') => p.evaluate((w) => [...document.querySelectorAll(`${w} button`)].filter((x) => x.classList.contains('active') && (x.dataset.tool || x.dataset.ref || x.dataset.fam)).map((x) => (x.dataset.fam ? `f:${x.dataset.fam}` : x.dataset.ref || `t:${x.dataset.tool}`)).join(' '), where);
  p.hint = () => p.evaluate(() => document.querySelector('#hint').textContent);
  p.esc = async () => { await p.keyboard.press('Escape'); await p.waitForTimeout(150); };
  return p;
};
const TRIM = 'a:modify:cadtrim', EXTEND = 'a:modify:cadextend', BREAK = 'a:modify:cadbreak';

(async () => {
  const b = await chromium.launch();

  // -- Mac: buttons of their own, a group of your own, and the side bar --
  let p = await open(b, {
    toolbar: 'mac', macBarV2: true, macBarV3: true,
    macBar: ['t:select', 't:pan', '|', 'f:shapes', TRIM, EXTEND, 'a:modify:cadoffset', 'f:my1'],
    macGroups: [{ id: 'my1', name: 'Modify', items: [TRIM, EXTEND, BREAK, 't:line'] }],
    railTools: { left: [], right: [EXTEND] },
  });
  await p.click(`#tools [data-ref="${TRIM}"]`);
  check(await p.lit() === `${TRIM} f:my1`, 'Mac: Trim is lit, and Select is not', await p.lit());
  await p.click(`#tools [data-ref="${EXTEND}"]`);
  if (process.env.SHOT) await p.screenshot({ path: process.env.SHOT, clip: { x: 0, y: 0, width: 1500, height: 130 } });
  check(await p.lit() === `${EXTEND} f:my1`, 'Mac: Extend takes over', await p.lit());
  check(await p.lit('.railtools') === EXTEND, 'Mac: its copy on the side bar is lit too', await p.lit('.railtools'));
  check(/Extend/.test(await p.innerText('#tools [data-fam=my1]')), 'Mac: the group shows Extend', await p.innerText('#tools [data-fam=my1]'));
  await p.esc();
  check(await p.lit() === 't:select' && !(await p.lit('.railtools')), 'Mac: Esc goes back to Select', await p.lit());
  check(/Extend/.test(await p.innerText('#tools [data-fam=my1]')), 'Mac: the group still shows Extend afterwards');
  await p.click('#tools [data-fam=my1]', { position: { x: 6, y: 10 } });
  check(/^Extend/.test(await p.hint()), 'Mac: clicking the group runs Extend again', await p.hint());
  await p.click('#tools [data-fam=my1]', { position: { x: 6, y: 10 } });
  check(await p.evaluate(() => document.querySelector('#famPop button.on')?.dataset.ref) === EXTEND, 'Mac: the open list ticks Extend');
  await p.click(`#famPop [data-ref="${BREAK}"]`);
  check(await p.lit() === 'f:my1' && /Break/.test(await p.innerText('#tools [data-fam=my1]')), 'Mac: Break, picked from the list, is shown and lit');
  // Another tool, or Select itself, ends the command.
  await p.click('#tools [data-tool=pan]');
  check(await p.lit() === 't:pan' && !/Break/.test(await p.hint()), 'Mac: Pan ends Break', `${await p.lit()} / ${await p.hint()}`);
  await p.click(`#tools [data-ref="${TRIM}"]`);
  await p.click('#tools [data-tool=select]');
  check(await p.lit() === 't:select' && !/Trim/.test(await p.hint()), 'Mac: Select ends Trim', `${await p.lit()} / ${await p.hint()}`);
  // One that asks for a number first: lit once it's under way, not when cancelled.
  await p.click('#tools [data-ref="a:modify:cadoffset"]');
  await p.waitForTimeout(200);
  await p.locator('#cadDlg button[value=ok]').click();
  await p.waitForTimeout(200);
  check(await p.lit() === 'a:modify:cadoffset', 'Mac: Offset is lit after its question', await p.lit());
  await p.esc();
  await p.click('#tools [data-ref="a:modify:cadoffset"]');
  await p.waitForTimeout(200);
  await p.esc();
  await p.waitForTimeout(200);
  check(await p.lit() === 't:select', 'Mac: a cancelled Offset leaves Select lit', await p.lit());
  await p.context().close();

  // -- Ribbon and Toolbars --
  for (const [name, stored] of [
    ['Ribbon', { toolbar: 'ribbon', toolCat: 'modify' }],
    ['Toolbars', { toolbar: 'bars', barsLayout: { top: [['select', 'modify']], bottom: [], left: [], right: [], railL: [], railR: [], panelL: [], panelR: [] } }],
  ]) {
    p = await open(b, stored);
    await p.click(`#tools [data-ref="${TRIM}"]`);
    await p.waitForTimeout(200);
    check(await p.lit() === TRIM, `${name}: Trim is lit`, await p.lit());
    await p.click(`#tools [data-ref="${EXTEND}"]`);
    await p.waitForTimeout(200);
    check(await p.lit() === EXTEND, `${name}: Extend takes over`, await p.lit());
    await p.esc();
    check(await p.lit() === 't:select', `${name}: Esc goes back to Select`, await p.lit());
    await p.context().close();
  }
  await b.close();
  console.log(failed ? `${failed} failed` : 'all ok');
  process.exit(failed ? 1 : 0);
})();
