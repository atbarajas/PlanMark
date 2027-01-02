// Live sessions lose no work (owner, 2026-12-28): pictures (stamps, photos) reach everyone and are in
// the host's saved PDF, and a change still syncing when the host ends is waited for, or its author is
// told it isn't in the saved PDF. Two browsers stand in for two computers, each with its own copy of
// the shared folder; a small copier stands in for OneDrive, and can be held one way (slow syncing).
// Run with `python3 serve.py` going, then: node tests/ui-live-pictures.js. Exits 1 on a failure.
// (one part alone, so parts can run side by side: node tests/ui-live-pictures.js keys | pictures | waits | ended | older | repeats | repeatsaved | slow | stuck | pause | dropout | stays | elsewhere | behind | names | left1 | left2 | reopened | returned1 | returned2 | stale | remembered | twohosts | lateend | resentlate | editedagain | movedfirst | reopenedtwice | sametime1 | sametime2 | undo | flattened | slipped | undotheirs | undobetween | undorestored | redrawn | reordered | latedrawing | olddrawing1 | olddrawing2 | olddrawing3 | excludedundo | nextsession | slowlook | sheetsback | project | projectundo)
const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');

const URL = 'http://127.0.0.1:8765/index.html';
const ROOT = path.resolve(__dirname, '..');
const WORK = path.join(ROOT, 'tests/tmp', `live-${process.pid}`); // (inside the folder serve.py works in)
const PART = process.argv[2] || '';
const ENDING = /\\"ending\\": ?\{|\\"ended\\": ?true/; // the first write of an ending (older versions: "ended" at once)
const DIR = { A: path.join(WORK, 'A'), B: path.join(WORK, 'B') };
DIR.C = DIR.B; // (a third window, on B's computer)
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const T0 = Date.now();
let failed = 0;
const check = (ok, name, info) => { console.log(`${((Date.now() - T0) / 1000).toFixed(0).padStart(3)}s ${ok ? 'ok  ' : 'FAIL'} ${name}${info ? ` (${info})` : ''}`); if (!ok) failed++; };

// ---- the shared folder: the newer file wins, each way unless held ----
const on = { A: true, B: true }; // on.B: what B writes reaches A
let hold = null; // a file name not brought over yet (or a pattern)
const walk = (d) => (fs.existsSync(d) ? fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)])) : []);
function sync() {
  for (const [from, to] of [['A', 'B'], ['B', 'A']]) {
    if (!on[from]) continue;
    for (const f of walk(DIR[from])) {
      if (/(tmp|saving)$/.test(f) || (hold && (hold.test ? hold.test(path.basename(f)) : path.basename(f).includes(hold)))) continue;
      const g = path.join(DIR[to], path.relative(DIR[from], f));
      try {
        const s = fs.statSync(f);
        const t = fs.existsSync(g) && fs.statSync(g);
        if (t && s.mtimeMs <= t.mtimeMs + 1) continue;
        fs.mkdirSync(path.dirname(g), { recursive: true });
        fs.copyFileSync(f, g);
        fs.utimesSync(g, s.atime, s.mtime);
      } catch { /* being written: next time */ }
    }
  }
}

