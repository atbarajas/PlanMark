// The Modify commands (Trim, Extend, Break…) stay lit in the toolbar while they're in use, as the
// drawing tools do, in every toolbar style; and a Mac toolbar group shows the one used last.
// Run with `python3 serve.py` going, then: node tests/ui-modify-active.js
// (needs Playwright: NODE_PATH=$(npm root -g) if it's installed globally). Exits 1 on a failure.
const { chromium } = require('playwright');
const path = require('path');

const URL = 'http://127.0.0.1:8765/index.html';
const PDF = path.join(__dirname, '..', 'samples', 'sample-plan.pdf');
const PDF2 = path.join(__dirname, '..', 'samples', 'sheet-links-test.pdf');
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
const looks = (p, sel) => p.evaluate((q) => { const c = getComputedStyle(document.querySelector(q)); return `${c.backgroundColor} ${c.color}`; }, sel);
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
  // On a side bar whose panel is closed it still looks lit; the closed panel's own button doesn't.
  await p.evaluate(() => document.body.classList.add('right-closed', 'left-closed'));
  const railTool = `#rightRail [data-ref="${EXTEND}"]`;
  await p.mouse.move(700, 600);
  const idle = await looks(p, railTool);
  await p.click(railTool);
  await p.mouse.move(700, 600);
  await p.waitForTimeout(300);
  check(await looks(p, railTool) !== idle, 'side bar, panel closed: Extend looks lit', `${idle} -> ${await looks(p, railTool)}`);
  check(await p.evaluate(() => [...document.querySelectorAll('.rail > button.active')].every((x) => getComputedStyle(x).backgroundColor === 'rgba(0, 0, 0, 0)')), 'side bar, panel closed: its panel button does not');
  await p.context().close();

  // -- A group with Select in it goes back to Select; the Mac toolbar down a side bar --
  p = await open(b, { toolbar: 'mac', macBarSide: 'right', macBarV2: true, macBarV3: true, macBar: ['t:pan', 'f:my1', TRIM], macGroups: [{ id: 'my1', name: 'Mine', items: ['t:select', TRIM] }] });
  await p.evaluate(() => document.body.classList.add('right-closed'));
  const off = await looks(p, `#tools [data-ref="${TRIM}"]`);
  await p.click(`#tools [data-ref="${TRIM}"]`);
  await p.mouse.move(700, 600);
  await p.waitForTimeout(300);
  check(await looks(p, `#tools [data-ref="${TRIM}"]`) !== off, 'Mac toolbar on a side bar, panel closed: Trim looks lit');
  check(/^Trim/.test(await p.getAttribute('#tools [data-fam=my1]', 'title').then((x) => x.replace('Mine: ', ''))), 'group with Select: shows Trim while it runs');
  await p.esc();
  check(/^Mine: Select/.test(await p.getAttribute('#tools [data-fam=my1]', 'title')), 'group with Select: shows Select once Trim ends', await p.getAttribute('#tools [data-fam=my1]', 'title'));

  // -- A second PDF: the command stays behind --
  await p.click(`#tools [data-ref="${TRIM}"]`);
  await p.setInputFiles('#fileInput', PDF2);
  await p.waitForTimeout(2500);
  check(!/Trim/.test(await p.hint()) && !/modify/.test(await p.lit()), 'opening another PDF ends Trim', await p.hint());
  await p.click(`#tools [data-ref="${TRIM}"]`);
  await p.locator('#tabbar .tab').first().click();
  await p.waitForTimeout(800);
  check(!/Trim/.test(await p.hint()) && !/modify/.test(await p.lit()), 'switching tabs ends Trim', await p.hint());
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
    // With a markup selected: Copy with base point, and the commands that don't go through a tool.
    const box = await p.locator('#viewer').boundingBox();
    await p.keyboard.press('r');
    await p.mouse.move(box.x + 200, box.y + 200);
    await p.mouse.down();
    await p.mouse.move(box.x + 330, box.y + 290, { steps: 6 });
    await p.mouse.up();
    await p.esc(); await p.esc();
    await p.mouse.click(box.x + 200, box.y + 245);
    await p.waitForTimeout(300);
    if (name === 'Ribbon') { await p.click('#cats [data-cat=modify]'); await p.waitForTimeout(200); }
    await p.click('#tools [data-mod=copybase]');
    await p.waitForTimeout(200);
    check(await p.evaluate(() => [...document.querySelectorAll('#tools button.active')].map((x) => x.dataset.mod || x.dataset.tool || x.dataset.ref).join(' ')) === 'copybase', `${name}: Copy with base point is lit, and Select is not`);
    await p.esc();
    check(await p.lit() === 't:select', `${name}: and Select again after Esc`, await p.lit());
    await p.click(`#tools [data-ref="${TRIM}"]`);
    await p.keyboard.press('Meta+Shift+c');
    await p.waitForTimeout(200);
    check(await p.lit() === 't:select' && /^Format Painter/.test(await p.hint()), `${name}: Format Painter ends Trim`, `${await p.lit()} / ${await p.hint()}`);
    await p.click(`#tools [data-ref="${TRIM}"]`);
    await p.esc();
    check(!(await p.evaluate(() => !!document.querySelector('.viewer.painting, .viewer.modpick'))), `${name}: Trim ends Format Painter, one Esc ends Trim`);
    await p.click(`#tools [data-ref="${TRIM}"]`);
    await p.click('#tools [data-ref="a:modify:cadexplode"]');
    await p.waitForTimeout(200);
    check(await p.lit() === 't:select' && !/^Trim/.test(await p.hint()), `${name}: Explode ends Trim`, await p.hint());
    await p.context().close();
  }

  // -- Pasting and duplicating end it: what they add is selected, ready to move --
  p = await open(b, { toolbar: 'mac', macBarV2: true, macBarV3: true, macBar: ['t:select', TRIM], snap: false, snapMarkups: false });
  const count = () => p.evaluate(() => document.querySelectorAll('g.item').length);
  const vb = await p.locator('#viewer').boundingBox();
  const line = async (x0, y0, x1, y1) => {
    await p.keyboard.press('l');
    await p.mouse.move(vb.x + x0, vb.y + y0);
    await p.mouse.down();
    await p.mouse.move(vb.x + x1, vb.y + y1, { steps: 6 });
    await p.mouse.up();
    await p.esc(); await p.esc();
  };
  const trimBy = async () => { // Trim, with the upright line as the boundary
    const [x, y] = await spotOf(true);
    await p.click(`#tools [data-ref="${TRIM}"]`);
    await p.mouse.move(x - 5, y - 5);
    await p.mouse.move(x, y, { steps: 3 });
    await p.mouse.down(); await p.mouse.up();
    await p.waitForTimeout(200);
  };
  await line(200, 200, 340, 200);
  await line(270, 150, 270, 300);
  // Where a line is on screen now (closing Details moves the sheet): the upright one, or the level one.
  const spotOf = (up) => p.evaluate((u) => {
    const r = [...document.querySelectorAll('g.item')].map((x) => (x.querySelector('path, line') || x).getBoundingClientRect()).find((q) => (u ? q.height > 4 * q.width : q.width > 4 * q.height));
    return u ? [r.x + r.width / 2, r.y + r.height * 0.85] : [r.x + r.width * 0.15, r.y + r.height / 2];
  }, up);
  await p.mouse.click(...await spotOf(false));
  await p.waitForTimeout(200);
  await p.keyboard.press('Control+c');
  for (const [what, key] of [['Paste', 'Control+v'], ['Duplicate', 'Control+d']]) {
    if (what === 'Duplicate') { await p.mouse.click(...await spotOf(false)); await p.waitForTimeout(200); }
    await trimBy();
    check(/boundary \(Enter/.test(await p.hint()), `${what}: Trim has its boundary first`, await p.hint());
    const n = await count();
    await p.keyboard.press(key);
    await p.waitForTimeout(400);
    check(await count() === n + 1 && await p.lit() === 't:select' && !/^Trim/.test(await p.hint()), `${what} ends Trim`, `${n} -> ${await count()}, ${await p.lit()} / ${await p.hint()}`);
    await p.esc();
  }

  // -- Split view, kept in step: drawing the other side again leaves the boundary alone --
  await p.setInputFiles('#fileInput', PDF2);
  await p.waitForTimeout(2500);
  await p.locator('#tabbar .tab').first().click();
  await p.waitForTimeout(500);
  await p.click('#btnSplit');
  await p.waitForTimeout(1200);
  await trimBy();
  check(/boundary \(Enter/.test(await p.hint()), 'split view: Trim has its boundary', await p.hint());
  await p.keyboard.down('Control');
  for (let i = 0; i < 3; i++) { await p.mouse.wheel(0, -120); await p.waitForTimeout(80); }
  await p.keyboard.up('Control');
  await p.waitForTimeout(1200);
  const bounds = () => p.evaluate(() => ['#viewer', '#viewer2'].map((v) => document.querySelectorAll(`${v} .modpv.bound`).length).sort().join());
  check(!/gone/.test(await p.hint()) && await bounds() === '0,1', 'split view: zooming keeps the boundary, on its own side only', `${await bounds()} / ${await p.hint()}`);
  await p.context().close();

  await b.close();
  console.log(failed ? `${failed} failed` : 'all ok');
  process.exit(failed ? 1 : 0);
})();
