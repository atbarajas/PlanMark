// UI check: Preferences always opens on General, not on the page used last; a button that
// opens one page on purpose (crosshair options › Drawing & snapping) still opens that page.
// Run with serve.py running: node tests/ui-prefs-general.js
const { chromium } = require('playwright');
(async () => {
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
  await page.goto('http://127.0.0.1:8765/index.html');
  await page.waitForTimeout(800);
  const fail = [];
  const check = (ok, what) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`); if (!ok) fail.push(what); };
  const shown = () => page.$eval('#prefsDlg', () => document.querySelector('#prefsDlg [data-pane]:not([hidden])')?.dataset.pane);
  const open = async () => { await page.evaluate(() => document.getElementById('prefsOpen').click()); await page.waitForTimeout(200); };
  const close = async () => { await page.click('#pfCancel'); await page.waitForTimeout(100); };
  await open();
  check(await shown() === 'general', 'opens on General the first time');
  for (const p of ['account', 'look', 'draw']) {
    await page.click(`#pfNav [data-p="${p}"]`);
    await page.waitForTimeout(100);
    check(await shown() === p, `${p} page shows when clicked`);
    await close();
    await open();
    check(await shown() === 'general', `opens on General again after leaving it on ${p}`);
  }
  await page.click('#pfNav [data-p="look"]');
  await page.fill('#pfFind', 'zzz');
  await page.fill('#pfFind', '');
  await page.dispatchEvent('#pfFind', 'input');
  await page.waitForTimeout(100);
  check(await shown() === 'look', 'clearing Find a setting goes back to the page you were on');
  await close();
  await open();
  await page.fill('#pfFind', 'zzz');
  await page.fill('#pfFind', '');
  await page.dispatchEvent('#pfFind', 'input');
  await page.waitForTimeout(100);
  check(await shown() === 'general', 'after reopening on General, clearing Find a setting stays on General');
  await page.click('#pfNav [data-p="look"]');
  await page.waitForTimeout(100);
  await open(); // opened again while it is already open
  check(await shown() === 'look', 'opening Preferences while it is open stays on the page shown');
  await close();
  await page.evaluate(() => document.getElementById('xhOpen').click());
  await page.waitForTimeout(200);
  check(await shown() === 'draw', 'crosshair options button still opens Drawing & snapping');
  await close();
  await browser.close();
  console.log(fail.length ? `${fail.length} failed` : 'all passed');
  process.exit(fail.length ? 1 : 0);
})();
