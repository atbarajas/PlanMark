// UI check: what's changed while a PDF is being signed or time stamped isn't lost. The keyboard, pasting and the
// menus wait; a change that comes all the same (someone's in a live session, an AI app's) stops it before anything is
// written, or, if it comes while the file is being written, stays open in a tab of its own.
// The app host is stood in for, and holds its answer (a digital ID that asks, a slow time stamp server) until told.
// Run with serve.py running: node tests/ui-sign-changes.js [one of the cases below]
const { chromium } = require('playwright');
const path = require('path');

const PDF = path.join(__dirname, '..', 'samples', 'sample-plan.pdf');
let failed = 0;
const check = (ok, name, info) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${info ? ` (${info})` : ''}`); if (!ok) failed++; };

(async () => {
  const b = await chromium.launch();
  async function start() {
    const p = await (await b.newContext({ viewport: { width: 1400, height: 900 } })).newPage();
    p.setDefaultTimeout(20000);
    const said = [];
    p.on('pageerror', (e) => { console.log('page error:', e.message); failed++; });
    p.on('dialog', async (d) => { said.push(d.message()); await d.accept(); });
    await p.addInitScript(() => {
      localStorage.setItem('planmark.styleBar', JSON.stringify('top'));
      Object.assign(window, { __saves: [], __asked: [], __deleted: 0, __hold: null, __held: null });
      const dev = async (m) => { const r = await (await fetch('/__host', { method: 'POST', body: JSON.stringify(m) })).json(); if (r.error) throw new Error(r.error); return r.result; };
      window.planmarkWinHost = {
        postMessage: async (m) => {
          if (m.cmd === window.__hold) { window.__hold = null; await new Promise((go) => { window.__held = go; }); window.__held = null; }
          if (['idList', 'idCreate', 'sign', 'verifySig', 'tsa', 'certTrust', 'idCerts', 'signRaw'].includes(m.cmd)) return dev(m);
          if (m.cmd === 'save') { window.__saves.push(m.data); window.__asked.push(m.path || null); return { name: m.name, path: '/tmp/signed.pdf' }; }
          if (m.cmd === 'recoveryDelete') window.__deleted++;
          return undefined;
        },
      };
    });
    await p.goto('http://127.0.0.1:8765/index.html');
    await p.setInputFiles('#fileInput', PDF);
    await p.waitForFunction(() => window.planmarkMCP && document.querySelector('#fileName')?.textContent.includes('sample-plan'));
    await p.waitForTimeout(1500);
    await p.evaluate(async () => { const h = window.planmarkWinHost; if (!(await h.postMessage({ cmd: 'idList' })).length) await h.postMessage({ cmd: 'idCreate', name: 'Test Engineer', email: 'pe@example.com' }); });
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
    t.begin = async (how, hold) => {
      await p.evaluate((c) => { window.__hold = c; }, hold);
      if (how === 'sign') {
        await p.evaluate(() => window.planmarkHost.command('sign'));
        const box = await p.locator('#viewer').boundingBox();
        await p.mouse.move(box.x + 400, box.y + 300); await p.mouse.down();
        await p.mouse.move(box.x + 600, box.y + 360, { steps: 5 }); await p.mouse.up();
        await p.waitForSelector('#signDlg[open]');
        await p.selectOption('#sgTsa', 'none');
        await p.click('#sgOk');
      } else {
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
    await t.p.waitForFunction(() => window.__saves.length === 2);
    check((await t.p.evaluate(() => window.__asked))[1] === null, `${what}: saving that one asks where, and doesn't go over the signed one`);
  };
  const cases = { keys: () => keys('sign'), 'keys-stamp': () => keys('stamp'), change: () => change('sign'), 'change-stamp': () => change('stamp'), late: () => late('sign'), 'late-stamp': () => late('stamp') };
  const only = process.argv.slice(2);
  const list = Object.entries(cases).filter(([k]) => !only.length || only.includes(k));
  await Promise.all([0, 1, 2].map(async () => { for (let c; (c = list.shift());) try { await c[1](); } catch (e) { failed++; console.log(`FAIL ${c[0]}: ${e.message}`); } }));
  await b.close();
  console.log(failed ? `${failed} failed` : 'All passed.');
  process.exit(failed ? 1 : 0);
})();
