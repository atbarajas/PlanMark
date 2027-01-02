// A tab with unsaved changes moved to another window: it stays where it was until the other window has opened it,
// so nothing is lost if its password isn't entered there, or that window closes. The app is stood in for: two
// pages, and what one hands over (moveTab) is opened in the other, as both apps do.
// Run with `python3 serve.py` going, then: node tests/ui-moved-tab.js
const { chromium } = require('playwright');

const URL = 'http://127.0.0.1:8765/index.html';
let failed = 0;
const check = (ok, name, info) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${!ok && info !== undefined ? ` (${info})` : ''}`); if (!ok) failed++; };

(async () => {
  const b = await chromium.launch();
  const open = async () => {
    const p = await (await b.newContext({ viewport: { width: 1300, height: 850 } })).newPage();
    p.said = [];
    p.log = []; // what it asked of the recovery folder, in order
    p.copies = new Map(); // and what's in it
    p.on('pageerror', (e) => { console.log('page error:', e.message); failed++; });
    p.on('dialog', async (d) => { p.said.push(d.message()); await d.accept(); });
    await p.exposeFunction('__app', (m) => p.app(m));
    p.app = async (m) => {
      if (m.cmd === 'recoverySave') { if (p.full) throw new Error('No room on the disk'); p.copies.set(m.id, m); p.log.push('copy'); return true; }
      if (m.cmd === 'recoveryDelete') { if (p.copies.delete(m.id)) p.log.push('deleted'); return true; }
      if (m.cmd === 'save') { p.saved = m; return { name: m.name, path: m.path || '/tmp/x.pdf' }; }
      if (m.cmd === 'fileInfo') return { mtime: 1000, size: 10 }; // (the file's there, as it was: the apps say so)
      if (m.cmd === 'fileToken') return { token: 'first', name: 'Plan.pdf' };
      if (m.cmd === 'moveTab') return p.moved(m);
      return null;
    };
    await p.addInitScript(() => { window.planmarkWinHost = { postMessage: (m) => window.__app(JSON.parse(JSON.stringify(m))) }; });
    await p.goto(URL);
    await p.waitForFunction(() => window.planmark && window.planmarkHost);
    await p.waitForTimeout(600);
    p.tabs = () => p.evaluate(() => ({ open: !!window.planmark.state.pdf, dirty: !!window.planmark.state.dirty, items: window.planmark.state.items.map((x) => x.id).join() }));
    return p;
  };
  const enter = async (p, pw) => { await p.waitForSelector('#pwDlg[open]'); await p.fill('#pwDlg input[type=password]', pw); await p.keyboard.press('Enter'); };
  // Window A with a changed PDF, and an empty window B that A's tab is moved to.
  const two = async (password) => {
    const [A, B] = [await open(), await open()];
    const data = await A.evaluate(async (password) => {
      const { PDFDocument } = await import('/vendor/pdf-lib.esm.min.js');
      const doc = await PDFDocument.create();
      doc.addPage([1224, 792]).drawText('SHEET 1', { x: 50, y: 50 });
      let bytes = await doc.save({ useObjectStreams: false });
      if (password) { const C = await import('/src/crypt.js'); bytes = await C.encryptPdf(bytes, await C.newSecurity({ openPassword: password })); }
      let s = '';
      for (const c of bytes) s += String.fromCharCode(c);
      return btoa(s);
    }, password);
    const serve = (p, token, body) => p.route(`**/__file/${token}`, (r) => r.fulfill({ body: Buffer.from(body, 'base64'), contentType: 'application/pdf' }));
    await serve(A, 'first', data);
    await serve(B, 'first', data);
    const opening = A.evaluate(() => window.planmarkHost.open({ token: 'first', name: 'Plan.pdf', path: '/tmp/Plan.pdf' }));
    if (password) await enter(A, password);
    await opening;
    await A.evaluate(() => window.planmark.addItemForTest({ id: 'mine', type: 'rect', page: 0, rect: [100, 100, 180, 160], color: '#ff0000', width: 1, opacity: 1 }));
    await A.waitForTimeout(300);
    A.moved = async (m) => {
      await serve(B, 'moved', m.data);
      const f = { name: m.name, path: m.path, token: 'moved', dirty: m.dirty, stamp: m.stamp, notAllowed: m.notAllowed, notOver: m.notOver };
      B.during = B.evaluate((f) => window.planmarkHost.open(f), f).catch(() => false);
      return await B.during === true ? 'moved' : 'stayed';
    };
    return [A, B];
  };
  const move = (A) => A.evaluate(() => window.planmarkHost.moveAllTo(2));
  const done = (...ps) => Promise.all(ps.map((p) => p.context().close()));

  await Promise.all([
    (async () => {
      const [A, B] = await two('');
      await move(A);
      const [a, t] = [await A.tabs(), await B.tabs()];
      check(!a.open && t.dirty && t.items === 'mine', 'opened in the other window: it\'s there with its changes, and gone from the first', JSON.stringify([a, t]));
      check(B.log[0] === 'copy' && B.copies.size === 1, 'the other window has a recovery copy of it from the start', B.log.join());
      await B.keyboard.press('Control+s');
      await B.waitForTimeout(1500);
      check(B.saved?.path === '/tmp/Plan.pdf' && B.copies.size === 0, 'saved there: over its file, and that copy goes', JSON.stringify([B.saved?.path, B.log]));
      await done(A, B);
    })(),
    (async () => {
      const [A, B] = await two('open-me');
      const moving = move(A);
      await B.waitForSelector('#pwDlg[open]');
      check((await A.tabs()).dirty && await A.locator('#busyCancel').isVisible(), 'its password asked for in the other window: still open in the first meanwhile');
      await B.click('#pwDlg button[value=cancel]');
      await moving;
      let a = await A.tabs();
      check(a.open && a.dirty && a.items === 'mine' && /still open here/.test(await A.locator('#hint').textContent()), 'password cancelled: still in the first window with its changes, and it says so', JSON.stringify(a));
      check(!(await B.tabs()).open && B.copies.size === 0, 'and nothing of it is left in the other', B.log.join());
      const again = move(A);
      await enter(B, 'open-me');
      await again;
      a = await A.tabs();
      check(!a.open && (await B.tabs()).items === 'mine', 'moved again, with its password: it goes', JSON.stringify([a, await B.tabs()]));
      await done(A, B);
    })(),
    (async () => {
      const [A, B] = await two('open-me');
      const moving = move(A);
      await B.waitForSelector('#pwDlg[open]');
      await B.context().close();
      await moving;
      const a = await A.tabs();
      check(a.open && a.dirty && a.items === 'mine', 'the other window closed before it was open there: still in the first', JSON.stringify(a));
      await done(A);
    })(),
    (async () => {
      const [A, B] = await two('open-me');
      const moving = move(A);
      await B.waitForSelector('#pwDlg[open]');
      await A.click('#busyCancel');
      await moving;
      const a = await A.tabs();
      check(a.open && a.dirty && a.items === 'mine' && await A.locator('#busy').isHidden(), '“Keep it here” while the other window waits: it stays, and can be used', JSON.stringify(a));
      await done(A, B);
    })(),
    (async () => {
      const [A, B] = await two('');
      await A.waitForFunction(() => window.planmark.state.hasCopy, null, { timeout: 60000 }).catch(() => {});
      check(A.copies.size === 1, 'a recovery copy of it is in the first window\'s keeping', A.log.join());
      B.full = true;
      await move(A);
      await B.waitForTimeout(300);
      const a = await A.tabs();
      check(a.open && a.dirty && a.items === 'mine' && A.copies.size === 1, 'the other window can\'t write its recovery copy: still in the first, and so is that copy', JSON.stringify([a, A.log]));
      check(!(await B.tabs()).open && /wasn't moved here.*recovery copy/.test(B.said.join()), 'it isn\'t open in the other, which says why', B.said.join());
      B.full = false;
      await move(A);
      check(!(await A.tabs()).open && A.copies.size === 0 && (await B.tabs()).items === 'mine' && B.copies.size === 1, 'once there\'s room: it goes, with its copy', JSON.stringify([A.log, B.log]));
      await done(A, B);
    })(),
    (async () => {
      const [A, B] = await two('');
      await A.evaluate(() => Object.assign(window.planmark.state, { notOver: '/tmp/Second.pdf', notOverToo: ['/tmp/First.pdf'] })); // (as after its recovery: see ui-recover-ask.js)
      await move(A);
      const meta = [...B.copies.values()][0]?.meta;
      check(meta?.notOver === '/tmp/Second.pdf' && meta.notOverToo?.join() === '/tmp/First.pdf', 'the PDFs it mustn\'t replace go with it, in its recovery copy there', JSON.stringify(meta));
      await B.keyboard.press('Control+Shift+s');
      await B.waitForTimeout(400);
      await B.evaluate(() => [...document.querySelectorAll('dialog[open] button')].find((x) => /^Save/.test(x.textContent))?.click());
      await B.waitForTimeout(1500);
      check(B.saved?.path === null && [B.saved.keep, ...(B.saved.keepToo || [])].includes('/tmp/Second.pdf') && B.saved.keepToo?.includes('/tmp/First.pdf'), '...and Save As there replaces neither', JSON.stringify([B.saved?.keep, B.saved?.keepToo]));
      await done(A, B);
    })(),
  ]);
  await b.close();
  console.log(failed ? `${failed} failed` : 'all passed');
  process.exit(failed ? 1 : 0);
})();
