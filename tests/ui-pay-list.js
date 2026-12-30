// Bluebeam's Pay Item pick list in a saved PDF: kept whole when PlanMark doesn't know the pay items it
// comes from (they're a drawing set's, and that set isn't open), and kept up when it does.
// Run with `python3 serve.py` going, then: node tests/ui-pay-list.js. Exits 1 on a failure.
const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');

let failed = 0;
const check = (got, want, name) => { const ok = got === want; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name} (${got}${ok ? '' : `, not ${want}`})`); if (!ok) failed++; };
const box = (id, x, more) => ({ id, type: 'rect', page: 0, rect: [x, 100, x + 60, 140], color: '#ff0000', width: 2, opacity: 1, layer: '', ...more });

(async () => {
  const b = await chromium.launch();
  const root = fs.mkdtempSync(path.join(__dirname, '.tmp-paylist-'));
  // A PDF of a set with items 101, 102 and 103, one markup on 101, as saved with its set open; then
  // opened, changed by `change`, saved, and its pick list read from the file.
  async function run(name, want, { set, own, change, on = '101' }) {
    const p = await (await b.newContext({ viewport: { width: 1400, height: 900 } })).newPage();
    p.on('pageerror', (e) => check(e.message, '', `${name}: page error`));
    p.on('dialog', (d) => d.accept());
    await p.goto('http://127.0.0.1:8765/index.html');
    await p.waitForTimeout(700);
    if (await p.$('#recoverDlg[open]')) await p.click('#recoverDlg button[value=later]');
    const file = path.join(root, `${name.replace(/\W+/g, '-')}.pdf`);
    const bytes = await p.evaluate(async ([items, payItems]) => {
      const { exportPdf } = await import('/src/pdfio.js');
      const { PDFDocument } = await import('/vendor/pdf-lib.esm.min.js');
      const d = await PDFDocument.create(); d.addPage([792, 612]);
      return [...await exportPdf(await d.save(), items, { payColumn: ['101', '102', '103'], payItems })];
    }, [[box('m1', 100, on ? { payItem: on } : {})], own?.map((no) => ({ no, desc: '', unit: 'EA', price: 1 }))]);
    fs.writeFileSync(file, Buffer.from(bytes));
    if (set) {
      const f = path.join(root, `${name.replace(/\W+/g, '-')}.planmarkset`);
      const other = path.join(root, 'other.pdf');
      fs.writeFileSync(other, Buffer.from(bytes));
      fs.writeFileSync(f, JSON.stringify({ planmarkSet: 1, name: 'S', payItems: set.nos.map((no) => ({ no, desc: '', unit: 'EA', price: 1 })), ...(set.emptied ? { payItemsEmptied: true } : {}), sheets: [{ id: 's', number: 'C-1', title: '', versions: [{ id: 'v', file: path.basename(set.its ? file : other), page: 0, rev: '0' }] }] }));
      await p.evaluate(async (q) => { const r = await (await fetch('/__host', { method: 'POST', body: JSON.stringify({ cmd: 'fileToken', path: q }) })).json(); await window.planmarkHost.open(r.result); }, f);
    }
    await p.evaluate(([x, f]) => window.planmark.openBytes(new Uint8Array(x), f.split('/').pop(), { path: f }), [bytes, file]);
    await p.waitForTimeout(400);
    await change?.(p);
    check(String(await p.evaluate(() => window.planmark.save())), 'true', `${name}: saved`);
    const got = await p.evaluate(async (x) => {
      const { PDFDocument, PDFName } = await import('/vendor/pdf-lib.esm.min.js');
      const { importPdf } = await import('/src/pdfio.js');
      const d = await PDFDocument.load(new Uint8Array(x)); const N = PDFName.of;
      let list = 'none';
      for (const e of d.catalog.lookup(N('BSIAnnotColumns'))?.asArray() || []) { const c = d.context.lookup(e); if (c.lookup(N('Name')).decodeText() === 'Pay Item') list = c.lookup(N('Items')).asArray().map((o) => o.decodeText()).join(); }
      return { list, on: (await importPdf(new Uint8Array(x), () => '#000')).items.map((i) => i.payItem).join() };
    }, [...fs.readFileSync(file)]);
    check(got.list, want, `${name}: the list in the file`);
    check(got.on.split(',')[0], on, `${name}: the markup keeps its item`);
    await p.context().close();
  }
  // Review > Pay items, every item taken out, OK.
  const empty = async (p) => {
    p.evaluate(() => window.planmarkHost.command('payItems'));
    await p.waitForSelector('#payItemsDlg[open]');
    for (let n = 0; n < 5 && await p.$('#payItemsDlg [data-del]'); n++) await p.click('#payItemsDlg [data-del]');
    await p.click('#payItemsDlg button[value=ok]'); await p.waitForTimeout(300);
  };
  const add = (no) => (p) => p.evaluate((it) => window.planmark.addItemForTest(it), box('m2', 300, no ? { payItem: no } : {}));
  try {
    await Promise.all([
      run('no set open', '101,102,103', { change: add() }),
      run('no set open, a markup on one more item', '101,102,103,200', { change: add('200') }),
      run('another set open', '101,102,103', { set: { nos: ['900'] }, change: add() }),
      run('its own set open, an item taken out', '101,103', { set: { nos: ['101', '103'], its: true }, change: add() }),
      run('its own list', '101,102', { own: ['101', '102'], change: add() }),
      run('its own list removed', '101', { own: ['101', '102'], change: empty }),
      run('its own list removed, no markup on an item', '', { own: ['101', '102'], on: '', change: empty }),
      run('its own set open, every item taken out', '101', { set: { nos: ['101', '102', '103'], its: true }, change: async (p) => { await empty(p); await add()(p); } }),
      run('its own set open, every item taken out, no markup on one', '', { set: { nos: ['101', '102', '103'], its: true }, on: '', change: async (p) => { await empty(p); await add()(p); } }),
      // (taken out another day: the set remembers)
      run('its own set open, every item taken out before', '101', { set: { nos: [], its: true, emptied: true }, change: add() }),
      // Not on purpose: a set that never had any, and OK in a Pay items window that was empty.
      run('its own set open, which has none', '101,102,103', { set: { nos: [], its: true }, change: add() }),
      run('no set open, OK in an empty Pay items window', '101,102,103', { on: '', change: async (p) => { await empty(p); await add()(p); } }),
      run('its own set open, OK in an empty Pay items window', '101,102,103', { set: { nos: [], its: true }, change: async (p) => { await empty(p); await add()(p); } }),
    ]);
  } catch (e) { check(e.message.split('\n')[0], '', 'stopped'); } finally {
    await b.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
  console.log(failed ? `${failed} failed` : 'all passed');
  process.exit(failed ? 1 : 0);
})();
