// UI check: PlanMark opens straight in the saved look. Nothing of the interface shows until the saved
// theme, toolbar layout and accent are in place (src/boot.js keeps it invisible, main.js shows it), so
// the default look never flashes first. Every frame from the start is watched.
// Run with serve.py running: node tests/ui-startup-look.js
const { chromium } = require('playwright');
(async () => {
  const browser = await chromium.launch();
  const fail = [];
  const check = (ok, what) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`); if (!ok) fail.push(what); };
  // Saved settings far from the defaults: dark theme, the Toolbars layout, a green accent.
  const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
  await page.addInitScript(() => {
    localStorage.setItem('planmark.theme', '"dark"');
    localStorage.setItem('planmark.toolbar', '"bars"');
    localStorage.setItem('planmark.accent', '"green"');
    // Each frame the page could show: is the interface visible, and is it in the saved look yet?
    window.__frames = [];
    const t0 = performance.now();
    const look = () => {
      const root = document.documentElement;
      const body = document.body;
      window.__frames.push({
        t: Math.round(performance.now() - t0),
        shown: !!body && getComputedStyle(body).opacity !== '0',
        dark: root.dataset.theme === 'dark',
        bars: !!document.querySelector('#markbar.bars'),
        accent: root.dataset.accent === 'green',
        bg: getComputedStyle(root).backgroundColor,
      });
      if (window.__frames.length < 600) requestAnimationFrame(look);
    };
    requestAnimationFrame(look);
  });
  await page.goto('http://127.0.0.1:8765/index.html');
  await page.waitForFunction(() => !document.documentElement.classList.contains('booting'), null, { timeout: 10000 });
  await page.waitForTimeout(300);
  const frames = await page.evaluate(() => window.__frames);
  const shown = frames.filter((f) => f.shown);
  const first = shown[0];
  check(frames.length > 0 && frames[0].dark, 'the saved dark theme is set at the very first frame');
  check(frames.length > 0 && frames[0].bg === 'rgb(23, 25, 29)', `the first frame's background is the dark one (${frames[0]?.bg})`);
  check(!frames[0]?.shown, 'the interface is invisible while PlanMark starts');
  check(!!first, 'the interface shows');
  check(first && first.t < 3500, `it shows once ready, not only by the safety timer (${first?.t} ms)`);
  const wrong = shown.filter((f) => !(f.dark && f.bars && f.accent));
  check(!wrong.length, `no frame shows the interface in the default look (${wrong.length} did)`);
  const vis = await page.isVisible('#markbar.bars');
  check(vis, 'the Toolbars layout is on screen');
  await page.close();

  // Nothing saved: the defaults, shown the same way.
  const fresh = await browser.newPage({ viewport: { width: 1400, height: 900 } });
  await fresh.goto('http://127.0.0.1:8765/index.html');
  await fresh.waitForFunction(() => !document.documentElement.classList.contains('booting'), null, { timeout: 10000 });
  check(await fresh.isVisible('#markbar'), 'with nothing saved, the default interface shows');
  await browser.close();
  console.log(fail.length ? `${fail.length} failed` : 'all passed');
  process.exit(fail.length ? 1 : 0);
})();
