// Adding to the Library the way Bluebeam's Tool Chest works, clicked through in the real app:
// right-click a markup › Add to Library › a set (or a new set), drag a markup from the drawing
// onto a set, and manage the tools (update one to match a markup, duplicate, move to another set,
// drag to reorder, fold a set), then save a set as a Bluebeam tool set (.btx) and read it back.
// Run with `python3 serve.py` going, then: node tests/ui-tool-library.js. Exits 1 on a failure.
const { chromium } = require('playwright');
const path = require('path');

const URL = 'http://127.0.0.1:8765/index.html';
const PDF = path.join(__dirname, '..', 'samples', 'sample-plan.pdf');
let failed = 0;
const check = (ok, name, info) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${info ? ` (${info})` : ''}`); if (!ok) failed++; };

(async () => {
  const b = await chromium.launch();
  const ctx = await b.newContext({ viewport: { width: 1400, height: 900 }, acceptDownloads: true });
  await ctx.addInitScript(() => {
    if (sessionStorage.getItem('pmInit')) return;
    sessionStorage.setItem('pmInit', '1');
    localStorage.setItem('planmark.styleBar', JSON.stringify('top'));
    localStorage.setItem('planmark.snap', JSON.stringify(false));
    localStorage.setItem('planmark.snapMarkups', JSON.stringify(false));
  });
  const p = await ctx.newPage();
  p.on('console', (m) => { if (/skipped|rror/.test(m.text())) console.log('page:', m.text()); });
  p.on('pageerror', (e) => { console.log('page error:', e.message); failed++; });
  let answer = 'Site tools';
  p.on('dialog', (d) => (d.type() === 'prompt' ? d.accept(answer) : d.accept()));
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
  const chest = () => p.evaluate(() => JSON.parse(localStorage.getItem('planmark.toolChest') || 'null'));
  const setOf = async (name) => (await chest()).find((s) => s.name === name);
  const menuPick = async (parent, row) => {
    await p.locator('#ctxMenu button', { hasText: parent }).first().hover();
    await p.waitForTimeout(300);
    await p.locator('#ctxMenu button:visible, #ctxSubMenu button:visible', { hasText: row }).first().click();
    await p.waitForTimeout(400);
  };

  // A rectangle: right-click › Add to Library › My Tools. In at once, named after its kind, placed.
  await p.keyboard.press('r');
  await p.mouse.move(...at(300, 200)); await p.mouse.down(); await p.mouse.move(...at(380, 260), { steps: 5 }); await p.mouse.up();
  await p.waitForTimeout(300);
  await p.keyboard.press('Escape');
  await p.mouse.click(...at(300, 230), { button: 'right' });
  await p.waitForTimeout(300);
  await menuPick('Add to Library', 'My Tools');
  let mine = await setOf('My Tools');
  check(mine?.tools.length === 1 && mine.tools[0].item.type === 'rect' && mine.tools[0].mode === 'place', 'right-click › Add to Library › My Tools adds it straight in', JSON.stringify(mine?.tools.map((t) => [t.name, t.item.type, t.mode])));
  check(await p.locator('.tset', { hasText: 'My Tools' }).locator('.ttile').count() === 1, 'its tile shows in the Library');

  // A polyline length (a measurement): into a new set from the same menu, as a drawing tool.
  await p.keyboard.press('Shift+Alt+KeyQ');
  await p.waitForTimeout(200);
  await click(450, 300); await click(520, 300); await click(520, 360);
  await p.keyboard.press('Enter');
  await p.waitForTimeout(300);
  await p.keyboard.press('Escape');
  check(await items() === 2, 'a length drawn', String(await items()));
  await p.mouse.click(...at(485, 300), { button: 'right' });
  await p.waitForTimeout(300);
  await menuPick('Add to Library', 'New Tool Set');
  let site = await setOf('Site tools');
  check(site?.tools.length === 1 && site.tools[0].item.type === 'polylength' && site.tools[0].mode === 'draw', 'New Tool Set… makes the set, a measurement goes in as a drawing tool', JSON.stringify(site?.tools.map((t) => [t.name, t.item.type, t.mode])));

  // Drag the rectangle from the drawing onto the Site tools set: added there, and it stays where it was.
  await p.locator('.tset', { hasText: 'Site tools' }).locator('.tset-head').scrollIntoViewIfNeeded();
  const siteBox = await p.locator('.tset', { hasText: 'Site tools' }).locator('.tset-head').boundingBox();
  const rectBefore = await p.evaluate(() => JSON.stringify(document.querySelector('g.item')?.getBBox?.()));
  await p.mouse.move(...at(300, 230)); await p.mouse.down();
  await p.mouse.move(...at(200, 230), { steps: 5 });
  await p.mouse.move(siteBox.x + 60, siteBox.y + 6, { steps: 8 });
  await p.waitForTimeout(150);
  check(await p.locator('.tset.drop-in').count() === 1, 'the set under the pointer lights up');
  await p.mouse.up();
  await p.waitForTimeout(400);
  site = await setOf('Site tools');
  check(site?.tools.length === 2 && site.tools[1].item.type === 'rect', 'a markup dropped on a set becomes a tool there', JSON.stringify(site?.tools.map((t) => t.item.type)));
  check(await items() === 2, 'no markup added or lost on the drawing', String(await items()));
  check(await p.evaluate(() => JSON.stringify(document.querySelector('g.item')?.getBBox?.())) === rectBefore, 'the markup is back where it was');

  // Right-click a tool: Duplicate, Move to Set, Move Up, Update to Match Selected Markup.
  await p.locator('.tset', { hasText: 'Site tools' }).locator('.ttile').nth(1).click({ button: 'right' });
  await p.waitForTimeout(300);
  await p.locator('#ctxMenu button', { hasText: 'Duplicate' }).click();
  await p.waitForTimeout(300);
  site = await setOf('Site tools');
  check(site.tools.length === 3 && / copy$/.test(site.tools[2].name), 'Duplicate', JSON.stringify(site.tools.map((t) => t.name)));
  await p.locator('.tset', { hasText: 'Site tools' }).locator('.ttile').nth(2).click({ button: 'right' });
  await p.waitForTimeout(300);
  await menuPick('Move to Set', 'My Tools');
  [site, mine] = [await setOf('Site tools'), await setOf('My Tools')];
  check(site.tools.length === 2 && mine.tools.length === 2, 'Move to Set', `${site.tools.length} / ${mine.tools.length}`);
  await p.locator('.tset', { hasText: 'Site tools' }).locator('.ttile').nth(1).click({ button: 'right' });
  await p.waitForTimeout(300);
  await p.locator('#ctxMenu button', { hasText: 'Move Up' }).click();
  await p.waitForTimeout(300);
  site = await setOf('Site tools');
  check(site.tools[0].item.type === 'rect', 'Move Up', JSON.stringify(site.tools.map((t) => t.item.type)));
  // select the length, then update the rectangle tool to match it
  await p.mouse.click(...at(10, 10));
  await p.mouse.click(...at(485, 300));
  await p.waitForTimeout(200);
  await p.locator('.tset', { hasText: 'Site tools' }).locator('.ttile').nth(0).click({ button: 'right' });
  await p.waitForTimeout(300);
  await p.locator('#ctxMenu button', { hasText: 'Update to Match Selected Markup' }).click();
  await p.waitForTimeout(300);
  site = await setOf('Site tools');
  check(site.tools[0].item.type === 'polylength' && site.tools[0].name === 'Rectangle', 'Update to Match Selected Markup keeps the name, takes the look', JSON.stringify([site.tools[0].name, site.tools[0].item.type]));

  // Drag a tile to reorder: My Tools' second tool before its first.
  const tiles = p.locator('.tset', { hasText: 'My Tools' }).locator('.ttile');
  const names = async () => (await setOf('My Tools')).tools.map((t) => t.name);
  const was = await names();
  await tiles.nth(1).dragTo(tiles.nth(0), { targetPosition: { x: 5, y: 20 } });
  await p.waitForTimeout(100);
  await p.waitForTimeout(300);
  check(JSON.stringify(await names()) === JSON.stringify([was[1], was[0]]), 'drag a tool to reorder', JSON.stringify(await names()));
  await tiles.nth(1).dragTo(tiles.nth(0), { targetPosition: { x: 5, y: 20 } });
  await p.waitForTimeout(100);
  check(JSON.stringify(await names()) === JSON.stringify(was), 'and again (the first drag doesn\'t stay stuck)', JSON.stringify(await names()));

  // Two grouped markups (right-click › Group) go in as one tool, a symbol, as Bluebeam keeps a group.
  await p.mouse.click(...at(10, 10));
  for (const x of [600, 650]) { await p.keyboard.press('r'); await p.mouse.move(...at(x, 500)); await p.mouse.down(); await p.mouse.move(...at(x + 40, 540), { steps: 5 }); await p.mouse.up(); await p.waitForTimeout(200); }
  await p.keyboard.press('Escape');
  await p.mouse.move(...at(590, 490)); await p.mouse.down(); await p.mouse.move(...at(700, 550), { steps: 6 }); await p.mouse.up();
  await p.waitForTimeout(300);
  await p.mouse.click(...at(600, 520), { button: 'right' });
  await p.waitForTimeout(300);
  await p.locator('#ctxMenu button', { hasText: /^Group/ }).first().click();
  await p.waitForTimeout(300);
  await p.mouse.click(...at(600, 520), { button: 'right' }); // (on the group box's side grip: the group's menu too)
  await p.waitForTimeout(300);
  const nBefore = (await setOf('My Tools')).tools.length;
  await menuPick('Add to Library', 'My Tools');
  mine = await setOf('My Tools');
  check(mine.tools.length === nBefore + 1 && mine.tools[mine.tools.length - 1].item.type === 'symbol' && mine.tools[mine.tools.length - 1].item.parts.length === 2, 'a group goes in as one tool (a symbol of its parts)', JSON.stringify(mine.tools.map((t) => t.item.type)));

  // Click a set's name: it folds (its tools hidden, their count shown), and unfolds again.
  await p.locator('.tset', { hasText: 'My Tools' }).locator('.tset-name').click();
  await p.waitForTimeout(200);
  check(await p.locator('.tset.closed', { hasText: 'My Tools' }).locator('.ttiles').isHidden(), 'a set folds');
  check((await setOf('My Tools')).closed === true, 'and stays folded');
  await p.fill('#tlFind', 'rectangle copy');
  await p.waitForTimeout(200);
  check(await p.locator('.tset.closed', { hasText: 'My Tools' }).locator('.ttile', { hasText: 'Rectangle copy' }).isVisible(), 'the find box finds a tool in a folded set');
  await p.fill('#tlFind', '');
  await p.waitForTimeout(100);
  await p.locator('.tset', { hasText: 'My Tools' }).locator('.tset-name').click();
  await p.waitForTimeout(200);
  check(await p.locator('.tset', { hasText: 'My Tools' }).locator('.ttiles').isVisible(), 'and unfolds');

  // Export Site tools for Bluebeam (.btx), and read it back with the .btx reader.
  const [dl] = await Promise.all([
    p.waitForEvent('download'),
    (async () => {
      await p.locator('.tset', { hasText: 'Site tools' }).locator('.tset-head').hover();
      await p.locator('.tset', { hasText: 'Site tools' }).locator('[data-act="export"]').click();
      await p.waitForTimeout(200);
      await p.locator('#ctxMenu button, .menu button', { hasText: 'Bluebeam Revu' }).first().click();
    })(),
  ]);
  const file = await dl.path();
  const text = require('fs').readFileSync(file, 'utf8');
  if (process.env.KEEP) require('fs').writeFileSync(process.env.KEEP, text);
  check(dl.suggestedFilename() === 'Site tools.btx', 'saved as a .btx', dl.suggestedFilename());
  check(/^﻿<\?xml/.test(text) && /<BluebeamRevuToolSet Version="1">/.test(text) && /\r\n/.test(text), 'laid out the way Revu writes one');
  const back = await p.evaluate(async (xml) => {
    const { parseBtx, btxMarkups } = await import('/src/btx.js');
    const btx = await parseBtx(xml);
    const { tools, skipped } = await btxMarkups(btx);
    if (skipped.length) console.log('skipped', JSON.stringify(skipped));
    return { title: btx.title, raw: btx.tools.map((t) => [t.name, t.revuType, t.mode]), tools: tools.map((t) => [t.name, t.item.type, t.mode]) };
  }, text);
  check(back.title === 'Site tools', 'its title', back.title);
  check(JSON.stringify(back.raw.map((r) => r[2])) === '["drawing","properties"]' && back.raw.every((r) => /AnnotationMeasurePolylength/.test(r[1])), 'a drawing tool as Revu\'s Properties mode, a placed one as Drawing mode, as Revu\'s length class', JSON.stringify(back.raw));
  check(back.tools.length === 2 && back.tools.every((t) => t[1] === 'polylength') && back.tools[1][2] === 'draw', 'reads back as the same tools', JSON.stringify(back.tools));

  // A symbol of your own (two rectangles as one): Revu's group, the second its <Child>; reads back whole.
  await p.mouse.click(...at(10, 10));
  await p.keyboard.press('r');
  await p.mouse.move(...at(300, 420)); await p.mouse.down(); await p.mouse.move(...at(340, 460), { steps: 5 }); await p.mouse.up();
  await p.waitForTimeout(200);
  await p.keyboard.press('r');
  await p.mouse.move(...at(350, 420)); await p.mouse.down(); await p.mouse.move(...at(390, 460), { steps: 5 }); await p.mouse.up();
  await p.waitForTimeout(200);
  await p.keyboard.press('Escape');
  await p.mouse.move(...at(290, 410)); await p.mouse.down(); await p.mouse.move(...at(400, 470), { steps: 6 }); await p.mouse.up();
  await p.waitForTimeout(300);
  await p.mouse.click(...at(300, 440), { button: 'right' });
  await p.waitForTimeout(300);
  await menuPick('Add to Library', 'As One Symbol');
  await p.selectOption('#toolSet', { label: 'Site tools' });
  await p.fill('#toolName', 'Two boxes');
  await p.locator('#toolDlg button[value=ok]').click();
  await p.waitForTimeout(400);
  check((await setOf('Site tools')).tools.some((t) => t.name === 'Two boxes' && t.item.type === 'symbol'), 'a symbol of your own added to the set');
  const [dl3] = await Promise.all([
    p.waitForEvent('download'),
    (async () => {
      await p.locator('.tset', { hasText: 'Site tools' }).locator('.tset-head').hover();
      await p.locator('.tset', { hasText: 'Site tools' }).locator('[data-act="export"]').click();
      await p.waitForTimeout(200);
      await p.locator('#ctxMenu button, .menu button', { hasText: 'Bluebeam Revu' }).first().click();
    })(),
  ]);
  const back3 = await p.evaluate(async (xml) => {
    const { parseBtx, btxMarkups } = await import('/src/btx.js');
    const btx = await parseBtx(xml);
    const sym = btx.tools.find((t) => t.name === 'Two boxes');
    const { tools } = await btxMarkups(btx);
    const t = tools.find((x) => x.name === 'Two boxes');
    const text = (b) => String.fromCharCode(...b);
    const kid = sym?.children[0];
    const loose = [sym?.raw, kid?.raw].some((b) => b && /\/(IRT|RT|GroupNesting)\b/.test(text(b)));
    // (a lead /NM written as hex, and a part whose own text says /IRT, still come back as the symbol)
    const enc = (str) => Uint8Array.from(str, (ch) => ch.charCodeAt(0));
    const lead = text(sym.raw).replace(/\/NM\(([^)]*)\)/, (m0, nm) => `/NM<${[...nm].map((ch) => ch.charCodeAt(0).toString(16).padStart(2, '0')).join('')}>`);
    const odd = { ...btx, tools: btx.tools.map((x) => (x !== sym ? x : { ...x, raw: enc(lead), children: x.children.map((c) => ({ ...c, raw: enc(text(c.raw).replace(/>>\s*$/, '/Contents(see /IRT here)>>')) })) })) };
    const again = (await btxMarkups(odd)).tools.find((x) => x.name === 'Two boxes');
    return { children: sym?.children.length, type: sym?.revuType, made: t && [t.item.type, t.item.parts?.length], loose, kidX: kid?.x, hexNm: /\/NM</.test(lead), odd: again && [again.item.type, again.item.parts?.length] };
  }, require('fs').readFileSync(await dl3.path(), 'utf8'));
  check(back3.children === 1 && /AnnotationSquare/.test(back3.type), 'written as a Revu group: one square, the other its Child', JSON.stringify(back3));
  check(JSON.stringify(back3.made) === '["symbol",2]', 'and read back as the same symbol', JSON.stringify(back3.made));
  // (Revu drops a <Child> that points at its lead with /IRT: its place is <X>/<Y>, from the lead)
  check(back3.hexNm && JSON.stringify(back3.odd) === '["symbol",2]', 'a hex /NM and a part whose text says /IRT still read back as the symbol', JSON.stringify(back3.odd));
  check(back3.loose === false && back3.kidX < 0, 'parts carry no /IRT /RT /GroupNesting, the Child placed by its X', JSON.stringify(back3));

  // A set with a placed shape and a stamp: Revu's Drawing mode.
  const [dl2] = await Promise.all([
    p.waitForEvent('download'),
    (async () => {
      await p.locator('.tset', { hasText: 'Stamps' }).first().locator('.tset-head').hover();
      await p.locator('.tset', { hasText: 'Stamps' }).first().locator('[data-act="export"]').click();
      await p.waitForTimeout(200);
      await p.locator('#ctxMenu button, .menu button', { hasText: 'Bluebeam Revu' }).first().click();
    })(),
  ]);
  const t2 = require('fs').readFileSync(await dl2.path(), 'utf8');
  const back2 = await p.evaluate(async (xml) => {
    const { parseBtx } = await import('/src/btx.js');
    return (await parseBtx(xml)).tools.map((t) => [t.name, t.revuType, t.mode]);
  }, t2);
  check(back2.length > 3 && back2.every((t) => t[2] === 'drawing' && /AnnotationBRXStamp/.test(t[1])), 'stamps go as Revu stamps, placed (Drawing mode)', JSON.stringify(back2.slice(0, 3)));
  check(/<Resources>/.test(t2), 'their appearances go with them as Resources');
  await p.screenshot({ path: process.env.SHOT || '/tmp/tool-library.png' });
  await b.close();
  console.log(failed ? `${failed} failed` : 'all passed');
  process.exit(failed ? 1 : 0);
})();
