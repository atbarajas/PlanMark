// Numbered shapes (Bluebeam Revu's sequences), clicked through in the real app: draw a rectangle,
// right-click › Add to Library › As a Numbered Tool…, give it a prefix, place it three times (A1, A2,
// A3), delete the middle one (the last closes up to A2), and change one's number in Details.
// Run with `python3 serve.py` going, then: node tests/ui-numbered-tool.js. Exits 1 on a failure.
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
  const click = async (x, y) => { await p.mouse.move(...at(x, y), { steps: 3 }); await p.waitForTimeout(80); await p.mouse.down(); await p.mouse.up(); await p.waitForTimeout(250); };
  const items = () => p.locator('g.item').count();
  const labels = () => p.evaluate(() => [...document.querySelectorAll('g.item text')].map((t) => t.textContent.trim()).filter(Boolean));
  const chest = () => p.evaluate(() => JSON.parse(localStorage.getItem('planmark.toolChest') || 'null'));

  // A rectangle.
  await p.keyboard.press('r');
  await p.mouse.move(...at(300, 200)); await p.mouse.down(); await p.mouse.move(...at(340, 240), { steps: 5 }); await p.mouse.up();
  await p.waitForTimeout(300);
  await p.keyboard.press('Escape');
  check(await items() === 1, 'a rectangle drawn', String(await items()));

  // Right-click › Add to Library › As a Numbered Tool…
  await p.mouse.click(...at(300, 220));
  await p.waitForTimeout(200);
  await p.mouse.click(...at(300, 220), { button: 'right' });
  await p.waitForTimeout(300);
  await p.locator('#ctxMenu button', { hasText: 'Add to Library' }).first().hover();
  await p.waitForTimeout(300);
  const row = p.locator('#ctxMenu button:visible, #ctxSubMenu button:visible', { hasText: 'As a Numbered Tool' });
  check(await row.count() === 1, 'Add to Library offers a numbered tool');
  await row.click();
  await p.waitForTimeout(300);
  check(await p.locator('#seqDlg').isVisible(), 'the numbering window opens');
  await p.fill('#seqName', 'Keynote');
  await p.fill('#seqPre', 'A');
  await p.locator('#seqPre').dispatchEvent('input');
  check((await p.locator('#seqShow').textContent()).startsWith('A1, A2, A3 and on'), 'it shows what the numbers will be', await p.locator('#seqShow').textContent());
  await p.screenshot({ path: process.env.SHOT_DLG || '/tmp/numbered-dialog.png' });
  await p.locator('#seqDlg button[value=ok]').click();
  await p.waitForTimeout(400);
  const tool = (await chest()).flatMap((s) => s.tools).find((t) => t.name === 'Keynote');
  check(tool && tool.mode === 'place' && tool.item.type === 'symbol' && tool.sequence?.pre === 'A', 'saved as a numbered tool: the shape and a text box for its number', JSON.stringify(tool && { mode: tool.mode, type: tool.item.type, seq: tool.sequence }));
  const tile = p.locator('.ttile', { hasText: 'Keynote' });
  check(await tile.isVisible(), 'its tile shows in the Library');
  check((await tile.locator('svg text').allTextContents()).join('') === 'A1', 'the tile shows the next number', (await tile.locator('svg text').allTextContents()).join(''));

  // Place three: A1, A2, A3.
  await tile.click();
  await p.waitForTimeout(200);
  // The first one placed, then undone: the tile goes back to A1.
  await click(420, 300);
  await p.waitForTimeout(200);
  await p.keyboard.press('Control+KeyZ');
  await p.waitForTimeout(300);
  check((await tile.locator('svg text').allTextContents()).join('') === 'A1', 'undoing the only one: the tile shows A1 again', (await tile.locator('svg text').allTextContents()).join(''));
  await tile.click();
  await p.waitForTimeout(200);
  await click(420, 300);
  await click(480, 300);
  await click(540, 300);
  await p.keyboard.press('Escape');
  await p.waitForTimeout(200);
  check(await items() === 4, 'three placed', String(await items()));
  check(JSON.stringify(await labels()) === JSON.stringify(['A1', 'A2', 'A3']), 'numbered A1, A2, A3', JSON.stringify(await labels()));
  check((await tile.locator('svg text').allTextContents()).join('') === 'A4', 'the tile now shows A4', (await tile.locator('svg text').allTextContents()).join(''));

  // Delete A2: A3 closes up to A2 (one step: one undo brings both back).
  await p.mouse.click(...at(10, 10));
  await click(480, 300);
  await p.keyboard.press('Delete');
  await p.waitForTimeout(300);
  check(JSON.stringify(await labels()) === JSON.stringify(['A1', 'A2']), 'the one after a deleted one closes up', JSON.stringify(await labels()));
  await p.waitForTimeout(200);
  check((await tile.locator('svg text').allTextContents()).join('') === 'A3', 'the tile follows: A3 next', (await tile.locator('svg text').allTextContents()).join(''));
  await p.keyboard.press('Control+KeyZ');
  await p.waitForTimeout(300);
  check(JSON.stringify(await labels()) === JSON.stringify(['A1', 'A2', 'A3']), 'one undo puts it back as it was', JSON.stringify(await labels()));
  await p.waitForTimeout(200);
  check((await tile.locator('svg text').allTextContents()).join('') === 'A4', 'and after undo, A4 again', (await tile.locator('svg text').allTextContents()).join(''));

  // Change one's number in Details.
  await p.mouse.click(...at(10, 10));
  await click(540, 300);
  await p.waitForTimeout(300);
  const n = p.locator('#pSeqN');
  check(await n.count() === 1 && await n.inputValue() === '3', 'Details shows its number', await n.count() ? await n.inputValue() : 'none');
  if (await n.count()) { await n.evaluate((el) => { el.value = '9'; el.dispatchEvent(new Event('change')); }); await p.waitForTimeout(300); }
  check(JSON.stringify(await labels()) === JSON.stringify(['A1', 'A2', 'A9']), 'typing a number changes what it says', JSON.stringify(await labels()));

  // Right-click › Renumber Sequence puts it back in order.
  await p.mouse.click(...at(540, 300), { button: 'right' });
  await p.waitForTimeout(300);
  const ren = p.locator('#ctxMenu button', { hasText: 'Renumber Sequence' });
  check(await ren.count() === 1, 'a numbered markup\'s menu has Renumber Sequence');
  if (await ren.count()) { await ren.click(); await p.waitForTimeout(300); }
  check(JSON.stringify(await labels()) === JSON.stringify(['A1', 'A2', 'A3']), 'renumbered in order', JSON.stringify(await labels()));
  await p.screenshot({ path: process.env.SHOT || '/tmp/numbered-tool.png' });
  await b.close();
  console.log(failed ? `${failed} failed` : 'all passed');
  process.exit(failed ? 1 : 0);
})();
