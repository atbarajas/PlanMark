// The start screen fits the window and never scrolls, clicked through in the real app (main.js isn't
// covered by tests/index.html). Run with `python3 serve.py` going, then: node tests/ui-home-fit.js
// (needs Playwright: NODE_PATH=$(npm root -g) if it's installed globally). Exits 1 on a failure.
// A stand-in app host lists 4 pinned and 20 recent files, as on a busy Mac.
const { chromium } = require('playwright');
const path = require('path');
const os = require('os');
const shot = (name) => path.join(os.tmpdir(), `home-${name}.png`);

const URL = 'http://127.0.0.1:8765/index.html';
let failed = 0;
const check = (ok, name, info) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${info ? ` (${info})` : ''}`); if (!ok) failed++; };

(async () => {
  const b = await chromium.launch();
  const p = await b.newPage({ viewport: { width: 1400, height: 760 } });
  p.on('pageerror', (e) => { console.log('page error:', e.message); failed++; });
  await p.addInitScript(() => {
    const files = Array.from({ length: 24 }, (_, i) => ({ path: `/Users/me/Jobs/File ${i + 1}.pdf`, name: `File ${i + 1}.pdf`, folder: 'Jobs' }));
    localStorage.setItem('planmark.pinnedFiles', JSON.stringify(files.slice(0, 4)));
    window.planmarkWinHost = { postMessage: async (m) => (m.cmd === 'recents' ? files : undefined) };
  });
  await p.goto(URL);
  await p.waitForTimeout(1500);
  const look = () => p.evaluate(() => {
    const e = document.querySelector('#empty'), main = e.querySelector('.home-main'), body = document.querySelector('#hnBody');
    const shown = (el) => el && el.getClientRects().length > 0;
    const vb = e.getBoundingClientRect().bottom;
    const rows = [...document.querySelectorAll('#recentList button')];
    const vis = rows.filter(shown);
    return {
      scrolls: e.scrollHeight > e.clientHeight + 1 || main.scrollHeight > main.clientHeight + 1 || body.scrollHeight > body.clientHeight + 1,
      rows: rows.length, shown: vis.length,
      lastBottom: vis.length ? Math.round(vis[vis.length - 1].getBoundingClientRect().bottom) : 0, viewBottom: Math.round(vb),
      tip: shown(document.querySelector('#homeTip')), news: shown(document.querySelector('#homeNews')),
      lines: [...body.querySelectorAll('li')].filter(shown).length, intro: [...body.querySelectorAll('.hn-intro')].some(shown), allLines: body.querySelectorAll('li').length,
      headsOk: [...document.querySelectorAll('#recentList h3')].every((h) => !shown(h) || shown(h.nextElementSibling)),
    };
  });
  const size = async (w, h) => { await p.setViewportSize({ width: w, height: h }); await p.waitForTimeout(400); return look(); };

  let r = await size(1400, 760);
  check(!r.scrolls, 'laptop window: nothing scrolls', JSON.stringify(r));
  check(r.shown >= 3 && r.shown < r.rows, 'laptop window: at least three files shown, the rest left out', `${r.shown} of ${r.rows}`);
  check(r.lastBottom <= r.viewBottom, 'the last file shown sits inside the window');
  check(r.news, 'What\'s New shown');
  check(r.headsOk, 'no heading without a file under it');
  await p.screenshot({ path: shot('1400x760') });

  r = await size(1400, 1900);
  check(!r.scrolls && r.shown === r.rows && r.lines === r.allLines, 'tall window: everything shown', `${r.shown} of ${r.rows}, ${r.lines}/${r.allLines} lines`);

  r = await size(1400, 520);
  check(!r.scrolls, 'short window: nothing scrolls', JSON.stringify(r));
  check(r.lines < r.allLines, 'short window: What\'s New drops its last lines', `${r.lines}/${r.allLines}`);
  check(r.lines > 0 || r.intro || !r.news, 'short window: no empty What\'s New box (the newest version\'s intro counts)');
  check(r.headsOk, 'short window: no heading without a file under it');
  await p.screenshot({ path: shot('1400x520') });

  r = await size(700, 700);
  check(!r.scrolls && !r.news, 'narrow window: one column, What\'s New steps aside, nothing scrolls', JSON.stringify(r));
  await p.screenshot({ path: shot('700x700') });

  r = await size(1400, 1000);
  check(!r.scrolls && r.shown >= 3 && r.tip, 'roomier window: tip card and some files', `${r.shown} files`);
  await p.screenshot({ path: shot('1400x1000') });

  r = await size(1400, 760);
  check(!r.scrolls && r.shown >= 3, 'back to the laptop size: files come back', `${r.shown} files`);

  await b.close();
  console.log(failed ? `${failed} failed` : 'all passed');
  process.exit(failed ? 1 : 0);
})();
