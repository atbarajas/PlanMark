// UI check: Return or Space in a window that just opened never presses its red button. A PDF changed by
// someone else isn't replaced, and recovery copies aren't deleted, by a key pressed too soon.
// Run with serve.py running: node tests/ui-safe-button.js
const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');
(async () => {
  const fail = [];
  const check = (ok, what) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`); if (!ok) fail.push(what); };
  const dir = fs.mkdtempSync(path.join(__dirname, '.tmp-safe-button-'));
  const browser = await chromium.launch();
  try {
    const sample = fs.readFileSync(path.join(__dirname, '../samples/sample-plan.pdf'));
    // (blue off: its blue button can't be pressed; no start: the browser starts on none of the buttons)
    for (const [key, how] of [['Enter'], ['Space'], ['Escape'], ['Enter', 'blue off'], ['Space', 'blue off'], ['Enter', 'no start']]) {
      const page = await (await browser.newContext({ viewport: { width: 1400, height: 900 } })).newPage();
      await page.goto('http://127.0.0.1:8765/index.html');
      await page.waitForTimeout(800);
      if (await page.$('#recoverDlg[open]')) await page.click('#recoverDlg button[value=later]');
      // A PDF with a new markup, saved by a coworker meanwhile; then Save.
      const file = path.join(dir, `${key} ${how || ''}.pdf`);
      if (how === 'blue off') await page.evaluate(() => { document.querySelector('#conflictDlg button.primary').disabled = true; });
      if (how === 'no start') await page.evaluate(() => { const d = document.querySelector('#conflictDlg'); const show = d.showModal; d.showModal = () => { show.call(d); document.activeElement.blur(); }; });
      fs.writeFileSync(file, sample);
      await page.evaluate(([x, f]) => window.planmark.openBytes(new Uint8Array(x), f.split('/').pop(), { path: f }), [[...sample], file]);
      await page.waitForTimeout(500);
      await page.evaluate(() => window.planmark.addItemForTest({ id: 'mine', type: 'rect', page: 0, rect: [100, 100, 200, 160], color: '#ff0000', width: 2, opacity: 1, layer: '' }));
      const theirs = Buffer.concat([sample, Buffer.from('\n% a coworker\'s newer version')]);
      fs.writeFileSync(file, theirs);
      page.evaluate(() => window.planmark.save()).catch(() => {});
      await page.waitForSelector('#conflictDlg[open]');
      await page.evaluate(() => { const d = document.querySelector('#conflictDlg'); d.addEventListener('close', () => { window.answered = d.returnValue; }, { once: true }); });
      await page.keyboard.press(key);
      await page.waitForTimeout(1200);
      check(fs.readFileSync(file).equals(theirs), `${key}${how ? ` (${how})` : ''} at "This file changed since you opened it": their version is still there`);
      const v = await page.evaluate(() => window.answered);
      const none = key === 'Escape' || how === 'blue off';
      check(none ? v !== 'overwrite' && v !== 'copy' : v === 'copy', `${key} there: ${none ? 'nothing is saved' : 'yours is saved as a copy'} (${v || 'closed'})`);
      await page.context().close();
    }
    // The recovery window, with a copy waiting (stand-in answers, so no real copy is touched).
    for (const key of ['Enter', 'Space']) {
      const page = await (await browser.newContext({ viewport: { width: 1400, height: 900 } })).newPage();
      const asked = [];
      await page.route('**/__host', async (route) => {
        const b = route.request().postDataJSON();
        if (!/^recovery/.test(b?.cmd || '')) return route.continue();
        asked.push(b.cmd);
        return route.fulfill({ json: { result: b.cmd === 'recoveryList' ? [{ id: 'x', name: 'Lost.pdf', savedAt: Date.now() }] : null } });
      });
      await page.goto('http://127.0.0.1:8765/index.html');
      const open = await page.waitForSelector('#recoverDlg[open]', { timeout: 8000 }).catch(() => null);
      check(!!open, 'the recovery window opens');
      if (open) {
        await page.keyboard.press(key);
        await page.waitForTimeout(500);
        check(await page.evaluate(() => document.querySelector('#recoverDlg').returnValue) === 'ok', `${key} at "Recover unsaved work?": reopened, not deleted (${asked.join()})`);
      }
      await page.context().close();
    }
  } catch (e) { check(false, `stopped: ${e.message.split('\n')[0]}`); } finally {
    await browser.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
  console.log(fail.length ? `${fail.length} failed` : 'all passed');
  process.exit(fail.length ? 1 : 0);
})();
