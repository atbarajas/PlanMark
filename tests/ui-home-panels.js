// Preferences › General can hide What's New and the tips on the start screen; with What's New off the
// rest moves to one centred column. Details starts closed each time PlanMark opens.
// Run with `python3 serve.py` going, then: node tests/ui-home-panels.js. Exits 1 on a failure.
// Pictures go to $SHOTS (or the temp folder).
const { chromium } = require('playwright');
const path = require('path');
const os = require('os');
const dir = process.env.SHOTS || os.tmpdir();
const URL = 'http://127.0.0.1:8765/index.html';
let failed = 0;
const check = (ok, name, info) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${info ? ` (${info})` : ''}`); if (!ok) failed++; };

(async () => {
  const b = await chromium.launch();
  const ctx = await b.newContext({ viewport: { width: 1400, height: 820 }, deviceScaleFactor: +(process.env.DPR || 1) });
  await ctx.addInitScript(() => {
    if (sessionStorage.getItem('seeded')) return;
    sessionStorage.setItem('seeded', '1');
    const files = Array.from({ length: 8 }, (_, i) => ({ path: `/Users/me/Jobs/File ${i + 1}.pdf`, name: `File ${i + 1}.pdf`, folder: 'Jobs' }));
    localStorage.setItem('planmark.pinnedFiles', JSON.stringify(files.slice(0, 2)));
    localStorage.setItem('planmark.rightOpen', 'true'); // Details was left open last time
    localStorage.setItem('planmark.detailsAuto', 'true');
  });
  await ctx.addInitScript(() => {
    const files = Array.from({ length: 8 }, (_, i) => ({ path: `/Users/me/Jobs/File ${i + 1}.pdf`, name: `File ${i + 1}.pdf`, folder: 'Jobs' }));
    window.planmarkWinHost = { postMessage: async (m) => (m.cmd === 'recents' ? files : undefined) };
  });
  const p = await ctx.newPage();
  p.on('pageerror', (e) => { console.log('page error:', e.message); failed++; });
  await p.goto(URL);
  await p.waitForTimeout(1500);
  const later = p.locator('button[value=later]');
  if (await later.count()) await later.first().click().catch(() => {});

  const look = () => p.evaluate(() => {
    const shown = (el) => !!el && el.getClientRects().length > 0;
    const main = document.querySelector('#empty .home-main').getBoundingClientRect();
    const view = document.querySelector('#empty').getBoundingClientRect();
    const tip = document.querySelector('#homeTip');
    return {
      news: shown(document.querySelector('#homeNews')), tip: shown(tip),
      tipInMain: tip.parentElement.classList.contains('home-main'),
      mainW: Math.round(main.width), centre: Math.round(main.left + main.width / 2 - (view.left + view.width / 2)),
      // (Details on whichever side it's on: open = that side open with Details the panel showing)
      detailsOpen: (() => {
        const btn = document.querySelector('.rail [data-tab="props"], .rail [data-ltab="props"]');
        const side = btn.closest('.rail').id === 'rightRail' ? 'right' : 'left';
        return !document.body.classList.contains(`${side}-closed`) && btn.classList.contains('active');
      })(),
    };
  });
  let r = await look();
  check(!r.detailsOpen, 'Details starts closed even when it was open last time', JSON.stringify(r));
  check(r.news && r.tip && !r.tipInMain, 'by default: What\'s New and the tip both shown, tip on the right');
  const wideMain = r.mainW;
  await p.screenshot({ path: path.join(dir, 'start - both shown.png') });

  await p.$eval('#prefsOpen', (el) => el.click());
  await p.waitForTimeout(400);
  await p.$eval('#pfNav [data-p="general"]', (el) => el.click()).catch(() => {});
  await p.waitForTimeout(200);
  check(await p.isChecked('#pfHomeNews') && await p.isChecked('#pfHomeTips'), 'both switches on by default');
  await p.$eval('#pfHomeNews', (el) => el.scrollIntoView({ block: 'center' }));
  await p.screenshot({ path: path.join(dir, 'Preferences - the two switches.png') });
  await p.keyboard.press('Escape'); await p.waitForTimeout(300);
  await p.evaluate(() => localStorage.setItem('planmark.homeNews', 'false'));
  await p.reload(); await p.waitForTimeout(1500);
  if (await later.count()) await later.first().click().catch(() => {});
  r = await look();
  check(!r.news && r.tip && !r.tipInMain, 'What\'s New off: gone, the tip keeps a narrower right column', JSON.stringify(r));
  check(r.mainW > wideMain, 'What\'s New off: the files widen into the room', `${wideMain} -> ${r.mainW}`);
  await p.screenshot({ path: path.join(dir, 'start - What\'s New off.png') });

  await p.evaluate(() => localStorage.setItem('planmark.homeTips', 'false'));
  await p.reload(); await p.waitForTimeout(1500);
  if (await later.count()) await later.first().click().catch(() => {});
  r = await look();
  check(!r.news && !r.tip && Math.abs(r.centre) <= 2, 'both off: just the name, buttons and files, centred', JSON.stringify(r));
  check(r.mainW > wideMain && r.mainW <= 821, 'both off: a comfortable width', `${wideMain} -> ${r.mainW}`);
  await p.screenshot({ path: path.join(dir, 'start - both off.png') });

  await p.evaluate(() => localStorage.setItem('planmark.homeNews', 'true'));
  await p.reload(); await p.waitForTimeout(1500);
  if (await later.count()) await later.first().click().catch(() => {});
  r = await look();
  check(r.news && !r.tip, 'tips off, What\'s New on: What\'s New fills the right column', JSON.stringify(r));
  await p.screenshot({ path: path.join(dir, 'start - tips off.png') });

  // Turning the switch in Preferences takes effect straight away.
  await p.$eval('#prefsOpen', (el) => el.click()); await p.waitForTimeout(400);
  await p.$eval('#pfHomeNews', (el) => el.click()); await p.waitForTimeout(400);
  r = await look();
  check(!r.news, 'unticking What\'s New in Preferences hides it at once');
  await p.$eval('#pfHomeNews', (el) => el.click()); await p.waitForTimeout(400);
  r = await look();
  check(r.news, 'ticking it again brings it back');
  // ...and Save keeps it after PlanMark opens again.
  await p.$eval('#pfHomeNews', (el) => el.click()); await p.waitForTimeout(300);
  await p.$eval('#pfSave', (el) => el.click()); await p.waitForTimeout(300);
  await p.reload(); await p.waitForTimeout(1500);
  if (await later.count()) await later.first().click().catch(() => {});
  r = await look();
  check(!r.news, 'What\'s New switched off in Preferences stays off after a restart');
  await p.$eval('#prefsOpen', (el) => el.click()); await p.waitForTimeout(400);
  check(!(await p.isChecked('#pfHomeNews')), 'and its switch shows off');
  await p.$eval('#pfHomeNews', (el) => el.click()); await p.waitForTimeout(300);
  await p.$eval('#pfSave', (el) => el.click()); await p.waitForTimeout(300);
  await p.reload(); await p.waitForTimeout(1500);
  if (await later.count()) await later.first().click().catch(() => {});
  r = await look();
  check(r.news, 'switched back on, it stays on after a restart');

  // Details still opens when clicked during the session.
  await p.keyboard.press('Escape'); await p.waitForTimeout(300);
  await p.evaluate(() => document.querySelector('.rail [data-tab="props"], .rail [data-ltab="props"]').click());
  await p.waitForTimeout(300);
  r = await look();
  check(r.detailsOpen, 'clicking Details opens it');
  await ctx.close();

  // Other layouts, each a fresh start.
  const fresh = async (seed) => {
    const c = await b.newContext({ viewport: { width: 1400, height: 820 } });
    await c.addInitScript(seed);
    const q = await c.newPage();
    q.on('pageerror', (e) => { console.log('page error:', e.message); failed++; });
    await q.goto(URL); await q.waitForTimeout(1800);
    const out = await q.evaluate(() => {
      const btn = document.querySelector('.rail [data-tab="props"], .rail [data-ltab="props"]');
      const side = btn.closest('.rail').id === 'rightRail' ? 'right' : 'left';
      return { side, details: !document.body.classList.contains(`${side}-closed`) && btn.classList.contains('active'),
        leftOpen: !document.body.classList.contains('left-closed'), rightOpen: !document.body.classList.contains('right-closed') };
    });
    await c.close();
    return out;
  };
  r = await fresh(() => {
    localStorage.setItem('planmark.detailsAuto', 'true');
    localStorage.setItem('planmark.leftOpen', 'true'); localStorage.setItem('planmark.rightOpen', 'true');
    localStorage.setItem('planmark.panelLayout', JSON.stringify({ left: ['pages', 'props', 'tools'], right: ['scales', 'compare'] }));
  });
  check(r.side === 'left' && !r.details && r.leftOpen && r.rightOpen, 'Details moved to the left: Pages and the right side stay as they were', JSON.stringify(r));
  r = await fresh(() => {
    localStorage.setItem('planmark.detailsAuto', 'true');
    localStorage.setItem('planmark.leftOpen', 'true'); localStorage.setItem('planmark.rightOpen', 'true');
    localStorage.setItem('planmark.panelLayout', JSON.stringify({ left: ['props', 'pages'], right: ['scales'] }));
  });
  check(r.side === 'left' && !r.details && r.leftOpen && r.rightOpen, 'Details first on the left: Pages shows there (as at every start), Details closed', JSON.stringify(r));
  r = await fresh(() => {
    localStorage.setItem('planmark.detailsAuto', 'true');
    localStorage.setItem('planmark.leftOpen', 'true'); localStorage.setItem('planmark.rightOpen', 'true');
    // (every other panel moved right, so Details is the one the left side shows)
    localStorage.setItem('planmark.panelLayout', JSON.stringify({ left: ['props'], right: ['pages', 'tools', 'bookmarks', 'symbols', 'layers', 'sets', 'projects', 'recent', 'scales'] }));
  });
  check(r.side === 'left' && !r.details && !r.leftOpen && r.rightOpen, 'Details alone on the left, open last time: the left side starts closed, the right stays open', JSON.stringify(r));
  r = await fresh(() => { localStorage.setItem('planmark.detailsAuto', 'true'); localStorage.setItem('planmark.toolbar', JSON.stringify('mac')); });
  check(r.details, 'Mac toolbar, first time: Details (the Inspector) opens as before', JSON.stringify(r));
  await b.close();
  console.log(failed ? `${failed} FAILED` : 'all ok');
  process.exit(failed ? 1 : 0);
})();
