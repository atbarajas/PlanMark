// The Sessions panel (owner, 2027-01-01): a session people come and go in until a date, with a record of what
// everyone did, in a side panel that's easy to get back. Three browsers stand in for three people, two folders
// for two computers' copies of the shared one, and a small copier for OneDrive.
// Run with `python3 serve.py` going, then: node tests/ui-sessions-panel.js [panel | away | replace | past | saveas | hostcopy | been | late | unsent | lateask | replaced | undone | since | stagger | latepic | sheets | writing | savingpic]
// (one part alone, so they can run side by side). SHOT=<folder> also keeps pictures. Exits 1 on a failure.
const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');

const URL = 'http://127.0.0.1:8765/index.html';
const ROOT = path.resolve(__dirname, '..');
const WORK = path.join(ROOT, 'tests/tmp', `sessions-${process.pid}`); // (inside the folder serve.py works in)
const PART = process.argv[2] || '';
const DIR = { A: path.join(WORK, 'A'), B: path.join(WORK, 'B') };
DIR.C = DIR.B;
const INFO = 'Plan.pdf.planmark-session/session.json';
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 15000) => { for (const t = Date.now(); Date.now() - t < ms; await wait(200)) if (await fn()) return true; return false; };
let failed = 0;
const check = (ok, name, info) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${!ok && info != null ? ` (${info})` : ''}`); if (!ok) failed++; };

const walk = (d) => (fs.existsSync(d) ? fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)])) : []);
function sync() { // the newer file wins, both ways
  for (const [from, to] of [['A', 'B'], ['B', 'A']]) for (const f of walk(DIR[from])) {
    if (/(tmp|saving)$/.test(f)) continue;
    const g = path.join(DIR[to], path.relative(DIR[from], f));
    try {
      const s = fs.statSync(f);
      if (fs.existsSync(g) && s.mtimeMs <= fs.statSync(g).mtimeMs + 1) continue;
      fs.mkdirSync(path.dirname(g), { recursive: true });
      fs.copyFileSync(f, g);
      fs.utimesSync(g, s.atime, s.mtime);
    } catch { /* being written: next time */ }
  }
}

(async () => {
  const b = await chromium.launch();
  const page = {};
  const said = {};
  let decline = null; // a question to answer Cancel to
  const copyTo = {}; // (on: see start)
  const start = async (k, storageState) => {
    await page[k]?.context().close();
    const c = await b.newContext({ viewport: { width: 1400, height: 900 }, ...(process.env.SHOT ? { deviceScaleFactor: 2 } : {}), ...(storageState ? { storageState } : {}) });
    const p = page[k] = await c.newPage();
    said[k] = [];
    p.on('pageerror', (e) => check(false, `no page errors (${k})`, e.message));
    p.on('dialog', async (d) => { said[k].push(d.message()); if (decline?.test(d.message())) await d.dismiss(); else await d.accept(); });
    // (the app, signed out, for what a browser doesn't do: a Save window, which picks copyTo's file)
    await c.exposeFunction('__copyTo', () => copyTo[k]);
    if (copyTo.on) await c.addInitScript(() => {
      window.webkit = { messageHandlers: { host: { postMessage: async (m) => {
        if (m.cmd === 'msStatus') return { signedIn: false };
        if (m.cmd === 'recents' || m.cmd === 'recoveryList') return [];
        if (!['fileToken', 'save', 'fileInfo', 'saveFile', 'sessionIO'].includes(m.cmd)) return undefined;
        const r = await (await fetch('/__host', { method: 'POST', body: JSON.stringify(m.cmd === 'save' && !m.path ? { ...m, path: await window.__copyTo() } : m) })).json();
        if (r.error) throw new Error(r.error);
        return r.result;
      } } } };
    });
    await p.goto(URL);
    await p.waitForFunction(() => window.planmark && window.planmarkHost);
    await wait(500);
    if (await p.locator('button[value=later]').isVisible()) await p.click('button[value=later]');
    await p.evaluate(async ([url, full]) => { await window.planmark.openBytes(new Uint8Array(await (await fetch(url, { cache: 'no-store' })).arrayBuffer()), 'Plan.pdf', { path: full }); }, [`/${path.relative(ROOT, DIR[k])}/Plan.pdf`, path.join(DIR[k], 'Plan.pdf')]);
    await wait(500);
  };
  const cmd = (k, c) => page[k].evaluate((c) => { window.planmarkHost.command(c); }, c);
  const live = (k) => page[k].evaluate(() => !!window.planmark.state.live);
  const has = (k, id) => page[k].evaluate((id) => window.planmark.state.items.some((x) => x.id === id), id);
  const text = (k, sel) => page[k].locator(sel).innerText();
  const add = (k, id, more = {}) => page[k].evaluate(([id, more]) => window.planmark.addItemForTest({ id, type: 'rect', page: 0, rect: [100, 100, 200, 200], color: '#ff0000', width: 1, opacity: 1, created: new Date().toISOString(), ...more }), [id, more]);
  const info = (k = 'A') => JSON.parse(fs.readFileSync(path.join(DIR[k], INFO), 'utf8'));
  const begin = async (name = '60% review') => {
    await cmd('A', 'liveSession');
    await page.A.fill('#ssCalled', name);
    await page.A.fill('#ssYou', 'Alex');
    await page.A.click('#ssEndChips [data-days="7"]');
    await page.A.click('#ssFormOk');
    check(await until(() => live('A')), 'the session starts from the form in the panel', said.A.join(' | '));
    check(info().name === name, 'with the name typed', info().name);
    await until(() => fs.existsSync(path.join(DIR.B, INFO)));
  };
  const join = async (k, name) => {
    await cmd(k, 'panel:projects');
    if (!(await page[k].locator('#ssHome').isVisible())) await cmd(k, 'panel:projects');
    await page[k].click('#ssRefresh');
    await page[k].click('#ssHome [data-s="enter"]');
    await page[k].fill('#lvName', name);
    await page[k].click('#liveStartDlg button[value=ok]');
    return until(() => live(k));
  };
  const saveAs = async (k, file) => {
    copyTo[k] = file;
    await cmd(k, 'saveAs');
    await page[k].selectOption('#saFormat', 'pdf');
    await page[k].click('#saOk');
    await until(() => fs.existsSync(file)); await wait(600);
  };
  const shot = async (k, name) => { if (process.env.SHOT) await page[k].screenshot({ path: path.join(process.env.SHOT, `${name}.png`) }); };
  const fresh = async (...who) => {
    fs.rmSync(WORK, { recursive: true, force: true });
    for (const d of Object.values(DIR)) { fs.mkdirSync(d, { recursive: true }); fs.copyFileSync(path.join(ROOT, 'samples/sample-plan.pdf'), path.join(d, 'Plan.pdf')); }
    await Promise.all(who.map((k) => start(k)));
  };
  let held = false; // (OneDrive isn't syncing)
  const syncing = setInterval(() => { if (!held) sync(); }, 250);
  const bar = (k) => page[k].locator('#liveLeft');
  const barSays = (k, re, ms) => until(async () => (await bar(k).isVisible()) && re.test(await text(k, '#lvLeftText')), ms);
  const change = (k, id, more) => page[k].evaluate(([id, more]) => { const S = window.planmark.state; const it = S.items.find((x) => x.id === id); S.items.splice(S.items.indexOf(it), 1); window.planmark.addItemForTest({ ...it, modified: new Date().toISOString(), ...more }); }, [id, more]);
  const remove = (k, id) => page[k].evaluate((id) => window.planmark.deleteItemForTest(id), id);
  const color = (k, id) => page[k].evaluate((id) => window.planmark.state.items.find((x) => x.id === id)?.color, id);
  const savePdf = async (k) => { await cmd(k, 'save'); return until(() => page[k].evaluate(() => !window.planmark.state.dirty)); };
  const again = async (k) => start(k, await page[k].context().storageState()); // (PlanMark closed, and opened again)
  const closed = async (k) => { await page[k].goto('about:blank').catch(() => {}); const s = await page[k].context().storageState(); return s; };
  const lateFrom = async (fn) => { // (Riley does fn with OneDrive behind, and leaves; then the host finishes it)
    held = true;
    await wait(400);
    await fn();
    await wait(1200);
    await page.B.click('#lvLeave');
    await until(async () => !(await live('B')));
    await wait(1000);
    await finish();
  };
  const samePdf = () => until(() => fs.readFileSync(path.join(DIR.B, 'Plan.pdf')).equals(fs.readFileSync(path.join(DIR.A, 'Plan.pdf'))));
  const caughtUp = async () => { held = false; await samePdf(); await wait(800); };
  // (moved by hand: its own date stays as it was)
  const move = (k, id, rect) => page[k].evaluate(([id, rect]) => { const S = window.planmark.state; const it = S.items.find((x) => x.id === id); S.items.splice(S.items.indexOf(it), 1); window.planmark.addItemForTest({ ...it, rect }); }, [id, rect]);
  const left = (k, id) => page[k].evaluate((id) => window.planmark.state.items.find((x) => x.id === id)?.rect[0], id);
  const finish = async () => { await page.A.click('#lvFinish'); check(await until(async () => !(await live('A')) && info().ended, 90000), 'the host finishes it', said.A.join(' | ')); };

  try {
    if (!PART || PART === 'panel') {
      await fresh('A', 'B');
      const A = page.A;
      await cmd('A', 'liveSession');
      await shot('A', 'start');
      await A.fill('#ssYou', 'Alex');
      await A.fill('#ssEnds', '2020-01-01T10:00');
      await A.click('#ssFormOk');
      check(/passed already/.test(said.A.join()) && !(await live('A')), 'an end date in the past isn\'t taken');
      await A.click('#ssFormCancel');
      check(await A.locator('#ssHome').isVisible() && !fs.existsSync(path.join(DIR.A, INFO)), 'Cancel starts nothing');
      await begin('<b>60%</b> review');
      const days = (Date.parse(info().ends) - Date.now()) / 86400000;
      check(info().name === '<b>60%</b> review' && days > 6 && days < 8, 'its name and end date are in session.json', JSON.stringify(info()));
      check(await text('A', '#ssTitle') === '<b>60%</b> review' && /^Ends /.test(await text('A', '#ssEndsPill')), 'and in the panel, the name as it was typed');
      check(await join('B', 'Riley'), 'someone else enters it from their Sessions panel', said.B.join(' | '));
      await until(async () => /Riley/.test(await text('A', '#lvWho')));
      // Hidden and brought back.
      await A.click('[data-ltab="projects"]');
      check(!(await A.locator('#ssLive').isVisible()) && await A.locator('#ssBadge').isVisible(), 'hidden: its button still shows there\'s a session');
      await add('B', 'r1', { comment: 'Check <i>cover</i>' }); await add('B', 'r2'); await wait(300); await add('B', 'r3', { type: 'cloud', rect: undefined, pts: [[300, 300], [380, 300], [380, 360], [300, 360]], comment: 'Is this right?' });
      check(await until(async () => await text('A', '#ssBadge') === '3'), 'and how much is new', await text('A', '#ssBadge'));
      await A.click('[data-ltab="projects"]');
      check(await A.locator('#ssLive').isVisible() && await text('A', '#ssBadge') === '', 'one click brings it back, and nothing is new any more');
      const rec = () => text('A', '#lvRecord');
      check(/Riley added 2 markups \(rectangle\)/.test(await rec()) && /Riley added a cloud on [^\n]*: “Is this right\?”/.test(await rec()) && /Riley joined/.test(await rec()), 'the record: who did what, where and the words, a run of the same as one line', await rec());
      await page.B.fill('#lvMsg', 'Ready & <waiting>'); await page.B.click('#lvSend');
      check(await until(async () => /Riley Ready & <waiting>/.test(await rec())), 'the chat is in it too, as it was typed', await rec());
      await A.click('#ssFilter [data-f="chat"]');
      check(/Ready/.test(await rec()) && !/cloud|joined/.test(await rec()), 'only the chat, when asked');
      await A.click('#ssFilter [data-f="markups"]');
      check(!/Ready|joined/.test(await rec()) && /cloud/.test(await rec()), 'or only the markups');
      await A.click('#ssFilter [data-f="all"]');
      await A.click('#lvRecord [data-id="r3"]');
      check(await A.evaluate(() => window.planmark.state.sel?.id) === 'r3', 'a line goes to its markup');
      await shot('A', 'in');
      // The host gives it more time.
      await A.click('#ssEndsPill');
      await A.fill('#ssCalled', '90% review');
      await A.click('#ssEndChips [data-days=""]');
      await A.click('#ssFormOk');
      check(await until(() => info().name === '90% review' && !info().ends), 'the host changes the name and end date', JSON.stringify(info()));
      check(await until(async () => await text('B', '#ssTitle') === '90% review' && await text('B', '#ssEndsPill') === 'No end date', 20000), 'and the others see it', await text('B', '#ssTitle'));
      check(await page.B.locator('#ssEndsPill').isDisabled() && !(await page.B.locator('#lvFinish').isVisible()), 'who can\'t change or finish it');
      // The other tab, and back.
      await A.click('[data-shared="projects"]');
      check(await A.locator('#pjPanel').isVisible() && !(await A.locator('#ssPanel').isVisible()), 'Projects is the other tab');
      await cmd('A', 'liveSession');
      check(await A.locator('#ssLive').isVisible(), 'the Session button comes back to it');
    }

    if (!PART || PART === 'away') {
      await fresh('A', 'B', 'C');
      await begin();
      await join('B', 'Riley');
      await add('A', 'a1');
      await until(() => has('B', 'a1'));
      // The host leaves for now; the others carry on, and someone new comes in.
      await page.A.click('#lvLeave');
      check(await until(async () => !(await live('A'))) && !info().ended, 'the host leaves for now: the session stays on');
      check(/stays on, until [A-Z]/.test(await text('A', '#hint')), 'and is told until when', await text('A', '#hint'));
      check(await page.A.locator('#ssHome [data-s="enter"]').isVisible() && /60% review/.test(await text('A', '#ssHome')), 'and is in the host\'s list, to go back into', await text('A', '#ssHome'));
      check(await until(async () => /Alex \(host\)\s+left/.test(await text('B', '#lvWho'))), 'the others see the host has left', await text('B', '#lvWho'));
      await add('B', 'b1');
      check(await join('C', 'Sam') && await until(() => has('C', 'b1')), 'someone new enters while the host is away, and gets everything');
      await add('C', 'c1');
      await until(() => has('B', 'c1'));
      await page.C.click('#lvLeave');
      check(await until(async () => !(await live('C'))), 'and leaves again');
      // PlanMark is closed on the host's computer, and opened again.
      await start('A', await page.A.context().storageState());
      await cmd('A', 'panel:projects');
      if (!(await page.A.locator('#ssHome').isVisible())) await cmd('A', 'panel:projects');
      check(await until(async () => /(1 person|2 people) in it just now/.test(await text('A', '#ssHome')) && /someone's been in/.test(await text('A', '#ssHome'))), 'the list says who\'s in and that there\'s news', await text('A', '#ssHome'));
      await shot('A', 'list');
      await page.A.click('#ssHome [data-s="enter"]');
      check(await until(async () => await live('A') && await has('A', 'b1') && await has('A', 'c1')), 'the host goes back in and gets what was done meanwhile', said.A.join(' | '));
      check(await page.A.locator('#lvFinish').isVisible(), 'as the host');
      const rec = await text('A', '#lvRecord');
      check(/Sam left/.test(rec) && /Sam added a rectangle/.test(rec) && /You added a rectangle/.test(rec), 'the record has it all, the host\'s own earlier visit too', rec);
      check(/Sam\s+left/.test(await text('A', '#lvWho')), 'and who was in before', await text('A', '#lvWho'));
      await add('A', 'a2');
      check(await until(() => has('B', 'a2')), 'changes go both ways again');
      await page.A.click('#lvFinish');
      check(await until(async () => !(await live('A')) && info().ended, 30000), 'Finish ends it', said.A.join(' | '));
      check(await until(async () => !(await live('B')), 30000), 'for everyone');
      await start('C');
      check(await has('C', 'a1') && await has('C', 'b1') && await has('C', 'c1') && await has('C', 'a2'), 'and the saved PDF has everyone\'s');
      check(/Finished/.test(await text('A', '#ssHome')), 'it\'s under Finished');
      await page.A.click('#ssHome [data-s="record"]');
      check(await until(async () => /60% review/.test(await text('A', '#recList')) && /Sam/.test(await text('A', '#recEvents'))), 'with its record');
    }

    if (!PART || PART === 'replace') {
      await fresh('A', 'B');
      await begin();
      await add('A', 'a1');
      await page.A.click('#lvLeave');
      await until(async () => !(await live('A')));
      const id = info().id;
      // (the host's file looks old: away for a good while)
      await wait(1000);
      const age = () => { for (const d of [DIR.A, DIR.B]) for (const f of walk(d)) if (/\.jsonl$/.test(f)) { const t = (Date.now() - 3600000) / 1000; fs.utimesSync(f, t, t); } };
      age();
      decline = /still open/;
      await cmd('B', 'liveSession');
      await until(() => said.B.length > 0);
      check(/Alex's session “60% review” on this PDF is still open/.test(said.B.join()) && !(await page.B.locator('#ssForm').isVisible()), 'starting another while its host is away asks first', said.B.join(' | '));
      check(info('B').id === id && !info('B').ended, 'and Cancel leaves it as it is');
      decline = null;
      await cmd('A', 'liveSession');
      check(await until(() => live('A')) && info().id === id, 'the host\'s own Live session button goes back into it');
    }

    if (!PART || PART === 'past') {
      await fresh('A', 'B', 'C');
      await begin();
      await join('B', 'Riley');
      await page.B.click('#lvLeave');
      await until(async () => !(await live('B')));
      await add('B', 'late'); // (made after leaving, not in the session yet)
      // The date passes.
      const was = { ...info(), ends: new Date(Date.now() - 60000).toISOString() };
      fs.writeFileSync(path.join(DIR.A, INFO), JSON.stringify(was)); await wait(600);
      await page.A.evaluate((ends) => { window.planmark.state.live.info.ends = ends; }, was.ends);
      check(await until(async () => /past its end date/.test(await text('A', '#liveSaid'))), 'the host is told when the date has passed', await text('A', '#liveSaid'));
      check(await live('A') && !info().ended, 'and it isn\'t ended by itself');
      await cmd('C', 'panel:projects');
      if (!(await page.C.locator('#ssHome').isVisible())) await cmd('C', 'panel:projects');
      await page.C.click('#ssRefresh');
      await until(async () => /Past its end date/.test(await text('C', '#ssHome')));
      await page.C.click('#ssHome [data-s="enter"]');
      check(await until(() => /nobody new can come in/.test(said.C.join())) && !(await live('C')), 'nobody new comes in', said.C.join(' | '));
      check(await join('B', 'Riley') && await until(() => has('A', 'late')), 'someone who was in it still gets their changes in', said.B.join(' | '));
      await page.A.click('#lvFinish');
      check(await until(async () => !(await live('A')) && info().ended, 30000), 'the host finishes it');
      await start('C');
      check(await has('C', 'late'), 'and the late change is in the saved PDF');
    }
    // The form doesn't cover PlanMark: the PDF can become another file while it's open.
    if (!PART || PART === 'saveas') {
      copyTo.on = true;
      const B2 = path.join(DIR.A, 'Other.pdf');
      await fresh('A');
      await cmd('A', 'liveSession');
      await page.A.fill('#ssYou', 'Alex');
      await saveAs('A', B2);
      check(await page.A.evaluate(() => window.planmark.state.fileName) === 'Other.pdf', 'saved as another file with the form open');
      await page.A.click('#ssFormOk');
      check(await until(() => /wasn't started: the PDF was saved as another file/.test(said.A.join())), 'it isn\'t started, and says so', said.A.join(' | '));
      await wait(1000);
      check(!(await live('A')) && !walk(DIR.A).some((f) => /planmark-session/.test(f)), 'and nothing is written for either file', walk(DIR.A).join());
      await fresh('A');
      await cmd('A', 'liveSession');
      await page.A.fill('#ssYou', 'Alex');
      const during = await page.A.evaluate(async () => {
        document.querySelector('#ssFormOk').click();
        await new Promise((r) => setTimeout(r, 0));
        return { saved: await window.planmark.save(), hint: document.querySelector('#hint').textContent };
      });
      check(during.saved === false && /One moment: starting the live session/.test(during.hint), 'a save (or Save As) can\'t get in while it\'s being started', JSON.stringify(during));
      check(await until(() => live('A')), 'it starts', said.A.join(' | '));
    }
    // The host's Save As in a session is a copy: the session, and everyone in it, stays with its own PDF.
    if (!PART || PART === 'hostcopy') {
      copyTo.on = true;
      const B2 = path.join(DIR.A, 'Other.pdf');
      const sha = (f) => require('crypto').createHash('sha256').update(fs.readFileSync(f)).digest('hex');
      const PLAN = path.join(DIR.A, 'Plan.pdf');
      await fresh('A', 'B');
      await begin();
      await join('B', 'Riley');
      await add('A', 'a1');
      const first = sha(PLAN);
      await saveAs('A', B2);
      check(fs.existsSync(B2) && sha(PLAN) === first, 'the host saves a copy under another name');
      check(await page.A.evaluate(() => [window.planmark.state.fileName, window.planmark.state.dirty].join()) === 'Plan.pdf,true' && /Saved a copy as “Other.pdf”/.test(await text('A', '#hint')), 'and stays on the session\'s PDF, which still has changes to save', await text('A', '#hint'));
      await add('B', 'b1');
      await until(() => has('A', 'b1'));
      // The file changed on disk, and the host picks a copy rather than saving over it.
      fs.appendFileSync(PLAN, '\n'); await wait(600);
      said.A.length = 0;
      copyTo.A = B2;
      await page.A.click('#lvFinish');
      await page.A.locator('#conflictDlg[open]').waitFor();
      await page.A.click('#conflictDlg button[value=copy]');
      check(await until(() => /isn't saved/.test(said.A.join())), 'a copy instead of saving over it: said that the session\'s PDF isn\'t saved', said.A.join(' | '));
      await wait(1000);
      check(await live('A') && await live('B') && !info().ended && !info().ending, 'and the session isn\'t finished');
      await page.A.click('#lvFinish');
      await page.A.locator('#conflictDlg[open]').waitFor();
      await page.A.click('#conflictDlg button[value=overwrite]');
      check(await until(async () => !(await live('A')) && info().ended, 30000), 'saved over it: finished', said.A.join(' | '));
      check(info().stamp?.sha256 === sha(PLAN), 'what the others wait for is the session\'s own PDF');
      check(await until(() => /Their saved PDF has your changes/.test(said.B.join()), 30000), 'the guest is told it\'s here', said.B.join(' | '));
      await start('B');
      check(await has('B', 'a1') && await has('B', 'b1'), 'and it has everyone\'s markups');
    }

    copyTo.on = false;
    // Who has been in it can come back after the date, whatever their list shows.
    // Changes that hadn't got to the host when it finished: offered once the saved PDF is open here.
    if (!PART || PART === 'late') { // (written here, but OneDrive was behind)
      await fresh('A', 'B');
      await begin();
      await join('B', 'Riley');
      await add('B', 'b0'); await add('B', 'bdel'); await add('B', 'both');
      await until(async () => await has('A', 'b0') && await has('A', 'bdel') && await has('A', 'both'));
      held = true;
      await wait(400);
      await add('B', 'b1', { comment: 'Late' }); await add('B', 'b2');
      await page.B.evaluate(async () => { // (one with a picture)
        const c = document.createElement('canvas'); c.width = c.height = 40; c.getContext('2d').fillRect(0, 0, 20, 20);
        const bytes = new Uint8Array(await (await new Promise((done) => c.toBlob(done))).arrayBuffer());
        (await import('/src/stamps.js')).addAsset({ id: 'picbp', kind: 'png', name: 'bp', bytes });
        window.planmark.addItemForTest({ id: 'bp', type: 'stamp', kind: 'png', asset: 'picbp', name: 'bp', page: 0, rect: [300, 300, 400, 400], opacity: 1, color: '#000000' });
      });
      await remove('B', 'bdel');
      await change('B', 'both', { color: '#00aa00' });
      await wait(1200);
      await page.B.click('#lvLeave');
      await until(async () => !(await live('B')));
      await change('A', 'both', { color: '#0000ff' }); // (and someone changed the same one later)
      await wait(1200);
      await finish();
      // Opened before the saved PDF is here: only its session has synced.
      const inA = path.join(DIR.A, 'Plan.pdf');
      const pdf = fs.readFileSync(path.join(DIR.B, 'Plan.pdf'));
      const then = fs.statSync(path.join(DIR.B, 'Plan.pdf'));
      for (let k = 0; k < 4; k++) sync();
      check(fs.readFileSync(path.join(DIR.B, 'Plan.pdf')).equals(fs.readFileSync(inA)), 'OneDrive catches up');
      fs.writeFileSync(path.join(DIR.B, 'Plan.pdf'), pdf); fs.utimesSync(path.join(DIR.B, 'Plan.pdf'), then.atime, then.mtime);
      await again('B');
      check(await barSays('B', /Alex finished “60% review” before 4 of your changes got there.*hasn't finished syncing/) && !(await page.B.locator('#lvLeftAdd').isVisible()), 'the saved PDF isn\'t here yet: said, and nothing to add them to', await text('B', '#lvLeftText'));
      held = false;
      await until(() => fs.readFileSync(path.join(DIR.B, 'Plan.pdf')).equals(fs.readFileSync(inA)));
      await again('B');
      check(await barSays('B', /Alex finished “60% review” before 4 of your changes got there, so the saved PDF doesn't have them\.$/), 'with the saved PDF, they\'re offered', await text('B', '#lvLeftText'));
      check(!(await has('B', 'b1')) && await has('B', 'bdel'), 'and nothing is put in before that\'s chosen');
      await shot('B', 'late');
      await page.B.click('#lvLeftNo');
      await again('B');
      check(await barSays('B', /4 of your changes/), 'after Not now, they\'re offered the next time');
      await page.B.click('#lvLeftAdd');
      check(await has('B', 'b1') && await has('B', 'b2') && !(await has('B', 'bdel')) && !(await bar('B').isVisible()), 'Add puts them in');
      check(await color('B', 'both') === '#0000ff', 'someone\'s later change to the same markup stays', await color('B', 'both'));
      await cmd('B', 'undo');
      check(await until(async () => !(await has('B', 'b1')) && await has('B', 'bdel')), 'one Undo takes them out');
      await again('B');
      check(await barSays('B', /4 of your changes/), 'closed without saving: still kept');
      await page.B.click('#lvLeftAdd');
      check(await savePdf('B'), 'saved');
      await again('B');
      await wait(2000);
      check(await has('B', 'b1') && !(await has('B', 'bdel')) && !(await bar('B').isVisible()), 'they\'re in the PDF, and not offered again');
      await until(() => fs.readFileSync(path.join(DIR.B, 'Plan.pdf')).equals(fs.readFileSync(inA)));
      await again('A');
      check(await page.A.evaluate(async () => !!(await import('/src/stamps.js')).getAsset('picbp')?.bytes?.length), 'the picture too');
      check(await has('A', 'b1') && await has('A', 'b2') && await has('A', 'bp') && !(await has('A', 'bdel')), 'the host has them too, once it has synced');
    }

    if (!PART || PART === 'unsent') { // (never written: the folder couldn't be reached)
      await fresh('A', 'B');
      await begin();
      await join('B', 'Riley');
      await add('B', 'b0');
      await until(() => has('A', 'b0'));
      await page.B.route('**/__host', (r) => { const m = JSON.parse(r.request().postData() || '{}'); return m.cmd === 'sessionIO' && m.op !== 'read' && m.op !== 'list' ? r.fulfill({ status: 200, contentType: 'application/json', body: '{"error":"The folder can\'t be written."}' }) : r.continue(); });
      await add('B', 'b1');
      await wait(1500);
      const kept = await closed('B');
      await finish();
      await until(() => fs.readFileSync(path.join(DIR.B, 'Plan.pdf')).equals(fs.readFileSync(path.join(DIR.A, 'Plan.pdf'))));
      await start('B', kept);
      check(await barSays('B', /before one of your changes got there/), 'a change never written to the folder is offered', await text('B', '#lvLeftText'));
      await page.B.click('#lvLeftOut');
      check(/won't offer them again/.test(said.B.join()) && !(await bar('B').isVisible()), 'Leave out asks first');
      await again('B');
      await wait(2000);
      check(!(await bar('B').isVisible()) && !(await has('B', 'b1')), 'and it isn\'t offered again');
    }

    if (!PART || PART === 'lateask') { // (still in it when it's finished)
      await fresh('A', 'B');
      await begin();
      await join('B', 'Riley');
      held = true;
      await wait(400);
      await add('B', 'b1');
      await wait(1200);
      await finish();
      // (the end gets here)
      held = false;
      check(await until(() => /before one of your changes got there/.test(said.B.join()), 30000) && /offers to add it/.test(said.B.join()), 'someone in it is told it\'s kept', said.B.join(' | '));
      await until(() => fs.readFileSync(path.join(DIR.B, 'Plan.pdf')).equals(fs.readFileSync(path.join(DIR.A, 'Plan.pdf'))));
      await again('B');
      check(await barSays('B', /before one of your changes got there/), 'and it\'s offered in the saved PDF', await text('B', '#lvLeftText'));
      await cmd('B', 'panel:projects');
      if (!(await page.B.locator('#ssHome').isVisible())) await cmd('B', 'panel:projects');
      check(/One of your changes didn't get there in time/.test(await text('B', '#ssHome')), 'the Sessions panel says so too', await text('B', '#ssHome'));
      await page.B.click('#lvLeftNo');
      await page.B.click('#ssHome [data-s="left"]');
      check(await barSays('B', /one of your changes/), 'and offers it from there');
      await shot('B', 'late-panel');
      await page.B.click('#lvLeftAdd');
      check(await has('B', 'b1') && await savePdf('B') && await until(async () => !/didn't get there|Can't tell/.test(await text('B', '#ssHome'))), 'added and saved: it\'s gone from the panel');
    }

    if (!PART || PART === 'replaced') { // (finished, and a new session started, before I was back)
      await fresh('A', 'B');
      await begin();
      await join('B', 'Riley');
      await add('B', 'both'); await until(() => has('A', 'both'));
      held = true;
      await wait(400);
      await add('B', 'b1');
      await change('B', 'both', { color: '#00aa00' });
      await wait(1200);
      await page.B.click('#lvLeave');
      await until(async () => !(await live('B')));
      await finish();
      await page.A.evaluate(() => document.activeElement?.blur());
      await begin('Second');
      await change('A', 'both', { color: '#0000ff' });
      await wait(1200);
      held = false;
      await until(() => fs.existsSync(path.join(DIR.B, INFO)) && info('B').name === 'Second');
      await wait(1000);
      await again('B');
      check(await barSays('B', /finished “60% review” before 2 of your changes/) && await page.B.locator('#liveBar').isVisible(), 'the earlier session\'s are offered next to the new one\'s Join', await text('B', '#lvLeftText'));
      await shot('B', 'replaced');
      await page.B.click('#lvLeftAdd');
      check(await has('B', 'b1'), 'added');
      check(await join('B', 'Riley') && await until(() => has('A', 'b1')), 'and they go to the new session on joining', said.B.join(' | '));
      check(await until(async () => await color('B', 'both') === '#0000ff') && await color('A', 'both') === '#0000ff', 'where a later change to the same markup stays', `${await color('A', 'both')} ${await color('B', 'both')}`);
    }

    if (!PART || PART === 'undone') { // (only what's really in the saved PDF is let go of)
      await fresh('A', 'B');
      await add('A', 'm1'); await savePdf('A'); await samePdf();
      await again('B');
      await begin();
      await join('B', 'Riley');
      await lateFrom(async () => { await move('B', 'm1', [300, 100, 400, 200]); });
      // (and one on a page this PDF doesn't have)
      const mine = walk(DIR.B).find((f) => /\.jsonl$/.test(f) && /\[300,100,400,200\]/.test(fs.readFileSync(f, 'utf8')));
      const lines = fs.readFileSync(mine, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
      const one = lines.find((l) => l.item?.rect?.[0] === 300);
      fs.appendFileSync(mine, `${JSON.stringify({ ...one, t: one.t + 1, s: lines.at(-1).s + 1, item: { ...one.item, id: 'far', page: 7 } })}\n`);
      await caughtUp();
      await again('B');
      check(await barSays('B', /before 2 of your changes.*One is on a page this PDF doesn't have/), 'one on a page that isn\'t there is said', await text('B', '#lvLeftText'));
      await page.B.click('#lvLeftAdd');
      check(await left('B', 'm1') === 300, 'the other is put in');
      await cmd('B', 'undo');
      await until(async () => await left('B', 'm1') === 100);
      await add('B', 'other');
      check(await savePdf('B'), 'taken out with Undo, something else done, and saved');
      await samePdf();
      await again('B');
      check(await barSays('B', /before 2 of your changes/), 'both are still offered', await text('B', '#lvLeftText'));
      await page.B.click('#lvLeftAdd');
      check(await left('B', 'm1') === 300 && await savePdf('B'), 'put in, and saved this time');
      await samePdf();
      await again('B');
      check(await left('B', 'm1') === 300 && await barSays('B', /before one of your changes.*on a page this PDF doesn't have/), 'the one that couldn\'t go in is still kept, and only that one', await text('B', '#lvLeftText'));
      await shot('B', 'undone');
    }

    if (!PART || PART === 'since') { // (the PDF was changed after the session: nothing is replaced, or put back, without asking)
      await fresh('A', 'B');
      for (const id of ['m1', 'gone', 'fine']) await add('A', id);
      await savePdf('A'); await samePdf();
      await again('B');
      await begin();
      await join('B', 'Riley');
      await change('A', 'fine', { color: '#123456' }); // (so the record has it)
      await until(async () => await color('B', 'fine') === '#123456');
      await lateFrom(async () => { for (const id of ['m1', 'gone', 'fine']) await move('B', id, [300, 100, 400, 200]); await add('B', 'new1'); });
      await move('A', 'm1', [500, 100, 600, 200]);
      await remove('A', 'gone');
      check(await savePdf('A'), 'after finishing it, the host moves one and deletes another');
      await caughtUp();
      decline = /may have been changed or deleted in this PDF/;
      await again('B');
      check(await barSays('B', /before 4 of your changes.*2 of the markups may have been changed in this PDF since/), 'said', await text('B', '#lvLeftText'));
      await page.B.click('#lvLeftAdd');
      check(said.B.some((t) => /2 of your changes.*\n\n• Rectangle on page 1: different here\n• Rectangle on page 1: not here/.test(t)), 'and asked, naming them', said.B.join(' | '));
      check(await left('B', 'm1') === 500 && !(await has('B', 'gone')), 'Cancel: those stay as they are in the PDF');
      check(await left('B', 'fine') === 300 && await has('B', 'new1'), 'the ones nobody touched go in');
      check(await savePdf('B'), 'saved'); await samePdf();
      decline = null;
      await again('B');
      check(await barSays('B', /before 2 of your changes/), 'my versions of the other two are still kept', await text('B', '#lvLeftText'));
      await page.B.click('#lvLeftAdd');
      check(await left('B', 'm1') === 300 && await has('B', 'gone'), 'OK: mine are used');
      check(await savePdf('B'), 'saved'); await samePdf();
      await again('B'); await wait(2000);
      check(!(await bar('B').isVisible()) && await left('B', 'm1') === 300, 'and nothing is left to offer');
    }

    if (!PART || PART === 'stagger') { // (a newer session gets here before the end of the one before it)
      await fresh('A', 'B');
      await begin();
      const old = info().id;
      await join('B', 'Riley');
      await add('B', 'm1'); await until(() => has('A', 'm1'));
      await lateFrom(async () => { await add('B', 'b1'); });
      await begin('Second');
      await wait(1000);
      const root = (k) => path.join(DIR[k], path.dirname(INFO));
      fs.copyFileSync(path.join(DIR.A, 'Plan.pdf'), path.join(DIR.B, 'Plan.pdf'));
      fs.cpSync(root('A'), root('B'), { recursive: true, filter: (f) => !f.includes(old) });
      await again('B');
      await wait(3000);
      check(info('B').name === 'Second' && !(await bar('B').isVisible()), 'only the new one is here yet: nothing is said, as it can\'t be told');
      held = false;
      await until(() => JSON.parse(fs.readFileSync(path.join(root('B'), old, 'session.json'), 'utf8')).ended);
      await wait(800);
      await again('B');
      check(await barSays('B', /before one of your changes got there/), 'the end of the earlier one is here: it\'s offered', await text('B', '#lvLeftText'));
      await page.B.click('#lvLeftAdd');
      check(await has('B', 'b1'), 'and put in');
    }

    if (!PART || PART === 'latepic') { // (the markup goes in first, its picture only turns up later)
      await fresh('A', 'B');
      await begin();
      await join('B', 'Riley');
      await lateFrom(() => page.B.evaluate(async () => {
        const c = document.createElement('canvas'); c.width = c.height = 40; c.getContext('2d').fillRect(0, 0, 20, 20);
        const bytes = new Uint8Array(await (await new Promise((done) => c.toBlob(done))).arrayBuffer());
        (await import('/src/stamps.js')).addAsset({ id: 'picbp', kind: 'png', name: 'bp', bytes });
        window.planmark.addItemForTest({ id: 'bp', type: 'stamp', kind: 'png', asset: 'picbp', name: 'bp', page: 0, rect: [300, 300, 400, 400], opacity: 1, color: '#000000' });
      }));
      const pic = (k) => page[k].evaluate(async () => !!(await import('/src/stamps.js')).getAsset('picbp')?.bytes?.length);
      const file = walk(DIR.B).find((f) => /pic-/.test(path.basename(f)));
      const bytes = fs.readFileSync(file);
      await caughtUp();
      held = true; await wait(400);
      fs.rmSync(file);
      await again('B');
      await barSays('B', /one of your changes/);
      await page.B.click('#lvLeftAdd');
      check(await has('B', 'bp') && !(await pic('B')) && await savePdf('B'), 'put in and saved, its picture not there yet');
      fs.writeFileSync(file, bytes);
      await again('B');
      check(await barSays('B', /before a picture of yours got there/) && await page.B.locator('#lvLeftAdd').isVisible(), 'the picture is here now: it\'s offered', await text('B', '#lvLeftText'));
      await page.B.click('#lvLeftAdd');
      check(await page.B.evaluate(() => window.planmark.state.dirty) && await savePdf('B'), 'put in, there\'s something to save, and it\'s saved');
      fs.rmSync(file);
      await again('B'); await wait(2000);
      check(await pic('B') && !(await bar('B').isVisible()), 'the saved PDF has the picture itself, and nothing more is offered');
    }

    if (!PART || PART === 'savingpic') { // (its picture turns up while the PDF is being saved without it)
      await fresh('A', 'B');
      await begin();
      await join('B', 'Riley');
      await lateFrom(() => page.B.evaluate(async () => {
        const c = document.createElement('canvas'); c.width = c.height = 40; c.getContext('2d').fillRect(0, 0, 20, 20);
        const bytes = new Uint8Array(await (await new Promise((done) => c.toBlob(done))).arrayBuffer());
        (await import('/src/stamps.js')).addAsset({ id: 'picbp', kind: 'png', name: 'bp', bytes });
        window.planmark.addItemForTest({ id: 'bp', type: 'stamp', kind: 'png', asset: 'picbp', name: 'bp', page: 0, rect: [300, 300, 400, 400], opacity: 1, color: '#000000' });
      }));
      const pic = (k) => page[k].evaluate(async () => !!(await import('/src/stamps.js')).getAsset('picbp')?.bytes?.length);
      const file = walk(DIR.B).find((f) => /pic-/.test(path.basename(f)));
      const bytes = fs.readFileSync(file);
      await caughtUp();
      held = true; await wait(400);
      fs.rmSync(file);
      await again('B');
      await barSays('B', /one of your changes/);
      await page.B.click('#lvLeftAdd');
      check(await has('B', 'bp') && !(await pic('B')), 'put in, its picture not there yet');
      let go; let writing = false; const wait4 = new Promise((done) => { go = done; });
      await page.B.route('**/__host', async (route) => {
        if (JSON.parse(route.request().postData() || '{}').cmd === 'save') { writing = true; await wait4; }
        return route.continue();
      });
      await cmd('B', 'save');
      check(await until(() => writing), 'being written');
      // (as another open PDF would bring it in)
      await page.B.evaluate(async () => { (await import('/src/stamps.js')).addAsset({ id: 'picbp', kind: 'png', name: 'bp', bytes: new Uint8Array([137, 80, 78, 71]) }); });
      go();
      check(await until(() => page.B.evaluate(() => !window.planmark.state.dirty)), 'saved');
      await wait(1500);
      fs.writeFileSync(file, bytes);
      await again('B');
      check(await barSays('B', /before a picture of yours got there/), 'the file doesn\'t have the picture, so it\'s still offered', await text('B', '#lvLeftText'));
      await page.B.click('#lvLeftAdd');
      check(await savePdf('B'), 'put in, and saved');
      fs.rmSync(file);
      await again('B'); await wait(2000);
      check(await pic('B') && !(await bar('B').isVisible()), 'the saved PDF has it now, and nothing more is offered');
    }

    if (!PART || PART === 'sheets') { // (its page was moved in the PDF after the session)
      await fresh('A', 'B');
      await add('A', 'm1');
      await savePdf('A'); await samePdf(); await again('B');
      await begin();
      await join('B', 'Riley');
      await change('A', 'm1', { color: '#123456' });
      await until(async () => await color('B', 'm1') === '#123456');
      await lateFrom(() => move('B', 'm1', [300, 100, 400, 200]));
      await page.A.evaluate(() => document.querySelector('#btnBlank').click());
      await page.A.selectOption('#ipWhere', 'before');
      await page.A.click('#insDlg button[value=ok]');
      check(await until(() => page.A.evaluate(() => window.planmark.state.pages.length === 2 && window.planmark.state.items.find((x) => x.id === 'm1').page === 1)) && await savePdf('A'), 'after finishing it, the host puts a page in front');
      await caughtUp();
      decline = /may have been changed or deleted in this PDF/;
      await again('B');
      await barSays('B', /one of your changes/);
      await page.B.click('#lvLeftAdd');
      check(said.B.some((t) => /Rectangle on page 1: on page 2 here/.test(t)), 'a markup that\'s on another page now is asked about', said.B.join(' | '));
      check(await page.B.evaluate(() => window.planmark.state.items.filter((x) => x.id === 'm1').map((x) => [x.page, x.rect[0]].join()).join(' ')) === '1,100', 'and stays there, as it was');
      decline = null;
    }

    if (!PART || PART === 'writing') { // (still being written to the record while that's being read)
      await fresh('A', 'B');
      await begin();
      await join('B', 'Aaron'); // (whose journal is read before the host's)
      await add('B', 'b0'); await add('A', 'a0');
      await until(async () => await has('A', 'b0') && await has('B', 'a0'));
      let shut = true; let slow = null; let release;
      const mineIs = new Set();
      await page.B.route('**/__host', async (route) => {
        const m = JSON.parse(route.request().postData() || '{}');
        if (m.cmd !== 'sessionIO') return route.continue();
        if (m.op === 'append') { mineIs.add(path.basename(m.path)); if (shut) return route.fulfill({ status: 200, contentType: 'application/json', body: '{"error":"The folder can\'t be written."}' }); }
        if (slow && m.op === 'read' && /\.jsonl$/.test(m.path) && !mineIs.has(path.basename(m.path))) { slow.hit = true; await slow.till; }
        return route.continue();
      });
      await add('B', 'b1');
      await wait(1000);
      await page.B.click('#lvLeave');
      await until(async () => !(await live('B')));
      await finish();
      await samePdf();
      await until(() => info('B').ended);
      // Opened again without closing PlanMark: my own journal is read, the host's is slow, and b1 gets written meanwhile.
      slow = { till: new Promise((done) => { release = done; }) };
      await page.B.evaluate(async ([url, full]) => { await window.planmark.openBytes(new Uint8Array(await (await fetch(url, { cache: 'no-store' })).arrayBuffer()), 'Plan.pdf', { path: full }, { keepBoth: true }); }, [`/${path.relative(ROOT, DIR.B)}/Plan.pdf`, path.join(DIR.B, 'Plan.pdf')]);
      check(await until(() => slow.hit), 'the record is being read');
      shut = false;
      check(await until(() => walk(DIR.B).some((f) => /\.jsonl$/.test(f) && /"b1"/.test(fs.readFileSync(f, 'utf8'))), 20000) && await until(() => page.B.evaluate(() => !(localStorage.getItem('planmark.livePending') || '').includes('b1'))), 'the change gets written meanwhile');
      release(); slow = null;
      check(await barSays('B', /before one of your changes got there/), 'it\'s offered all the same', await text('B', '#lvLeftText'));
    }

    if (!PART || PART === 'been') {
      await fresh('A', 'B', 'C');
      await begin();
      const past = async () => { const was = { ...info(), ends: new Date(Date.now() - 60000).toISOString() }; fs.writeFileSync(path.join(DIR.A, INFO), JSON.stringify(was)); await page.A.evaluate((ends) => { window.planmark.state.live.info.ends = ends; }, was.ends); await until(() => info('B').ends === was.ends); };
      await join('B', 'Riley');
      await page.B.click('#lvLeave');
      await until(async () => !(await live('B')));
      await add('B', 'late');
      await page.B.click('#ssHome [data-s="drop"]');
      await past();
      check(await page.B.evaluate(() => JSON.parse(localStorage.getItem('planmark.liveKnown')).length) === 0, 'taken off the list with Remove');
      check(await join('B', 'Riley') && await until(() => has('A', 'late')), 'they still get back in after the date, with their changes', said.B.join(' | '));
      await page.B.click('#lvLeave');
      await until(async () => !(await live('B')));
      // 45 newer sessions, and PlanMark opened again.
      await page.B.evaluate(() => localStorage.setItem('planmark.liveKnown', JSON.stringify(Array.from({ length: 45 }, (_, n) => ({ id: `other-${n}`, root: '/nowhere', name: `Other ${n}`, file: 'x.pdf', host: 'Kim', over: 1 })))));
      await start('B', await page.B.context().storageState());
      check(await join('B', 'Riley'), 'nor do 40 newer ones, or opening PlanMark again, shut them out', said.B.join(' | '));
      await page.B.click('#lvLeave');
      await until(async () => !(await live('B')));
      // A visit from before PlanMark noted them: only its journal tells.
      await page.B.evaluate(() => { for (const k of ['liveKnown', 'liveBeen', 'livePending', 'liveAt']) localStorage.removeItem(`planmark.${k}`); });
      await start('B', await page.B.context().storageState());
      check(await join('B', 'Riley'), 'a visit with an older PlanMark counts too', said.B.join(' | '));
      await add('C', 'c0'); // (marking up the PDF outside isn't having been in it)
      await cmd('C', 'panel:projects');
      if (!(await page.C.locator('#ssHome').isVisible())) await cmd('C', 'panel:projects');
      await page.C.click('#ssRefresh');
      await until(async () => /Past its end date/.test(await text('C', '#ssHome')));
      await page.C.click('#ssHome [data-s="enter"]');
      check(await until(() => /nobody new can come in/.test(said.C.join())) && !(await live('C')), 'someone really new is still kept out', said.C.join(' | '));
    }
  } catch (err) { check(false, 'runs to the end', err.stack); } finally {
    clearInterval(syncing);
    await b.close();
    fs.rmSync(WORK, { recursive: true, force: true });
  }
  console.log(failed ? `${failed} failed` : 'all ok');
  process.exit(failed ? 1 : 0);
})();
