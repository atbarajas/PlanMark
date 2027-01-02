// A live session with files of its own: PDFs loaded into it as copies, everyone in all of them, finished together and
// saved where the host says. Like ui-live-onedrive.js: PlanMark's own request code, against a OneDrive in memory that
// can be told to fail, with two browsers for two computers.
// Run with `python3 serve.py` going, then: node tests/ui-session-files.js. Exits 1 on a failure.
// (one part alone, so parts can run side by side: node tests/ui-session-files.js files | changed | stopped | later | loadfail | addmore | leave | folder | password | past | lateguest | detached | namesake | taken | sametime | partway | many | endwhile | onlyhere)
const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');

const ORIGIN = 'http://127.0.0.1:8765';
const ROOT = path.resolve(__dirname, '..');
const WORK = path.join(ROOT, 'tests/tmp', `files-${process.pid}`); // (inside the folder serve.py works in)
const PART = process.argv[2] || '';
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const T0 = Date.now();
let failed = 0;
const check = (ok, name, info) => { console.log(`${((Date.now() - T0) / 1000).toFixed(0).padStart(3)}s ${ok ? 'ok  ' : 'FAIL'} ${name}${info ? ` (${info})` : ''}`); if (!ok) failed++; };
const until = async (fn, ms = 15000) => { for (const t = Date.now(); Date.now() - t < ms; await wait(200)) if (await fn()) return true; return false; };

