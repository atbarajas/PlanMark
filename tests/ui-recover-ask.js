// UI check: recovered PDFs in Windows. The app itself asks if they may be saved back to a network folder: the page
// tells it which copies are about to be opened again, once Reopen is clicked, and reads none before the answer.
// The app host is stood in for. Run with serve.py running: node tests/ui-recover-ask.js
const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');

const PDF = fs.readFileSync(path.join(__dirname, '..', 'samples', 'sample-plan.pdf'));
let failed = 0;
const check = (ok, name, info) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${info ? ` (${info})` : ''}`); if (!ok) failed++; };

(async () => {
  const b = await chromium.launch();
  async function start({ win = true, fails = false, no = [], disk = null, before = false, first = '' } = {}) {
    const p = await (await b.newContext({ viewport: { width: 1400, height: 900 } })).newPage();
    p.setDefaultTimeout(20000);
    p.on('pageerror', (e) => { console.log('page error:', e.message); failed++; });
    const read = [];
    const said = [];
    const t = { no: false };
    p.on('dialog', (d) => { said.push(d.message()); return t.no ? d.dismiss() : d.accept(); });
    await p.addInitScript(([win, fails, no, disk, before, first]) => {
      if (win) window.PLANMARK_WIN = true;
      window.__asked = [];
      window.__saves = [];
      window.__disk = disk;
      window.planmarkWinHost = {
        postMessage: async (m) => {
          if (m.cmd === 'recoveryList') return ['one', 'two'].map((id) => ({ id, token: id, name: `${id}.pdf`, path: `\\\\server\\jobs\\${id}.pdf`, savedAt: Date.now(), stamp: { mtime: 1, size: 1 }, ...(before && id === 'two' ? { path: null, stamp: null, notOver: '\\\\server\\jobs\\two.pdf' } : {}), ...(first && id === 'two' ? typeof first === 'string' ? { notOver: first } : first : {}) }));
          if (m.cmd === 'fileInfo') return window.__disk === 'unknown' ? undefined : window.__disk; // (null: as Windows answers for a place that isn't allowed, or a file that's gone)
          if (m.cmd === 'fileWhy') return window.__why || 'missing';
          if (m.cmd === 'recoverySave') { (window.__copies ||= []).push(m.meta); return true; }
          if (m.cmd === 'save') { window.__saves.push(m.path ? 'there' : 'picked'); window.__keep = m.keep; window.__keepToo = m.keepToo; if (window.__same) throw new Error('“two.pdf” is the signed PDF itself, so the copy wasn\'t saved over it. Give the copy another name.'); return { name: 'copy.pdf', path: 'C:\\jobs\\copy.pdf' }; }
          if (m.cmd !== 'recoveryReopen') return undefined;
          window.__asked.push(m.ids.join());
          await new Promise((go) => { window.__answer = go; });
          if (fails) throw new Error('No');
          return no;
        },
      };
    }, [win, fails, no, disk, before, first]);
    await p.route('**/__file/*', (route) => { read.push(route.request().url().split('/').pop()); return route.fulfill({ body: PDF }); });
    await p.goto('http://127.0.0.1:8765/index.html');
    await p.waitForSelector('#recoverDlg[open]');
    return Object.assign(t, { p, read, said, asked: () => p.evaluate(() => window.__asked.join(' | ')), tabs: () => p.$$eval('#tabbar .tab', (l) => l.map((x) => x.textContent.trim()).filter((x) => /one|two/.test(x)).length) });
  }
  const opened = (t) => t.p.waitForFunction(() => /Recovered/.test(document.querySelector('#hint').textContent));

  for (const fails of [false, true]) {
    const t = await start({ fails });
    check(await t.asked() === '', 'nothing is asked while the offer is up');
    await t.p.click('#recoverDlg button[value=ok]');
    await t.p.waitForFunction(() => window.__asked.length);
    await t.p.waitForTimeout(500);
    check(await t.asked() === 'one,two' && !t.read.length, 'Reopen: the app is asked once about both, and no copy is read yet', `read ${t.read.length}`);
    await t.p.evaluate(() => window.__answer());
    await opened(t);
    check(t.read.join() === 'one,two' && await t.tabs() === 2, fails ? 'the question fails: both open all the same' : 'once it\'s answered, both open');
    await t.p.context().close();
  }
  // The answer was no for one of them: Save asks where to, whatever can be seen of its file by then (another PDF
  // opened from that share makes it reachable again), and doesn't say that it's gone.
  const save = async (t, n) => { await t.p.keyboard.press('Control+s'); await t.p.waitForFunction((k) => window.__saves.length > k, n); return t.p.evaluate((k) => window.__saves[k], n); };
  for (const [disk, what] of [[null, 'not reachable'], [{ mtime: 1, size: 1 }, 'reachable again, unchanged'], [{ mtime: 2, size: 2 }, 'reachable again, changed'], ['unknown', 'can\'t be told']]) {
    const t = await start({ no: ['two'] });
    await t.p.click('#recoverDlg button[value=ok]');
    await t.p.waitForFunction(() => window.__answer);
    await t.p.evaluate(() => window.__answer());
    await opened(t);
    await t.p.evaluate((d) => { window.__disk = d; }, disk);
    if (disk === null) { // (over the file itself is refused, and nothing is called signed that isn't; the changes stay)
      await t.p.evaluate(() => { window.__same = true; });
      await save(t, 0);
      await t.p.waitForTimeout(300);
      check(/“two.pdf” is the file these changes came from/.test(t.said.join()) && !/signed/.test(t.said.join()), 'not there: the copy doesn\'t replace its file, in plain words', t.said.join(' | '));
      await t.p.evaluate(() => { window.__same = false; window.__saves = []; });
      t.said.length = 0;
    }
    const where = await save(t, 0);
    check(where === 'picked' && !t.said.length && await t.p.evaluate(() => window.__keep) === '\\\\server\\jobs\\two.pdf', `not there, its file ${what}: Save opens Save As`, t.said.join(' | '));
    if (disk === null) {
      await t.p.click('#tabbar .tab:has-text("one")');
      await t.p.waitForTimeout(500);
      check(await save(t, 1) === 'there' && t.said.some((x) => /no longer where/.test(x)), 'one that\'s really gone is still said to be');
      // Out of reach isn't gone: it's said as it is, and Save doesn't write there.
      for (const [why, words] of [['unreachable', /can't reach “copy.pdf” just now/], ['there', /can't reach “copy.pdf” just now/], ['refused', /its folder has to be chosen again/], ['unknown', /can't reach “copy.pdf” just now/]]) {
        t.said.length = 0;
        await t.p.evaluate((w) => { window.__why = w; window.__saves = []; }, why);
        check(await save(t, 0) === 'picked' && t.said.length === 1 && words.test(t.said[0]) && !/no longer where/.test(t.said[0]), `${why}: said as it is, and saved as another file`, t.said.join(' | '));
      }
      t.said.length = 0;
      t.no = true;
      await t.p.evaluate(() => { window.__why = 'unreachable'; window.__saves = []; });
      await t.p.keyboard.press('Control+s');
      await t.p.waitForTimeout(1000);
      check(t.said.length === 1 && await t.p.evaluate(() => !window.__saves.length), 'unreachable, and Cancel: nothing is saved', t.said.join(' | '));
    }
    await t.p.context().close();
  }
  // The app kept the answer with the copy, and the page stopped before it opened anything.
  const kept = await start({ before: true, disk: { mtime: 1, size: 1 } });
  await kept.p.click('#recoverDlg button[value=ok]');
  await kept.p.waitForFunction(() => window.__answer);
  await kept.p.evaluate(() => window.__answer());
  await opened(kept);
  check(await save(kept, 0) === 'picked' && await kept.p.evaluate(() => window.__keep) === '\\\\server\\jobs\\two.pdf', 'answered no before the page stopped: Save opens Save As', kept.said.join(' | '));
  await kept.p.context().close();
  // Not there, saved as another PDF, changed, PlanMark stops: the copy says it's that PDF's, and still not the first one's.
  const rect = (t) => t.p.evaluate(async () => JSON.parse(await window.planmarkMCP.handle(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'create_markups', arguments: { markups: [{ type: 'rect', page: 1, rect: [100, 100, 140, 140] }] } } }), '1')));
  const copyOf = async (t, n) => { await t.p.evaluate(() => { window.__copies = []; }); await rect(t); await t.p.waitForFunction((k) => window.__copies?.some((m) => m.name === k), n, { timeout: 60000 }); return t.p.evaluate((k) => window.__copies.find((m) => m.name === k), n); };
  const A = '\\\\server\\jobs\\first.pdf', B = '\\\\server\\jobs\\two.pdf';
  const reopen = async (o) => { const t = await start({ disk: { mtime: 1, size: 1 }, ...o }); await t.p.click('#recoverDlg button[value=ok]'); await t.p.waitForFunction(() => window.__answer); await t.p.evaluate(() => window.__answer()); await opened(t); return t; };
  const kept2 = (t) => t.p.evaluate(() => [window.__keep, ...(window.__keepToo || [])].join(' + '));
  let t2 = await reopen({ no: ['two'] });
  await save(t2, 0);
  let m2 = await copyOf(t2, 'copy.pdf');
  check(m2.path === 'C:\\jobs\\copy.pdf' && m2.notOver === B && !m2.notOverToo, 'saved as another PDF and changed: the copy is that one\'s, and not for the first', JSON.stringify(m2));
  await t2.p.context().close();
  // ...and a no for that one as well: neither is replaced, now and after another stop.
  t2 = await reopen({ no: ['two'], first: A });
  check(await save(t2, 0) === 'picked' && await kept2(t2) === `${B} + ${A}`, 'a second no: Save opens Save As, and neither PDF may be replaced', await kept2(t2));
  await t2.p.context().close();
  t2 = await reopen({ no: ['two'], first: A });
  m2 = await copyOf(t2, 'two.pdf');
  check(m2.path === null && m2.notOver === B && m2.notOverToo?.join() === A, '...its next recovery copy keeps both', JSON.stringify(m2));
  await t2.p.context().close();
  // What's noted is damaged: the answers count all the same, and what can be read of it.
  for (const [what, first, want] of [['not a list', { notOver: A, notOverToo: { a: 1 } }, `${B} + ${A}`], ['things that aren\'t paths', { notOver: 5, notOverToo: [null, 7, A, {}] }, `${B} + ${A}`]]) {
    t2 = await reopen({ no: ['one', 'two'], first });
    check(await save(t2, 0) === 'picked' && await kept2(t2) === want, `${what} where PDFs are noted: a no counts`, await kept2(t2));
    await t2.p.context().close();
  }
  // ...or a yes: Save goes there, and Save As replaces neither.
  t2 = await reopen({ first: A });
  check(await save(t2, 0) === 'there', 'a yes after an earlier no: Save goes there');
  await t2.p.context().close();
  t2 = await reopen({ first: A });
  await t2.p.keyboard.press('Control+Shift+s');
  await t2.p.waitForTimeout(400);
  await t2.p.evaluate(() => [...document.querySelectorAll('dialog[open] button')].find((x) => /^Save/.test(x.textContent))?.click());
  await t2.p.waitForFunction(() => window.__saves.length);
  check(await kept2(t2) === `${A} + ${B}`, '...and Save As replaces neither', await kept2(t2));
  await t2.p.context().close();
  // PlanMark stops again before it's saved: the next copy says so too.
  const again = await start({ no: ['two'] });
  await again.p.click('#recoverDlg button[value=ok]');
  await again.p.waitForFunction(() => window.__answer);
  await again.p.evaluate(() => window.__answer());
  await opened(again);
  await again.p.evaluate(async () => JSON.parse(await window.planmarkMCP.handle(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'create_markups', arguments: { markups: [{ type: 'rect', page: 1, rect: [100, 100, 140, 140] }] } } }), '1')));
  await again.p.waitForFunction(() => window.__copies?.some((m) => m.name === 'two.pdf'), null, { timeout: 60000 });
  const meta = await again.p.evaluate(() => window.__copies.find((m) => m.name === 'two.pdf'));
  check(meta.path === null && meta.notOver === '\\\\server\\jobs\\two.pdf', 'its next recovery copy keeps the answer', JSON.stringify(meta));
  await again.p.context().close();
  const later = await start();
  await later.p.click('#recoverDlg button[value=later]');
  await later.p.waitForTimeout(700);
  check(await later.asked() === '' && !later.read.length, 'Not now: nothing is asked or read');
  const mac = await start({ win: false });
  await mac.p.click('#recoverDlg button[value=ok]');
  await opened(mac);
  check(await mac.asked() === '' && await mac.tabs() === 2, 'on a Mac: both open, nothing is asked');

  await b.close();
  console.log(failed ? `${failed} failed` : 'All passed');
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
