// UI check: what's changed while a PDF is being signed or time stamped isn't lost. The keyboard, pasting and the
// menus wait; a change that comes all the same (someone's in a live session, an AI app's) stops it before anything is
// written, or, if it comes while the file is being written, stays open in a tab of its own.
// The app host is stood in for, and holds its answer (a digital ID that asks, a slow time stamp server) until told.
// Run with serve.py running: node tests/ui-sign-changes.js [one of the cases below]
const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');

const PDF = path.join(__dirname, '..', 'samples', 'sample-plan.pdf');
let failed = 0;
const check = (ok, name, info) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${info ? ` (${info})` : ''}`); if (!ok) failed++; };

(async () => {
  const b = await chromium.launch();
  // (path: where the PDF is on disk; copy: a recovery copy to find; plain: no app stood in for, serve.py's own files)
  // disk: what's in the file by now, when a copy is found
  async function start({ path: at = null, copy = null, disk = null, stamp = null, plain = false } = {}) {
    const p = await (await b.newContext({ viewport: { width: 1400, height: 900 } })).newPage();
    p.setDefaultTimeout(20000);
    const said = [];
    p.on('pageerror', (e) => { console.log('page error:', e.message); failed++; });
    p.on('dialog', async (d) => { said.push(d.message()); await d.accept(); });
    await p.addInitScript(([copy, plain, disk, stamp]) => {
      localStorage.setItem('planmark.styleBar', JSON.stringify('top'));
      Object.assign(window, { __saves: [], __asked: [], __deleted: 0, __refused: 0, __pick: '/tmp/signed.pdf', __copy: null, __hold: null, __held: null });
      if (plain) return;
      if (copy && !copy.moved) window.__copies = [{ ...copy.meta, id: copy.id, token: 'copy' }];
      const dev = async (m) => { const r = await (await fetch('/__host', { method: 'POST', body: JSON.stringify(m) })).json(); if (r.error) throw new Error(r.error); return r.result; };
      window.planmarkWinHost = {
        postMessage: async (m) => {
          if (m.cmd === window.__hold) { window.__hold = null; await new Promise((go) => { window.__held = go; }); window.__held = null; }
          if (['idList', 'idCreate', 'sign', 'verifySig', 'tsa', 'certTrust', 'idCerts', 'signRaw'].includes(m.cmd)) return dev(m);
          if (m.cmd === 'save') {
            const to = m.path || window.__pick;
            // (as both apps do: the signed PDF this is a copy of isn't replaced by it)
            if (!m.path && [m.keep, ...(m.keepToo || [])].includes(to)) { window.__refused++; throw new Error(`“${to}” is the signed PDF itself, so the copy wasn't saved over it. Give the copy another name.`); }
            window.__saves.push(m.data); window.__asked.push(m.path || null); window.__expect = m.expect;
            return { name: to.split('/').pop(), path: to };
          }
          if (m.cmd === 'fileInfo' && window.__away) return null;
          if (m.cmd === 'fileWhy' && window.__away) return 'unreachable';
          if (m.cmd === 'fileInfo' && stamp) return window.__stamps?.[m.path] || window.__stamp || stamp;
          if (m.cmd === 'fileToken' && disk) return { token: 'disk', name: 'signed.pdf' };
          if (m.cmd === 'recoveryDelete') window.__deleted++;
          if (m.cmd === 'recoverySave') window.__copy = m;
          if (m.cmd === 'recoveryList') return window.__copies || [];
          return undefined;
        },
      };
    }, [copy, plain, disk, stamp]);
    for (const [token, data] of [['copy', copy?.data], ['disk', disk]]) if (data) await p.route(`**/__file/${token}`, (route) => route.fulfill({ body: Buffer.from(data, 'base64') }));
    await p.goto('http://127.0.0.1:8765/index.html');
    await p.waitForFunction(() => window.planmark && window.planmarkMCP);
    if (at) await p.evaluate(async (to) => { await window.planmark.openBytes(new Uint8Array(await (await fetch('/samples/sample-plan.pdf')).arrayBuffer()), 'sample-plan.pdf', { path: to }); }, at);
    else if (!copy && !plain) {
      await p.setInputFiles('#fileInput', PDF);
      await p.waitForFunction(() => document.querySelector('#fileName')?.textContent.includes('sample-plan'));
    }
    await p.waitForTimeout(1500);
    if (plain && await p.isVisible('#recoverDlg[open]')) await p.click('#recoverDlg button[value=later]');
    await p.evaluate(async () => { const h = window.planmarkWinHost || { postMessage: async (m) => (await (await fetch('/__host', { method: 'POST', body: JSON.stringify(m) })).json()).result }; if (!(await h.postMessage({ cmd: 'idList' })).length) await h.postMessage({ cmd: 'idCreate', name: 'Test Engineer', email: 'pe@example.com' }); });
    const t = { p, said };
    const call = (name, args) => p.evaluate(async ([name, args]) => {
      const r = JSON.parse(await window.planmarkMCP.handle(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }), '1'));
      if (r.error || r.result.isError) throw new Error(JSON.stringify(r));
      return r.result.content[0].text;
    }, [name, args]);
    // A change that doesn't come from the keyboard.
    t.box = (x) => call('create_markups', { markups: [{ type: 'rect', page: 1, rect: [x, 100, x + 40, 140] }] });
    t.marks = async () => JSON.parse(await call('list_markups', {})).markups.filter((m) => m.type === 'rect').length;
    t.tabs = () => p.$$eval('#tabbar .tab', (l) => l.map((x) => x.textContent.trim()));
    t.saved = (i) => p.evaluate(async (k) => {
      const u = Uint8Array.from(atob(window.__saves[k]), (c) => c.charCodeAt(0));
      const sigs = await (await import('/src/sign.js')).readSignatures(u);
      return { signed: sigs.filter((g) => g.signed).length, marks: (await (await import('/src/pdfio.js')).importPdf(u, () => '#000')).items.filter((x) => x.type === 'rect').length };
    }, i);
    t.edited = () => p.$eval('#fileName', (x) => /edited/.test(x.textContent));
    // Starts signing (or time stamping), and waits until the host is asked `hold`, which stays unanswered.
    t.sign = async (scope = null) => {
      await p.evaluate(() => window.planmarkHost.command('sign'));
      const box = await p.locator('#viewer').boundingBox();
      await p.mouse.move(box.x + 400, box.y + 300); await p.mouse.down();
      await p.mouse.move(box.x + 600, box.y + 360, { steps: 5 }); await p.mouse.up();
      await p.waitForSelector('#signDlg[open]');
      await p.selectOption('#sgTsa', 'none');
      if (scope) await p.selectOption('#sgScope', scope);
      await p.click('#sgOk');
    };
    t.begin = async (how, hold, scope = null) => {
      await p.evaluate((c) => { window.__hold = c; }, hold);
      if (how === 'sign') await t.sign(scope);
      else {
        await p.evaluate(() => document.querySelector('#btnDocTs').click());
        await p.waitForSelector('#docTsDlg[open]');
        await p.selectOption('#dtTsa', 'custom');
        await p.fill('#dtTsaUrl', 'http://tsa.test');
        await p.click('#docTsDlg button[value=ok]');
      }
      await p.waitForFunction(() => window.__held);
    };
    t.go = async () => { await p.evaluate(() => window.__held()); };
    t.idle = async () => { await p.waitForFunction(() => document.querySelector('#busy').hidden); await p.waitForTimeout(400); };
    return t;
  }
  const names = { sign: ['signing', 'signRaw'], stamp: ['time stamping', 'tsa'] };
  const keys = async (how) => {
    const [what, hold] = names[how];
    const t = await start();
    await t.box(100); await t.box(200);
    await t.p.evaluate(() => window.planmarkHost.command('selectAll'));
    await t.begin(how, hold);
    await t.p.keyboard.press('Control+z');
    await t.p.keyboard.press('Meta+z');
    await t.p.keyboard.press('Delete');
    await t.p.evaluate(() => { for (const c of ['undo', 'undo']) window.planmarkHost.command(c); window.planmarkHost.edit('cut'); });
    check(await t.marks() === 2, `${what}: Undo, Delete and Cut wait`, `${await t.marks()} markups`);
    await t.go();
    await t.p.waitForFunction(() => window.__saves.length === 1);
    await t.idle();
    const got = await t.saved(0);
    check(got.signed === 1 && got.marks === 2 && await t.marks() === 2 && !(await t.edited()), `${what}: it's saved with the markups, and open again`, JSON.stringify(got));
    await t.box(300);
    await t.p.evaluate(() => window.planmarkHost.command('undo'));
    check(await t.marks() === 2, `${what}: afterwards the menus work again`, `${await t.marks()} markups`);
  };
  const change = async (how) => {
    const [what, hold] = names[how];
    const t = await start();
    await t.box(100);
    await t.begin(how, hold);
    const gone = await t.p.evaluate(() => window.__deleted);
    await t.box(200);
    await t.go();
    await t.idle();
    check(await t.p.evaluate(() => window.__saves.length) === 0 && /changed meanwhile, so nothing was saved/.test(t.said.at(-1) || ''), `${what}: a change made meanwhile stops it, and nothing is written`, t.said.at(-1));
    check(await t.marks() === 2 && await t.edited() && await t.p.evaluate(() => window.__deleted) === gone, `${what}: the change is still there, unsaved, with its recovery copy`);
  };
  const late = async (how) => {
    const [what] = names[how];
    const t = await start();
    await t.box(100);
    await t.begin(how, 'save');
    const gone = await t.p.evaluate(() => window.__deleted);
    await t.box(200);
    await t.go();
    await t.p.waitForFunction(() => window.__saves.length === 1);
    await t.idle();
    await t.p.waitForTimeout(1500);
    const tabs = await t.tabs();
    check(tabs.length === 2 && /isn't in the signed PDF/.test(t.said.at(-1) || ''), `${what}: a change made while it's written keeps its tab, beside the signed one`, `${tabs.join(' | ')}; ${t.said.at(-1)}`);
    check(await t.p.evaluate(() => window.__deleted) === gone, `${what}: its recovery copy stays`);
    check((await t.saved(0)).marks === 1 && await t.marks() === 1 && !(await t.edited()), `${what}: the signed one is in front, as signed`);
    await t.p.locator('#tabbar .tab').first().click();
    await t.p.waitForTimeout(500);
    check(await t.marks() === 2 && await t.edited(), `${what}: the other one has the change, unsaved`);
    await t.p.evaluate(() => window.planmarkHost.command('save'));
    await t.p.waitForFunction(() => window.__refused === 1);
    await t.idle();
    check(await t.p.evaluate(() => window.__saves.length) === 1 && await t.edited(), `${what}: saving that one over the signed one is refused`);
    for (const [k, again] of [['sign', 'signing'], ['stamp', 'time stamping']]) {
      await t.begin(k, 'save');
      await t.go();
      await t.p.waitForFunction((n) => window.__refused === n, k === 'sign' ? 2 : 3);
      await t.idle();
      check(await t.p.evaluate(() => window.__saves.length) === 1 && await t.marks() === 2 && await t.edited(), `${what}: and so is ${again} that one over it`);
    }
    await t.p.waitForFunction(() => window.__copy?.meta.notOver);
    const copy = await t.p.evaluate(() => window.__copy);
    check(copy.meta.path === null && copy.meta.notOver === '/tmp/signed.pdf', `${what}: its recovery copy says so too`, JSON.stringify(copy.meta));
    await t.p.evaluate(() => { window.__pick = '/tmp/later.pdf'; window.planmarkHost.command('save'); });
    await t.p.waitForFunction(() => window.__saves.length === 2);
    await t.idle();
    check((await t.p.evaluate(() => window.__asked))[1] === null && (await t.saved(1)).marks === 2 && !(await t.edited()), `${what}: and under a name of its own it's saved`);
    // Recovered after a crash, it still doesn't go over the signed one.
    const again = await start({ copy });
    await again.p.click('#recoverDlg button[value="ok"]');
    await again.p.waitForFunction(() => window.planmark.state.notOver);
    await again.p.waitForTimeout(1500);
    await again.p.evaluate(() => window.planmarkHost.command('save'));
    await again.p.waitForFunction(() => window.__refused === 1);
    check(await again.p.evaluate(() => window.__saves.length) === 0, `${what}: nor once it's recovered`);
  };
  // PlanMark stops right after the signed PDF is written, with a recovery copy from before that: it still says it's that
  // file, and nothing about a signature. Its changes come back, but never go over the signed one.
  const crash = async (how) => {
    const [what] = names[how];
    const t = await start({ path: '/tmp/signed.pdf', stamp: { mtime: 1000, size: 10 } });
    await t.p.evaluate(async () => { const { COPY } = await import('/src/recovery.js'); COPY.latest = 1000; COPY.gap = 100; localStorage.setItem('planmark.recoveryPause', '500'); window.planmark.state.fileStamp = { mtime: 1000, size: 10 }; });
    await t.box(100);
    await t.begin(how, 'save');
    await t.p.evaluate(() => { window.__copy = null; });
    await t.box(200);
    await t.p.waitForFunction(() => window.__copy);
    const copy = await t.p.evaluate(() => window.__copy);
    await t.go();
    await t.p.waitForFunction(() => window.__saves.length === 1);
    const disk = await t.p.evaluate(() => window.__saves[0]);
    check(copy.meta.path === '/tmp/signed.pdf' && !copy.meta.notOver, `${what}: a recovery copy from before the signed PDF was there`, JSON.stringify(copy.meta));
    const ways = { save: 'saving', saveAs: 'Save As', sign: 'signing', stamp: 'time stamping' };
    const unknown = { ...copy, meta: { ...copy.meta, stamp: null } }; // (the copy doesn't say which version it's from)
    const there = { mtime: 9000, size: 99 };
    for (const [from, c, seen, file] of [['', copy, there, disk], [' that doesn\'t know its version', unknown, there, disk], [', the file not to be checked', unknown, null, null], [', the file not to be read', unknown, there, null]]) {
      await Promise.all(Object.keys(ways).map(async (way) => {
        const again = await start({ copy: c, disk: file, stamp: seen });
        await again.p.click('#recoverDlg button[value="ok"]');
        await again.p.waitForFunction(() => window.planmark.state.dirty);
        await again.p.waitForTimeout(1500);
        if (way === 'save') await again.p.evaluate(() => window.planmarkHost.command('save'));
        else if (way === 'saveAs') await again.p.evaluate(() => { window.planmark.save(true); });
        else { await again.begin(way, 'save'); await again.go(); }
        await again.p.waitForFunction(() => window.__refused === 1 || document.querySelector('#conflictDlg[open]') || window.__saves.length);
        check(await again.p.evaluate(() => window.__refused === 1 && !window.__saves.length) && await again.marks() === 2, `${what}, recovered from a copy${from}: ${ways[way]} doesn't go over the signed one, and the changes are there`, again.said.at(-1));
        await again.p.context().close();
      }));
    }
    // The same for a tab another window hands over with its changes.
    for (const [from, was] of [['', { mtime: 1000, size: 10 }], [' that doesn\'t know its version', null]]) for (const way of ['save', 'saveAs']) {
      const again = await start({ copy: { ...copy, moved: true }, disk, stamp: there });
      await again.p.evaluate((st) => window.planmarkHost.open({ name: 'sample-plan.pdf', path: '/tmp/signed.pdf', token: 'copy', dirty: true, stamp: st }), was);
      await again.p.waitForTimeout(500);
      await again.p.evaluate((how) => { window.planmark.save(how === 'saveAs'); }, way);
      await again.p.waitForFunction(() => window.__refused === 1 || document.querySelector('#conflictDlg[open]') || window.__saves.length);
      check(await again.p.evaluate(() => window.__refused === 1 && !window.__saves.length) && await again.marks() === 2, `${what}, a tab moved here${from}: ${ways[way]} doesn't go over the signed one`);
      await again.p.context().close();
    }
    // Signed while the Save window is open: not seen before it opens, so Save As never takes the file it came from.
    for (const moved of [false, true]) {
      const again = await start({ copy: { ...copy, moved }, disk: fs.readFileSync(PDF).toString('base64'), stamp: copy.meta.stamp });
      if (moved) await again.p.evaluate((st) => window.planmarkHost.open({ name: 'sample-plan.pdf', path: '/tmp/signed.pdf', token: 'copy', dirty: true, stamp: st }), copy.meta.stamp);
      else await again.p.click('#recoverDlg button[value="ok"]');
      await again.p.waitForFunction(() => window.planmark.state.dirty);
      await again.p.waitForTimeout(1500);
      await again.p.evaluate(() => { window.__hold = 'save'; window.planmark.save(true); });
      await again.p.waitForFunction(() => window.__held);
      await again.go(); // (signed by someone by now, and picked all the same)
      await again.p.waitForFunction(() => window.__refused === 1 || window.__saves.length);
      await again.idle();
      check(await again.p.evaluate(() => !window.__saves.length) && await again.marks() === 2 && await again.edited() && /pick another name|another name/i.test(again.said.at(-1)), `${what}, ${moved ? 'moved here' : 'recovered'}, signed while the Save window is open: not replaced, and the changes are there`, again.said.at(-1));
      await again.p.evaluate(() => { window.__pick = '/tmp/later.pdf'; window.planmark.save(true); });
      await again.p.waitForFunction(() => window.__saves.length === 1);
      await again.idle();
      check(!(await again.edited()), `${what}: and as another file it's saved`);
      await again.p.context().close();
    }
    // Signed while the PDF is being made, between the two looks at the file: not replaced, whatever is picked.
    for (const moved of [false, true]) {
      const again = await start({ copy: { ...copy, moved }, disk, stamp: copy.meta.stamp });
      if (moved) await again.p.evaluate((st) => window.planmarkHost.open({ name: 'sample-plan.pdf', path: '/tmp/signed.pdf', token: 'copy', dirty: true, stamp: st }), copy.meta.stamp);
      else await again.p.click('#recoverDlg button[value="ok"]');
      await again.p.waitForFunction(() => window.planmark.state.dirty);
      await again.p.waitForTimeout(1500);
      await again.p.evaluate((there) => { window.__tamperSave = (bytes) => { window.__stamp = there; return bytes; }; window.planmark.save(false); }, there);
      await again.p.waitForFunction(() => window.__refused || window.__saves.length);
      await again.idle();
      check(await again.p.evaluate(() => window.__refused === 1 && !window.__saves.length) && await again.marks() === 2 && await again.edited() && again.said.some((x) => /was signed after/.test(x)), `${what}, ${moved ? 'moved here' : 'recovered'}, signed while it's being saved: not replaced, and the changes are there`, again.said.at(-1));
      await again.p.context().close();
    }
    // One that isn't signed, and the copy doesn't say which version it's from: a coworker can have saved it since, so it's asked.
    for (const moved of [false, true]) {
    const plain = await start({ copy: { ...unknown, moved }, disk: fs.readFileSync(PDF).toString('base64'), stamp: there });
    if (moved) await plain.p.evaluate(() => window.planmarkHost.open({ name: 'sample-plan.pdf', path: '/tmp/signed.pdf', token: 'copy', dirty: true }));
    else await plain.p.click('#recoverDlg button[value="ok"]');
    await plain.p.waitForFunction(() => window.planmark.state.dirty);
    await plain.p.waitForTimeout(1500);
    const answer = async (v) => {
      await plain.p.evaluate(() => window.planmarkHost.command('save'));
      await plain.p.waitForSelector('#conflictDlg[open]');
      const said = await plain.p.textContent('#cfText');
      await plain.p.click(`#conflictDlg button[value="${v}"]`);
      await plain.idle(); await plain.p.waitForTimeout(500);
      return said;
    };
    const how = `${what}, ${moved ? 'moved here' : 'recovered'} over a file that isn't signed, its version not known`;
    check(/couldn't check/.test(await answer('cancel')) && await plain.p.evaluate(() => !window.__saves.length && !window.__refused) && await plain.edited(), `${how}: asked, and Cancel leaves both as they are`);
    await answer('copy');
    check(await plain.p.evaluate(() => !window.__saves.length && window.__refused === 1) && await plain.edited(), `${how}: a copy doesn't replace it`);
    await answer('overwrite');
    check(await plain.p.evaluate(() => window.__asked[0] === '/tmp/signed.pdf' && window.__expect.mtime === 9000), `${how}: Replace saves it there, only over the version looked at`);
    await plain.p.context().close();
    }
  };
  // Another PDF open beside it is none of its business: nothing about that one changes, and nothing's said.
  const other = async (how, every = false) => {
    const [what, hold] = [every ? 'signing every open PDF' : names[how][0], names[how][1]];
    const t = await start({ path: '/tmp/signed.pdf', stamp: { mtime: 1, size: fs.statSync(PDF).size } });
    const beside = async () => { // (looked at in front)
      await t.p.locator('#tabbar .tab', { hasText: 'Other.pdf' }).click();
      await t.p.waitForTimeout(400);
      return t.p.evaluate(() => {
        const d = window.planmark.state;
        return { name: d.fileName, path: d.fileHandle?.path, stamp: d.fileStamp, over: d.overwriteStamp, dirty: d.dirty, seq: d.editSeq, sigs: d.sigs.length, notOver: d.notOver, signed: !!d.diskBytes };
      });
    };
    await t.p.evaluate(async () => {
      const b = window.planmark.state.baseBytes.slice();
      window.__stamps = { '/tmp/other.pdf': { mtime: 5, size: 6 } };
      await window.planmark.openBytes(b, 'Other.pdf', { path: '/tmp/other.pdf' });
      window.planmark.state.fileStamp = { mtime: 5, size: 6 };
    });
    await t.p.waitForTimeout(500);
    const was = await beside();
    await t.p.locator('#tabbar .tab').first().click();
    await t.p.waitForTimeout(400);
    await t.box(100); await t.box(200);
    const said = t.said.length;
    await t.begin(how, hold, every ? 'tabs' : null);
    await t.go();
    await t.p.waitForFunction((n) => window.__saves.length === n, every ? 2 : 1);
    await t.idle(); await t.p.waitForTimeout(1500);
    const tabs = await t.tabs();
    if (!every) check(JSON.stringify(await beside()) === JSON.stringify(was), `${what}: another open PDF stays as it was`, JSON.stringify(await beside()));
    check(tabs.length === 2 && !tabs.some((x) => x.includes('●')) && !t.said.slice(said).some((x) => /change was made/.test(x)), `${what}: two tabs, nothing unsaved, and no word of a change`, `${tabs.join(' | ')}; ${t.said.slice(said).join(' ')}`);
  };
  // Its folder is out of reach when it's signed: it's saved as another file, and never over that one, also if that's
  // picked (by then it can be back, with a coworker's version in it).
  const away = async () => {
    const t = await start({ path: '/tmp/signed.pdf', stamp: { mtime: 1, size: fs.statSync(PDF).size } });
    await t.p.evaluate(() => { window.__away = true; });
    await t.sign();
    await t.p.waitForFunction(() => window.__refused || window.__saves.length);
    await t.idle(); await t.p.waitForTimeout(500);
    check(await t.p.evaluate(() => window.__refused === 1 && !window.__saves.length) && t.said.some((x) => /can't reach “signed.pdf”/.test(x)) && t.said.some((x) => /is the file these changes came from/.test(x)), 'out of reach while signing: not saved over the file itself', t.said.join(' | '));
  };
  // The host of a live session: a change comes in from someone while the signed PDF is written. The real files.
  const live = async () => {
    const dir = fs.mkdtempSync(path.join(__dirname, '.tmp-sign-'));
    try {
      const file = path.join(dir, 'Plan.pdf');
      fs.copyFileSync(PDF, file);
      const t = await start({ plain: true });
      await t.p.evaluate(async ([url, full]) => { await window.planmark.openBytes(new Uint8Array(await (await fetch(url)).arrayBuffer()), 'Plan.pdf', { path: full }); }, [`/tests/${path.basename(dir)}/Plan.pdf`, file]);
      await t.p.waitForTimeout(800);
      await t.p.evaluate(() => { window.planmarkHost.command('liveSession'); });
      await t.p.fill('#ssYou', 'Alex'); await t.p.click('#ssFormOk');
      await t.p.waitForFunction(() => window.planmark.state.live?.host);
      await t.p.waitForTimeout(500);
      let go = null;
      await t.p.route('**/__host', async (route) => {
        const m = route.request().postDataJSON();
        if (m.cmd === 'save' && !go) await new Promise((ok) => { go = ok; });
        return route.continue();
      });
      await t.sign();
      while (!go) await t.p.waitForTimeout(50);
      await t.box(200);
      go();
      await t.p.waitForFunction(() => document.querySelectorAll('#tabbar .tab').length === 2);
      await t.idle(); await t.p.waitForTimeout(1000);
      const signed = fs.readFileSync(file);
      check(signed.includes('/ByteRange'), 'live session: the signed PDF is written');
      await t.p.locator('#tabbar .tab').first().click();
      await t.p.waitForTimeout(500);
      check(await t.marks() === 1 && await t.p.evaluate(() => !!window.planmark.state.live && window.planmark.state.dirty), 'live session: the change is in the other tab, still in the session');
      await t.p.evaluate(() => { window.showSaveFilePicker = undefined; window.planmarkHost.command('save'); });
      await t.p.waitForTimeout(1500);
      if (await t.p.isVisible('#conflictDlg[open]')) await t.p.click('#conflictDlg button[value="overwrite"]');
      await t.p.waitForTimeout(1500);
      check(fs.readFileSync(file).equals(signed), 'live session: the host\'s next save leaves the signed PDF as it is');
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  };
  const cases = { keys: () => keys('sign'), 'keys-stamp': () => keys('stamp'), change: () => change('sign'), 'change-stamp': () => change('stamp'), late: () => late('sign'), 'late-stamp': () => late('stamp'),
    other: () => other('sign'), 'other-stamp': () => other('stamp'), every: () => other('sign', true), away, live, crash: () => crash('sign'), 'crash-stamp': () => crash('stamp') };
  const only = process.argv.slice(2);
  const list = Object.entries(cases).filter(([k]) => !only.length || only.includes(k));
  await Promise.all([0, 1, 2, 3].map(async () => { for (let c; (c = list.shift());) try { await c[1](); } catch (e) { failed++; console.log(`FAIL ${c[0]}: ${e.message} ${e.stack.split("\n").filter((l) => l.includes("ui-sign-changes")).join(" ")}`); } }));
  await b.close();
  console.log(failed ? `${failed} failed` : 'All passed.');
  process.exit(failed ? 1 : 0);
})();
