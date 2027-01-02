// UI check: recovered PDFs in Windows. The app itself asks if they may be saved back to a network folder: the page
// tells it which copies are about to be opened again, once Reopen is clicked, and reads none before the answer.
// The app host is stood in for. Run with serve.py running: node tests/ui-recover-ask.js
const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');

const PDF = fs.readFileSync(path.join(__dirname, '..', 'samples', 'sample-plan.pdf'));
let failed = 0;
const check = (ok, name, info) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${info ? ` (${info})` : ''}`); if (!ok) failed++; };

(async () => {
  const b = await chromium.launch();
  async function start({ win = true, fails = false, no = [] } = {}) {
    const p = await (await b.newContext({ viewport: { width: 1400, height: 900 } })).newPage();
    p.setDefaultTimeout(20000);
    p.on('pageerror', (e) => { console.log('page error:', e.message); failed++; });
    const read = [];
    const said = [];
    p.on('dialog', (d) => { said.push(d.message()); return d.accept(); });
    await p.addInitScript(([win, fails, no]) => {
      if (win) window.PLANMARK_WIN = true;
      window.__asked = [];
      window.__saves = [];
      window.planmarkWinHost = {
        postMessage: async (m) => {
          if (m.cmd === 'recoveryList') return ['one', 'two'].map((id) => ({ id, token: id, name: `${id}.pdf`, path: `\\\\server\\jobs\\${id}.pdf`, savedAt: Date.now(), stamp: { mtime: 1, size: 1 } }));
          if (m.cmd === 'fileInfo') return null; // (as Windows answers for a place that isn't allowed, or a file that's gone)
          if (m.cmd === 'save') { window.__saves.push(m.path ? 'there' : 'picked'); return { name: 'copy.pdf', path: 'C:\\jobs\\copy.pdf' }; }
          if (m.cmd !== 'recoveryReopen') return undefined;
          window.__asked.push(m.ids.join());
          await new Promise((go) => { window.__answer = go; });
          if (fails) throw new Error('No');
          return no;
        },
      };
    }, [win, fails, no]);
    await p.route('**/__file/*', (route) => { read.push(route.request().url().split('/').pop()); return route.fulfill({ body: PDF }); });
    await p.goto('http://127.0.0.1:8765/index.html');
    await p.waitForSelector('#recoverDlg[open]');
    return { p, read, said, asked: () => p.evaluate(() => window.__asked.join(' | ')), tabs: () => p.$$eval('#tabbar .tab', (l) => l.map((x) => x.textContent.trim()).filter((x) => /one|two/.test(x)).length) };
  }
  const opened = (t) => t.p.waitForFunction(() => /Recovered/.test(document.querySelector('#hint').textContent));

  for (const fails of [false, true]) {
    const t = await start({ fails });
    check(await t.asked() === '', 'nothing is asked while the offer is up');
    await t.p.click('#recoverDlg button[value=ok]');
    await t.p.waitForFunction(() => window.__asked.length);
    await t.p.waitForTimeout(500);
    check(await t.asked() === 'one,two' && !t.read.length, 'Reopen: the app is asked once about both, and no copy is read yet', `read ${t.read.length}`);
    await t.p.evaluate(() => window.__answer());
    await opened(t);
    check(t.read.join() === 'one,two' && await t.tabs() === 2, fails ? 'the question fails: both open all the same' : 'once it\'s answered, both open');
    await t.p.context().close();
  }
  // The answer was no for one of them: Save asks where to, and doesn't say its file is gone.
  const no = await start({ no: ['two'] });
  await no.p.click('#recoverDlg button[value=ok]');
  await no.p.waitForFunction(() => window.__answer);
  await no.p.evaluate(() => window.__answer());
  await opened(no);
  await no.p.keyboard.press('Control+s');
  await no.p.waitForFunction(() => window.__saves.length);
  check(await no.p.evaluate(() => window.__saves.join()) === 'picked' && !no.said.some((x) => /no longer where/.test(x)), 'not there: Save opens Save As', no.said.join(' | '));
  await no.p.click('#tabbar .tab:has-text("one")');
  await no.p.waitForTimeout(500);
  await no.p.keyboard.press('Control+s');
  await no.p.waitForFunction(() => window.__saves.length > 1);
  check(await no.p.evaluate(() => window.__saves[1]) === 'there' && no.said.some((x) => /no longer where/.test(x)), 'one that\'s really gone is still said to be');
  await no.p.context().close();
  const later = await start();
  await later.p.click('#recoverDlg button[value=later]');
  await later.p.waitForTimeout(700);
  check(await later.asked() === '' && !later.read.length, 'Not now: nothing is asked or read');
  const mac = await start({ win: false });
  await mac.p.click('#recoverDlg button[value=ok]');
  await opened(mac);
  check(await mac.asked() === '' && await mac.tabs() === 2, 'on a Mac: both open, nothing is asked');

  await b.close();
  console.log(failed ? `${failed} failed` : 'All passed');
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
