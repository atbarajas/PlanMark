// While macOS asks for the Mac's password before PlanMark may read its saved Microsoft sign-in, the app
// has no answer about who's signed in. PlanMark says where to look, keeps working, and does what was
// clicked once (not once per click) when the answer comes.
// Run with `python3 serve.py` going, then: node tests/ui-ms-asking.js. Exits 1 on a failure.
const { chromium } = require('playwright');

let failed = 0;
const check = (ok, name, info) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${info ? ` (${info})` : ''}`); if (!ok) failed++; };

(async () => {
  const b = await chromium.launch();
  const p = await (await b.newContext({ viewport: { width: 1400, height: 900 } })).newPage();
  const said = [];
  p.on('pageerror', (e) => { console.log('page error:', e.message); failed++; });
  p.on('dialog', async (d) => { said.push(d.message()); await d.dismiss(); });
  await p.addInitScript(() => {
    window.__asked = 0;
    window.__answers = [];
    window.__hold = true;
    const post = (m) => {
      if (m.cmd === 'recents') return Promise.resolve([]);
      if (m.cmd !== 'msStatus') return Promise.resolve(undefined);
      window.__asked++;
      return window.__hold ? new Promise((r) => window.__answers.push(r)) : Promise.resolve({ signedIn: false });
    };
    window.webkit = { messageHandlers: { host: { postMessage: post } } }; // (the Mac app)
    window.__answer = (st) => { for (const r of window.__answers.splice(0)) r(st); };
  });
  await p.goto('http://127.0.0.1:8765/index.html');
  await p.waitForFunction(() => window.planmark);
  await p.waitForTimeout(1000);
  for (const d of await p.locator('dialog[open]').all()) await d.evaluate((x) => x.close());
  const cmd = (c) => p.evaluate((x) => { window.planmarkHost.command(x); }, c);
  const hint = () => p.locator('#hint').textContent();

  await p.evaluate(() => { window.__answers.length = 0; window.__asked = 0; });
  await cmd('liveJoinLink');
  await p.waitForTimeout(400);
  check(!/password box/.test(await hint()), 'nothing said at first (the answer is usually at once)');
  await p.waitForTimeout(1600);
  check(/password box/.test(await hint()), 'the hint says to look for the password box');
  await cmd('liveJoinLink');
  await cmd('liveJoinLink');
  check(await p.evaluate(() => window.__asked) === 1, 'clicked again: not asked again', String(await p.evaluate(() => window.__asked)));
  check(await p.evaluate(() => 1 + 1) === 2 && !said.length, 'PlanMark keeps working meanwhile');
  await p.evaluate(() => window.__answer({ signedIn: false }));
  await p.waitForTimeout(400);
  check(said.length === 1 && /needs your Microsoft/.test(said[0]), 'answered: goes on once', `${said.length} dialogs`);
  check(!/password box/.test(await hint()), 'and the hint is gone');

  await cmd('settings');
  await p.locator('#prefsDlg [data-pane-btn="account"], #prefsDlg button:has-text("Account")').first().click();
  await p.waitForTimeout(1900);
  check(/password box/.test(await p.locator('#pfMsState').textContent()), 'Preferences › Account says so too');
  await p.evaluate(() => window.__answer({ signedIn: true, name: 'Riley', email: 'riley@example.com', level: 0 }));
  await p.waitForTimeout(300);
  check(/Signed in as Riley/.test(await p.locator('#pfMsState').textContent()), 'and then who is signed in');

  await b.close();
  console.log(failed ? `${failed} failed` : 'all passed');
  process.exit(failed ? 1 : 0);
})();
