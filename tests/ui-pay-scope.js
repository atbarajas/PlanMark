// UI check: the pay estimate and the priced estimate while a drawing set is still being read. The set's
// files take a while; until they're in, nothing can be exported (it would be this PDF's quantities under the
// set's name), and only the last scope picked counts, whichever finishes first. Then all three exports have
// the set's own quantities, warning and name. Files are held where the case needs it.
// Run with serve.py running: node tests/ui-pay-scope.js
const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');

(async () => {
  let failed = 0;
  const check = (ok, what, got) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}${ok ? '' : `: ${JSON.stringify(got)}`}`); if (!ok) failed++; };
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const browser = await chromium.launch();
  const dir = fs.mkdtempSync(path.join(__dirname, '.tmp-pay-scope-'));
  try {
    const p = await (await browser.newContext({ viewport: { width: 1400, height: 900 } })).newPage();
    p.setDefaultTimeout(15000);
    p.on('pageerror', (e) => check(false, 'no page error', e.message));
    const asked = []; let answer = true;
    p.on('dialog', (d) => { asked.push(d.message()); return answer ? d.accept() : d.dismiss(); });
    // Reading the set's other file: held until let go, one at a time (or refused).
    let holding = false; let refuse = false; const waiting = [];
    await p.route('**/__host', async (route) => {
      const m = JSON.parse(route.request().postData() || '{}');
      if (m.cmd === 'fileToken' && /old\.pdf$/.test(m.path)) {
        if (refuse) { await route.fulfill({ json: { error: 'It can\'t be read.' } }); return; }
        if (holding) await new Promise((r) => waiting.push(r));
      }
      await route.continue();
    });
    const held = async (n) => { for (let i = 0; i < 100 && waiting.length < n; i++) await p.waitForTimeout(50); check(waiting.length === n, `(${n} being read)`, waiting.length); };
    const letGo = async (i = 0) => { waiting.splice(i, 1)[0](); await p.waitForTimeout(900); };
    await p.addInitScript(() => { window.__out = []; window.__exportSink = (bytes, name) => window.__out.push({ name, bytes: [...bytes] }); });
    // What was exported: { name, text (every word and number in it) }.
    const out = () => p.evaluate(async () => {
      const list = window.__out; window.__out = [];
      const { unzip } = await import('/src/xlsx.js');
      const pdfjs = await import('/vendor/pdf.min.mjs');
      return Promise.all(list.map(async ({ name, bytes }) => {
        const b = new Uint8Array(bytes);
        if (/csv$/.test(name)) return { name, text: new TextDecoder().decode(b) };
        if (/xlsx$/.test(name)) return { name, text: new DOMParser().parseFromString(new TextDecoder().decode(await unzip(b).get('xl/worksheets/sheet1.xml')), 'application/xml').documentElement.textContent };
        const doc = await pdfjs.getDocument({ data: b }).promise;
        return { name, text: (await (await doc.getPage(1)).getTextContent()).items.map((i) => i.str).join(' ') };
      }));
    });
    // A sheet with a line 4 in long at 1" = 25' (100 ft); from before: in units of 2 points, so it measures 50.
    const make = (was, extra = []) => p.evaluate(async ([o, more]) => {
      const { PDFDocument, PDFName } = await import('/vendor/pdf-lib.esm.min.js');
      const { exportPdf } = await import('/src/pdfio.js');
      const doc = await PDFDocument.create();
      const u = o ? 2 : 1;
      const pg = doc.addPage([792 / u, 612 / u]);
      if (o) pg.node.set(PDFName.of('UserUnit'), doc.context.obj(2));
      const line = { type: 'measure', page: 0, pts: [[144 / u, 300 / u], [432 / u, 300 / u]], color: '#1c62b9', width: 1, subject: 'Pipe', payItem: '1', payPeriod: '2026-12' };
      return [...await exportPdf(await doc.save(), [
        { id: 'v', type: 'viewport', pageScale: true, page: 0, rect: [0, 0, 792 / u, 612 / u], name: 'Page scale', color: '#868e96', scale: { inchesPerPt: 300 / 72, display: 'ft', label: '1" = 25\'' } },
        { id: 'l', ...line }, ...more.map((x, i) => ({ id: `x${i}`, ...line, ...x })),
      ], { payItems: [{ no: '1', desc: 'Pipe', unit: 'LF', price: 10, qty: 500 }] })];
    }, [was, extra]);
    await p.goto('http://127.0.0.1:8765/index.html');
    const old = await make(true); const right = await make(false, [{ superseded: true }]); // (a line replaced since: never counted)
    fs.writeFileSync(path.join(dir, 'old.pdf'), Buffer.from(old));
    fs.writeFileSync(path.join(dir, 'right.pdf'), Buffer.from(right));
    const file = path.join(dir, 'Set.planmarkset');
    fs.writeFileSync(file, JSON.stringify({ planmarkSet: 1, name: 'Whole job', payItems: [{ no: '1', desc: 'Pipe', unit: 'LF', price: 10, qty: 500 }], sheets: ['old', 'right'].map((f, i) => ({ id: `s${i}`, number: `C-${i + 1}`, title: '', versions: [{ id: `v${i}`, file: `${f}.pdf`, page: 0, rev: '0' }] })) }));
    const start = async (sheet = 1) => {
      await p.evaluate((f) => localStorage.setItem('planmark.recentSets', JSON.stringify([f])), file);
      await p.goto('http://127.0.0.1:8765/index.html');
      await p.waitForTimeout(800);
      if (await p.$('#recoverDlg[open]')) await p.click('#recoverDlg button[value="later"]');
      if (!await p.isVisible('#dsRecent')) await p.click('[data-ltab="sets"]');
      await p.click('#dsRecent li[data-path] .rcn');
      await p.waitForSelector('#dsList li.sheet');
      await p.locator('#dsList li.sheet').nth(sheet).click();
      await p.waitForSelector('.page canvas', { state: 'attached' });
      await p.waitForTimeout(800);
    };
    const run = (name) => p.evaluate((n) => window.planmarkHost.command(n), name);
    const pick = (id, v) => p.selectOption(id, v);
    const OUTS = ['#peCsv', '#peXlsx', '#pePdf'];
    const off = (ids) => p.evaluate((l) => l.map((i) => document.querySelector(i).disabled), ids);
    // Each button's own work run, even where the button is off.
    const press = async (ids) => { for (const b of ids) { await p.evaluate((i) => { const e = document.querySelector(i); e.onclick(new MouseEvent('click')); }, b); await p.waitForTimeout(700); } };
    const shown = async () => ({ qty: await p.textContent('#peBody tr td:nth-child(6)').catch(() => null), warn: /⚠ 1 measurement is at a scale/.test(await p.textContent('#peNote')) });
    const openDoc = async () => { // the pay estimate, on this PDF
      await run('payEstimate'); await p.waitForSelector('#payEstDlg[open]');
      await p.fill('#peMonth', '2026-12'); await pick('#peScope', 'doc'); await p.waitForTimeout(500);
      asked.length = 0;
    };

    // ---- the set still being read ----
    await start(); await openDoc();
    let got = [await shown(), await off(OUTS)];
    check(same(got, [{ qty: '100', warn: false }, [false, false, false]]), 'this PDF: 100 ft (the replaced line left out), nothing to warn about', got);
    holding = true;
    await pick('#peScope', 'set'); await held(1);
    await press(OUTS);
    got = [await off(OUTS), await out(), asked.length];
    check(same(got, [[true, true, true], [], 0]), 'the set being read: the exports wait, and give nothing', got);
    check(/Reading/.test(await p.textContent('#peBody')), 'and the window says it\'s reading', await p.textContent('#peBody'));
    await letGo();
    got = [await shown(), await off(OUTS)];
    check(same(got, [{ qty: '150', warn: true }, [false, false, false]]), 'in: 50 + 100 ft, with its warning', got);
    answer = false; await press(OUTS);
    got = [asked.length, (await out()).length];
    check(same(got, [3, 0]), 'each export asks, and Cancel makes nothing', got);
    answer = true; await press(OUTS);
    got = (await out()).map((f) => [f.name, /150/.test(f.text) && /1,?500/.test(f.text), /1,?000/.test(f.text), /csv$/.test(f.name) || /The whole set \(Whole job\)/.test(f.text)]);
    check(same(got, ['csv', 'xlsx', 'pdf'].map((x) => [`Whole job - pay estimate 2026-12.${x}`, true, false, true])), 'let through: CSV, Excel and PDF have 150 ft and $1,500, under the set\'s name', got);

    // ---- a scope picked before the last one is in ----
    await pick('#peScope', 'doc'); await p.waitForTimeout(400);
    await pick('#peScope', 'set'); await held(1);
    await pick('#peScope', 'doc'); await p.waitForTimeout(400);
    got = [await shown(), await off(OUTS)];
    check(same(got, [{ qty: '100', warn: false }, [false, false, false]]), 'back to this PDF meanwhile: its own', got);
    await letGo();
    asked.length = 0; await press(['#peCsv']);
    const [f] = await out();
    got = [await shown(), asked.length, f?.name, /,100,/.test(f?.text)];
    check(same(got, [{ qty: '100', warn: false }, 0, 'right - pay estimate 2026-12.csv', true]), 'and the set coming in late changes nothing', got);
    await pick('#peScope', 'set'); await held(1);
    await pick('#peScope', 'doc'); await pick('#peScope', 'set'); await held(2);
    await letGo(1);
    got = [await shown(), await off(OUTS)];
    check(same(got, [{ qty: '150', warn: true }, [false, false, false]]), 'the set, this PDF, the set: the last one in first', got);
    await letGo();
    got = [await shown(), await off(OUTS)];
    check(same(got, [{ qty: '150', warn: true }, [false, false, false]]), 'and the first one in last changes nothing', got);
    holding = false;

    // ---- a sheet that can't be read ----
    refuse = true;
    await pick('#peScope', 'doc'); await pick('#peScope', 'set'); await p.waitForTimeout(900);
    got = [await shown(), await p.textContent('#peNote')];
    check(got[0].qty === '100' && /⚠ Not included \(couldn't be read\): old\.pdf/.test(got[1]), 'a file that can\'t be read: the window says it isn\'t in it', got);
    refuse = false;
    await p.keyboard.press('Escape');

    // ---- the priced estimate, the same ----
    const EST = ['#esXlsx', '#esPdf', '#esPay', '#esAddTake'];
    await run('estimate'); await p.waitForSelector('#estDlg[open]');
    await pick('#esScope', 'doc'); await p.waitForTimeout(500);
    await p.click('#esAddTake'); await p.locator('#esPick').getByText('Pipe').first().click(); await p.click('#esPickAdd'); await p.waitForTimeout(300);
    await p.fill('#esBody tr:last-child input[data-k="rate"]', '10');
    const sum = async () => (await p.textContent('#esFoot tr.tot td.n')).replace(/[$,]/g, '');
    check(await sum() === '1000.00', '(this PDF priced)', await sum());
    const one = await sum();
    holding = true; asked.length = 0;
    const items = await p.evaluate(() => JSON.stringify(window.planmark.state.payItems));
    await pick('#esScope', 'set'); await held(1);
    await press(['#esXlsx', '#esPdf', '#esPay']);
    got = [await off(EST), (await out()).length, asked.length, await p.evaluate(() => JSON.stringify(window.planmark.state.payItems)) === items];
    check(same(got, [[true, true, true, true], 0, 0, true]), 'the estimate, with the set being read: no export and no pay items', got);
    await p.click('#esAddItem'); check(/Reading/.test(await p.textContent('#esNote')), 'still says it\'s reading after a row is added', await p.textContent('#esNote'));
    await letGo();
    got = [await off(EST), +(await sum()) - +one];
    check(same(got, [[false, false, false, false], 500]), 'in: the other sheet\'s 50 ft added', got);
    answer = false; await press(['#esXlsx']);
    check(asked.length === 1 && !(await out()).length, 'and its export asks about the scale', asked);
    answer = true;
    await pick('#esScope', 'doc'); await pick('#esScope', 'set'); await held(1); await pick('#esScope', 'doc'); await p.waitForTimeout(400); await letGo();
    check(await sum() === one, 'the set coming in late changes nothing there either', await sum());
    holding = false;
    await p.keyboard.press('Escape');

    // ---- the old sheet put right: 200 ft, nothing asked ----
    fs.writeFileSync(path.join(dir, 'old.pdf'), Buffer.from(old));
    await start(0);
    await p.click('#pgScale'); await p.waitForSelector('#scaleDlg[open]'); await p.click('#scaleDlg button[value="ok"]'); await p.waitForTimeout(400);
    await openDoc(); await pick('#peScope', 'set'); await p.waitForTimeout(900);
    asked.length = 0; await press(OUTS);
    got = [await shown(), asked.length, (await out()).map((x) => /200/.test(x.text) && /2,?000/.test(x.text))];
    check(same(got, [{ qty: '200', warn: false }, 0, [true, true, true]]), 'the scale put right: 200 ft and $2,000 in all three, nothing asked', got);
  } finally { await browser.close(); fs.rmSync(dir, { recursive: true, force: true }); }
  console.log(failed ? `${failed} FAILED` : 'All passed');
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
