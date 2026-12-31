// UI check: "was changed outside PlanMark" is only said about the file that's open. The check starts when
// PlanMark comes back to the front, so also when a Save window closes, and its answer can come after the
// save: then it was about the old file (or its old version), not the one just saved.
// Run with serve.py running: node tests/ui-disk-notice.js
const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');
(async () => {
  const fail = [];
  const check = (ok, what) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`); if (!ok) fail.push(what); };
  const dir = fs.mkdtempSync(path.join(__dirname, '.tmp-disk-notice-'));
  const browser = await chromium.launch();
  const sample = fs.readFileSync(path.join(__dirname, '../samples/sample-plan.pdf'));
  const theirs = Buffer.concat([sample, Buffer.from('\n% a coworker\'s newer version')]);
  try {
    const start = async (name) => {
      const page = await (await browser.newContext({ viewport: { width: 1400, height: 900 } })).newPage();
      const s = { page, file: path.join(dir, `${name}.pdf`), copy: path.join(dir, `${name} copy.pdf`), hold: null, said: [], answers: [] };
      // The Save window answers with the copy's name; an answer about a file can be held back.
      await page.route('**/__host', async (route) => {
        const b = route.request().postDataJSON();
        if (b?.cmd === 'save' && !b.path) return route.continue({ postData: JSON.stringify({ ...b, path: s.copy }) });
        if (b?.cmd === 'fileInfo' && s.hold && b.path === s.file) {
          const held = s.hold;
          s.hold = null;
          const res = await route.fetch(); // (what the disk says now, handed over later)
          held.asked();
          await held.go;
          return route.fulfill({ response: res });
        }
        if (b?.cmd === 'fileInfo' && s.unreachable) return route.abort();
        if (b?.cmd === 'fileToken' && s.slowRead && b.path === s.file) {
          const slow = s.slowRead;
          s.slowRead = null;
          slow.asked();
          if (await slow.go === 'fail') return route.abort();
        }
        return route.continue();
      });
      page.on('dialog', (d) => { s.said.push(d.message()); if (s.answers.shift() ?? true) d.accept(); else d.dismiss(); });
      await page.goto('http://127.0.0.1:8765/index.html');
      await page.waitForTimeout(800);
      if (await page.$('#recoverDlg[open]')) await page.click('#recoverDlg button[value=later]');
      fs.writeFileSync(s.file, sample);
      await page.evaluate(([x, f]) => window.planmark.openBytes(new Uint8Array(x), f.split('/').pop(), { path: f }), [[...sample], s.file]);
      await page.waitForTimeout(500);
      await page.evaluate(() => window.planmark.addItemForTest({ id: 'mine', type: 'rect', page: 0, rect: [100, 100, 200, 160], color: '#ff0000', width: 2, opacity: 1, layer: '' }));
      return s;
    };
    const bar = (s) => s.page.evaluate(() => (document.querySelector('#diskBar').hidden ? '' : document.querySelector('#dkText').textContent));
    // PlanMark comes to the front: the check has asked, and its answer waits until the returned function is called.
    const comeBack = async (s) => {
      let go, asked;
      const wasAsked = new Promise((r) => { asked = r; });
      s.hold = { asked, go: new Promise((r) => { go = r; }) };
      await s.page.evaluate(() => { window.planmark.checkDiskNow(); });
      await wasAsked;
      return async () => { go(); await s.page.waitForTimeout(500); };
    };

    let s = await start('Changed');
    fs.writeFileSync(s.file, theirs);
    await s.page.evaluate(() => window.planmark.checkDiskNow());
    check(/^“Changed\.pdf” was changed outside PlanMark/.test(await bar(s)), 'a coworker\'s change is still told');
    await s.page.context().close();

    // (the coworker's version lands while the save is being made: a browser then asks for the copy's name as the apps do)
    s = await start('Copied');
    await s.page.exposeFunction('coworkerSaves', () => fs.writeFileSync(s.file, theirs));
    await s.page.evaluate(() => { window.__tamperSave = async (bytes) => { window.__tamperSave = null; await window.coworkerSaves(); return bytes; }; });
    let answer = await comeBack(s);
    const saved = s.page.evaluate(() => window.planmark.save());
    await s.page.click('#conflictDlg[open] button[value=copy]');
    await saved;
    check(await s.page.evaluate(() => window.planmark.state.fileName) === 'Copied copy.pdf' && fs.existsSync(s.copy), 'saved as a copy');
    await answer();
    check(!await bar(s), `after saving a copy, nothing is said about the copy (${await bar(s) || 'no notice'})`);
    fs.writeFileSync(s.copy, theirs);
    await s.page.evaluate(() => window.planmark.checkDiskNow());
    check(/^“Copied copy\.pdf” was changed/.test(await bar(s)), 'a later change to the copy is told');
    await s.page.context().close();

    s = await start('Saved');
    answer = await comeBack(s);
    await s.page.evaluate(() => window.planmark.save());
    await answer();
    check(!fs.readFileSync(s.file).equals(sample) && !await bar(s), `after an ordinary save, your own save isn't taken for someone else's (${await bar(s) || 'no notice'})`);
    await s.page.context().close();

    s = await start('First');
    fs.writeFileSync(s.file, theirs);
    answer = await comeBack(s);
    await s.page.evaluate(([x, f]) => window.planmark.openBytes(new Uint8Array(x), 'Second.pdf', { path: f }), [[...sample], (() => { const f = path.join(dir, 'Second.pdf'); fs.writeFileSync(f, sample); return f; })()]);
    await s.page.waitForTimeout(500);
    await answer();
    check(!await bar(s), `with another PDF in front, nothing is said about that one (${await bar(s) || 'no notice'})`);
    await s.page.context().close();

    // Two checks at once: the older one's answer comes last, from before the coworker saved.
    s = await start('Late');
    answer = await comeBack(s);
    fs.writeFileSync(s.file, theirs);
    await s.page.evaluate(() => window.planmark.checkDiskNow());
    await answer();
    check(/^“Late\.pdf” was changed/.test(await bar(s)), 'an older check that answers late doesn\'t take the notice away');
    await s.page.context().close();

    // "Keep mine" is about the version the notice told of.
    s = await start('Kept');
    fs.writeFileSync(s.file, theirs);
    await s.page.evaluate(() => window.planmark.checkDiskNow());
    const when = fs.statSync(s.file).mtime;
    fs.writeFileSync(s.file, Buffer.concat([theirs, Buffer.from('\n% and newer still')]));
    fs.utimesSync(s.file, when, when); // (the same time, only the size tells)
    await s.page.click('#dkKeep');
    await s.page.waitForTimeout(500);
    check(/^“Kept\.pdf” was changed/.test(await bar(s)), 'Keep mine, with a still newer version there: that one is told too');
    await s.page.click('#dkKeep');
    await s.page.waitForTimeout(500);
    await s.page.evaluate(() => window.planmark.checkDiskNow());
    check(!await bar(s), 'Keep mine again: quiet about the version you were told of');
    s.page.evaluate(() => window.planmark.save()).catch(() => {});
    check(!!await s.page.waitForSelector('#conflictDlg[open]', { timeout: 5000 }).catch(() => null), 'saving still asks before replacing it');
    await s.page.context().close();

    // The notice belongs to its PDF: gone while another one is in front, back with it.
    s = await start('Theirs');
    const other = path.join(dir, 'Other.pdf');
    fs.writeFileSync(other, sample);
    await s.page.evaluate(([x, f]) => window.planmark.openBytes(new Uint8Array(x), 'Other.pdf', { path: f }), [[...sample], other]);
    await s.page.waitForTimeout(500);
    const tab = async (name) => { await s.page.locator('.tab:visible', { hasText: name }).first().click(); await s.page.waitForTimeout(500); };
    await tab('Theirs');
    fs.writeFileSync(s.file, theirs);
    await s.page.evaluate(() => window.planmark.checkDiskNow());
    const before = await bar(s);
    await tab('Other');
    check(/^“Theirs\.pdf”/.test(before) && !await bar(s), `another tab in front: no notice there (${await bar(s) || 'none'})`);
    await tab('Theirs');
    check(/^“Theirs\.pdf” was changed/.test(await bar(s)), 'back to its PDF: the notice is back');
    await s.page.click('#dkReload');
    await s.page.waitForTimeout(1500);
    const after = await s.page.evaluate(() => [window.planmark.state.fileName, window.planmark.state.items.some((it) => it.id === 'mine'), [...document.querySelectorAll('.tab')].map((t) => t.dataset.sid).length]);
    check(after[0] === 'Theirs.pdf' && !after[1] && after[2] === 2 && !await bar(s), `Reload opens their version, and the other PDF stays open (${after.join(', ')})`);
    await s.page.context().close();

    // A check that can't find out isn't an answer: not about a change seen by an older check, nor one already told.
    s = await start('Unreachable');
    fs.writeFileSync(s.file, theirs);
    answer = await comeBack(s);
    s.unreachable = true;
    await s.page.evaluate(() => window.planmark.checkDiskNow());
    await answer();
    check(/^“Unreachable\.pdf” was changed/.test(await bar(s)), 'a newer check that fails doesn\'t throw away what an older one found');
    await s.page.evaluate(() => window.planmark.checkDiskNow());
    check(/^“Unreachable\.pdf” was changed/.test(await bar(s)), 'nor does a failed check take a notice away');
    await s.page.context().close();

    // Reload while the file takes its time: work done meanwhile isn't dropped without asking.
    const reload = async (name, meanwhile, how = 'read') => {
      const t = await start(name);
      await t.page.evaluate(() => window.planmark.save()); // (nothing unsaved)
      fs.writeFileSync(t.file, theirs);
      await t.page.evaluate(() => window.planmark.checkDiskNow());
      let go, asked;
      const wasAsked = new Promise((ok) => { asked = ok; });
      t.slowRead = { asked, go: new Promise((ok) => { go = ok; }) };
      t.said.length = 0;
      await t.page.click('#dkReload');
      await wasAsked;
      t.asIs = t.said.length;
      await meanwhile(t);
      go(how);
      await t.page.waitForTimeout(1500);
      t.now = await t.page.evaluate(() => { const { state } = window.planmark; return { ids: state.items.map((it) => it.id), dirty: state.dirty, name: state.fileName }; });
      return t;
    };
    const draw = (t) => t.page.evaluate(() => window.planmark.addItemForTest({ id: 'meanwhile', type: 'rect', page: 0, rect: [250, 100, 350, 160], color: '#0000ff', width: 2, opacity: 1, layer: '' }));

    s = await reload('Kept work', async (t) => { t.answers = [false]; await draw(t); });
    check(s.asIs === 0 && s.said.length === 1 && /while it was being read/.test(s.said[0]), `a markup added while the file is read: asked before it's dropped (${s.said.length} asked)`);
    check(s.now.ids.includes('meanwhile') && s.now.dirty, `Cancel keeps the markup, still unsaved (${s.now.ids.join(', ')}; unsaved: ${s.now.dirty})`);
    check(/^“Kept work\.pdf” was changed/.test(await bar(s)), 'and the notice is back');
    await s.page.context().close();

    s = await reload('Dropped work', async (t) => { t.answers = [true]; await draw(t); });
    check(s.said.length === 1 && !s.now.ids.includes('meanwhile') && !s.now.dirty, 'OK reloads it all the same');
    await s.page.context().close();

    s = await reload('No work', async () => {});
    check(s.said.length === 0 && !s.now.ids.includes('mine') && !await bar(s), 'nothing changed meanwhile: reloaded without asking');
    await s.page.context().close();

    s = await reload('Saved meanwhile', async (t) => {
      await draw(t);
      const saving = t.page.evaluate(() => window.planmark.save());
      await t.page.click('#conflictDlg[open] button[value=overwrite]');
      await saving;
    });
    check(s.now.ids.includes('meanwhile') && !fs.readFileSync(s.file).equals(theirs), 'saved while the file is read: the older version read isn\'t opened over it');
    await s.page.context().close();

    s = await reload('Unreadable', draw, 'fail');
    check(s.said.length === 1 && /nothing was reloaded/.test(s.said[0]) && s.now.ids.includes('meanwhile') && s.now.dirty && !!await bar(s), 'the file can\'t be read: said so, and everything is as it was');
    await s.page.context().close();
  } catch (e) { check(false, e.message); } finally {
    await browser.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
  console.log(fail.length ? `${fail.length} failed` : 'All passed');
  process.exit(fail.length ? 1 : 0);
})();