(async () => {
  for (const d of Object.values(DIR)) { fs.mkdirSync(d, { recursive: true }); fs.copyFileSync(path.join(ROOT, 'samples/sample-plan.pdf'), path.join(d, 'Plan.pdf')); }
  const syncing = setInterval(sync, 300);
  const b = await chromium.launch();
  const page = {};
  const said = { A: [], B: [], C: [] };
  let decline = null; // a question to answer Cancel to
  const start = async (k, storageState, app = null) => { // (storageState: what PlanMark kept on that computer; app: run first, for a pretend desktop app)
    const c = await b.newContext({ viewport: { width: 1400, height: 900 }, ...(storageState ? { storageState } : {}) });
    if (app) await c.addInitScript(app);
    const p = page[k] = await c.newPage();
    said[k] = [];
    p.on('pageerror', (e) => { console.log('page error:', k, e.message); failed++; });
    p.on('dialog', async (d) => { said[k].push(d.message()); if (decline?.test(d.message())) await d.dismiss(); else await d.accept(); });
    await p.goto(URL);
    await p.waitForFunction(() => window.planmark && window.planmarkHost);
    await p.waitForTimeout(700);
    const later = p.locator('button[value=later]');
    if (await later.isVisible()) await later.click();
  };
  const open = async (k) => {
    await page[k].evaluate(async ([url, full]) => {
      const r = await fetch(url, { cache: 'no-store' });
      await window.planmark.openBytes(new Uint8Array(await r.arrayBuffer()), 'Plan.pdf', { path: full });
    }, [`/${path.relative(ROOT, DIR[k])}/Plan.pdf`, path.join(DIR[k], 'Plan.pdf')]);
    await wait(800);
  };
  const until = async (fn, ms = 15000) => { for (const t = Date.now(); Date.now() - t < ms; await wait(250)) if (await fn()) return true; return false; };
  const name = async (k, v) => { // (starting one: the form in the Sessions panel; joining: a dialog)
    const form = page[k].locator('#ssForm');
    await page[k].locator('#ssForm:visible, #liveStartDlg[open]').first().waitFor();
    if (await form.isVisible()) { await page[k].fill('#ssYou', v); await page[k].click('#ssFormOk'); return; }
    await page[k].fill('#lvName', v); await page[k].click('#liveStartDlg button[value=ok]');
  };
  // A picture of random dots (so it doesn't squash small), as a stamp or as a photo on a rectangle.
  const place = (k, id, { side = 60, photo = false, pendingMs = 0 } = {}) => page[k].evaluate(async ([id, side, photo, pendingMs]) => {
    const S = await import('/src/stamps.js');
    const c = document.createElement('canvas'); c.width = c.height = side;
    const x = c.getContext('2d'); const im = x.createImageData(side, side);
    for (let i = 0; i < im.data.length; i += 65536) crypto.getRandomValues(im.data.subarray(i, i + 65536));
    for (let i = 3; i < im.data.length; i += 4) im.data[i] = 255;
    x.putImageData(im, 0, 0);
    const blob = await new Promise((r) => c.toBlob(r, photo ? 'image/jpeg' : 'image/png'));
    const bytes = new Uint8Array(await blob.arrayBuffer());
    const a = S.addAsset({ id: `pic${id}`, kind: photo ? 'photo' : 'png', name: id, bytes });
    if (pendingMs) { a.bytes = null; a.draft = new TextEncoder().encode('UNTRIMMED'); a.pending = new Promise((r) => setTimeout(() => { a.bytes = bytes; delete a.draft; a.pending = null; r(); }, pendingMs)); }
    const it = photo ? { id, type: 'rect', page: 0, rect: [100, 100, 200, 200], color: '#ff0000', width: 1, opacity: 1, photos: [{ id: `pic${id}`, name: id }] }
      : { id, type: 'stamp', kind: 'png', asset: `pic${id}`, name: id, page: 0, rect: [300, 300, 400, 400], opacity: 1, color: '#000000' };
    window.planmark.addItemForTest(it);
    return bytes.length;
  }, [id, side, photo, pendingMs]);
  const bytesOf = (k, id) => page[k].evaluate(async (id) => (await import('/src/stamps.js')).getAsset(`pic${id}`)?.bytes?.length || 0, id);
  const has = (k, id) => page[k].evaluate((id) => window.planmark.state.items.some((x) => x.id === id), id);
  const inSession = (k) => page[k].evaluate(() => !!window.planmark.state.live);
  const end = async () => { if (!(await page.A.locator('#ssLive').isVisible())) await page.A.evaluate(() => { window.planmarkHost.command('liveSession'); }); await page.A.click('#lvFinish'); };
  const begin = async () => {
    await page.A.evaluate(() => { window.planmarkHost.command('liveSession'); });
    await name('A', 'Alex');
    await until(() => inSession('A'));
    await until(() => fs.existsSync(path.join(DIR.B, 'Plan.pdf.planmark-session/session.json')));
    await wait(700);
    await open('B');
    await page.B.click('#lvBarJoin');
    await name('B', 'Riley');
    await until(() => inSession('B'));
  };
  // What a fresh PlanMark finds in A's saved PDF.
  const saved = async (ids) => {
    const c = await b.newContext();
    const p = await c.newPage();
    await p.goto(URL);
    await p.waitForFunction(() => window.planmark);
    const r = await p.evaluate(async ([url, ids]) => {
      const { getAsset } = await import('/src/stamps.js');
      await window.planmark.openBytes(new Uint8Array(await (await fetch(url, { cache: 'no-store' })).arrayBuffer()), 'Saved.pdf');
      return ids.map((id) => ({ id, there: window.planmark.state.items.some((x) => x.id === id), bytes: getAsset(`pic${id}`)?.bytes?.length || 0 }));
    }, [`/${path.relative(ROOT, DIR.A)}/Plan.pdf`, ids]);
    await c.close();
    return r;
  };

  try {
    const size = {};
    // A PDF with a page copied in another app: two markups with one id. (lock: only its form may be filled in)
    const pageCopied = async (lock = false) => {
      const spare = await (await b.newContext()).newPage();
      await spare.goto(URL);
      const made = Buffer.from(await spare.evaluate(async (lock) => {
        const { exportPdf } = await import('/src/pdfio.js');
        const { PDFDocument } = await import('/vendor/pdf-lib.esm.min.js');
        const d = await PDFDocument.create(); d.addPage([612, 792]);
        const doc = await PDFDocument.load(await exportPdf(await d.save(), [{ id: 'pipe', type: 'measure', page: 0, pts: [[100, 300], [300, 300]], color: '#1c62b9', width: 1, opacity: 1, subject: 'Pipe' }]));
        const [pg] = await doc.copyPages(doc, [0]); doc.addPage(pg);
        if (!lock) return [...await doc.save()];
        const { encryptPdf, newSecurity, permissionBits } = await import('/src/crypt.js');
        return [...await encryptPdf(await doc.save(), await newSecurity({ ownerPassword: 'Owner 1', P: permissionBits({ changes: 'forms' }) }))];
      }, lock));
      await spare.context().close();
      return made;
    };
    const both = async () => {
      for (const k of ['A', 'B', 'C']) { await page[k]?.context().close(); page[k] = null; }
      on.A = on.B = true;
      await start('A'); await start('B');
      await open('A');
      await begin();
      check(await until(() => page.A.evaluate(() => window.planmark.state.live?.people.size > 0)) && await inSession('B'), 'two computers in one session');
    };

    // ---- keys: shortcut keys go to the drawing, not the chat box, until it's clicked ----
    if (!PART || PART === 'keys') {
    await both();
    const P = page.A;
    const tool = () => P.evaluate(() => window.planmark.state.tool);
    const typed = () => P.inputValue('#lvMsg');
    await P.keyboard.press('r');
    check(await tool() === 'rect' && await typed() === '', 'R picks the rectangle right after the session starts', `${await tool()}, "${await typed()}"`);
    await P.keyboard.press('Escape');
    await P.click('#lvMsg');
    await P.keyboard.type('over here');
    check(await typed() === 'over here' && await tool() !== 'rect', 'a clicked chat box takes the typing');
    await P.keyboard.press('Enter');
    check(await until(() => page.B.evaluate(() => window.planmark.state.live?.chat.some((m) => m.text === 'over here'))), 'the message reaches the other computer');
    const at = await P.locator('.page').first().boundingBox();
    await P.mouse.click(at.x + 60, at.y + 60);
    await P.keyboard.press('r');
    check(await tool() === 'rect' && await typed() === '', 'after a click on the page, R picks the rectangle again', `${await tool()}, "${await typed()}"`);
    await P.keyboard.press('Escape');
    }

    // ---- pictures ----
    if (!PART || PART === 'pictures') {
    await both();
    size.stampB = await place('B', 'stampB');
    size.photoB = await place('B', 'photoB', { photo: true, side: 200 });
    size.bigA = await place('A', 'bigA', { side: 1100 }); // (over 3 MB: several files)
    check(size.bigA > 2.7e6, 'the big picture needs several files', `${size.bigA} bytes`);
    for (const [k, id] of [['A', 'stampB'], ['A', 'photoB'], ['B', 'bigA']]) check(await until(async () => (await has(k, id)) && (await bytesOf(k, id)) === size[id]), `${id} reaches ${k}, whole`);
    check(await page.A.evaluate(() => [...document.querySelectorAll('image')].some((x) => /^(blob|data):/.test(x.getAttribute('href') || ''))), 'the picture is drawn on the other computer');

    // A Snapshot still being trimmed: sent once it is, and never its untrimmed copy.
    size.snapB = await place('B', 'snapB', { pendingMs: 5000 });
    check(await until(() => has('A', 'snapB')) && (await bytesOf('A', 'snapB')) === 0, 'a Snapshot\'s markup comes first');
    check(await until(async () => (await bytesOf('A', 'snapB')) === size.snapB), 'then its picture, once trimmed');
    check(!walk(DIR.A).filter((f) => /pic-/.test(f)).some((f) => fs.readFileSync(f, 'utf8').includes(Buffer.from('UNTRIMMED').toString('base64').slice(0, 11))), 'its untrimmed copy is never written');

    // Someone who comes in later gets them all.
    await page.B.context().close();
    await start('B'); await open('B');
    await page.B.click('#lvBarJoin'); await name('B', 'Riley');
    check(await until(async () => (await inSession('B')) && (await bytesOf('B', 'bigA')) === size.bigA && (await bytesOf('B', 'stampB')) === size.stampB), 'someone joining later gets every picture');

    await end();
    check(await until(async () => !(await inSession('A')), 40000), 'the host ends it');
    for (const x of await saved(['stampB', 'photoB', 'bigA', 'snapB'])) check(x.there && x.bytes === size[x.id], `${x.id} is in the saved PDF with its picture`, `${x.bytes} of ${size[x.id]} bytes`);
    }

    // ---- ending with a change still on its way ----
    if (!PART || PART === 'waits') {
    await both();
    on.B = false;
    size.lateB = await place('B', 'lateB');
    await wait(1500);
    said.A.length = said.B.length = 0;
    await end();
    await until(async () => /Riley/.test(await page.A.locator('#busyText').textContent())); // ("Asking for everyone's last changes…" comes first)
    check(/Riley/.test(await page.A.locator('#busyText').textContent()), 'ending waits for the others', await page.A.locator('#busyText').textContent());
    await wait(4000);
    check(await inSession('A'), 'still on while a change is on its way');
    on.B = true;
    check(await until(async () => !(await inSession('A')), 30000), 'it ends once the change is in');
    check(said.A.length === 1, 'the host is asked nothing more', said.A.slice(1).join(' | '));
    check(await until(() => said.B.length > 0, 30000) && /has your changes/.test(said.B[0]), 'the guest is told the saved PDF has their changes', said.B[0]);
    const [r] = await saved(['lateB']);
    check(r.there && r.bytes === size.lateB, 'the late change is in the saved PDF with its picture');
    }

    // ---- ending without waiting any longer ----
    if (!PART || PART === 'ended') {
    await both();
    on.B = false;
    await place('B', 'lostB');
    await wait(1500);
    said.A.length = said.B.length = 0;
    decline = /haven't confirmed|hasn't confirmed/;
    await end();
    await until(() => page.A.locator('#busyCancel').isVisible());
    await page.A.click('#busyCancel');
    check(await until(() => said.A.some((t) => decline.test(t) && /Riley/.test(t))), 'the host is told who hasn\'t confirmed');
    await wait(500);
    check(await inSession('A'), 'Cancel: the session is still on');
    decline = null;
    await end();
    await until(() => page.A.locator('#busyCancel').isVisible());
    await page.A.click('#busyCancel');
    check(await until(async () => !(await inSession('A')), 30000), 'OK: it ends');
    check(await until(() => said.B.length > 0, 30000) && /before one of your changes got there/.test(said.B[0]) && !/has your changes/.test(said.B[0]), 'the guest is told their change isn\'t in it', said.B[0]);
    check((await has('B', 'lostB')) && (await page.B.evaluate(() => window.planmark.state.dirty)), 'and still has it, as an unsaved change');
    const [r] = await saved(['lostB']);
    check(!r.there, 'the saved PDF really doesn\'t have it');
    }
    // ---- a host on an older PlanMark: its end says nothing about pictures, and it can't have had them ----
    if (!PART || PART === 'older') {
    await both();
    size.oldB = await place('B', 'oldB');
    check(await until(async () => (await bytesOf('A', 'oldB')) === size.oldB && (await page.B.evaluate(() => !window.planmark.state.live.picOut.size))), 'the picture is sent');
    await page.A.waitForTimeout(500);
    on.A = false;
    said.B.length = 0;
    await end();
    await until(() => page.A.locator('#busyCancel').isVisible());
    on.A = true; await wait(700); on.A = false; // (the question reaches B; the end doesn't yet)
    check(await until(async () => !(await inSession('A')), 30000), 'the host ends it');
    for (const f of walk(DIR.A).filter((x) => /planmark-session/.test(x) && !/pic-/.test(x))) {
      const old = fs.readFileSync(f, 'utf8');
      const now = /\.jsonl$/.test(f) ? old.split('\n').map((l) => { if (!l) return l; const { got, noPictures, ...o } = JSON.parse(l); return JSON.stringify(o); }).join('\n')
        : JSON.stringify((({ got, noPictures, ...o }) => o)(JSON.parse(old)));
      if (now !== old) fs.writeFileSync(f, now);
    }
    on.A = true;
    check(await until(() => said.B.length > 0, 20000) && /saved PDF doesn't have it/.test(said.B[0]), 'the guest is told their picture isn\'t in it', said.B[0]);
    }

    // ---- a page copied in another app: two markups came with one id (ownIds in pdfio.js) ----
    if (!PART || PART === 'repeats') {
      const plan = fs.readFileSync(path.join(DIR.A, 'Plan.pdf'));
      const twice = await pageCopied();
      for (const d of Object.values(DIR)) fs.writeFileSync(path.join(d, 'Plan.pdf'), twice);
      const pipes = (k) => page[k].evaluate(() => window.planmark.state.items.filter((i) => i.subject === 'Pipe').map((i) => `${i.page}:${i.id}:${i.pts[1][0] - i.pts[0][0]}`).sort().join());
      const cut = (k, id, len) => page[k].evaluate(([i, n]) => { const m = window.planmark.state.items.find((x) => x.id === i); window.planmark.editItemForTest(i, { pts: [m.pts[0], [m.pts[0][0] + n, m.pts[0][1]]] }); }, [id, len]);
      await both();
      const raw = fs.readFileSync(path.join(DIR.B, 'Plan.pdf'));
      const said1 = JSON.parse(fs.readFileSync(path.join(DIR.B, 'Plan.pdf.planmark-session/session.json'), 'utf8'));
      check(said1.sheets === 2 && said1.pages === -1, 'older versions are kept out of the session: its page count is none they have', JSON.stringify([said1.pages, said1.sheets]));
      check(!raw.equals(twice), 'the host\'s PDF is saved with an id for each before the session starts');
      await cut('B', 'pipe~copy2', 50);
      check(await until(async () => (await pipes('A')) === '0:pipe:200,1:pipe~copy2:50'), 'the guest shortens the copy: the host has just that one shorter', await pipes('A'));
      await cut('A', 'pipe', 120);
      check(await until(async () => (await pipes('B')) === '0:pipe:120,1:pipe~copy2:50'), 'the host shortens the first one: the guest too', await pipes('B'));
      // Saved, closed and opened again, then a new session: someone may still have it open from before.
      await end(); await until(async () => !(await inSession('A')), 30000);
      await page.A.context().close(); await start('A'); await open('A');
      await page.A.evaluate(() => { window.planmarkHost.command('liveSession'); }); await name('A', 'Alex');
      await until(() => inSession('A'));
      const again = JSON.parse(fs.readFileSync(path.join(DIR.A, 'Plan.pdf.planmark-session/session.json'), 'utf8'));
      check(!again.ended && again.id !== said1.id && again.sheets === 2 && again.pages === -1, 'saved and opened again: older versions are kept out of a new session too', JSON.stringify([again.pages, again.sheets]));
      await until(() => JSON.parse(fs.readFileSync(path.join(DIR.B, 'Plan.pdf.planmark-session/session.json'), 'utf8')).id === again.id);
      // The copy deleted (its page stays), saved and opened again: nothing left to see it by, and still so.
      await end(); await until(async () => !(await inSession('A')), 30000);
      await page.A.evaluate(() => { const s = window.planmark.state; s.items = s.items.filter((i) => i.id !== 'pipe~copy2'); window.planmark.markDirty(); });
      await page.A.evaluate(() => { window.planmarkHost.command('save'); });
      check(await until(() => page.A.evaluate(() => !window.planmark.state.dirty)) && (await pipes('A')) === '0:pipe:120', 'the copy is deleted and that is saved', await pipes('A'));
      await page.A.context().close(); await start('A'); await open('A');
      check((await pipes('A')) === '0:pipe:120', 'opened again: one pipe');
      const given = fs.readFileSync(path.join(DIR.A, 'Plan.pdf')); // (with ids of its own)
      await page.A.evaluate(() => { window.planmarkHost.command('liveSession'); }); await name('A', 'Alex');
      await until(() => inSession('A'));
      const third = JSON.parse(fs.readFileSync(path.join(DIR.A, 'Plan.pdf.planmark-session/session.json'), 'utf8'));
      check(third.id !== again.id && third.sheets === 2 && third.pages === -1, 'older versions are still kept out: one may have the PDF open from before', JSON.stringify([third.pages, third.sheets]));
      await until(() => JSON.parse(fs.readFileSync(path.join(DIR.B, 'Plan.pdf.planmark-session/session.json'), 'utf8')).id === third.id);
      // The session started by an older PlanMark, on the PDF as it was: not joined.
      await page.B.context().close(); page.B = null;
      on.A = on.B = false;
      const f = path.join(DIR.B, 'Plan.pdf.planmark-session/session.json');
      const info = JSON.parse(fs.readFileSync(f, 'utf8')); delete info.ids; fs.writeFileSync(f, JSON.stringify(info));
      fs.writeFileSync(path.join(DIR.B, 'Plan.pdf'), twice);
      await start('B'); await open('B');
      await until(() => page.B.locator('#liveBar').isVisible());
      await page.B.click('#lvBarJoin');
      if (await page.B.locator('#liveStartDlg').isVisible()) await name('B', 'Riley');
      check(await until(() => said.B.some((t) => /older PlanMark/.test(t) && /Ask Alex/.test(t))) && !(await inSession('B')), 'an older PlanMark\'s session on such a PDF isn\'t joined, and it says why', said.B.join(' | '));
      check((await pipes('B')) === '0:pipe:200,1:pipe~copy2:200', 'its markups are as they were');
      // Nor with the PDF saved here since: the older one may still have it from before.
      await page.B.context().close(); page.B = null;
      fs.writeFileSync(path.join(DIR.B, 'Plan.pdf'), given);
      await start('B'); await open('B');
      await until(() => page.B.locator('#liveBar').isVisible());
      await page.B.click('#lvBarJoin');
      if (await page.B.locator('#liveStartDlg').isVisible()) await name('B', 'Riley');
      check(await until(() => said.B.some((t) => /older PlanMark/.test(t) && /Ask Alex/.test(t))) && !(await inSession('B')) && (await pipes('B')) === '0:pipe:120', 'nor with the PDF as it was saved since', said.B.join(' | '));
      on.A = on.B = true;
      for (const d of Object.values(DIR)) fs.writeFileSync(path.join(d, 'Plan.pdf'), plan);
    }

    // ---- the same, and the save before the session isn't an ordinary one ----
    if (!PART || PART === 'repeatsaved') {
      const plan = fs.readFileSync(path.join(DIR.A, 'Plan.pdf'));
      const f = path.join(DIR.A, 'Plan.pdf');
      const session = path.join(DIR.A, 'Plan.pdf.planmark-session/session.json');
      const fresh = async (bytes) => {
        for (const k of ['A', 'B']) { await page[k]?.context().close(); page[k] = null; }
        fs.rmSync(path.dirname(session), { recursive: true, force: true });
        fs.writeFileSync(f, bytes);
        await start('A', undefined, () => {
          window.webkit = { messageHandlers: { host: { postMessage: async (m) => {
            if (m.cmd === 'msStatus') return { signedIn: false };
            if (m.cmd === 'recents' || m.cmd === 'recoveryList') return [];
            if (!['fileToken', 'save', 'fileInfo', 'saveFile', 'sessionIO'].includes(m.cmd)) return undefined;
            const r = await (await fetch('/__host', { method: 'POST', body: JSON.stringify(m) })).json();
            if (r.error) throw new Error(r.error);
            return r.result;
          } } } };
        });
        await open('A');
      };
      const ask = async () => { await page.A.evaluate(() => { window.planmarkHost.command('liveSession'); }); await name('A', 'Alex'); };
      const ids = (file) => page.A.evaluate(async (b) => { const r = await (await import('/src/pdfio.js')).importPdf(new Uint8Array(b), () => '#000000'); return [r.items.length, r.renamed.size]; }, [...fs.readFileSync(file)]);
      on.A = on.B = false;
      const twice = await pageCopied();
      // Changed on disk meanwhile: saved as a copy instead.
      await fresh(twice);
      fs.writeFileSync(f, twice); fs.utimesSync(f, new Date(), new Date(Date.now() + 60000));
      const copy = path.join(DIR.A, 'My copy.pdf');
      await page.A.route('**/__host', async (route) => {
        const m = JSON.parse(route.request().postData() || '{}');
        if (m.cmd === 'save' && !m.path) await route.continue({ postData: JSON.stringify({ ...m, path: copy }) }); else await route.continue();
      });
      await ask();
      await page.A.click('#conflictDlg button[value=copy]');
      check(await until(() => said.A.some((t) => /wasn't started/.test(t))), 'saved as a copy: the session isn\'t started, and it says so', said.A.join(' | '));
      check(fs.existsSync(copy) && !fs.existsSync(session) && !(await inSession('A')) && fs.readFileSync(f).equals(twice), 'the copy is there, and nothing was started on the first file');
      // Only its form may be filled in: new ids would be a change to its markups.
      const locked = await pageCopied(true);
      await fresh(locked);
      await ask();
      check(await until(() => page.A.locator('#pwDlg').isVisible()), 'markups may not be changed: the permissions password is asked for');
      await page.A.click('#pwDlg button[value=cancel]');
      await wait(1500);
      check(fs.readFileSync(f).equals(locked) && !fs.existsSync(session) && !(await inSession('A')), 'Cancel: nothing saved, nothing started');
      check(await page.A.evaluate(() => window.planmark.save()) && !fs.readFileSync(f).equals(locked), 'a save without it goes through, as for its form');
      check((await ids(f)).join() === '2,1', 'and leaves the markups with the ids they had', (await ids(f)).join());
      await ask();
      await until(() => page.A.locator('#pwDlg').isVisible());
      await page.A.fill('#pwInput', 'Owner 1'); await page.A.click('#pwDlg button[value=ok]');
      check(await until(() => inSession('A')), 'with the password the session starts');
      check((await ids(f)).join() === '2,0', 'on a PDF with an id for each', (await ids(f)).join());
      // Certified, markups not allowed.
      await fresh(twice);
      await page.A.evaluate(() => { window.planmark.state.sigLock = { p: 2, kind: 'certify', by: 'Pat Example' }; });
      await ask();
      check(await until(() => said.A.some((t) => /break the signature/.test(t))) && fs.readFileSync(f).equals(twice) && !fs.existsSync(session), 'certified without markups: it says why, and nothing is saved or started', said.A.join(' | '));
      on.A = on.B = true;
      for (const d of Object.values(DIR)) fs.writeFileSync(path.join(d, 'Plan.pdf'), plan);
    }

    // ---- a save while an earlier picture is still being read ----
    if (!PART || PART === 'slow') {
    await both();
    let held = 0;
    await page.A.route('**/__host', async (route) => {
      const m = route.request().postData() || '';
      if (/"op":"read"/.test(m) && /pic-/.test(m) && !held++) await wait(6000);
      await route.continue();
    });
    size.slow1 = await place('B', 'slow1');
    check(await until(async () => held > 0), 'the first picture is slow to read');
    size.slow2 = await place('B', 'slow2');
    await until(() => new Set(walk(DIR.A).filter((f) => /pic-/.test(f))).size === 2);
    check(await page.A.evaluate(() => window.planmark.save()), 'the host saves meanwhile');
    for (const x of await saved(['slow1', 'slow2'])) check(x.there && x.bytes === size[x.id], `${x.id} is in the saved PDF with its picture`, `${x.bytes} of ${size[x.id]} bytes`);
    }

    // ---- one write that gets no answer: the others' changes still come in, and it's said ----
    if (!PART || PART === 'stuck') {
    await both();
    // (the panel only shows what's in it while it's open)
    const text = (k, id) => page[k].evaluate((id) => document.querySelector(id).textContent, id);
    let stuck = true;
    let refuse = false;
    let asked = 0;
    await page.A.route('**/__host', async (route) => {
      if (/"op":"append"/.test(route.request().postData() || '')) { asked++; while (stuck) await wait(200); if (refuse) { await route.abort(); return; } }
      await route.continue();
    });
    await place('A', 'fromA');
    check(await until(() => asked === 1), 'the host\'s change gets no answer');
    await place('B', 'fromB');
    check(await until(() => has('A', 'fromB')), 'the guest\'s change still reaches the host');
    check(await until(async () => /taking a while to send/.test(await text('A', '#lvState')), 30000), 'the host is told theirs aren\'t going', await text('A', '#lvState'));
    check(/Live session: .*taking a while/.test(await text('A', '#hint')), 'in the hint line too');
    check(await until(async () => /Alex.*\(host\).*not heard from since/.test(await text('B', '#lvWho')), 60000), 'the guest sees the host has gone quiet', await text('B', '#lvWho'));
    check(await until(async () => /nothing has come from Alex, the host/.test(await text('B', '#hint'))), 'and is told', await text('B', '#hint'));
    check(!/not heard from/.test(await text('A', '#lvWho')) && /Riley/.test(await text('A', '#lvWho')), 'the host still sees the guest', await text('A', '#lvWho'));
    check(!(await has('B', 'fromA')) && asked === 1, 'nothing sent twice meanwhile');
    // Then it fails, with a reason: the hint line says that instead.
    refuse = true;
    stuck = false;
    check(await until(async () => /check OneDrive is running/.test(await text('A', '#hint')), 8000), 'it fails: the hint line gives the reason now', await text('A', '#hint'));
    refuse = false;
    check(await until(async () => /working again/.test(await text('A', '#hint'))), 'and that it works again', await text('A', '#hint'));
    check(await until(() => has('B', 'fromA')), 'answered: the change reaches the guest');
    check(await until(async () => !/not heard from/.test(await text('B', '#lvWho')) && !/taking a while/.test(await text('A', '#lvState'))), 'and all is well again');
    // Half way through a markup for a long time: still heard from.
    const heard = () => page.A.evaluate(() => [...window.planmark.state.live.people.values()][0].heard);
    await page.B.evaluate(() => { window.planmark.state.textEdit = { held: true }; });
    const from = Date.now();
    check(await until(async () => (await heard()) > from + 10000, 40000), 'someone in the middle of a markup is still heard from');
    await page.B.evaluate(() => { window.planmark.state.textEdit = null; });
    }

    // ---- the host is ending: a guest's markups wait, and carry on if the host stays after all ----
    if (!PART || PART === 'pause') {
    await both();
    const paused = () => page.B.locator('#busy').isVisible();
    // The host stays in it: a picture of B's that can't come in, and Cancel.
    hold = 'pic-';
    await place('B', 'pauseB');
    await until(() => has('A', 'pauseB'));
    decline = /haven't come in|hasn't come in/;
    await end();
    check(await until(paused), 'the guest waits while the host ends', await page.B.locator('#busyText').textContent());
    await page.B.keyboard.press('Control+z');
    check(await has('B', 'pauseB'), 'keys wait too');
    await until(() => page.A.locator('#busyCancel').isVisible());
    await page.A.click('#busyCancel');
    check(await until(async () => !(await paused())), 'the host stays in it after all: the guest carries on');
    const notice = () => page.B.evaluate(() => (document.querySelector('#liveSaid').hidden ? '' : document.querySelector('#liveSaidText').textContent));
    check(/didn't end the live session after all/.test(await notice()), 'and is told so', await notice());
    await page.B.click('#liveSaidOk');
    check(await notice() === '', 'OK takes the message down');
    check(await inSession('A') && await inSession('B'), 'both still in the session');
    // The host cancels and ends again before the guest has read either: the guest waits, and confirms.
    await end();
    await until(paused);
    let holding = true; // (B reads nothing meanwhile)
    await page.B.route('**/__host', async (route) => {
      if (/"op":"(list|read)"/.test(route.request().postData() || '')) while (holding) await wait(100);
      await route.continue();
    });
    await wait(500);
    await until(() => page.A.locator('#busyCancel').isVisible());
    await page.A.click('#busyCancel');
    await until(async () => !(await page.A.locator('#busy').isVisible()));
    await wait(500);
    await end();
    await wait(1500);
    await page.B.evaluate(() => { document.querySelector('#hint').textContent = ''; });
    holding = false;
    check(await until(() => page.A.evaluate(() => window.planmark.state.live.closed?.size > 0), 12000), 'cancelled and ended again at once: the guest confirms the new one');
    check(await paused() && !/carry on/.test(`${await page.B.evaluate(() => document.querySelector('#hint').textContent)} ${await notice()}`), 'and still waits, not told to carry on');
    await page.B.unroute('**/__host');
    await until(() => page.A.locator('#busyCancel').isVisible());
    await page.A.click('#busyCancel');
    check(await until(async () => !(await paused())), 'cancelled again: the guest carries on');
    // Again, and the guest chooses to keep working.
    await end();
    check(await until(paused), 'ending again: the guest waits again');
    await page.B.click('#busyCancel');
    await wait(4000);
    check(!(await paused()), 'Keep working: not stopped again');
    await until(() => page.A.locator('#busyCancel').isVisible());
    await page.A.click('#busyCancel');
    check(await until(async () => /after all/.test(await notice())), 'then the host stays in it: told while working too');
    await wait(1500);
    decline = null;
    hold = null;
    said.B.length = 0;
    await end();
    check(await until(async () => !(await inSession('B')), 40000) && !(await paused()), 'it ends: the guest is free again');
    check(await until(() => said.B.length > 0) && /has your changes/.test(said.B[0]), 'and told their changes are in', said.B[0]);
    }

    // ---- the end can't be written, and the host stays: nobody has been told it ended ----
    // ---- the host drops out part way through ending ----
    if (!PART || PART === 'dropout') {
    await both();
    const says = () => page.B.evaluate(() => (document.querySelector('#busy').hidden ? '' : document.querySelector('#busyText').textContent));
    const notice = () => page.B.evaluate(() => (document.querySelector('#liveSaid').hidden ? '' : document.querySelector('#liveSaidText').textContent));
    await page.A.route('**/__host', async (route) => { // (the end can't be written)
      const d = route.request().postData() || '';
      if (/"op":"write"/.test(d) && /session\.json/.test(d) && ENDING.test(d)) { await route.abort(); return; }
      await route.continue();
    });
    let answer; // the host's question stays up until answered
    const asked = new Promise((r) => { answer = r; });
    page.A.removeAllListeners('dialog');
    page.A.on('dialog', (d) => { if (/couldn't tell the others/.test(d.message())) answer(d); else d.accept(); });
    await end();
    check(await until(async () => /are being saved into the PDF/.test(await says())), 'the guest is told their changes are being saved');
    const d = await asked;
    on.A = false; // nothing of the host's gets through
    check(await until(async () => /nothing has come from them since/.test(await says()), 70000), 'the host not heard from: the guest is told that instead', await says());
    on.A = true;
    await d.dismiss();
    check(await until(async () => await says() === '' && /after all/.test(await notice())), 'the host is back and stays in it: the guest is told, and carries on', await notice());
    await wait(3000);
    check(/after all/.test(await notice()), 'the message stays up to be read');
    }

    if (!PART || PART === 'stays') {
    await both();
    const info = () => JSON.parse(fs.readFileSync(path.join(DIR.A, 'Plan.pdf.planmark-session/session.json'), 'utf8'));
    const journal = () => walk(DIR.A).filter((f) => /\.jsonl$/.test(f) && !/pic-/.test(f)).map((f) => fs.readFileSync(f, 'utf8')).join('\n');
    let lands = false; // the write lands all the same, its answer lost, and the folder out of reach from then on
    let gone = false;
    let tried = 0;
    await page.A.route('**/__host', async (route) => {
      const d = route.request().postData() || '';
      if (gone && /"cmd":"sessionIO"/.test(d)) { await route.abort(); return; }
      if (/"op":"write"/.test(d) && /session\.json/.test(d) && ENDING.test(d)) { tried++; if (lands) { await route.fetch(); gone = true; } await route.abort(); return; }
      await route.continue();
    });
    decline = /couldn't tell the others/;
    said.A.length = said.B.length = 0;
    await end();
    check(await until(() => said.A.some((t) => decline.test(t)), 60000) && tried === 1, 'the end can\'t be written: the host is asked');
    await wait(4000);
    check(await inSession('A') && await inSession('B') && !said.B.length, 'Cancel: both still in the session', said.B[0]);
    check(!/"k":"end"/.test(journal()), 'no end line was written');
    check(await until(async () => !(await page.B.locator('#busy').isVisible())), 'the guest carries on');
    await place('B', 'afterB'); await place('A', 'afterA');
    check(await until(async () => (await has('A', 'afterB')) && (await has('B', 'afterA'))), 'changes still go both ways');
    // Again, but the write lands (not yet reaching B): put back.
    lands = true;
    said.A.length = 0;
    await end();
    await until(() => said.A.some((t) => /End the live session/.test(t)));
    await until(() => page.B.locator('#busy').isVisible());
    await until(() => page.A.evaluate(() => window.planmark.state.live.closed?.size > 0));
    on.A = false;
    check(await until(() => said.A.some((t) => decline.test(t)), 60000) && tried === 2, 'its answer lost: the host is asked again');
    gone = false;
    check(await until(() => !info().ended && !info().ending), 'staying: session.json says it\'s still going on');
    on.A = true;
    await wait(8000);
    check(await inSession('A') && await inSession('B'), 'both still in it');
    // And then it does end.
    decline = null;
    await page.A.unroute('**/__host');
    await end();
    check(await until(async () => !(await inSession('A')) && !(await inSession('B')), 60000) && info().ended && /"k":"end"/.test(journal()), 'ended for both, once it can be written');
    }

    // ---- the guest's wait covers only the session's own document ----
    if (!PART || PART === 'elsewhere') {
    await both();
    // (open in another tab already, so nothing but the switch itself could take the wait away)
    const other = () => page.B.evaluate(async ([url, full]) => { await window.planmark.openBytes(new Uint8Array(await (await fetch(url)).arrayBuffer()), 'Other.pdf', { path: full }); }, ['/samples/sample-plan.pdf', path.join(DIR.B, 'Other.pdf')]);
    await other();
    await open('B');
    check(await inSession('B'), 'the session\'s PDF in front');
    hold = 'pic-';
    await place('B', 'elseB');
    await until(() => has('A', 'elseB'));
    await end();
    check(await until(() => page.B.locator('#busy').isVisible()), 'the guest waits');
    await other();
    check(await page.B.evaluate(() => window.planmark.state.fileName === 'Other.pdf' && !window.planmark.state.live), 'another PDF comes to the front');
    check(!(await page.B.locator('#busy').isVisible()), 'and isn\'t covered by the wait');
    hold = null;
    }

    // ---- a guest looking at another PDF when it ends; and one back after leaving too soon ----
    if (!PART || PART === 'behind') {
    await both();
    // B leaves before its picture is all sent (its files taken away), and comes back in the same window.
    size.backB = await place('B', 'backB');
    check(await until(async () => (await bytesOf('A', 'backB')) === size.backB), 'a picture from B');
    await page.B.evaluate(() => { window.planmarkHost.command('liveSession'); });
    await page.B.click('#lvLeave');
    await until(async () => !(await inSession('B')));
    const pics = () => walk(DIR.B).filter((f) => /pic-/.test(f));
    on.A = false;
    for (const f of pics()) fs.rmSync(f);
    await page.B.evaluate(() => { window.planmarkHost.command('liveSession'); });
    await page.B.waitForTimeout(1000);
    await page.B.click('#lvBarJoin'); await name('B', 'Riley');
    check(await until(() => pics().length === 1), 'B back in the same window: its picture is sent again');
    on.A = true;
    await wait(1500);
    // Now B is behind another PDF.
    await page.B.evaluate(async () => { window.__liveTab = window.planmark.state; await window.planmark.openBytes(new Uint8Array(await (await fetch('/samples/layers-test.pdf')).arrayBuffer()), 'Other.pdf'); });
    check(!(await inSession('B')), 'B looks at another PDF');
    size.lastA = await place('A', 'lastA');
    await wait(500);
    await end();
    check(await until(async () => !(await inSession('A')), 40000), 'the host ends it');
    check(await until(async () => (await bytesOf('B', 'lastA')) === size.lastA, 20000), 'the last picture still reaches B');
    }

    // ---- two people with one name ----
    if (!PART || PART === 'names') {
    await both();
    await start('C'); await open('C');
    await page.C.click('#lvBarJoin'); await name('C', 'Riley');
    check(await until(() => page.A.evaluate(() => window.planmark.state.live.people.size === 2)), 'two people called Riley');
    await page.C.route('**/__host', (route) => route.abort()); // (one of them cut off, and the other heard from since)
    const [cut, other] = [await page.C.evaluate(() => window.planmark.state.live.client), await page.B.evaluate(() => window.planmark.state.live.client)];
    await until(() => page.A.evaluate(([c, o]) => { const p = window.planmark.state.live.people; return p.get(o).heard > p.get(c).heard + 1000; }, [cut, other]), 20000);
    said.A.length = 0;
    await end();
    await wait(9000);
    check(await inSession('A') && /Riley/.test(await page.A.locator('#busyText').textContent()), 'the host waits for both');
    await page.A.click('#busyCancel');
    check(await until(() => said.A.some((t) => /Riley hasn't confirmed/.test(t))), 'and is told about the one not heard from');
    }

    // ---- left and came back, with the first visit's change still syncing ----
    if (!PART || /^left/.test(PART)) {
    const comeBack = async (id) => {
      await both();
      await until(() => page.A.evaluate(() => window.planmark.state.live.people.size === 1));
      hold = await page.B.evaluate(() => window.planmark.state.live.client);
      size[id] = await place('B', id);
      await until(() => page.B.evaluate(() => !window.planmark.state.live.outbox.length && !window.planmark.state.live.picOut.size));
      await page.B.evaluate(() => { window.planmarkHost.command('liveSession'); });
      await page.B.click('#lvLeave');
      await until(async () => !(await inSession('B')));
      await page.B.evaluate(() => { window.planmarkHost.command('liveSession'); });
      await page.B.waitForTimeout(1000);
      await page.B.click('#lvBarJoin'); await name('B', 'Riley');
      await until(() => page.A.evaluate(() => window.planmark.state.live.people.size === 2));
      said.A.length = said.B.length = 0;
      await end();
    };
    if (PART !== 'left2') {
    await comeBack('left1');
    // (longer than the first visit takes to count as over)
    await wait(35000);
    check(await inSession('A'), 'the host waits for a change from the first visit, though the second has answered');
    hold = null;
    check(await until(async () => !(await inSession('A')), 20000), 'and ends once it is in');
    const [x] = await saved(['left1']);
    check(x.there && x.bytes === size.left1, 'it is in the saved PDF');
    }
    if (PART !== 'left1') {
    await comeBack('left2');
    await until(() => page.A.locator('#busyCancel').isVisible());
    await page.A.click('#busyCancel');
    check(await until(async () => !(await inSession('A')), 20000), 'ended without it');
    check(await until(() => said.B.length > 0, 20000) && /before one of your changes got there/.test(said.B[0]), 'the guest is told, though it was made on the first visit', said.B[0]);
    hold = null;
    }
    }

    // ---- closed PlanMark and came back, with the first visit's picture still syncing ----
    if (!PART || PART === 'reopened') {
    await both();
    hold = 'pic-';
    size.againB = await place('B', 'againB');
    check(await until(() => has('A', 'againB')) && (await bytesOf('A', 'againB')) === 0, 'the markup reaches the host before its picture');
    await until(() => walk(DIR.B).some((f) => /pic-/.test(f)));
    await page.B.context().close(); await start('B'); await open('B');
    await page.B.click('#lvBarJoin'); await name('B', 'Riley');
    check(await until(async () => (await bytesOf('B', 'againB')) === size.againB), 'B back after closing PlanMark, with the picture');
    await until(() => page.A.evaluate(() => window.planmark.state.live.people.size === 2));
    said.A.length = said.B.length = 0;
    await end();
    await until(() => page.A.locator('#busyCancel').isVisible());
    await page.A.click('#busyCancel');
    check(await until(async () => !(await inSession('A')), 20000), 'ended without the picture');
    check(await until(() => said.B.length > 0, 20000) && /saved PDF doesn't have it/.test(said.B[0]), 'the guest is told their picture isn\'t in it', said.B[0]);
    hold = null;
    }

    // ---- the host back under a new id, its journal synced before session.json says so ----
    for (const [part, late] of [['returned1', 'closing'], ['returned2', 'end']]) {
      if (PART && PART !== part) continue;
      if (!PART) fs.rmSync(path.join(DIR.A, 'Plan.pdf.planmark-session'), { recursive: true, force: true });
      if (!PART) fs.rmSync(path.join(DIR.B, 'Plan.pdf.planmark-session'), { recursive: true, force: true });
      await both();
      const kept = await page.A.context().storageState();
      await page.A.context().close(); await start('A', kept); await open('A');
      check(/Carry on hosting/.test(await page.A.locator('#lvBarJoin').textContent()), 'the host opens it again and can carry on');
      hold = 'session.json';
      await page.A.click('#lvBarJoin');
      await until(() => inSession('A'));
      await place('A', `back${late}`);
      check(await until(() => has('B', `back${late}`)), 'the guest gets their changes');
      said.A.length = said.B.length = 0;
      const lines = (re) => walk(DIR.B).filter((f) => /\.jsonl$/.test(f) && !/pic-/.test(f)).some((f) => re.test(fs.readFileSync(f, 'utf8')));
      await end();
      check(await until(() => lines(/"closing":/)), 'the guest\'s folder has the line that it\'s ending');
      if (late === 'end') {
        await until(() => page.A.locator('#busyCancel').isVisible());
        await page.A.click('#busyCancel');
        check(await until(() => lines(/"k":"end"/), 20000), 'and that it ended');
      }
      await wait(5000); // (read by the guest, who can't tell yet that it's from the host)
      check(await inSession('B'), 'the guest is still in it');
      hold = null;
      check(await until(async () => !(await inSession('B')), 25000), `session.json arrives after the ${late} line: the guest leaves`, said.B[0]);
      await until(() => said.B.length > 0); // (the message comes a moment after it's left)
      if (late === 'closing') check(!said.A.some((t) => /confirmed/.test(t)) && /has your changes/.test(said.B[0]), 'having confirmed: the host isn\'t asked', said.A.slice(1).join(' | '));
    }

    // ---- H-02: "Carry on hosting" was shown, and the session changed before it was clicked ----
    if (!PART || PART === 'stale') {
      const file = path.join(DIR.A, 'Plan.pdf.planmark-session/session.json');
      const info = () => JSON.parse(fs.readFileSync(file, 'utf8'));
      const change = (f) => { const i = info(); f(i); fs.writeFileSync(file, JSON.stringify(i)); };
      const back = async () => {
        const kept = await page.A.context().storageState();
        await page.A.context().close(); await start('A', kept); await open('A');
        check(/Carry on hosting/.test(await page.A.locator('#lvBarJoin').textContent()), 'the host opens it again and can carry on');
      };
      await both();
      await back();
      change((i) => { i.hostClients.push('abababab01'); });
      await page.A.click('#lvBarJoin');
      check(await until(() => inSession('A')) && info().hostClients.length === 3 && info().hostClients.includes('abababab01'), 'carrying on keeps every host there has been', info().hostClients.join(' '));
      await back();
      change((i) => { i.host = 'Sam'; i.hostClient = 'c0c0c0c0c0'; i.hostClients.push('c0c0c0c0c0'); fs.writeFileSync(path.join(path.dirname(file), i.id, 'Sam-c0c0c0c0c0.jsonl'), `${JSON.stringify({ t: Date.now(), c: 'c0c0c0c0c0', s: 1, u: 'Sam', k: 'join', host: true, gen: 4 })}\n`); });
      await page.A.click('#lvBarJoin');
      await until(() => said.A.length > 0, 8000);
      await wait(1000);
      check(info().hostClient === 'c0c0c0c0c0' && info().hostClients.length === 4 && !(await inSession('A')), 'someone else hosts it by now: not taken from them', `${info().host}, ${said.A[0]}`);
      check(await until(async () => await page.A.locator('#liveBar').isVisible() && await page.A.locator('#lvBarJoin').textContent() === 'Join'), 'Join is offered instead');
      change((i) => { i.hostClient = i.hostClients[0]; i.host = 'Alex'; i.hostClients.length = 1; });
      await back();
      change((i) => { i.ended = true; });
      said.A.length = 0;
      await page.A.click('#lvBarJoin');
      await until(() => said.A.length > 0, 8000);
      await wait(1000);
      check(info().ended && !(await inSession('A')) && /has ended/.test(said.A[0] || ''), 'it has ended by now: not brought back', said.A[0]);
    }

    // ---- L-02: the host has been in 200 other sessions since ----
    if (!PART || PART === 'remembered') {
      await both();
      const kept = await page.A.context().storageState();
      const store = kept.origins[0].localStorage;
      const list = JSON.stringify(Array.from({ length: 200 }, (_, i) => (0xf000000000 + i).toString(16)));
      const had = store.find((x) => x.name === 'planmark.liveClients');
      if (had) had.value = list; else store.push({ name: 'planmark.liveClients', value: list });
      await page.A.context().close(); await start('A', kept); await open('A');
      check(/Carry on hosting/.test(await page.A.locator('#lvBarJoin').textContent()), 'the host still can carry on', await page.A.locator('#lvBarText').textContent());
      await page.A.click('#lvBarJoin');
      check(await until(() => inSession('A')), 'and does');
      await end();
      check(await until(async () => !(await inSession('A')) && !(await inSession('B')), 40000), 'it ends for both');
      check(await page.A.evaluate(() => localStorage.getItem('planmark.liveHosting') === '{}'), 'and isn\'t kept once it\'s over');
    }

    const SESSION = (k) => path.join(DIR[k], 'Plan.pdf.planmark-session');
    // Sam hosts it now (an older PlanMark lets someone of the same name do that from another computer).
    const sam = (k) => {
      const i = JSON.parse(fs.readFileSync(path.join(SESSION(k), 'session.json'), 'utf8'));
      if (i.hostClient !== 'c0c0c0c0c0') Object.assign(i, { host: 'Sam', hostClient: 'c0c0c0c0c0', hostClients: [...i.hostClients, 'c0c0c0c0c0'], ended: false, committed: undefined, ending: undefined });
      fs.mkdirSync(path.join(SESSION(k), i.id), { recursive: true });
      fs.writeFileSync(path.join(SESSION(k), i.id, 'Sam-c0c0c0c0c0.jsonl'), `${JSON.stringify({ t: Date.now(), c: 'c0c0c0c0c0', s: 1, u: 'Sam', k: 'join', host: true })}\n`);
      return () => fs.writeFileSync(path.join(SESSION(k), 'session.json'), JSON.stringify(i));
    };

    // ---- the host's computer, and another one under the same name, both open it again, and both click ----
    if (!PART || PART === 'twohosts') {
      await both();
      const kept = await page.A.context().storageState();
      await page.A.context().close();
      const quiet = (Date.now() - 600000) / 1000; // (the host not heard from for ten minutes)
      await wait(700);
      for (const k of ['A', 'B']) for (const f of walk(SESSION(k)).filter((f) => /Alex-/.test(f))) fs.utimesSync(f, quiet, quiet);
      await page.B.context().close(); page.B = null;
      await start('A', kept); await start('C', { cookies: [], origins: [{ origin: new (require('url').URL)(URL).origin, localStorage: [{ name: 'planmark.authorName', value: '"Alex"' }] }] });
      await open('A'); await open('C');
      check(/Carry on/.test(await page.A.locator('#lvBarJoin').textContent()), 'the host\'s computer can carry on');
      check(await page.C.locator('#lvBarJoin').textContent() === 'Join', 'the other one can only join', await page.C.locator('#lvBarJoin').textContent());
      await Promise.all([page.A.click('#lvBarJoin'), page.C.click('#lvBarJoin')]);
      if (await page.C.locator('#lvName').isVisible().catch(() => false) || await until(() => page.C.locator('#lvName').isVisible(), 2000)) await name('C', 'Alex');
      check(await until(async () => (await inSession('A')) && (await inSession('C'))), 'both are in it');
      const host = (k) => page[k].evaluate(() => !!window.planmark.state.live?.host);
      check(await host('A') && !(await host('C')), 'one host', `${await host('A')} ${await host('C')}`);
    }

    // ---- the host ended it offline; by the time that's written, someone else hosts it ----
    if (!PART || PART === 'lateend') {
      await both();
      const writes = /"op":"(write|append|create)"/;
      const cut = async (route) => { if (writes.test(route.request().postData() || '')) await route.abort(); else await route.continue(); };
      await page.A.route('**/__host', cut);
      await end();
      await until(() => page.A.locator('#busyCancel').isVisible());
      await page.A.click('#busyCancel');
      check(await until(async () => !(await inSession('A')), 30000), 'the host ends it, offline');
      const kept = await page.A.context().storageState();
      await page.A.context().close();
      hold = 'session.json'; // (the guest learns nothing from it meanwhile)
      let asked = false;
      let go = false;
      await start('A', kept);
      await page.A.route('**/__host', async (route) => {
        if (/"op":"write"/.test(route.request().postData() || '')) { asked = true; while (!go) await wait(50); }
        await route.continue();
      });
      check(await until(() => asked, 12000), 'PlanMark opened again: about to write that it ended');
      const put = sam('A'); put();
      check(await until(() => page.B.evaluate(() => [...window.planmark.state.live.people.values()].some((p) => p.name === 'Sam')), 12000), 'someone else hosts it by then');
      go = true;
      await until(() => JSON.parse(fs.readFileSync(path.join(SESSION('A'), 'session.json'), 'utf8')).ended, 5000);
      said.B.length = 0;
      hold = null;
      await wait(10000);
      check(await inSession('B') && !said.B.length, 'the guest stays in it', said.B[0]);
      put();
      check(await until(() => page.B.evaluate(() => window.planmark.state.live?.info.hostClient === 'c0c0c0c0c0')), 'and follows the new host once that\'s put right');
    }

    // ---- the host's changes couldn't be sent, someone else took over, and the host comes back later ----
    if (!PART || /^(resentlate|editedagain|movedfirst|reopenedtwice|sametime\d|undo|flattened|slipped|undotheirs|undobetween|undorestored|redrawn|reordered|latedrawing|olddrawing\d|excludedundo|nextsession|slowlook|sheetsback)$/.test(PART)) {
      const add = (k, id) => page[k].evaluate((id) => window.planmark.addItemForTest({ id, type: 'rect', page: 0, rect: [100, 100, 200, 200], color: '#ff0000', width: 1, opacity: 1 }), id);
      const edit = (k, id, color, dated = true) => page[k].evaluate(([id, color, dated]) => { const S = window.planmark.state; const it = S.items.find((x) => x.id === id); S.items.splice(S.items.indexOf(it), 1); window.planmark.addItemForTest({ ...it, color, ...(dated ? { modified: new Date().toISOString() } : {}) }); }, [id, color, dated]);
      const color = (k, id) => page[k].evaluate((id) => window.planmark.state.items.find((x) => x.id === id)?.color, id);
      const gone = async () => { // Sam takes over; the first host is told
        said.A.length = 0;
        for (const k of ['A', 'B']) sam(k)();
        return until(() => said.A.some((t) => /Sam took over/.test(t)), 15000);
      };
      const back = async () => {
        await page.A.evaluate(() => window.planmark.save());
        const kept = await page.A.context().storageState();
        await page.A.context().close(); await start('A', kept); await open('A');
        await page.A.click('#lvBarJoin'); await name('A', 'Alex');
        return until(() => inSession('A'));
      };
      const stop = () => page.A.route('**/__host', async (route) => { if (/"op":"append"/.test(route.request().postData() || '')) await route.abort(); else await route.continue(); });
      if (!PART || PART === 'resentlate') {
        await both();
        await add('A', 'm1');
        await until(() => has('B', 'm1'));
        await stop();
        await edit('A', 'm1', '#aa0000');
        await wait(1500);
        on.B = false; // (nothing of the guest's gets here for now)
        await edit('B', 'm1', '#0000aa');
        await wait(1500);
        check(await gone(), 'someone else took over');
        check(await back() && await color('A', 'm1') === '#aa0000', 'the first host is back, the guest\'s later change not here yet');
        await add('A', 'm2');
        check(await until(() => has('B', 'm2')), 'their changes reach the guest');
        await wait(2500);
        check(await color('B', 'm1') === '#0000aa', 'the guest\'s later change stays', await color('B', 'm1'));
        on.B = true;
        check(await until(async () => await color('A', 'm1') === '#0000aa'), 'and once it\'s here, it wins here too', await color('A', 'm1'));
      }
      if (!PART || PART === 'editedagain') {
        await both();
        await add('A', 'd1'); await add('A', 'k1');
        await until(async () => (await has('B', 'd1')) && (await has('B', 'k1')));
        await stop();
        await add('A', 'e1'); await add('A', 'e2');
        await wait(50); await edit('A', 'e1', '#aa0000');
        await wait(1500);
        check(await gone(), 'someone else took over');
        await edit('A', 'e1', '#00aa00'); // changed again before going back in
        await edit('A', 'e2', '#00aa00', false); // (moved, say: its date stays)
        await edit('A', 'k1', '#00aa00', false); // one that had been sent
        await add('A', 'n1');
        await page.A.evaluate(() => { document.activeElement?.blur(); const S = window.planmark.state; S.sel = { id: 'd1' }; S.multi = null; });
        await page.A.keyboard.press('Delete');
        check(await back(), 'PlanMark closed, opened and joined again');
        check(await until(async () => await color('B', 'e1') === '#00aa00' && await color('B', 'e2') === '#00aa00'), 'the markups changed again get there as they are now', `${await color('B', 'e1')} ${await color('B', 'e2')}`);
        check(await until(async () => (await has('B', 'n1')) && await color('B', 'k1') === '#00aa00' && !(await has('B', 'd1'))), 'so does everything else done meanwhile');
        const left = () => page.A.evaluate(() => localStorage.getItem('planmark.livePending'));
        check(await until(async () => (await left()) === '{}'), 'nothing is left to send', await left());
      }
      const reopen = async (k) => { const kept = await page[k].context().storageState(); await page[k].context().close(); await start(k, kept); await open(k); };
      const joinB = async () => { await page.B.click('#lvBarJoin'); await name('B', 'Riley'); return until(() => inSession('B')); };
      const leaveB = async () => { await page.B.evaluate(() => { window.planmarkHost.command('liveSession'); }); await page.B.click('#lvLeave'); return until(async () => !(await inSession('B'))); };
      // Moved before joining (its date stays as it was), after someone in the session moved it too.
      if (!PART || PART === 'movedfirst') {
        await both();
        await add('A', 'm1');
        await page.A.evaluate(() => window.planmark.save());
        await until(() => fs.readFileSync(path.join(DIR.A, 'Plan.pdf')).equals(fs.readFileSync(path.join(DIR.B, 'Plan.pdf'))));
        await reopen('B');
        await until(() => page.B.locator('#liveBar').isVisible());
        on.A = false;
        await edit('A', 'm1', '#0000aa', false);
        await wait(1500);
        await edit('B', 'm1', '#00aa00', false);
        check(await joinB() && await until(async () => await color('A', 'm1') === '#00aa00'), 'moved last before joining: it gets there', await color('A', 'm1'));
        on.A = true;
        await wait(5000);
        check(await color('A', 'm1') === '#00aa00' && await color('B', 'm1') === '#00aa00', 'and the earlier move coming in late doesn\'t undo it', `${await color('A', 'm1')} ${await color('B', 'm1')}`);
      }
      // Left, changed, saved and closed; opened, changed, saved and closed again; then joined.
      if (!PART || PART === 'reopenedtwice') {
        await both();
        hold = 'Plan.pdf'; // (the guest's own save isn't brought to the host)
        await leaveB();
        await add('B', 'n1');
        await page.B.evaluate(() => window.planmark.save());
        await reopen('B');
        await until(() => page.B.locator('#liveBar').isVisible());
        await add('B', 'n2'); await edit('B', 'n1', '#00aa00', false);
        await page.B.evaluate(() => window.planmark.save());
        await reopen('B');
        check(await until(async () => (await has('B', 'n1')) && (await has('B', 'n2'))), 'both changes are in the PDF');
        check(await joinB(), 'joined after opening it twice');
        check(await until(async () => (await has('A', 'n1')) && (await has('A', 'n2')) && await color('A', 'n1') === '#00aa00'), 'the changes from both times get there', `${await color('A', 'n1')} ${await color('A', 'n2')}`);
        hold = null;
      }
      // Back in after leaving, without closing the PDF: Live session says there's one on, and the bar joins it.
      const again = async () => {
        await page.B.evaluate(() => { document.querySelectorAll('dialog[open]').forEach((d) => d.close()); window.planmarkHost.command('liveSession'); });
        await until(() => page.B.locator('#liveBar').isVisible());
        await page.B.click('#lvBarJoin'); await name('B', 'Riley');
      };
      // Drawn after leaving, then back in: Undo still takes it back, for everyone; and Redo.
      if (!PART || PART === 'undo') {
        await both();
        await leaveB();
        await add('B', 'u1');
        await again();
        check(await until(() => inSession('B')) && await until(() => has('A', 'u1')), 'drawn after leaving, and sent on joining again');
        await page.B.evaluate(() => { document.querySelectorAll('dialog[open]').forEach((d) => d.close()); window.planmarkHost.command('undo'); });
        check(await until(async () => !(await has('B', 'u1')) && !(await has('A', 'u1'))), 'Undo takes it back, for everyone');
        await page.B.evaluate(() => { window.planmarkHost.command('redo'); });
        check(await until(async () => (await has('B', 'u1')) && (await has('A', 'u1'))), 'Redo brings it back');
      }
      // Flattened in my own copy after leaving: the others keep the markup.
      if (!PART || PART === 'flattened') {
        await both();
        await add('A', 'f1');
        await until(() => has('B', 'f1'));
        await leaveB();
        await page.B.evaluate(() => { window.planmarkHost.command('flatten'); });
        await page.B.locator('#flDlg[open] button[value=ok], dialog[open] button[value=ok]').first().click();
        check(await until(async () => !(await has('B', 'f1'))), 'flattened in the guest\'s copy');
        // It's part of that copy's drawing now, so the session's one would be there twice: no joining with it.
        said.B.length = 0;
        await again();
        check(await until(() => said.B.some((t) => /flattened into it/.test(t))) && !(await inSession('B')), 'no joining with it, and it says why', said.B.join(' | '));
        await wait(3000);
        check(await has('A', 'f1'), 'the others still have the markup');
        await page.B.evaluate(() => { document.querySelectorAll('dialog[open]').forEach((d) => d.close()); window.planmarkHost.command('undo'); });
        await until(() => has('B', 'f1'));
        await add('B', 'f2');
        await again();
        check(await until(() => has('A', 'f2')) && await has('A', 'f1') && await has('B', 'f1'), 'after Undo it joins, with the markup there once');
      }
      // A sheet replaced with a revised one (Slip Sheet) in my own copy: no joining with it.
      if (!PART || PART === 'slipped') {
        await both();
        await add('A', 'k1');
        await until(() => has('B', 'k1'));
        await leaveB();
        await page.B.evaluate(() => { window.planmarkHost.command('slipSheet'); });
        await page.B.waitForSelector('#slipDlg[open]');
        await page.B.check('input[name=slMode][value=replace]');
        await page.B.setInputFiles('#slipInput', path.join(ROOT, 'tests/fixtures/slip-revision-2.pdf'));
        await page.B.waitForFunction(() => document.querySelectorAll('#slRows select').length === 1);
        await page.B.selectOption('#slRows select', '0');
        const pages = await page.B.evaluate(() => window.planmark.state.pages.length);
        await page.B.evaluate(() => { window.__was = window.planmark.state.baseBytes; });
        await page.B.click('#slipDlg button[value=ok]');
        check(await until(() => page.B.evaluate(() => window.planmark.state.baseBytes !== window.__was && document.querySelector('#busy').hidden)) && await page.B.evaluate(() => window.planmark.state.pages.length) === pages, 'a sheet replaced in the guest\'s copy, as many pages as before');
        await wait(500);
        await add('B', 'k2');
        said.B.length = 0;
        await again();
        check(await until(() => said.B.some((t) => /isn't the live session's/.test(t))) && !(await inSession('B')), 'no joining with it, and it says why', said.B.join(' | '));
        await wait(3000);
        check(await has('A', 'k1') && !(await has('A', 'k2')), 'the others have their markups as they were');
      }
      // Undo of my change goes back to what someone else had made of it, not to before both.
      if (!PART || PART === 'undotheirs') {
        await both();
        const change = (k, id, c) => page[k].evaluate(([id, c]) => window.planmark.editItemForTest(id, { color: c }), [id, c]);
        await add('A', 'v1'); await change('A', 'v1', '#000000');
        await until(async () => await color('B', 'v1') === '#000000');
        const undoB = () => page.B.evaluate(() => { document.querySelectorAll('dialog[open]').forEach((d) => d.close()); window.planmarkHost.command('undo'); });
        const same = async (c) => await color('A', 'v1') === c && await color('B', 'v1') === c;
        await leaveB();
        await change('A', 'v1', '#0000ff');
        await wait(1500);
        await change('B', 'v1', '#ff0000');
        await again();
        check(await until(() => inSession('B')) && await until(() => same('#ff0000')), 'the later change, made outside, wins');
        await undoB();
        check(await until(() => same('#0000ff')), 'Undo goes back to the other\'s', `${await color('A', 'v1')} ${await color('B', 'v1')}`);
        // The same while both are in it, the other's coming in late.
        on.A = false;
        await change('A', 'v1', '#00ff00');
        await wait(1500);
        await change('B', 'v1', '#ff00ff');
        await wait(1500);
        on.A = true;
        check(await until(() => same('#ff00ff')), 'in the session: the later change wins');
        await wait(3000);
        await undoB();
        check(await until(() => same('#00ff00')), 'and Undo goes back to the one that came in late', `${await color('A', 'v1')} ${await color('B', 'v1')}`);
      }
      // Changed outside, then by the other, then outside again: Undo goes back to the other's.
      if (!PART || PART === 'undobetween' || PART === 'undorestored') {
        const change = (k, id, c) => page[k].evaluate(([id, c]) => window.planmark.editItemForTest(id, { color: c }), [id, c]);
        const undo = (k) => page[k].evaluate(() => { document.querySelectorAll('dialog[open]').forEach((d) => d.close()); window.planmarkHost.command('undo'); });
        const seen = async () => `${await color('A', 'v1')} ${await color('B', 'v1')}`;
        const same = async (c) => await seen() === `${c} ${c}`;
        if (PART !== 'undorestored') {
          await both();
          await add('A', 'v1'); await change('A', 'v1', '#000000');
          await until(() => same('#000000'));
          await leaveB();
          await change('B', 'v1', '#ff0000'); await wait(1000);
          await change('A', 'v1', '#0000ff'); await wait(1000);
          await change('B', 'v1', '#00ff00');
          await again();
          check(await until(() => inSession('B')) && await until(() => same('#00ff00')), 'the last change wins');
          await undo('B');
          check(await until(() => same('#0000ff')), 'Undo goes back to the other\'s, made in between', await seen());
          await undo('B');
          await wait(3000);
          check(await same('#0000ff'), 'and Undo once more leaves it', await seen());
        }
        // Deleted and brought back by the other; only the deletion is here when I'm back in.
        if (PART !== 'undobetween') {
          await both();
          await add('A', 'v1'); await change('A', 'v1', '#000000');
          await until(() => same('#000000'));
          await leaveB();
          await page.A.evaluate(() => window.planmark.deleteItemForTest('v1'));
          await wait(2500);
          on.A = false;
          await undo('A');
          check(await until(async () => await color('A', 'v1') === '#000000'), 'deleted, and brought back');
          await wait(1000);
          await change('B', 'v1', '#ff0000');
          await again();
          check(await until(() => inSession('B')) && await until(() => same('#ff0000')), 'changed later, outside: it wins');
          on.A = true;
          await wait(4000);
          await undo('B');
          check(await until(() => same('#000000')), 'Undo goes back to the markup as it was brought back', await seen());
          await wait(2000);
          check(await same('#000000'), 'and it stays', await seen());
        }
      }
      // What a sheet shows moved in my own copy: no joining with it.
      if (!PART || PART === 'redrawn') {
        await both();
        await leaveB();
        await page.B.evaluate(() => window.planmark.moveContentForTest(0, [100, 100, 400, 400], 60, 60));
        await wait(500);
        said.B.length = 0;
        await again();
        check(await until(() => said.B.some((t) => /what's drawn on them was changed/.test(t))) && !(await inSession('B')), 'a detail moved: no joining with it, and it says why', said.B.join(' | '));
      }
      // The sheets put in another order in another program, as many as before: asked before joining.
      if (!PART || PART === 'reordered') {
        const { PDFDocument } = await import(path.join(ROOT, 'vendor/pdf-lib.esm.min.js'));
        const three = await PDFDocument.create();
        for (let i = 1; i < 4; i++) three.addPage([612, 792]).drawText(`Sheet ${i}`, { x: 50, y: 50 });
        const at = new Date(Date.now() + 2000); // (newer than what's there)
        const bytes3 = await three.save();
        for (const k of ['A', 'B']) await page[k]?.context().close();
        page.A = page.B = null;
        for (const d of [DIR.A, DIR.B]) { fs.writeFileSync(path.join(d, 'Plan.pdf'), bytes3); fs.utimesSync(path.join(d, 'Plan.pdf'), at, at); }
        await both();
        await add('A', 'o1');
        await page.A.evaluate(() => window.planmark.save());
        await wait(2500);
        const f = path.join(DIR.B, 'Plan.pdf');
        const reopenB = async () => { const kept = await page.B.context().storageState(); await page.B.context().close(); await start('B', kept); await open('B'); await until(() => page.B.locator('#liveBar').isVisible()); said.B.length = 0; };
        // As the host saved it, with markups: nothing to ask.
        await reopenB();
        await joinB();
        check(await inSession('B') && !said.B.length, 'the PDF as the host saved it: joined without a question', said.B.join(' | '));
        hold = 'Plan.pdf';
        const was = await PDFDocument.load(fs.readFileSync(f));
        const now = await PDFDocument.create();
        for (const p of await now.copyPages(was, [2, 0, 1])) now.addPage(p);
        await page.B.context().close(); page.B = null;
        fs.writeFileSync(f, await now.save());
        await start('B'); await open('B'); await until(() => page.B.locator('#liveBar').isVisible());
        said.B.length = 0;
        decline = /isn't quite the one/;
        await page.B.click('#lvBarJoin'); await name('B', 'Riley');
        check(await until(() => said.B.some((t) => /sheets are in another order/.test(t))), 'reordered in another program: asked first', said.B.join(' | '));
        await wait(1000);
        check(!(await inSession('B')), 'Cancel: not joined');
        decline = null; hold = null;
      }
      // A revised PDF whose session comes in before it: the guest still has the one from before.
      if (!PART || PART === 'latedrawing') {
        const { PDFDocument } = await import(path.join(ROOT, 'vendor/pdf-lib.esm.min.js'));
        const sheets = async (order) => { const d = await PDFDocument.create(); for (const i of order) d.addPage([612, 792]).drawText(`Sheet ${i}`, { x: 50, y: 50 }); return d.save(); };
        for (const k of ['A', 'B']) { await page[k]?.context().close(); page[k] = null; }
        on.A = on.B = true;
        hold = /^(Plan\.pdf|drawing\.json)$/;
        fs.writeFileSync(path.join(DIR.A, 'Plan.pdf'), await sheets([3, 1, 2]));
        fs.writeFileSync(path.join(DIR.B, 'Plan.pdf'), await sheets([1, 2, 3]));
        await start('A'); await start('B');
        await open('A');
        const f = path.join(DIR.B, 'Plan.pdf.planmark-session/session.json');
        const old = fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : '';
        await page.A.evaluate(() => { window.planmarkHost.command('liveSession'); });
        await name('A', 'Alex');
        await until(() => inSession('A'));
        await until(() => fs.existsSync(f) && fs.readFileSync(f, 'utf8') !== old);
        await open('B');
        await until(() => page.B.locator('#liveBar').isVisible());
        said.B.length = 0;
        decline = /isn't quite the one/;
        await page.B.click('#lvBarJoin'); await name('B', 'Riley');
        check(await until(() => said.B.some((t) => decline.test(t) && /finished syncing/.test(t)), 6000), 'the session is here before its PDF: asked first', said.B.join(' | '));
        await wait(1000);
        check(!(await inSession('B')), 'Cancel: not joined');
        decline = null;
        // The PDF comes in: joined without a question.
        hold = 'drawing.json';
        const at = new Date(Date.now() + 2000); fs.utimesSync(path.join(DIR.A, 'Plan.pdf'), at, at);
        await until(() => fs.readFileSync(path.join(DIR.A, 'Plan.pdf')).equals(fs.readFileSync(path.join(DIR.B, 'Plan.pdf'))));
        const kept = await page.B.context().storageState(); await page.B.context().close(); await start('B', kept); await open('B');
        await until(() => page.B.locator('#liveBar').isVisible());
        said.B.length = 0;
        await joinB();
        check(await until(() => inSession('B')) && !said.B.length, 'with the right PDF: joined without a question', said.B.join(' | '));
        hold = null;
      }
      // Markups made and saved on the plan set from before, and joining called off: once the right one is
      // here, they don't go along by themselves. (1: left out, and then sent from there after all; 2: sent anyway.
      // 3: joined with the older one all the same, and what's made on it after leaving)
      for (const way of [1, 2, 3]) if (!PART || PART === `olddrawing${way}`) {
        const { PDFDocument } = await import(path.join(ROOT, 'vendor/pdf-lib.esm.min.js'));
        const sheets = async (order) => { const d = await PDFDocument.create(); for (const i of order) d.addPage([612, 792]).drawText(`Sheet ${i}`, { x: 50, y: 50 }); return d.save(); };
        for (const k of ['A', 'B']) { await page[k]?.context().close(); page[k] = null; }
        on.A = on.B = true;
        hold = /^Plan\.pdf$/;
        const revised = await sheets([3, 1, 2]);
        fs.writeFileSync(path.join(DIR.A, 'Plan.pdf'), revised);
        fs.writeFileSync(path.join(DIR.B, 'Plan.pdf'), await sheets([1, 2, 3]));
        await start('A'); await start('B');
        await open('A');
        const f = path.join(DIR.B, 'Plan.pdf.planmark-session/session.json');
        const old = fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : '';
        await page.A.evaluate(() => { window.planmarkHost.command('liveSession'); });
        await name('A', 'Alex');
        await until(() => inSession('A'));
        await until(() => fs.existsSync(f) && fs.readFileSync(f, 'utf8') !== old);
        await open('B');
        await until(() => page.B.locator('#liveBar').isVisible());
        await add('B', 'old1');
        await page.B.evaluate(() => window.planmark.save());
        await wait(700);
        said.B.length = 0;
        decline = /isn't quite the one|on another version of this drawing/;
        if (way === 3) {
          decline = /on another version of this drawing/;
          check(await joinB() && await until(() => has('A', 'old1')), 'the older plan set: joined all the same');
          await leaveB();
          await add('B', 'old2');
          await page.B.evaluate(() => window.planmark.save());
          await wait(700);
        } else {
          await joinB();
          check(!(await inSession('B')) && said.B.some((t) => /isn't quite the one/.test(t)), 'the older plan set: joining is called off');
        }
        const again = async () => { // the right one, in a PlanMark opened anew
          const kept = await page.B.context().storageState(); await page.B.context().close();
          fs.writeFileSync(path.join(DIR.B, 'Plan.pdf'), revised);
          await start('B', kept); await open('B');
          await until(() => page.B.locator('#liveBar').isVisible());
        };
        await again();
        if (way === 2) decline = null;
        await joinB();
        check(await until(() => inSession('B')), 'with the right one it joins');
        check(said.B.some((t) => /on another version of this drawing \(page 1 there\)/.test(t)), 'and asks about what was made on the older one', said.B.join(' | '));
        await add('B', 'new1');
        check(await until(() => has('A', 'new1')), 'new markups go to the host');
        await wait(2500);
        const it = way === 3 ? 'old2' : 'old1';
        const got = [await has('A', it), await has('B', it)].join();
        if (way === 2) check(got === 'true,true', 'OK: the older one goes too', got);
        else {
          check(got === 'false,false', 'Cancel: the older one stays out', got);
          await again();
          decline = null;
          await joinB();
          check(await until(() => has('A', it)), 'nothing is forgotten: asked again next time, OK sends it');
        }
        decline = null; hold = null;
      }
      // A deletion made on the older plan set and left out: Undo of something else doesn't bring it about.
      if (!PART || PART === 'excludedundo') {
        const { PDFDocument } = await import(path.join(ROOT, 'vendor/pdf-lib.esm.min.js'));
        for (const k of ['A', 'B']) { await page[k]?.context().close(); page[k] = null; }
        on.A = on.B = true;
        hold = /^Plan\.pdf$/;
        await start('A'); await start('B');
        const f = { A: path.join(DIR.A, 'Plan.pdf'), B: path.join(DIR.B, 'Plan.pdf') };
        for (const [k, order] of [['A', [3, 1, 2]], ['B', [1, 2, 3]]]) { // both have markup x1
          const d = await PDFDocument.create();
          for (const i of order) d.addPage([612, 792]).drawText(`Sheet ${i}`, { x: 50, y: 50 });
          const out = await page.A.evaluate(async (b) => [...await (await import('/src/pdfio.js')).exportPdf(new Uint8Array(b), [{ id: 'x1', type: 'rect', page: 0, rect: [100, 100, 200, 200], color: '#ff0000', width: 1, opacity: 1 }])], [...await d.save()]);
          fs.writeFileSync(f[k], Buffer.from(out));
        }
        const sj = path.join(DIR.B, 'Plan.pdf.planmark-session/session.json');
        const old = fs.existsSync(sj) ? fs.readFileSync(sj, 'utf8') : '';
        await open('A');
        await page.A.evaluate(() => { window.planmarkHost.command('liveSession'); });
        await name('A', 'Alex');
        await until(() => inSession('A'));
        await until(() => fs.existsSync(sj) && fs.readFileSync(sj, 'utf8') !== old);
        await page.A.evaluate(() => window.planmark.deleteItemForTest('x1'));
        await wait(1000);
        await page.A.evaluate(() => window.planmark.save());
        const without = fs.readFileSync(f.A);
        await page.A.evaluate(() => { window.planmarkHost.command('undo'); });
        await wait(1000);
        check(await has('A', 'x1'), 'the host deletes a markup, saves, and brings it back');
        await open('B');
        await until(() => page.B.locator('#liveBar').isVisible());
        await page.B.evaluate(() => window.planmark.deleteItemForTest('x1'));
        await wait(300);
        await page.B.evaluate(() => window.planmark.save());
        await wait(700);
        const kept = await page.B.context().storageState(); await page.B.context().close();
        fs.writeFileSync(f.B, without);
        await start('B', kept); await open('B');
        await until(() => page.B.locator('#liveBar').isVisible());
        check(!(await has('B', 'x1')), 'the host\'s saved PDF doesn\'t have it');
        await page.B.evaluate(() => window.planmark.addItemForTest({ id: 'y1', type: 'rect', page: 0, rect: [300, 100, 400, 200], color: '#00aa00', width: 1, opacity: 1 }));
        said.B.length = 0;
        decline = /on another version of this drawing/;
        await joinB();
        check(said.B.some((t) => decline.test(t)) && await until(() => has('B', 'x1')) && await until(() => has('A', 'y1')), 'the older deletion is left out: the markup is there', said.B.join(' | '));
        await page.B.evaluate(() => { window.planmarkHost.command('undo'); });
        check(await until(async () => !(await has('B', 'y1')) && !(await has('A', 'y1'))), 'Undo takes back what was drawn');
        await wait(2000);
        const got = [await has('A', 'x1'), await has('B', 'x1')].join();
        check(got === 'true,true', 'and only that: the markup stays, for both', got);
        decline = null; hold = null;
      }
      // A PDF still open from a session that ended, and the next session is on a revised one.
      if (!PART || PART === 'nextsession') {
        const { PDFDocument } = await import(path.join(ROOT, 'vendor/pdf-lib.esm.min.js'));
        await both();
        await end();
        check(await until(async () => !(await inSession('A')) && !(await inSession('B')), 40000), 'the session is over');
        hold = /^Plan\.pdf$/;
        const was = await PDFDocument.load(fs.readFileSync(path.join(DIR.A, 'Plan.pdf')));
        was.getPage(0).drawText('Revised', { x: 90, y: 90 });
        await page.A.context().close(); await start('A');
        fs.writeFileSync(path.join(DIR.A, 'Plan.pdf'), await was.save());
        await open('A');
        const f = path.join(DIR.B, 'Plan.pdf.planmark-session/session.json');
        const old = fs.readFileSync(f, 'utf8');
        await page.A.evaluate(() => { window.planmarkHost.command('liveSession'); });
        await name('A', 'Alex');
        await until(() => inSession('A'));
        await until(() => fs.readFileSync(f, 'utf8') !== old);
        await add('B', 'n1');
        page.B.evaluate(() => window.planmark.save()).catch(() => {}); // (then it looks for a session)
        await page.B.click('#conflictDlg button[value=overwrite]'); // (the host's final PDF is there now)
        await until(() => page.B.locator('#liveBar').isVisible());
        said.B.length = 0;
        decline = /isn't quite the one/;
        await joinB();
        check(!(await inSession('B')) && said.B.some((t) => decline.test(t)), 'the PDF open since the last session: asked first', said.B.join(' | '));
        decline = null; hold = null;
      }
      // Whether there's a session takes long to find out: each change still counts from when it was made.
      if (!PART || PART === 'slowlook') {
        await both();
        await add('A', 'm1'); await add('A', 'm2');
        await page.A.evaluate(() => window.planmark.save());
        await until(() => fs.readFileSync(path.join(DIR.A, 'Plan.pdf')).equals(fs.readFileSync(path.join(DIR.B, 'Plan.pdf'))));
        const kept = await page.B.context().storageState(); await page.B.context().close(); await start('B', kept);
        let slow = true;
        await page.B.route('**/__host', async (route) => { if (/session\.json/.test(route.request().postData() || '')) while (slow) await wait(100); await route.continue(); });
        await open('B');
        await edit('B', 'm1', '#aa0000', false);
        await wait(1000);
        await edit('A', 'm1', '#0000aa', false);
        await wait(1000);
        await edit('B', 'm2', '#00aa00', false);
        slow = false;
        await until(() => page.B.locator('#liveBar').isVisible());
        await joinB();
        const seen = async () => (await Promise.all(['A', 'B'].flatMap((k) => ['m1', 'm2'].map((id) => color(k, id))))).join(' ');
        check(await until(async () => await seen() === '#0000aa #00aa00 #0000aa #00aa00'), 'the later change to each wins', await seen());
        await wait(3000);
        check(await seen() === '#0000aa #00aa00 #0000aa #00aa00', 'and stays', await seen());
      }
      // Pages changed before joining, from the shared folder: no joining with them, and Undo makes it all right.
      if (!PART || PART === 'sheetsback') {
        await both();
        await leaveB();
        await add('B', 's1');
        const pages = () => page.B.evaluate(() => window.planmark.state.pages.length);
        const n = await pages();
        await page.B.evaluate(() => { window.planmarkHost.command('insertPage'); });
        await wait(1500);
        for (const d of await page.B.locator('dialog[open]').all()) await d.locator('button[value=ok]').click();
        await until(async () => await pages() === n + 1);
        check(await pages() === n + 1, 'a page is added after leaving', `${n} then ${await pages()}`);
        said.B.length = 0;
        await again();
        check(await until(() => said.B.some((t) => /drawing isn't the live session's/.test(t))) && !(await inSession('B')), 'no joining with it, and it says why', said.B.join(' | '));
        await page.B.evaluate(() => { document.querySelectorAll('dialog[open]').forEach((d) => d.close()); window.planmarkHost.command('undo'); });
        await until(async () => await pages() === n);
        await again();
        check(await until(() => inSession('B')) && await until(() => has('A', 's1')), 'after Undo it joins, and what was drawn before is sent');
        // The page put back (Redo) while in it: not until the session ends.
        said.B.length = 0;
        await page.B.evaluate(() => { document.querySelectorAll('dialog[open]').forEach((d) => d.close()); window.planmarkHost.command('redo'); });
        check(await until(() => said.B.some((t) => /waits until the live session ends/.test(t))) && await pages() === n, 'nor is the page put back while in the session', said.B.join(' | '));
      }
      // Two change one markup in the same millisecond, and one of the changes is sent on a later visit.
      for (const [part, first, again] of [['sametime1', 'ffffffff01', '0000000001'], ['sametime2', '0000000002', 'ffffffff02']]) {
        if (PART && PART !== part) continue;
        const ids = (id) => page.A.evaluate((id) => { const f = crypto.getRandomValues.bind(crypto); crypto.getRandomValues = (a) => { if (a.length === 5 && a instanceof Uint8Array) { for (let i = 0; i < 5; i++) a[i] = parseInt(id.slice(2 * i, 2 * i + 2), 16); return a; } return f(a); }; }, id);
        for (const k of ['A', 'B']) { await page[k]?.context().close(); page[k] = null; }
        on.A = on.B = true;
        for (const k of ['A', 'B']) fs.rmSync(SESSION(k), { recursive: true, force: true });
        await start('A'); await start('B'); await open('A');
        await ids(first);
        await begin();
        await add('A', 'm1');
        await until(() => has('B', 'm1'));
        await stop();
        on.B = false;
        const at = Date.now() + 1500;
        for (const [k, c] of [['A', '#aa0000'], ['B', '#0000aa']]) await page[k].evaluate(([at]) => { const now = Date.now; Date.now = () => at; window.__now = () => { Date.now = now; }; }, [at]).then(() => edit(k, 'm1', c)).then(() => page[k].evaluate(() => window.__now()));
        await wait(1500);
        check(await gone(), 'someone else took over');
        await page.A.evaluate(() => window.planmark.save());
        await reopen('A');
        await ids(again);
        await page.A.click('#lvBarJoin'); await name('A', 'Alex');
        await until(() => inSession('A'));
        await wait(2500);
        on.B = true;
        await wait(5000);
        const [a, c] = [await color('A', 'm1'), await color('B', 'm1')];
        check(a === c && a === (first > again ? '#aa0000' : '#0000aa'), 'both have the same one', `${a} ${c}`);
      }
    }

    // ---- a project's drawing (OneDrive in memory: what computer A leaves there, B opens) ----
    if (!PART || PART === 'project' || PART === 'projectundo') {
      for (const k of ['A', 'B']) { await page[k]?.context().close(); await start(k); }
      const drive = (k, items) => page[k].evaluate(async (items) => {
        const { fakeGraph } = await import('/tests/fakegraph.js');
        const { projectIO, createProject, Project } = await import('/src/projects.js');
        const fg = fakeGraph();
        const io = projectIO({ graph: fg.graph });
        let list = [];
        // (new files must not take the ids of the ones copied in)
        if (items) for (const _ of items.all) await fg.graph('POST', `/drives/x/items/${fg.approot.id}/children`, { body: { name: 'x', folder: {}, '@microsoft.graph.conflictBehavior': 'rename' } });
        if (items) { fg.items.clear(); for (const x of items.all) fg.items.set(x.id, { ...x, bytes: Uint8Array.from(atob(x.b64), (c) => c.charCodeAt(0)) }); list = items.list; } else {
          const { root, folder } = await createProject('Elm St', fg.me, { graph: fg.graph });
          await new Project(root, { me: fg.me, device: 'mac', io }).addDrawing('Plan.pdf', new Uint8Array(await (await fetch('/samples/sample-plan.pdf')).arrayBuffer()));
          list = [{ root, name: folder, mine: true, by: '', when: '' }];
        }
        window.__pjFake = { me: fg.me, io, graph: fg.graph, items: fg.items, list: () => list };
        
      }, items);
      const openDrawing = async (k) => {
        if (!(await page[k].locator('.sstabs').isVisible())) await page[k].evaluate(() => document.querySelector('[data-ltab="projects"]').click());
        await page[k].click('[data-shared="projects"]');
        await page[k].click('#pjPanel [data-pi="0"]', { timeout: 8000 });
        await page[k].click('#pjPanel li[data-fid]', { timeout: 8000 });
        await page[k].click('#pjPanel [data-a="open"]', { timeout: 8000 });
        return until(() => inSession(k));
      };
      await drive('A');
      check(await openDrawing('A'), 'a project drawing opens');
      // A change from before the version checked in comes in late: Undo of something else doesn't bring it back.
      if (!PART || PART === 'projectundo') {
        const color = () => page.A.evaluate(() => window.planmark.state.items.find((x) => x.id === 'w1')?.color);
        await page.A.evaluate(() => window.planmark.addItemForTest({ id: 'w1', type: 'rect', page: 0, rect: [100, 100, 200, 200], color: '#0000aa', width: 1, opacity: 1 }));
        await wait(2500);
        const at = await page.A.evaluate(() => window.planmark.state.live.revs.get('w1')[0]);
        await page.A.click('#pjPanel [data-a="checkout"]');
        await page.A.click('#pjPanel [data-a="edit"]', { timeout: 10000 });
        await until(() => page.A.evaluate(() => !!window.planmark.state.project?.working));
        await page.A.click('#pjPanel [data-a="checkin"]', { timeout: 10000 });
        const v2 = () => page.A.evaluate(() => window.planmark.state.project?.rev === 2 && !!window.planmark.state.live);
        if (!(await until(v2, 8000))) await page.A.click('#pjPanel [data-a="open"]', { timeout: 8000 });
        check(await until(v2) && await color() === '#0000aa', 'the version checked in has the blue markup');
        await page.A.evaluate(() => window.planmark.addItemForTest({ id: 'w2', type: 'rect', page: 0, rect: [300, 100, 400, 200], color: '#00aa00', width: 1, opacity: 1 }));
        await wait(1500);
        await page.A.evaluate(async (t) => {
          const L = window.planmark.state.live;
          const item = { ...window.planmark.state.items.find((x) => x.id === 'w1'), color: '#aa0000' };
          const { driveIO } = await import('/src/livedrive.js');
          await driveIO('write', `${L.dir}/Alice-a11cea11ce.jsonl`, { text: `${JSON.stringify({ t: t - 5000, c: 'a11cea11ce', s: 1, u: 'Alice', rv: 1, k: 'put', item })}\n` }, { graph: window.__pjFake.graph });
        }, at);
        check(await until(() => page.A.evaluate(() => [...window.planmark.state.live.people.values()].some((p) => p.name === 'Alice'))), 'an older change comes in late');
        check(await color() === '#0000aa', 'it loses', await color());
        await page.A.evaluate(() => { window.planmarkHost.command('undo'); });
        await wait(1500);
        check(!(await has('A', 'w2')) && await color() === '#0000aa', 'Undo takes back only the other markup', await color());
        if (PART) throw null;
        await page.A.context().close(); await start('A'); await drive('A'); await openDrawing('A');
      }
      size.projA = await place('A', 'projA');
      const there = () => page.A.evaluate(() => [...window.__pjFake.items.values()].filter((x) => /^pic-.*\.jsonl$/.test(x.name)).length);
      check(await until(async () => (await there()) === 1), 'its picture goes to the project');
      const items = await page.A.evaluate(async () => {
        const { toBase64Bytes } = await import('/src/stamps.js');
        return { all: [...window.__pjFake.items.values()].map((x) => ({ ...x, bytes: null, b64: toBase64Bytes(x.bytes) })), list: window.__pjFake.list() };
      });
      await drive('B', items);
      check(await openDrawing('B'), 'and on another computer');
      check(await until(async () => (await has('B', 'projA')) && (await bytesOf('B', 'projA')) === size.projA), 'with the picture');
      // Checking in while a picture hasn't come in: asked first.
      await page.B.context().close(); await start('B');
      await drive('B', { ...items, all: items.all.filter((x) => !/^pic-/.test(x.name)) });
      check(await openDrawing('B') && await until(() => has('B', 'projA')), 'the drawing, its picture not there yet');
      await page.B.click('#pjPanel [data-a="checkout"]');
      await page.B.click('#pjPanel [data-a="edit"]', { timeout: 10000 });
      await until(() => page.B.evaluate(() => !!window.planmark.state.project?.working));
      said.B.length = 0;
      decline = /new version would have an empty frame/;
      await page.B.click('#pjPanel [data-a="checkin"]', { timeout: 10000 });
      check(await until(() => said.B.some((t) => decline.test(t))), 'Check in says a picture is missing', said.B.join(' | '));
      const versions = () => page.B.evaluate(() => [...window.__pjFake.items.values()].filter((x) => /\.pdf$/.test(x.name)).length);
      await wait(1000);
      check((await versions()) === 1, 'Cancel: nothing is checked in');
      // The same with a revised PDF from disk, the markups carried onto it.
      await page.B.evaluate((f) => { window.__devPick = () => [f]; }, path.join(DIR.B, 'Plan.pdf'));
      said.B.length = 0;
      await page.B.click('#pjPanel [data-a="replace"]');
      check(await until(() => page.B.evaluate(() => !!window.planmark.state.project?.working && window.planmark.state.project.pageMap === null && window.planmark.state.items.some((x) => x.id === 'projA'))), 'the revised PDF opens with the markups on it');
      check((await versions()) === 1, 'and isn\'t checked in yet');
      await page.B.click('#pjPanel [data-a="checkin"]');
      check(await until(() => said.B.some((t) => decline.test(t))), 'its Check in says a picture is missing too');
      await wait(1000);
      check((await versions()) === 1, 'Cancel: nothing is checked in');
      decline = null;
    }
  } catch (err) { if (err) { console.log('FAIL', err); failed++; } } // (null: a part that's done)
  finally {
    clearInterval(syncing);
    await b.close();
    fs.rmSync(WORK, { recursive: true, force: true });
  }
  console.log(failed ? `${failed} failed` : 'all ok');
  process.exit(failed ? 1 : 0);
})();
