// A question whose OK loses something for good reaches the apps marked, so that Enter doesn't say OK there (confirmLoss
// in src/main.js); other questions don't, and a browser shows no mark. Cancel keeps the PDF and its changes.
// Run with `python3 serve.py` going, then: node tests/ui-loss-questions.js
const { chromium } = require('playwright');

const MARK = '\u2063';
let failed = 0;
const check = (ok, name, info) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${!ok && info !== undefined ? ` (${JSON.stringify(info)})` : ''}`); if (!ok) failed++; };

(async () => {
  const b = await chromium.launch();
  for (const app of [true, false]) {
    const where = app ? 'in the apps' : 'in a browser';
    const p = await (await b.newContext({ viewport: { width: 1300, height: 850 } })).newPage();
    const said = [];
    let yes = false;
    p.on('pageerror', (e) => { console.log('page error:', e.message); failed++; });
    p.on('dialog', async (d) => { said.push(d.message()); if (yes) await d.accept(); else await d.dismiss(); });
    if (app) await p.addInitScript(() => { window.planmarkWinHost = { postMessage: async () => null }; });
    await p.goto('http://127.0.0.1:8765/index.html');
    await p.waitForFunction(() => window.planmark && window.planmarkHost);
    await p.waitForTimeout(800);
    if (await p.locator('dialog[open] button[value=later]').count()) await p.click('dialog[open] button[value=later]'); // (a copy left by an earlier run)
    await p.setInputFiles('#fileInput', 'samples/sheet-links-test.pdf');
    await p.waitForFunction(() => window.planmark.state.pages?.length === 3);
    await p.evaluate(() => window.planmark.addItemForTest({ id: 'mine', type: 'rect', page: 0, rect: [100, 100, 180, 160], color: '#ff0000', width: 1, opacity: 1 }));
    await p.evaluate(() => { window.planmark.state.dirty = true; });
    const now = () => p.evaluate(() => ({ open: !!window.planmark.state.pdf, dirty: !!window.planmark.state.dirty, items: window.planmark.state.items.length }));

    await p.evaluate(() => { window.planmarkHost.command('closeTab'); });
    await p.waitForTimeout(500);
    check(said.length === 1 && /Your changes will be lost/.test(said[0]), `${where}: closing a changed PDF asks`, said);
    check(said[0]?.startsWith(MARK) === app, `${where}: ${app ? 'marked' : 'not marked'}`, said);
    let n = await now();
    check(n.open && n.dirty && n.items === 1, `${where}: Cancel keeps it and its changes`, n);

    said.length = 0;
    await p.evaluate(() => { window.planmarkHost.command('deletePages'); });
    await p.waitForTimeout(500);
    check(said.length === 1 && !said[0].startsWith(MARK), `${where}: a question Undo can answer for isn't marked`, said);

    said.length = 0;
    yes = true;
    await p.keyboard.press('Escape');
    await p.evaluate(() => { window.planmarkHost.command('closeTab'); });
    await p.waitForTimeout(500);
    n = await now();
    check(said.length === 1 && !n.open, `${where}: OK closes it`, { said, n });
    await p.context().close();
  }
  await b.close();
  console.log(failed ? `${failed} failed` : 'all ok');
  process.exit(failed ? 1 : 0);
})();
