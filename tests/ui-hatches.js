// Hatch patterns of your own and Revu hatch sets (.bhx), clicked through in the real app: the Hatch
// patterns window (draw a tile, import a .bhx, export one), the pattern menus, and a rectangle
// given a hatch. Run with `python3 serve.py` going, then: node tests/ui-hatches.js
// (needs Playwright: NODE_PATH=$(npm root -g) if it's installed globally). Exits 1 on a failure.
// SHOTS=dir saves screenshots there.
const { chromium } = require('playwright');
const path = require('path');
const fs = require('fs');

const URL = 'http://127.0.0.1:8765/index.html';
const PDF = path.join(__dirname, '..', 'samples', 'sample-plan.pdf');
const BHX = path.join(__dirname, 'fixtures', 'test.bhx');
const SHOTS = process.env.SHOTS;
let failed = 0;
const check = (ok, name, info) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${info ? ` (${info})` : ''}`); if (!ok) failed++; };

(async () => {
  const b = await chromium.launch();
  const p = await b.newPage({ viewport: { width: 1400, height: 900 }, deviceScaleFactor: SHOTS ? 2 : 1, acceptDownloads: true });
  p.on('pageerror', (e) => { console.log('page error:', e.message); failed++; });
  const alerts = [];
  p.on('dialog', async (d) => { alerts.push(d.message()); await d.accept(); });
  await p.addInitScript(() => localStorage.setItem('planmark.styleBar', JSON.stringify('top')));
  await p.goto(URL);
  await p.setInputFiles('#fileInput', PDF);
  await p.waitForTimeout(3000);
  const later = p.locator('button[value=later]');
  if (await later.isVisible().catch(() => false)) { await later.click(); await p.waitForTimeout(500); }
  await p.evaluate(() => document.activeElement?.blur());
  const vb = await p.locator('#viewer').boundingBox();
  // A rectangle, selected.
  await p.keyboard.press('r');
  await p.mouse.move(vb.x + 300, vb.y + 200); await p.mouse.down();
  await p.mouse.move(vb.x + 460, vb.y + 300, { steps: 5 }); await p.mouse.up();
  await p.waitForTimeout(300);
  await p.keyboard.press('v');
  await p.mouse.click(vb.x + 300, vb.y + 250); await p.waitForTimeout(400);

  const menu = await p.$$eval('#sPattern option', (os) => os.map((o) => o.value));
  check(menu.includes('diag') && menu.at(-1) === 'edit', 'the pattern menu ends with Edit hatch patterns…', menu.join(','));

  // The window, from the pattern menu.
  await p.$eval('#sPattern', (s) => { s.value = 'edit'; s.dispatchEvent(new Event('change')); });
  await p.waitForTimeout(300);
  check(await p.evaluate(() => document.querySelector('#htDlg').open), 'Edit hatch patterns… opens the window');
  check(await p.$eval('#sPattern', (s) => s.value) === 'solid', 'the menu goes back to what the markup has');
  check(await p.$eval('#htName', (e) => e.disabled) && !(await p.locator('#htNote').isHidden()), 'a built-in hatch can\'t be changed (copy it)');

  // New: one line across; draw a second line and a big dot in the tile.
  await p.click('#htNew');
  await p.waitForTimeout(200);
  await p.fill('#htName', 'Pavers');
  await p.$eval('#htName', (e) => e.dispatchEvent(new Event('change')));
  const tile = await p.locator('#htTile svg').boundingBox();
  // (an 8 × 8 grid: a vertical line from the bottom to the middle, at a quarter across)
  await p.mouse.move(tile.x + tile.width * 0.25 + 2, tile.y + tile.height - 2); await p.mouse.down();
  await p.mouse.move(tile.x + tile.width * 0.25 - 1, tile.y + tile.height * 0.5 + 3, { steps: 6 }); await p.mouse.up();
  await p.waitForTimeout(200);
  await p.check('#htTools input[value=large]');
  await p.mouse.click(tile.x + tile.width * 0.75 + 3, tile.y + tile.height * 0.25 - 2);
  await p.waitForTimeout(200);
  let mine = await p.evaluate(() => JSON.parse(localStorage.getItem('planmark.hatches') || '[]'));
  const pav = mine.find((h) => h.name === 'Pavers');
  check(pav && pav.elements.length === 3, 'a new hatch, with what was drawn in its tile', JSON.stringify(pav?.elements));
  check(pav?.elements[1]?.type === 'line' && pav.elements[1].x1 === 0.25 && pav.elements[1].x2 === 0.25 && pav.elements[1].y1 === 0 && pav.elements[1].y2 === 0.5, 'the line snaps to the grid', JSON.stringify(pav?.elements[1]));
  check(pav?.elements[2]?.type === 'dot' && pav.elements[2].size === 'large' && pav.elements[2].x === 0.75 && pav.elements[2].y === 0.75, 'a big dot, snapped', JSON.stringify(pav?.elements[2]));
  // Erase takes out the piece clicked.
  await p.check('#htTools input[value=erase]');
  await p.mouse.click(tile.x + tile.width * 0.75, tile.y + tile.height * 0.25);
  await p.waitForTimeout(200);
  mine = await p.evaluate(() => JSON.parse(localStorage.getItem('planmark.hatches') || '[]'));
  check(mine.find((h) => h.name === 'Pavers')?.elements.length === 2, 'Erase takes the dot out');
  await p.fill('#htSize', '24'); await p.$eval('#htSize', (e) => e.dispatchEvent(new Event('change')));
  await p.fill('#htTall', '50'); await p.$eval('#htTall', (e) => e.dispatchEvent(new Event('change')));
  mine = await p.evaluate(() => JSON.parse(localStorage.getItem('planmark.hatches') || '[]'));
  const pv = mine.find((h) => h.name === 'Pavers');
  check(pv.size * pv.scaleX === 24 && pv.size * pv.scaleY === 12, 'tile size and height', JSON.stringify([pv.size, pv.scaleX, pv.scaleY]));

  // A Revu hatch set, twice (the second time adds nothing).
  await p.setInputFiles('#bhxInput', BHX);
  await p.waitForFunction(() => JSON.parse(localStorage.getItem('planmark.hatches') || '[]').length >= 3, null, { timeout: 5000 });
  mine = await p.evaluate(() => JSON.parse(localStorage.getItem('planmark.hatches')));
  check(mine.some((h) => h.name === 'Test brick' && h.elements.length === 4) && mine.some((h) => h.name === 'Test gravel' && h.size === 36), 'the .bhx hatches come in', JSON.stringify(mine.map((h) => h.name)));
  check(/“PlanMark test hatches”: 2 hatches added/.test(alerts.at(-1) || ''), 'the summary says what came in', alerts.at(-1));
  await p.setInputFiles('#bhxInput', BHX);
  await p.waitForTimeout(500);
  check((await p.evaluate(() => JSON.parse(localStorage.getItem('planmark.hatches')).length)) === mine.length && /already here/.test(alerts.at(-1) || ''), 'importing it twice adds nothing', alerts.at(-1));
  const brick = mine.find((h) => h.name === 'Test brick');
  await p.click(`#htList .ltrow[data-ht="${brick.id}"]`);
  await p.waitForTimeout(200);
  if (SHOTS) await p.locator('#htDlg').screenshot({ path: path.join(SHOTS, 'Hatch patterns window.png') });

  // Export .bhx: a Revu hatch set with all of yours.
  const [dl] = await Promise.all([p.waitForEvent('download', { timeout: 5000 }), p.click('#htExport')]);
  const text = fs.readFileSync(await dl.path(), 'utf8');
  check(dl.suggestedFilename() === 'PlanMark hatches.bhx' && /<BluebeamRevuHatchSet Version="1">/.test(text) && (text.match(/<Hatch Name=/g) || []).length === 3, 'Export .bhx writes a Revu hatch set', dl.suggestedFilename());

  // Use this hatch: on the selected rectangle.
  await p.click('#htDlg button[value=use]');
  await p.waitForTimeout(500);
  const it = await p.evaluate(() => { const g = document.querySelector('g.item'); return { paths: g ? g.querySelectorAll('path, line').length : 0 }; });
  const item = await p.evaluate(() => (window.__pmState || null));
  const saved = await p.evaluate(() => JSON.parse(localStorage.getItem('planmark.toolStyles') || '{}').rect || {});
  check(await p.$eval('#sPattern', (s) => s.value) === `h:${brick.id}`, 'the style bar shows the hatch', await p.$eval('#sPattern', (s) => s.value));
  check(saved.fillPattern === `h:${brick.id}` && saved.hatchSpec?.name === 'Test brick', 'the rectangle tool keeps it for the next ones');
  const hatchLines = await p.evaluate(() => {
    const g = document.querySelector('g.item');
    return g ? [...g.querySelectorAll('path')].reduce((n, e) => n + ((e.getAttribute('d') || '').match(/M/g) || []).length, 0) : 0;
  });
  check(hatchLines > 20, 'the rectangle is drawn hatched', hatchLines);
  const opts = await p.$$eval('#sPattern optgroup', (gs) => gs.map((g) => g.label));
  check(opts.includes('Mine'), 'yours are in the pattern menu under Mine', opts.join(','));
  // Details' Fill has the same menu.
  const det = await p.evaluate(() => { const s = document.querySelector('#apFPat'); return s ? s.value : null; });
  check(det === `h:${brick.id}`, 'Details › Fill › Pattern shows it too', det);
  // Back to solid from the menu.
  await p.$eval('#sPattern', (s) => { s.value = 'solid'; s.dispatchEvent(new Event('change')); });
  await p.waitForTimeout(300);
  const after = await p.evaluate(() => { const g = document.querySelector('g.item'); return g ? [...g.querySelectorAll('path')].reduce((n, e) => n + ((e.getAttribute('d') || '').match(/M/g) || []).length, 0) : 0; });
  check(after < 6, 'Solid takes the hatch off', after);
  // A hatch from the menu straight away.
  await p.$eval('#sPattern', (s, v) => { s.value = v; s.dispatchEvent(new Event('change')); }, `h:${mine.find((h) => h.name === 'Test gravel').id}`);
  await p.waitForTimeout(300);
  const dots = await p.evaluate(() => [...document.querySelectorAll('g.item path')].filter((e) => e.getAttribute('stroke-linecap') === 'round').length);
  check(dots >= 1, 'a dot hatch picked from the menu', dots);
  if (SHOTS) {
    await p.$eval('#sPattern', (s, v) => { s.value = v; s.dispatchEvent(new Event('change')); }, `h:${brick.id}`);
    await p.waitForTimeout(300);
    await p.keyboard.press('Escape');
    await p.waitForTimeout(200);
    await p.screenshot({ path: path.join(SHOTS, 'Rectangle with an imported hatch.png'), clip: { x: vb.x + 250, y: vb.y + 150, width: 280, height: 200 } });
  }
  void it; void item;
  await b.close();
  process.exit(failed ? 1 : 0);
})();
