// Use for Other Items: one traced line made into an area and a volume on their own pay items (its length
// stays as it was), one Undo for all of it, saved and opened again; and an outline made into the length
// around it. Run with `python3 serve.py` going, then: node tests/ui-reuse-trace.js. Exits 1 on a failure.
const { chromium } = require('playwright');
const path = require('path');

const PDF = path.join(__dirname, '..', 'samples', 'sample-plan.pdf');
let failed = 0;
const check = (ok, name, info) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok || info === undefined ? '' : ` (${JSON.stringify(info)})`}`); if (!ok) failed++; };

(async () => {
  const b = await chromium.launch();
  const p = await b.newPage({ viewport: { width: 1400, height: 900 }, deviceScaleFactor: process.env.SHOT ? 2 : 1 });
  p.setDefaultTimeout(10000);
  p.on('pageerror', (e) => check(false, 'no page error', e.message));
  let said = '';
  p.on('dialog', (d) => { said = d.message(); d.dismiss(); });
  await p.addInitScript(() => localStorage.setItem('planmark.toolbar', '"ribbon"'));
  await p.goto('http://127.0.0.1:8765/index.html');
  await p.setInputFiles('#fileInput', PDF);
  await p.waitForSelector('.page canvas', { state: 'attached' });
  await p.waitForTimeout(1500);
  if (await p.$('#recoverDlg[open]')) await p.click('#recoverDlg button[value=later]');
  const cmd = (c) => { p.evaluate((x) => { window.planmarkHost.command(x); }, c); };
  const items = () => p.evaluate(() => window.planmark.state.items.filter((i) => i.type !== 'viewport'));

  // A scale for the page (1" = 20'), a bid schedule, and a 100 ft trench with a corner.
  await p.evaluate(() => {
    const pm = window.planmark;
    pm.state.items = pm.state.items.filter((i) => i.type !== 'viewport');
    pm.addItemForTest({ id: 'vp', type: 'viewport', page: 0, rect: [0, 0, 5000, 5000], pageScale: true, name: 'Page', scale: { inchesPerPt: 240 / 72, display: 'ft', label: '1" = 20\'' } });
    pm.addItemForTest({ id: 'pipe', type: 'polylength', page: 0, pts: [[200, 300], [440, 300], [440, 420]], color: '#1c62b9', width: 1, subject: '8" PVC pipe', payItem: '10', payPeriod: '2026-11' });
  });
  cmd('payItems');
  await p.waitForSelector('#payItemsDlg[open]');
  await p.evaluate(() => {
    const dt = new DataTransfer();
    dt.setData('text/plain', '10\t8" PVC pipe\tLF\t100\t90\n20\tTrench paving\tSY\t50\t60\n30\tTrench excavation\tCY\t80\t40');
    document.querySelector('#piPaste').dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
  });
  await p.click('#payItemsDlg button[value=ok]');
  await p.waitForTimeout(300);

  cmd('reuseTrace');
  await p.waitForTimeout(300);
  check(/Select a length/.test(said), 'nothing selected: it says what to select', said);

  // Right-click on the line.
  const at = async (pt) => p.evaluate(([x, y]) => { const q = document.querySelector('#viewer .page'); const r = q.getBoundingClientRect(); const pg = window.planmark.state.pages[0]; const v = pg.base.convertToViewportPoint(x, y); return [r.left + (v[0] / pg.base.width) * r.width, r.top + (v[1] / pg.base.height) * r.height]; }, pt);
  const menu = async (pt) => {
    await p.keyboard.press('Escape');
    const xy = await at(pt);
    await p.mouse.click(...xy); await p.waitForTimeout(200);
    await p.mouse.click(...xy, { button: 'right' });
    await p.locator('#ctxMenu').getByText('Use for Other Items…').click();
    await p.waitForSelector('#reuseDlg[open]');
  };
  const cell = (row, k) => p.locator(`#ruRows tr:nth-child(${row}) [data-k="${k}"]`);
  const qty = (row) => p.textContent(`#ruRows tr:nth-child(${row}) .ru-q`);
  await menu([320, 300]);
  check(/100\.00 ft/.test(await p.textContent('#ruFrom')), 'it says what it starts from', await p.textContent('#ruFrom'));
  check(await p.isDisabled('#ruOk') && /Type a width/.test(await qty(1)), 'no width yet: it asks for one, and nothing can be added', await qty(1));
  await cell(1, 'width').fill("3'");
  check(/300\.00 sq ft/.test(await qty(1)), '3 ft wide: 300 sq ft', await qty(1));
  await cell(1, 'pay').selectOption('20');
  check(/33\.33 SY/.test(await qty(1)), 'on an SY item: 33.33 SY', await qty(1));
  await p.click('#ruAdd');
  check(await cell(2, 'kind').inputValue() === 'volume' && /Type a depth/.test(await qty(2)), 'another: a volume of the same width, its depth to type', await qty(2));
  await cell(2, 'depth').fill("4'-6\"");
  await cell(2, 'pay').selectOption('20');
  check(/Item 20 is paid in SY/.test(await p.textContent('#ruNote')), 'a volume on an SY item: it says it won\'t count', await p.textContent('#ruNote'));
  await cell(2, 'pay').selectOption('30');
  check(/1,350\.00 cu ft/.test(await qty(2)) && /50\.00 CY/.test(await qty(2)) && await p.textContent('#ruNote') === '', '4.5 ft deep: 1,350 cu ft, 50 CY', await qty(2));
  if (process.env.SHOT) await p.locator('#reuseDlg').screenshot({ path: `${process.env.SHOT}-window.png` });

  // Cancelled: nothing changes.
  const before = JSON.stringify(await items());
  await p.click('#reuseDlg button[value=cancel]');
  check(JSON.stringify(await items()) === before, 'Cancel: nothing added');
  await menu([320, 300]);
  await cell(1, 'width').fill("3'"); await cell(1, 'pay').selectOption('20');
  await p.click('#ruAdd'); await cell(2, 'depth').fill("4'-6\""); await cell(2, 'pay').selectOption('30');
  await p.click('#ruOk');
  await p.waitForTimeout(400);
  let got = await items();
  const sum = (l) => l.map((i) => [i.type, i.subject, i.payItem, i.payPeriod]);
  const want = [['area', 'Trench paving', '20', '2026-11'], ['volume', 'Trench excavation', '30', '2026-11'], ['polylength', '8" PVC pipe', '10', '2026-11']];
  check(JSON.stringify(sum(got)) === JSON.stringify(want), 'an area and a volume, on their items and the line\'s month, under the line', sum(got));
  check(got[0].color !== got[1].color && got.every((i) => i.author && i.created), 'in two colors, with an author and a date', got.map((i) => i.color));
  const { lblOff, modified, ...rest } = got[2]; const { lblOff: o0, modified: m0, ...was } = JSON.parse(before)[0];
  check(JSON.stringify(rest) === JSON.stringify(was), 'the line is as it was', rest);
  check(!o0 && lblOff && Math.hypot(...lblOff) < 12, 'but its words step aside for the area\'s edge', lblOff);
  if (process.env.SHOT) { await p.keyboard.press('Escape'); await p.waitForTimeout(300); const [x, y] = await at([320, 360]); await p.screenshot({ path: `${process.env.SHOT}-sheet.png`, clip: { x: x - 200, y: y - 130, width: 420, height: 260 } }); }

  // The pay estimate counts each one.
  cmd('payEstimate');
  await p.waitForSelector('dialog[open]');
  await p.waitForTimeout(500);
  const est = (await p.textContent('dialog[open]')).replace(/\s+/g, ' ');
  check(/33\.33/.test(est) && /\$2,000\.00/.test(est) && /\$9,000\.00/.test(est), 'the pay estimate: each item has its own quantity and amount', est.slice(0, 600));
  await p.evaluate(() => document.querySelector('dialog[open]').close());

  // A label the user has put somewhere stays there, straight off the line too; one that stepped aside can again.
  const label = () => p.evaluate(() => window.planmark.state.items.find((i) => i.id === 'pipe').lblOff);
  const auto = await label();
  await menu([320, 300]); await cell(1, 'width').fill("5'"); await p.click('#ruOk'); await p.waitForTimeout(300);
  const further = await label();
  check(Math.hypot(...further) > Math.hypot(...auto), 'a wider area: the label steps further', [auto, further]);
  await p.keyboard.press('Control+z'); await p.waitForTimeout(300);
  await p.evaluate(() => window.planmark.editItemForTest('pipe', { lblOff: [-4, 0] }));
  await menu([320, 300]); await cell(1, 'width').fill("3'"); await p.click('#ruOk'); await p.waitForTimeout(300);
  check(JSON.stringify(await label()) === '[-4,0]', 'the user\'s own place for it is kept', await label());
  await p.keyboard.press('Control+z'); await p.waitForTimeout(200);
  await p.keyboard.press('Control+z'); await p.waitForTimeout(300);
  check((await items()).length === 3 && JSON.stringify(await label()) === JSON.stringify(auto), 'and back', [(await items()).length, await label()]);

  // One Undo, one Redo.
  await p.keyboard.press('Control+z'); await p.waitForTimeout(300);
  check(JSON.stringify(await items()) === before, 'one Undo takes both away');
  await p.keyboard.press('Control+Shift+z'); await p.waitForTimeout(300);
  check((await items()).length === 3, 'Redo brings them back');

  // The last rows are offered again; an outline becomes the length around it.
  await menu([320, 300]);
  check(/300\.00 sq ft/.test(await qty(1)) && /50\.00 CY/.test(await qty(2)), 'the next time it starts from the same widths, depths and items', [await qty(1), await qty(2)]);
  await p.click('#reuseDlg button[value=cancel]');
  await p.evaluate(() => window.planmark.addItemForTest({ id: 'pad', type: 'area', page: 0, pts: [[200, 500], [380, 500], [380, 590], [200, 590]], color: '#1c62b9', fill: '#1c62b9', fillOpacity: 0.15, width: 1, subject: 'Pad' }));
  await menu([230, 520]);
  check(await p.locator('#ruRows [data-k="width"]').count() === 0, 'an outline needs no width');
  await cell(1, 'kind').selectOption('length');
  check(/150\.00 ft/.test(await qty(1)), 'around a 50 by 25 ft pad: 150 ft', await qty(1));
  await cell(1, 'name').fill('Curb'); await p.click('#ruOk'); await p.waitForTimeout(300);

  // The swatch is the color it gets: with a name already used, that one's, unless another is picked.
  const swatch = (row) => p.$eval(`#ruRows tr:nth-child(${row}) .pcolor`, (x) => x.dataset.c);
  await p.evaluate(() => window.planmark.editItemForTest('pad', { color: '#9c36b5', fill: '#9c36b5' }));
  await menu([320, 300]);
  const hint = (row) => cell(row, 'name').getAttribute('placeholder');
  check(await hint(1) === 'Trench paving', 'no name typed: it suggests the pay item\'s', await hint(1));
  await cell(1, 'pay').selectOption(''); await cell(1, 'kind').selectOption('length');
  check(await hint(1) === 'Polylength', 'or without one, the name it gets', await hint(1));
  await p.click('#ruRows tr:nth-child(2) .ru-x'); await p.click('#ruOk'); await p.waitForTimeout(300);
  const made = (await items()).filter((i) => i.type === 'polylength' && i.id !== 'pipe' && i.subject !== 'Curb');
  check(made.length === 1 && !made[0].subject, 'added under that name', made.map((i) => i.subject));
  await p.keyboard.press('Control+z'); await p.waitForTimeout(300);
  await menu([320, 300]);
  await cell(1, 'kind').selectOption('area'); await cell(1, 'width').fill("3'");
  await p.click('#ruAdd'); await cell(2, 'depth').fill("4'-6\""); await cell(2, 'pay').selectOption('30');
  await cell(1, 'name').fill('Pad');
  check(await swatch(1) === '#9c36b5', 'a name already used: the swatch turns to its color', await swatch(1));

  // Changed by someone else while the window is open: Add shows the new quantities first.
  await cell(1, 'name').fill(''); await cell(1, 'pay').selectOption('20');
  check(/Nov 2026/.test(await p.textContent('#ruMonth')), 'it says the installed month', await p.textContent('#ruMonth'));
  const n = (await items()).length;
  const during = (fn) => p.evaluate(fn);
  await during(() => { const s = window.planmark.state; s.items = s.items.map((i) => (i.id === 'pipe' ? { ...i, pts: [[200, 300], [440, 300], [440, 780]] } : i)); });
  await p.click('#ruOk'); await p.waitForTimeout(200);
  check(await p.$('#reuseDlg[open]') && (await items()).length === n && /600\.00 sq ft/.test(await qty(1)) && /Something changed/.test(await p.textContent('#ruNote')), 'the line got longer: nothing added yet, 600 sq ft shown to check', [await qty(1), await p.textContent('#ruNote')]);
  await during(() => { const s = window.planmark.state; s.items = s.items.map((i) => (i.id === 'pipe' ? { ...i, payPeriod: '2026-10' } : i)); });
  await p.click('#ruOk'); await p.waitForTimeout(200);
  check(await p.$('#reuseDlg[open]') && (await items()).length === n && /Oct 2026/.test(await p.textContent('#ruMonth')), 'another month: asked again', await p.textContent('#ruMonth'));
  await during(() => { const v = window.planmark.state.items.find((i) => i.id === 'vp'); v.scale = { ...v.scale, inchesPerPt: 120 / 72 }; });
  await p.click('#ruOk'); await p.waitForTimeout(200);
  check(await p.$('#reuseDlg[open]') && (await items()).length === n && /300\.00 sq ft/.test(await qty(1)), 'another scale: asked again', await qty(1));
  await during(() => { const v = window.planmark.state.items.find((i) => i.id === 'vp'); v.scale = { ...v.scale, inchesPerPt: 240 / 72 }; window.planmark.state.items.find((i) => i.id === 'pipe').pts = [[200, 300], [440, 300], [440, 420]]; });
  await p.click('#ruOk'); await p.waitForTimeout(200);
  await p.click('#ruOk'); await p.waitForTimeout(300);
  got = await items();
  check(!await p.$('#reuseDlg[open]') && got.length === n + 2 && got.some((i) => i.payPeriod === '2026-10' && i.type === 'area'), 'pressed again with nothing changed: added as shown', got.length - n);
  // The scale changed in the moment between pressing Add and the window being gone: already added, as shown.
  await menu([320, 300]);
  const race = await p.evaluate(() => {
    const s = window.planmark.state; const count = s.items.length;
    document.querySelector('#ruOk').click();
    const added = s.items.length - count;
    const v = s.items.find((i) => i.id === 'vp'); v.scale = { ...v.scale, inchesPerPt: 480 / 72 };
    return { added };
  });
  await p.waitForTimeout(300);
  check(race.added === 2 && (await items()).length === n + 4 && !await p.$('#reuseDlg[open]'), 'added at once when Add is pressed, not after the window closes', race);
  await during(() => { const v = window.planmark.state.items.find((i) => i.id === 'vp'); v.scale = { ...v.scale, inchesPerPt: 240 / 72 }; });
  await p.keyboard.press('Control+z'); await p.waitForTimeout(300);
  await menu([320, 300]);
  await during(() => { const s = window.planmark.state; window.__pipe = s.items.find((i) => i.id === 'pipe'); s.items = s.items.filter((i) => i.id !== 'pipe'); });
  await p.click('#ruOk'); await p.waitForTimeout(200);
  check((await items()).length === n + 1 && /nothing was added/.test(await p.textContent('#ruNote')), 'the line deleted: nothing added');
  await p.click('#reuseDlg button[value=cancel]');
  await during(() => { window.planmark.state.items.push(window.__pipe); });
  await p.keyboard.press('Control+z'); await p.waitForTimeout(300);

  // Saved and opened again.
  const again = await p.evaluate(async () => {
    const pm = window.planmark;
    const was = pm.state.items.map((i) => [i.type, i.subject, i.payItem, JSON.stringify(i.pts?.map((q) => q.map((v) => Math.round(v * 100)))) ]).filter((x) => x[0] !== 'viewport');
    const bytes = await pm.buildPdf();
    await pm.openBytes(bytes, 'again.pdf');
    return { was, now: pm.state.items.map((i) => [i.type, i.subject, i.payItem, JSON.stringify(i.pts?.map((q) => q.map((v) => Math.round(v * 100)))) ]).filter((x) => x[0] !== 'viewport') };
  }).catch((e) => ({ error: e.message }));
  check(again.now?.length === 5 && JSON.stringify(again.now) === JSON.stringify(again.was), 'saved and opened again: all five as they were', again);

  await b.close();
  console.log(failed ? `${failed} failed` : 'all passed');
  process.exit(failed ? 1 : 0);
})();
