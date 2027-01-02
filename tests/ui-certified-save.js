// Saving a PDF that's certified, or whose password allows only form fill-in, clicked through in the real app:
// filling in its form and saving writes no markup or legend again (also an older PDF's, which PlanMark would
// write differently today), a changed markup or pay item isn't saved into it, and Save As makes a copy.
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
    p.on('dialog', async (d) => { said.push(d.message()); await d.accept(d.type() === 'prompt' ? d.defaultValue() : undefined); });
    await p.addInitScript(() => {
      window.__saves = [];
      const dev = async (m) => { const r = await (await fetch('/__host', { method: 'POST', body: JSON.stringify(m) })).json(); if (r.error) throw new Error(r.error); return r.result; };
      window.planmarkWinHost = { postMessage: async (m) => {
        if (['idList', 'idCreate', 'sign', 'verifySig', 'certTrust'].includes(m.cmd)) return dev(m);
        if (m.cmd === 'save') { window.__asked = { ...m, data: null }; if (window.__refuse) throw new Error(window.__refuse); window.__saves.push(m.data); return { name: m.name, path: '/tmp/certified.pdf' }; }
        if (m.cmd === 'recoverySave') window.__copy = m;
        if (m.cmd === 'moveTab') { window.__moved = m; return window.__stay ? null : 'new'; }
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
      if (kind.includes('layers')) { // (a drawing layer, "Water", or two)
        const L = await import('/vendor/pdf-lib.esm.min.js');
        const d = await L.PDFDocument.load(from, { updateMetadata: false });
        const ocg = d.context.register(d.context.obj({ Type: 'OCG', Name: L.PDFString.of('Water') }));
        const all = kind.includes('two') ? [ocg, d.context.register(d.context.obj({ Type: 'OCG', Name: L.PDFString.of('Sewer') }))] : [ocg];
        d.catalog.set(L.PDFName.of('OCProperties'), d.context.obj({ OCGs: all, D: { Order: [...all] } }));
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
      const out = S.fillSignature(prep, Uint8Array.from(atob(cms), (c) => c.charCodeAt(0)));
      if (kind.includes('unread')) { // (what it allows, written as words instead of a list: PlanMark can't read that)
        const all = Array.from(out, (c) => String.fromCharCode(c)).join('');
        const at = all.lastIndexOf('/Reference');
        out[all.indexOf('[', at)] = 0x28;
        out[all.indexOf(']', at)] = 0x29;
      }
      return [...out];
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
  // What PlanMark keeps with the document itself: nothing of it goes in with the form.
  const rest = (p, bytes) => p.evaluate(async (bytes) => { // the PDF's own list of what it has, without its form
    const L = await import('/vendor/pdf-lib.esm.min.js');
    const d = await L.PDFDocument.load(new Uint8Array(bytes), { updateMetadata: false });
    return { has: d.catalog.entries().filter(([k]) => String(k) !== '/AcroForm').map(([k, v]) => `${k} ${v}`).sort().join(), filled: d.getForm().getTextField('Inspector').getText() || '' };
  }, [...bytes]);
  let certified;
  {
    const t = await start('certify2');
    certified = t.file;
    const was = await rest(t.p, t.file);
    await t.fill('Filled in');
    await t.p.evaluate(() => document.activeElement?.blur());
    const head = t.p.locator('#mtHead th', { hasText: 'Subject' }).first();
    if (!(await head.isVisible())) { await t.p.keyboard.press('Alt+l'); await t.p.waitForTimeout(600); }
    await head.click();
    await t.p.waitForTimeout(600);
    check(await t.p.evaluate(() => !!window.planmark.state.listView?.sort), 'the Markups List is sorted');
    await t.save();
    const now = await rest(t.p, await t.last());
    check(await t.saves() === 1 && now.filled === 'Filled in' && now.has === was.has, 'sorted and filled in: only the form is saved', JSON.stringify([was, now]));
    await t.p.evaluate(() => window.planmarkHost.command('payItems'));
    await t.p.waitForTimeout(500);
    await t.p.locator('#payItemsDlg button', { hasText: 'Add' }).first().click();
    await t.p.locator('#payItemsDlg tbody input').nth(0).fill('1');
    await t.p.locator('#payItemsDlg tbody input').nth(1).fill('Pipe');
    await t.p.locator('#payItemsDlg button[value=ok]').click();
    await t.p.waitForTimeout(400);
    await t.save();
    check(await t.saves() === 1 && /changes to its pay items can't be saved into it/.test(t.said.at(-1)), 'a pay item isn\'t saved into it, and PlanMark says so', t.said.at(-1));
    await t.save('Control+Shift+s');
    const copy = await rest(t.p, await t.last());
    check(await t.saves() === 2 && /PMPayItems/.test(copy.has) && copy.filled === 'Filled in', 'Save As makes a copy with it, once agreed to', JSON.stringify([copy, t.said.at(-1)]));
    await t.fill('And again');
    await t.save();
    check(await t.saves() === 3 && (await rest(t.p, await t.last())).filled === 'And again', 'and the copy\'s form saves as usual', t.said.at(-1));
    await t.p.close();
  }
  // Layers: which ones show just isn't kept, anything else is refused, and kept in a copy.
  const layers = (p, bytes) => p.evaluate(async (bytes) => {
    const L = await import('/vendor/pdf-lib.esm.min.js');
    const N = (k) => L.PDFName.of(k);
    const d = await L.PDFDocument.load(new Uint8Array(bytes), { updateMetadata: false });
    const oc = d.catalog.lookup(N('OCProperties'));
    const names = (a) => (a?.asArray() || []).map((r) => d.context.lookup(r).lookup(N('Name')).decodeText());
    return { names: names(oc.lookup(N('OCGs'))).join(), locked: names(oc.lookup(N('D')).lookup(N('Locked'))).join(), off: names(oc.lookup(N('D')).lookup(N('OFF'))).join(),
      usage: String(d.context.lookup(oc.lookup(N('OCGs')).get(0)).lookup(N('Usage')) || ''), filled: d.getForm().getTextField('Inspector').getText() || '' };
  }, [...bytes]);
  const act = async (p, name, what, to) => { await p.evaluate((to) => { window.prompt = () => to; }, to); await p.hover(`#lyList li[data-layer="${name}"]`); await p.click(`#lyList li[data-layer="${name}"] [data-act=${what}]`); };
  for (const [what, change, has, kind = 'certify2 layers'] of [
    ['hidden', (p) => p.click('#lyList li[data-layer="Water"] [data-act=eye]'), null],
    ['left out of printing', (p) => p.click('#lyList li[data-layer="Water"] [data-opt=print]'), (l) => /PrintState \/OFF/.test(l.usage)],
    ['left out of exporting', (p) => p.click('#lyList li[data-layer="Water"] [data-opt=export]'), (l) => /ExportState \/OFF/.test(l.usage)],
    ['renamed', (p) => act(p, 'Water', 'rename', 'Sewer'), (l) => l.names === 'Sewer'],
    ['renamed and back', async (p) => { await act(p, 'Water', 'rename', 'Sewer'); await act(p, 'Sewer', 'rename', 'Water'); }, null],
    // (the same names as before, but not on the same parts of the drawing)
    ['and another that swapped names', async (p) => { await act(p, 'Water', 'rename', 'Old'); await act(p, 'Sewer', 'rename', 'Water'); await act(p, 'Old', 'rename', 'Sewer'); }, (l) => l.names === 'Sewer,Water', 'certify2 layers two'],
    ['deleted, and a new one with its name', async (p) => { await act(p, 'Water', 'delete', 'Water'); await p.click('#lyNew'); }, (l) => l.names === 'Water'],
    ['locked', (p) => p.click('#lyList li[data-layer="Water"] [data-opt=locked]'), (l) => l.locked === 'Water'],
    ['a new one', (p) => p.click('#lyNew'), (l) => l.names === 'Water,Layer 2'],
  ]) {
    const t = await start(kind);
    const was = await layers(t.p, t.file);
    await t.fill('Filled in');
    await t.p.evaluate(() => { document.activeElement?.blur(); document.querySelector('[data-ltab="layers"]').click(); });
    await t.p.waitForTimeout(500);
    await change(t.p);
    await t.p.waitForTimeout(400);
    await t.save();
    if (!has) {
      const now = await t.saves() && await layers(t.p, await t.last());
      check(now && now.filled === 'Filled in' && JSON.stringify({ ...now, filled: '' }) === JSON.stringify(was), `a layer ${what}: only the form is saved`, JSON.stringify([was, now, t.said]));
    } else {
      check(await t.saves() === 0 && /changes to its layers can't be saved/.test(t.said.at(-1)) && await t.p.evaluate(() => window.planmark.state.dirty), `a layer ${what}: not saved into it, and PlanMark says so`, t.said.at(-1));
      await t.p.evaluate(async () => { window.__stay = true; await window.planmarkHost.moveAllTo(2); });
      check(JSON.stringify(await t.p.evaluate(() => window.__moved.notAllowed)) === '["layers"]', `a layer ${what}: another window is told of it`, JSON.stringify(await t.p.evaluate(() => window.__moved?.notAllowed)));
      // (the original picked in the Save As window: the app refuses, and nothing is taken as saved)
      await t.p.evaluate(() => { window.planmark.state.fileHandle = { path: '/tmp/original.pdf' }; window.__refuse = 'the signed PDF itself'; });
      await t.save('Control+Shift+s');
      const asked = await t.p.evaluate(() => window.__asked);
      check(asked.keep === '/tmp/original.pdf' && !asked.path && asked.name === 'certified - copy.pdf' && await t.p.evaluate(() => window.planmark.state.dirty && window.planmark.state.fileHandle.path === '/tmp/original.pdf'), `a layer ${what}: the copy may not replace the signed PDF`, JSON.stringify(asked));
      await t.p.evaluate(() => { window.__refuse = ''; });
      await t.save('Control+Shift+s');
      const copy = await t.saves() && await layers(t.p, await t.last());
      check(copy && has(copy) && copy.filled === 'Filled in' && !await t.p.evaluate(() => window.planmark.state.dirty), `a layer ${what}: kept in the copy`, JSON.stringify([copy, t.said.at(-1)]));
    }
    await t.p.close();
  }
  // Unsaved changes that come back after a crash, or go to another window with their tab: the PDF there still knows
  // what its signature doesn't allow. (A new window here, given what this one handed the app.)
  for (const how of ['recovered', 'from an older version\'s copy', 'stopped halfway through a new copy', 'moved to another window']) for (const change of ['only filled in', 'a pay item', 'a markup']) {
    if (how.includes('older') && change === 'a markup') continue;
    const half = how.includes('halfway'); // (the new PDF was written, and what it says of it wasn't: the copy before had only the form)
    if (half && change !== 'a markup') continue;
    const t = await start('certify2');
    await t.p.evaluate(() => { window.planmark.state.fileHandle = { path: '/tmp/original.pdf' }; });
    await t.fill('Filled in');
    const copied = async () => { await t.p.evaluate(async () => { const m = await import('/src/recovery.js'); m.COPY.latest = 3000; m.COPY.most = 3000; }); for (let i = 0; i < 150 && !await t.p.evaluate(() => !!window.__copy); i++) await t.p.waitForTimeout(200); return t.p.evaluate(() => { const c = window.__copy; window.__copy = null; return c; }); };
    if (half) await t.p.evaluate(() => document.activeElement?.blur());
    const before = half ? await copied() : null;
    await t.p.evaluate((change) => {
      const s = window.planmark.state;
      if (change === 'a pay item') { s.payItems = [{ no: '1', desc: 'Pipe', unit: 'LF', price: 10, qty: 5 }]; s.payItemsDirty = true; }
      document.activeElement?.blur();
    }, change);
    if (change === 'a markup') { await t.draw(); await t.p.evaluate(() => { window.planmark.state.editSeq++; }); } // (an edit, so a new copy is due)
    if (how.includes('moved')) await t.p.evaluate(() => window.planmarkHost.moveAllTo(2));
    const given = how.includes('moved') ? await t.p.evaluate(() => window.__moved) : await copied();
    if (half) {
      check(before.meta.notAllowed.length === 0 && given.meta.notAllowed.join() === 'markups' && before.data !== given.data, `${how}: the two copies differ in what they say`, JSON.stringify([before.meta, given.meta]));
      given.meta = before.meta;
    }
    await t.p.close();
    const p = await (await b.newContext({ viewport: { width: 1400, height: 900 } })).newPage();
    const said = [];
    p.on('dialog', async (d) => { said.push(d.message()); await d.accept(); });
    await p.route('**/__file/brought', (r) => r.fulfill({ body: Buffer.from(given.data, 'base64'), contentType: 'application/pdf' }));
    const stamp = { mtime: 1000, size: 10 }; // (the file's there, and hasn't changed since: the apps say so, and PlanMark hands it on)
    const copy = given.cmd === 'recoverySave' ? { ...given.meta, stamp, id: given.id, token: 'brought' } : null;
    if (how.includes('older')) delete copy.notAllowed;
    await p.addInitScript((copy) => {
      window.__saves = [];
      window.planmarkWinHost = { postMessage: async (m) => {
        if (m.cmd === 'recoveryList') return copy ? [copy] : [];
        if (m.cmd === 'fileInfo') return { mtime: 1000, size: 10 };
        if (m.cmd === 'moveTab') window.__moved = m;
        if (m.cmd === 'save') { window.__asked = { ...m, data: null }; window.__saves.push(m.data); return { name: m.name, path: m.path || '/tmp/copy.pdf', mtime: 1000, size: 10 }; } // (with its version, as both apps say it)
        return undefined;
      } };
    }, copy);
    await p.goto(URL);
    if (copy) { await p.waitForSelector('#recoverDlg[open]'); await p.click('#recoverDlg button[value=ok]'); } else {
      await p.waitForTimeout(800);
      await p.evaluate((f) => window.planmarkHost.open(f), { name: given.name, path: given.path, token: 'brought', dirty: given.dirty, stamp, notAllowed: given.notAllowed }); // (as both apps hand it on)
    }
    await p.waitForTimeout(2000);
    const press = async (key) => { await p.evaluate(() => document.activeElement?.blur()); await p.keyboard.press(key); await p.waitForTimeout(1500); };
    const saves = () => p.evaluate(() => window.__saves.length);
    await press('Control+s');
    const name = `${how}, ${change}`;
    if (change === 'only filled in' && !how.includes('older')) check(await saves() === 1 && await p.evaluate(() => window.__asked.path) === '/tmp/original.pdf', `${name}: saved over the signed PDF as usual`, said.at(-1));
    else {
      check(await saves() === 0 && /can('t)? be saved into it/.test(said.at(-1)) && await p.evaluate(() => window.planmark.state.dirty), `${name}: not saved over the signed PDF, and PlanMark says so`, JSON.stringify([await saves(), said.at(-1)]));
      await p.evaluate(() => window.planmarkHost.moveAllTo(2)); // (and on to one more window, which doesn't take it)
      check(JSON.stringify(await p.evaluate(() => window.__moved.notAllowed)) === JSON.stringify([how.includes('older') || half ? 'contents' : change === 'a markup' ? 'markups' : 'pay items']), `${name}: and that goes on with the PDF`, JSON.stringify(await p.evaluate(() => window.__moved?.notAllowed)));
      await press('Control+Shift+s');
      check(await saves() === 1 && await p.evaluate(() => window.__asked.keep === '/tmp/original.pdf' && !window.__asked.path && !window.planmark.state.dirty), `${name}: Save As makes a copy`, said.at(-1));
      await press('Control+s');
      check(await saves() === 2, `${name}: and the copy saves as usual`, said.at(-1));
    }
    await p.close();
  }
  // A sheet of a set that has pay items: filling in its form is enough to offer them in Bluebeam's Pay Item column.
  {
    const dir = path.join(__dirname, 'tmp', `certified-${process.pid}`);
    fs.mkdirSync(dir, { recursive: true });
    const [pdf, set] = [path.join(dir, 'Form.pdf'), path.join(dir, 'Job.planmarkset')];
    fs.writeFileSync(pdf, Buffer.from(certified));
    fs.writeFileSync(set, JSON.stringify({ planmarkSet: 1, name: 'Job', payItems: [{ no: '1', desc: 'Pipe', unit: 'LF', price: 10, qty: 5 }],
      sheets: [{ id: 's1', number: 'C-1', title: 'Form', versions: [{ id: 'v1', file: 'Form.pdf', page: 0, rev: '0' }] }] }));
    const p = await (await b.newContext({ viewport: { width: 1400, height: 900 } })).newPage();
    const said = [];
    p.on('dialog', async (d) => { said.push(d.message()); await d.accept(); });
    await p.goto(URL);
    await p.waitForTimeout(800);
    if (await p.locator('button[value=later]').isVisible()) { await p.locator('button[value=later]').click(); await p.waitForTimeout(300); }
    await p.evaluate((s) => window.planmark.loadSetForTest(s), set);
    await p.click('[data-ltab="sets"]');
    await p.click('#dsList li.sheet[data-sheet="s1"]');
    await p.waitForTimeout(2500);
    const f = p.locator('.formlayer [title="Inspector"], [title="Inspector"]').first();
    await f.fill('Filled in');
    await f.dispatchEvent('change');
    await p.waitForTimeout(200);
    await p.evaluate(() => document.activeElement?.blur());
    await p.keyboard.press('Control+s');
    await p.waitForTimeout(1500);
    const [was, now] = [await rest(p, certified), await rest(p, fs.readFileSync(pdf))];
    check(now.filled === 'Filled in' && now.has === was.has, 'a sheet of a set with pay items: only the form is saved', JSON.stringify([was, now, said]));
    if (process.env.OUT) fs.copyFileSync(pdf, path.join(process.env.OUT, 'set.pdf'));
    fs.rmSync(dir, { recursive: true });
    await p.close();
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
  // Words still being typed in a form field (the cursor is in it): saving takes them along, and closing asks.
  {
    const t = await start('certify2');
    const field = t.p.locator('.formlayer input[title="Inspector"]').first();
    const at = () => t.p.evaluate(() => ({ dirty: window.planmark.state.dirty, typing: document.activeElement?.title === 'Inspector', tabs: document.querySelectorAll('#tabbar [data-sid]').length }));
    const command = (name) => t.p.evaluate((name) => window.planmarkHost.command(name), name); // (a choice from the app's menu: the cursor stays in the field)
    await field.click();
    await t.p.keyboard.type('Typed');
    let now = await at();
    check(now.dirty && now.typing, 'typing in a form field: the PDF counts as changed at once', JSON.stringify(now));
    await command('save');
    await t.p.waitForTimeout(1500);
    now = await at();
    check((await t.look(await t.last())).filled === 'Typed' && !now.dirty && now.typing, 'saved while typing: the words are in the file, and the field keeps the cursor', JSON.stringify([now, t.said]));
    await t.p.keyboard.type(' more');
    await command('save');
    await t.p.waitForTimeout(1500);
    check((await t.look(await t.last())).filled === 'Typed more', 'typed on and saved again: all of it is in the file');
    await t.p.evaluate(() => document.activeElement.blur());
    await t.p.waitForTimeout(300);
    now = await at();
    check(!now.dirty, 'leaving the field afterwards changes nothing more', JSON.stringify(now));
    // Typed back to what the field said at first: there's no 'change' to go by then.
    await field.click();
    await t.p.keyboard.press('End');
    await t.p.keyboard.type('!');
    await command('save');
    await t.p.waitForTimeout(1500);
    await t.p.keyboard.press('Backspace');
    await t.p.evaluate(() => document.activeElement.blur());
    await t.p.waitForTimeout(300);
    check((await at()).dirty, 'typed back after a save: counts as changed');
    await t.save();
    check((await t.look(await t.last())).filled === 'Typed more', 'typed back after a save, and saved: the file says so too');
    // A recovery copy made meanwhile has the words as well.
    await field.click();
    await t.p.keyboard.type('Kept ');
    await t.p.evaluate(() => { window.__copy = null; });
    await t.p.waitForFunction(() => window.__copy, null, { timeout: 30000 }).catch(() => {});
    const copy = await t.p.evaluate(() => window.__copy?.data);
    now = await at();
    check(!!copy && /Kept/.test((await t.look(Buffer.from(copy, 'base64'))).filled) && now.typing, 'a recovery copy made while typing has the words, and the field keeps the cursor', JSON.stringify([!!copy, now]));
    // Closing the tab asks, as for any change; kept open, nothing typed is lost.
    await t.p.keyboard.type('again ');
    await t.p.evaluate(() => { window.__asks = []; window.confirm = (s) => { window.__asks.push(s); return false; }; });
    await command('closeTab');
    await t.p.waitForTimeout(500);
    const asks = await t.p.evaluate(() => window.__asks);
    check(asks.length === 1 && /unsaved changes/.test(asks[0]) && /again/.test(await field.inputValue()), 'closing the tab while typing asks first', JSON.stringify([asks, await at()]));
    await t.p.close();
  }
  // A change made while a save is still being written isn't in that file: the next save has to see it, to save
  // it where the signature allows markups, and to say so where it doesn't.
  for (const kind of ['none', 'certify2']) {
    const t = await start(kind);
    await t.fill('Filled in');
    await t.p.evaluate(() => {
      window.__tamperSave = (bytes) => new Promise((r) => { window.__write = () => { window.__tamperSave = null; r(bytes); }; });
      const S = window.planmark.state;
      S.sel = { id: 'box' };
    });
    await t.p.evaluate(() => document.activeElement?.blur());
    await t.p.keyboard.press('Control+s');
    await t.p.waitForFunction(() => window.__write);
    await t.p.keyboard.press('Delete');
    const open = () => t.p.evaluate(() => window.planmark.state.items.some((x) => x.id === 'box'));
    check(!(await open()) && await t.saves() === 0, `${kind}: a markup deleted while the PDF is being saved`);
    await t.p.evaluate(() => window.__write());
    await t.p.waitForFunction(() => window.__saves.length === 1 && !document.querySelector('.spinner')?.offsetParent);
    await t.p.waitForTimeout(500);
    const first = await t.look(await t.last());
    check(first.names.split(',').includes('box') && await t.p.evaluate(() => window.planmark.state.dirty), `${kind}: that save was made before it, and the PDF still counts as changed`, first.names);
    await t.save();
    if (kind === 'none') {
      const now = await t.look(await t.last());
      check(await t.saves() === 2 && !now.names.split(',').includes('box') && now.names.split(',').length === first.names.split(',').length - 1, 'none: the next save takes it out of the file', `${first.names} / ${now.names}`);
    } else check(await t.saves() === 1 && t.said.some((s) => /no markup changes can be saved into it/.test(s)) && await t.p.evaluate(() => window.planmark.state.dirty), 'certify2: the next save says it can\'t be saved', t.said.at(-1));
    await t.p.close();
  }
  // A signature PlanMark can't read: the PDF is never saved over, and the panel says why.
  {
    const t = await start('certify2 unread');
    const said = t.said.join();
    check(/can't read its signature/.test(said), 'a signature that can\'t be read: said on opening', said);
    check(/can't read/.test(await t.p.locator('#sgSummary').textContent()), 'and in the Signatures panel');
    await t.draw();
    await t.p.evaluate(() => { window.planmark.markDirty(); window.planmark.state.fileHandle = { path: '/tmp/certified.pdf' }; });
    await t.save();
    check(await t.saves() === 0 && /can't read its signature, so no changes can be saved into it/.test(t.said.at(-1)), 'it isn\'t saved over', t.said.at(-1));
    await t.save('Control+Shift+s');
    check(await t.saves() === 1 && await t.p.evaluate(() => window.__asked.name !== 'certified.pdf' && !window.__asked.path), 'Save As makes a separate copy, under another name', await t.p.evaluate(() => JSON.stringify(window.__asked)));
    await t.p.close();
  }
  await b.close();
  console.log(failed ? `${failed} failed` : 'all passed');
  process.exit(failed ? 1 : 0);
})();
