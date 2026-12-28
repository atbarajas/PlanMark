// Arrow-key nudging of selected markups, clicked through in the real app (main.js isn't covered by
// tests/index.html). Run with `python3 serve.py` going, then: node tests/ui-nudge.js
// (needs Playwright: NODE_PATH=$(npm root -g) if it's installed globally). Exits 1 on a failure.
const { chromium } = require('playwright');
const path = require('path');

const URL = 'http://127.0.0.1:8765/index.html';
const PDF = path.join(__dirname, '..', 'samples', 'sheet-links-test.pdf');
let failed = 0;
const check = (ok, name, info) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${info ? ` (${info})` : ''}`); if (!ok) failed++; };

(async () => {
  const b = await chromium.launch();
  const p = await b.newPage({ viewport: { width: 1400, height: 900 } });
  p.on('pageerror', (e) => { console.log('page error:', e.message); failed++; });
  await p.addInitScript(() => localStorage.setItem('planmark.styleBar', JSON.stringify('top')));
  await p.goto(URL);
  await p.setInputFiles('#fileInput', PDF);
  await p.waitForTimeout(3000);
  const later = p.locator('button[value=later]'); // (Recover unsaved work? from an earlier run)
  if (await later.isVisible()) { await later.click(); await p.waitForTimeout(500); }
  await p.evaluate(() => document.activeElement?.blur());
  const box = await p.locator('#viewer').boundingBox();
  const draw = async (x, y) => {
    await p.keyboard.press('r');
    await p.mouse.move(box.x + x, box.y + y); await p.mouse.down();
    await p.mouse.move(box.x + x + 120, box.y + y + 80, { steps: 5 }); await p.mouse.up();
    await p.waitForTimeout(300);
  };
  const pos = () => p.evaluate(() => [...document.querySelectorAll('g.item')].map((g) => { const r = g.getBoundingClientRect(); return [Math.round(r.x), Math.round(r.y)]; }));
  const page = () => p.evaluate(() => document.querySelector('#pgNum').value);
  const key = async (k, ms = 80) => { await p.keyboard.press(k); await p.waitForTimeout(ms); };

  // Nothing selected: → still turns the page.
  await key('ArrowRight', 600);
  check(await page() === '2', 'no selection: → turns the page');
  await key('ArrowLeft', 600);

  // Two selected: a run of nudges moves both, and one undo takes the whole run back.
  await draw(300, 200); await draw(500, 250);
  await key('v'); await key('Control+a', 200);
  const a = await pos();
  for (let i = 0; i < 5; i++) await key('ArrowRight', 30);
  await key('Shift+ArrowDown', 200);
  const m = await pos();
  check(m.every((q, i) => q[0] - a[i][0] === 5 && q[1] - a[i][1] === 10), 'several selected: 5 × → and ⇧↓ move each 5 right, 10 down', JSON.stringify([a, m]));
  check(await page() === '1', 'selected: → nudges, the page stays');
  await key('Control+z', 400);
  check(JSON.stringify(await pos()) === JSON.stringify(a), 'one undo takes the whole run back');

  // A nudge, another edit, its undo, a nudge again (inside the run's time): two steps, not one.
  await key('Escape'); await key('Control+z', 400); await key('Control+z', 400); // (the two rectangles off)
  await draw(300, 200);
  await key('v'); await p.mouse.click(box.x + 300, box.y + 240); await p.waitForTimeout(300);
  const [x0] = (await pos())[0];
  await key('ArrowRight', 50);
  await key('Control+Shift+l', 50); // lock: an undo step of its own
  await key('Control+z', 200); // …undone
  await key('ArrowRight', 100);
  const [x2] = (await pos())[0];
  await key('Control+z', 300);
  const [x3] = (await pos())[0];
  check(x2 - x0 === 2 && x3 - x0 === 1, 'an undo between nudges ends the run: the next undo takes back one nudge', `moved ${x2 - x0}, after undo ${x3 - x0}`);

  // The stitched view open, no match line picked: the arrows neither turn the page nor move the
  // markup still selected on the sheet under it.
  await key('Escape'); await key('Control+z', 400); await key('Control+z', 400); // (the rectangle off)
  p.on('dialog', (d) => d.dismiss());
  await p.getByText('Stitch', { exact: true }).last().click(); await p.waitForTimeout(600);
  const pageBox = () => p.evaluate(() => {
    const el = [...document.querySelectorAll('#viewer .page')].find((e) => { const r = e.getBoundingClientRect(); return r.width && r.top < innerHeight && r.bottom > 0; });
    const r = el.getBoundingClientRect();
    return [r.x, r.y, r.width, r.height];
  });
  const at = async (fx, fy) => { const [x, y, w, h] = await pageBox(); return [x + w * fx, y + h * fy]; };
  const dragAt = async (f1, f2) => {
    const [x1, y1] = await at(...f1); const [x2, y2] = await at(...f2);
    await p.mouse.move(x1, y1); await p.mouse.down(); await p.mouse.move(x2, y2, { steps: 6 }); await p.mouse.up(); await p.waitForTimeout(300);
  };
  const clickAt = async (fx, fy) => { const [x, y] = await at(fx, fy); await p.mouse.click(x, y); await p.waitForTimeout(200); };
  const sheet = async (r1, r2, lx) => { // a region, and a match line down its joining side
    await p.click('#stRegionTool'); await dragAt([r1, 0.05], [r2, 0.8]);
    await p.click('#stLineTool'); await clickAt(lx, 0.1); await clickAt(lx, 0.75);
  };
  await sheet(0.04, 0.7, 0.7);
  await key('Escape'); await key('PageDown', 800);
  await sheet(0.3, 0.96, 0.3); // (pairs with page 1's by itself)
  await clickAt(0.9, 0.1); await clickAt(0.9, 0.75); // a spare line (the tool is still on)…
  await p.evaluate(() => [...document.querySelectorAll('.st-row')].find((li) => !li.querySelector('.st-pair').value).querySelector('.st-del').click());
  await p.waitForTimeout(400); // …deleted (the unpaired one): no match line picked now
  await key('Escape'); await key('Home', 800);
  const [rx, ry] = await at(0.2, 0.3);
  await key('r'); await p.mouse.move(rx, ry); await p.mouse.down(); await p.mouse.move(rx + 100, ry + 60, { steps: 5 }); await p.mouse.up(); await p.waitForTimeout(300);
  await key('v'); await p.mouse.click(rx, ry + 30); await p.waitForTimeout(300);
  const before = JSON.stringify(await pos());
  await p.click('#stViewBtn'); await p.waitForTimeout(1500);
  check(await p.evaluate(() => !!document.querySelector('#stView')), 'stitched view opens');
  await key('ArrowRight', 300); await key('ArrowDown', 300); // (→ alone: ← after it would hide a page turn)
  await key('Escape', 500); // (closes the stitched view)
  check(await page() === '1', 'stitched view: ← → don\'t turn the page under it', `page ${await page()}`);
  check(JSON.stringify(await pos()) === before, 'stitched view: arrows don\'t move the markup under it', `${before} → ${JSON.stringify(await pos())}`);

  await b.close();
  console.log(failed ? `${failed} failed` : 'all passed');
  process.exit(failed ? 1 : 0);
})();
