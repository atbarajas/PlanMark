// Saving a PDF that's certified, or whose password allows only form fill-in, clicked through in the real app:
// filling in its form and saving writes no markup or legend again (also an older PDF's, which PlanMark would
// write differently today), a changed markup isn't saved into it, and Save As makes a copy.
// The app host is stood in for here, and the saved files are kept in the page.
// Run with `python3 serve.py` going, then: node tests/ui-certified-save.js   (OUT=folder keeps the files)
const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');

const URL = 'http://127.0.0.1:8765/index.html';
let failed = 0;
const check = (ok, name, info) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${!ok && info ? ` (${info})` : ''}`); if (!ok) failed++; };

(async () => {
  const b = await chromium.launch();
  const start = async (kind) => {
    const p = await (await b.newContext({ viewport: { width: 1400, height: 900 } })).newPage();
    p.on('pageerror', (e) => { console.log('page error:', e.message); failed++; });
    const said = [];
    p.on('dialog', async (d) => { said.push(d.message()); await d.accept(); });
    await p.addInitScript(() => {
      window.__saves = [];
      const dev = async (m) => { const r = await (await fetch('/__host', { method: 'POST', body: JSON.stringify(m) })).json(); if (r.error) throw new Error(r.error); return r.result; };
      window.planmarkWinHost = { postMessage: async (m) => {
        if (['idList', 'idCreate', 'sign', 'verifySig', 'certTrust'].includes(m.cmd)) return dev(m);
        if (m.cmd === 'save') { window.__saves.push(m.data); return { name: m.name, path: '/tmp/certified.pdf' }; }
        return undefined;
      } };
    });
    await p.goto(URL);
    await p.waitForTimeout(800);
    const later = p.locator('button[value=later]');
    if (await later.isVisible()) { await later.click(); await p.waitForTimeout(300); }
    const file = await p.evaluate(async (kind) => {
      const host = (m) => window.planmarkWinHost.postMessage(m);
      const S = await import('/src/sign.js');
      const b64 = (u) => btoa(Array.from(u, (c) => String.fromCharCode(c)).join(''));
      const plain = new Uint8Array(await (await fetch('/tests/fixtures/volumes-before-2027.pdf')).arrayBuffer());
      let from = plain, password = '';
      if (kind.includes('pages')) { // (a second page, with no markups to turn along)
        const L = await import('/vendor/pdf-lib.esm.min.js');
        const d = await L.PDFDocument.load(plain, { updateMetadata: false });
        d.addPage([600, 800]);
        from = await d.save();
      }
      if (kind.includes('password')) {
        const C = await import('/src/crypt.js');
        from = await C.encryptPdf(from, await C.newSecurity({ ownerPassword: 'Owner 2', P: C.permissionBits({ changes: kind.includes('only') ? 'none' : 'forms' }) | (kind.includes('pages') ? 8 : 0) }));
        if (kind === 'password') return [...from];
        password = 'Owner 2';
      }
      let ids = await host({ cmd: 'idList' });
      if (!ids.length) { await host({ cmd: 'idCreate', name: 'Test Engineer' }); ids = await host({ cmd: 'idList' }); }
      const prep = await S.prepareSignature(from, { page: 0, rect: [400, 700, 580, 760], name: ids[0].name, look: { lines: ['Signed'] }, lock: kind.split(' ')[0], password });
      const { cms } = await host({ cmd: 'sign', id: ids[0].id, data: b64(prep.toSign) });
      return [...S.fillSignature(prep, Uint8Array.from(atob(cms), (c) => c.charCodeAt(0)))];
    }, kind);
    await p.setInputFiles('#fileInput', { name: 'certified.pdf', mimeType: 'application/pdf', buffer: Buffer.from(file) });
    await p.waitForTimeout(2500);
    // Its markups as they are in a file: each one's object and what it says.
    const look = (bytes) => p.evaluate(async (bytes) => {
      const L = await import('/vendor/pdf-lib.esm.min.js');
      const C = await import('/src/crypt.js');
      const d = await L.PDFDocument.load((await C.decryptPdf(new Uint8Array(bytes))).bytes, { updateMetadata: false });
      const N = (k) => L.PDFName.of(k);
      const all = d.getPages()[0].node.lookup(N('Annots')).asArray().map((r) => [String(r), d.context.lookup(r)]).filter(([, a]) => String(a.get(N('Subtype'))) !== '/Widget');
      const nm = (a) => a.get(N('NM'))?.decodeText?.() || '';
      return { refs: all.map(([r, a]) => `${nm(a)} ${r}`).join(), names: all.map(([, a]) => nm(a)).join(), says: all.map(([, a]) => String(a)).join(), live: all.some(([, a]) => a.has(N('BSILegend'))),
        conv: all.find(([, a]) => nm(a) === 'vol')[1].lookup(N('Measure')).has(N('TargetUnitConversion')), filled: d.getForm().getTextField('Inspector').getText() || '' };
    }, [...bytes]);
    const saves = () => p.evaluate(() => window.__saves.length);
    const last = async () => { const x = Buffer.from(await p.evaluate(() => window.__saves.at(-1)), 'base64'); if (process.env.OUT) fs.writeFileSync(path.join(process.env.OUT, `${kind}-${await saves()}.pdf`), x); return x; };
    if (process.env.OUT) fs.writeFileSync(path.join(process.env.OUT, `${kind}-0.pdf`), Buffer.from(file));
    const save = async (key = 'Control+s') => { await p.evaluate(() => document.activeElement?.blur()); await p.keyboard.press(key); await p.waitForTimeout(1500); };
    const fill = async (t) => { const f = p.locator('.formlayer [title="Inspector"], [title="Inspector"]').first(); await f.fill(t); await f.dispatchEvent('change'); await p.waitForTimeout(200); };
    const draw = () => p.evaluate(() => { window.planmark.state.items.push({ id: 'later', type: 'rect', page: 0, rect: [60, 400, 160, 460], color: '#e03131', width: 2, subject: 'Later', created: '2026-12-02T10:00:00Z' }); });
    return { p, file, said, look, saves, last, save, fill, draw };
  };

  {
    const t = await start('certify2');
    const was = await t.look(t.file);
    check(!was.conv && !was.live, 'an older PDF, certified for form fill-in');
    for (const words of ['Filled in', 'And again']) {
      await t.fill(words);
      await t.save();
      const now = await t.look(await t.last());
      check(now.filled === words, `saved: ${words}`, now.filled);
      check(now.refs === was.refs && now.says === was.says && !now.live && !now.conv, 'its markups and legend are the same objects, unchanged', `${was.refs} / ${now.refs}`);
    }
    const n = await t.saves();
    check(n === 2, 'two saves', n);
    await t.draw();
    await t.save();
    check(await t.saves() === n && t.said.some((s) => /no markup changes can be saved into it/.test(s)), 'a new markup isn\'t saved into it', t.said.at(-1));
    await t.save('Control+Shift+s');
    const copy = await t.look(await t.last());
    check(await t.saves() === n + 1 && copy.names.endsWith('later'), 'Save As makes a copy with it, once agreed to', t.said.at(-1));
    await t.p.close();
  }
  {
    const t = await start('certify1');
    await t.fill('Filled in');
    await t.save();
    check(await t.saves() === 0 && t.said.some((s) => /no changes can be saved into it/.test(s)), 'certified with no changes allowed: nothing is saved into it', t.said.at(-1));
    await t.p.close();
  }
  {
    const t = await start('certify3');
    const was = await t.look(t.file);
    await t.fill('Filled in');
    await t.draw();
    await t.save();
    const now = await t.look(await t.last());
    const ours = (names) => names.split(',').filter((n) => n !== 'theirs').join().replace('hyd-n1', 'hyd~1'); // (the other app's markup is made PlanMark's on opening, and shown on top; a count is one markup a point)
    check(now.conv && now.live && ours(now.names) === `${ours(was.names)},later`, 'markups allowed: the volume and its legend are brought up to date, in their places', `${was.names} / ${now.names}`);
    await t.p.close();
  }
  {
    const t = await start('password');
    const was = await t.look(t.file);
    await t.fill('Filled in');
    await t.save();
    const now = await t.look(await t.last());
    check(now.filled === 'Filled in' && now.names === was.names && !now.conv && !now.live, 'a password that allows only form fill-in: the markups and legend stay as they were', JSON.stringify([now.filled, now.conv, now.live, t.said]));
    await t.p.close();
  }
  // Signed as well: the signature allows markups, the password doesn't.
  for (const kind of ['none password', 'certify3 password']) {
    const t = await start(kind);
    const was = await t.look(t.file);
    for (const words of ['Filled in', 'And again']) {
      await t.fill(words);
      await t.save();
      const now = await t.look(await t.last());
      check(now.filled === words && now.refs === was.refs && now.says === was.says && !now.conv && !now.live, `${kind}: saved “${words}”, the markups and legend are the same objects, unchanged`, JSON.stringify([now.filled, now.conv, now.live, t.said]));
    }
    const n = await t.saves();
    await t.draw();
    await t.save();
    check(await t.saves() === n && await t.p.locator('dialog[open]').count() === 1, `${kind}: a new markup asks for the permissions password, and nothing is saved`, t.said.at(-1));
    await t.p.close();
  }
  // Its password allows page changes but no markups: a page turned, saved, undone and saved again: it\'s turned back is as asked.
  {
    const t = await start('none password pages');
    const turn = async () => JSON.stringify(await t.p.evaluate(async (bytes) => {
      const L = await import('/vendor/pdf-lib.esm.min.js');
      const C = await import('/src/crypt.js');
      return (await L.PDFDocument.load((await C.decryptPdf(new Uint8Array(bytes))).bytes)).getPages()[1].getRotation().angle;
    }, [...await t.last()]));
    const was = await t.look(t.file);
    const same = async (what) => { const now = await t.look(await t.last()); check(now.refs === was.refs && now.says === was.says && !now.conv && !now.live, `${what}: the markups and legend are the same objects, unchanged`, JSON.stringify([now.conv, now.live])); return now; };
    await t.p.evaluate(() => { window.planmark.state.currentPage = 1; window.planmark.rotateForTest(90); });
    await t.p.waitForTimeout(1500);
    await t.save();
    check(await t.saves() === 1 && await turn() === '90', 'pages may change, markups may not: the turned page is saved', JSON.stringify([await turn(), t.said]));
    await same('turned');
    await t.p.click('#pgFirst');
    await t.p.waitForTimeout(800);
    await t.fill('Filled in');
    await t.save();
    check((await same('the form after it')).filled === 'Filled in' && await turn() === '90', 'the form is saved, and the page stays turned', await turn());
    for (let k = 0; k < 4 && await t.p.evaluate(() => window.planmark.state.pages[1].rotate) % 360; k++) { await t.p.evaluate(() => document.activeElement?.blur()); await t.p.keyboard.press('Control+z'); await t.p.waitForTimeout(1500); }
    await t.save();
    await same('turn undone');
    check(await t.saves() === 3 && await turn() === '0', 'undone and saved again: it\'s turned back', JSON.stringify([await t.saves(), await turn(), t.said]));
    await t.p.close();
  }
  // And one that allows page changes only: the turned page is saved, a filled-in field isn't.
  {
    const t = await start('none password pages only');
    const was = await t.look(t.file);
    await t.p.evaluate(() => { window.planmark.state.currentPage = 1; window.planmark.rotateForTest(90); });
    await t.p.waitForTimeout(1500);
    await t.save();
    const n = await t.saves();
    const now = n ? await t.look(await t.last()) : {};
    const angle = n && await t.p.evaluate(async (bytes) => {
      const L = await import('/vendor/pdf-lib.esm.min.js');
      const C = await import('/src/crypt.js');
      return (await L.PDFDocument.load((await C.decryptPdf(new Uint8Array(bytes))).bytes)).getPages()[1].getRotation().angle;
    }, [...await t.last()]);
    check(n === 1 && angle === 90 && now.refs === was.refs && now.says === was.says && !now.filled, 'only page changes allowed: the turned page is saved, with every markup as it was', JSON.stringify([n, angle, t.said]));
    for (let k = 0; k < 4 && await t.p.evaluate(() => window.planmark.state.pages[1].rotate) % 360; k++) { await t.p.evaluate(() => document.activeElement?.blur()); await t.p.keyboard.press('Control+z'); await t.p.waitForTimeout(1500); }
    await t.save();
    const back = await t.look(await t.last());
    check(await t.saves() === n + 1 && back.refs === was.refs && back.says === was.says, 'only page changes allowed: the turn undone is saved too', JSON.stringify(t.said));
    await t.p.click('#pgFirst');
    await t.p.waitForTimeout(800);
    await t.fill('Filled in');
    await t.save();
    check(await t.saves() === n + 1 && /don't allow filling in its form/.test(await t.p.locator('#pwDlg').innerText()) && await t.p.locator('#pwDlg[open]').count() === 1, 'only page changes allowed: with a field filled in, saving asks for the permissions password', JSON.stringify(t.said));
    await t.p.close();
  }
  await b.close();
  console.log(failed ? `${failed} failed` : 'all passed');
  process.exit(failed ? 1 : 0);
})();