(async () => {
  fs.mkdirSync(WORK, { recursive: true });
  const b = await chromium.launch();
  const page = {};
  let drive; // a page holding the OneDrive
  const said = { A: [], B: [] };
  let decline = null; // a question to answer Cancel to
  // What goes wrong, newest first: { who, method, path, how }. how: 'hang' (no answer, until the app gives
  // up or it's put right), 'offline', a status, 'lost' (done, but its answer never comes) or 'late' (done, its answer held till it's put right). times: only that many. then: what goes wrong from there on.
  let faults = [];
  let onSave = null; // what happens right as the app is asked to write a file (m: the command)
  const seen = []; // [who, method, path]
  const offline = () => { throw new Error("Couldn't reach Microsoft: The Internet connection appears to be offline."); };
  let giveUp = 6000; // (the app's own limit, 30 s for a session's files, made shorter here)
  const handle = async (who, m) => {
    seen.push([who, m.method, m.path]);
    const f = faults.find((x) => (!x.times || (x.hit || 0) < x.times) && (!x.who || x.who === who) && (!x.method || x.method === m.method) && (!x.path || x.path.test(m.path)) && (!x.body || x.body.test(Buffer.from(m.body || '', 'base64').toString())));
    if (f) {
      f.hit = (f.hit || 0) + 1;
      if (f.how === 'offline') offline();
      if (typeof f.how === 'number') return { status: f.how, headers: f.after ? { 'retry-after': String(f.after) } : {}, body: Buffer.from(JSON.stringify({ error: { code: 'x', message: 'Refused.' } })).toString('base64') };
      if (f.how === 'hang') {
        for (const t = Date.now(); faults.includes(f); await wait(50)) if (Date.now() - t > giveUp) throw new Error("Couldn't reach Microsoft: The request timed out.");
      }
    }
    const r = await drive.evaluate(async (m) => {
      const bytes = Uint8Array.from(atob(m.body || ''), (c) => c.charCodeAt(0));
      const json = /json/.test(m.headers?.['Content-Type'] || '');
      const b64 = (u) => { let s = ''; for (let i = 0; i < u.length; i += 8192) s += String.fromCharCode(...u.subarray(i, i + 8192)); return btoa(s); };
      try {
        const raw = m.method === 'GET' && /\/content$/.test(m.path);
        const out = await window.fg.graph(m.method, m.path, { body: json ? JSON.parse(new TextDecoder().decode(bytes)) : bytes, headers: m.headers, raw });
        return { status: 200, body: b64(raw ? out : new TextEncoder().encode(JSON.stringify(out))) };
      } catch (e) { return { status: e.status || 500, body: b64(new TextEncoder().encode(JSON.stringify({ error: { code: e.code, message: e.message } }))) }; }
    }, m);
    if (f?.how === 'late') while (faults.includes(f)) await wait(50);
    if (f?.then) faults = f.then;
    if (f?.how === 'lost') throw new Error("Couldn't reach Microsoft: The network connection was lost.");
    return r;
  };
  const fileOf = (name) => drive.evaluate((name) => [...window.fg.items.values()].filter((x) => x.name === name).map((x) => new TextDecoder().decode(x.bytes)), name);
  const infos = async () => (await fileOf('session.json')).map((t) => JSON.parse(t));
  const ended = async () => (await infos()).some((x) => x.ended);
  const begun = async () => (await infos()).some((x) => x.ended || x.ending); // (about to end, or ended)
  const endLines = () => drive.evaluate(() => [...window.fg.items.values()].filter((x) => /\.jsonl$/.test(x.name)).flatMap((x) => new TextDecoder().decode(x.bytes).split('\n')).filter((l) => /"k":"end"/.test(l)).length);

  const contexts = {};
  const start = async (k, { fresh = true } = {}) => {
    if (fresh || !contexts[k]) {
      await contexts[k]?.close();
      contexts[k] = await b.newContext({ viewport: { width: 1400, height: 900 } });
      await contexts[k].exposeFunction('__app', async (m) => { try { return { ok: await handle(k, m) }; } catch (e) { return { no: e.message }; } });
      await contexts[k].exposeFunction('__saving', (m) => onSave?.(m));
      await contexts[k].addInitScript(() => {
        window.webkit = { messageHandlers: { host: { postMessage: async (m) => {
          if (m.cmd === 'msStatus') return { signedIn: true, name: 'Ann Lee', email: 'ann@example.com', level: 2 };
          if (m.cmd === 'graph') { const r = await window.__app(m); if (r.no) throw new Error(r.no); return r.ok; }
          if (m.cmd === 'open') return window.__pick || null;
          if (m.cmd === 'recents' || m.cmd === 'recoveryList') return [];
          if (!['fileToken', 'save', 'fileInfo', 'saveFile'].includes(m.cmd)) return undefined;
          if (m.cmd === 'save') await window.__saving({ path: m.path, expect: m.expect });
          const r = await (await fetch('/__host', { method: 'POST', body: JSON.stringify(m) })).json();
          if (r.error) throw new Error(r.error);
          return r.result;
        } } } };
      });
    } else await page[k].close();
    const p = page[k] = await contexts[k].newPage();
    said[k] = [];
    p.on('pageerror', (e) => { console.log('page error:', k, e.message); failed++; });
    p.on('dialog', async (d) => { said[k].push(d.message()); if (decline?.test(d.message())) await d.dismiss(); else await d.accept(); });
    await p.goto(`${ORIGIN}/index.html`);
    await p.waitForFunction(() => window.planmark && window.planmarkHost);
    await wait(700);
    for (const d of await p.locator('dialog[open]').all()) await d.evaluate((x) => x.close());
  };
  const at = (n) => path.join(WORK, n);
  const text = (k, sel) => page[k].evaluate((s) => document.querySelector(s)?.textContent || '', sel);
  const live = (k) => page[k].evaluate(() => !!window.planmark.state.live);
  const front = (k) => page[k].evaluate(() => window.planmark.state.fileName);
  const inFile = (k, name) => until(() => page[k].evaluate((name) => !!window.planmark.state.live && window.planmark.state.fileName === name, name), 20000);
  const has = (k, id) => page[k].evaluate((id) => window.planmark.state.items.filter((x) => x.id === id).length, id);
  const add = (k, id, more = {}) => page[k].evaluate(([id, more]) => window.planmark.addItemForTest({ id, type: 'rect', page: 0, rect: [100, 100, 200, 200], color: '#ff0000', width: 1, opacity: 1, ...more }), [id, more]);
  const panel = (k) => page[k].evaluate(() => { const b = document.querySelector('[data-ltab="projects"]'); if (!document.querySelector('#ssPanel').offsetParent) b.click(); });
  const go = async (k, name) => { await panel(k); await page[k].locator('#lvFiles button', { hasText: name }).click(); return inFile(k, name); };
  const drop = () => drive.evaluate(() => [...window.fg.items.values()].map((x) => x.name));
  const list = () => drive.evaluate(() => { const x = [...window.fg.items.values()].find((y) => y.name === 'session-files.json'); return x ? JSON.parse(new TextDecoder().decode(x.bytes)) : null; });
  const sum = (f) => require('crypto').createHash('sha256').update(fs.readFileSync(f)).digest('hex');
  // The markups in a PDF on disk, opened afresh.
  const idsIn = async (f) => {
    const c = await b.newContext();
    const p = await c.newPage();
    await p.goto(`${ORIGIN}/index.html`);
    await p.waitForFunction(() => window.planmark);
    const r = await p.evaluate(async (url) => { await window.planmark.openBytes(new Uint8Array(await (await fetch(url, { cache: 'no-store' })).arrayBuffer()), 'Saved.pdf'); return window.planmark.state.items.map((x) => x.id); }, `/${path.relative(ROOT, f)}`);
    await c.close();
    return r;
  };
  // The PDF in front, as saved and opened afresh: its markups (or what look says).
  const saved = async (k, look = () => window.planmark.state.items.map((x) => x.id)) => {
    const f = at(`copy-${k}.pdf`);
    await page[k].evaluate(async (url) => { const u = await window.planmark.buildPdf(); let t = ''; for (let i = 0; i < u.length; i += 8190) t += btoa(String.fromCharCode(...u.subarray(i, i + 8190))); await fetch('/__host', { method: 'POST', body: JSON.stringify({ cmd: 'save', path: url, data: t }) }); }, f);
    const c = await b.newContext();
    const p = await c.newPage();
    await p.goto(`${ORIGIN}/index.html`);
    await p.waitForFunction(() => window.planmark);
    await p.evaluate(async (url) => { await window.planmark.openBytes(new Uint8Array(await (await fetch(url, { cache: 'no-store' })).arrayBuffer()), 'Saved.pdf'); }, `/${path.relative(ROOT, f)}`);
    const r = await p.evaluate(look);
    await c.close();
    return r;
  };
  const form = async (k, files, { name = '60% review', you = 'Alex' } = {}) => {
    await panel(k);
    await page[k].click('#ssStart');
    await page[k].locator('#ssForm').waitFor();
    await page[k].check('input[name="ssHow"][value="load"]');
    await page[k].evaluate((files) => { window.__pick = files.map((path) => ({ path })); }, files);
    await page[k].click('#ssLoadPick');
    await page[k].locator(`#ssLoadList li:nth-child(${files.length})`).waitFor();
    await page[k].fill('#ssCalled', name);
    await page[k].fill('#ssYou', you);
  };
  const fresh = async () => {
    faults = []; decline = null; onSave = null; seen.length = 0;
    for (const [n, s] of [['C-101.pdf', 'samples/sample-plan.pdf'], ['Traffic.pdf', 'samples/sample-plan.pdf'], ['Extra.pdf', 'samples/sample-plan.pdf']]) fs.copyFileSync(path.join(ROOT, s), at(n));
    for (const n of fs.readdirSync(WORK)) if (/from session/.test(n)) fs.unlinkSync(at(n));
    await drive?.close();
    drive = await (await b.newContext()).newPage();
    await drive.goto(`${ORIGIN}/tests/fakegraph.js`);
    await drive.evaluate(async () => { window.fg = (await import('/tests/fakegraph.js')).fakeGraph(); });
    await Promise.all([start('A'), start('B')]);
  };
  const cmd = (k, c) => page[k].evaluate((c) => { window.planmarkHost.command(c); }, c);
  const join = async () => {
    await cmd('B', 'liveJoinLink');
    await page.B.click('#lvjList [data-i="0"]', { timeout: 15000 });
    await page.B.locator('#liveStartDlg[open]').waitFor();
    await page.B.fill('#lvName', 'Riley');
    await page.B.click('#liveStartDlg button[value=ok]');
    return inFile('B', 'C-101.pdf');
  };
  // A session with two files and both people in the first.
  const begin = async () => {
    await fresh();
    await form('A', [at('C-101.pdf'), at('Traffic.pdf')]);
    await page.A.click('#ssFormOk');
    check(await inFile('A', 'C-101.pdf') && await join(), 'two computers in a session with two files');
    said.A.length = said.B.length = 0;
  };
  const finish = async (how) => {
    await panel('A');
    await page.A.click('#lvFinish');
    if (!how) return;
    await page.A.locator('#ssSaveDlg[open]').waitFor({ timeout: 90000 });
    await page.A.check(`#ssSaveDlg input[value="${how}"]`);
    await page.A.click('#ssSaveDlg button[value=ok]');
    await until(() => said.A.some((m) => /^Saved|from session|Not saved/.test(m)), 30000);
  };
  const parts = {
    // Loading, both in both files, one chat and record, and finishing over the originals.
    async files() {
      await begin();
      const was = [sum(at('C-101.pdf')), sum(at('Traffic.pdf'))];
      await add('A', 'a1');
      check(await until(() => has('B', 'a1')), 'the host\'s markup gets to the guest');
      check(await go('B', 'Traffic.pdf'), 'the guest opens the other file from the list, in the session');
      await add('B', 'b2', { comment: 'Close the left lane' });
      await page.B.fill('#lvMsg', 'Is the lane closure at night?');
      await page.B.click('#lvSend');
      check(await until(async () => /night/.test(await text('A', '#lvRecord')) && /left lane/.test(await text('A', '#lvRecord')), 30000), 'the host, in the first file, sees the chat and the markup from the other one');
      check(/Traffic\.pdf/.test(await text('A', '#lvRecord')), 'and the record says which file it was on');
      check(await until(async () => /Traffic\.pdf1 person/.test(await text('A', '#lvFiles')) && /Riley/.test(await text('A', '#lvWho')), 20000), 'the list says someone\'s in it');
      await page.A.locator('#lvRecord li[data-fid]', { hasText: 'left lane' }).click();
      check(await inFile('A', 'Traffic.pdf') && await until(() => page.A.evaluate(() => window.planmark.state.sel?.id === 'b2')), 'clicking that line opens the file at the markup');
      await add('A', 'a2', { rect: [250, 100, 350, 200] });
      check(await until(() => has('B', 'a2')), 'both mark up the second file');
      await page.A.keyboard.press('Control+s');
      check(await until(async () => (await drop()).includes('saved.pdf')), 'Save goes into the session\'s folder');
      check(was[0] === sum(at('C-101.pdf')) && was[1] === sum(at('Traffic.pdf')), 'and the originals are untouched');
      await finish('over');
      check(said.A.some((m) => /Saved 2 PDFs over the PDFs they were loaded from/.test(m)), 'finished, and saved over the originals', said.A.at(-1));
      const [one, two] = [await idsIn(at('C-101.pdf')), await idsIn(at('Traffic.pdf'))];
      check(one.includes('a1') && two.includes('b2') && two.includes('a2') && !one.includes('b2'), 'each has everyone\'s changes', `${one} / ${two}`);
      check(!!(await list()).finished && await page.A.evaluate(() => window.planmark.state.pdf == null), 'the session says it\'s finished, and its files are closed here');
      check(await until(() => said.B.filter((m) => /finishing the session/.test(m)).length === 1 && !said.B.some((m) => /didn't get|before one of/.test(m)), 30000), 'the guest hears it once', said.B.join(' | '));
      await page.B.evaluate(() => { for (let n = 0; n < 5; n++) window.planmarkHost.command('closeTab'); });
      await panel('B');
      await page.B.click('#ssRefresh');
      await page.B.locator('#ssHome [data-s="saved"]', { hasText: 'Traffic.pdf' }).click({ timeout: 20000 });
      check(await until(async () => (await front('B')) === 'Traffic.pdf' && await has('B', 'a2') && !(await live('B'))), 'and can open the finished PDF from the panel');
      await panel('A');
      await page.A.locator('.sscard [data-s="record"]').first().click();
      check(await until(async () => /left lane.*Traffic\.pdf/.test(await text('A', '#recEvents')) && /C-101\.pdf/.test(await text('A', '#recEvents'))), 'the record has both files');
    },
    // An original that changed meanwhile isn't written over.
    async changed() {
      await begin();
      await add('B', 'b1');
      await until(() => has('A', 'b1'));
      fs.appendFileSync(at('C-101.pdf'), '\n% changed\n');
      const was = sum(at('C-101.pdf'));
      await finish('over');
      check(sum(at('C-101.pdf')) === was, 'the changed original is as it was');
      const f = at('C-101 - from session.pdf');
      check(fs.existsSync(f) && (await idsIn(f)).includes('b1'), 'the finished one is next to it', said.A.at(-1));
      check(!fs.existsSync(at('Traffic - from session.pdf')) && /changed since/.test(said.A.at(-1)), 'the other went over its own, and it\'s said');
    },
    // Finishing stops at a file that can't be: nothing is lost, and it goes on from there.
    async stopped() {
      await begin();
      await add('B', 'b1');
      await until(() => has('A', 'b1'));
      await go('B', 'Traffic.pdf');
      await add('B', 'b2');
      const second = (await list()).files[1].id;
      faults = [{ who: 'A', method: 'PUT', path: new RegExp(`${second}/saved`), how: 'offline' }];
      await finish();
      check(await until(() => said.A.some((m) => /1 of 2 files is finished/.test(m)), 90000), 'it stops, and says how far it got', said.A.at(-1));
      check(!(await list()).finished && await live('B'), 'the session is still on for the other file');
      await add('B', 'b3', { rect: [300, 300, 400, 400] });
      faults = [];
      check(await until(() => has('A', 'b3'), 20000), 'changes still come in');
      await finish('over');
      const ids = await idsIn(at('Traffic.pdf'));
      check(ids.includes('b2') && ids.includes('b3') && (await idsIn(at('C-101.pdf'))).includes('b1'), 'finished the second time, with everything', `${ids}`);
    },
    // PlanMark closes right in the middle: between finishing and saving the PDFs.
    async later() {
      await begin();
      await add('B', 'b1');
      await until(() => has('A', 'b1'));
      await finish();
      await page.A.locator('#ssSaveDlg[open]').waitFor({ timeout: 90000 });
      await start('A', { fresh: false });
      await panel('A');
      await page.A.locator('.sscard [data-s="save"]').click({ timeout: 15000 });
      await page.A.locator('#ssSaveDlg[open]').waitFor();
      faults = [{ who: 'A', method: 'GET', path: /saved\.pdf/, how: 'offline', times: 1 }];
      await page.A.click('#ssSaveDlg button[value=ok]');
      check(await until(() => said.A.some((m) => /Not saved yet/.test(m)), 30000) && !(await idsIn(at('C-101.pdf'))).includes('b1'), 'one that can\'t be read isn\'t saved, and it\'s said', said.A.at(-1));
      await page.A.locator('.sscard [data-s="save"]').click({ timeout: 15000 });
      await page.A.locator('#ssSaveDlg[open]').waitFor();
      check((await page.A.locator('#ssSaveList li').count()) === 1, 'only that one is offered again');
      await page.A.click('#ssSaveDlg button[value=ok]');
      check(await until(async () => (await idsIn(at('C-101.pdf'))).includes('b1'), 20000), 'and then it\'s saved');
      check(await until(async () => !(await page.A.locator('.sscard [data-s="save"]').count())), 'nothing is left to save');
    },
    // A load that fails starts nothing.
    async loadfail() {
      await fresh();
      const was = [sum(at('C-101.pdf')), sum(at('Traffic.pdf'))];
      await form('A', [at('C-101.pdf'), at('Traffic.pdf')]);
      let n = 0;
      faults = [{ who: 'A', method: 'PUT', path: { test: (p) => /drawing\.pdf/.test(p) && ++n === 2 }, how: 'offline' }];
      await page.A.click('#ssFormOk');
      check(await until(() => said.A.some((m) => /wasn't started, and your PDFs are as they were/.test(m)), 30000), 'the second file doesn\'t get there: it\'s said', said.A.at(-1));
      check(await until(async () => !(await drop()).some((n) => /\(live session/.test(n))), 'its folder in OneDrive is taken away again');
      check(!(await list()) && !(await live('A')) && was[0] === sum(at('C-101.pdf')) && was[1] === sum(at('Traffic.pdf')), 'no session, and the originals as they were');
      check(await page.A.evaluate(() => window.planmark.state.pdf == null && !Object.keys(JSON.parse(localStorage.getItem('planmark.liveHosting') || '{}')).length && !Object.keys(JSON.parse(localStorage.getItem('planmark.liveLoaded') || '{}')).length), 'nothing is left open or noted');
      faults = [];
      await form('A', [at('C-101.pdf'), at('Traffic.pdf')]);
      await page.A.click('#ssFormOk');
      check(await inFile('A', 'C-101.pdf'), 'started the second time');
    },
    // More files while it's on, two with one name, and the end date in all of them.
    async addmore() {
      await begin();
      fs.mkdirSync(at('other'), { recursive: true });
      fs.copyFileSync(path.join(ROOT, 'samples/sample-plan.pdf'), at('other/Traffic.pdf'));
      await page.A.evaluate((files) => { window.__pick = files.map((path) => ({ path })); }, [at('Traffic.pdf'), at('Extra.pdf'), at('other/Traffic.pdf')]);
      await panel('A');
      await page.A.click('#lvAddFiles');
      check(await until(async () => (await list()).files.map((f) => f.name).join() === 'C-101.pdf,Traffic.pdf,Extra.pdf,Traffic (2).pdf', 30000), 'two more go in; the one already there doesn\'t', JSON.stringify((await list()).files.map((f) => f.name)));
      check(await inFile('A', 'C-101.pdf'), 'the host is back where they were');
      check(await until(() => page.B.locator('#lvFiles button', { hasText: 'Extra.pdf' }).count(), 30000) && await go('B', 'Extra.pdf'), 'the guest sees them, and opens one');
      await page.A.click('#ssEndsPill');
      await page.A.fill('#ssCalled', '90% review');
      await page.A.click('#ssEndChips [data-days=""]');
      await page.A.click('#ssFormOk');
      const all = () => drive.evaluate(() => [...window.fg.items.values()].filter((x) => x.name === 'session.json').map((x) => JSON.parse(new TextDecoder().decode(x.bytes))));
      check(await until(async () => { const g = await list(); return g.name === '90% review' && !g.ends; }) && await until(async () => (await all()).filter((x) => x.name === '90% review' && !x.ends).length >= 4), 'a new name and end date get to every file');
      check(await until(async () => (await text('B', '#ssTitle')) === '90% review', 20000), 'and to the guest');
    },
    // Leaving for now and coming back, also after PlanMark was closed; what isn't a markup comes back from the host's save.
    async leave() {
      await begin();
      await add('B', 'b1');
      await go('B', 'Traffic.pdf');
      await add('B', 'b2');
      await until(() => has('A', 'b1'));
      await add('A', 'a1');
      await panel('B');
      await page.B.click('#lvLeave');
      check(await until(() => page.B.evaluate(() => window.planmark.state.pdf == null)), 'the guest leaves for now: both files close');
      await page.A.click('#lvLeave');
      check(await until(() => page.A.evaluate(() => window.planmark.state.pdf == null)) && (await drop()).includes('saved.pdf'), 'so does the host, with the file saved in the session');
      await start('A', { fresh: false });
      await panel('A');
      await page.A.locator('.sscard [data-s="enter"]').click({ timeout: 15000 });
      check(await inFile('A', 'C-101.pdf') && await until(async () => await has('A', 'a1') === 1 && await has('A', 'b1') === 1), 'the host comes back, and everything is there once');
      check(await page.A.locator('#lvFinish').isVisible(), 'still as the host');
      await panel('B');
      await page.B.locator('.sscard [data-s="enter"]').click({ timeout: 15000 });
      check(await inFile('B', 'Traffic.pdf') && await until(() => has('B', 'b2')), 'the guest comes back to the file they were in');
      check(await go('A', 'Traffic.pdf') && await until(() => has('A', 'b2')), 'what was done in a file the host never opened is there');
    },
    // Open PDFs added (not one with unsaved changes), and the finished ones in a folder, where one of that name is already.
    async folder() {
      await fresh();
      fs.mkdirSync(at('done'), { recursive: true });
      fs.copyFileSync(at('Extra.pdf'), at('done/C-101.pdf'));
      const was = [sum(at('C-101.pdf')), sum(at('done/C-101.pdf'))];
      const open = (n) => page.A.evaluate(async ([url, full, name]) => { await window.planmark.openBytes(new Uint8Array(await (await fetch(url, { cache: 'no-store' })).arrayBuffer()), name, { path: full }); }, [`/${path.relative(ROOT, at(n))}`, at(n), n]);
      await open('Traffic.pdf');
      await add('A', 'x1');
      await open('C-101.pdf');
      await panel('A');
      await page.A.click('#ssStart');
      await page.A.locator('#ssForm').waitFor();
      await page.A.check('input[name="ssHow"][value="load"]');
      await page.A.click('#ssLoadOpen');
      check(await until(async () => /C-101\.pdf/.test(await text('A', '#ssLoadList'))) && !/Traffic/.test(await text('A', '#ssLoadList')) && said.A.some((m) => /“Traffic\.pdf” has changes that aren't saved/.test(m)), 'the open PDFs are added, but not one with unsaved changes');
      await page.A.fill('#ssYou', 'Alex');
      await page.A.click('#ssFormOk');
      check(await inFile('A', 'C-101.pdf') && await join(), 'the session starts');
      await add('B', 'b1');
      await until(() => has('A', 'b1'));
      await page.A.evaluate((d) => { window.__devFolder = d; }, at('done'));
      await page.A.evaluate(() => { const f = window.webkit.messageHandlers.host.postMessage; window.webkit.messageHandlers.host.postMessage = async (m) => (m.cmd === 'pickFolder' ? { path: m.path, name: 'done' } : f(m)); });
      await finish('folder');
      check((await idsIn(at('done/C-101 (2).pdf'))).includes('b1') && was[0] === sum(at('C-101.pdf')) && was[1] === sum(at('done/C-101.pdf')), 'the finished PDF is in the folder under a free name, and nothing was written over', said.A.at(-1));
      check(await page.A.evaluate(() => [...document.querySelectorAll('.tab')].length >= 2) && await page.A.evaluate(() => window.planmark.state.pdf != null), 'the host\'s own PDFs are still open');
    },
    // A PDF with a password: asked for it, and it keeps it. Canceled: nothing starts.
    async password() {
      await fresh();
      const raw = await page.A.evaluate(async (url) => {
        const { encryptPdf, newSecurity } = await import('/src/crypt.js');
        const out = await encryptPdf(new Uint8Array(await (await fetch(url)).arrayBuffer()), await newSecurity({ openPassword: 'Reader 1' }));
        let t = ''; for (let i = 0; i < out.length; i += 8192) t += String.fromCharCode(...out.subarray(i, i + 8192)); return btoa(t);
      }, '/samples/sample-plan.pdf');
      fs.writeFileSync(at('C-101.pdf'), Buffer.from(raw, 'base64'));
      const was = sum(at('C-101.pdf'));
      const pw = async (k, v) => { await page[k].locator('#pwDlg[open]').waitFor(); if (v) await page[k].fill('#pwInput', v); await page[k].click(`#pwDlg button[value=${v ? 'ok' : 'cancel'}]`); };
      await form('A', [at('C-101.pdf')]);
      await page.A.click('#ssFormOk');
      await pw('A', '');
      check(await until(() => said.A.some((m) => /wasn't started/.test(m))) && !(await page.A.locator('#busy').isVisible()) && !(await list()), 'no password: no session', said.A.at(-1));
      await form('A', [at('C-101.pdf')]);
      await page.A.click('#ssFormOk');
      await pw('A', 'Reader 1');
      await pw('A', 'Reader 1'); // (the session's copy, as anyone who opens it)
      check(await inFile('A', 'C-101.pdf'), 'with it, the session starts');
      await cmd('B', 'liveJoinLink');
      await page.B.click('#lvjList [data-i="0"]', { timeout: 15000 });
      await page.B.locator('#liveStartDlg[open]').waitFor();
      await page.B.fill('#lvName', 'Riley');
      await page.B.click('#liveStartDlg button[value=ok]');
      await pw('B', 'Reader 1');
      check(await inFile('B', 'C-101.pdf'), 'the guest is asked for it too');
      await add('B', 'b1');
      await until(() => has('A', 'b1'));
      await finish('over');
      const now = fs.readFileSync(at('C-101.pdf'));
      check(sum(at('C-101.pdf')) !== was && now.includes('/Encrypt'), 'the finished PDF still has its password', said.A.at(-1));
    },
    // Past its end date: nobody new, but someone who's been in it gets into its other files too.
    async past() {
      await begin();
      await page.A.close(); // (its tab would put its own end date back in session.json)
      await drive.evaluate(() => { const old = new Date(Date.now() - 60000).toISOString(); for (const x of window.fg.items.values()) if (['session.json', 'session-files.json'].includes(x.name)) { const i = JSON.parse(new TextDecoder().decode(x.bytes)); i.ends = old; x.bytes = new TextEncoder().encode(JSON.stringify(i)); } });
      check(await go('B', 'Traffic.pdf'), 'someone who\'s been in it opens another of its files');
      await start('B');
      await cmd('B', 'liveJoinLink');
      await page.B.click('#lvjList [data-i="0"]', { timeout: 15000 });
      check(await until(() => said.B.some((m) => /nobody new can come in/.test(m))) && !(await live('B')), 'nobody new comes in', said.B.at(-1));
    },
    // A file that has left the session already (finished, or left without its save) is never closed by Leave for now.
    async detached() {
      await begin();
      await go('B', 'Traffic.pdf');
      const second = (await list()).files[1].id;
      faults = [{ who: 'A', method: 'PUT', path: new RegExp(`${second}/saved`), how: 'offline' }];
      await finish();
      check(await until(() => said.A.some((m) => /1 of 2 files is finished/.test(m)), 90000), 'the first file is finished, the second still on');
      faults = [];
      const tab = (k, name) => page[k].locator('.tab', { hasText: name }).first().click();
      await tab('B', 'C-101.pdf');
      check(await until(async () => (await front('B')) === 'C-101.pdf' && !(await live('B'))), 'the guest goes back to the finished one');
      await add('B', 'mine');
      await tab('B', 'Traffic.pdf');
      await inFile('B', 'Traffic.pdf');
      await panel('B');
      said.B.length = 0;
      await page.B.click('#lvLeave');
      check(await until(async () => (await front('B')) === 'C-101.pdf') && await has('B', 'mine') === 1 && await page.B.evaluate(() => window.planmark.state.dirty), 'leaving closes the second, and the first stays open with what was added to it', said.B.join(' | '));
      check(!(await page.B.locator('.tab', { hasText: 'Traffic.pdf' }).count()), 'the second, all of it in the session, is closed');
      decline = /unsaved changes/;
      await cmd('B', 'closeTab');
      check(await until(() => said.B.some((m) => /unsaved changes/.test(m))) && await has('B', 'mine') === 1, 'closing it asks, as for any unsaved PDF');
      const out = at('mine.pdf');
      const raw = await page.B.evaluate(async () => { const u = await window.planmark.buildPdf(); let t = ''; for (let i = 0; i < u.length; i += 8192) t += String.fromCharCode(...u.subarray(i, i + 8192)); return btoa(t); });
      fs.writeFileSync(out, Buffer.from(raw, 'base64'));
      check((await idsIn(out)).includes('mine'), 'and a saved copy of it has the markup');
      // (the host: left one whose save didn't get through, and stayed in the other)
      decline = null;
      await start('A', { fresh: false });
      await start('B');
      await begin();
      await go('A', 'Traffic.pdf');
      await add('A', 'a2');
      await tab('A', 'C-101.pdf');
      await add('A', 'a1');
      faults = [{ who: 'A', method: 'PUT', path: /saved/, how: 'offline' }];
      let asks = 0;
      decline = { test: (m) => /isn't saved/.test(m) && ++asks === 2 };
      await panel('A');
      await page.A.click('#lvLeave');
      check(await until(async () => asks === 2 && await live('A'), 60000), 'the host leaves one file unsaved, and stays in the other');
      faults = []; decline = null;
      await wait(500);
      const other = (await front('A')) === 'C-101.pdf' ? ['Traffic.pdf', 'a2'] : ['C-101.pdf', 'a1'];
      await page.A.click('#lvLeave');
      check(await until(async () => (await front('A')) === other[0] && !(await live('A'))) && await has('A', other[1]) === 1 && await page.A.evaluate(() => window.planmark.state.dirty), 'leaving again keeps the first one open, still unsaved');
    },
    // The host finishes the file while the guest's last line is still on its way: what they add after that is kept.
    async endwhile() {
      await begin();
      await add('B', 'b1');
      await until(() => has('A', 'b1'));
      faults = [{ who: 'B', method: 'PUT', path: /\.jsonl/, body: /"k":"leave"/, how: 'late' }];
      await panel('B');
      await page.B.click('#lvLeave');
      check(await until(() => faults[0].hit), 'the guest leaves: it\'s written, but no answer yet');
      await finish();
      await page.A.locator('#ssSaveDlg[open]').waitFor({ timeout: 90000 });
      check(await until(async () => !(await live('B')), 30000) && (await front('B')) === 'C-101.pdf', 'the host finishes it, and the guest\'s copy is out of the session');
      await add('B', 'after', { rect: [300, 300, 400, 400] });
      faults = [];
      await until(async () => /left “60% review” for now/.test(await text('B', '#hint')));
      check((await front('B')) === 'C-101.pdf' && await has('B', 'after') === 1 && await page.B.evaluate(() => window.planmark.state.dirty), 'then the answer comes: the copy stays open, with the new markup', await text('B', '#hint'));
      check((await saved('B')).includes('after'), 'and a saved copy of it has it');
    },
    // A guest's changes that a session doesn't pass on: leaving keeps the file open.
    async onlyhere() {
      const stays = async (what) => {
        await panel('B');
        await page.B.click('#lvLeave');
        await until(async () => /left “60% review” for now/.test(await text('B', '#hint')));
        check((await front('B')) === 'C-101.pdf' && !(await live('B')) && await page.B.evaluate(() => window.planmark.state.dirty), `${what}: it stays open, unsaved`, await text('B', '#hint'));
      };
      await begin();
      await page.B.evaluate(async () => {
        const c = document.createElement('canvas'); c.width = c.height = 40; c.getContext('2d').fillRect(0, 0, 40, 40);
        const png = new Uint8Array(await (await new Promise((ok) => c.toBlob(ok))).arrayBuffer());
        const bytes = new Uint8Array((60 << 20) + 1000); // (more than a session takes)
        bytes.set(png);
        (await import('/src/stamps.js')).addAsset({ id: 'huge', kind: 'png', name: 'Big stamp', bytes });
      });
      await add('B', 'pic', { type: 'stamp', kind: 'png', asset: 'huge', name: 'Big stamp', rect: [300, 300, 400, 400] });
      check(await until(() => said.B.some((m) => /too big to send/.test(m))) && await until(() => has('A', 'pic')), 'a picture too big to send');
      await stays('with that');
      check((await saved('B', async () => { const { getAsset } = await import('/src/stamps.js'); return [window.planmark.state.items.some((x) => x.id === 'pic' && getAsset(x.asset)?.bytes?.length > 0)]; }))[0], 'and a saved copy of it has the picture');
      await begin();
      await page.B.evaluate(() => window.planmarkHost.command('security'));
      await page.B.locator('#securityDlg[open]').waitFor();
      await page.B.check('#secOpenOn');
      await page.B.fill('#secOpenPw', 'Mine 1');
      await page.B.fill('#secOpenPw2', 'Mine 1');
      await page.B.click('#securityDlg button[value=ok]');
      await until(() => said.B.some((m) => /^Done\. The new security/.test(m)));
      await add('B', 'b1');
      await until(() => has('A', 'b1'));
      await stays('with a password of their own');
      await begin();
      await add('B', 'b1');
      await until(() => has('A', 'b1'));
      await page.B.keyboard.press('Control+z');
      await until(async () => !(await has('A', 'b1')));
      await page.B.click('#lvLeave');
      check(await until(() => page.B.evaluate(() => window.planmark.state.pdf == null)), 'with only markups, also undone ones, it closes');
    },
    // A PDF that isn't opened after all (its password canceled) is never taken for another one of that name.
    async namesake() {
      await fresh();
      const raw = await page.A.evaluate(async (url) => {
        const { encryptPdf, newSecurity } = await import('/src/crypt.js');
        const out = await encryptPdf(new Uint8Array(await (await fetch(url)).arrayBuffer()), await newSecurity({ openPassword: 'Reader 1' }));
        let t = ''; for (let i = 0; i < out.length; i += 8192) t += String.fromCharCode(...out.subarray(i, i + 8192)); return btoa(t);
      }, '/samples/sample-plan.pdf');
      fs.writeFileSync(at('C-101.pdf'), Buffer.from(raw, 'base64'));
      const open = () => page.A.evaluate(async () => { await window.planmark.openBytes(new Uint8Array(await (await fetch('/samples/sample-plan.pdf')).arrayBuffer()), 'C-101.pdf'); });
      const pw = async (v) => { await page.A.locator('#pwDlg[open]').waitFor(); if (v) await page.A.fill('#pwInput', v); await page.A.click(`#pwDlg button[value=${v ? 'ok' : 'cancel'}]`); };
      await open();
      await add('A', 'x1');
      await form('A', [at('C-101.pdf')]);
      await page.A.click('#ssFormOk');
      await pw('');
      check(await until(() => said.A.some((m) => /wasn't started/.test(m))), 'password canceled: no session', said.A.join(' | '));
      check((await front('A')) === 'C-101.pdf' && await has('A', 'x1') === 1 && await page.A.evaluate(() => window.planmark.state.dirty), 'the other PDF of that name is still open, with its unsaved markup');
      await form('A', [at('C-101.pdf')]);
      await page.A.click('#ssFormOk');
      await pw('Reader 1');
      await pw(''); // (the session's copy)
      await until(async () => !(await page.A.locator('#pwDlg[open]').count()));
      await wait(1000);
      check(!(await live('A')) && await has('A', 'x1') === 1 && await page.A.evaluate(() => !window.planmark.state.liveRemote), 'nor is it taken for the session\'s own copy');
    },
    // Another file turns up under the name just as it's written, in the folder and next to the original.
    async taken() {
      await begin();
      await add('B', 'b1');
      await until(() => has('A', 'b1'));
      fs.mkdirSync(at('out'), { recursive: true });
      for (const n of fs.readdirSync(at('out'))) fs.unlinkSync(at(`out/${n}`));
      await page.A.evaluate((d) => { window.__devFolder = d; const f = window.webkit.messageHandlers.host.postMessage; window.webkit.messageHandlers.host.postMessage = async (m) => (m.cmd === 'pickFolder' ? { path: m.path, name: 'out' } : f(m)); }, at('out'));
      const theirs = sum(at('Extra.pdf'));
      onSave = ({ path: p }) => { if (p === at('out/C-101.pdf') && !fs.existsSync(p)) fs.copyFileSync(at('Extra.pdf'), p); };
      await finish('folder');
      check(sum(at('out/C-101.pdf')) === theirs, 'the one that turned up is as it came');
      check(fs.existsSync(at('out/C-101 (2).pdf')) && (await idsIn(at('out/C-101 (2).pdf'))).includes('b1'), 'the finished one has the next name', said.A.at(-1));
      check(!fs.readdirSync(at('out')).some((n) => /saving|tmp/.test(n)), 'nothing else is left there', fs.readdirSync(at('out')).join());
    },
    // An original swapped for another one of the same size and time.
    async sametime() {
      await begin();
      await add('B', 'b1');
      await until(() => has('A', 'b1'));
      const f = at('C-101.pdf');
      const { atime, mtime } = fs.statSync(f);
      const raw = fs.readFileSync(f);
      raw[raw.indexOf('%', 8) + 1] ^= 1; // (in a comment: another PDF, just as long)
      fs.writeFileSync(f, raw);
      fs.utimesSync(f, atime, mtime);
      const was = sum(f);
      await finish('over');
      check(sum(f) === was, 'it\'s as it was');
      check(fs.existsSync(at('C-101 - from session.pdf')) && (await idsIn(at('C-101 - from session.pdf'))).includes('b1'), 'and the finished one is next to it', said.A.at(-1));
    },
    // The first file is finished, the second can't be; PlanMark closes. Everything can be gone on with from the panel.
    async partway() {
      await begin();
      await add('B', 'b1');
      await until(() => has('A', 'b1'));
      await go('B', 'Traffic.pdf');
      await add('B', 'b2');
      const second = (await list()).files[1].id;
      faults = [{ who: 'A', method: 'GET', path: new RegExp(`${second}/(drawing|saved)`), how: 'offline' }];
      await finish();
      check(await until(() => said.A.some((m) => /1 of 2 files is finished/.test(m)), 90000), 'it stops after the first', said.A.at(-1));
      await start('A', { fresh: false });
      faults = [];
      await panel('A');
      const card = page.A.locator('#ssHome .sscard').first();
      check(await until(async () => /C-101\.pdfFinished/.test(await card.textContent())), 'after a restart, the card says which file is finished', await card.textContent());
      await card.locator('[data-s="save"]').click();
      await page.A.locator('#ssSaveDlg[open]').waitFor();
      check((await page.A.locator('#ssSaveList li').count()) === 1, 'that one can be saved already');
      await page.A.click('#ssSaveDlg button[value=ok]');
      check(await until(async () => (await idsIn(at('C-101.pdf'))).includes('b1'), 20000) && !(await list()).finished, 'and is, with the session still on');
      await card.locator('[data-s="enter"]').click();
      check(await inFile('A', 'Traffic.pdf') && await until(() => has('A', 'b2')), 'Enter goes into the one that\'s still on');
      await page.A.click('#lvLeave');
      await until(() => page.A.evaluate(() => window.planmark.state.pdf == null));
      said.A.length = 0;
      await card.locator('[data-s="finish"]').click();
      await page.A.locator('#ssSaveDlg[open]').waitFor({ timeout: 90000 });
      check((await page.A.locator('#ssSaveList li').count()) === 1, 'finished from the card; only the second is left to save');
      await page.A.click('#ssSaveDlg button[value=ok]');
      check(await until(async () => (await idsIn(at('Traffic.pdf'))).includes('b2'), 20000) && !!(await list()).finished, 'and it\'s saved, with the session finished');
    },
    // 13 files, and the last thing, saying so in the list, doesn't get there. Put right after a restart.
    async many() {
      await fresh();
      const names = Array.from({ length: 13 }, (_, i) => `M-${String(i + 1).padStart(2, '0')}.pdf`);
      for (const n of names) fs.copyFileSync(path.join(ROOT, 'samples/sample-plan.pdf'), at(n));
      await form('A', names.map(at));
      await page.A.click('#ssFormOk');
      check(await until(async () => await live('A') && (await front('A')) === names[0], 120000), 'a session with 13 files');
      await add('A', 'first');
      await go('A', names[12]);
      await add('A', 'last');
      faults = [{ who: 'A', method: 'PUT', path: /session-files/, how: 'offline' }];
      await panel('A');
      await page.A.click('#lvFinish');
      await page.A.locator('#ssSaveDlg[open]').waitFor({ timeout: 240000 });
      check(!(await list()).finished, 'all finished, but the list doesn\'t say so');
      // (the note of what's finished is lost too: each file says it)
      await page.A.evaluate(() => { const all = JSON.parse(localStorage.getItem('planmark.liveLoaded')); for (const r of Object.values(all)) for (const f of Object.values(r.files)) delete f.done; localStorage.setItem('planmark.liveLoaded', JSON.stringify(all)); localStorage.removeItem('planmark.liveHosting'); const k = JSON.parse(localStorage.getItem('planmark.liveKnown')); for (const x of k) x.over = 0; localStorage.setItem('planmark.liveKnown', JSON.stringify(k)); });
      await start('A', { fresh: false });
      faults = [];
      await panel('A');
      await page.A.click('#ssRefresh');
      check(await until(async () => !!(await list()).finished, 60000), 'after a restart, it\'s put right');
      await page.A.locator('.sscard [data-s="save"]').click({ timeout: 15000 });
      await page.A.locator('#ssSaveDlg[open]').waitFor();
      check((await page.A.locator('#ssSaveList li').count()) === 13, 'all 13 can be saved');
      await page.A.click('#ssSaveDlg button[value=ok]');
      await until(() => said.A.some((m) => /^Saved 13/.test(m)), 90000);
      check((await idsIn(at(names[0]))).includes('first') && (await idsIn(at(names[12]))).includes('last'), 'and they have their markups', said.A.at(-1));
    },
    // A guest's changes that didn't get there before one of the files was finished.
    async lateguest() {
      await begin();
      await go('B', 'Traffic.pdf');
      faults = [{ who: 'B', how: 'offline' }];
      await add('B', 'b9');
      await wait(1500);
      await panel('A');
      await page.A.click('#lvFinish');
      const t = Date.now();
      while (Date.now() - t < 100000 && !(await page.A.locator('#ssSaveDlg[open]').count())) { if (await page.A.locator('#busyCancel').isVisible()) await page.A.click('#busyCancel').catch(() => {}); await wait(300); }
      await page.A.click('#ssSaveDlg button[value=ok]');
      await until(() => said.A.some((m) => /^Saved/.test(m)), 30000);
      faults = [];
      check(await until(() => said.B.some((m) => /before one of your changes got there/.test(m)), 60000), 'the guest is told it isn\'t in', said.B.join(' | '));
      await start('B', { fresh: false });
      await panel('B');
      check(await until(async () => /Traffic\.pdf: one of your changes didn't get there/.test(await text('B', '#ssHome')), 30000), 'it\'s kept, and the card says for which file');
      await page.B.locator('#ssHome [data-s="saved"]', { hasText: 'Traffic.pdf' }).click();
      await until(async () => (await front('B')) === 'Traffic.pdf');
      await page.B.locator('#ssHome [data-s="setleft"]').click();
      await page.B.locator('#lvLeftAdd').click({ timeout: 20000 });
      check(await until(() => has('B', 'b9')), 'and it goes into the finished PDF');
    },
  };
  try {
    for (const [n, f] of Object.entries(parts)) if (!PART || n === PART) { console.log(`-- ${n}`); await f(); }
  } catch (e) { console.log('FAIL', e.stack); failed++; for (const k of ['A', 'B']) await page[k]?.screenshot({ path: `/tmp/sf-${PART}-${k}.png` }).catch(() => {}); console.log('said', JSON.stringify(said)); }
  await b.close();
  fs.rmSync(WORK, { recursive: true, force: true });
  console.log(failed ? `${failed} FAILED` : 'all ok');
  process.exit(failed ? 1 : 0);
})();
