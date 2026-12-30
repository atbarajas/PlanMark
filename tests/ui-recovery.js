// Recovery copies: made in time however busy it is, for every open PDF, with the right contents, and
// brought back after PlanMark stops without warning. What's checked is what's in the recovery folder and
// what opens from it, not only what was asked for.
//   busy      zooming, scrolling and drawing without a pause: a copy all the same
//   tabs      two changed PDFs, the tabs switched all the time: each gets its copy, with its own markups
//   formula   a formula column's value in the copy of a PDF that's behind another one
//   window    the "Recover unsaved work?" window lists the copies (and the Recent panel doesn't)
//   password  a password not entered: said so, its copy kept, nothing else marked as changed
//   notopened a PDF that doesn't open (its password not entered, or a damaged file): the one in front stays in front
//   aiopen    an AI app asks for a PDF whose password isn't entered: it's told it didn't open
//   samename  two PDFs of the same name, from two folders
//   crash     the browser killed outright, started again: markups, a stamp, a deletion, a password-protected PDF
//   save      a save while a copy is being made, changed again at once; a save that fails
//   signed    a big signed PDF's copy is made a little at a time too
// Run: node tests/ui-recovery.js [part …]   It starts serve.py itself, with a recovery folder of its own, so
// parts can run side by side. `busy real` waits the real two minutes; else the wait is shortened.
const { chromium } = require('playwright');
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const args = process.argv.slice(2);
const REAL = args.includes('real');
const PARTS = args.filter((a) => a !== 'real');
const PORT = 20000 + (process.pid % 20000);
const URL = `http://127.0.0.1:${PORT}/index.html`;
const SUPPORT = fs.mkdtempSync(path.join(os.tmpdir(), 'planmark-recovery-'));
const REC = path.join(SUPPORT, 'Recovery');
const TMP = path.join(ROOT, 'tests', 'tmp', `recovery-${process.pid}`);
let failed = 0;
const check = (ok, name, info) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${info != null && info !== '' ? ` (${info})` : ''}`); if (!ok) failed++; };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms, step = 200) {
  for (const end = Date.now() + ms; ;) { const v = await fn(); if (v) return v; if (Date.now() > end) return null; await wait(step); }
}
// The copies in the recovery folder: { id, name, path, pdf }.
const copies = () => (fs.existsSync(REC) ? fs.readdirSync(REC).filter((f) => f.endsWith('.json')).flatMap((f) => {
  const pdf = path.join(REC, f.replace('.json', '.pdf'));
  try { return fs.existsSync(pdf) ? [{ id: f.slice(0, -5), pdf, at: fs.statSync(pdf).mtimeMs, ...JSON.parse(fs.readFileSync(path.join(REC, f), 'utf8')) }] : []; } catch { return []; }
}) : []);
const emptyFolder = () => { fs.rmSync(REC, { recursive: true, force: true }); };

const RECT = { type: 'rect', page: 0, rect: [100, 100, 180, 160], color: '#ff0000', width: 1, opacity: 1 };

async function start({ later = true, host = false } = {}) {
  const b = await chromium.launch();
  const p = await b.newPage({ viewport: { width: 1400, height: 800 } });
  p.said = [];
  p.on('pageerror', (e) => { console.log('page error:', e.message); failed++; });
  p.on('dialog', (d) => { p.said.push(d.message()); d.accept(); });
  // (host: as in the apps, with serve.py answering for them)
  if (host) await p.addInitScript(() => { window.planmarkWinHost = { postMessage: async (m) => { const r = await (await fetch('/__host', { method: 'POST', body: JSON.stringify(m) })).json().catch(() => ({})); return r.result; } }; });
  await p.goto(URL);
  await p.waitForFunction(() => window.planmark && window.planmarkHost);
  await p.waitForTimeout(700);
  if (later && await p.locator('#recoverDlg button[value=later]').isVisible()) await p.locator('#recoverDlg button[value=later]').click();
  // Shorter waits, so a test needn't take minutes.
  p.quick = (latest) => p.evaluate(async (latest) => { try { const m = await import('/src/recovery.js'); m.COPY.latest = latest; m.COPY.gap = 1000; } catch { /* an older version */ } }, latest);
  p.make = (o) => p.evaluate(async (o) => { // a made-up PDF, as base64
    const { PDFDocument, PDFName } = await import('/vendor/pdf-lib.esm.min.js');
    const doc = await PDFDocument.create();
    for (let i = 0; i < (o.pages || 1); i++) doc.addPage([1224, 792]).drawText(`SHEET ${i + 1}`, { x: 50, y: 50 });
    if (o.objects) doc.catalog.set(PDFName.of('Many'), doc.context.obj(Array.from({ length: o.objects }, (_, i) => doc.context.register(doc.context.obj({ A: i, B: [i, i + 1], C: 'Name' })))));
    let bytes = await doc.save({ objectsPerTick: Infinity, useObjectStreams: false });
    if (o.password) {
      const { newSecurity, encryptPdf } = await import('/src/crypt.js');
      bytes = await encryptPdf(bytes, await newSecurity({ openPassword: o.password }));
    }
    let s = '';
    for (let i = 0; i < bytes.length; i += 32768) s += String.fromCharCode(...bytes.subarray(i, i + 32768));
    return btoa(s);
  }, o);
  p.openPdf = async (name, o = {}) => {
    const data = await p.make(o);
    let file = null;
    if (o.dir != null) { file = path.join(TMP, o.dir, name); fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, Buffer.from(data, 'base64')); }
    const opened = p.evaluate(({ data, name, file }) => window.planmark.openBytes(Uint8Array.from(atob(data), (c) => c.charCodeAt(0)), name, file ? { path: file } : null).then(() => {}), { data, name, file });
    if (o.password) await typePassword(p, o.password);
    await opened;
    await p.waitForTimeout(300);
    return file;
  };
  p.add = (it) => p.evaluate((it) => window.planmark.addItemForTest(it), it);
  p.items = () => p.evaluate(() => JSON.parse(JSON.stringify(window.planmark.state.items)));
  p.tab = (name) => p.locator('.tab:visible', { hasText: name }).first().click();
  // What a recovery copy holds.
  p.read = (file, password = '') => p.evaluate(async ({ data, password }) => {
    const { importPdf } = await import('/src/pdfio.js');
    const r = await importPdf(Uint8Array.from(atob(data), (c) => c.charCodeAt(0)), () => '#000000', { password });
    return JSON.parse(JSON.stringify({ items: r.items, assets: (r.assets || []).map((a) => a.id) }));
  }, { data: fs.readFileSync(file).toString('base64'), password });
  p.watchFrames = () => p.evaluate(() => { window.__worst = 0; let last = performance.now(); (function t() { const n = performance.now(); window.__worst = Math.max(window.__worst, n - last); last = n; requestAnimationFrame(t); })(); });
  p.stop = () => b.close();
  p.kill = async () => { // (as a crash: no chance to tidy up)
    const { execSync } = require('child_process');
    const mine = execSync('ps -eo pid,ppid,args').toString().split('\n').map((l) => l.trim().split(/\s+/)).filter((x) => +x[1] === process.pid && /chrom|headless/i.test(x.slice(2).join(' ')));
    const gone = new Promise((r) => b.once('disconnected', r));
    for (const x of mine) process.kill(+x[0], 'SIGKILL');
    await gone;
    return mine.length;
  };
  return p;
}
async function typePassword(p, pw) {
  await p.locator('#pwDlg[open]').waitFor({ timeout: 10000 });
  if (pw == null) { await p.locator('#pwDlg button[value=cancel]').first().click(); return; }
  await p.fill('#pwInput', pw);
  await p.locator('#pwDlg button[value=ok]').click();
}

const parts = {
  busy: async () => {
    const p = await start();
    if (!REAL) await p.quick(6000);
    await p.openPdf('Busy.pdf', { objects: 30000 });
    await p.watchFrames();
    const box = await p.locator('#viewer').boundingBox();
    const t0 = Date.now();
    await p.add({ ...RECT, id: 'first' });
    const limit = REAL ? 150000 : 25000;
    let n = 0;
    let when = null;
    // Never still for 1.5 s: zooming, scrolling, a key, and a markup drawn now and then.
    while (Date.now() - t0 < limit && !when) {
      await p.mouse.move(box.x + 300 + (n % 7) * 20, box.y + 300);
      await p.keyboard.down('Control'); await p.mouse.wheel(0, n % 2 ? 60 : -60); await p.keyboard.up('Control');
      await p.mouse.wheel(0, n % 4 < 2 ? 40 : -40);
      if (n % 5 === 0) await p.add({ ...RECT, id: `m${n}`, rect: [200 + n, 200, 240 + n, 240] });
      await p.waitForTimeout(150);
      n++;
      if (copies().length) when = Date.now() - t0;
    }
    check(!!when, `never left still: a recovery copy is made all the same`, when ? `${(when / 1000).toFixed(0)} s after the first change` : `none in ${limit / 1000} s`);
    if (REAL && when) check(when <= 122000, 'within two minutes');
    const worst = Math.round(await p.evaluate(() => window.__worst));
    check(worst < 900, 'and the screen keeps moving', `longest stop ${worst} ms`);
    if (when) { const got = (await p.read(copies()[0].pdf)).items; check(got.some((x) => x.id === 'first'), 'the copy has the first change', `${got.length} markups`); }
    await p.stop();
  },
  tabs: async () => {
    const p = await start();
    await p.quick(6000);
    await p.openPdf('A.pdf', { objects: 60000 });
    await p.add({ ...RECT, id: 'inA' });
    await p.openPdf('B.pdf', { objects: 30000 });
    await p.add({ ...RECT, id: 'inB' });
    const t0 = Date.now();
    let k = 0;
    while (Date.now() - t0 < 40000 && copies().length < 2) { await p.tab(k++ % 2 ? 'B.pdf' : 'A.pdf'); await p.waitForTimeout(500); }
    const names = copies().map((c) => c.name).sort().join();
    check(names === 'A.pdf,B.pdf', 'tabs switched all the time: both PDFs get a copy', `${names || 'none'}, ${k} switches`);
    for (const c of copies()) {
      const ids = (await p.read(c.pdf)).items.map((x) => x.id).join();
      check(ids === `in${c.name[0]}`, `${c.name}'s copy has its own markups only`, ids);
    }
    // One whose copy can't be written doesn't hold up the other.
    emptyFolder();
    await p.evaluate(() => {
      const of = window.fetch;
      window.fetch = (u, o) => (String(o?.body || '').includes('"recoverySave"') && String(o.body).includes('A.pdf') ? Promise.resolve(new Response('{"error":"disk full"}', { headers: { 'Content-Type': 'application/json' } })) : of(u, o));
    });
    await p.tab('A.pdf'); await p.add({ ...RECT, id: 'inA2' });
    await p.tab('B.pdf'); await p.add({ ...RECT, id: 'inB2' });
    check(!!await until(() => copies().some((c) => c.name === 'B.pdf'), 25000), 'a copy that can\'t be written doesn\'t hold up the other PDF\'s');
    await p.stop();
  },
  formula: async () => {
    const p = await start();
    await p.openPdf('A.pdf');
    await p.evaluate(() => {
      window.planmark.state.columns = [{ id: 'r', name: 'Rate', type: 'number' }, { id: 't', name: 'Total', type: 'formula', formula: '{Rate} * 2' }, { id: 'v', name: 'Cost', type: 'formula', formula: '{Value} * {Rate}' }];
    });
    const vp = (perPt) => ({ id: 'vp', type: 'viewport', page: 0, rect: [0, 0, 1224, 792], name: 'Sheet', color: '#0000ff', scale: { inchesPerPt: perPt, display: 'ft', label: 'test' } });
    await p.add(vp(12)); // 1 pt = 1 ft
    await p.add({ id: 'len', type: 'measure', page: 0, pts: [[100, 300], [200, 300]], color: '#ff0000', width: 1, opacity: 1, cols: { r: 7 } });
    await p.openPdf('B.pdf'); // in front, with other columns and another scale
    await p.evaluate(() => { window.planmark.state.columns = [{ id: 'x', name: 'Note', type: 'text' }]; });
    await p.add(vp(24));
    const c = await until(() => copies().find((x) => x.name === 'A.pdf'), 30000);
    check(!!c, 'the PDF behind gets its copy');
    const got = c && await p.evaluate(async (data) => {
      const { PDFDocument, PDFName } = await import('/vendor/pdf-lib.esm.min.js');
      const doc = await PDFDocument.load(Uint8Array.from(atob(data), (ch) => ch.charCodeAt(0)));
      const out = [];
      for (const r of doc.getPage(0).node.Annots().asArray()) { const a = doc.context.lookup(r).lookup(PDFName.of('BSIColumnData')); if (a) out.push(...a.asArray().map((x) => x.decodeText())); }
      return out;
    }, fs.readFileSync(c.pdf).toString('base64'));
    check(got?.includes('14'), 'its formula column is worked out from its own columns (7 × 2)', JSON.stringify(got));
    check(got?.includes('700'), 'and from its own scale (100 ft × 7)');
    check(await p.evaluate(() => window.planmark.state.columns.length === 1 && window.planmark.state.fileName === 'B.pdf'), 'the PDF in front is as it was');
    await p.stop();
  },
  window: async () => {
    let p = await start();
    await p.openPdf('First <b>.pdf', { dir: 'one' }); await p.add({ ...RECT, id: 'a' });
    await p.openPdf('Second.pdf', { dir: 'two' }); await p.add({ ...RECT, id: 'b' });
    check(!!await until(() => copies().length === 2, 30000), 'two copies made');
    await p.kill();
    p = await start({ later: false });
    const w = await p.evaluate(() => ({ open: document.querySelector('#recoverDlg').open, rows: [...document.querySelectorAll('#recoverDlg li')].map((l) => l.innerText), recent: document.querySelector('[data-panel] #rcList, [data-lpanel] #rcList, #rcList').innerText }));
    check(w.open && w.rows.length === 2, 'the window lists both', JSON.stringify(w.rows));
    check(['First <b>.pdf', 'Second.pdf'].every((n) => w.rows.some((r) => r.includes(n) && /last changed .*\d/.test(r))), 'with their names and times');
    check(w.rows.every((r) => r.includes(TMP)), 'and where they are');
    check(await p.evaluate(() => document.activeElement?.closest('#recoverDlg') && document.activeElement.value === 'ok'), 'Return reopens them: Delete isn\'t the button that\'s ready to press');
    check(!/last changed/.test(w.recent), 'the Recent Files panel is left alone');
    const twice = await p.evaluate(() => { const n = {}; for (const e of document.querySelectorAll('[id]')) n[e.id] = (n[e.id] || 0) + 1; return Object.keys(n).filter((k) => n[k] > 1); });
    check(!twice.length, 'no two parts of the page share an id', twice.join());
    await p.stop();
  },
  password: async () => {
    let p = await start();
    await p.openPdf('Locked.pdf', { dir: 'pw', password: 'open-me' }); await p.add({ ...RECT, id: 'locked' });
    check(!!await until(() => copies().length === 1, 30000), 'a protected PDF gets a copy');
    check(await p.read(copies()[0].pdf).then(() => false, (e) => /password/i.test(e.message)), 'which needs the password too');
    await p.kill();

    p = await start({ later: false });
    await p.locator('#recoverDlg button[value=ok]').click();
    await typePassword(p, null);
    await until(() => p.said.length, 8000);
    const hint = await p.locator('#hint').innerText();
    check(!/^Recovered/.test(hint), 'password not entered: it doesn\'t say recovered', hint);
    check(p.said.some((m) => m.includes('Locked.pdf') && /password/.test(m) && /kept/.test(m)), 'it says which one, why, and that its copy is kept', p.said.join(' | ').replace(/\n+/g, ' '));
    check(copies().length === 1, 'the copy is still there');
    await p.openPdf('Other.pdf', { dir: 'pw' });
    check(!await p.evaluate(() => window.planmark.state.dirty), 'a PDF opened after it isn\'t marked as changed');
    await p.add({ ...RECT, id: 'other' });
    check(!!await until(() => copies().length === 2, 30000), 'one more changed PDF');
    await p.kill();

    p = await start({ later: false }); // one with a password and one without: this one is cancelled, that one comes back
    await p.locator('#recoverDlg button[value=ok]').click();
    await typePassword(p, null);
    await until(() => p.said.length, 8000);
    const st = await p.evaluate(() => ({ name: window.planmark.state.fileName, dirty: window.planmark.state.dirty, ids: window.planmark.state.items.map((x) => x.id).join() }));
    check(st.name === 'Other.pdf' && st.dirty && st.ids === 'other', 'the other one is recovered, as changed', JSON.stringify(st));
    check(/Recovered .*Other\.pdf/.test(await p.locator('#hint').innerText()) && p.said.some((m) => m.includes('Locked.pdf')), 'and each is reported as it went');
    await p.kill();

    p = await start({ later: false }); // and with the password it comes back
    await p.locator('#recoverDlg button[value=ok]').click();
    await typePassword(p, 'open-me');
    await until(() => p.evaluate(() => /^Recovered/.test(document.querySelector('#hint').textContent)), 10000);
    await p.tab('Locked.pdf');
    check((await p.items()).map((x) => x.id).join() === 'locked', 'the password entered: its markup is back');
    await p.stop();
  },
  notopened: async () => {
    const p = await start();
    await p.openPdf('First.pdf', { dir: 'no' });
    await p.openPdf('Front.pdf', { dir: 'no' }); await p.add({ ...RECT, id: 'front' });
    const seen = () => p.evaluate(() => ({ name: window.planmark.state.fileName, ids: window.planmark.state.items.map((x) => x.id).join(), home: [...document.querySelectorAll('.home, #empty')].some((e) => e.offsetParent), page: [...document.querySelectorAll('.page')].some((e) => e.offsetParent), on: [...document.querySelectorAll('.tab.on, .tab.active, .tab[aria-selected=true]')].map((t) => t.innerText.trim()).join() }));
    const before = await seen();
    check(before.name === 'Front.pdf' && before.page && !before.home, 'a changed PDF in front', JSON.stringify(before));
    const locked = await p.make({ password: 'open-me' });
    const open = (data, name) => p.evaluate(async ({ data, name }) => { const r = await window.planmark.openBytes(Uint8Array.from(atob(data), (c) => c.charCodeAt(0)), name, null); return { opened: !!r.session, cancelled: !!r.cancelled }; }, { data, name });
    const a = open(locked, 'Locked.pdf');
    await typePassword(p, null);
    check(JSON.stringify(await a) === '{"opened":false,"cancelled":true}', 'its password not entered: it doesn\'t open');
    let now = await seen();
    check(JSON.stringify(now) === JSON.stringify(before), 'the PDF that was in front is still there, not the start screen', JSON.stringify(now));
    check(!(await open(btoa('this is not a PDF'), 'Broken.pdf')).opened, 'a damaged file doesn\'t open');
    now = await seen();
    check(JSON.stringify(now) === JSON.stringify(before), 'and the PDF is still in front', JSON.stringify(now));
    const hosts = await p.evaluate(() => document.querySelectorAll('#viewer .pages').length);
    check(hosts === 2, 'nothing is left behind of the two that didn\'t open', `${hosts} for 2 PDFs`);
    await p.openPdf('Next.pdf', { dir: 'no' });
    const tabs = await p.evaluate(() => [...document.querySelectorAll('.tab')].filter((t) => t.offsetParent).map((t) => t.innerText.trim()));
    check(tabs.length === 3, 'the next PDF opens in a tab of its own, and no empty tab is left', JSON.stringify(tabs));
    await p.stop();
  },
  aiopen: async () => {
    const p = await start({ host: true });
    fs.mkdirSync(path.join(TMP, 'ai'), { recursive: true });
    const put = async (name, o) => { const f = path.join(TMP, 'ai', name); fs.writeFileSync(f, Buffer.from(await p.make(o), 'base64')); return f; };
    const locked = await put('Locked.pdf', { password: 'open-me' });
    const plain = await put('Plain.pdf', {});
    const ask = (file) => p.evaluate(async (file) => { const r = JSON.parse(await window.planmarkMCP.handle(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'open_file', arguments: { path: file } } }))).result; return { error: !!r.isError, text: r.content[0].text }; }, file);
    let r = await ask(plain);
    check(!r.error && r.text.includes('Plain.pdf'), 'an AI app opens a PDF', r.text.replace(/\s+/g, ' '));
    const a = ask(locked);
    await typePassword(p, null);
    r = await a;
    check(r.error && /password/.test(r.text), 'one whose password isn\'t entered: it\'s told the PDF didn\'t open', r.text.replace(/\s+/g, ' '));
    await p.stop();
  },
  samename: async () => {
    let p = await start();
    const one = await p.openPdf('Sheet.pdf', { dir: 'folder1' }); await p.add({ ...RECT, id: 'one' });
    const two = await p.openPdf('Sheet.pdf', { dir: 'folder2', pages: 2 }); await p.add({ ...RECT, id: 'two', page: 1 });
    check(!!await until(() => copies().length === 2, 30000), 'two PDFs called Sheet.pdf, a copy each');
    await p.kill();
    p = await start({ later: false });
    await p.locator('#recoverDlg button[value=ok]').click();
    await until(() => p.evaluate(() => /^Recovered/.test(document.querySelector('#hint').textContent)), 10000);
    const got = {};
    for (let i = 0; i < 2; i++) {
      await p.locator('.tab:visible').nth(i).click(); await p.waitForTimeout(300);
      Object.assign(got, await p.evaluate(() => { const s = window.planmark.state; return { [s.fileHandle.path]: { dirty: s.dirty, items: s.items.map((x) => `${x.id}@${x.page}`).join(), size: s.fileStamp?.size } }; }));
    }
    check(got[one]?.items === 'one@0' && got[one].dirty, 'the first has its markup, on its sheet', JSON.stringify(got[one]));
    check(got[two]?.items === 'two@1' && got[two].dirty, 'the second has its own', JSON.stringify(got[two]));
    check(got[one]?.size === fs.statSync(one).size && got[two]?.size === fs.statSync(two).size, 'each still tied to its own file');
    await p.stop();
  },
  crash: async () => {
    let p = await start();
    const file = await p.openPdf('Work.pdf', { dir: 'crash', pages: 3 });
    await p.evaluate(async () => { // a picture stamp
      const c = document.createElement('canvas'); c.width = c.height = 20; c.getContext('2d').fillRect(0, 0, 20, 20);
      const bytes = new Uint8Array(await (await new Promise((r) => c.toBlob(r))).arrayBuffer());
      (await import('/src/stamps.js')).addAsset({ id: 'pic1', kind: 'png', name: 'Pic', bytes, w: 20, h: 20 });
    });
    await p.add({ ...RECT, id: 'keep' });
    await p.add({ ...RECT, id: 'gone', rect: [300, 300, 340, 340] });
    await p.add({ ...RECT, id: 'words', type: 'text', page: 2, rect: [200, 200, 400, 240], text: 'Verify in field – 8" Ø', leaders: [], fontSize: 12, textColor: '#000000' });
    await p.add({ id: 'pic', type: 'stamp', page: 1, asset: 'pic1', rect: [100, 100, 140, 140], opacity: 1 });
    check(!!await until(async () => copies()[0] && (await p.read(copies()[0].pdf)).items.length === 4, 30000), 'a copy with all four markups');
    const before = copies()[0].at;
    await p.evaluate(() => window.planmark.deleteItemForTest('gone'));
    await p.evaluate(() => window.planmark.editItemForTest('keep', { rect: [120, 130, 220, 230] }));
    check(!!await until(() => copies()[0]?.at > before, 30000), 'and a new one after a deletion and a move');
    const was = await p.items();
    check(await p.kill() > 0, 'the browser is killed outright');
    p = await start({ later: false });
    await p.locator('#recoverDlg button[value=ok]').click();
    await until(() => p.evaluate(() => /^Recovered/.test(document.querySelector('#hint').textContent)), 10000);
    const now = await p.items();
    const essence = (l) => JSON.stringify(l.map((x) => [x.id, x.type, x.page, x.rect.map((v) => Math.round(v * 10) / 10), x.text || '', x.asset ? 'pic' : '']).sort());
    check(essence(now) === essence(was), 'every markup is back, on its sheet, in its place, with its words', essence(now));
    check(!now.some((x) => x.id === 'gone'), 'the deleted one stays deleted');
    check(await p.evaluate(async () => { const { getAsset } = await import('/src/stamps.js'); return !!getAsset(window.planmark.state.items.find((x) => x.type === 'stamp').asset)?.bytes?.length; }), 'the stamp has its picture');
    // Saved now: the file has the work, and the copy goes.
    check(await p.evaluate(() => window.planmark.save()) === true, 'it saves over its own file');
    check((await p.read(file)).items.length === 3, 'the file has the markups');
    check(!!await until(() => !copies().length, 5000), 'and the recovery copy is gone');
    await p.stop();
  },
  save: async () => {
    const p = await start();
    const file = await p.openPdf('Big.pdf', { dir: 'save', objects: 200000 });
    // Every copy handed over, with what it has.
    await p.evaluate(() => {
      window.__sent = [];
      const of = window.fetch;
      window.fetch = (u, o) => { if (String(o?.body || '').includes('"recoverySave"')) { const m = JSON.parse(o.body); window.__sent.push({ data: m.data, stamp: m.meta.stamp }); } return of(u, o); };
    });
    const ids = (i) => p.evaluate(async (i) => { const { importPdf } = await import('/src/pdfio.js'); return (await importPdf(Uint8Array.from(atob(window.__sent[i].data), (c) => c.charCodeAt(0)), () => '#000000')).items.map((x) => x.id).join(); }, i);
    await p.add({ ...RECT, id: 'one' });
    await p.waitForTimeout(3800); // (its copy is being made)
    check(await p.evaluate(() => window.__sent.length) === 0, 'a copy is under way');
    check(await p.evaluate(() => window.planmark.save()) === true, 'saved meanwhile');
    await p.add({ ...RECT, id: 'two' });
    await until(() => p.evaluate(() => window.__sent.length > 0), 40000);
    const first = await ids(0);
    check(first === 'one,two', 'changed again at once: the next copy has that change (not the older one, from before the save)', first);
    check(await p.evaluate(() => window.__sent[0].stamp?.size) === fs.statSync(file).size, 'and knows the file as it was saved');
    // The same, changed again before the save is done: the copy under way is older than the file now is.
    await until(() => copies().length === 1, 10000);
    await p.evaluate(() => window.planmark.save());
    await p.evaluate(() => { window.__sent = []; });
    await p.add({ ...RECT, id: 'two-b' });
    await p.waitForTimeout(7000);
    check(await p.evaluate(() => window.__sent.length) === 0, 'another copy under way');
    await p.evaluate(() => { window.__tamperSave = (b) => { window.planmark.addItemForTest({ id: 'two-c', type: 'rect', page: 0, rect: [60, 10, 90, 50], color: '#00ff00', width: 1, opacity: 1 }); return b; }; });
    check(await p.evaluate(() => window.planmark.save()) === true, 'saved, and changed while it was being saved');
    await p.evaluate(() => { delete window.__tamperSave; });
    await until(() => p.evaluate(() => window.__sent.length > 0), 40000);
    check((await ids(0)).includes('two-c') && await p.evaluate(() => window.__sent[0].stamp?.size) === fs.statSync(file).size, 'the older copy is given up: the next has the newest change, and knows the saved file', await ids(0));
    // A save that fails keeps the copy.
    await until(() => copies().length === 1, 10000);
    await p.evaluate(() => { window.__tamperSave = () => { throw new Error('made to fail'); }; });
    check(await p.evaluate(() => window.planmark.save()) === false, 'a save that fails');
    await p.waitForTimeout(500);
    check(copies().length === 1 && await p.evaluate(() => window.planmark.state.dirty), 'the copy is kept, and the PDF still has unsaved changes');
    // Changed while it was being saved.
    await p.evaluate(() => { window.__tamperSave = (b) => { window.planmark.addItemForTest({ id: 'three', type: 'rect', page: 0, rect: [10, 10, 50, 50], color: '#00ff00', width: 1, opacity: 1 }); return b; }; window.__sent = []; });
    check(await p.evaluate(() => window.planmark.save()) === true, 'one that\'s changed while it\'s being saved');
    await p.evaluate(() => { delete window.__tamperSave; });
    check(await p.evaluate(() => window.planmark.state.dirty), 'still has unsaved changes');
    check(!!await until(async () => copies()[0] && (await p.read(copies()[0].pdf)).items.some((x) => x.id === 'three'), 40000, 500), 'and gets a copy with them');
    await p.evaluate(() => window.planmark.save());
    check(!!await until(() => !copies().length, 5000), 'saved clean: no copy left');
    await p.stop();
  },
  signed: async () => {
    const p = await start();
    await p.openPdf('Signed.pdf', { objects: 150000 });
    await p.evaluate(() => { const s = window.planmark.state; s.diskBytes = s.baseBytes.slice(); }); // (as a signed file: changes are added at its end)
    await p.watchFrames();
    await p.add({ ...RECT, id: 'one' });
    const c = await until(() => copies()[0], 60000);
    check(!!c, 'a signed PDF gets its copy');
    const worst = Math.round(await p.evaluate(() => window.__worst));
    check(worst < 900, 'the screen keeps moving while it\'s made', `longest stop ${worst} ms`);
    const same = c && await p.evaluate((data) => { const b = Uint8Array.from(atob(data), (ch) => ch.charCodeAt(0)); const d = window.planmark.state.diskBytes; return b.length > d.length && d.every((v, i) => b[i] === v); }, fs.readFileSync(c.pdf).toString('base64'));
    check(same, 'and the signed part is byte for byte as it was');
    check(c && (await p.read(c.pdf)).items.map((x) => x.id).join() === 'one', 'with the markup');
    await p.stop();
  },
};

(async () => {
  const server = spawn('python3', [path.join(ROOT, 'serve.py'), String(PORT)], { stdio: 'ignore', env: { ...process.env, PLANMARK_SUPPORT: SUPPORT } });
  try {
    await until(() => fetch(URL).then((r) => r.ok, () => false), 10000);
    for (const [name, run] of Object.entries(parts)) {
      if (PARTS.length && !PARTS.includes(name)) continue;
      emptyFolder();
      console.log(`-- ${name}`);
      try { await run(); } catch (e) { check(false, `${name} ran to its end`, e.message.split('\n')[0]); }
    }
  } finally {
    server.kill();
    fs.rmSync(SUPPORT, { recursive: true, force: true });
    fs.rmSync(TMP, { recursive: true, force: true });
  }
  console.log(failed ? `${failed} failed` : 'all ok');
  process.exit(failed ? 1 : 0);
})();
