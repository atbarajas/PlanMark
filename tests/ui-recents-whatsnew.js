// The start screen's recent files match the Recent Files panel and follow the app's list as it
// changes, and the All of What's New… window has window buttons (Mac at the left, Windows at the
// right) that close, minimize and maximize it. Run with `python3 serve.py` going, then:
// node tests/ui-recents-whatsnew.js (needs Playwright). Exits 1 on a failure.
const { chromium } = require('playwright');
const path = require('path');
const os = require('os');
const shot = (name) => path.join(os.tmpdir(), `recents-wn-${name}.png`);

const URL = 'http://127.0.0.1:8765/index.html';
let failed = 0;
const check = (ok, name, info) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${info ? ` (${info})` : ''}`); if (!ok) failed++; };

async function run(b, win) {
  const p = await b.newPage({ viewport: { width: 1400, height: 1000 } });
  p.on('pageerror', (e) => { console.log('page error:', e.message); failed++; });
  await p.addInitScript((win) => {
    if (win) window.PLANMARK_WIN = true;
    window.fakeRecents = Array.from({ length: 5 }, (_, i) => ({ path: `/Users/me/Jobs/File ${i + 1}.pdf`, name: `File ${i + 1}.pdf`, folder: 'Jobs' }));
    window.recentAsks = 0;
    const post = async (m) => { if (m.cmd === 'recents') { window.recentAsks++; return window.fakeRecents.slice(); } return undefined; };
    if (win) window.planmarkWinHost = { postMessage: post }; else window.webkit = { messageHandlers: { host: { postMessage: post } } };
  }, win);
  await p.goto(URL);
  await p.waitForTimeout(1500);
  const tag = win ? 'Windows' : 'Mac';
  const homeNames = () => p.$$eval('#recentList .rgrid button .rn', (els) => els.map((e) => e.dataset.name));
  check((await homeNames()).join() === 'File 1.pdf,File 2.pdf,File 3.pdf,File 4.pdf,File 5.pdf', `${tag}: start screen lists the app's recent files`, (await homeNames()).join());

  // A file opened somewhere else (another window, the Finder): the app's list changes, and the start
  // screen follows within a few seconds without anything else happening.
  await p.evaluate(() => { window.fakeRecents.unshift({ path: '/Users/me/Jobs/New one.pdf', name: 'New one.pdf', folder: 'Jobs' }); });
  await p.waitForTimeout(4600);
  check((await homeNames())[0] === 'New one.pdf', `${tag}: start screen picks up a newly opened file by itself`, (await homeNames()).join());
  await p.evaluate(() => { window.fakeRecents.splice(2, 1); window.dispatchEvent(new Event('focus')); });
  await p.waitForTimeout(300);
  check(!(await homeNames()).includes('File 2.pdf'), `${tag}: coming back to the window refreshes the list`, (await homeNames()).join());

  // The Recent Files panel shows the same files, in the same order.
  await p.$eval('[data-ltab="recent"]', (b) => b.click());
  await p.waitForTimeout(300);
  const panel = await p.$$eval('#rcList li[data-path] .rn', (els) => els.map((e) => e.textContent));
  check(panel.join() === (await homeNames()).join(), `${tag}: Recent Files panel matches the start screen`, `${panel.join()} | ${(await homeNames()).join()}`);
  // With a file open (start screen hidden), the panel still follows a file opened elsewhere.
  await p.evaluate(() => { document.querySelector('#empty').hidden = true; window.fakeRecents.unshift({ path: '/Users/me/Jobs/Elsewhere.pdf', name: 'Elsewhere.pdf', folder: 'Jobs' }); });
  await p.waitForTimeout(4600);
  const panel2 = await p.$$eval('#rcList li[data-path] .rn', (els) => els.map((e) => e.textContent));
  check(panel2[0] === 'Elsewhere.pdf', `${tag}: Recent Files panel picks up a file opened elsewhere by itself`, panel2.join());
  await p.evaluate(() => { document.querySelector('#empty').hidden = false; });
  await p.waitForTimeout(300);

  // All of What's New…
  await p.click('#hnAll');
  await p.waitForTimeout(300);
  const bar = await p.evaluate(() => {
    const d = document.querySelector('#whatsNewDlg'), r = d.getBoundingClientRect();
    const bs = [...d.querySelectorAll('#wnCtl [data-wn]')].map((b) => ({ k: b.dataset.wn, x: Math.round(b.getBoundingClientRect().left - r.left), w: Math.round(b.getBoundingClientRect().width) }));
    return { open: d.open, w: Math.round(r.width), bs };
  });
  check(bar.open && bar.bs.length === 3, `${tag}: What's New window open with three window buttons`, JSON.stringify(bar));
  if (win) check(bar.bs.map((b) => b.k).join() === 'min,max,close' && bar.bs[0].x > bar.w / 2, 'Windows: — ☐ × at the top right', JSON.stringify(bar.bs));
  else check(bar.bs.map((b) => b.k).join() === 'close,min,max' && bar.bs[2].x < 80, 'Mac: close, minimize, zoom at the top left', JSON.stringify(bar.bs));
  await p.screenshot({ path: shot(`${tag}-open`) });

  await p.click('#wnCtl [data-wn=max]');
  await p.waitForTimeout(200);
  const mx = await p.evaluate(() => { const r = document.querySelector('#whatsNewDlg').getBoundingClientRect(); const b = document.querySelector('#whatsNewBody'); return { w: Math.round(r.width), h: Math.round(r.height), bodyScrolls: b.scrollHeight > b.clientHeight, barTop: Math.round(document.querySelector('#wnBar').getBoundingClientRect().top - r.top) }; });
  check(mx.w >= 1380 && mx.h >= 980, `${tag}: maximize fills PlanMark's window`, JSON.stringify(mx));
  await p.$eval('#whatsNewBody', (b) => { b.scrollTop = 400; });
  const barStill = await p.evaluate(() => Math.round(document.querySelector('#wnBar').getBoundingClientRect().top - document.querySelector('#whatsNewDlg').getBoundingClientRect().top));
  check(barStill <= 2, `${tag}: title bar stays put while the notes scroll`, String(barStill));
  await p.screenshot({ path: shot(`${tag}-max`) });
  await p.dblclick('#wnBar .wntitle', { force: true });
  await p.waitForTimeout(200);
  const back = await p.evaluate(() => Math.round(document.querySelector('#whatsNewDlg').getBoundingClientRect().width));
  check(back < 1000, `${tag}: double-click on the title bar restores it`, String(back));

  await p.$eval('#whatsNewBody', (b) => { b.scrollTop = 250; });
  await p.click('#wnCtl [data-wn=min]');
  await p.waitForTimeout(200);
  const mn = await p.evaluate(() => ({ open: document.querySelector('#whatsNewDlg').open, mini: !document.querySelector('#wnMini').hidden }));
  check(!mn.open && mn.mini, `${tag}: minimize puts it away as a small button`, JSON.stringify(mn));
  await p.screenshot({ path: shot(`${tag}-min`) });
  await p.click('#wnMini');
  await p.waitForTimeout(200);
  const rs = await p.evaluate(() => ({ open: document.querySelector('#whatsNewDlg').open, mini: !document.querySelector('#wnMini').hidden, top: document.querySelector('#whatsNewBody').scrollTop }));
  check(rs.open && !rs.mini && rs.top > 200, `${tag}: the small button brings it back at the same place`, JSON.stringify(rs));
  await p.click('#wnCtl [data-wn=close]');
  await p.waitForTimeout(200);
  check(!(await p.$eval('#whatsNewDlg', (d) => d.open)), `${tag}: close closes it`);
  await p.close();
}

(async () => {
  const b = await chromium.launch();
  await run(b, false);
  await run(b, true);
  await b.close();
  console.log(failed ? `${failed} failed` : 'all passed');
  process.exit(failed ? 1 : 0);
})();
