// Symbols of your own, clicked through in the real app: draw a polyline and a rectangle, select both,
// right-click › Add to Library as One Symbol…, then place it from the Library, explode it back
// into its markups, and switch a saved tool between placing a copy and drawing (right-click the tool).
// Run with `python3 serve.py` going, then: node tests/ui-own-symbol.js. Exits 1 on a failure.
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

  // A polyline (a cap) and a rectangle next to it.
  await p.keyboard.press('Shift+KeyN');
  await click(300, 200); await click(360, 200); await click(360, 240);
  await p.keyboard.press('Enter');
  await p.waitForTimeout(300);
  await p.keyboard.press('r');
  await p.mouse.move(...at(380, 190)); await p.mouse.down(); await p.mouse.move(...at(410, 250), { steps: 5 }); await p.mouse.up();
  await p.waitForTimeout(300);
  await p.keyboard.press('Escape');
  check(await items() === 2, 'two markups drawn', String(await items()));

  // Select both, right-click one, Add to Library as One Symbol…
  await p.evaluate(() => window.planmarkHost.command('selectAll'));
  await p.waitForTimeout(200);
  await p.mouse.click(...at(330, 200), { button: 'right' });
  await p.waitForTimeout(300);
  await p.locator('#ctxMenu button', { hasText: 'Add to Library' }).first().hover();
  await p.waitForTimeout(300);
  const row = p.locator('#ctxMenu button:visible, #ctxSubMenu button:visible', { hasText: 'As One Symbol' });
  check(await row.count() === 1, 'the right-click menu offers one symbol for several markups');
  await row.click();
  await p.waitForTimeout(300);
  check(await p.locator('#toolDlg').isVisible(), 'the Add to Library window opens');
  check(await p.locator('#toolModeRow').isHidden(), 'no Place/Draw choice for a symbol (it\'s placed)');
  check(/2 selected markups become one symbol/.test(await p.locator('#toolSymNote').textContent()), 'says the markups become one symbol', await p.locator('#toolSymNote').textContent());
  await p.fill('#toolName', 'Line cap');
  await p.locator('#toolDlg button[value=ok]').click();
  await p.waitForTimeout(500);
  let c = await chest();
  const tool = c.flatMap((s) => s.tools).find((t) => t.name === 'Line cap');
  check(tool && tool.mode === 'place' && tool.item.type === 'symbol' && tool.item.parts.length === 2, 'saved as one symbol tool, placed with a click', JSON.stringify(tool && { mode: tool.mode, type: tool.item.type, parts: tool.item.parts?.length }));
  check(await items() === 1, 'the two markups on the page became one symbol', String(await items()));
  const tile = p.locator('.ttile', { hasText: 'Line cap' });
  check(await tile.isVisible(), 'its tile shows in the Library');

  // Place it from the Library, twice.
  await tile.click();
  await p.waitForTimeout(200);
  await click(500, 400);
  await click(560, 450);
  await p.keyboard.press('Escape');
  await p.waitForTimeout(200);
  check(await items() === 3, 'placed with a click (one markup each time)', String(await items()));

  // Explode the first one back into its markups (right-click › Explode into Markups).
  await p.mouse.click(...at(10, 10));
  await p.mouse.click(...at(360, 220));
  await p.waitForTimeout(200);
  await p.mouse.click(...at(360, 220), { button: 'right' });
  await p.waitForTimeout(300);
  const ex = p.locator('#ctxMenu button', { hasText: 'Explode into Markups' });
  check(await ex.count() === 1, 'a symbol of your own can be exploded from the right-click menu');
  if (await ex.count()) { await ex.click(); await p.waitForTimeout(300); }
  check(await items() === 4, 'back into its two markups', String(await items()));
  await p.keyboard.press('Control+KeyZ');
  await p.waitForTimeout(300);
  check(await items() === 3, 'undo puts the symbol back', String(await items()));

  // Right-click a saved tool: switch a one-markup tool between Place and Draw.
  await p.mouse.click(...at(10, 10));
  await p.keyboard.press('Escape');
  await p.keyboard.press('Shift+KeyN');
  await click(300, 500); await click(340, 520);
  await p.keyboard.press('Enter');
  await p.waitForTimeout(300);
  await p.keyboard.press('Escape');
  await p.mouse.click(...at(320, 510), { button: 'right' });
  await p.waitForTimeout(300);
  await p.locator('#ctxMenu button', { hasText: 'Add to Library' }).first().hover();
  await p.waitForTimeout(300);
  await p.locator('#ctxMenu button:visible, #ctxSubMenu button:visible', { hasText: 'Name It and Choose' }).click();
  await p.waitForTimeout(300);
  check(await p.locator('#toolMode').inputValue() === 'place', 'a shape saves as click-to-place by default');
  await p.fill('#toolName', 'Cap 2');
  await p.locator('#toolDlg button[value=ok]').click();
  await p.waitForTimeout(400);
  const tile2 = p.locator('.ttile', { hasText: 'Cap 2' });
  await tile2.click({ button: 'right' });
  await p.waitForTimeout(300);
  const drawRow = p.locator('#ctxMenu button', { hasText: 'Drawing Tool with This Style' });
  check(await drawRow.count() === 1, 'right-click a tool: Place or Draw');
  await drawRow.click();
  await p.waitForTimeout(300);
  c = await chest();
  check(c.flatMap((s) => s.tools).find((t) => t.name === 'Cap 2')?.mode === 'draw', 'switched to a drawing tool');
  check(await p.locator('.ttile', { hasText: 'Cap 2' }).locator('.tmode').count() === 1, 'its tile shows the drawing-tool pencil');
  await p.locator('.ttile', { hasText: 'Cap 2' }).click({ button: 'right' });
  await p.waitForTimeout(300);
  await p.locator('#ctxMenu button', { hasText: 'Click to Place a Copy' }).click();
  await p.waitForTimeout(300);
  c = await chest();
  check(c.flatMap((s) => s.tools).find((t) => t.name === 'Cap 2')?.mode === 'place', 'and back to placing a copy');
  await p.locator('.ttile', { hasText: 'Line cap' }).click({ button: 'right' });
  await p.waitForTimeout(300);
  check(await p.locator('#ctxMenu button', { hasText: 'Drawing Tool' }).count() === 0, 'a symbol has no drawing-tool choice (it\'s always placed)');
  await p.keyboard.press('Escape');
  // A symbol and a polyline exploded together: both are taken apart, in one step.
  await p.keyboard.press('Escape');
  await p.mouse.click(...at(10, 10));
  await p.keyboard.press('Shift+KeyN');
  await click(500, 540); await click(540, 540); await click(540, 580);
  await p.keyboard.press('Enter');
  await p.waitForTimeout(300);
  await p.keyboard.press('Escape');
  const before = await items();
  await p.evaluate(() => window.planmarkHost.command('selectAll'));
  await p.waitForTimeout(200);
  await p.mouse.click(...at(360, 220), { button: 'right' });
  await p.waitForTimeout(300);
  await p.locator('#ctxMenu button', { hasText: 'Explode into Markups' }).click();
  await p.waitForTimeout(300);
  // 3 symbols of 2 parts and a 3-point polyline of 2 sides: 4 markups become 8 (the 2-point one stays)
  check(await items() === before + 3 + 1, 'symbols and a polyline exploded together', `${before} → ${await items()}: ${await p.evaluate(() => document.querySelector('#hint').textContent)}`);
  await p.keyboard.press('Control+KeyZ');
  await p.waitForTimeout(300);
  check(await items() === before, 'one undo puts them all back', String(await items()));
  await p.screenshot({ path: process.env.SHOT || '/tmp/own-symbol.png' });
  await b.close();
  console.log(failed ? `${failed} failed` : 'all passed');
  process.exit(failed ? 1 : 0);
})();
