// Live sessions through OneDrive (Microsoft Graph), when the network or OneDrive misbehaves. PlanMark's
// own request code runs, against a OneDrive in memory (fakegraph.js) that can be told to leave a
// request without an answer, refuse it, or do it and lose the answer. Two browsers stand in for two
// computers. Real computers, sign-ins and networks are tried by hand.
// Run with `python3 serve.py` going, then: node tests/ui-live-onedrive.js. Exits 1 on a failure.
// (one part alone, so parts can run side by side: node tests/ui-live-onedrive.js changes | hosthung | guesthung | offline | lost | force | vanish | carryon | switch)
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
  // up or it's put right), 'offline', a status, or 'lost' (done, but its answer never comes). then: what goes wrong from there on.
  let faults = [];
  const seen = []; // [who, method, path]
  const offline = () => { throw new Error("Couldn't reach Microsoft: The Internet connection appears to be offline."); };
  let giveUp = 6000; // (the app's own limit, 30 s for a session's files, made shorter here)
  const handle = async (who, m) => {
    seen.push([who, m.method, m.path]);
    const f = faults.find((x) => (!x.who || x.who === who) && (!x.method || x.method === m.method) && (!x.path || x.path.test(m.path)) && (!x.body || x.body.test(Buffer.from(m.body || '', 'base64').toString())));
    if (f) {
      f.hit = (f.hit || 0) + 1;
      if (f.how === 'offline') offline();
      if (typeof f.how === 'number') return { status: f.how, body: Buffer.from(JSON.stringify({ error: { code: 'x', message: 'Refused.' } })).toString('base64') };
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
    if (f?.then) faults = f.then;
    if (f?.how === 'lost') throw new Error("Couldn't reach Microsoft: The network connection was lost.");
    return r;
  };
  const fileOf = (name) => drive.evaluate((name) => [...window.fg.items.values()].filter((x) => x.name === name).map((x) => new TextDecoder().decode(x.bytes)), name);
  const infos = async () => (await fileOf('session.json')).map((t) => JSON.parse(t));
  const ended = async () => (await infos()).some((x) => x.ended);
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
  const name = async (k, v) => { await page[k].fill('#lvName', v); await page[k].click('#liveStartDlg button[value=ok]'); };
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
  const end = async () => { if (!(await page.A.locator('#liveDlg').isVisible())) await cmd('A', 'liveSession'); await page.A.click('#lvLeave'); };
  const join = async () => {
    await cmd('B', 'liveJoinLink');
    await page.B.click('#lvjList [data-i="0"]', { timeout: 15000 });
    await name('B', 'Riley');
    return until(() => live('B'));
  };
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
      const ending = { who: 'A', method: 'PUT', path: ROOTINFO, body: /"ended": true/ };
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
      check(await ended(), 'though OneDrive has it as ended');
      check(await live('B') && !said.B.length, 'the guest reads that it ended, but not from the host: it waits', said.B[0]);
      faults = [];
      check(await until(async () => !(await ended())), 'the host stays: put back');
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
      await add('A', 'h2'); await add('B', 'g2');
      check(await until(async () => (await both('h2')) && (await both('g2'))), 'changes go both ways');
      const t = Date.now();
      said.A.length = 0;
      await endsWell(['h1', 'during', 'h2', 'g2']);
      check(said.A.length === 1 && Date.now() - t < 40000, 'and the end doesn\'t wait for the host\'s own earlier visit', said.A.slice(1).join(' | '));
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
  } catch (err) { console.log('FAIL', err); failed++; } finally {
    await b.close();
    fs.rmSync(WORK, { recursive: true, force: true });
  }
  console.log(failed ? `${failed} failed` : 'all ok');
  process.exit(failed ? 1 : 0);
})();
