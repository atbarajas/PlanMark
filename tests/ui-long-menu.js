// Click-through check that a right-click menu taller than the window fits and scrolls, in a real browser
// (the toolbar list in Toolbars style ran off the bottom of a short window, hiding Toolbar style ›).
// Run: python3 serve.py (port 8765), then: node tests/ui-long-menu.js
// Needs Playwright (require('playwright')). Exits 1 if a check fails.
const { chromium } = require('playwright');

const URL = process.env.PLANMARK_URL || 'http://127.0.0.1:8765/index.html';
let failed = 0;
const check = (cond, what) => { console.log(`${cond ? 'ok  ' : 'FAIL'} ${what}`); if (!cond) failed++; };

(async () => {
  const b = await chromium.launch();
  const p = await b.newPage({ viewport: { width: 1000, height: 520 } });
  await p.addInitScript(() => localStorage.setItem('planmark.toolbar', JSON.stringify('bars')));
  await p.goto(URL);
  await p.waitForSelector('#tools', { state: 'attached' });
  await p.waitForTimeout(500);
  // An earlier run that opened a PDF leaves a "Recover unsaved work?" question: answer Later.
  if (await p.$('#recoverDlg[open]')) { await p.click('#recoverDlg button[value=later]'); await p.waitForTimeout(100); }
  const menu = () => p.evaluate(() => {
    const m = document.querySelector('#ctxMenu');
    const r = m.getBoundingClientRect();
    return { shown: !m.hidden, top: r.top, bottom: r.bottom, scrolls: m.scrollHeight > m.clientHeight + 1, rows: m.querySelectorAll('button').length };
  });
  const openAt = async () => {
    const t = await p.$eval('#tools', (el) => { const r = el.getBoundingClientRect(); return { x: r.left + 5, y: r.top + 5 }; });
    await p.mouse.click(t.x, t.y, { button: 'right' });
    await p.waitForTimeout(50);
  };
  // How clearly a row's words stand out from what's behind them (1 = not at all; 4.5 = easy to read).
  const contrast = (loc) => loc.evaluate((el) => {
    const rgb = (c) => c.match(/[\d.]+/g).map(Number);
    let on = el;
    while (rgb(getComputedStyle(on).backgroundColor)[3] === 0) on = on.parentElement;
    const lum = (c) => { const [r, g, b] = rgb(c).map((v) => (v / 255 <= 0.03928 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4)); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
    const [hi, lo] = [lum(getComputedStyle(el).color), lum(getComputedStyle(on).backgroundColor)].sort((x, y) => y - x);
    return (hi + 0.05) / (lo + 0.05);
  });
  const readable = async (loc, what) => {
    for (const theme of ['light', 'dark']) {
      await p.evaluate((t) => { document.documentElement.dataset.theme = t; }, theme);
      await p.waitForTimeout(300);
      const c = await contrast(loc);
      check(c >= 4.5, `${what} can be read while pointed at, ${theme} look (contrast ${c.toFixed(1)})`);
    }
    await p.evaluate(() => { delete document.documentElement.dataset.theme; });
  };

  // 1. The toolbar menu is taller than this window: it stays inside the window and scrolls.
  await openAt();
  let m = await menu();
  check(m.shown && m.rows > 20, `toolbar menu opens (${m.rows} rows)`);
  check(m.top >= 0 && m.bottom <= 520, `menu stays inside the window (${Math.round(m.top)}–${Math.round(m.bottom)})`);
  check(m.scrolls, 'menu scrolls');

  // 2. Scroll to the bottom: Toolbar style › is reachable and its submenu shows, inside the window.
  await p.$eval('#ctxMenu', (el) => { el.scrollTop = el.scrollHeight; });
  const row = p.locator('#ctxMenu .csub > button', { hasText: 'Toolbar style' });
  check(await row.isVisible(), 'Toolbar style row is there');
  const rb = await row.boundingBox();
  check(rb && rb.y + rb.height <= 520, 'Toolbar style row is inside the window after scrolling');
  await row.hover();
  await p.waitForTimeout(50);
  await readable(row, 'a row with a submenu, in a scrolling menu,');
  const sub = await p.evaluate(() => {
    const s = document.querySelector('#ctxSubMenu');
    const r = s.getBoundingClientRect();
    const hit = document.elementFromPoint(r.left + r.width / 2, r.top + 12);
    const m = document.querySelector('#ctxMenu').getBoundingClientRect();
    return { w: r.width, h: r.height, top: r.top, bottom: r.bottom, left: r.left, right: r.right, onTop: s.contains(hit),
      outside: !document.querySelector('#ctxMenu').contains(s), beside: r.right > m.right + 100, rows: [...s.querySelectorAll('button')].map((b) => b.textContent.trim()) };
  });
  check(sub.w > 0 && sub.h > 0 && sub.onTop, 'Toolbar style submenu shows, not cut off by the scrolling list');
  // Safari (the Mac app) clips anything inside a scrolling list, even when placed against the window,
  // so the submenu must not be inside the list, and it opens beside it, not on top of it.
  check(sub.outside && sub.beside, 'the submenu is its own menu, beside the scrolling list');
  check(['Ribbon', 'Mac', 'Toolbars'].every((t) => sub.rows.includes(t)), `it lists Ribbon, Mac and Toolbars (${sub.rows.join(', ')})`);
  check(sub.top >= 0 && sub.bottom <= 520 && sub.left >= 0 && sub.right <= 1000, 'submenu stays inside the window');
  await p.locator('#ctxSubMenu button', { hasText: 'Ribbon' }).hover();
  check(await p.locator('#ctxSubMenu button', { hasText: 'Ribbon' }).isVisible(), 'moving onto the submenu keeps it open');
  // Hovering another row of the list closes it; going back to Toolbar style opens it again.
  await p.locator('#ctxMenu > button', { hasText: 'Lock' }).hover();
  check(await p.$eval('#ctxSubMenu', (el) => el.hidden), 'hovering another row closes the submenu');
  await row.hover();
  // Picking from it works like the menu itself: Ribbon style turns on and both menus close.
  await p.locator('#ctxSubMenu button', { hasText: 'Ribbon' }).click();
  await p.waitForTimeout(150);
  const after = await p.evaluate(() => ({ menu: document.querySelector('#ctxMenu').hidden, sub: document.querySelector('#ctxSubMenu').hidden, look: JSON.parse(localStorage.getItem('planmark.toolbar') || 'null') }));
  check(after.menu && after.sub && after.look === 'ribbon', `clicking Ribbon in the submenu switches the style and closes the menus (${after.look})`);
  // Back to the Toolbars style for the rest.
  await p.evaluate(() => localStorage.setItem('planmark.toolbar', JSON.stringify('bars')));
  await p.reload();
  await p.waitForSelector('#tools', { state: 'attached' });
  await p.waitForTimeout(600);
  if (await p.$('#recoverDlg[open]')) { await p.click('#recoverDlg button[value=later]'); await p.waitForTimeout(100); }
  // A menu opened straight over another (no close in between) drops the old submenu.
  await openAt();
  await p.$eval('#ctxMenu', (el) => { el.scrollTop = el.scrollHeight; });
  await p.locator('#ctxMenu .csub > button', { hasText: 'Toolbar style' }).hover();
  check(!(await p.$eval('#ctxSubMenu', (el) => el.hidden)), 'submenu open again');
  // Right-click blank toolbar space again while it's open (away from the menu): the menu closes and
  // reopens in the same moment.
  const far = await p.evaluate(() => { const t = document.querySelector('#tools').getBoundingClientRect(); const m = document.querySelector('#ctxMenu').getBoundingClientRect(); const s = document.querySelector('#ctxSubMenu').getBoundingClientRect();
    for (let x = t.right - 4; x > t.left; x -= 8) for (let y = t.top + 3; y < t.bottom; y += 6) {
      const inM = (r) => x >= r.left && x <= r.right && y >= r.top && y <= r.bottom;
      if (inM(m) || inM(s)) continue;
      const h = document.elementFromPoint(x, y);
      if (h && h.closest('#tools') && !h.closest('button')) return { x, y };
    } return null; });
  check(!!far, 'blank toolbar space away from the menu');
  if (far) await p.mouse.click(far.x, far.y, { button: 'right' });
  await p.waitForTimeout(80);
  check(!(await p.$eval('#ctxMenu', (el) => el.hidden)), 'the toolbar menu opened again');
  check(await p.$eval('#ctxSubMenu', (el) => el.hidden), 'right-clicking again while the menu is open closes the old submenu');
  // Opening to the right, it sits past the list's scroll bar, not over it.
  await p.$eval('#ctxMenu', (el) => { el.scrollTop = el.scrollHeight; });
  await p.locator('#ctxMenu .csub > button', { hasText: 'Toolbar style' }).hover();
  const clear = await p.evaluate(() => { const m = document.querySelector('#ctxMenu').getBoundingClientRect(); const el = document.querySelector('#ctxSubMenu'); const s = el.getBoundingClientRect(); return !el.hidden && s.width > 0 && (s.left >= m.right - 5 || s.right <= m.left + 5); });
  check(clear, 'the submenu sits beside the whole list (its scroll bar stays clear)');
  await p.keyboard.press('Escape');

  // 3. On a tall window the same menu opens as before, with no scrolling.
  await p.keyboard.press('Escape');
  await p.mouse.click(500, 400);
  await p.setViewportSize({ width: 1000, height: 1400 });
  await p.waitForTimeout(100);
  await openAt();
  m = await menu();
  check(m.shown && !m.scrolls, 'on a tall window the menu does not scroll');
  await row.hover();
  await readable(row, 'a row with a submenu');

  // 4. The page's own right-click menu (it builds its rows itself) fits a short window the same way,
  // and the toolbar menu's limits from before don't stay on it.
  await p.keyboard.press('Escape');
  await p.mouse.click(500, 400);
  await p.setInputFiles('#fileInput', 'samples/sample-plan.pdf');
  await p.waitForSelector('.page canvas', { state: 'attached' });
  await p.waitForTimeout(800);
  await p.setViewportSize({ width: 1000, height: 380 });
  await p.waitForTimeout(200);
  const pg = await p.$eval('.page', (el) => { const r = el.getBoundingClientRect(); return { x: Math.max(r.left, 0) + 60, y: Math.min(Math.max(r.top, 0) + 40, 300) }; });
  await p.mouse.click(pg.x, pg.y, { button: 'right' });
  await p.waitForTimeout(100);
  m = await menu();
  check(m.shown && m.top >= 0 && m.bottom <= 380, `page menu stays inside a short window (${Math.round(m.top)}–${Math.round(m.bottom)})`);
  check(m.scrolls, 'page menu scrolls');

  // 5. Straight after, on a tall window, the page menu opens again without the short window's limit.
  await p.keyboard.press('Escape');
  await p.setViewportSize({ width: 1000, height: 1400 });
  await p.waitForTimeout(200);
  const pg2 = await p.$eval('.page', (el) => { const r = el.getBoundingClientRect(); return { x: Math.max(r.left, 0) + 60, y: Math.max(r.top, 0) + 40 }; });
  await p.mouse.click(pg2.x, pg2.y, { button: 'right' });
  await p.waitForTimeout(100);
  m = await menu();
  check(m.shown && !m.scrolls && m.bottom - m.top > 380, `page menu on a tall window is full height (${Math.round(m.bottom - m.top)} px), no scrolling`);

  await b.close();
  console.log(failed ? `${failed} failed` : 'all passed');
  process.exit(failed ? 1 : 0);
})();
