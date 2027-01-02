// Live sessions through OneDrive (Microsoft Graph), when the network or OneDrive misbehaves. PlanMark's
// own request code runs, against a OneDrive in memory (fakegraph.js) that can be told to leave a
// request without an answer, refuse it, or do it and lose the answer. Two browsers stand in for two
// computers. Real computers, sign-ins and networks are tried by hand.
// Run with `python3 serve.py` going, then: node tests/ui-live-onedrive.js. Exits 1 on a failure.
// (one part alone, so parts can run side by side: node tests/ui-live-onedrive.js changes | hosthung | guesthung | offline | lost | force | vanish | carryon | switch | outage | endlater | former | newhost | unsentpic | unsentline | displaced | displacedback | invited | sheets | slowdown | slowend | cancelend | slowfinish1 | slowfinish2 | leftlong | gaveup | gaveupslow | lateend1 | lateend2 | savedcopy | editend | editleave | editlost | edittwice | editafter | nofolder | leftcloud | leftpic | lefttry)
const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');

const ORIGIN = 'http://127.0.0.1:8765';
const ROOT = path.resolve(__dirname, '..');
const WORK = path.join(ROOT, 'tests/tmp', `onedrive-${process.pid}`); // (inside the folder serve.py works in)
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
      await contexts[k].addInitScript(() => {
        window.webkit = { messageHandlers: { host: { postMessage: async (m) => {
          if (m.cmd === 'msStatus') return { signedIn: true, name: 'Ann Lee', email: 'ann@example.com', level: 2 };
          if (m.cmd === 'graph') { const r = await window.__app(m); if (r.no) throw new Error(r.no); return r.ok; }
          if (m.cmd === 'open') return window.__pick || null;
          if (m.cmd === 'recents' || m.cmd === 'recoveryList') return [];
          if (!['fileToken', 'save', 'fileInfo', 'saveFile'].includes(m.cmd)) return undefined;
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
  const PDF = path.join(WORK, 'Plan.pdf');
  const cmd = (k, c) => page[k].evaluate((c) => { window.planmarkHost.command(c); }, c);
  const open = async (k, file, name) => { await page[k].evaluate(async ([url, full, name]) => { await window.planmark.openBytes(new Uint8Array(await (await fetch(url, { cache: 'no-store' })).arrayBuffer()), name, { path: full }); }, [`/${path.relative(ROOT, file)}`, file, name || path.basename(file)]); await wait(300); };
  const name = async (k, v) => { // (starting one: the form in the Sessions panel; joining: a dialog)
    const form = page[k].locator('#ssForm');
    await page[k].locator('#ssForm:visible, #liveStartDlg[open]').first().waitFor();
    if (await form.isVisible()) { await page[k].fill('#ssYou', v); await page[k].click('#ssFormOk'); return; }
    await page[k].fill('#lvName', v); await page[k].click('#liveStartDlg button[value=ok]');
  };
  const live = (k) => page[k].evaluate(() => !!window.planmark.state.live);
  const has = (k, id) => page[k].evaluate((id) => window.planmark.state.items.filter((x) => x.id === id).length, id);
  const both = async (id) => (await has('A', id)) === 1 && (await has('B', id)) === 1;
  const text = (k, sel) => page[k].evaluate((s) => document.querySelector(s).textContent, sel);
  const covered = (k) => page[k].locator('#busy').isVisible();
  const add = (k, id) => page[k].evaluate((id) => window.planmark.addItemForTest({ id, type: 'rect', page: 0, rect: [100, 100, 200, 200], color: '#ff0000', width: 1, opacity: 1 }), id);
  const edit = (k, id, color) => page[k].evaluate(([id, color]) => { const S = window.planmark.state; const it = S.items.find((x) => x.id === id); S.items.splice(S.items.indexOf(it), 1); window.planmark.addItemForTest({ ...it, color, modified: new Date().toISOString() }); }, [id, color]);
  const color = (k, id) => page[k].evaluate((id) => window.planmark.state.items.find((x) => x.id === id)?.color, id);
  const picture = (k, id) => page[k].evaluate(async (id) => {
    const S = await import('/src/stamps.js');
    const c = document.createElement('canvas'); c.width = c.height = 60;
    const x = c.getContext('2d'); const im = x.createImageData(60, 60); crypto.getRandomValues(im.data); for (let i = 3; i < im.data.length; i += 4) im.data[i] = 255; x.putImageData(im, 0, 0);
    const bytes = new Uint8Array(await (await new Promise((r) => c.toBlob(r))).arrayBuffer());
    S.addAsset({ id: `pic${id}`, kind: 'png', name: id, bytes });
    window.planmark.addItemForTest({ id, type: 'stamp', kind: 'png', asset: `pic${id}`, name: id, page: 0, rect: [300, 300, 400, 400], opacity: 1, color: '#000000' });
    return bytes.length;
  }, id);
  const end = async () => { if (!(await page.A.locator('#ssLive').isVisible())) await cmd('A', 'liveSession'); await page.A.click('#lvFinish'); };
  // (the guest can't hear that it's ending: not waited for)
  const endNow = async () => { await end(); await until(() => page.A.locator('#busyCancel').isVisible()); await page.A.click('#busyCancel'); };
  const join = async () => {
    await cmd('B', 'liveJoinLink');
    await page.B.click('#lvjList [data-i="0"]', { timeout: 15000 });
    await name('B', 'Riley');
    return until(() => live('B'));
  };
  // What others leave in the OneDrive: changes session.json, and adds lines to journals, all in one go.
  // (f: session.json's text to change, as a function's body with `i`; lines: [[client id, name, line], …])
  const leave = (f, lines = []) => drive.evaluate(([f, lines]) => {
    const all = [...window.fg.items.values()];
    const enc = new TextEncoder(); const dec = new TextDecoder();
    const now = new Date().toISOString();
    const root = all.filter((x) => x.name === 'session.json').find((x) => all.some((y) => y.parent === x.parent && y.name === 'drawing.pdf'));
    const i = JSON.parse(dec.decode(root.bytes));
    if (f) { new Function('i', f)(i); root.bytes = enc.encode(JSON.stringify(i)); root.modified = now; }
    const dir = all.find((x) => x.folder && x.parent === root.parent && x.name === i.id);
    for (const [c, u, line] of lines) {
      let j = all.find((x) => x.parent === dir.id && x.name === `${u}-${c}.jsonl`);
      if (!j) { j = { id: `J${c}`, name: `${u}-${c}.jsonl`, parent: dir.id, folder: false, bytes: new Uint8Array(), created: now }; window.fg.items.set(j.id, j); all.push(j); }
      window.__s = (window.__s || 5000) + 1;
      j.bytes = enc.encode(`${dec.decode(j.bytes)}${JSON.stringify({ t: Date.now(), c, s: window.__s, u, ...line })}\n`);
      j.modified = now;
    }
  }, [f, lines]);
  const SAM = 'c0c0c0c0c0'; // someone who takes over hosting
  const SAMHOSTS = `i.host = 'Sam'; i.hostClient = '${SAM}'; i.hostClients = [...i.hostClients, '${SAM}'];`;
  const client = (k) => page[k].evaluate(() => window.planmark.state.live.client);
  // Two minutes and more go by, for one computer.
  const later = (k, ms = 150000) => page[k].evaluate((ms) => { const d = Date.now; Date.now = () => d.call(Date) + ms; }, ms);
  // A session with both in it.
  const begin = async () => {
    faults = []; decline = null; seen.length = 0;
    fs.copyFileSync(path.join(ROOT, 'samples/sample-plan.pdf'), PDF);
    await drive?.close();
    drive = await (await b.newContext()).newPage();
    await drive.goto(`${ORIGIN}/tests/fakegraph.js`);
    await drive.evaluate(async () => { window.fg = (await import('/tests/fakegraph.js')).fakeGraph(); });
    await Promise.all([start('A'), start('B')]);
    await open('A', PDF);
    await cmd('A', 'liveSession');
    await name('A', 'Alex');
    check(await until(() => live('A')) && await join() && await until(() => page.A.evaluate(() => window.planmark.state.live.people.size > 0)), 'two computers in a OneDrive session');
    said.A.length = said.B.length = 0;
  };
  // The markups in the host's saved PDF, opened afresh.
  const saved = async () => {
    const c = await b.newContext();
    const p = await c.newPage();
    await p.goto(`${ORIGIN}/index.html`);
    await p.waitForFunction(() => window.planmark);
    const r = await p.evaluate(async (url) => {
      await window.planmark.openBytes(new Uint8Array(await (await fetch(url, { cache: 'no-store' })).arrayBuffer()), 'Saved.pdf');
      const { getAsset } = await import('/src/stamps.js');
      return window.planmark.state.items.map((x) => `${x.id}${x.asset ? (getAsset(x.asset)?.bytes?.length ? '+picture' : '+EMPTY') : ''}`).sort();
    }, `/${path.relative(ROOT, PDF)}`);
    await c.close();
    return r;
  };
  const same = (a, b) => JSON.stringify(a) === JSON.stringify([...b].sort());
  const endsWell = async (ids) => {
    decline = null; said.B.length = 0;
    await end();
    check(await until(async () => !(await live('A')) && !(await live('B')), 60000), 'it ends for both');
    check(await until(() => said.B.length > 0) && /with your changes in it/.test(said.B[0]), 'the guest is told their changes are in', said.B[0]);
    const got = await saved();
    check(same(got, ids), 'the saved PDF has each markup once, and no others', got.join(' '));
  };
  const part = async (p, fn) => { if (!PART || PART === p) { await begin(); await fn(); } };
  const JOURNAL = /\.jsonl:\/content$/;
  // The first write of an ending: "ending" (older versions: "ended" at once).
  const ENDING = /"ending": \{|"ended": true/;
  const ROOTINFO = /:\/session\.json:\/content$/;

  try {
    // ---- changes, deletions, undo, and both changing one markup ----
    await part('changes', async () => {
      await add('A', 'h1'); await add('B', 'g1'); await add('A', 'hdel'); await add('B', 'gundo');
      check(await until(async () => { for (const x of ['h1', 'g1', 'hdel', 'gundo']) if (!(await both(x))) return false; return true; }), 'each one\'s markups reach the other, once');
      for (const k of ['A', 'B']) await page[k].evaluate(() => document.activeElement?.blur()); // (from the session panel's chat box)
      await page.A.evaluate(() => { const S = window.planmark.state; S.sel = { id: 'hdel' }; S.multi = null; });
      await page.A.keyboard.press('Delete');
      await page.B.keyboard.press('Meta+z');
      check(await until(async () => !(await has('A', 'gundo')) && !(await has('B', 'gundo'))), 'undo takes back the guest\'s own markup, for both');
      check(await until(async () => !(await has('A', 'hdel')) && !(await has('B', 'hdel'))), 'a deletion reaches the guest');
      check(await both('h1') && await both('g1'), 'and nothing else went');
      await Promise.all([edit('A', 'h1', '#00aa00'), edit('B', 'h1', '#0000aa')]);
      await wait(7000);
      const [a, c] = [await color('A', 'h1'), await color('B', 'h1')];
      check(a === c && ['#00aa00', '#0000aa'].includes(a) && await both('h1'), 'both change one markup at once: one winner, the same for both', `${a} ${c}`);
      await page.B.evaluate(() => window.planmark.save());
      check(/Alex saves the PDF/.test(await text('B', '#hint')), 'a guest\'s Save says who saves', await text('B', '#hint'));
      await endsWell(['h1', 'g1']);
    });

    // ---- one computer's writes get no answer: it still gets the other's, and says what's wrong ----
    for (const [p, X, Y] of [['hosthung', 'A', 'B'], ['guesthung', 'B', 'A']]) {
      await part(p, async () => {
        giveUp = 26000;
        const hang = { who: X, method: 'PUT', path: JOURNAL, how: 'hang' };
        faults = [hang];
        await add(X, 'stuck');
        check(await until(() => hang.hit > 0), 'a write gets no answer');
        await add(Y, 'live');
        check(await until(() => has(X, 'live')), 'the other\'s change still comes in');
        check(await until(async () => /taking a while to send \(OneDrive is slow/.test(await text(X, '#hint')), 25000), 'it\'s said that mine is slow', await text(X, '#hint'));
        check(hang.hit === 1 && !(await has(Y, 'stuck')), 'and the write isn\'t sent again meanwhile');
        check(await until(async () => /The request timed out\)\. Check your internet connection/.test(await text(X, '#hint')), 12000), 'the app gives up on it: the reason', await text(X, '#hint'));
        check(!/OneDrive is running/.test(await text(X, '#lvState')), 'not about the OneDrive app');
        faults = [];
        check(await until(() => both('stuck')) && await until(async () => /working again/.test(await text(X, '#hint'))), 'put right: it arrives, and that\'s said', await text(X, '#hint'));
        await add('A', 'after1'); await add('B', 'after2');
        check(await until(async () => (await both('after1')) && (await both('after2'))), 'changes go both ways again');
        await endsWell(['stuck', 'live', 'after1', 'after2']);
      });
    }

    // ---- one computer offline for a while, then the other; and what OneDrive may refuse ----
    await part('offline', async () => {
      for (const [X, Y, n] of [['A', 'B', 'Alex'], ['B', 'A', 'Riley']]) {
        faults = [{ who: X, how: 'offline' }];
        await add(X, `off${X}`); await edit(X, `off${X}`, '#00aa00'); await picture(X, `pic${X}`);
        await add(Y, `on${X}`);
        check(await until(async () => new RegExp(`${n}.*not heard from since`).test(await text(Y, '#lvWho')), 65000), `${n} offline: marked quiet for the other`, await text(Y, '#lvWho'));
        check(!/not heard from/.test(await text(X, '#lvWho')), 'the one offline doesn\'t say the other has gone', await text(X, '#lvWho'));
        check(/offline/.test(await text(X, '#lvState')), 'and is told why', await text(X, '#lvState'));
        faults = [];
        check(await until(async () => (await both(`off${X}`)) && (await both(`on${X}`)) && (await both(`pic${X}`)) && (await color(Y, `off${X}`)) === '#00aa00', 20000), 'back: everything made meanwhile gets there, once');
        check(await until(async () => !/not heard from/.test(await text(Y, '#lvWho'))), 'and they\'re back in the list');
      }
      for (const [status, words] of [[401, /sign in to Microsoft again/], [403, /no longer have access/], [423, /busy with the session's file/], [507, /is full/]]) {
        faults = [{ who: 'B', method: 'PUT', path: JOURNAL, how: status }];
        await add('B', `s${status}`);
        check(await until(async () => words.test(await text('B', '#lvState'))), `refused with ${status}: said plainly`, await text('B', '#lvState'));
        faults = [];
        check(await until(() => both(`s${status}`)), 'then it goes');
      }
      await endsWell(['offA', 'onA', 'picA+picture', 'offB', 'onB', 'picB+picture', 's401', 's403', 's423', 's507']);
    });

    // ---- the end can't be written, or is written and its answer lost; the host stays ----
    await part('lost', async () => {
      const ending = { who: 'A', method: 'PUT', path: ROOTINFO, body: ENDING };
      decline = /couldn't tell the others/;
      faults = [{ ...ending, how: 'offline' }];
      await end();
      check(await until(() => said.A.some((t) => decline.test(t)), 60000), 'the end can\'t be written: the host is asked');
      faults = [];
      await wait(9000);
      check(await live('A') && await live('B') && !said.B.length && !(await ended()) && !(await endLines()), 'Cancel: both still in it, and nothing says it ended', said.B[0]);
      await add('A', 'a1'); await add('B', 'b1');
      check(await until(async () => (await both('a1')) && (await both('b1'))), 'changes go both ways');
      // Written, the answer lost, and OneDrive out of the host's reach a while: the guest can read that it ended.
      said.A.length = 0;
      faults = [{ ...ending, how: 'lost', then: [{ who: 'A', how: 'offline' }] }];
      await end();
      check(await until(() => said.A.some((t) => decline.test(t)), 60000), 'the answer is lost: the host is asked');
      await wait(12000);
      check(await begun(), 'though OneDrive has it');
      check(await live('B') && !said.B.length, 'the guest reads that, but it hasn\'t ended: it waits', said.B[0]);
      faults = [];
      check(await until(async () => !(await begun())), 'the host stays: put back');
      check(await until(async () => !(await covered('B'))), 'the guest carries on');
      await add('A', 'a2'); await add('B', 'b2');
      check(await until(async () => (await both('a2')) && (await both('b2'))), 'changes go both ways again');
      // The answer lost, but OneDrive can be read again at once: it did end, and nothing is asked.
      said.A.length = 0;
      faults = [{ ...ending, how: 'lost', then: [] }];
      await endsWell(['a1', 'b1', 'a2', 'b2']);
      check(!said.A.some((t) => /couldn't tell the others/.test(t)), 'written after all: the host isn\'t asked');
      await wait(6000);
      check(await ended() && await endLines() === 1, 'and it stays ended');
    });

    // ---- ended without a guest's change: they're told, and Merge markups brings it in, once ----
    await part('force', async () => {
      await add('A', 'h1'); await until(() => both('h1'));
      faults = [{ who: 'B', method: 'PUT', how: 'offline' }];
      await picture('B', 'missed');
      await end();
      await until(() => page.A.locator('#busyCancel').isVisible());
      await page.A.click('#busyCancel');
      check(await until(async () => !(await live('A')), 30000) && said.A.some((t) => /Riley hasn't confirmed/.test(t)), 'the host is told who hasn\'t confirmed, and ends it');
      check(await until(() => said.B.length > 0, 20000) && /before one of your changes got there/.test(said.B[0]), 'the guest is told', said.B[0]);
      faults = [];
      check(same(await saved(), ['h1']), 'the saved PDF doesn\'t have it');
      // The guest's copy, saved; then merged by the host, twice.
      const copy = path.join(WORK, 'Copy.pdf');
      fs.writeFileSync(copy, Buffer.from(await page.B.evaluate(async () => { const u = await window.planmark.buildPdf(); let s = ''; for (let i = 0; i < u.length; i += 8192) s += String.fromCharCode(...u.subarray(i, i + 8192)); return btoa(s); }), 'base64'));
      const merge = async () => { said.A.length = 0; await page.A.evaluate((f) => { window.__pick = [{ path: f, name: 'Copy.pdf' }]; }, copy); await cmd('A', 'mergeMarkups'); await until(() => said.A.length > 0); return said.A[0]; };
      check(/Added 1 markup/.test(await merge()), 'Merge markups adds it', said.A[0]);
      check(/Nothing new/.test(await merge()), 'merged again: nothing twice', said.A[0]);
      await page.A.evaluate(() => window.planmark.save());
      check(same(await saved(), ['h1', 'missed+picture']), 'and it\'s in the PDF with its picture', (await saved()).join(' '));
    });

    // ---- the host is gone in the middle of ending: the guest isn't left waiting ----
    await part('vanish', async () => {
      faults = [{ who: 'B', method: 'PUT', path: /\/pic-/, how: 'offline' }];
      await page.B.evaluate(() => { const t = window.setTimeout; window.setTimeout = (f, ms, ...a) => t(f, ms === 120000 ? 8000 : ms, ...a); }); // (two minutes, made shorter)
      await picture('B', 'p1');
      await until(() => has('A', 'p1'));
      await end();
      check(await until(() => covered('B')), 'the guest waits');
      await contexts.A.close(); contexts.A = null;
      check(await until(async () => !(await covered('B')), 12000), 'the host never comes back: the wait ends by itself');
      faults = [];
      await add('B', 'p2');
      check(await live('B') && await has('B', 'p2') === 1, 'and the guest carries on');
    });

    // ---- the host closes PlanMark in the middle, and carries on ----
    await part('carryon', async () => {
      await add('A', 'h1'); await until(() => both('h1'));
      await page.A.evaluate(() => window.planmark.save());
      await start('A', { fresh: false });
      await add('B', 'during');
      await open('A', PDF);
      check(await until(() => page.A.locator('#liveBar').isVisible()) && /Carry on hosting/.test(await text('A', '#lvBarJoin')), 'opening the PDF again offers to carry on');
      await page.A.click('#lvBarJoin');
      check(await until(() => live('A')) && await until(() => both('during')), 'the guest\'s change meanwhile is there, once');
      check(!/Alex/.test(await text('A', '#lvWho')), 'the host\'s own earlier visit isn\'t listed', await text('A', '#lvWho'));
      if (!(await page.B.locator('#ssLive').isVisible())) await cmd('B', 'liveSession');
      await until(() => page.B.evaluate(() => window.planmark.state.live.people.size > 1)); await wait(300);
      check(((await text('B', '#lvWho')).match(/Alex/g) || []).length === 1, 'the guest sees the host once, not as two people', await text('B', '#lvWho'));
      await add('A', 'h2'); await add('B', 'g2');
      check(await until(async () => (await both('h2')) && (await both('g2'))), 'changes go both ways');
      const t = Date.now();
      said.A.length = 0;
      await endsWell(['h1', 'during', 'h2', 'g2']);
      check(said.A.length === 1 && Date.now() - t < 40000, 'and the end doesn\'t wait for the host\'s own earlier visit', said.A.slice(1).join(' | '));
    });

    // ---- H-01: whether the end was written isn't known, the host stays, and is out of reach for long ----
    await part('outage', async () => {
      decline = /couldn't tell the others/;
      faults = [{ who: 'A', method: 'PUT', path: ROOTINFO, body: ENDING, how: 'lost', then: [{ who: 'A', how: 'offline' }] }];
      await end();
      check(await until(() => said.A.some((t) => decline.test(t)), 50000), 'the answer is lost: the host is asked, and stays');
      check(/Nobody has been told it ended/.test(said.A.at(-1)), 'and is promised only what holds', said.A.at(-1));
      await wait(9000);
      await later('B');
      await wait(10000);
      check(await live('A') && await live('B') && !said.B.some((t) => /ended/.test(t)), 'minutes later the guest is still in it', said.B[0]);
      faults = [];
      await add('B', 'b1'); await add('A', 'a1');
      check(await until(async () => (await both('a1')) && (await both('b1')), 20000), 'the host is back: changes go both ways');
      check(await until(async () => !(await begun())), 'and nothing says it\'s ending');
      // An older PlanMark's host: "ended" at once, its end line only once it's sure.
      await contexts.A.close(); contexts.A = null;
      const A = (await infos()).at(-1).hostClient;
      await leave('i.ended = true;');
      await wait(9000); await later('B'); await wait(9000);
      check(await live('B') && !said.B.length, 'an older host\'s, not confirmed: the guest stays', said.B[0]);
      check(await until(() => page.B.evaluate(() => /may have ended the live session/.test(document.querySelector('#liveSaidText').textContent))), 'and is told it may have ended');
      await leave('', [[A, 'Alex', { k: 'end', got: {} }]]);
      check(await until(async () => !(await live('B')), 45000), 'its end line comes: ended');
    });

    // ---- H-01: ended for good while offline, and PlanMark closed: it's told the next time it's opened ----
    await part('endlater', async () => {
      await add('B', 'b1'); await until(() => both('b1'));
      faults = [{ who: 'A', method: 'PUT', how: 'offline' }];
      await endNow();
      check(await until(async () => !(await live('A')), 50000) && said.A.some((t) => /couldn't tell the others/.test(t)), 'the host ends it anyway');
      check(await live('B') && !(await begun()), 'the guest can\'t know yet');
      await start('A', { fresh: false });
      faults = [];
      check(await until(ended, 25000), 'PlanMark opened again: it\'s written that it ended');
      check(await until(async () => !(await live('B')) && said.B.length > 0, 60000), 'and the guest is told', said.B[0]);
      await open('A', PDF);
      await wait(2000);
      check(!(await page.A.locator('#liveBar').isVisible()), 'the host isn\'t asked to carry on with it');
    });

    // ---- H-03: lines from the host before this one come in late ----
    await part('former', async () => {
      const A = await client('A');
      await contexts.A.close(); contexts.A = null;
      await leave(SAMHOSTS, [[A, 'Alex', { k: 'end', got: {} }]]);
      await wait(9000);
      check(await live('B') && !said.B.length, 'an earlier host\'s end doesn\'t end its successor\'s session', said.B[0]);
      await leave('', [[A, 'Alex', { k: 'here', closing: 'aaaa' }]]);
      await wait(5000);
      check(!(await covered('B')), 'nor does its "ending" stop the guest');
      // Someone else takes over, and says so before session.json does.
      const T = 'd1d1d1d1d1';
      await leave('', [[T, 'Tess', { k: 'join', host: true, gen: 3 }], [SAM, 'Sam', { k: 'end', got: {} }]]);
      await wait(9000);
      check(await live('B') && !said.B.length, 'the next host heard from first: the one before can\'t end it either', said.B[0]);
      await leave(`i.host = 'Tess'; i.hostClient = '${T}'; i.hostClients.push('${T}');`);
      check(await until(() => page.B.evaluate((T) => window.planmark.state.live?.info.hostClient === T, T)), 'then session.json says so');
      await wait(4000);
      check(await live('B') && !said.B.length, 'and the guest is in it still', said.B[0]);
      await leave('i.hostClients.length = 1; i.hostClient = i.hostClients[0]; i.host = "Alex";');
      await wait(9000);
      check(await page.B.evaluate((T) => window.planmark.state.live?.info.hostClient === T, T), 'an older session.json come back changes nothing');
      await leave(`i.hostClient = '${T}'; i.host = 'Tess'; i.hostClients.push('${SAM}', '${T}');`, [[T, 'Tess', { k: 'end', gen: 3, got: {} }]]);
      check(await until(async () => !(await live('B')), 45000), 'the host\'s own end does end it');
    });

    // ---- L-01: the host was ending it, and someone else hosts it now ----
    await part('newhost', async () => {
      const A = await client('A');
      await contexts.A.close(); contexts.A = null;
      faults = [{ who: 'B', method: 'PUT', how: 'offline' }]; // (so the guest can't answer)
      await add('B', 'b1');
      await leave('', [[A, 'Alex', { k: 'here', closing: 'aaaa' }]]);
      check(await until(() => covered('B')), 'the host is ending it: the guest waits');
      await leave(SAMHOSTS, [[SAM, 'Sam', { k: 'join', host: true, gen: 2 }]]);
      check(await until(async () => !(await covered('B')), 12000), 'someone else hosts it: the wait is over');
      check(await page.B.evaluate(() => { const L = window.planmark.state.live; return !L.closing && !L.pause && !L.pauseToken; }), 'and nothing is left of the earlier ending');
      await leave('', [[SAM, 'Sam', { k: 'here', closing: 'bbbb', gen: 2 }]]);
      check(await until(() => covered('B')), 'the new host\'s own ending is waited for');
    });

    // ---- M-01: the host's own picture, or change, never got to the others ----
    await part('unsentpic', async () => {
      faults = [{ who: 'A', method: 'PUT', path: /\/pic-/, how: 'offline' }];
      await picture('A', 'hp');
      check(await until(() => has('B', 'hp')), 'the markup is there, its picture isn\'t');
      await end();
      check(await until(() => said.B.length > 0, 60000), 'it ends');
      check(said.A.some((t) => /a picture couldn't be sent/.test(t) && /Your PDF is saved/.test(t)), 'the host is told the PDF is saved, but the picture wasn\'t sent', said.A.at(-1));
      check(!/everyone's too/.test(said.B[0]) && /doesn't have everything: a picture/.test(said.B[0]), 'the guest isn\'t told their copy has everything', said.B[0]);
      check(same(await saved(), ['hp+picture']), 'the saved PDF has it');
    });
    await part('unsentline', async () => {
      faults = [{ who: 'A', method: 'PUT', path: JOURNAL, how: 'offline' }];
      await add('A', 'h1');
      decline = /couldn't be sent to the session/;
      await endNow();
      check(await until(() => said.A.some((t) => decline.test(t)), 60000), 'a change not sent: the host is told', said.A.at(-1));
      await wait(1000);
      check(await live('A') && await live('B') && !(await ended()), 'Cancel: still on');
      decline = null;
      await endNow();
      check(await until(async () => !(await live('A')), 60000), 'OK: it ends');
      check(await until(() => said.B.length > 0, 60000) && !/everyone's too/.test(said.B[0]) && /doesn't have everything: some of the others' last changes/.test(said.B[0]), 'the guest is told their copy lacks some', said.B[0]);
    });

    // ---- M-02: someone takes over hosting while the host's own changes haven't been sent ----
    const takenOver = async () => {
      await add('A', 'd1'); await add('A', 'e1'); await add('A', 'f1');
      await until(async () => (await both('d1')) && (await both('e1')) && (await both('f1')));
      faults = [{ who: 'A', method: 'PUT', how: 'offline' }];
      await add('A', 'p1'); await picture('A', 'p2'); await edit('A', 'e1', '#00aa00'); await edit('A', 'f1', '#00aa00');
      await page.A.evaluate(() => { document.activeElement?.blur(); const S = window.planmark.state; S.sel = { id: 'd1' }; S.multi = null; });
      await page.A.keyboard.press('Delete');
      await wait(1500);
      await edit('B', 'f1', '#0000aa'); // (changed later by someone)
      await wait(1500);
      said.A.length = 0;
      await leave(SAMHOSTS, [[SAM, 'Sam', { k: 'join', host: true, gen: 2 }]]);
      check(await until(() => said.A.some((t) => /Sam took over/.test(t)), 20000), 'someone took over: the host is told');
      check(!/Your changes reached/.test(said.A[0]) && /5 of your changes and a picture haven't been sent yet/.test(said.A[0]), 'and what wasn\'t sent', said.A[0]);
      check(await has('A', 'p1') === 1 && await page.A.evaluate(() => window.planmark.state.dirty), 'it\'s still there, as an unsaved change');
    };
    const allThere = async () => {
      check(await until(async () => (await both('p1')) && (await both('p2')) && !(await has('B', 'd1')) && (await color('B', 'e1')) === '#00aa00', 25000), 'everything gets there, once, the deletion too');
      check(await until(() => page.B.evaluate(async () => !!(await import('/src/stamps.js')).getAsset('picp2')?.bytes?.length)), 'with the picture');
      await wait(3000);
      check(await color('A', 'f1') === '#0000aa' && await color('B', 'f1') === '#0000aa' && !(await has('A', 'd1')), 'and what someone changed later stays theirs', `${await color('A', 'f1')} ${await color('B', 'f1')}`);
    };
    await part('displaced', async () => {
      await takenOver();
      check(await until(() => page.A.locator('#liveBar').isVisible()) && await text('A', '#lvBarJoin') === 'Join', 'Join is offered');
      await page.A.click('#lvBarJoin'); await name('A', 'Alex');
      await until(() => live('A'));
      faults = [];
      await allThere();
    });
    await part('displacedback', async () => {
      await takenOver();
      await page.A.evaluate(() => window.planmark.save());
      await start('A', { fresh: false });
      faults = [];
      await leave('', [[SAM, 'Sam', { k: 'here' }]]);
      await open('A', PDF);
      check(await until(() => page.A.locator('#liveBar').isVisible()), 'PlanMark closed and opened again: Join is offered');
      await page.A.click('#lvBarJoin'); await name('A', 'Alex');
      check(await until(() => live('A')), 'back in it, as a guest');
      await allThere();
      const left = () => page.A.evaluate(() => localStorage.getItem('planmark.livePending'));
      check(await until(async () => (await left()) === '{}'), 'and nothing is left to send', await left());
    });

    // ---- changed outside the session, then back in from the invitation: with the PDF as it was at the start ----
    await part('invited', async () => {
      await leave('i.ended = true; i.committed = true;'); // (that session: over)
      await contexts.A.close(); contexts.A = null;
      await start('A'); await start('B');
      await open('A', PDF);
      await add('A', 'x1'); await add('A', 'x2');
      await page.A.evaluate(() => window.planmark.save()); // (in the PDF the session starts from)
      await cmd('A', 'liveSession'); await name('A', 'Alex');
      await until(() => live('A'));
      check(await join() && await until(() => has('B', 'x1')), 'a session on a PDF with markups');
      await edit('A', 'x1', '#0000aa'); await edit('A', 'x2', '#0000aa');
      await until(async () => await color('B', 'x1') === '#0000aa' && await color('B', 'x2') === '#0000aa');
      await cmd('B', 'liveSession'); await page.B.click('#lvLeave');
      await until(async () => !(await live('B')));
      await edit('B', 'x1', '#00aa00');
      const copy = path.join(WORK, 'Mine.pdf');
      await page.B.evaluate(async (f) => { window.planmark.state.fileHandle = { path: f }; window.planmark.state.fileStamp = null; await window.planmark.save(); }, copy);
      check(fs.existsSync(copy), 'the guest leaves, changes one more, and saves their copy');
      await start('B', { fresh: false });
      check(await join(), 'PlanMark closed, and back in from the invitation');
      const seen = async () => (await Promise.all(['A', 'B'].flatMap((k) => ['x1', 'x2'].map((id) => color(k, id))))).join(' ');
      check(await until(async () => await seen() === '#00aa00 #0000aa #00aa00 #0000aa'), 'both have the last change to each', await seen());
      await wait(4000);
      check(await seen() === '#00aa00 #0000aa #00aa00 #0000aa', 'and keep it', await seen());
    });

    // ---- the sheets of my own copy rearranged after leaving: nobody else's markups move, or go ----
    await part('sheets', async () => {
      await leave('i.ended = true; i.committed = true;'); // (that session: over)
      await contexts.A.close(); contexts.A = null;
      const { PDFDocument } = await import(path.join(ROOT, 'vendor/pdf-lib.esm.min.js'));
      const three = await PDFDocument.create();
      for (let i = 0; i < 3; i++) three.addPage([612, 792]).drawText(`Sheet ${i + 1}`, { x: 50, y: 50 });
      fs.writeFileSync(PDF, await three.save());
      await start('A'); await start('B');
      await open('A', PDF);
      await cmd('A', 'liveSession'); await name('A', 'Alex');
      await until(() => live('A'));
      const put = (k, id, page_) => page[k].evaluate(([id, p]) => window.planmark.addItemForTest({ id, type: 'rect', page: p, rect: [100, 100, 200, 200], color: '#ff0000', width: 1, opacity: 1 }), [id, page_]);
      const where = (k) => page[k].evaluate(() => window.planmark.state.items.map((x) => `${x.id}:${x.page}${x.color === '#ff0000' ? '' : '*'}`).sort().join(' '));
      for (const i of [0, 1, 2]) await put('A', `p${i}`, i);
      check(await join() && await until(() => has('B', 'p2')), 'a session on three sheets');
      await cmd('B', 'liveSession'); await page.B.click('#lvLeave');
      await until(async () => !(await live('B')));
      await edit('B', 'p1', '#00aa00');
      await page.B.evaluate(() => window.planmark.movePageForTest(0, 2)); await wait(1000);
      check(await where('B') === 'p0:2 p1:0* p2:1', 'the guest changes one, then moves the first sheet last in their copy', await where('B'));
      await page.B.evaluate(() => window.planmark.deletePagesForTest([1])); await wait(1000);
      check(await where('B') === 'p0:1 p1:0*', 'and deletes a sheet', await where('B'));
      await put('B', 'later', 0);
      const copy = path.join(WORK, 'Mine.pdf');
      await page.B.evaluate(async (f) => { window.planmark.state.fileHandle = { path: f }; window.planmark.state.fileStamp = null; await window.planmark.save(); }, copy);
      await wait(500);
      // The copy opened again, and changed again: still its own.
      await start('B', { fresh: false });
      await open('B', copy); await wait(500);
      await edit('B', 'p0', '#0000aa');
      await page.B.evaluate(() => window.planmark.save()); await wait(500);
      await start('B', { fresh: false });
      check(await join(), 'back in from the invitation');
      const right = 'p0:0 p1:1* p2:2';
      check(await until(async () => await where('A') === right && await where('B') === right), 'every markup is on its sheet, with the change made before', `${await where('A')} | ${await where('B')}`);
      await wait(4000);
      check(await where('A') === right && await where('B') === right, 'and stays there', `${await where('A')} | ${await where('B')}`);
      // The same without closing it: that copy can't go back in, the session's own PDF opens beside it.
      await cmd('B', 'liveSession'); await page.B.click('#lvLeave');
      await until(async () => !(await live('B')));
      await page.B.evaluate(() => window.planmark.movePageForTest(0, 2)); await wait(1000);
      check(await join(), 'back in with the rearranged copy still open');
      await wait(4000);
      check(await where('A') === right && await where('B') === right, 'every markup is still on its sheet', `${await where('A')} | ${await where('B')}`);
    });

    // ---- Microsoft asks one computer to slow down (429): everything waits, once, and it says so ----
    await part('slowdown', async () => {
      const no = { who: 'A', how: 429, after: 25 };
      faults = [no];
      await add('A', 'mine'); await picture('A', 'pic1');
      check(await until(() => no.hit > 0), 'the host is refused: too many requests');
      await wait(1000);
      const hit = no.hit;
      await add('A', 'mine2'); await add('B', 'theirs');
      check(await until(async () => /asked PlanMark to slow down.*tries again in about \d+ seconds/.test(await text('A', '#lvState')), 8000), 'the panel says why, and when it tries again', await text('A', '#lvState'));
      await wait(12000);
      check(no.hit === hit, 'nothing more is asked meanwhile', `${hit} then ${no.hit}`);
      // A save doesn't wait for it: it's asked.
      said.A.length = 0; decline = /Save without them/;
      await page.A.evaluate(() => { window.planmark.save(); });
      check(await until(() => said.A.some((t) => decline.test(t)), 15000) || no.hit > hit, 'a save asks rather than wait', said.A[0]);
      check(await until(() => no.hit > hit, 20000), 'after the wait it asks again');
      await wait(3000);
      check(no.hit === hit + 1, 'one request first, not all of them', `${hit} then ${no.hit}`);
      check(!/not heard from/.test(await text('A', '#lvWho')), 'and the other isn\'t said to have gone', await text('A', '#lvWho'));
      faults = [];
      check(await until(async () => (await both('mine')) && (await both('mine2')) && (await both('theirs')) && (await both('pic1')), 45000), 'let in again: everything arrives, once');
      check(await until(async () => !/slow down/.test(await text('A', '#lvState'))), 'and it\'s no longer said');
      await endsWell(['mine', 'mine2', 'theirs', 'pic1+picture']);
    });

    // ---- the same while the host is ending it: said, can be canceled, and it still ends whole ----
    await part('slowend', async () => {
      await add('A', 'h1'); await until(() => both('h1'));
      const no = { how: 429, after: 20 };
      faults = [no];
      await add('B', 'g1');
      await until(() => no.hit > 0);
      await end();
      check(await until(async () => /Microsoft asked PlanMark to slow down/.test(await text('A', '#busyText')), 15000), 'it says what it\'s waiting for', await text('A', '#busyText'));
      decline = /confirmed that all their changes/;
      await page.A.click('#busyCancel');
      check(await until(async () => !(await covered('A')), 2000), 'Cancel works at once');
      await wait(1000);
      check(await live('A') && await live('B') && !(await begun()), 'and the session is still on', said.A.at(-1));
      said.A.length = 0;
      await end();
      await wait(3000);
      faults = [];
      check(await until(async () => !(await live('A')) && !(await live('B')), 90000), 'left to wait, it ends for both');
      check(!said.A.some((t) => /hasn't confirmed|hasn't ended/.test(t)), 'with nothing to try again', said.A.join(' | '));
      check(/with your changes in it/.test(said.B[0]), 'the guest is told their changes are in', said.B[0]);
      check(same(await saved(), ['h1', 'g1']), 'and they are');
    });

    // ---- Cancel once everyone has answered, while a request is still going: it doesn't end ----
    await part('cancelend', async () => {
      await add('A', 'h1'); await add('B', 'g1');
      await until(async () => (await both('h1')) && (await both('g1')));
      giveUp = 26000;
      const before = fs.readFileSync(PDF);
      // (session.json is looked at right after the guest's answer is read, and that gets no answer)
      await page.A.evaluate(() => { const L = window.planmark.state.live; Object.defineProperty(L, 'infoAt', { get: () => (L.closed?.size ? 0 : Date.now()), set() {} }); });
      const hang = { who: 'A', method: 'GET', path: ROOTINFO, how: 'hang' };
      faults = [hang];
      said.A.length = 0;
      await end();
      check(await until(() => hang.hit > 0 && page.A.evaluate(() => window.planmark.state.live.closed?.size > 0)), 'the guest has answered, and a request is still going');
      await page.A.click('#busyCancel');
      await wait(1500);
      faults = [];
      await wait(6000);
      check(await live('A') && await live('B') && !(await begun()) && !(await endLines()), 'Cancel: the session is still on');
      check(before.equals(fs.readFileSync(PDF)), 'and nothing was saved');
      check(said.A.length === 1, 'nor anything more asked', said.A.slice(1).join(' | '));
      check(await until(async () => !(await covered('A')) && !(await covered('B'))), 'both carry on');
      await page.A.evaluate(() => { const L = window.planmark.state.live; delete L.infoAt; });
      await add('A', 'h2'); await add('B', 'g2');
      check(await until(async () => (await both('h2')) && (await both('g2'))), 'changes go both ways');
      await endsWell(['h1', 'g1', 'h2', 'g2']);
    });

    // ---- the PDF is saved, then Microsoft asks for ten minutes: before "ending" is written (1), or after (2) ----
    for (const [p, first] of [['slowfinish1', { how: 429, after: 600 }], ['slowfinish2', {}]]) {
      await part(p, async () => {
        await add('A', 'h1'); await add('B', 'g1');
        await until(async () => (await both('h1')) && (await both('g1')));
        const no = { who: 'A', how: 429, after: 600 };
        const start1 = { who: 'A', method: 'PUT', path: ROOTINFO, body: ENDING, ...first, then: [no] };
        faults = [start1];
        said.A.length = 0;
        await end();
        check(await until(() => start1.hit > 0, 40000), 'the PDF is saved, and it\'s about to end');
        const t = Date.now();
        check(await until(async () => !(await live('A')) && !(await covered('A')), 60000), 'the host isn\'t held up', `${Math.round((Date.now() - t) / 1000)} s`);
        check(said.A.some((x) => /couldn't tell the others/.test(x)) === (p === 'slowfinish1'), 'asked first, if the others can\'t be told', said.A.at(-1));
        check(/told as soon as/.test(await text('A', '#hint')), 'and it\'s said they\'re told later', await text('A', '#hint'));
        const other = path.join(WORK, 'Other.pdf');
        fs.copyFileSync(path.join(ROOT, 'samples/sample-plan.pdf'), other);
        await open('A', other);
        check(await page.A.evaluate(() => window.planmark.state.fileName) === 'Other.pdf', 'another PDF can be opened');
        const hits = no.hit || 0;
        await wait(12000);
        check((no.hit || 0) === hits && hits <= 2, 'nothing more is asked of Microsoft meanwhile', `${hits} then ${no.hit || 0}`);
        check(await live('B') && !(await ended()), 'the guest is still in it');
        check(same(await saved(), ['g1', 'h1']), 'the PDF has everyone\'s changes');
        // The ten minutes over, with PlanMark open all along (1), or closed and opened again (2).
        faults = [];
        if (p === 'slowfinish1') await later('A', 601000); else await start('A', { fresh: false });
        check(await until(ended, 70000), 'then it\'s written that it ended');
        check(await until(async () => !(await live('B')) && said.B.length > 0, 45000) && /with your changes in it/.test(said.B[0]), 'and the guest is told their changes are in', said.B[0]);
      });
    }

    // ---- M-02: a guest leaves with changes unsent, and Microsoft has asked for fifteen minutes ----
    await part('leftlong', async () => {
      const no = { who: 'B', how: 429, after: 900 };
      faults = [no];
      await add('B', 'late1'); await picture('B', 'pic1');
      await until(() => no.hit > 0);
      await cmd('B', 'liveSession'); await page.B.click('#lvLeave');
      check(await until(async () => !(await live('B')), 45000), 'the guest leaves');
      check(/still waiting to be written.*about 15 minutes/.test(await text('B', '#hint')), 'and is told how long it takes', await text('B', '#hint'));
      said.B.length = 0;
      await later('B', 660000); await wait(12000);
      check(!said.B.length, 'eleven minutes on: not given up on', said.B[0]);
      faults = [];
      await later('B', 245000);
      check(await until(async () => (await has('A', 'late1')) === 1 && (await has('A', 'pic1')) === 1, 30000), 'fifteen minutes on: it all gets there, once');
      check(!said.B.length, 'with nothing said to be lost', said.B[0]);
    });
    // ---- the same with no internet: given up on after ten minutes of trying, not for a computer asleep ----
    await part('gaveup', async () => {
      faults = [{ who: 'B', how: 'offline' }];
      await add('B', 'late1');
      await cmd('B', 'liveSession'); await page.B.click('#lvLeave');
      await until(async () => !(await live('B')), 45000);
      said.B.length = 0;
      await later('B', 3600000); await wait(6000);
      check(!said.B.length, 'an hour asleep doesn\'t count as trying', said.B[0]);
      for (let k = 0; k < 14 && !said.B.length; k++) { await later('B', 60000); await wait(5200); }
      check(/couldn't be written to the shared folder in ten minutes/.test(said.B[0]), 'ten minutes of trying: it\'s said', said.B[0]);
    });
    // ---- M-03: asked to wait, and then the internet drops: once the wait is over, trying counts again ----
    await part('gaveupslow', async () => {
      const no = { who: 'B', how: 429, after: 240 };
      faults = [no];
      await add('B', 'late1');
      await until(() => no.hit > 0);
      await cmd('B', 'liveSession'); await page.B.click('#lvLeave');
      await until(async () => !(await live('B')), 45000);
      faults = [{ who: 'B', how: 'offline' }];
      said.B.length = 0;
      let n = 0;
      for (; n < 18 && !said.B.length; n++) { await later('B', 60000); await wait(5200); }
      check(/couldn't be written to the shared folder in ten minutes/.test(said.B[0]), 'it\'s said the changes didn\'t get there', said.B[0]);
      check(n >= 11, 'and the wait itself didn\'t count', `${n} minutes`);
    });
    // ---- the host's ending is refused, and someone else takes over hosting before it's sent again ----
    for (const [p, body] of [['lateend1', /"ending": \{/], ['lateend2', /"committed": true/]]) {
      await part(p, async () => {
        await add('A', 'h1'); await until(() => both('h1'));
        const no = { who: 'A', method: 'PUT', path: ROOTINFO, body, how: 429, after: 3 };
        faults = [no];
        await end();
        check(await until(() => no.hit > 0, 40000), 'the host\'s ending is refused');
        await leave(SAMHOSTS);
        faults = [];
        await wait(9000);
        const now = (await infos()).find((i) => i.hostClient === SAM);
        check(!!now && !now.ended, 'someone else\'s hosting isn\'t written over', JSON.stringify((await infos()).map((i) => [i.host, !!i.ending, !!i.ended])));
        check(await until(() => said.A.some((t) => /took over hosting/.test(t)), 20000), 'and the host is told', said.A.at(-1));
      });
    }

    // ---- the session's name or end date changed, and OneDrive slow with that write ----
    const rename = async (to) => { await page.A.click('#ssEndsPill'); await page.A.fill('#ssCalled', to); await page.A.click('#ssFormOk'); };
    // (the one everyone reads, not its copy in the session's own folder)
    const main = () => drive.evaluate(() => { const all = [...window.fg.items.values()]; return JSON.parse(new TextDecoder().decode(all.find((x) => x.name === 'session.json' && all.some((y) => y.parent === x.parent && y.name === 'drawing.pdf')).bytes)); });
    const slowEdit = (to) => ({ who: 'A', method: 'PUT', path: ROOTINFO, body: new RegExp(`"name": "${to}"`), how: 'hang' });
    await part('editend', async () => {
      giveUp = 26000;
      await add('A', 'h1'); await add('B', 'g1'); await until(async () => (await both('h1')) && (await both('g1')));
      const slow = slowEdit('Renamed');
      faults = [slow];
      await rename('Renamed');
      check(await until(() => slow.hit > 0), 'the new name is on its way, and slow');
      await end();
      const early = await until(ended, 12000);
      check(!early, 'finishing waits for it');
      faults = [];
      check(await until(async () => !(await live('A')) && !(await live('B')), 60000), 'then it ends for both', said.A.join(' | '));
      await wait(6000);
      const now = await main();
      check(now.ended && now.committed && now.name === 'Renamed', 'and stays ended, with the new name', JSON.stringify([now.name, now.ended, now.committed]));
      check(same(await saved(), ['h1', 'g1']), 'the saved PDF has both markups');
    });
    await part('editleave', async () => {
      giveUp = 26000;
      const first = (await main()).hostClient;
      const slow = slowEdit('Renamed');
      faults = [slow];
      await rename('Renamed');
      await until(() => slow.hit > 0);
      await rename('Renamed twice'); // (a second one, right behind it)
      await page.A.click('#lvLeave');
      check(await until(async () => !(await live('A'))), 'the host leaves with a new name still on its way');
      await page.A.click('#ssHome [data-s="enter"]');
      await wait(4000);
      check((await main()).hostClient === first, 'going back in waits for both');
      faults = [];
      check(await until(() => live('A')), 'then the host is back in', said.A.join(' | '));
      await wait(500);
      const now = await main();
      check(now.hostClients.length === 2 && now.hostClient !== first && now.name === 'Renamed twice', 'as its host, with the last name given', JSON.stringify([now.name, now.hostClients]));
      await add('A', 'h2'); await add('B', 'g2');
      check(await until(async () => (await both('h2')) && (await both('g2'))), 'changes go both ways');
      await endsWell(['h2', 'g2']);
    });
    await part('editlost', async () => {
      faults = [{ ...slowEdit('Renamed'), how: 'lost', then: [] }];
      await rename('Renamed');
      check(await until(async () => await text('A', '#ssTitle') === 'Renamed') && !said.A.length, 'written, the answer lost: it counts', said.A.join(' | '));
      const unsure = () => page.A.evaluate(() => Object.values(JSON.parse(localStorage.getItem('planmark.liveHosting'))).some((r) => r.unsure));
      check(await unsure(), 'but that one got no answer is remembered (another of the same can have done it)');
      faults = [{ ...slowEdit('Other'), how: 'offline' }];
      await rename('Other');
      check(await until(() => said.A.some((t) => /session is as it was/.test(t))) && await text('A', '#ssTitle') === 'Renamed', 'not written: said, and as it was');
      faults = [];
      await leave('i.name = "Other"'); // (that one comes through after all)
      check(await until(async () => (await infos()).every((x) => x.name === 'Renamed'), 20000), 'coming through late, it\'s put right');
      // The same again: nothing is written.
      const no = slowEdit('Renamed');
      faults = [no];
      said.A.length = 0;
      await rename('Renamed');
      await wait(3000);
      check(!no.hit && !said.A.length, 'changed to what it is already: nothing is written', said.A.join(' | '));
      faults = [];
      await endsWell([]);
    });
    await part('edittwice', async () => {
      const look = { who: 'A', method: 'GET', path: ROOTINFO, how: 'late', times: 1 };
      faults = [{ ...slowEdit('Renamed'), how: 'lost', then: [look] }];
      await rename('Renamed');
      check(await until(() => look.hit > 0), 'the answer is lost, and looking whether it got there is slow');
      await page.A.click('#ssEndsPill'); await page.A.fill('#ssCalled', 'Second'); await page.A.click('#ssEndChips [data-days=""]'); await page.A.click('#ssFormOk');
      await wait(3000); // (time for the second to be written, were it not to wait)
      faults = [];
      check(await until(async () => (await infos()).every((x) => x.name === 'Second' && !x.ends)), 'a second change goes in after it');
      await wait(17000); // (two more looks by the host)
      check((await infos()).every((x) => x.name === 'Second' && !x.ends) && await text('A', '#ssTitle') === 'Second' && await text('B', '#ssTitle') === 'Second', 'and stays, for both', JSON.stringify((await infos()).map((x) => [x.name, x.ends])));
      await endsWell([]);
      check((await main()).name === 'Second', 'also once it has ended');
    });
    await part('editafter', async () => {
      const first = await main();
      faults = [slowEdit('Renamed')];
      await rename('Renamed');
      check(await until(() => said.A.some((t) => /session is as it was/.test(t)), 30000), 'a new name gets no answer: said');
      faults = [];
      await page.A.click('#lvLeave'); await until(async () => !(await live('A')));
      await page.A.click('#ssHome [data-s="enter"]');
      check(await until(() => live('A')), 'the host leaves and comes back');
      await add('A', 'h1'); await until(() => both('h1'));
      await endsWell(['h1']);
      await wait(25000);
      // Only now that write comes through: as it was before, open, and with the host's earlier visit.
      const stale = async () => { await leave(`for (const k of Object.keys(i)) delete i[k]; Object.assign(i, ${JSON.stringify({ ...first, name: 'Renamed' })})`); check(!(await main()).ended, 'that write comes through long after the end'); };
      await stale();
      const tries = async (words, what) => {
        said.B.length = 0;
        await cmd('B', 'liveJoinLink');
        await page.B.click('#lvjList [data-i="0"]', { timeout: 15000 });
        await name('B', 'Riley');
        check(await until(() => said.B.some((t) => words.test(t))) && !(await live('B')), what, said.B.at(-1));
      };
      await tries(/has ended/, 'nobody gets into it');
      faults = [{ who: 'B', method: 'GET', path: /\.jsonl:/, how: 403 }];
      await tries(/has ended/, 'nor when the journals can\'t be read');
      faults = [{ who: 'B', method: 'GET', path: new RegExp(first.id), how: 403 }];
      await tries(/couldn't read all of Alex's live session/, 'nor when nothing in its folder can: try again later');
      faults = [{ who: 'B', method: 'GET', path: new RegExp(first.id), how: 404 }];
      await tries(/couldn't read all of Alex's live session/, 'nor when its folder isn\'t there');
      faults = [];
      await start('A', { fresh: false });
      check(await until(async () => (await main()).ended, 20000), 'the host\'s PlanMark ends it again');
      const now = await main();
      check(now.committed && now.hostClients.length === 2 && now.hostClient !== first.hostClient && !said.A.length, 'with its last host, and without a word', JSON.stringify([now.hostClients, said.A]));
    });

    // ---- the session's folder can't be found, though session.json says it's on ----
    // ---- a guest's changes that never got there, found out after the host finished ----
    const sessionsPanel = async (k) => { await cmd(k, 'panel:projects'); if (!(await page[k].locator('#ssHome').isVisible())) await cmd(k, 'panel:projects'); };
    await part('leftcloud', async () => {
      faults = [{ who: 'B', method: 'PUT', path: JOURNAL, how: 'offline' }];
      await add('B', 'g1'); await add('B', 'g2');
      await wait(1000);
      await page.B.goto('about:blank'); // (PlanMark closed)
      await endNow();
      check(await until(async () => !(await live('A')) && await ended(), 60000), 'the host finishes it without them');
      faults = [];
      await start('B', { fresh: false });
      await sessionsPanel('B');
      check(await until(async () => /2 of your changes didn't get there in time/.test(await text('B', '#ssHome'))), 'the guest\'s Sessions panel says what\'s missing', await text('B', '#ssHome'));
      await open('B', PDF);
      await page.B.click('#ssHome [data-s="left"]');
      check(await until(() => page.B.locator('#liveLeft').isVisible()) && /finished .* before 2 of your changes got there/.test(await text('B', '#lvLeftText')), 'asked for, they\'re offered in the PDF that\'s open', await text('B', '#lvLeftText'));
      await page.B.click('#lvLeftAdd');
      check(await has('B', 'g1') === 1 && await has('B', 'g2') === 1, 'and put in');
      await cmd('B', 'save');
      await until(() => page.B.evaluate(() => !window.planmark.state.dirty));
      check(same(await saved(), ['g1', 'g2']) && !/didn't get there/.test(await text('B', '#ssHome')), 'saved, and no longer kept', await text('B', '#ssHome'));
    });
    await part('lefttry', async () => {
      faults = [{ who: 'B', method: 'PUT', path: JOURNAL, how: 'offline' }];
      await add('B', 'g1');
      await wait(1000);
      await page.B.goto('about:blank');
      await endNow();
      check(await until(async () => !(await live('A')) && await ended(), 60000), 'the host finishes it without them');
      faults = [{ who: 'B', method: 'GET', path: JOURNAL, how: 503 }];
      await start('B', { fresh: false });
      await sessionsPanel('B');
      check(await until(async () => /Can't tell yet whether everything of yours got there/.test(await text('B', '#ssHome')), 60000), 'the record can\'t be read: said', await text('B', '#ssHome'));
      faults = [];
      await page.B.click('#ssHome [data-s="again"]');
      check(await until(async () => /One of your changes didn't get there in time/.test(await text('B', '#ssHome'))), 'looked at again: it\'s found', await text('B', '#ssHome'));
      await open('B', PDF);
      await page.B.click('#ssHome [data-s="left"]');
      await until(() => page.B.locator('#liveLeft').isVisible());
      await page.B.click('#lvLeftAdd');
      check(await has('B', 'g1') === 1, 'and can be put in');
    });
    await part('leftpic', async () => { // (the change got there, its picture never did)
      faults = [{ who: 'B', method: 'PUT', path: /\/pic-/, how: 'offline' }];
      await picture('B', 'gp');
      check(await until(() => has('A', 'gp')), 'the host has the markup, not its picture');
      await page.B.goto('about:blank');
      await endNow();
      check(await until(async () => !(await live('A')) && await ended(), 60000), 'the host finishes it');
      faults = [];
      await start('B', { fresh: false });
      await open('B', PDF);
      await sessionsPanel('B');
      await wait(2000);
      // A copy of my own, saved with the picture before: having it there doesn't count as the host's PDF having it.
      const mine = path.join(WORK, 'My copy.pdf');
      await picture('B', 'gp2'); await page.B.evaluate(async () => {
        const S = await import('/src/stamps.js'); const pdf = window.planmark.state;
        S.addAsset({ ...S.getAsset('picgp2'), id: 'picgp' });
        pdf.items = pdf.items.filter((x) => x.id !== 'gp2'); window.planmark.addItemForTest({ ...pdf.items.find((x) => x.id === 'gp'), id: 'spare' }); window.planmark.deleteItemForTest('spare');
      });
      fs.copyFileSync(PDF, mine);
      // (with its version, as when it's opened from there: a save over one that isn't known asks first)
      await page.B.evaluate(async (p) => {
        const { result } = await (await fetch('/__host', { method: 'POST', body: JSON.stringify({ cmd: 'fileInfo', path: p }) })).json();
        Object.assign(window.planmark.state, { fileHandle: { path: p }, fileStamp: result });
      }, mine);
      await cmd('B', 'save'); await until(() => page.B.evaluate(() => !window.planmark.state.dirty));
      await start('B', { fresh: false });
      await open('B', mine); await sessionsPanel('B');
      await until(async () => /didn't get there/.test(await text('B', '#ssHome')));
      decline = /has those changes already/;
      await page.B.click('#ssHome [data-s="left"]');
      check(await until(() => said.B.some((t) => decline.test(t))), 'my own copy has the picture: asked whether to stop keeping it', said.B.join(' | '));
      decline = null;
      await start('B', { fresh: false });
      await open('B', PDF); await sessionsPanel('B');
      await wait(2000);
      check(/A picture of yours didn't get there in time\./.test(await text('B', '#ssHome')), 'the guest\'s panel says a picture is missing', await text('B', '#ssHome'));
      await page.B.click('#ssHome [data-s="left"]');
      check(await until(() => page.B.locator('#liveLeft').isVisible()) && /before a picture of yours got there/.test(await text('B', '#lvLeftText')) && /put it in again/.test(await text('B', '#lvLeftText')) && !(await page.B.locator('#lvLeftAdd').isVisible()), 'and that it has to be put in again', await text('B', '#lvLeftText'));
      await page.B.click('#lvLeftOut');
      check(!/didn't get there/.test(await text('B', '#ssHome')), 'until it\'s left out');
    });
    await part('nofolder', async () => {
      const { id } = await main();
      await page.B.click('#lvLeave'); await until(async () => !(await live('B')));
      await wait(1000);
      await add('B', 'kept');
      seen.length = 0; said.B.length = 0;
      faults = [{ who: 'B', path: new RegExp(id), how: 404 }];
      const enter = async () => { await cmd('B', 'liveJoinLink'); await page.B.click('#lvjList [data-i="0"]', { timeout: 15000 }); await name('B', 'Riley'); };
      await enter();
      check(await until(() => said.B.some((t) => /couldn't read all of Alex's live session/.test(t)), 30000) && !(await live('B')), 'a guest isn\'t let in, and told to try again', said.B.join(' | '));
      check(!seen.some(([who, m, p]) => who === 'B' && m === 'PUT' && p.includes(id)) && await has('B', 'kept') === 1, 'nothing is sent, and their change is still in their PDF');
      faults = []; said.B.length = 0;
      await enter();
      check(await until(() => live('B')) && await until(() => both('kept')), 'there again: they get in, and it\'s sent', said.B.join(' | '));
      await page.B.click('#lvLeave'); await until(async () => !(await live('B')));
      // Only the copy is missing (one that was never written, say): the host's journal is enough.
      faults = [{ who: 'B', method: 'GET', path: new RegExp(`${id}/session`), how: 404 }];
      await enter();
      check(await until(() => live('B')), 'with only session.json\'s copy missing they get in too', said.B.join(' | '));
      faults = [];
      await endsWell(['kept']);
    });

    // ---- another document in front while it's ending: the guest's, and the host's ----
    await part('switch', async () => {
      const other = path.join(WORK, 'Other.pdf');
      fs.copyFileSync(path.join(ROOT, 'samples/sample-plan.pdf'), other);
      const front = (k) => page[k].evaluate(() => window.planmark.state.fileName);
      await open('B', other);
      await add('B', 'mine');
      check(await front('B') === 'Other.pdf', 'the guest has another PDF in front');
      await add('A', 'h1'); await wait(4000);
      check(!(await has('B', 'h1')) && !(await has('A', 'mine')), 'nothing crosses into, or out of, the other PDF');
      await open('A', other);
      await page.A.locator('#tabbar .tab', { hasText: 'Plan.pdf' }).click();
      check(await until(async () => await front('A') === 'Plan.pdf' && await live('A')), 'the host is back on the session\'s PDF');
      faults = [{ who: 'B', method: 'PUT', how: 'offline' }];
      await end();
      await until(() => covered('A'));
      await open('A', other);
      check(await until(() => said.A.some((t) => /Another document came to the front/.test(t)), 10000), 'the host goes to another PDF while it waits: it doesn\'t end', said.A.at(-1));
      check(!(await ended()), 'nothing says it ended');
    });

    // ---- the save before it starts ends as a copy (the file had changed on disk): nothing is started ----
    if (!PART || PART === 'savedcopy') {
      await begin(); await end();
      await until(async () => !(await live('A')) && !(await live('B')), 60000);
      await start('A'); await open('A', PDF);
      await add('A', 'mine');
      const was = fs.readFileSync(PDF);
      fs.writeFileSync(PDF, was); fs.utimesSync(PDF, new Date(), new Date(Date.now() + 60000));
      const copy = path.join(WORK, 'My copy.pdf');
      await page.A.route('**/__host', async (route) => {
        const m = JSON.parse(route.request().postData() || '{}');
        if (m.cmd === 'save' && !m.path) await route.continue({ postData: JSON.stringify({ ...m, path: copy }) }); else await route.continue();
      });
      const before = (await infos()).length;
      await cmd('A', 'liveSession'); await name('A', 'Alex');
      await page.A.click('#conflictDlg button[value=copy]');
      check(await until(() => said.A.some((t) => /wasn't started/.test(t))), 'saved as a copy: the session isn\'t started, and it says so', said.A.join(' | '));
      check(fs.existsSync(copy) && (await infos()).length === before && !(await live('A')) && fs.readFileSync(PDF).equals(was), 'the copy is there, and nothing went to OneDrive');
    }
  } catch (err) { console.log('FAIL', err); failed++; } finally {
    await b.close();
    fs.rmSync(WORK, { recursive: true, force: true });
  }
  console.log(failed ? `${failed} failed` : 'all ok');
  process.exit(failed ? 1 : 0);
})();
