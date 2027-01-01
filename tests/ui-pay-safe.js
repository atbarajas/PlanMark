// Pay data kept safe (owner, 2026-12-13: a file's pay data went missing twice). Opening a PDF keeps
// its pay data aside; a copy of it that comes back without some of it (pay items, markups' pay items)
// asks to put them back; a save that would leave pay data out asks first; emptying the pay items
// list asks first. Clicked through in the real app.
// Run with `python3 serve.py` going, then: node tests/ui-pay-safe.js. Exits 1 on a failure.
const { chromium } = require('playwright');

const URL = 'http://127.0.0.1:8765/index.html';
let failed = 0;
const check = (ok, name, info) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${info ? ` (${info})` : ''}`); if (!ok) failed++; };

(async () => {
  const b = await chromium.launch();
  const p = await b.newPage({ viewport: { width: 1400, height: 900 } });
  p.on('pageerror', (e) => { console.log('page error:', e.message); failed++; });
  const dialogs = []; let answers = [];
  p.on('dialog', async (d) => { dialogs.push(d.message()); if (answers.length ? answers.shift() : false) await d.accept(); else await d.dismiss(); });
  await p.goto(URL);
  await p.waitForTimeout(1000);
  const later = p.locator('button[value=later]');
  if (await later.isVisible()) { await later.click(); await p.waitForTimeout(300); }

  let n = 0;
  const call = (name, args = {}) => p.evaluate(async ([id, name, args]) => {
    const r = JSON.parse(await window.planmarkMCP.handle(JSON.stringify({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } }), '1'));
    const t = r.result.content.find((c) => c.type === 'text').text;
    if (r.result.isError) return { error: t };
    try { return JSON.parse(t); } catch { return t; }
  }, [++n, name, args]);
  await p.evaluate(() => window.planmarkMCP.handle(JSON.stringify({ jsonrpc: '2.0', id: 0, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'claude-ai', version: '1' } } }), '1'));

  // The job's PDF as saved with its pay data, and a copy of it that lost some (as another app or an
  // older PlanMark could leave it): no pay items list, and one markup off its item.
  const files = await p.evaluate(async () => {
    const { exportPdf } = await import('/src/pdfio.js');
    const { PDFDocument } = await import('/vendor/pdf-lib.esm.min.js');
    const d = await PDFDocument.create();
    d.addPage([792, 612]);
    const plain = await d.save();
    const rect = (id, x, extra) => ({ id, type: 'rect', page: 0, rect: [x, 100, x + 60, 160], color: '#ff0000', width: 2, opacity: 1, subject: 'Gate valve', layer: '', ...extra });
    const list = [{ no: '6', desc: 'Plug and abandon', unit: 'EA', price: 2000, qty: 4 }, { no: '14', desc: '8" Gate valve', unit: 'EA', price: 4000, qty: 3 }];
    const good = await exportPdf(plain, [rect('r1', 100, { payItem: '14', payPeriod: '2026-12' }), rect('r2', 300, { payItem: '6', payPeriod: '2026-12' })], { payItems: list });
    const lost = await exportPdf(plain, [rect('r1', 100, {}), rect('r2', 300, { payItem: '6', payPeriod: '2026-12' })], {});
    const month = await exportPdf(plain, [rect('r1', 100, { payItem: '14' }), rect('r2', 300, { payItem: '6', payPeriod: '2026-12' })], { payItems: list });
    return { good: [...good], lost: [...lost], month: [...month] };
  });
  const open = async (bytes) => { await p.setInputFiles('#fileInput', { name: 'Sample Ave.pdf', mimeType: 'application/pdf', buffer: Buffer.from(bytes) }); await p.waitForTimeout(2000); };

  // 1. Opened with its pay data: nothing asked, a copy kept aside.
  await open(files.good);
  check(!dialogs.length, 'opening the full file asks nothing', dialogs.join(' / '));
  const kept = await p.evaluate(() => JSON.parse(localStorage.getItem('planmark.payBackups') || '{}')['Sample Ave.pdf']);
  check(kept?.items?.length === 2 && kept.tags?.r1?.[0] === '14' && kept.tags?.r2?.[1] === '2026-12', 'its pay data is kept aside', JSON.stringify(kept)?.slice(0, 200));

  // 2. The copy that lost some: asked, put back.
  answers = [true];
  await open(files.lost);
  check(dialogs.length === 1 && /Pay data is missing/.test(dialogs[0]) && /2 pay items \(6, 14\)/.test(dialogs[0]) && /1 markup/.test(dialogs[0]), 'the copy missing pay data asks to put it back', dialogs[0]);
  const items = await call('list_pay_items');
  check(items.count === 2 && items.items.map((x) => x.no).join() === '6,14', 'the pay items are back', JSON.stringify(items).slice(0, 200));
  let marks = (await call('list_markups', { points: false })).markups;
  const r1 = marks.find((m) => m.id === 'r1');
  check(r1?.pay_item === '14' && r1.pay_period === '2026-12', 'the markup is on its pay item again, with its month', JSON.stringify(r1));
  const est = await call('get_pay_estimate', { period: '2026-12' });
  check(est.totals.to_date === 6000, 'the pay estimate adds up again ($6,000)', JSON.stringify(est.totals));

  // 3. A save that would leave pay data out asks first; Cancel doesn't save.
  dialogs.length = 0;
  await call('update_markups', { changes: [{ id: 'r1', pay_item: '' }] });
  answers = [false];
  const saved = await p.evaluate(() => window.planmarkHost.command('save'));
  await p.waitForTimeout(500);
  check(dialogs.some((m) => /This save takes pay data out/.test(m) && /the pay item on 1 markup/.test(m)), 'saving without a markup\'s pay item asks first', dialogs.join(' / '));
  marks = (await call('list_markups', { points: false })).markups;
  check(!marks.find((m) => m.id === 'r1').pay_item, 'nothing was changed back by asking', String(saved));

  // 4. Emptying the pay items list asks first; Cancel keeps it.
  dialogs.length = 0;
  p.evaluate(() => window.planmarkHost.command('payItems'));
  await p.waitForSelector('#payItemsDlg[open]');
  for (let i = 0; i < 2; i++) { await p.click('#piBody button[data-del="0"]'); await p.waitForTimeout(100); }
  answers = [false];
  await p.click('#payItemsDlg button[value=ok]');
  await p.waitForTimeout(300);
  check(dialogs.some((m) => /removes all 2 pay items/.test(m)), 'emptying the list asks first', dialogs.join(' / '));
  check((await call('list_pay_items')).count === 2, 'Cancel keeps the pay items');

  // 5. Opened again and told to leave it: asked whether to forget the kept copy (Cancel keeps it).
  dialogs.length = 0;
  answers = [false, false];
  await open(files.lost);
  check(dialogs.length === 2 && /Forget the kept copy/.test(dialogs[1]), 'leaving it as it is asks whether to forget the kept copy', dialogs.join(' / '));
  check(!!(await p.evaluate(() => JSON.parse(localStorage.getItem('planmark.payBackups') || '{}')['Sample Ave.pdf'])), 'the kept copy is still there');

  // 5b. Pay Items › Kept copies…: the kept copy listed with what's missing here; Put back brings it.
  dialogs.length = 0;
  p.evaluate(() => window.planmarkHost.command('payItems'));
  await p.waitForSelector('#payItemsDlg[open]');
  await p.click('#piKept');
  await p.waitForSelector('#payKeptDlg[open]');
  const row = await p.$eval('#pkBody', (e) => e.textContent.replace(/\s+/g, ' '));
  check(/2 pay items \(6, 14\)/.test(row) && /the pay item on 1 markup/.test(row), 'Kept copies lists the copy and what\'s missing', row.slice(0, 200));
  await p.click('#pkBody button[data-put="0"]');
  await p.waitForTimeout(300);
  check(!(await p.$('#payKeptDlg[open]')) && (await call('list_pay_items')).count === 2 && (await call('list_markups', { points: false })).markups.find((m) => m.id === 'r1')?.pay_item === '14', 'Put back: the pay items and the markup\'s item are back');

  // 6. A markup still on its pay item but without its Installed month (Bluebeam's column carries the
  // item only): asked, and the month comes back.
  dialogs.length = 0;
  answers = [true];
  await open(files.month);
  check(dialogs.length === 1 && /the pay item on 1 markup/.test(dialogs[0]) && !/pay items \(/.test(dialogs[0]), 'a lost Installed month asks too', dialogs.join(' / '));
  const back = (await call('list_markups', { points: false })).markups.find((m) => m.id === 'r1');
  check(back?.pay_item === '14' && back.pay_period === '2026-12', 'its month is back', JSON.stringify(back));

  // 6b. A fault in saving (the new file made wrong on purpose): a markup's pay item dropped, or one
  // added that isn't here. Nothing is written, it says so, and the kept copy stays as it was.
  for (const [what, change] of [['dropped', 'drop'], ['added', 'add']]) {
    dialogs.length = 0;
    answers = [];
    const keptBefore = await p.evaluate(() => localStorage.getItem('planmark.payBackups'));
    await p.evaluate((change) => {
      window.__saved = null;
      window.showSaveFilePicker = async () => ({ name: 'Sample Ave.pdf', createWritable: async () => ({ write: async (b) => { window.__saved = [...b]; }, close: async () => {} }) });
      window.__tamperSave = async (bytes) => {
        const { importPdf, exportPdf } = await import('/src/pdfio.js');
        const r = await importPdf(bytes, () => '#ff0000');
        for (const it of r.items) {
          if (change === 'drop' && it.id === 'r2') delete it.payItem;
        }
        if (change === 'add') r.items.push({ ...r.items.find((x) => x.id === 'r1'), id: 'extra', rect: [500, 100, 560, 160] }); // (a valve that isn't here, on item 14)
        return exportPdf(r.bytes, r.items, { payItems: r.payItems });
      };
    }, change);
    await p.evaluate(() => window.planmarkHost.command('save'));
    await p.waitForTimeout(2500);
    check(dialogs.some((m) => /didn't come back/.test(m) && /nothing was written/.test(m)) && !(await p.evaluate(() => window.__saved)), `a pay item ${what} in saving: nothing written, and it says so`, dialogs.join(' / ').slice(0, 300));
    check(await p.evaluate(() => localStorage.getItem('planmark.payBackups')) === keptBefore, `the kept copy is unchanged (${what})`);
  }
  await p.evaluate(() => { delete window.__tamperSave; });

  // 7. A real save (the file picker stood in for): the pay data is read back from the new file before
  // it's written, nothing is asked, and the saved file opens with all of it (a count's markers too).
  dialogs.length = 0;
  answers = [];
  const made = await call('create_markups', { markups: [{ type: 'count', page: 1, points: [[500, 300], [520, 300], [540, 300]], subject: 'Valve box', pay_item: '14', pay_period: '2026-12' }] });
  check(!made.error, 'a count on item 14', JSON.stringify(made).slice(0, 200));
  await p.evaluate(() => {
    window.__saved = null;
    window.showSaveFilePicker = async () => ({ name: 'Sample Ave.pdf', createWritable: async () => { const parts = []; return { write: async (b) => parts.push(b), close: async () => { window.__saved = [...parts[0]]; } }; } });
  });
  await p.evaluate(() => window.planmarkHost.command('save'));
  await p.waitForFunction(() => window.__saved, null, { timeout: 30000 }).catch(() => {});
  const savedBytes = await p.evaluate(() => window.__saved);
  check(!!savedBytes?.length && !dialogs.some((m) => /didn't come back/.test(m)), 'saved, its pay data checked in the new file', dialogs.join(' / '));
  const before = await call('get_pay_estimate', { period: '2026-12' });
  if (savedBytes) {
    await open(savedBytes);
    const after = await call('get_pay_estimate', { period: '2026-12' });
    check(after.totals.to_date === before.totals.to_date && after.linked_markups === before.linked_markups, 'the saved file has the same pay estimate', `${JSON.stringify(before.totals)} / ${JSON.stringify(after.totals)}`);
  }

  // 8. A PDF with no pay data: a file that would have some going in is stopped too.
  const plainPdf = await p.evaluate(async () => {
    const { exportPdf } = await import('/src/pdfio.js');
    const { PDFDocument } = await import('/vendor/pdf-lib.esm.min.js');
    const d = await PDFDocument.create();
    d.addPage([792, 612]);
    return [...await exportPdf(await d.save(), [{ id: 'q1', type: 'rect', page: 0, rect: [100, 100, 160, 160], color: '#ff0000', width: 2, opacity: 1, subject: 'Box', layer: '' }], {})];
  });
  await p.setInputFiles('#fileInput', { name: 'Plain.pdf', mimeType: 'application/pdf', buffer: Buffer.from(plainPdf) });
  await p.waitForTimeout(2000);
  dialogs.length = 0;
  answers = [];
  await p.evaluate(() => {
    window.__saved = null;
    window.__tamperSave = async (bytes) => {
      const { importPdf, exportPdf } = await import('/src/pdfio.js');
      const r = await importPdf(bytes, () => '#ff0000');
      for (const it of r.items) it.payItem = '14';
      return exportPdf(r.bytes, r.items, {});
    };
  });
  await p.evaluate(() => window.planmarkHost.command('save'));
  await p.waitForTimeout(2500);
  check(dialogs.some((m) => /has pay data/.test(m) && /nothing was written/.test(m)) && !(await p.evaluate(() => window.__saved)), 'no pay data here, some going in: nothing written', dialogs.join(' / ').slice(0, 300));
  await p.evaluate(() => { delete window.__tamperSave; });
  dialogs.length = 0;
  await p.evaluate(() => window.planmarkHost.command('save'));
  await p.waitForFunction(() => window.__saved, null, { timeout: 30000 }).catch(() => {});
  check(!!(await p.evaluate(() => window.__saved)) && !dialogs.length, 'a plain save of it goes through, nothing asked', dialogs.join(' / '));

  // 9. Two PDFs open, switching tabs (2026-12-14: each PDF's pay items weren't kept with its tab, so
  // the other PDF's list showed in front, and saving warned or saved the wrong list).
  await p.setInputFiles('#fileInput', { name: 'Two A.pdf', mimeType: 'application/pdf', buffer: Buffer.from(files.good) });
  await p.waitForTimeout(2000);
  await p.setInputFiles('#fileInput', { name: 'Two B.pdf', mimeType: 'application/pdf', buffer: Buffer.from(plainPdf) });
  await p.waitForTimeout(2000);
  const docs = (await call('list_documents')).documents;
  const idOf = (n) => docs.find((x) => x.name === n)?.id;
  check((await call('list_pay_items')).count === 0, 'the PDF without pay items shows none');
  await call('switch_document', { document: idOf('Two A.pdf') });
  check((await call('list_pay_items')).count === 2, 'back on the PDF with pay items: its 2 pay items');
  await call('set_pay_items', { items: [{ no: '20', desc: 'Paving', unit: 'SY', price: 10 }] });
  await call('switch_document', { document: idOf('Two B.pdf') });
  check((await call('list_pay_items')).count === 0, 'the other PDF still has none (the edit stayed with its own PDF)');
  await call('switch_document', { document: idOf('Two A.pdf') });
  check((await call('list_pay_items')).count === 3, 'and the edited one still has its 3');
  // Both saved (A in front, B in front), then opened again: each file has its own list.
  const saveNow = async () => {
    dialogs.length = 0;
    await p.evaluate(() => { window.__saved = null; window.showSaveFilePicker = async () => ({ name: 'x.pdf', createWritable: async () => { const parts = []; return { write: async (b) => parts.push(b), close: async () => { window.__saved = [...parts[0]]; } }; } }); });
    await p.evaluate(() => window.planmarkHost.command('save'));
    await p.waitForFunction(() => window.__saved, null, { timeout: 30000 }).catch(() => {});
    return p.evaluate(() => window.__saved);
  };
  const savedA = await saveNow();
  await call('switch_document', { document: idOf('Two B.pdf') });
  const savedB = await saveNow();
  check(!!savedA && !!savedB && !dialogs.length, 'both saved, nothing asked', dialogs.join(' / '));
  if (savedA && savedB) {
    await p.setInputFiles('#fileInput', { name: 'Two A again.pdf', mimeType: 'application/pdf', buffer: Buffer.from(savedA) });
    await p.waitForTimeout(2000);
    const a = await call('list_pay_items');
    await p.setInputFiles('#fileInput', { name: 'Two B again.pdf', mimeType: 'application/pdf', buffer: Buffer.from(savedB) });
    await p.waitForTimeout(2000);
    const bb = await call('list_pay_items');
    check(a.count === 3 && a.items.map((x) => x.no).join() === '6,14,20' && bb.count === 0, 'reopened: A has its 3 pay items, B none', `${a.items?.map((x) => x.no)} / ${bb.count}`);
  }

  await b.close();
  console.log(failed ? `${failed} failed` : 'all ok');
  process.exit(failed ? 1 : 0);
})();
