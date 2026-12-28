// Click-through check of Customize Toolbar dragging and of resizing a window by its corner, in a real browser.
// Run: python3 serve.py (port 8765), then: node tests/ui-customize-drag.js
// Needs Playwright (require('playwright')). Exits 1 if a check fails.
const { chromium } = require('playwright');

const URL = process.env.PLANMARK_URL || 'http://127.0.0.1:8765/index.html';
let failed = 0;
const check = (cond, what) => { console.log(`${cond ? 'ok  ' : 'FAIL'} ${what}`); if (!cond) failed++; };

(async () => {
  const b = await chromium.launch();
  const p = await b.newPage({ viewport: { width: 1200, height: 900 } });
  p.on('pageerror', (e) => { console.log('page error:', e.message); failed++; });
  await p.addInitScript(() => { if (!sessionStorage.started) { localStorage.clear(); sessionStorage.started = 1; } localStorage.setItem('planmark.toolbar', JSON.stringify('mac')); });
  await p.goto(URL);
  await p.waitForSelector('#tools button');
  const openCust = async () => {
    await p.click('#tools', { button: 'right', position: { x: 300, y: 10 } });
    await p.getByText('Customize Toolbar…').click();
    await p.waitForSelector('#custDlg[open]');
  };
  const names = (sel) => p.$$eval(`${sel} > .cu-chip`, (cs) => cs.map((c) => c.textContent.replace(/[‹›×▾]/g, '').trim()));
  const drag = async (from, to, mid) => {
    await from.scrollIntoViewIfNeeded();
    const a = await from.boundingBox();
    const t = await to.boundingBox();
    await p.mouse.move(a.x + 12, a.y + a.height / 2);
    await p.mouse.down();
    const tx = t.x + t.width - 4; const ty = t.y + t.height / 2;
    for (let k = 1; k <= 12; k++) await p.mouse.move(a.x + 12 + (tx - a.x - 12) * k / 12, a.y + a.height / 2 + (ty - a.y - a.height / 2) * k / 12);
    if (mid) await mid();
    await p.mouse.up();
    await p.waitForTimeout(350); // the click that ends a drag is ignored for a moment
  };

  // 1. Drag a tool along the toolbar row; the dragged copy shows in front of the window.
  await openCust();
  const before = await names('#cuBar');
  await drag(p.locator('#cuBar > .cu-chip').nth(1), p.locator('#cuBar > .cu-chip').nth(4), async () => {
    const g = await p.evaluate(() => { const el = document.querySelector('.cu-ghost'); return el && el.parentElement.id; });
    check(g === 'custDlg', 'the dragged tool shows inside the window (not hidden behind it)');
    check(await p.locator('#cuDrop').count() === 1, 'a drop marker shows where it will go');
  });
  const after = await names('#cuBar');
  check(after[1] !== before[1] && after.indexOf(before[1]) > 1, `Pan moved along the toolbar (${after.slice(0, 6).join(', ')})`);
  check(await p.locator('.cu-ghost').count() === 0 && await p.locator('#cuDrop').count() === 0, 'nothing left over after the drop');

  // 2. In a built-in group, and from one group into another.
  await p.click('#cuBuiltinBox summary');
  const text = '#cuBuiltin [data-g="text"] .cu-bar';
  const shapes = '#cuBuiltin [data-g="shapes"] .cu-bar';
  await p.locator(shapes).scrollIntoViewIfNeeded();
  const t0 = await names(text);
  await drag(p.locator(`${text} > .cu-chip`).nth(0), p.locator(`${text} > .cu-chip`).nth(2));
  const t1 = await names(text);
  check(t1[0] === t0[1] && t1.includes(t0[0]) && t1.length === t0.length, `reordered inside the Text group (${t1.join(', ')})`);
  const s0 = await names(shapes);
  await drag(p.locator(`${text} > .cu-chip`).nth(0), p.locator(`${shapes} > .cu-chip`).nth(0));
  const s1 = await names(shapes);
  check(s1.length === s0.length + 1 && s1.includes(t1[0]) && !(await names(text)).includes(t1[0]), 'moved a tool from Text to Shapes');

  // 3. The ‹ › arrows still work.
  const s2 = await names(shapes);
  await p.locator(`${shapes} > .cu-chip`).nth(0).locator('button[data-r]').click();
  const s3 = await names(shapes);
  check(s3[1] === s2[0] && s3[0] === s2[1], 'the › arrow still moves a tool');
  await p.click('#custDlg button[value=cancel]');

  // 4. Resize the window from its bottom-right corner: the corner follows the pointer, the top-left stays.
  await openCust();
  const r0 = await p.$eval('#custDlg', (d) => { const r = d.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; });
  await p.mouse.move(r0.x + r0.w - 4, r0.y + r0.h - 4);
  await p.mouse.down();
  await p.mouse.move(r0.x + r0.w - 150, r0.y + r0.h - 100, { steps: 8 });
  await p.mouse.up();
  const r1 = await p.$eval('#custDlg', (d) => { const r = d.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; });
  check(Math.abs(r1.w - (r0.w - 146)) < 12 && Math.abs(r1.h - (r0.h - 96)) < 12, `window resized (${Math.round(r0.w)}×${Math.round(r0.h)} → ${Math.round(r1.w)}×${Math.round(r1.h)})`);
  check(Math.abs(r1.x - r0.x) < 2 && Math.abs(r1.y - r0.y) < 2, 'its top-left corner stayed put');
  await p.click('#custDlg button[value=cancel]');
  await openCust();
  const r2 = await p.$eval('#custDlg', (d) => { const r = d.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height, cx: r.left + r.width / 2 }; });
  check(Math.abs(r2.w - r1.w) < 2 && Math.abs(r2.h - r1.h) < 2, 'it opens again at the size you left it');
  check(Math.abs(r2.cx - 600) < 3, 'and centered again');
  await p.click('#custDlg button[value=cancel]');

  // 5. Escape while dragging closes the window and leaves nothing behind.
  await openCust();
  const c0 = await p.locator('#cuBar > .cu-chip').nth(1).boundingBox();
  await p.mouse.move(c0.x + 12, c0.y + 10);
  await p.mouse.down();
  await p.mouse.move(c0.x + 120, c0.y + 10, { steps: 6 });
  await p.keyboard.press('Escape');
  await p.waitForTimeout(50); // the window's close event comes a moment later
  check(await p.evaluate(() => !document.querySelector('#custDlg').open && !document.querySelector('.cu-ghost') && !document.body.classList.contains('cu-dragmode')), 'Escape while dragging closes the window and ends the drag');
  await p.mouse.up();

  // 6. A click on the dimmed area past the window's corner doesn't pin it.
  await openCust();
  const r3 = await p.$eval('#custDlg', (d) => d.getBoundingClientRect().toJSON());
  await p.mouse.click(r3.right + 30, r3.bottom + 5 > 895 ? r3.bottom - 5 : r3.bottom + 5);
  check(await p.evaluate(() => !document.querySelector('#custDlg').open || document.querySelector('#custDlg').style.margin === ''), 'a click outside the corner does not pin the window');
  await p.evaluate(() => document.querySelector('#custDlg').open && document.querySelector('#custDlg').close());

  // 7. Other windows resize too.
  const other = await p.evaluate(() => { const d = document.querySelector('#hfDlg'); d.showModal(); const cs = getComputedStyle(d); const out = cs.resize; d.close(); return out; });
  check(other === 'both', 'Header & footer can be resized as well');

  await b.close();
  console.log(failed ? `${failed} failed` : 'all passed');
  process.exit(failed ? 1 : 0);
})();
