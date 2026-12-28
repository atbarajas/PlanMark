// Legends of chosen Subjects (Build Legend window), Select All “Subject”, and right-click › Legends ›
// Add to / Remove from Legend (the whole Subject), clicked through in the real app.
// Run with `python3 serve.py` going, then: node tests/ui-legend-subjects.js
// (needs Playwright: NODE_PATH=$(npm root -g) if it's installed globally). Exits 1 on a failure.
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
  });
  const p = await ctx.newPage();
  p.on('pageerror', (e) => { console.log('page error:', e.message); failed++; });
  await p.goto(URL);
  await p.setInputFiles('#fileInput', PDF);
  await p.waitForTimeout(3000);
  const later = p.locator('button[value=later]');
  if (await later.isVisible()) { await later.click(); await p.waitForTimeout(500); }
  await p.evaluate(() => document.activeElement?.blur());
  let page;
  const where = async () => { page = await p.locator('.page canvas').first().boundingBox(); };
  const at = (x, y) => [page.x + x, page.y + y];
  const draw = async (key, x, y) => {
    await where();
    await p.keyboard.press(key);
    await p.mouse.move(...at(x, y));
    await p.mouse.down();
    await p.mouse.move(...at(x + 60, y + 40), { steps: 5 });
    await p.mouse.up();
    await p.waitForTimeout(250);
    await p.keyboard.press('Escape');
  };
  const hint = () => p.$eval('#hint', (e) => e.textContent);
  const open = async (x, y) => { await where(); await p.mouse.click(...at(x, y), { button: 'right' }); await p.waitForTimeout(250); };
  const rowsOf = () => p.$$eval('#ctxMenu > button, #ctxMenu .csub > button', (bs) => bs.map((x) => x.textContent.trim()));
  const pick = async (sub, row) => {
    if (sub) { await p.locator('#ctxMenu .csub > button', { hasText: new RegExp(`^${sub}`) }).first().hover(); await p.waitForTimeout(250); }
    await p.locator(sub ? '#ctxMenu .csub button:visible, #ctxSubMenu button:visible' : '#ctxMenu > button', { hasText: row }).last().click();
    await p.waitForTimeout(300);
  };
  const place = async (x, y) => { await where(); await p.mouse.move(...at(x - 8, y - 8)); await p.mouse.move(...at(x, y), { steps: 4 }); await p.waitForTimeout(150); await p.mouse.down(); await p.mouse.up(); await p.waitForTimeout(500); };

  // Three rectangles, a line and an ellipse.
  await draw('r', 100, 150); await draw('r', 200, 150); await draw('r', 300, 150);
  await draw('l', 100, 300);
  await draw('e', 300, 300);
  const legends = () => p.evaluate(() => window.planmark.state.items.filter((x) => x.type === 'legend'));
  const props = async () => { await p.evaluate(() => { document.querySelector('[data-tab="props"], #tabProps')?.click(); }); await p.waitForTimeout(200); };
  const rowNames = () => p.$$eval('.lg-rows input[data-name]', (s) => s.map((x) => x.value));
  const subjTicks = () => p.$$eval('.lg-subjs label', (ls) => ls.map((l) => `${l.querySelector('input').checked ? '+' : '-'}${l.querySelector('span').textContent}`));

  // Select All “Rectangle” › On This Page picks the three rectangles, not the line.
  await where(); await p.mouse.click(...at(130, 150)); await p.waitForTimeout(200);
  await open(130, 150);
  check((await rowsOf()).some((t) => /^Select All “Rectangle”/.test(t)), 'the menu offers Select All “Rectangle”', JSON.stringify(await rowsOf()));
  await pick('Select All', 'On This Page');
  check(/Selected 3 markups/.test(await hint()), 'selects the 3 rectangles', await hint());
  await p.keyboard.press('Escape'); await p.waitForTimeout(200);

  // The Legend tool with one rectangle selected: the Build Legend window, Rectangle ticked.
  await where(); await p.mouse.click(...at(130, 150)); await p.waitForTimeout(200);
  await p.evaluate(() => window.planmarkHost.command('legend'));
  await p.waitForTimeout(300);
  check(await p.$eval('#legendDlg', (d) => d.open), 'the Legend tool opens Build Legend');
  const dlgTicks = () => p.$$eval('#lgdList label', (ls) => ls.map((l) => `${l.querySelector('input').checked ? '+' : '-'}${l.querySelector('span').textContent}`));
  check(JSON.stringify(await dlgTicks()) === JSON.stringify(['+Rectangle', '-Line', '-Ellipse']), 'one Subject per row, the selected one ticked', JSON.stringify(await dlgTicks()));
  await p.click('#lgdNone');
  check(await p.$eval('#lgdOk', (b) => b.disabled), 'None: Build legend is greyed out');
  await p.click('#lgdAll');
  check((await dlgTicks()).every((t) => t.startsWith('+')), 'Select all ticks every Subject');
  await p.click('#lgdNone');
  await p.locator('#lgdList label', { hasText: 'Rectangle' }).locator('input').check();
  await p.click('#lgdOk');
  await place(500, 400);
  let L = (await legends())[0];
  check(JSON.stringify(L?.subjects) === '["Rectangle"]', 'the legend lists the Rectangle Subject', JSON.stringify(L?.subjects));
  await props();
  check(JSON.stringify(await rowNames()) === '["Rectangle"]', 'one row: Rectangle', JSON.stringify(await rowNames()));
  check((await p.$$eval('.lg-rows .lg-n', (s) => s.map((x) => x.textContent))).join() === '3', 'it counts all three rectangles (not just the selected one)');
  check(!(await p.$('.lg-mks')), 'no list of every markup to tick');
  check(JSON.stringify(await subjTicks()) === JSON.stringify(['+Rectangle', '-Line', '-Ellipse']), 'its Properties show Subjects to tick', JSON.stringify(await subjTicks()));

  // A new rectangle joins by itself.
  await p.keyboard.press('Escape'); await p.waitForTimeout(200);
  await draw('r', 100, 450);
  L = (await legends())[0];
  await where(); await p.mouse.click(...at(505, 405)); await p.waitForTimeout(300);
  await props();
  check((await p.$$eval('.lg-rows .lg-n', (s) => s.map((x) => x.textContent))).join() === '4', 'a new rectangle joins by itself');

  // Right-click the line › Legends › Add to Legend: the Line Subject joins.
  await p.keyboard.press('Escape'); await p.waitForTimeout(200);
  await where(); await p.mouse.click(...at(130, 320)); await p.waitForTimeout(200);
  await open(130, 320);
  check((await rowsOf()).some((t) => /^Legends/.test(t)), 'the menu has Legends', JSON.stringify(await rowsOf()));
  await pick('Legends', 'Add to Legend');
  check(/Every “Line” is in “Legend” now/.test(await hint()), 'says the Line Subject was added', await hint());
  L = (await legends())[0];
  check(JSON.stringify(L.subjects) === '["Rectangle","Line"]', 'Line is in its Subjects', JSON.stringify(L.subjects));

  // Right-click a rectangle › Legends › Remove from Legend: every rectangle leaves, not just that one.
  await p.keyboard.press('Escape'); await p.waitForTimeout(200);
  await where(); await p.mouse.click(...at(230, 150)); await p.waitForTimeout(200);
  await open(230, 150);
  await pick('Legends', 'Remove from Legend');
  check(/“Rectangle” is out of “Legend”/.test(await hint()), 'says Rectangle was taken out', await hint());
  L = (await legends())[0];
  check(JSON.stringify(L.subjects) === '["Line"]', 'only Line left', JSON.stringify(L.subjects));
  // (Remove is greyed out now for a rectangle; Add isn't)
  await open(230, 150);
  await p.locator('#ctxMenu .csub > button', { hasText: /^Legends/ }).first().hover(); await p.waitForTimeout(250);
  const off = await p.$$eval('#ctxSubMenu button, #ctxMenu .csub button', (bs) => bs.filter((x) => x.offsetParent).map((x) => `${x.disabled ? '-' : '+'}${x.textContent.trim()}`));
  check(off.includes('-Remove from Legend') && off.includes('+Add to Legend'), 'Remove greyed out once it’s out', JSON.stringify(off));
  await p.keyboard.press('Escape'); await p.waitForTimeout(200);

  // Its Properties: tick Rectangle back, then Every subject.
  await where(); await p.mouse.click(...at(505, 405)); await p.waitForTimeout(300);
  await props();
  // (the Details panel isn't on screen at this size: clicked in the page)
  await p.$$eval('.lg-subjs label', (ls) => ls.find((l) => l.textContent.includes('Rectangle')).querySelector('input').click()); await p.waitForTimeout(300);
  L = (await legends())[0];
  check(JSON.stringify(L.subjects) === '["Rectangle","Line"]', 'ticking a Subject puts it back', JSON.stringify(L.subjects));
  await p.$eval('#pLgAllSubj', (c) => c.click()); await p.waitForTimeout(300);
  L = (await legends())[0];
  check(!L.subjects, 'Every subject: no list kept');
  check((await rowNames()).includes('Ellipse'), 'and the ellipse shows up', JSON.stringify(await rowNames()));
  await p.$eval('#pLgAllSubj', (c) => c.click()); await p.waitForTimeout(300);
  L = (await legends())[0];
  check(JSON.stringify(L.subjects) === '["Rectangle","Line","Ellipse"]', 'Every subject off: keeps what it lists now', JSON.stringify(L.subjects));

  // An older legend set up one markup at a time: one button turns it into whole Subjects.
  const lid = L.id;
  const oneRect = await p.evaluate(() => window.planmark.state.items.find((x) => x.type === 'rect').id);
  await p.evaluate(([id, r]) => { const X = window.planmark.state.items.find((x) => x.id === id); delete X.subjects; X.only = [r]; }, [lid, oneRect]);
  await p.keyboard.press('Escape'); await p.waitForTimeout(200);
  await where(); await p.mouse.click(...at(505, 405)); await p.waitForTimeout(300);
  await props();
  check(!!(await p.$('#pLgToSubj')), 'an older hand-picked legend offers whole Subjects');
  await p.$eval('#pLgToSubj', (b) => b.click()); await p.waitForTimeout(300);
  L = (await legends())[0];
  check(!L.only && JSON.stringify(L.subjects) === '["Rectangle"]', 'it now lists the Rectangle Subject', JSON.stringify(L));

  // A second legend on the sheet: Legends names each one.
  await p.keyboard.press('Escape'); await p.waitForTimeout(200);
  await p.evaluate(() => window.planmarkHost.command('legend')); await p.waitForTimeout(300);
  await p.click('#lgdOk');
  await place(500, 600);
  await p.keyboard.press('Escape'); await p.waitForTimeout(200);
  await where(); await p.mouse.click(...at(130, 320)); await p.waitForTimeout(200);
  await open(130, 320);
  await p.locator('#ctxMenu .csub > button', { hasText: /^Legends/ }).first().hover(); await p.waitForTimeout(250);
  const subs = await p.$$eval('#ctxSubMenu button, #ctxMenu .csub button', (bs) => bs.filter((x) => x.offsetParent).map((x) => x.textContent.trim()));
  check(subs.filter((t) => /^Add to “Legend \(\d\)”$/.test(t)).length === 2 && subs.filter((t) => /^Remove from “Legend \(\d\)”$/.test(t)).length === 2, 'two legends: each named', JSON.stringify(subs));
  await p.keyboard.press('Escape'); await p.waitForTimeout(200);

  // No legend on a sheet yet: Add to Legend places one of that Subject.
  await p.evaluate(() => { const S = window.planmark.state; S.items = S.items.filter((x) => x.type !== 'legend'); });
  await where(); await p.mouse.click(...at(330, 300)); await p.waitForTimeout(200);
  await open(330, 300);
  await pick('Legends', 'Add to Legend… (place a new legend)');
  await place(500, 400);
  L = (await legends())[0];
  check(JSON.stringify(L?.subjects) === '["Ellipse"]', 'a new legend of the Ellipse Subject', JSON.stringify(L?.subjects));

  // Review fixes. Set up straight in the file: three rectangles, one left out of every legend,
  // two legends of Rectangle on the sheet.
  const run = (fn, arg) => p.evaluate(fn, arg);
  const rects = await run(() => window.planmark.state.items.filter((x) => x.type === 'rect').map((x) => x.id));
  await run((ids) => {
    const S = window.planmark.state;
    S.items = S.items.filter((x) => x.type !== 'legend');
    const lg = (id, y, extra) => ({ id, type: 'legend', page: 0, rect: [700, y, 800, y + 40], scope: 'page', title: id, color: '#333333', fontSize: 8, ...extra });
    S.items.find((x) => x.id === ids[2]).noLegend = true;
    S.items.push(lg('LgA', 600, { subjects: ['Rectangle'] }), lg('LgB', 450, { subjects: ['Line'] }));
    window.planmark.renderAll();
  }, rects);
  const countOf = (id) => run((lid) => { const L = window.planmark.state.items.find((x) => x.id === lid); return window.planmark.legendRowsOf(L).reduce((a, r) => a + r.count, 0); }, id);
  const beforeA = await countOf('LgA');
  // H-01: adding Rectangle to legend B leaves the one left out of every legend out (A's total doesn't move).
  await run(([lid, ids]) => window.planmark.addToLegendForTest(lid, [ids[0]]), ['LgB', rects]);
  check(await run((id) => window.planmark.state.items.find((x) => x.id === id).noLegend === true, rects[2]), 'Add to Legend keeps a markup left out of every legend out');
  check((await countOf('LgA')) === beforeA, 'the other legend’s total doesn’t change', `${beforeA} → ${await countOf('LgA')}`);
  check(/left out of every legend/.test(await hint()) || /is in/.test(await hint()), 'says so', await hint());
  // M-01: right-click the left-out rectangle: Add to Legend greyed (its Subject is in), Remove offered.
  const m01 = await run(([lid, ids]) => window.planmark.legendMenuStateForTest(lid, ids[2]), ['LgA', rects]);
  check(m01.add === false && m01.remove === true, 'the menu goes by the legend’s Subjects', JSON.stringify(m01));
  // M-02/M-03: an older legend of picked kinds and hand-picked markups (one red rectangle only),
  // with a blue rectangle of the same Subject: Add to Legend turns it into whole Subjects, both looks counted.
  await run(([ids]) => {
    const S = window.planmark.state;
    S.items.find((x) => x.id === ids[1]).color = '#1c62b9';
    const red = S.items.find((x) => x.id === ids[0]);
    S.items.push({ id: 'LgOld', type: 'legend', page: 0, rect: [700, 300, 800, 340], scope: 'page', title: 'Old', color: '#333333', fontSize: 8,
      only: [ids[0]], source: 'picked', picked: [{ key: window.planmark.legendKeyOf(red), name: 'Rectangle', sample: { type: 'rect', color: red.color } }], types: ['rect'] });
  }, [rects]);
  await run(([ids]) => window.planmark.addToLegendForTest('LgOld', [window.planmark.state.items.find((x) => x.id === ids[1])].map((x) => x.id)), [rects]);
  const old = await run(() => window.planmark.state.items.find((x) => x.id === 'LgOld'));
  check(!old.only && !old.picked && !old.types && JSON.stringify(old.subjects) === '["Rectangle"]', 'the old legend lists the Rectangle Subject now', JSON.stringify(old));
  const nRects = await run(() => window.planmark.state.items.filter((x) => x.type === 'rect' && !x.noLegend && x.page === 0).length);
  check((await countOf('LgOld')) === nRects, 'both looks counted (all but the one left out of every legend)', `${await countOf('LgOld')} of ${nRects}`);
  await p.keyboard.press('Escape'); await p.waitForTimeout(200);
  await draw('r', 100, 520);
  check((await countOf('LgOld')) === nRects + 1, 'a rectangle drawn afterwards joins it', String(await countOf('LgOld')));

  // Round 2, M-01: a legend of every subject, every rectangle left out of every legend: Remove is
  // still offered (Rectangle is one of its Subjects), Add isn't (only Show This Markup puts them back).
  await run(() => {
    const S = window.planmark.state;
    S.items.push({ id: 'LgAll', type: 'legend', page: 0, rect: [700, 150, 800, 190], scope: 'page', title: 'All', color: '#333333', fontSize: 8 });
    for (const x of S.items) if (x.type === 'rect') x.noLegend = true;
  });
  const r2 = await run(([ids]) => window.planmark.legendMenuStateForTest('LgAll', ids[0]), [rects]);
  check(r2.remove === true && r2.add === false, 'every-subject legend, all left out: Remove still offered', JSON.stringify(r2));
  await run(() => { for (const x of window.planmark.state.items) if (x.type === 'rect') delete x.noLegend; });
  // M-02: an older hand-picked legend whose rows came from a tool set (a Rectangle tool): after it
  // turns into whole Subjects, an ellipse given the Subject "Rectangle" counts too.
  await run(([ids]) => {
    const S = window.planmark.state;
    S.items.push({ id: 'LgTs', type: 'legend', page: 0, rect: [700, 100, 800, 140], scope: 'page', title: 'Ts', color: '#333333', fontSize: 8,
      only: [ids[0]], source: 'toolset', toolset: { id: 'x', name: 'Set', tools: [{ name: '', item: { type: 'rect', color: '#ff0000' } }] } });
  }, [rects]);
  await run(([ids]) => window.planmark.addToLegendForTest('LgTs', [ids[0]]), [rects]);
  const ts = await run(() => window.planmark.state.items.find((x) => x.id === 'LgTs'));
  check(!ts.source && !ts.toolset && JSON.stringify(ts.subjects) === '["Rectangle"]', 'its rows come from the markups now', JSON.stringify(ts));
  const n0 = await countOf('LgTs');
  await run(() => { const e = window.planmark.state.items.find((x) => x.type === 'ellipse'); e.subject = 'Rectangle'; });
  check((await countOf('LgTs')) === n0 + 1, 'a markup of that Subject but another kind counts', `${n0} → ${await countOf('LgTs')}`);

  await b.close();
  console.log(failed ? `${failed} failed` : 'all passed');
  process.exit(failed ? 1 : 0);
})();
