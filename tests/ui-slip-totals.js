// Totals after a Slip Sheet that keeps the old sheet behind the new one. Its markups are on both sheets
// then, so every total that took the whole PDF counted the same pipe twice. C-102 of
// samples/sheet-links-test.pdf has a 100 ft pipe on pay item 1 and a pay item 2 hydrant, and its new
// revision (tests/fixtures/slip-revision.pdf) is slipped in front of it:
//   - pay estimate (this PDF, and a set whose sheet has both revisions in one PDF), priced estimate,
//     legend for every page, Markups List and summary report: 100 ft, not 200, and they say
//     what was left out; the old sheet by itself still shows what's on it
//   - the summary report's rows say which ones its totals leave out, as a spreadsheet and as a PDF
//   - an old sheet asked for by itself (the list's This page, an AI app's get_totals with a page) is added
//     up, but a filter that finds only old markups, or a current sheet with nothing on it, doesn't bring them back
//   - replaced instead of kept, and a PDF that's only old sheets: counted as always
// Run with `python3 serve.py` going, then: node tests/ui-slip-totals.js
const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');

const URL = 'http://127.0.0.1:8765/index.html';
const OLD = fs.readFileSync(path.join(__dirname, '..', 'samples', 'sheet-links-test.pdf'));
const REV = path.join(__dirname, 'fixtures', 'slip-revision.pdf');
const PAY = [{ no: '1', desc: 'Pipe', unit: 'LF', price: 10, qty: 500 }, { no: '2', desc: 'Hydrant', unit: 'EA', price: 1000, qty: 5 }];

