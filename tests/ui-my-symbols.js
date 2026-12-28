// Your own drawings in the Symbols panel's sections, clicked through in the real app: right-click
// markups › Add to Symbols › Utilities (several become one symbol), a new section, drag a markup onto a
// section, place one of yours, and right-click it to move it to another section or remove it.
// Run with `python3 serve.py` going, then: node tests/ui-my-symbols.js. Exits 1 on a failure.
const { chromium } = require('playwright');
const path = require('path');

const URL = 'http://127.0.0.1:8765/index.html';
const PDF = path.join(__dirname, '..', 'samples', 'sample-plan.pdf');
let failed = 0;
const check = (ok, name, info) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${info ? ` (${info})` : ''}`); if (!ok) failed++; };

(async () => {
  const b = await chromium.launch();
  const ctx = await b.newContext({ viewport: { width: 1400, height: 900 } });
  await ctx.addInitScript(() => {
    if (sessionStorage.getItem('pmInit')) return;
    sessionStorage.setItem('pmInit', '1');
    localStorage.setItem('planmark.styleBar', JSON.stringify('top'));
    localStorage.setItem('planmark.snap', JSON.stringify(false));
    localStorage.setItem('planmark.snapMarkups', JSON.stringify(false));
  });
  const p = await ctx.newPage();
  p.on('pageerror', (e) => { console.log('page error:', e.message); failed++; });
  const answers = [];
  p.on('dialog', (d) => (d.type() === 'prompt' ? d.accept(answers.shift() ?? d.defaultValue()) : d.accept()));
  await p.goto(URL);
  await p.setInputFiles('#fileInput', PDF);
  await p.waitForTimeout(3000);
  const later = p.locator('button[value=later]');
  if (await later.isVisible()) { await later.click(); await p.waitForTimeout(500); }
  await p.evaluate(() => document.activeElement?.blur());
  const box = await p.locator('#viewer').boundingBox();
  const at = (x, y) => [box.x + x, box.y + y];
  const click = async (x, y) => { await p.mouse.move(...at(x, y), { steps: 3 }); await p.waitForTimeout(80); await p.mouse.down(); await p.mouse.up(); await p.waitForTimeout(200); };
  const items = () => p.locator('g.item').count();
  const sections = async () => (JSON.parse(await p.evaluate(() => localStorage.getItem('planmark.toolChest') || '[]'))).filter((s) => s.panel === 'symbols').map((s) => [s.name, s.tools.map((t) => [t.name, t.item.type])]);
  const menuPick = async (parent, row) => {
    await p.locator('#ctxMenu button', { hasText: parent }).first().hover();
    await p.waitForTimeout(300);
    await p.locator('#ctxMenu button:visible, #ctxSubMenu button:visible', { hasText: row }).first().click();
    await p.waitForTimeout(400);
  };

  // A box with a polyline cap: select both › Add to Symbols › Utilities.
  await p.keyboard.press('Shift+KeyN');
  await click(300, 200); await click(360, 200); await click(360, 240);
  await p.keyboard.press('Enter');
  await p.waitForTimeout(300);
  await p.keyboard.press('r');
  await p.mouse.move(...at(380, 190)); await p.mouse.down(); await p.mouse.move(...at(410, 250), { steps: 5 }); await p.mouse.up();
  await p.waitForTimeout(300);
  await p.keyboard.press('Escape');
  await p.evaluate(() => window.planmarkHost.command('selectAll'));
  await p.waitForTimeout(200);
  await p.mouse.click(...at(330, 200), { button: 'right' });
  await p.waitForTimeout(300);
  answers.push('Meter box');
  await menuPick('Add to Symbols', 'Utilities');
  let secs = await sections();
  check(JSON.stringify(secs) === '[["Utilities",[["Meter box","symbol"]]]]', 'saved as one symbol in the Utilities section', JSON.stringify(secs));
  check(await p.locator('[data-lpanel="symbols"]').isVisible(), 'the Symbols panel opens');
  const mine = p.locator('#symList [data-cat="Utilities"] .sym-tile.mine', { hasText: 'Meter box' });
  check(await mine.count() === 1, 'it shows in Utilities, beside PlanMark\'s own');
  check(await p.locator('#symList [data-cat="Utilities"] .sym-tile:not(.mine)').count() > 5, 'PlanMark\'s own utilities are still there');
  check(await p.locator('#chest .tset', { hasText: 'Utilities' }).count() === 0, 'it isn\'t a set in the Library');
  check(await items() === 2, 'the markups on the drawing stay as they were', String(await items()));

  // Place it twice from the Symbols panel.
  await mine.click();
  await p.waitForTimeout(200);
  await click(500, 400);
  await click(560, 460);
  await p.keyboard.press('Escape');
  await p.waitForTimeout(200);
  check(await items() === 4, 'placed with a click, like PlanMark\'s symbols', String(await items()));
  const placed = await p.evaluate(() => JSON.parse(localStorage.getItem('planmark.toolChest')).length);
  check(placed > 0, 'kept with your Library (exported with your setup)');

  // A new section, from the right-click menu (asks for the section's name, then the symbol's).
  await p.keyboard.press('r');
  await p.mouse.move(...at(300, 600)); await p.mouse.down(); await p.mouse.move(...at(340, 640), { steps: 5 }); await p.mouse.up();
  await p.waitForTimeout(300);
  await p.keyboard.press('Escape');
  await p.mouse.click(...at(300, 620), { button: 'right' });
  await p.waitForTimeout(300);
  answers.push('Storm drain', 'Inlet box');
  await menuPick('Add to Symbols', 'New Section');
  secs = await sections();
  check(secs.some(([n, t]) => n === 'Storm drain' && t[0][0] === 'Inlet box' && t[0][1] === 'rect'), 'New Section… makes a section with it in it', JSON.stringify(secs));
  check(await p.locator('#symList [data-cat="Storm drain"] .sym-tile.mine').count() === 1, 'the new section shows in the panel');
  check(await p.locator('#symCat option', { hasText: 'Storm drain' }).count() === 1, 'and in the section picker');

  // Drag a markup from the drawing onto the Survey section.
  await p.mouse.click(...at(10, 10));
  const survey = p.locator('#symList [data-cat="Survey"] h4');
  await survey.scrollIntoViewIfNeeded();
  const sb = await survey.boundingBox();
  answers.push('Pin box');
  await p.mouse.move(...at(300, 620)); await p.mouse.down();
  await p.mouse.move(...at(200, 620), { steps: 5 });
  await p.mouse.move(sb.x + 40, sb.y + 6, { steps: 8 });
  await p.waitForTimeout(150);
  check(await p.locator('#symList .sym-sec.drop-in[data-cat="Survey"]').count() === 1, 'the section under the pointer lights up');
  await p.mouse.up();
  await p.waitForTimeout(400);
  secs = await sections();
  check(secs.some(([n, t]) => n === 'Survey' && t.some(([nm]) => nm === 'Pin box')), 'dropped on Survey: added there', JSON.stringify(secs));
  check(await items() === 5, 'nothing added or lost on the drawing', String(await items()));

  // Right-click one of yours: move it to another section, then remove it.
  await p.locator('#symList .sym-tile.mine', { hasText: 'Pin box' }).click({ button: 'right' });
  await p.waitForTimeout(300);
  await menuPick('Move to Section', 'Storm drain');
  secs = await sections();
  check(!secs.some(([n]) => n === 'Survey') && secs.find(([n]) => n === 'Storm drain')[1].length === 2, 'moved to Storm drain (and the emptied Survey store goes)', JSON.stringify(secs));
  check(await p.locator('#symList [data-cat="Survey"] .sym-tile:not(.mine)').count() > 5, 'Survey keeps PlanMark\'s own');
  await p.locator('#symList .sym-tile.mine', { hasText: 'Pin box' }).click({ button: 'right' });
  await p.waitForTimeout(300);
  await p.locator('#ctxMenu button', { hasText: 'Remove from Symbols' }).click();
  await p.waitForTimeout(300);
  secs = await sections();
  check(secs.find(([n]) => n === 'Storm drain')[1].length === 1, 'removed', JSON.stringify(secs));
  await p.mouse.click(...at(10, 10));

  // A new section typed like one of PlanMark's ("utilities") is that one, not a second.
  await p.mouse.click(...at(300, 620), { button: 'right' });
  await p.waitForTimeout(300);
  answers.push('utilities', 'Small box');
  await menuPick('Add to Symbols', 'New Section');
  check(await p.locator('#symList h4', { hasText: /^utilities$/i }).count() === 1, '"utilities" goes into Utilities, no second section', String(await p.locator('#symList h4', { hasText: /^utilities$/i }).count()));
  // Showing only Storm drain, then emptying it: all sections show again.
  await p.selectOption('#symCat', 'Storm drain');
  await p.dispatchEvent('#symCat', 'change');
  await p.waitForTimeout(200);
  await p.locator('#symList .sym-tile.mine', { hasText: 'Inlet box' }).click({ button: 'right' });
  await p.waitForTimeout(300);
  await p.locator('#ctxMenu button', { hasText: 'Remove from Symbols' }).click();
  await p.waitForTimeout(300);
  check(await p.inputValue('#symCat') === '' && await p.locator('#symList .sym-tile').count() > 50, 'emptying the section you\'re looking at shows them all again', `${await p.inputValue('#symCat')} / ${await p.locator('#symList .sym-tile').count()}`);

  // Find: typing filters yours too.
  await p.fill('#symSearch', 'meter box');
  await p.waitForTimeout(200);
  check(await p.locator('#symList .sym-tile').count() === 1, 'the find box finds yours', String(await p.locator('#symList .sym-tile').count()));
  await p.fill('#symSearch', '');
  check(await p.locator('[data-lpanel="tools"] .panel-head h2').textContent() === 'Library', 'the Tool Library is now called Library');
  await p.screenshot({ path: process.env.SHOT || '/tmp/my-symbols.png' });
  await b.close();
  console.log(failed ? `${failed} failed` : 'all passed');
  process.exit(failed ? 1 : 0);
})();
