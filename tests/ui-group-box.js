// A group picked whole shows one box with one set of grips (as RedColumn and Bluebeam do), not a box
// per markup: drag a corner to resize the whole group, a side to stretch it, the knob to turn it.
// Run with `python3 serve.py` going, then: node tests/ui-group-box.js. Exits 1 on a failure.
const { chromium } = require('playwright');
const path = require('path');

const URL = 'http://127.0.0.1:8765/index.html';
const PDF = path.join(__dirname, '..', 'samples', 'sample-plan.pdf');
let failed = 0;
const check = (ok, name, info) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${info ? ` (${info})` : ''}`); if (!ok) failed++; };
const near = (a, b, t = 3) => Math.abs(a - b) <= t;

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
  const vb = await p.locator('#viewer').boundingBox();
  const at = (x, y) => [vb.x + x, vb.y + y];
  const dragTo = async (from, to) => { await p.mouse.move(...from); await p.mouse.down(); await p.mouse.move(...to, { steps: 8 }); await p.mouse.up(); await p.waitForTimeout(300); };
  // Each markup's box on screen (its drawn shapes, not the hit areas or grips).
  const boxes = () => p.$$eval('.overlay g.item', (gs) => gs.map((g) => { const r = g.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; }));
  const outline = () => p.$eval('.overlay .sel-outline.group.one', (el) => { const r = el.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; }).catch(() => null);

  // Two rectangles, side by side.
  await p.keyboard.press('r');
  await dragTo(at(300, 200), at(360, 260));
  await p.keyboard.press('r');
  await dragTo(at(400, 220), at(440, 280));
  await p.keyboard.press('Escape');
  await p.waitForTimeout(200);
  check((await boxes()).length === 2, 'two rectangles drawn', String((await boxes()).length));

  // Ungrouped, both selected: an outline each, no grips.
  await p.evaluate(() => window.planmarkHost.command('selectAll'));
  await p.waitForTimeout(200);
  check(await p.locator('.overlay .sel-outline.multi').count() === 2, 'not grouped: an outline round each markup');
  check(await p.locator('.overlay [data-handle^="grp:"]').count() === 0, 'not grouped: no group grips');

  // Group them: one box, 4 corners + 4 sides + the knob.
  await p.evaluate(() => window.planmarkHost.command('group'));
  await p.waitForTimeout(300);
  check(await p.locator('.overlay .sel-outline.multi').count() === 0, 'grouped: no outline per markup');
  check(await p.locator('.overlay .sel-outline.group.one').count() === 1, 'grouped: one box round the whole group');
  check(await p.locator('.overlay [data-handle^="grp:c:"]').count() === 4, 'four corner grips');
  check(await p.locator('.overlay [data-handle^="grp:x:"], .overlay [data-handle^="grp:y:"]').count() === 4, 'four side grips');
  check(await p.locator('.overlay [data-handle="grp:rot"]').count() === 1, 'one turn knob');

  // Clicking one markup selects the group, box and all.
  await p.mouse.click(...at(10, 10));
  await p.waitForTimeout(200);
  await p.mouse.click(...at(300, 230));
  await p.waitForTimeout(300);
  check(await p.locator('.overlay .sel-outline.group.one').count() === 1, 'clicking one of them selects the group with its one box');

  // Corner: resize the whole group evenly, about the opposite corner.
  const before = await boxes();
  const o0 = await outline();
  const grip = async (name) => { const r = await p.locator(`.overlay [data-handle="grp:${name}"]`).boundingBox(); return [r.x + r.width / 2, r.y + r.height / 2]; };
  // The bottom-right grip on screen (the page isn't turned: y side 0 is the bottom).
  const br = await grip('c:1:0');
  check(near(br[0], o0.x + o0.w, 6) && near(br[1], o0.y + o0.h, 6), 'that corner grip sits on the box\'s bottom right', JSON.stringify({ br, o0 }));
  await dragTo(br, [br[0] + (o0.w - 8), br[1] + (o0.h - 8)]); // about twice the size
  const after = await boxes();
  const kx = (after[0].w) / before[0].w;
  check(kx > 1.7 && kx < 2.3, 'the first rectangle grew about 2×', kx.toFixed(2));
  check(near(after[1].w / before[1].w, kx, 0.08) && near(after[1].h / before[1].h, kx, 0.08), 'the second one grew the same', `${(after[1].w / before[1].w).toFixed(2)}`);
  check(near(after[0].x, before[0].x, 2) && near(after[0].y, before[0].y, 2), 'the opposite (top-left) corner stayed put');
  const gap0 = before[1].x - (before[0].x + before[0].w);
  const gap1 = after[1].x - (after[0].x + after[0].w);
  check(near(gap1 / gap0, kx, 0.15), 'the space between them grew with it (scaled as one)', `${gap0.toFixed(1)} → ${gap1.toFixed(1)}`);
  check(await p.locator('.overlay .sel-outline.group.one').count() === 1, 'still selected as one group after');

  // Undo puts it back in one step.
  await p.keyboard.press(process.platform === 'darwin' ? 'Meta+z' : 'Control+z');
  await p.waitForTimeout(300);
  const undone = await boxes();
  check(near(undone[0].w, before[0].w, 1.5) && near(undone[1].x, before[1].x, 1.5), 'undo puts the whole group back');
  // Ctrl+Z may lose the selection: pick the group again.
  await p.mouse.click(...at(300, 230));
  await p.waitForTimeout(300);

  // Side: stretch it one way (wider, same height).
  const o1 = await outline();
  const r = await grip('x:1');
  await dragTo(r, [r[0] + o1.w / 2, r[1]]);
  const st = await boxes();
  check(st[0].w / before[0].w > 1.3 && near(st[0].h, before[0].h, 1.5), 'a side grip stretches it wider only', `${(st[0].w / before[0].w).toFixed(2)} × ${(st[0].h / before[0].h).toFixed(2)}`);
  await p.keyboard.press(process.platform === 'darwin' ? 'Meta+z' : 'Control+z');
  await p.waitForTimeout(300);
  await p.mouse.click(...at(300, 230));
  await p.waitForTimeout(300);

  // Knob: turn the whole group (Shift: 15° steps) about the box's middle; while turning, the box turns.
  const o2 = await outline();
  const k = await grip('rot');
  const cx = o2.x + o2.w / 2; const cy = o2.y + o2.h / 2;
  await p.mouse.move(...k); await p.mouse.down();
  await p.mouse.move(cx + 120, cy, { steps: 10 }); // a quarter turn, clockwise on screen
  check(await p.locator('.overlay polygon.sel-outline.group.one').count() === 1, 'while turning, the box turns with it');
  await p.mouse.up();
  await p.waitForTimeout(300);
  const tu = await boxes();
  // A quarter turn: the group's box is now as tall as it was wide.
  const o3 = await outline();
  check(near(o3.w, o2.h, 4) && near(o3.h, o2.w, 4), 'turned a quarter turn as one (box is as tall as it was wide)', JSON.stringify({ o2: [o2.w, o2.h], o3: [o3.w, o3.h] }));
  check(near(o3.x + o3.w / 2, cx, 3) && near(o3.y + o3.h / 2, cy, 3), 'turned about the middle of the group');
  check(near(tu[0].w, before[0].h, 2) && near(tu[0].h, before[0].w, 2), 'each rectangle turned with it');

  // Pressing a grip and barely moving doesn't make the group jump (the grip sits outside the box).
  const b0 = await boxes();
  const g0 = await grip('c:1:0');
  await p.mouse.move(...g0); await p.mouse.down(); await p.mouse.move(g0[0] + 1, g0[1] + 1, { steps: 2 }); await p.mouse.up();
  await p.waitForTimeout(300);
  const b1 = await boxes();
  check(near(b1[0].w, b0[0].w, 2) && near(b1[1].w, b0[1].w, 2), 'grabbing a corner grip doesn\'t make the group jump', `${b0[0].w.toFixed(1)} → ${b1[0].w.toFixed(1)}`);

  // After a quarter turn, a side grip still stretches the (now sideways) rectangles one way.
  const o4 = await outline();
  const sgrip = await grip('x:1');
  await dragTo(sgrip, [sgrip[0] + o4.w / 2, sgrip[1]]);
  const s4 = await boxes();
  check(s4[0].w / b1[0].w > 1.3 && near(s4[0].h, b1[0].h, 1.5), 'turned a quarter turn, a side grip still stretches it one way', `${(s4[0].w / b1[0].w).toFixed(2)} × ${(s4[0].h / b1[0].h).toFixed(2)}`);
  const o5 = await outline();
  check(near(o5.w, o4.w * 1.5, 6), 'the turned rectangles stretch to fill the stretched box', `${o4.w.toFixed(1)} → ${o5.w.toFixed(1)}`);

  // Locked: the box stays, the grips go.
  await p.evaluate(() => window.planmarkHost.command('lockSel'));
  await p.waitForTimeout(300);
  check(await p.locator('.overlay .sel-outline.group.one').count() === 1 && await p.locator('.overlay [data-handle^="grp:"]').count() === 0, 'a locked group shows its box without grips');

  // A flat group (two lines on one line): its corner grips still sit apart.
  await p.evaluate(() => window.planmarkHost.command('lockSel'));
  await p.mouse.click(...at(10, 10));
  await p.keyboard.press('l');
  await dragTo(at(250, 500), at(300, 500));
  await p.keyboard.press('l');
  await dragTo(at(320, 500), at(380, 500));
  await p.keyboard.press('Escape');
  await p.mouse.move(...at(200, 470)); await p.mouse.down(); await p.mouse.move(...at(400, 530), { steps: 6 }); await p.mouse.up();
  await p.waitForTimeout(300);
  await p.evaluate(() => window.planmarkHost.command('group'));
  await p.waitForTimeout(300);
  const cs = await p.$$eval('.overlay [data-handle^="grp:c:"]', (els) => els.map((e) => `${Math.round(+e.getAttribute('cx'))},${Math.round(+e.getAttribute('cy'))}`));
  check(cs.length === 4 && new Set(cs).size === 4, 'a flat group\'s four corner grips are apart', cs.join(' '));

  await b.close();
  console.log(failed ? `${failed} failed` : 'all passed');
  process.exit(failed ? 1 : 0);
})();
