// Copy with Base Point, pasting at a clicked point (in the same PDF, another PDF, another window), and
// Scale about a base point (typed factor, or by reference), clicked through in the real app.
// Run with `python3 serve.py` going, then: node tests/ui-copy-base.js
// (needs Playwright: NODE_PATH=$(npm root -g) if it's installed globally). Exits 1 on a failure.
const { chromium } = require('playwright');
const path = require('path');

const URL = 'http://127.0.0.1:8765/index.html';
const PDF = path.join(__dirname, '..', 'samples', 'sample-plan.pdf');
const PDF2 = path.join(__dirname, '..', 'samples', 'sheet-links-test.pdf');
const PDF3 = path.join(__dirname, 'fixtures', 'rotated-plan.pdf'); // sample-plan.pdf turned 90° (/Rotate 90)
let failed = 0;
const check = (ok, name, info) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${info ? ` (${info})` : ''}`); if (!ok) failed++; };
const near = (a, b, tol = 4) => Math.abs(a - b) <= tol;

async function openApp(ctx, file) {
  const p = await ctx.newPage();
  p.on('pageerror', (e) => { console.log('page error:', e.message); failed++; });
  await p.goto(URL);
  await p.setInputFiles('#fileInput', file);
  await p.waitForTimeout(3000);
  const later = p.locator('button[value=later]'); // (Recover unsaved work? from an earlier run)
  if (await later.isVisible()) { await later.click(); await p.waitForTimeout(500); }
  await p.evaluate(() => document.activeElement?.blur());
  return p;
}
// The markups' outlines on screen (not their handles), relative to the viewer.
const boxes = (p) => p.evaluate(() => {
  const v = document.querySelector('#viewer').getBoundingClientRect();
  return [...document.querySelectorAll('g.item')].map((g) => { const r = (g.querySelector('path') || g).getBoundingClientRect(); return [r.x - v.x, r.y - v.y, r.width, r.height]; });
});
const hint = (p) => p.evaluate(() => document.querySelector('#hint').textContent);
// Gives the open document's page 1 a scale, as the AI tools do.
const setScale = (p, scale) => p.evaluate((sc) => window.planmarkMCP.handle(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'set_scale', arguments: { page: 1, scale: sc } } })), scale);

(async () => {
  const b = await chromium.launch();
  const ctx = await b.newContext({ viewport: { width: 1400, height: 900 } });
  await ctx.addInitScript(() => {
    if (sessionStorage.getItem('pmInit')) return;
    sessionStorage.setItem('pmInit', '1');
    localStorage.setItem('planmark.styleBar', JSON.stringify('top'));
    localStorage.setItem('planmark.snap', JSON.stringify(false));
    localStorage.setItem('planmark.snapMarkups', JSON.stringify(true));
    localStorage.setItem('planmark.snapTrack', JSON.stringify(false));
    localStorage.setItem('planmark.snapPolar', JSON.stringify(0));
  });
  const p = await openApp(ctx, PDF);
  const box = await p.locator('#viewer').boundingBox();
  const at = (x, y) => [box.x + x, box.y + y];
  const click = async (pg, x, y, free = false) => {
    await pg.mouse.move(...at(x - 8, y - 8));
    await pg.mouse.move(...at(x, y), { steps: 4 });
    await pg.waitForTimeout(120);
    if (free) await pg.keyboard.down('Control');
    await pg.mouse.down();
    await pg.mouse.up();
    if (free) await pg.keyboard.up('Control');
    await pg.waitForTimeout(250);
  };
  // A rectangle markup, placed freely.
  await p.keyboard.press('r');
  await p.mouse.move(...at(300, 200));
  await p.keyboard.down('Control');
  await p.mouse.down();
  await p.mouse.move(...at(460, 300), { steps: 6 });
  await p.mouse.up();
  await p.keyboard.up('Control');
  await p.waitForTimeout(300);
  await p.keyboard.press('Escape');
  await click(p, 380, 200, true); // select it (its top side)
  const [r0] = await boxes(p);
  check(!!r0, 'a rectangle to copy', JSON.stringify(r0));

  await setScale(p, '1" = 20\'');
  await click(p, 380, 200, true); // (selected again)
  // Copy with Base Point (Ctrl+Alt+C), base snapped to its top-left corner.
  await p.keyboard.press('Control+Alt+KeyC');
  await p.waitForTimeout(200);
  check(/base point/i.test(await hint(p)), 'asks for the base point', await hint(p));
  await click(p, 303, 203); // near the corner: snaps onto it
  const shared = await p.evaluate(() => JSON.parse(localStorage.getItem('planmark.baseClip') || 'null'));
  check(shared?.clip?.base && shared.clip.items.length === 1, 'the copy keeps its base point', JSON.stringify(shared?.clip?.base));
  check(/Copied 1 markup with a base point/.test(await hint(p)), 'says it was copied', await hint(p));

  // Paste (Ctrl+V): the copy follows the pointer; a click puts the base point there.
  await p.keyboard.press('Escape');
  await p.mouse.move(...at(560, 420));
  await p.keyboard.press('Control+KeyV');
  await p.waitForTimeout(200);
  check(/click where the base point goes/.test(await hint(p)), 'Paste asks where the base point goes', await hint(p));
  await click(p, 520, 430, true);
  let bx = await boxes(p);
  check(bx.length === 2, 'pasted a copy', String(bx.length));
  const pasted = bx[1];
  // Its top-left corner (where the base point was) is where we clicked; same size.
  check(near(pasted[0] - 520, r0[0] - 300, 6) && near(pasted[1] - 430, r0[1] - 200, 6), 'the base point went where clicked', JSON.stringify(pasted));
  check(near(pasted[2], r0[2], 2) && near(pasted[3], r0[3], 2), 'same size on the sheet', JSON.stringify([pasted[2], pasted[3]]));

  // Paste at a scale: type 2 while pasting.
  await p.mouse.move(...at(200, 500));
  await p.keyboard.press('Control+KeyV');
  await p.waitForTimeout(200);
  await p.keyboard.press('2');
  await p.waitForTimeout(300);
  await p.keyboard.press('Enter');
  await p.waitForTimeout(300);
  check(/×2/.test(await hint(p)), 'typing a factor while pasting sets the scale', await hint(p));
  await click(p, 150, 480, true);
  bx = await boxes(p);
  const big = bx[bx.length - 1];
  check(bx.length === 3 && near(big[2], r0[2] * 2, 4) && near(big[3], r0[3] * 2, 4), 'pasted twice the size', JSON.stringify(big));

  // Scale about a base point: base, then a typed factor.
  await p.keyboard.press('Escape');
  await click(p, 380, 200); // the first rectangle
  await p.evaluate(() => window.planmarkHost.command('tool:act:modify:cadscalef'));
  await p.waitForTimeout(300);
  check(/base point/.test(await hint(p)), 'Scale asks for the base point first', await hint(p));
  await click(p, 300, 200); // its top-left corner stays put
  check(/type a scale factor/.test(await hint(p)), 'then a factor or a reference point', await hint(p));
  await p.keyboard.press('5');
  await p.waitForTimeout(300);
  await p.locator('#cadValue').fill('0.5');
  await p.keyboard.press('Enter');
  await p.waitForTimeout(400);
  bx = await boxes(p);
  const half = bx[0];
  check(near(half[2], r0[2] / 2, 3) && near(half[0], r0[0], 3) && near(half[1], r0[1], 3), 'scaled ×0.5 about the corner', JSON.stringify(half));
  // By reference: base at the corner, reference at the far corner, then twice as far.
  await p.evaluate(() => window.planmarkHost.command('tool:act:modify:cadscalef'));
  await p.waitForTimeout(300);
  await click(p, 300, 200);
  await click(p, 300 + half[2], 200 + half[3]);
  await click(p, 300 + half[2] * 2, 200 + half[3] * 2, true);
  bx = await boxes(p);
  check(near(bx[0][2], r0[2], 4) && near(bx[0][0], r0[0], 3), 'scaled by reference back to its size', JSON.stringify(bx[0]));

  // Typed Scale with Keep the originals: a scaled copy, the original stays.
  await click(p, 380, 200);
  const before = (await boxes(p)).length;
  await p.evaluate(() => window.planmarkHost.command('tool:act:modify:cadscalef'));
  await p.waitForTimeout(300);
  await click(p, 300, 200);
  await p.keyboard.press('3');
  await p.waitForTimeout(300);
  await p.locator('#cadCheck').check();
  await p.locator('#cadValue').press('Enter');
  await p.waitForTimeout(400);
  bx = await boxes(p);
  check(bx.length === before + 1 && near(bx[0][2], r0[2], 3) && near(bx[bx.length - 1][2], r0[2] * 3, 4), 'Keep the originals scales a copy', JSON.stringify(bx[bx.length - 1]));
  await p.keyboard.press('Control+KeyZ');
  await p.waitForTimeout(300);
  check((await boxes(p)).length === before, 'undo takes the scaled copy away', String((await boxes(p)).length));
  // A factor that can't be read is refused (nothing changes).
  p.once('dialog', (d) => d.dismiss());
  await click(p, 380, 200);
  await p.evaluate(() => window.planmarkHost.command('tool:act:modify:cadscalef'));
  await p.waitForTimeout(300);
  await click(p, 300, 200);
  await p.keyboard.press('1');
  await p.waitForTimeout(300);
  await p.locator('#cadValue').fill('1/0');
  await p.keyboard.press('Enter');
  await p.waitForTimeout(400);
  check(near((await boxes(p))[0][2], r0[2], 2), '1/0 is refused', JSON.stringify((await boxes(p))[0]));
  await p.keyboard.press('Escape');
  // By reference with a typed new length: base and reference so far apart (at 1" = 20'), twice that typed.
  await click(p, 380, 200);
  await p.evaluate(() => window.planmarkHost.command('tool:act:modify:cadscalef'));
  await p.waitForTimeout(300);
  await click(p, 300, 200);
  await click(p, 300 + r0[2] / 2, 200);
  await p.keyboard.press('4');
  await p.waitForTimeout(300);
  check(/New length/.test(await p.locator('#cadLabel').textContent()), 'after a reference point, typing asks for the new length');
  const refHint = await p.locator('#cadHint').textContent();
  const [, now, unit] = /is ([\d.]+)(['"])/.exec(refHint) || [];
  await p.locator('#cadValue').fill(`${+now * 2}${unit}`);
  await p.keyboard.press('Enter');
  await p.waitForTimeout(400);
  check(near((await boxes(p))[0][2], r0[2] * 2, 4), 'typed new length doubles it', `${refHint} → ${JSON.stringify((await boxes(p))[0])}`);
  await p.keyboard.press('Control+KeyZ');
  await p.waitForTimeout(300);

  // Into another PDF in another window (they share the copy through local storage).
  const p2 = await openApp(ctx, PDF2);
  await p2.mouse.move(...at(400, 300));
  await p2.keyboard.press('Control+KeyV');
  await p2.waitForTimeout(300);
  check(/click where the base point goes/.test(await hint(p2)), 'another window pastes the base-point copy', await hint(p2));
  await click(p2, 400, 300, true);
  const bx2 = await boxes(p2);
  check(bx2.length === 1 && near(bx2[0][0], 400, 3) && near(bx2[0][1], 300, 3), 'its base point lands where clicked in the other PDF', JSON.stringify(bx2[0]));
  await p2.screenshot({ path: '/tmp/copybase-window2.png' });

  // At the same real-world size: this sheet is 1" = 40', it was copied at 1" = 20': S halves it.
  await setScale(p2, '1" = 40\'');
  await p2.keyboard.press('Escape');
  await p2.mouse.move(...at(150, 150));
  await p2.keyboard.press('Control+KeyV');
  await p2.mouse.move(...at(160, 160), { steps: 3 });
  await p2.waitForTimeout(200);
  check(/S for the same real-world size/.test(await hint(p2)), 'different scales: S is offered', await hint(p2));
  await p2.keyboard.press('s');
  await p2.waitForTimeout(200);
  check(/comes in the same real-world size/.test(await hint(p2)), 'S switches to real-world size', await hint(p2));
  await click(p2, 160, 160, true);
  const halves = await boxes(p2);
  const h = halves[halves.length - 1];
  check(near(h[2], bx2[0][2] / 2, 2) && near(h[3], bx2[0][3] / 2, 2), 'real-world size at twice the scale is half the size on the sheet', JSON.stringify(h));
  check(/at the same real-world size/.test(await hint(p2)), 'says it kept the real-world size', await hint(p2));

  // Right-click › Paste in the other window: the same as Ctrl+V.
  await p2.keyboard.press('Escape');
  await click(p2, 400 + 20, 300, true); // select the pasted one
  await p2.mouse.click(...at(400 + 20, 300), { button: 'right' });
  await p2.waitForTimeout(300);
  await p2.locator('#ctxMenu [data-act="paste"]').click();
  await p2.waitForTimeout(300);
  check(/click where the base point goes/.test(await hint(p2)), 'right-click Paste picks the point too', await hint(p2));
  await p2.keyboard.press('Escape');

  // A shared copy over an hour old isn't taken by a window that has nothing of its own.
  await p.evaluate(() => { const d = JSON.parse(localStorage.getItem('planmark.baseClip')); d.at -= 2 * 3600 * 1000; localStorage.setItem('planmark.baseClip', JSON.stringify(d)); });
  const p4 = await openApp(ctx, PDF2);
  await p4.mouse.move(...at(400, 300));
  await p4.keyboard.press('Control+KeyV');
  await p4.waitForTimeout(300);
  check(!/base point/.test(await hint(p4)) && (await boxes(p4)).length === 0, 'an old shared copy is not pasted', await hint(p4));
  // Nor one with a time that isn't a number.
  await p.evaluate(() => { const d = JSON.parse(localStorage.getItem('planmark.baseClip')); d.bak = d.at; d.at = 'bad'; localStorage.setItem('planmark.baseClip', JSON.stringify(d)); });
  await p4.keyboard.press('Escape');
  await p4.keyboard.press('Control+KeyV');
  await p4.waitForTimeout(300);
  check(!/base point/.test(await hint(p4)), 'a shared copy with a bad time is not pasted', await hint(p4));
  await p.evaluate(() => { const d = JSON.parse(localStorage.getItem('planmark.baseClip')); d.at = d.bak; localStorage.setItem('planmark.baseClip', JSON.stringify(d)); });
  await p.evaluate(() => { const d = JSON.parse(localStorage.getItem('planmark.baseClip')); d.at += 2 * 3600 * 1000; localStorage.setItem('planmark.baseClip', JSON.stringify(d)); });

  // Onto a sheet turned 90°: it looks the same on screen (wide stays wide), base point where clicked.
  const p3 = await openApp(ctx, PDF3);
  await p3.mouse.move(...at(300, 300));
  await p3.keyboard.press('Control+KeyV');
  await p3.waitForTimeout(300);
  await p3.mouse.move(...at(305, 305), { steps: 3 });
  await p3.waitForTimeout(200);
  check(/can't be kept here: this spot has no scale/.test(await hint(p3)), 'no scale here: real-world size isn\'t offered', await hint(p3));
  await p3.keyboard.press('s');
  await click(p3, 300, 300, true);
  const [t] = await boxes(p3);
  check(t && t[2] > t[3] * 1.4 && near(t[0], 300, 3) && near(t[1], 300, 3), 'on a turned sheet it is turned with it', JSON.stringify(t));
  await p3.screenshot({ path: '/tmp/copybase-rotated.png' });
  await p.screenshot({ path: '/tmp/copybase-window1.png' });
  await b.close();
  console.log(failed ? `${failed} failed` : 'all passed');
  process.exit(failed ? 1 : 0);
})();
