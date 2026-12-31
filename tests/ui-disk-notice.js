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
  const form = fs.readFileSync(path.join(__dirname, 'fixtures/form-boxes.pdf'));
  const theirs = Buffer.concat([sample, Buffer.from('\n% a coworker\'s newer version')]);
  try {
    const start = async (name, pdf = sample) => {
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
        if (b?.cmd === 'fileInfo' && s.unreachable) return s.unreachable === 'null' ? route.fulfill({ json: { result: null } }) : route.abort();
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
      fs.writeFileSync(s.file, pdf);
      await page.evaluate(([x, f]) => window.planmark.openBytes(new Uint8Array(x), f.split('/').pop(), { path: f }), [[...pdf], s.file]);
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
    // (the page's own request failing, and null, which is what the Mac and Windows apps answer then)
    for (const how of ['no answer', 'null']) {
      s = await start(`Unreachable ${how}`);
      const told = () => bar(s).then((t) => t.startsWith(`“Unreachable ${how}.pdf” was changed`));
      fs.writeFileSync(s.file, theirs);
      answer = await comeBack(s);
      s.unreachable = how;
      await s.page.evaluate(() => window.planmark.checkDiskNow());
      await answer();
      check(await told(), `a newer check that fails (${how}) doesn't throw away what an older one found`);
      await s.page.evaluate(() => window.planmark.checkDiskNow());
      check(await told(), `nor does a failed check (${how}) take a notice away`);
      await s.page.context().close();
    }

    // Reload while the file takes its time: work done meanwhile isn't dropped without asking.
    const reload = async (name, meanwhile, how = 'read', before = null, pdf = sample) => {
      const t = await start(name, pdf);
      await t.page.evaluate(() => window.planmark.save()); // (nothing unsaved)
      fs.writeFileSync(t.file, theirs);
      await t.page.evaluate(() => window.planmark.checkDiskNow());
      let go, asked;
      const wasAsked = new Promise((ok) => { asked = ok; });
      t.slowRead = { asked, go: new Promise((ok) => { go = ok; }) };
      if (before) await before(t);
      t.said.length = 0;
      await t.page.click('#dkReload');
      await wasAsked;
      t.asIs = t.said.length;
      await meanwhile(t);
      go(how);
      await t.page.waitForTimeout(1500);
      t.now = await t.page.evaluate(() => { const { state } = window.planmark; return { ids: state.items.map((it) => it.id), dirty: state.dirty, name: state.fileName, draft: state.draft?.pts?.length || 0, typed: state.textEdit ? document.querySelector('#teInput').value : null }; });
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

    // Work begun but not a markup yet: each click adds to the same drawing.
    const at = (t, q) => t.page.evaluate(([x, y]) => { const pv = window.planmark.state.pages[0]; const r = pv.el.getBoundingClientRect(); const v = pv.vp.convertToViewportPoint(x, y); return [r.left + v[0], r.top + v[1]]; }, q);
    const tap = async (t, ...q) => { await t.page.mouse.click(...await at(t, q)); await t.page.waitForTimeout(150); };
    const tool = (t, id) => t.page.evaluate((x) => { document.activeElement?.blur(); window.planmarkHost.command(`tool:${x}`); }, id);
    const begin = async (t) => { await tool(t, 'polyline'); await tap(t, 150, 250); await tap(t, 250, 250); };
    s = await reload('Going on', async (t) => { t.answers = [false]; await tap(t, 250, 350); await tap(t, 350, 350); }, 'read', begin);
    check(s.asIs === 1 && s.said.length === 2 && /while it was being read/.test(s.said[1]), `a polyline begun before and gone on with: asked at Reload, and again for the new points (${s.asIs} + ${s.said.length - s.asIs})`);
    check(s.now.draft === 5, `Cancel keeps every point (${s.now.draft - 1} clicked)`);
    await s.page.context().close();

    s = await reload('Only moved', async (t) => { await t.page.mouse.move(...await at(t, [300, 300])); }, 'read', begin);
    check(s.asIs === 1 && s.said.length === 1 && !s.now.draft, `only the pointer moved: asked once (${s.said.length})`);
    await s.page.context().close();

    const editText = async (t) => {
      const q = await t.page.evaluate(async () => { const c = await (await window.planmark.state.pdf.getPage(1)).getTextContent(); const i = c.items.find((x) => x.str.trim().length > 6 && x.transform[1] === 0); return [i.transform[4] + i.width / 2, i.transform[5] + i.height / 3]; });
      await tool(t, 'edittext'); await tap(t, ...q); await t.page.waitForTimeout(500);
    };
    s = await reload('Text edit', async (t) => { t.answers = [false]; await editText(t); await t.page.fill('#teInput', 'Words typed meanwhile'); });
    check(s.asIs === 0 && s.said.length === 1 && s.now.typed === 'Words typed meanwhile', `the PDF's own text being edited: asked, and the words are kept (${s.said.length} asked, ${s.now.typed})`);
    await s.page.context().close();

    for (const [what, sel, change] of [['font', '#teFont', (t) => t.page.selectOption('#teFont', 'std:Courier')], ['color', '#teColor', (t) => t.page.fill('#teColor', '#ff0000')]]) {
      let was;
      s = await reload(`Text ${what}`, async (t) => { t.answers = [false]; was = await t.page.inputValue(sel); await change(t); }, 'read', editText);
      const is = await s.page.inputValue(sel);
      check(s.asIs === 1 && s.said.length === 2 && s.now.typed !== null && is !== was, `only the ${what} changed in a text edit already begun: asked again, and it's kept (${s.asIs} + ${s.said.length - s.asIs}, ${was} to ${is})`);
      await s.page.context().close();
    }

    // Typed in a form field, or a markup's box in a panel, and not left yet: it isn't in the document so far.
    const field = '.formlayer input.ff:not([disabled])';
    const typeIn = async (t) => { t.answers = [false]; await t.page.locator(field).first().click(); await t.page.keyboard.type('Typed meanwhile'); };
    s = await reload('Form', typeIn, 'read', null, form);
    const values = () => s.page.evaluate(() => JSON.stringify(window.planmark.state.formValues));
    check(s.asIs === 0 && s.said.length === 1 && /while it was being read/.test(s.said[0]) && /Typed meanwhile/.test(await values()) && s.now.dirty, `a form field being typed in: asked, and the words are kept, unsaved (${s.said.length} asked)`);
    await s.page.context().close();

    // A box in Details for the PDF's own field: leaving it starts a change to the file, which mustn't come after
    // the PDF is closed (it would be made in whichever one is in front).
    const other2 = path.join(dir, 'Behind.pdf');
    fs.writeFileSync(other2, form);
    const behind = async (t) => {
      await t.page.evaluate(([x, f]) => window.planmark.openBytes(new Uint8Array(x), 'Behind.pdf', { path: f }), [[...form], other2]);
      await t.page.locator('.tab:visible', { hasText: t.file.split('/').pop() }).first().click();
      await t.page.waitForTimeout(500);
      const press = (sel) => t.page.evaluate((q) => { document.querySelector(q).click(); }, sel);
      await press('.rail [data-tab="fields"]');
      await t.page.waitForSelector('#flTools [data-fdesign]', { state: 'attached' });
      await press('#flTools [data-fdesign]');
      await t.page.waitForSelector('#flTree .fi[data-wid][title="To fill in"]', { state: 'attached' });
      await press('#flTree .fi[data-wid][title="To fill in"]');
      await press('.rail [data-tab="props"]');
      await t.page.waitForSelector('#pwTip', { state: 'attached' });
      await t.page.waitForTimeout(500);
    };
    const tip = async (t) => { await t.page.evaluate(() => document.querySelector('#pwTip').focus()); await t.page.keyboard.type('Tip'); };
    const jobs = (t) => t.page.evaluate(() => { window.__jobs = []; new MutationObserver(() => { const b = document.querySelector('#busyText').textContent; if (b) window.__jobs.push(b); }).observe(document.querySelector('#busyText'), { childList: true }); });
    s = await reload('Details', async (t) => { t.answers = [false]; await tip(t); }, 'read', behind, form);
    check(s.said.length === 1 && await s.page.inputValue('#pwTip') === 'Tip', `typing in a field's Details: asked, and it's still there (${s.said.length} asked)`);
    await s.page.context().close();

    s = await reload('Details dropped', async (t) => { t.answers = [true]; await jobs(t); await tip(t); }, 'read', behind, form);
    const ran = await s.page.evaluate(() => window.__jobs);
    check(s.said.length === 1 && !s.now.dirty && !ran.some((x) => /field/.test(x)), `OK drops it: no change to a field is started, here or in the PDF behind (${ran.join(', ')})`);
    await s.page.context().close();

    // A page change still going on when the file has been read.
    s = await reload('Pages', async (t) => { t.answers = [false]; await t.page.evaluate(() => { window.planmark.movePageForTest(0, 3); }); }, 'read', behind, form);
    const pages = await s.page.evaluate(() => [window.planmark.state.fileName, window.planmark.state.items.find((it) => it.id === 'mine')?.page]);
    check(s.said.length === 1 && s.now.dirty && pages.join() === 'Pages.pdf,3', `a page change under way is done first, then asked about (${s.said.length} asked, ${pages.join(', ')})`);
    await s.page.context().close();

    s = await reload('Form left alone', async (t) => { await t.page.locator(field).first().click(); }, 'read', null, form);
    check(s.said.length === 0, 'in a form field with nothing typed: reloaded without asking');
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
