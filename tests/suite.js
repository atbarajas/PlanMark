// Runs the whole test page (tests/index.html) from the command line, with no window:
//   node tests/suite.js
// Starts serve.py by itself if it isn't running. Needs Playwright (npm install -g playwright), and
// uses its own Chromium, or the Chrome that's installed with PLANMARK_CHANNEL=chrome.
// The pull request checks (.github/workflows/pr-checks.yml) run this.
const { chromium } = require('playwright');
const { spawn } = require('child_process');
const path = require('path');

const PORT = 8765;
const PAGE = `http://127.0.0.1:${PORT}/tests/index.html`;
const up = () => fetch(PAGE).then((r) => r.ok, () => false);

(async () => {
  let server = null, browser = null, failed = true;
  try {
    if (!await up()) {
      server = spawn('python3', [path.join(__dirname, '..', 'serve.py'), String(PORT)], { stdio: 'ignore' });
      for (let i = 0; i < 50 && !await up(); i++) await new Promise((r) => setTimeout(r, 200));
      if (!await up()) throw new Error('serve.py didn\'t start');
    }
    browser = await chromium.launch(process.env.PLANMARK_CHANNEL ? { channel: process.env.PLANMARK_CHANNEL } : {});
    const p = await browser.newPage();
    p.on('pageerror', (e) => console.log(`page error: ${e.message}`));
    await p.goto(PAGE);
    await p.waitForFunction(() => Array.isArray(window.testResults), null, { timeout: 10 * 60000 });
    const results = await p.evaluate(() => window.testResults);
    const bad = results.filter((r) => !r.ok);
    for (const r of bad) console.log(`FAIL ${r.group}: ${r.name}\n     ${r.error}`);
    console.log(`${results.length} tests, ${bad.length} failed`);
    failed = bad.length > 0 || !results.length;
  } catch (e) {
    console.log(`Couldn't run the tests: ${e.message}`);
  } finally {
    await browser?.close();
    server?.kill();
  }
  process.exit(failed ? 1 : 0);
})();
