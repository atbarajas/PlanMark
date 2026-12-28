// Click-through check of the color menu inside a dialog (Header & footer), in a real browser.
// Run: python3 serve.py (port 8765), then: node tests/ui-color-menu.js
// Needs Playwright (require('playwright')). Exits 1 if a check fails.
const { chromium } = require('playwright');

const URL = process.env.PLANMARK_URL || 'http://127.0.0.1:8765/index.html';
let failed = 0;
const check = (cond, what) => { console.log(`${cond ? 'ok  ' : 'FAIL'} ${what}`); if (!cond) failed++; };

(async () => {
  const b = await chromium.launch();
  const p = await b.newPage({ viewport: { width: 1000, height: 720 } });
  await p.goto(URL);
  await p.waitForSelector('#hfDlg .cpbtn', { state: 'attached' });
  // The menu starts listening for keys and outside clicks a moment after it opens, as a person would.
  const openMenu = async () => { await p.click('#hfDlg .cpbtn'); await p.waitForTimeout(50); };
  const open = () => p.evaluate(() => document.querySelector('#hfDlg').showModal());
  const menu = () => p.evaluate(() => {
    const c = document.querySelector('.cpop');
    if (!c) return null;
    const r = c.getBoundingClientRect();
    const hit = document.elementFromPoint(r.left + 20, r.top + 40);
    return { inDialog: c.parentElement.id === 'hfDlg', onTop: c.contains(hit) };
  });
  const dialogOpen = () => p.$eval('#hfDlg', (d) => d.open);

  // 1. The menu shows in front of the dialog, and picking a color sets it.
  await open();
  await openMenu();
  const m = await menu();
  check(m && m.inDialog && m.onTop, 'color menu opens in front of the dialog');
  await p.click('.cpop .cpsw >> nth=5');
  check(!(await menu()), 'picking a swatch closes the menu');

  // 2. Escape closes only the menu, then a second Escape closes the dialog.
  await openMenu();
  await p.keyboard.press('Escape');
  check(!(await menu()) && await dialogOpen(), 'Escape closes the menu, not the dialog');
  await p.keyboard.press('Escape');
  check(!(await dialogOpen()), 'the next Escape closes the dialog');

  // 3. Closing the dialog by keyboard (focus on Cancel, Return) with the menu open closes the menu too.
  await open();
  await openMenu();
  check(!!(await menu()), 'menu open again');
  await p.focus('#hfDlg button[value=cancel]');
  await p.keyboard.press('Enter');
  await p.waitForTimeout(100);
  check(!(await dialogOpen()), 'Cancel by keyboard closes the dialog');
  check(!(await menu()), 'and the color menu with it');
  await open();
  check(!(await menu()), 'reopening the dialog shows no old menu');
  await p.keyboard.press('Escape');
  check(!(await dialogOpen()), 'Escape then closes the reopened dialog normally');

  await b.close();
  console.log(failed ? `${failed} failed` : 'all passed');
  process.exit(failed ? 1 : 0);
})();