(async () => {
  let failed = 0;
  const check = (ok, what, got) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}${ok ? '' : `: ${JSON.stringify(got)}`}`); if (!ok) failed++; };
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const browser = await chromium.launch();
  const dir = fs.mkdtempSync(path.join(__dirname, '.tmp-slip-totals-'));
  try {
    const p = await (await browser.newContext({ viewport: { width: 1400, height: 900 }, acceptDownloads: true })).newPage();
    p.setDefaultTimeout(8000);
    p.on('pageerror', (e) => check(false, 'no page error', e.message));
    p.on('dialog', (d) => d.accept());
    await p.addInitScript(() => { delete window.showSaveFilePicker; window.__out = []; });
    const later = async () => { await p.waitForTimeout(700); if (await p.$('#recoverDlg[open]')) await p.click('#recoverDlg button[value="later"]'); };
    const run = (name) => p.evaluate((n) => window.planmarkHost.command(n), name);
    const open = async (bytes) => {
      await p.goto(URL); await later();
      await p.setInputFiles('#fileInput', { name: 'Job.pdf', mimeType: 'application/pdf', buffer: Buffer.from(bytes) });
      await p.waitForSelector('.page canvas', { state: 'attached' }); await later();
    };
    await p.goto(URL); await later();
    const make = (items) => p.evaluate(async ([bytes, list, pay]) => {
      const { exportPdf } = await import('/src/pdfio.js');
      const { initFonts } = await import('/src/fonts.js');
      await initFonts();
      return [...await exportPdf(new Uint8Array(bytes), list, { payItems: pay })];
    }, [[...OLD], items, PAY]);
    const scale = (page) => ({ id: `v${page}`, type: 'viewport', pageScale: true, page, rect: [0, 0, 792, 612], name: 'Page scale', color: '#868e96', scale: { inchesPerPt: 300 / 72, display: 'ft', label: '1" = 25\'' } });
    const pipe = { id: 'pipe', type: 'measure', page: 1, pts: [[144, 300], [432, 300]], color: '#1c62b9', width: 1, opacity: 1, subject: 'Pipe', payItem: '1', payPeriod: '2026-12' };
    const hyd = { id: 'hyd', type: 'count', page: 1, pts: [[200, 250]], color: '#e03131', size: 10, opacity: 1, subject: 'Hydrant', name: 'Hydrant', payItem: '2', payPeriod: '2026-12' };
    const legend = { id: 'lg', type: 'legend', page: 0, rect: [400, 400, 600, 500], scope: 'all', color: '#000000' };
    const job = await make([scale(0), scale(1), scale(2), pipe, hyd, legend]);

    const slip = async (mode) => {
      await run('slipSheet'); await p.waitForSelector('#slipDlg[open]');
      await p.check(`input[name=slMode][value=${mode}]`);
      await p.setInputFiles('#slipInput', REV);
      await p.waitForFunction(() => document.querySelectorAll('#slRows select').length === 2);
      await p.click('#slOk');
      await p.waitForFunction(() => /Slip sheet done/.test(document.querySelector('#hint').textContent));
      await p.waitForTimeout(600);
    };
    // The pay estimate: takeoff, this month and the amount to date of both items, and its note.
    const pay = async (scope = 'doc') => {
      await run('payEstimate'); await p.waitForSelector('#payEstDlg[open]');
      await p.fill('#peMonth', '2026-12'); await p.selectOption('#peScope', scope); await p.waitForTimeout(700);
      const r = await p.evaluate(() => ({ rows: [...document.querySelectorAll('#peBody tr:not(.tot)')].map((t) => [5, 6, 10].map((i) => t.children[i].textContent)), note: document.querySelector('#peNote').textContent }));
      await p.evaluate(() => document.querySelector('#payEstDlg').close());
      return r;
    };
    const ONCE = [['100', '100', '$1,000.00'], ['1', '1', '$1,000.00']];
    const LEFT = /2 markups on superseded sheets aren’t counted/;
    const legendNow = () => p.evaluate(() => window.planmark.legendRowsOf(window.planmark.state.items.find((i) => i.type === 'legend')).map((r) => [r.name, r.count, r.qtyText]));

    await open(job);
    let r = await pay();
    check(same(r.rows, ONCE) && !LEFT.test(r.note), 'before the slip sheet: 100 ft and 1 hydrant', r);

    // ---- the old sheet kept (the default) ----
    await slip('keep');
    r = await pay();
    check(same(r.rows, ONCE), 'pay estimate, this PDF: still 100 ft and 1 hydrant', r.rows);
    check(LEFT.test(r.note), 'and it says what was left out', r.note);

    await run('estimate'); await p.waitForSelector('#estDlg[open]'); await p.waitForTimeout(400);
    check(LEFT.test(await p.textContent('#esNote')), 'the priced estimate says so too', await p.textContent('#esNote'));
    await p.click('#esAddTake'); await p.waitForTimeout(400);
    const src = await p.textContent('#esPick');
    check(/100(\.00)? LF/.test(src) && !/200(\.00)? LF/.test(src), 'priced estimate: 100 LF to pick', src.slice(0, 400));
    await p.evaluate(() => document.querySelectorAll('dialog[open]').forEach((d) => d.close()));

    const lg = (await legendNow()).filter((x) => x[0] !== 'SUPERSEDED').sort();
    check(same(lg.map((x) => x.slice(0, 2)), [['Hydrant', 1], ['Pipe', 1]]) && /^100\b/.test(lg[1][2]), 'a legend for every page: one of each, 100 ft', lg);

    await run('markupsTable'); await p.waitForTimeout(900);
    let foot = await p.evaluate(() => [document.querySelector('#mtTotals').textContent, document.querySelector('#mtCount').textContent, document.querySelector('#mtFoot').textContent]);
    check(/100\.?0* ft/.test(foot[0]) && !/200/.test(foot[0] + foot[2]), 'Markups List totals: 100 ft', foot);
    check(/\d on superseded sheets, not in the totals/.test(foot[1]), 'and its count says some rows are not added', foot[1]);

    // The summary report, as a spreadsheet, grouped by Type.
    await run('summary'); await p.waitForSelector('#summaryDlg[open]');
    await p.selectOption('#smFormat', 'csv'); await p.selectOption('#smWhich', 'all'); await p.selectOption('#smGroup', 'type');
    await p.evaluate(() => { window.__exportSink = (bytes) => { window.__csv = new TextDecoder().decode(new Uint8Array(bytes)); }; document.querySelectorAll('#smCols input').forEach((c) => { c.checked = ['page', 'subject', 'measure'].includes(c.value); }); document.querySelector('#smTotals').checked = true; });
    await p.click('#summaryDlg button[value=ok]');
    await p.waitForFunction(() => window.__csv);
    const csv = await p.evaluate(() => { delete window.__exportSink; return window.__csv; });
    const line = (k) => csv.split('\r\n').filter((l) => l.startsWith(k)).join(' / ');
    check(/\b100,ft/.test(line('Pipe total')) && /\b100,ft/.test(line('Grand total')) && !/\b200,/.test(csv), 'summary report: Pipe total and grand total 100 ft', csv);

    const rowsOut = csv.split('\r\n').filter((l) => /Superseded sheet/.test(l));
    check(/Not in the totals/.test(csv.split('\r\n')[0]) && rowsOut.some((l) => /\b100,ft/.test(l)) && rowsOut.length < csv.split('\r\n').length / 2, 'and the old pipe\'s row says it is not in them', csv);
    // The same as a PDF.
    await run('summary'); await p.waitForSelector('#summaryDlg[open]');
    await p.selectOption('#smFormat', 'pdf'); await p.selectOption('#smWhich', 'all'); await p.selectOption('#smGroup', 'type');
    await p.evaluate(() => { window.__exportSink = (bytes) => { window.__pdf = new Uint8Array(bytes); }; document.querySelectorAll('#smCols input').forEach((c) => { c.checked = ['page', 'subject', 'measure'].includes(c.value); }); document.querySelector('#smTotals').checked = true; document.querySelector('#smSnaps').checked = false; });
    await p.click('#summaryDlg button[value=ok]');
    await p.waitForFunction(() => window.__pdf);
    fs.writeFileSync(path.join(dir, 'summary.pdf'), Buffer.from(await p.evaluate(() => { delete window.__exportSink; return [...window.__pdf]; })));
    const pdfText = await p.evaluate(async () => {
      const lib = await import('/vendor/pdf.min.mjs').catch(() => window.pdfjsLib);
      const d = await lib.getDocument({ data: window.__pdf.slice() }).promise;
      let t = '';
      for (let i = 1; i <= d.numPages; i++) t += (await (await d.getPage(i)).getTextContent()).items.map((x) => x.str).join(' ');
      return t;
    });
    check(/Not in the totals/.test(pdfText) && /Superseded sheet/.test(pdfText), 'the PDF report says so too', pdfText.slice(0, 600));

    // An AI app: the whole PDF, then the old sheet by its page number.
    const ai = (args) => p.evaluate(async (a) => {
      await window.planmarkMCP.handle(JSON.stringify({ jsonrpc: '2.0', id: 0, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } } }), '1');
      const o = JSON.parse(await window.planmarkMCP.handle(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'get_totals', arguments: a } }), '1'));
      const t = JSON.parse(o.result.content.find((c) => c.type === 'text').text);
      return [t.totals.find((x) => x.subject === 'Pipe')?.quantity ?? null, !!t.superseded_left_out];
    }, args);
    check(same(await ai({}), [100, true]), 'get_totals: 100, and that some were left out', await ai({}));
    check(same(await ai({ page: 2 }), [100, false]) && same(await ai({ page: 3 }), [100, false]), 'get_totals of the new sheet, and of the old one: 100 each', [await ai({ page: 2 }), await ai({ page: 3 })]);

    // The Markups List with only old takeoff left in it: nothing to add up, unless that page is picked.
    const was = await p.evaluate(() => {
      const s = window.planmark.state;
      window.__all = s.items;
      s.items = s.items.filter((i) => i.page === 2);
      return s.items.length;
    });
    const footer = async () => { await p.evaluate(() => document.querySelector('#fPage').dispatchEvent(new Event('change', { bubbles: true }))); await p.waitForTimeout(500); return p.evaluate(() => [document.querySelector('#mtTotals').textContent + document.querySelector('#mtFoot').textContent, document.querySelector('#mtCount').textContent]); };
    foot = await footer();
    check(was > 0 && !/100/.test(foot[0]) && /on superseded sheets, not in the totals/.test(foot[1]), 'only old takeoff found on every page: not added up', foot);
    r = await pay();
    check(!/100/.test(r.rows[0][0]) && LEFT.test(r.note), 'pay estimate with nothing on the current sheets: the old pipe does not come back', r);
    await p.evaluate(() => { const s = window.planmark.state; s.items = window.__all; s.currentPage = 2; });
    await p.click('#mlFilterBtn');
    await p.selectOption('select[data-filter=page]', { label: 'This page' }); await p.waitForTimeout(500);
    foot = await footer();
    check(/100\.00 ft/.test(foot[0]) && !/not in the totals/.test(foot[1]), 'the Page column filtered to the old sheet: its 100 ft', foot);
    // Both sheets picked, with the pipe gone from the current one: its old copy doesn't come back.
    await p.evaluate(() => { const s = window.planmark.state; s.items = window.__all.filter((i) => !(i.page === 1 && i.type === 'measure')); });
    const pickPages = async (which) => {
      await p.evaluate(() => { const s = document.querySelector('select[data-filter=page]'); s.value = [...s.options].find((o) => /Choose several/.test(o.textContent)).value; s.dispatchEvent(new Event('change', { bubbles: true })); });
      await p.waitForSelector('.mlpick');
      const got = await p.evaluate((w) => [...document.querySelectorAll('.mlpick-list label')].filter((l) => { const i = l.querySelector('input'); const want = w.includes(l.textContent.trim()); if (i.checked !== want) i.click(); return want; }).length, which);
      await p.click('.mlpick [data-done]'); return got;
    };
    const n = await pickPages(['2', '3']);
    await p.selectOption('select[data-filter=type]', { label: 'Pipe' }); await p.waitForTimeout(300);
    foot = await footer();
    check(n === 2 && !/100/.test(foot[0]) && /1 on superseded sheets, not in the totals/.test(foot[1]), 'both sheets picked, only the old pipe found: not added up', [n, foot]);
    await pickPages(['3']); foot = await footer();
    check(/100\.00 ft/.test(foot[0]), 'only the old sheet picked: its 100 ft', foot);
    await p.selectOption('select[data-filter=type]', { label: 'All' });
    await p.selectOption('select[data-filter=page]', { label: 'All' });
    // The old sheet first, the current ones after it with nothing on them: a legend for every page knows they're there.
    await p.evaluate(() => { const s = window.planmark.state; s.items = window.__all.filter((i) => i.page === 2 || i.type === 'legend').map((i) => ({ ...i, page: 0 })); });
    check(!(await legendNow()).some((x) => x[0] === 'Pipe'), 'a legend, with nothing on the current sheets: no old pipe', await legendNow());
    await p.evaluate(() => { window.planmark.state.items = window.__all; });

    // The file as saved, for the set.
    const dl = p.waitForEvent('download'); await run('save');
    const kept = fs.readFileSync(await (await dl).path());
    fs.writeFileSync(path.join(dir, 'Job.pdf'), kept);

    // ---- replaced ----
    await open(job); await slip('replace');
    r = await pay();
    check(same(r.rows, ONCE) && !LEFT.test(r.note), 'replaced instead: 100 ft, nothing left out', r);

    // ---- saved and opened again; a PDF of old sheets only ----
    await open(kept);
    r = await pay();
    check(same(r.rows, ONCE) && LEFT.test(r.note), 'saved and opened again: the same', r);
    const onlyOld = await p.evaluate(async (bytes) => {
      const ops = await import('/src/pages.js');
      const { PDFDocument } = await import('/vendor/pdf-lib.esm.min.js');
      const d = await PDFDocument.load(new Uint8Array(bytes));
      for (let i = d.getPageCount() - 1; i >= 0; i--) if (i !== 2) d.removePage(i);
      return [...await d.save()];
    }, [...kept]);
    await open(onlyOld);
    r = await pay();
    check(same(r.rows, ONCE) && !LEFT.test(r.note), 'a PDF of the old sheet only: what is on it', r);

    // ---- the whole set, both revisions in one PDF ----
    const file = path.join(dir, 'Set.planmarkset');
    const v = (page, rev, more = {}) => ({ id: `v${page}`, file: 'Job.pdf', page, rev, ...more });
    fs.writeFileSync(file, JSON.stringify({ planmarkSet: 1, name: 'Whole job', payItems: PAY, sheets: [{ id: 's1', number: 'C-101', title: '', versions: [v(0, '0')] }, { id: 's2', number: 'C-102', title: '', versions: [v(2, '0', { superseded: true }), v(1, '1')] }] }));
    await p.evaluate((f) => localStorage.setItem('planmark.recentSets', JSON.stringify([f])), file);
    await p.goto(URL); await later();
    if (!await p.isVisible('#dsRecent')) await p.click('[data-ltab="sets"]');
    await p.click('#dsRecent li[data-path] .rcn');
    await p.waitForSelector('#dsList li.sheet');
    await p.locator('#dsList li.sheet').nth(1).click();
    await p.waitForSelector('.page canvas', { state: 'attached' }); await p.waitForTimeout(900);
    r = await pay('set');
    check(same(r.rows, ONCE), 'the whole set: 100 ft and 1 hydrant', r.rows);
    r = await pay('doc');
    check(same(r.rows, ONCE), 'this PDF, with the set open: the same', r.rows);
  } catch (e) { check(false, 'ran to the end', e.message); } finally {
    await browser.close(); fs.rmSync(dir, { recursive: true, force: true });
  }
  console.log(failed ? `${failed} failed` : 'all passed'); process.exit(failed ? 1 : 0);
})();
