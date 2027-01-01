// UI check: Review › Plan change. C-102 of samples/sheet-links-test.pdf has a 100 ft pipe on pay item 1 and
// a hydrant on pay item 2. Its new revision goes in over it, the pipe is drawn longer, and a change order
// is priced from the two:
//   slip     Slip Sheet keeps the quantities before; edits and deletes on the old sheet don't move them;
//            Undo and Redo; typing in the window; saved and opened again; the exported PDF
//   replace  the old pages replaced: the quantities before are still there
//   approve  an approved change keeps its quantities and prices; it counts toward the next one's limit;
//            a newer revision over one not approved keeps what it had; deleting its page too
//   tabs     two PDFs open: each keeps its own plan changes
//   old      a change made afterwards from old sheets still there, or started by hand; redaction
//   set      a set's Add drawings keeps them too; one that fails to save leaves everything as it was;
//            an edit the set can't save isn't kept
//   twins    two sheets that were copies of one PDF (the same markup ids), and a scale changed to meters
//   race     files that read or save slowly, another change or set picked meanwhile, saves that fail
//   queued   edits still being saved when Add drawings starts, and it fails: the set is as its PDFs are
//   insert   a PDF's own plan changes follow their sheets when a set puts a new one in that PDF
//   locked   certified and protected PDFs, a live session
//   unread   plan changes this version can't read are left alone
//   redact   priced work redacted: its name is gone from the file, its price isn't
//   size     the new sheet on paper twice the size, by Slip Sheet and in a set: the scale goes with the drawing, so
//            nothing has changed; the day's date, late in the evening
//   unsure   blank new sheets on another paper size: asked first; Cancel changes nothing, in a PDF and in a set
//   elsewhere  another tab looked at while Slip Sheet lines up the sheets
//   late     Ctrl+Tab and Undo while the pages are being changed: this PDF stays in front, no other is touched; and a
//            changed PDF that can't be read leaves everything as it was
//   moved    the pages put in another order just as Slip Sheet starts (as many as before): not done, no sheet is replaced
//   undoing  while Undo is still loading the pages it puts back: no Slip Sheet window, no other tab, no save, no page
//            change; Undo again or Redo comes after it; and one that can't be loaded leaves everything as it was
//   merge    a set whose new revisions go into the same PDF; two at once; a later one over them
// Run with serve.py running: node tests/ui-plan-change.js [case ...]
const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');

const URL = 'http://127.0.0.1:8765/index.html';
const OLD = fs.readFileSync(path.join(__dirname, '..', 'samples', 'sheet-links-test.pdf'));
const REV = path.join(__dirname, 'fixtures', 'slip-revision.pdf');
const PAY = [{ no: '1', desc: 'Pipe', unit: 'LF', price: 10, qty: 100 }, { no: '2', desc: 'Hydrant', unit: 'EA', price: 1000, qty: 5 }];
let failed = 0;
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

(async () => {
  const browser = await chromium.launch();
  const root = fs.mkdtempSync(path.join(__dirname, '.tmp-plan-'));
  async function start(name) {
    const p = await (await browser.newContext({ viewport: { width: 1400, height: 950 }, acceptDownloads: true })).newPage();
    p.setDefaultTimeout(15000);
    const check = (ok, what, got) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${what}${ok ? '' : `: ${JSON.stringify(got)}`}`); if (!ok) failed++; };
    p.on('pageerror', (e) => check(false, 'no page error', e.message));
    const said = [];
    p.on('dialog', (d) => { said.push(d.message()); if (t.no?.test(d.message())) return d.dismiss(); return d.accept(d.type() === 'prompt' ? d.defaultValue() : undefined); });
    await p.addInitScript(() => { delete window.showSaveFilePicker; window.__exportSink = (bytes, n) => { window.__out = { n, bytes: [...bytes] }; }; });
    const later = async () => { await p.waitForTimeout(500); if (await p.$('#recoverDlg[open]')) await p.click('#recoverDlg button[value="later"]'); };
    const run = (cmd) => p.evaluate((n) => window.planmarkHost.command(n), cmd);
    await p.goto(URL); await later();
    const t = { p, check, said, run, later };
    t.make = (items) => p.evaluate(async ([bytes, list, pay]) => {
      const { exportPdf } = await import('/src/pdfio.js');
      const { initFonts } = await import('/src/fonts.js');
      await initFonts();
      return [...await exportPdf(new Uint8Array(bytes), list, { payItems: pay })];
    }, [[...OLD], items, PAY]);
    t.open = async (bytes, file = 'Job.pdf') => {
      await p.setInputFiles('#fileInput', { name: file, mimeType: 'application/pdf', buffer: Buffer.from(bytes) });
      await p.waitForFunction((n) => window.planmark.state.fileName === n && window.planmark.state.pages.length, file);
      await later();
    };
    t.slip = async (mode = 'keep', file = REV) => {
      await p.evaluate(() => { document.querySelector('#hint').textContent = ''; });
      await run('slipSheet'); await p.waitForSelector('#slipDlg[open]');
      await p.check(`input[name=slMode][value=${mode}]`);
      await p.setInputFiles('#slipInput', file);
      await p.waitForFunction(() => document.querySelectorAll('#slRows select').length === 2);
      await p.click('#slOk');
      await p.waitForFunction(() => /Slip sheet done/.test(document.querySelector('#hint').textContent));
    };
    // The pipe on a page, drawn `ft` long (4 points a foot... 72 points is 25 ft).
    t.pipe = (page, ft) => p.evaluate(([pg, f]) => { const s = window.planmark.state; const m = s.items.find((i) => i.page === pg && i.subject === 'Pipe'); m.pts = [m.pts[0], [m.pts[0][0] + f * 2.88, m.pts[0][1]]]; window.planmark.markDirty(); }, [page, ft]);
    // The window's rows: [item, before, after, change, amount], its total and the check's last column.
    t.look = async (stay = false) => {
      if (!await p.$('#planDlg[open]')) { await run('planChange'); await p.waitForSelector('#planDlg[open]'); }
      await p.waitForTimeout(250);
      const r = await p.evaluate(() => {
        const c = (tr, l) => l.map((i) => tr.children[i]?.textContent.trim());
        return {
          items: [...document.querySelectorAll('#pcItems tr:not(.tot)')].map((tr) => c(tr, [0, 3, 4, 5, 7])), total: document.querySelector('#pcTotal').textContent, open: document.querySelector('#pcOpen').textContent,
          checks: [...document.querySelectorAll('#pcCheck tr')].map((tr) => c(tr, [0, 4, 6, 8])), notes: document.querySelector('#pcNotes').textContent, none: !document.querySelector('#pcNone').hidden,
          picks: [...document.querySelectorAll('#pcPick option')].map((o) => o.textContent), work: [...document.querySelectorAll('#pcWork tr')].map((tr) => [...tr.querySelectorAll('input')].map((i) => i.value)),
        };
      });
      if (!stay) await t.close();
      return r;
    };
    t.close = () => p.evaluate(() => document.querySelectorAll('dialog[open]').forEach((d) => d.close()));
    t.type = async (sel, text) => { await p.fill(sel, text); await p.press(sel, 'Tab'); await p.waitForTimeout(150); };
    t.plan = () => p.evaluate(() => window.planmark.state.planChanges);
    t.saved = async () => { const dl = p.waitForEvent('download'); await run('save'); return fs.readFileSync(await (await dl).path()); };
    return t;
  }
  const scale = (page) => ({ id: `v${page}`, type: 'viewport', pageScale: true, page, rect: [0, 0, 792, 612], name: 'Page scale', color: '#868e96', scale: { inchesPerPt: 300 / 72, display: 'ft', label: '1" = 25\'' } });
  const pipe = { id: 'pipe', type: 'measure', page: 1, pts: [[144, 300], [432, 300]], color: '#1c62b9', width: 1, opacity: 1, subject: 'Pipe', payItem: '1' };
  const hyd = { id: 'hyd', type: 'count', page: 1, pts: [[200, 250]], color: '#e03131', size: 10, opacity: 1, subject: 'Hydrant', name: 'Hydrant', payItem: '2' };
  const JOB = [scale(0), scale(1), scale(2), pipe, hyd];
  const ROW = [['1', '100', '130', '+30', '+$300.00']];

  const cases = {
    slip: async () => {
      const t = await start('slip'); const { p, check } = t;
      await t.open(await t.make(JOB));
      check((await t.look()).none, 'no plan changes to begin with');
      await t.slip();
      check(/quantities before the change were kept/.test(await p.textContent('#hint')), 'the slip sheet says they were kept');
      let r = await t.look();
      check(r.picks.length === 1 && /C-102|page 2/.test(r.picks[0]) && r.total === 'Total: $0.00', 'one plan change, nothing changed yet', r);
      await t.pipe(1, 130);
      r = await t.look();
      check(same(r.items, ROW) && r.total === 'Total: +$300.00', 'the new pipe is 30 ft longer: +$300', r);
      // The old sheet's pipe changed, then everything on it deleted: what was before stays.
      await t.pipe(2, 40);
      check(same((await t.look()).items, ROW), 'the old sheet\'s pipe made shorter: still 100 before', null);
      await p.evaluate(() => { const s = window.planmark.state; s.items = s.items.filter((i) => i.page !== 2 || i.superseded); window.planmark.markDirty(); });
      r = await t.look(true);
      check(same(r.items, ROW), 'the old sheet\'s markups deleted: still 100 before', r);
      // Typed straight on, box to box, as people do.
      await p.click('#pcTitle'); await p.keyboard.type('Longer <b>pipe</b>'); await p.keyboard.press('Tab'); await p.keyboard.type('RFI 14'); await p.keyboard.press('Tab'); await p.keyboard.type('25'); await p.keyboard.press('Enter');
      r = await t.look(true);
      let c = (await t.plan());
      check(c.list[0].title === 'Longer <b>pipe</b>' && c.list[0].reason === 'RFI 14' && c.limit === 25, 'typed from box to box: nothing lost', [c.list[0].title, c.list[0].reason, c.limit]);
      check(same(r.checks, [['1', '0', '130', '5 LF past the limit']]) && /1 item past the contract's 25% limit/.test(r.open), '30 over a bid of 100: past 125%', r);
      await p.fill('#pcReason', 'RFI 15'); await p.keyboard.press('Escape'); await p.waitForTimeout(200);
      check((await t.plan()).list[0].reason === 'RFI 15', 'closed with Esc while typing: kept', (await t.plan()).list[0].reason);
      await t.look(true); await p.fill('#pcReason', 'RFI 14'); await p.press('#pcReason', 'Tab'); c = await t.plan();
      await p.click('#pcAdd'); await p.keyboard.type('Traffic control'); await p.keyboard.press('Tab');
      await t.type('#pcWork tr:last-child td:nth-child(5) input', '$1,250');
      r = await t.look(true);
      check(r.total === 'Total so far: +$1,550.00' && r.work[0][0] === 'Traffic control', 'typed work at its agreed price', r);
      // The PDF.
      await p.click('#pcPdf'); await p.waitForFunction(() => window.__out);
      const out = await p.evaluate(async () => {
        const d = await (await import('/vendor/pdf.min.mjs')).getDocument({ data: new Uint8Array(window.__out.bytes) }).promise;
        const pages = [];
        for (let i = 1; i <= d.numPages; i++) { const pg = await d.getPage(i); pages.push([(await pg.getTextContent()).items.map((x) => x.str).join(' '), (await pg.getOperatorList()).fnArray.filter((f) => f === 85).length]); }
        return { n: window.__out.n, pages };
      });
      const text = out.pages.map((x) => x[0]).join(' ');
      check(out.n === 'Job - plan change 1.pdf' && out.pages.length === 4, 'the PDF: its name and 4 pages', [out.n, out.pages.length]);
      check(['Longer <b>pipe</b>', 'RFI 14', '+$300.00', '+$1,550.00', 'Traffic control', '5 LF past 125%', 'BEFORE', 'AFTER'].every((w) => text.includes(w)), 'and what it says', text);
      check(same(out.pages.map((x) => x[1]), [0, 0, 2, 1]), 'two pictures before and after, one of what moved', out.pages.map((x) => x[1]));
      await t.close();
      // Undo, one step at a time, back to before the slip sheet, and forward again.
      let n = 0;
      while ((await t.plan()) && n++ < 20) { await t.run('undo'); await p.waitForTimeout(150); }
      check(n < 20 && await p.waitForFunction(() => window.planmark.state.pages.length === 3, null, { timeout: 10000 }).then(() => true, () => false), 'undone with the slip sheet', n);
      for (let i = 0; i < n; i++) { await t.run('redo'); await p.waitForTimeout(150); }
      await p.waitForTimeout(400);
      check(same(await t.plan(), { ...c, list: [{ ...c.list[0], extra: (await t.plan())?.list[0].extra }] }) && (await t.plan()).list[0].extra[0]?.price === 1250, 'and back with redo', await t.plan());
      const kept = await t.plan();
      const file = await t.saved();
      await p.goto(URL); await t.later(); await t.open(file);
      check(same(await t.plan(), kept), 'saved and opened again: the same', null);
      // All deleted: gone from the file too.
      await t.look(true); await p.click('#pcDelete'); await p.waitForTimeout(300);
      check((await t.look()).none, 'deleted');
      await t.run('undo'); await p.waitForTimeout(300);
      check((await t.look()).picks.length === 1, 'and back with Undo');
    },
    replace: async () => {
      const t = await start('replace'); const { check } = t;
      await t.open(await t.make(JOB)); await t.slip('replace'); await t.pipe(1, 130);
      const r = await t.look(true);
      check(same(r.items, ROW), 'the old sheet is gone, its quantities aren\'t', r);
      await t.p.click('#pcAgain'); await t.p.waitForTimeout(200);
      check(/aren't here any more/.test(t.said.at(-1)) && same((await t.look(true)).items, ROW), 'nothing to measure again', t.said);
      await t.p.click('#pcPdf'); await t.p.waitForFunction(() => window.__out);
      check((await t.p.evaluate(() => window.__out.bytes.length)) > 5000, 'the PDF is made without a picture of it');
    },
    approve: async () => {
      const t = await start('approve'); const { p, check } = t;
      await t.open(await t.make(JOB)); await t.slip(); await t.pipe(1, 120);
      await t.look(true); await t.type('#pcLimit', '25'); await p.check('#pcOk'); await p.waitForTimeout(300); await t.close();
      await t.pipe(1, 500);
      await p.evaluate(() => { window.planmark.state.payItems[0].price = 99; });
      let r = await t.look();
      check(same(r.items, [['1', '100', '120', '+20', '+$200.00']]) && /approved/.test(r.picks[0]), 'approved: its quantity and price stay', r);
      await t.pipe(1, 120);
      await p.evaluate(() => { window.planmark.state.payItems[0].price = 10; });
      await t.slip(); await t.pipe(1, 130);
      r = await t.look();
      check(r.picks.length === 2 && same(r.items, [['1', '120', '130', '+10', '+$100.00']]), 'the next revision starts from 120', r);
      check(same(r.checks, [['1', '+20', '130', '5 LF past the limit']]), 'and the earlier change counts toward the limit', r.checks);
      await t.slip(); await t.pipe(1, 300);
      r = await t.look(true);
      check(same(r.items, [['1', '130', '300', '+170', '+$1,700.00']]), 'a third one over it', r);
      await p.selectOption('#pcPick', { index: 1 }); await p.waitForTimeout(300);
      r = await t.look();
      check(same(r.items, [['1', '120', '130', '+10', '+$100.00']]) && /still newer revision went in/.test(r.notes), 'the second, not approved, keeps what it had', r);
      // The third one's new sheet deleted: what it had stays.
      await p.evaluate(() => window.planmark.deletePagesForTest([1])); await p.waitForTimeout(900);
      r = await t.look();
      check(same(r.items, [['1', '130', '300', '+170', '+$1,700.00']]) && /taken out of the PDF/.test(r.notes), 'its page deleted: its quantities stay', r);
      const sheets = (await t.plan()).list.map((c) => c.sheets[0]);
      check(sheets[2].page === null && sheets[1].page === 1 && sheets[0].page === 2, 'the other changes follow their pages', sheets);
    },
    tabs: async () => {
      const t = await start('tabs'); const { p, check } = t;
      await t.open(await t.make(JOB)); await t.slip(); await t.pipe(1, 130);
      await t.open(await t.make(JOB), 'Other.pdf');
      check((await t.look()).none, 'the other PDF has none');
      const back = await p.evaluate(() => { const n = [...document.querySelectorAll('.tab')].find((e) => /Job\.pdf/.test(e.textContent)); n?.click(); return !!n; });
      await p.waitForFunction(() => window.planmark.state.fileName === 'Job.pdf');
      check(back && same((await t.look()).items, ROW), 'the first still has its own', back);
    },
    old: async () => {
      const t = await start('old'); const { p, check } = t;
      await t.open(await t.make(JOB)); await t.slip(); await t.pipe(1, 130);
      await p.evaluate(() => { window.planmark.state.planChanges = null; }); // (as a PDF slip-sheeted before there were plan changes)
      await t.look(true); await p.click('#pcNew'); await p.waitForSelector('#pnDlg[open]');
      check(await p.isChecked('[name=pnHow][value=old]') && await p.locator('#pnList input').count() === 1, 'the old sheet is offered');
      await p.click('#pnAll'); await p.click('#pnOk'); await p.waitForTimeout(400);
      let r = await t.look(true);
      check(same(r.items, ROW), 'made from the old sheet still there', r);
      // By hand: now, then changed.
      await p.click('#pcNew'); await p.check('[name=pnHow][value=now]'); await p.click('#pnAll'); await p.click('#pnOk'); await p.waitForTimeout(400); await t.close();
      await t.pipe(1, 150);
      r = await t.look(true);
      check(r.picks.length === 2 && same(r.items, [['1', '130', '150', '+20', '+$200.00']]), 'started by hand, then the pipe drawn longer', r);
      // The old sheet's takeoff put right, and measured again.
      await t.close(); await t.pipe(2, 90); await t.look(true);
      await p.selectOption('#pcPick', { index: 0 }); await p.waitForTimeout(300); await p.click('#pcAgain'); await p.waitForTimeout(300);
      check(same((await t.look()).items, [['1', '90', '150', '+60', '+$600.00']]), 'measured again: 90 before', null);
      // Redacted over the pipe: its name and shape go from what was kept.
      await p.evaluate(() => { const s = window.planmark.state; s.items.push({ id: 'rd', type: 'redact', page: 1, quads: [[[100, 320], [500, 320], [500, 280], [100, 280]]], color: '#000000' }); });
      await t.run('applyRedactions'); await p.waitForSelector('#redactDlg[open]'); await p.uncheck('#rdCopy').catch(() => {}); await p.click('#redactDlg button[value=ok]');
      await p.waitForFunction(() => /^Redacted/.test(document.querySelector('#hint').textContent), null, { timeout: 30000 });
      const names = (await t.plan()).list.map((c) => c.before.filter((x) => x.no === '1').map((x) => [x.name, !!x.g, Math.round(x.v)]));
      check(same(names, [[['Redacted', false, 90]], [['Redacted', false, 130]]]), 'redacted: the words and shape go, the quantity stays', names);
    },
    set: async () => {
      const t = await start('set'); const { p, check, said } = t;
      fs.writeFileSync(path.join(root, 'Job.pdf'), Buffer.from(await t.make(JOB)));
      fs.copyFileSync(REV, path.join(root, 'New.pdf'));
      const file = path.join(root, 'Whole.planmarkset');
      const v = (page) => ({ id: `v${page}`, file: 'Job.pdf', page, rev: '0' });
      fs.writeFileSync(file, JSON.stringify({ planmarkSet: 1, name: 'Whole job', payItems: PAY, sheets: [{ id: 's1', number: 'C-101', title: '', versions: [v(0)] }, { id: 's2', number: 'C-102', title: '', versions: [v(1)] }] }));
      const onDisk = () => JSON.parse(fs.readFileSync(file, 'utf8'));
      const refuse = { on: false };
      await p.route('**/__host', async (route) => {
        const m = JSON.parse(route.request().postData() || '{}');
        if (refuse.on && m.cmd === 'saveFile' && /planmarkset$/.test(m.path || m.name || '')) { await route.fulfill({ json: { error: 'The disk is full.' } }); return; }
        await route.continue();
      });
      await p.evaluate((f) => { localStorage.setItem('planmark.recentSets', JSON.stringify([f])); }, file);
      await p.goto(URL); await t.later();
      await p.evaluate((f) => { window.__devSetPath = f; }, file);
      if (!await p.isVisible('#dsRecent')) await p.click('[data-ltab="sets"]');
      await p.click('#dsRecent li[data-path] .rcn'); await p.waitForSelector('#dsList li.sheet');
      const add = async () => {
        await p.evaluate((f) => { window.__devPick = () => [f]; document.querySelector('#hint').textContent = ''; }, path.join(root, 'New.pdf'));
        await p.click('#dsAdd'); await p.waitForSelector('#addDlg[open]'); await p.uncheck('#daReport', { force: true }).catch(() => {});
        const rows = await p.locator('#daRows tr').count();
        for (let i = 1; i <= rows; i++) { const s = p.locator(`#daRows tr:nth-child(${i}) [data-f="rev"]`); if (await s.count() && !(await s.inputValue())) { await s.fill('1'); await s.press('Tab'); } }
        const n = said.length;
        await p.click('#addDlg button[value="ok"]');
        for (let i = 0; i < 300 && said.length === n && !/^Added/.test(await p.textContent('#hint')); i++) await p.waitForTimeout(50);
        await p.waitForTimeout(300);
      };
      for (let i = 0; i < 100 && !onDisk().catRules; i++) await p.waitForTimeout(50); // (a set gets its category rules when it's first opened)
      const was = fs.readFileSync(file, 'utf8');
      refuse.on = true; await add(); refuse.on = false;
      check(/disk is full/.test(said.at(-1)) && fs.readFileSync(file, 'utf8') === was && (await t.look()).none, 'the set can\'t be saved: no plan change either', said.at(-1));
      await add();
      check(/quantities before the change were kept/.test(await p.textContent('#hint')), 'Add drawings says they were kept', await p.textContent('#hint'));
      const c = onDisk().planChanges?.list[0];
      check(c && c.before.length === 2 && c.before.every((r) => r.to) && c.sheets.some((x) => x.name === 'C-102' && x.oldVer === 'v1' && x.ver), 'and they\'re in the set file', c);
      let r = await t.look(true);
      check(r.picks.length === 1 && r.total === 'Total: $0.00', 'nothing changed yet', r);
      await t.close();
      // The new sheet's own PDF, its pipe drawn longer.
      const ver = onDisk().sheets.find((s) => s.number === 'C-102').versions.at(-1);
      await p.locator('#dsList li.sheet').nth(1).click(); await p.waitForFunction((f) => window.planmark.state.fileName === f, path.basename(ver.file)); await p.waitForTimeout(500);
      await t.pipe(ver.page, 130);
      r = await t.look(true);
      check(same(r.items, ROW), 'the whole set: the new pipe is 30 ft longer', r);
      await p.evaluate(() => { window.__out = null; }); await p.click('#pcPdf'); await p.waitForFunction(() => window.__out);
      check((await p.evaluate(() => window.__out.n)) === 'Whole job - plan change 1.pdf', 'its PDF has the set\'s name');
      await t.type('#pcTitle', 'Kept');
      for (let i = 0; i < 40 && onDisk().planChanges.list[0].title !== 'Kept'; i++) await p.waitForTimeout(50);
      check(onDisk().planChanges.list[0].title === 'Kept', 'the title is saved in the set at once');
      refuse.on = true; await t.type('#pcTitle', 'Lost'); await p.waitForTimeout(500); refuse.on = false;
      check(/couldn't be saved in the set/.test(said.at(-1)) && await p.inputValue('#pcTitle') === 'Kept' && onDisk().planChanges.list[0].title === 'Kept', 'one that can\'t be saved says so, and shows what is', [said.at(-1), await p.inputValue('#pcTitle')]);
      // A redaction of one of its sheets says that the set keeps names of its own.
      await t.close();
      await p.evaluate((pg) => { const s = window.planmark.state; s.items.push({ id: 'rd', type: 'redact', page: pg, quads: [[[100, 320], [500, 320], [500, 280], [100, 280]]], color: '#000000' }); }, ver.page);
      await t.run('applyRedactions'); await p.waitForSelector('#redactDlg[open]');
      check(await p.isVisible('#rdSet'), 'redacting its sheet: says the set isn\'t redacted'); await t.close();
    },
    size: async () => {
      const t = await start('size'); const { p, check, said } = t;
      const big = path.join(root, 'Big.pdf');
      fs.writeFileSync(big, Buffer.from(await p.evaluate(async (bytes) => {
        const { PDFDocument } = await import('/vendor/pdf-lib.esm.min.js');
        const d = await PDFDocument.load(new Uint8Array(bytes));
        for (const g of d.getPages()) g.scale(2, 2);
        return [...await d.save()];
      }, [...fs.readFileSync(REV)])));
      const told = () => said.filter((m) => /1" = 25' is now 1" = 12\.5'/.test(m) && /C-102/.test(m)).length;
      const job = await t.make(JOB);
      await t.open(job); await t.slip('keep', big);
      let r = await t.look();
      check(r.total === 'Total: $0.00', 'Slip Sheet: nothing changed, so no change in price', r);
      check(told() === 1, 'and the new scale is said', said);
      const now = await p.evaluate(() => window.planmark.state.items.filter((i) => i.type === 'viewport').map((v) => [v.page, v.scale.label]));
      check(same(now.filter((x) => x[0] === 1 || x[0] === 2).sort(), [[1, '1" = 12.5\''], [2, '1" = 25\'']]), 'the old sheet keeps its own', now);
      // Stretched more one way, with a curved pipe and known coordinates.
      const wide = path.join(root, 'Wide.pdf');
      fs.writeFileSync(wide, Buffer.from(await p.evaluate(async (bytes) => {
        const { PDFDocument } = await import('/vendor/pdf-lib.esm.min.js');
        const d = await PDFDocument.load(new Uint8Array(bytes));
        for (const g of d.getPages()) g.scale(1, 1.5);
        return [...await d.save()];
      }, [...fs.readFileSync(REV)])));
      await t.open(await t.make(JOB.map((i) => (i.type === 'viewport' ? { ...i, coords: { a: { pt: [0, 0], e: 1000, n: 1000 }, b: { pt: [100, 0], e: 1100, n: 1000 } } } : i.id === 'pipe' ? { ...i, type: 'polylength', bend: [0.4] } : i))));
      await t.slip('keep', wide); r = await t.look();
      check(r.total === 'Total: $0.00', 'a stretched sheet with a curved pipe: no change in price', r);
      check(said.some((m) => /set its coordinates again/.test(m) && /were left off/.test(m)), 'and it says the coordinates were left off', said.at(-1));
      const left = await p.evaluate(() => window.planmark.state.items.filter((i) => i.type === 'viewport' && i.page === 1).map((v) => !!v.coords));
      check(left.length && !left[0], 'they are', left);
      // A set, its clock in California, in the evening.
      const dir = path.join(root, 'size'); fs.mkdirSync(dir);
      fs.writeFileSync(path.join(dir, 'Job.pdf'), Buffer.from(job)); fs.copyFileSync(big, path.join(dir, 'New.pdf'));
      const file = path.join(dir, 'Size.planmarkset');
      fs.writeFileSync(file, JSON.stringify({ planmarkSet: 1, name: 'Size', payItems: PAY, sheets: [{ id: 's2', number: 'C-102', title: '', versions: [{ id: 'v1', file: 'Job.pdf', page: 1, rev: '0' }] }] }));
      const cdp = await p.context().newCDPSession(p); await cdp.send('Emulation.setTimezoneOverride', { timezoneId: 'America/Los_Angeles' });
      await p.clock.setSystemTime(new Date('2027-01-01T05:40:00Z'));
      await p.evaluate((f) => { localStorage.setItem('planmark.recentSets', JSON.stringify([f])); window.planmark.state.dirty = false; }, file);
      await p.goto(URL); await t.later();
      await p.evaluate(([f, n]) => { window.__devSetPath = f; window.__devPick = () => [n]; }, [file, path.join(dir, 'New.pdf')]);
      if (!await p.isVisible('#dsRecent')) await p.click('[data-ltab="sets"]');
      await p.click('#dsRecent li[data-path] .rcn'); await p.waitForSelector('#dsList li.sheet');
      await p.click('#dsAdd'); await p.waitForSelector('#addDlg[open]'); await p.uncheck('#daReport', { force: true });
      check(await p.inputValue('#daDate') === '2026-12-31', 'the issue date is the day here', await p.inputValue('#daDate'));
      for (const s of await p.locator('#daRows [data-f="rev"]').all()) if (!(await s.inputValue())) { await s.fill('1'); await s.press('Tab'); }
      await p.click('#addDlg button[value="ok"]');
      await p.waitForFunction(() => /^Added/.test(document.querySelector('#hint').textContent)); await p.waitForTimeout(300);
      r = await t.look();
      check(r.total === 'Total: $0.00', 'Add drawings: nothing changed either', r);
      check(told() === 2, 'and it says the new scale', said);
      // The report after it can't be written: the drawings are in, and the new scale is still said.
      const half = path.join(dir, 'Half.pdf');
      fs.writeFileSync(half, fs.readFileSync(REV));
      await p.evaluate((n) => { window.__devPick = () => [n]; }, half);
      await p.route('**/__host', async (route) => { if (/Revision Report/.test(route.request().postData() || '') && /"cmd":"(save|saveFile|writePath|writeFile)"/.test(route.request().postData())) await route.abort(); else await route.continue(); });
      await p.click('#dsAdd'); await p.waitForSelector('#addDlg[open]'); await p.check('#daReport', { force: true });
      for (const s of await p.locator('#daRows [data-f="rev"]').all()) { await s.fill('2'); await s.press('Tab'); }
      const n = said.length; await p.click('#addDlg button[value="ok"]');
      for (let i = 0; i < 200 && said.length < n + 2; i++) await p.waitForTimeout(50);
      check(said.slice(n).some((m) => /Couldn't finish/.test(m) && /were added/.test(m)) && said.slice(n).some((m) => /is now 1" = 25'/.test(m)), 'the report fails: the new scale is said all the same', said.slice(n));
    },
    // Another paper size, and nothing on the new sheets says how the drawing was put on it: asked before anything changes.
    unsure: async () => {
      const t = await start('unsure'); const { p, check, said } = t;
      const ASK = /can't tell where the drawing is/;
      const asked = () => said.filter((m) => ASK.test(m)).length;
      const odd = path.join(root, 'Odd.pdf');
      fs.writeFileSync(odd, Buffer.from(await p.evaluate(async () => {
        const { PDFDocument } = await import('/vendor/pdf-lib.esm.min.js');
        const d = await PDFDocument.create(); for (let i = 0; i < 2; i++) d.addPage([1000, 612]);
        return [...await d.save()];
      })));
      const job = await t.make(JOB); await t.open(job);
      const state = () => p.evaluate(() => { const s = window.planmark.state; return JSON.stringify([s.pages.length, s.items, s.planChanges || null, s.dirty]); });
      const was = await state();
      t.no = ASK;
      await p.evaluate(() => window.planmarkHost.command('slipSheet')); await p.waitForSelector('#slipDlg[open]');
      await p.check('input[name=slMode][value=keep]'); await p.setInputFiles('#slipInput', odd);
      await p.waitForFunction(() => document.querySelectorAll('#slRows select').length === 2);
      const byOrder = async () => { for (const [i, v] of [[0, '0'], [1, '1']]) await p.locator('#slRows select').nth(i).selectOption(v); };
      await byOrder(); await p.click('#slOk');
      for (let i = 0; i < 200 && !asked(); i++) await p.waitForTimeout(50);
      await p.waitForTimeout(400);
      check(asked() === 1, 'Slip Sheet asks first', said);
      check(await state() === was, 'Cancel: the PDF, its markups and prices are as they were');
      await t.close(); t.no = null;
      await p.evaluate(() => window.planmarkHost.command('slipSheet')); await p.waitForSelector('#slipDlg[open]');
      await p.setInputFiles('#slipInput', odd);
      await p.waitForFunction(() => document.querySelectorAll('#slRows select').length === 2);
      await byOrder(); await p.click('#slOk');
      await p.waitForFunction(() => /Slip sheet done/.test(document.querySelector('#hint').textContent));
      check(asked() === 2 && /check where the markups are/.test(await p.textContent('#hint')), 'OK: copied, and it says to check them', [said, await p.textContent('#hint')]);
      // A set: both ways of adding, cancelled. Not one file changes.
      for (const place of ['own', 'merge']) {
        const dir = path.join(root, `unsure-${place}`); fs.mkdirSync(dir);
        fs.writeFileSync(path.join(dir, 'Job.pdf'), Buffer.from(job)); fs.copyFileSync(odd, path.join(dir, 'New.pdf'));
        const file = path.join(dir, 'U.planmarkset');
        fs.writeFileSync(file, JSON.stringify({ planmarkSet: 1, name: 'U', payItems: PAY, sheets: [{ id: 's2', number: 'C-102', title: '', versions: [{ id: 'v1', file: 'Job.pdf', page: 1, rev: '0' }] }] }));
        await p.evaluate((f) => { localStorage.setItem('planmark.recentSets', JSON.stringify([f])); window.planmark.state.dirty = false; }, file);
        await p.goto(URL); await t.later();
        await p.evaluate(([f, n]) => { window.__devSetPath = f; window.__devPick = () => [n]; }, [file, path.join(dir, 'New.pdf')]);
        if (!await p.isVisible('#dsRecent')) await p.click('[data-ltab="sets"]');
        await p.click('#dsRecent li[data-path] .rcn'); await p.waitForSelector('#dsList li.sheet');
        const files = () => ['Job.pdf', 'New.pdf'].map((f) => fs.readFileSync(path.join(dir, f)).toString('base64')).join() + JSON.stringify(JSON.parse(fs.readFileSync(file, 'utf8')).sheets);
        const before = files();
        const add = async () => {
          await p.click('#dsAdd'); await p.waitForSelector('#addDlg[open]'); await p.uncheck('#daReport', { force: true });
          await p.check(`#addDlg input[value=${place}]`, { force: true });
          const id = p.locator('#daRows tr:nth-child(1) [data-f="sheetId"]'); if (await id.inputValue() !== 's2') await id.selectOption('s2');
          const rev = p.locator('#daRows tr:nth-child(1) [data-f="rev"]'); await rev.fill('1'); await rev.press('Tab');
          await p.evaluate(() => { document.querySelector('#hint').textContent = ''; });
          await p.click('#addDlg button[value="ok"]');
        };
        t.no = ASK; let n = asked(); await add();
        await p.waitForFunction(() => /^No drawings were added/.test(document.querySelector('#hint').textContent));
        check(asked() === n + 1 && files() === before, `Add drawings (${place}), Cancel: no file is changed`);
        check(await p.locator('#dsList li.sheet').count() === 1, 'and the list is as it was');
        t.no = null; n = asked(); await add();
        await p.waitForFunction(() => /^Added/.test(document.querySelector('#hint').textContent));
        check(asked() === n + 1 && /check where the markups are on C-102/.test(await p.textContent('#hint')) && files() !== before, `Add drawings (${place}), OK: added, and it says to check them`, await p.textContent('#hint'));
      }
    },
    // Another tab looked at while the sheets are lined up: still lined up with this PDF's own, or not done at all.
    elsewhere: async () => {
      const t = await start('elsewhere'); const { p, check } = t;
      const both = [...JOB, { id: 'r0', type: 'rect', page: 0, rect: [100, 100, 200, 160], color: '#e03131', width: 1, opacity: 1, subject: 'Box' }];
      const other = Buffer.from(await p.evaluate(async (bytes) => {
        const { PDFDocument } = await import('/vendor/pdf-lib.esm.min.js');
        const d = await PDFDocument.load(new Uint8Array(bytes)); for (const g of d.getPages()) g.scale(2, 2);
        return [...await d.save()];
      }, [...OLD]));
      const places = () => p.evaluate(() => JSON.stringify(window.planmark.state.items.filter((i) => i.pts || i.type === 'rect').map((i) => [i.page, i.type, i.pts || i.rect]).sort()));
      const job = await t.make(both);
      await t.open(job, 'Job.pdf'); const was = await places();
      const tab = (n) => p.evaluate((name) => [...document.querySelectorAll('.tab')].find((x) => x.textContent.includes(name)).click(), n);
      for (const [stay, name] of [[false, 'Two.pdf'], [true, 'Three.pdf']]) {
        await t.open(other, `Other ${stay ? 2 : 1}.pdf`); await t.open(job, name);
        // The new sheets' first page waits while the other tab is looked at; the next one while it's back (or not).
        await p.evaluate(() => {
          const P = Object.getPrototypeOf(window.planmark.state.pdf); window.__go = []; if (window.__held) return; window.__held = true; const real = P.getPage; window.__at = 9; window.__go = [];
          P.getPage = async function (n) { const mine = this.numPages === 2; if (mine && window.__at < 2) { const i = window.__at++; await new Promise((ok) => { window.__go[i] = ok; }); } return real.call(this, n); };
        });
        await t.run('slipSheet'); await p.waitForSelector('#slipDlg[open]'); await p.check('input[name=slMode][value=keep]');
        await p.evaluate(() => { window.__at = 9; }); // (not while the window reads them)
        await p.setInputFiles('#slipInput', REV); await p.waitForFunction(() => document.querySelectorAll('#slRows select').length === 2);
        for (const [i, v] of [[0, '0'], [1, '1']]) await p.locator('#slRows select').nth(i).selectOption(v);
        await p.evaluate(() => { window.__at = 0; document.querySelector('#hint').textContent = ''; }); await p.click('#slOk');
        await p.waitForFunction(() => window.__go[0]); await tab('Other'); await p.waitForFunction(() => /^Other/.test(window.planmark.state.fileName));
        await p.evaluate(() => window.__go[0]()); await p.waitForFunction(() => window.__go[1]);
        if (!stay) { await tab(name); await p.waitForFunction((n) => window.planmark.state.fileName === n, name); }
        await p.evaluate(() => window.__go[1]());
        await p.waitForFunction((s) => (s ? /^Not done/ : /Slip sheet done/).test(document.querySelector('#hint').textContent), stay);
        if (stay) { check(await p.evaluate(() => window.planmark.state.pages.length) === 3 && await p.evaluate(() => !window.planmark.state.items.length), 'the other tab stays in front: nothing is done to it'); await tab(name); await p.waitForFunction((n) => window.planmark.state.fileName === n, name); check(await places() === was, 'nor to this one', [await places(), was]); }
        else t.got = await places();
        await p.evaluate(() => { window.__at = 9; window.__go = []; });
      }
      // (the same sheets, chosen the same way, with no other tab looked at)
      await t.open(job, 'Calm.pdf');
      await t.run('slipSheet'); await p.waitForSelector('#slipDlg[open]'); await p.check('input[name=slMode][value=keep]');
      await p.setInputFiles('#slipInput', REV); await p.waitForFunction(() => document.querySelectorAll('#slRows select').length === 2);
      for (const [i, v] of [[0, '0'], [1, '1']]) await p.locator('#slRows select').nth(i).selectOption(v);
      await p.evaluate(() => { document.querySelector('#hint').textContent = ''; }); await p.click('#slOk');
      await p.waitForFunction(() => /Slip sheet done/.test(document.querySelector('#hint').textContent));
      check(await places() === t.got, 'looked at another tab and back: every markup is where it goes otherwise', [t.got, await places()]);
    },
    // The pages being changed (the slow part after the lining up): the other tab can't come to the front and get them.
    late: async () => {
      const t = await start('late'); const { p, check, said } = t;
      const job = await t.make(JOB);
      const file = () => p.evaluate(() => window.planmark.state.fileName);
      const look = () => p.evaluate(async () => {
        const s = window.planmark.state; const sum = [...new Uint8Array(await crypto.subtle.digest('SHA-256', s.baseBytes.slice()))].join();
        return JSON.stringify([s.pages.length, sum, s.items.map((i) => [i.id, i.page, i.pts || i.rect]), s.pageLabels, s.planChanges]);
      });
      const places = () => p.evaluate(() => JSON.stringify([window.planmark.state.pages.length, window.planmark.state.items.filter((i) => i.pts).map((i) => [i.page, i.type, i.pts]).sort()]));
      const tab = async (n) => { await p.evaluate((name) => [...document.querySelectorAll('.tab')].find((x) => x.textContent.includes(name)).click(), n); await p.waitForFunction((x) => window.planmark.state.fileName === x, n); };
      const slip = async () => {
        await t.run('slipSheet'); await p.waitForSelector('#slipDlg[open]'); await p.check('input[name=slMode][value=keep]');
        await p.setInputFiles('#slipInput', REV); await p.waitForFunction(() => document.querySelectorAll('#slRows select').length === 2);
        for (const [i, v] of [[0, '0'], [1, '1']]) await p.locator('#slRows select').nth(i).selectOption(v);
        await p.evaluate(() => { document.querySelector('#hint').textContent = ''; }); await p.click('#slOk');
      };
      await t.open(job, 'Calm.pdf'); await slip(); await p.waitForFunction(() => /Slip sheet done/.test(document.querySelector('#hint').textContent));
      const calm = await places();
      await t.open(await t.make([...JOB, { ...pipe, id: 'theirs', page: 0, pts: [[50, 50], [90, 50]] }]), 'Other.pdf'); const other = await look();
      await p.evaluate(() => {
        const P = Object.getPrototypeOf(window.planmark.state.pdf); const real = P.getPage;
        const wait = () => new Promise((ok) => { window.__go = ok; });
        P.getPage = async function (n) { if (window.__late === 'read' && this.numPages === 2 && /in order/.test(document.querySelector('#busyText').textContent)) { window.__late = null; await wait(); } return real.call(this, n); };
        window.__loadDocGate = async () => { const l = window.__late; if (l !== 'reload' && l !== 'broken') return; window.__late = null; await wait(); if (l === 'broken') throw new Error('made to fail'); };
      });
      for (const when of ['read', 'reload', 'broken']) {
        await t.open(job, `${when}.pdf`);
        await p.evaluate(() => { const s = window.planmark.state; s.pageLabels = ['A', 'B', 'C']; });
        const was = await look();
        await p.evaluate((w) => { window.__late = w; window.__go = null; }, when);
        await slip(); await p.waitForFunction(() => window.__go);
        await p.keyboard.press('Control+Tab'); await p.keyboard.press('Control+Shift+Tab'); await p.keyboard.press('Control+Shift+Tab'); await p.keyboard.press('Control+z');
        check(await file() === `${when}.pdf`, `${when}: this PDF stays in front`, await file());
        const n = said.length;
        await p.evaluate(() => window.__go());
        if (when === 'broken') {
          for (let i = 0; i < 100 && said.length === n; i++) await p.waitForTimeout(50);
          check(/Couldn't change the pages/.test(said.at(-1)) && await look() === was, 'broken: said, and every page, markup and label is as it was', [said.at(-1), was, await look()]);
        } else {
          await p.waitForFunction(() => /Slip sheet done/.test(document.querySelector('#hint').textContent));
          check(await places() === calm, `${when}: done to this PDF, as it is otherwise`, [await places(), calm]);
        }
        await p.waitForFunction(() => document.querySelector('#busy').hidden);
        await tab('Other.pdf'); check(await look() === other, `${when}: the other PDF is untouched, and can be looked at again`, [await look(), other]);
      }
    },
    // A page moved after the sheets were picked: the numbers picked are other sheets now.
    moved: async () => {
      const t = await start('moved'); const { p, check } = t;
      const job = await t.make([...JOB, { id: 'r0', type: 'rect', page: 0, rect: [100, 100, 200, 160], color: '#e03131', width: 1, opacity: 1, subject: 'Box' }]);
      const look = () => p.evaluate(async () => { const s = window.planmark.state; const text = []; for (const g of s.pages) text.push((await g.pdfPage.getTextContent()).items.map((i) => i.str).join(' ')); return [text, s.items.map((i) => [i.id, i.page, i.carriedFrom || '', i.type])]; });
      for (const how of ['moved', 'undone']) {
        await t.open(job, `${how}.pdf`);
        const move = (a, b) => p.evaluate(([x, y]) => { window.planmark.movePageForTest(x, y); }, [a, b]);
        const first = (w) => p.waitForFunction((v) => window.planmark.state.items.find((i) => i.id === 'r0').page === v && document.querySelector('#busy').hidden, w);
        const [text, items] = await look();
        if (how === 'undone') { await move(0, 1); await first(1); }
        await t.run('slipSheet'); await p.waitForSelector('#slipDlg[open]'); await p.check('input[name=slMode][value=replace]');
        await p.setInputFiles('#slipInput', REV); await p.waitForFunction(() => document.querySelectorAll('#slRows select').length === 2);
        for (const [i, v] of [[0, '0'], [1, 'skip']]) await p.locator('#slRows select').nth(i).selectOption(v);
        // The lining up waits at the new sheet, and the page change gets in first.
        await p.evaluate(() => {
          const P = Object.getPrototypeOf(window.planmark.state.pdf); window.__go = null; window.__wait = true;
          if (!window.__held) { window.__held = true; const real = P.getPage; P.getPage = async function (n) { if (window.__wait && this.numPages === 2) { window.__wait = false; await new Promise((ok) => { window.__go = ok; }); } return real.call(this, n); }; }
          document.querySelector('#hint').textContent = '';
        });
        await p.click('#slOk'); await p.waitForFunction(() => window.__go);
        if (how === 'moved') { await move(0, 1); await first(1); } else { await p.keyboard.press('Control+z'); await p.waitForFunction(() => window.planmark.state.items.find((i) => i.id === 'r0').page === 0); await p.waitForTimeout(300); }
        await p.evaluate(() => window.__go());
        await p.waitForFunction(() => /^Not done|Slip sheet done/.test(document.querySelector('#hint').textContent));
        const [text2, items2] = await look(); const sw = (g) => (how === 'moved' ? [1, 0, 2][g] : g);
        check(/^Not done/.test(await p.textContent('#hint')), `${how}: not done, and said`, await p.textContent('#hint'));
        check(same(text2, text.map((_, i) => text[sw(i)])) && same(items2, items.map(([id, g, ...r]) => [id, sw(g), ...r])), `${how}: every sheet is still there with its own markups`, [text2.map((x) => x.slice(0, 40)), items2]);
      }
    },
    undoing: async () => {
      const t = await start('undoing'); const { p, check, said } = t;
      await t.open(await t.make(JOB), 'Other.pdf');
      await t.open(await t.make([...JOB, { id: 'r0', type: 'rect', page: 0, rect: [100, 100, 200, 160], color: '#e03131', width: 1, opacity: 1, subject: 'Box' }]), 'Job.pdf');
      // Each sheet's number, and the markups on it.
      const look = () => p.evaluate(async () => { const s = window.planmark.state; const out = []; for (const g of s.pages) out.push([(await g.pdfPage.getTextContent()).items.map((i) => i.str).join(' ').match(/C-\d+/)[0], s.items.filter((i) => i.page === g.index && i.type !== 'viewport').map((i) => i.id).sort().join()]); return out; });
      const move = (a, b) => p.evaluate(([x, y]) => { window.planmark.movePageForTest(x, y); }, [a, b]);
      const at = (want) => p.waitForFunction((v) => window.planmark.state.items.find((i) => i.id === 'r0').page === v && document.querySelector('#busy').hidden, want);
      const was = await look();
      await move(0, 1); await at(1); const once = await look(); await move(1, 2); await at(2); const twice = await look();
      check(same(once, [was[1], was[0], was[2]]) && same(twice, [was[1], was[2], was[0]]), 'two page moves', [was, once, twice]);
      await p.evaluate(() => { window.__loadDocGate = async () => { const l = window.__late; if (!l) return; window.__late = null; await new Promise((ok) => { window.__go = ok; }); if (l === 'broken') throw new Error('made to fail'); }; });
      const hold = async (how) => { await p.evaluate((h) => { window.__late = h; window.__go = null; }, how); await p.keyboard.press('Control+z'); await p.waitForFunction(() => window.__go); };
      await hold('broken'); const n = said.length; await p.evaluate(() => window.__go());
      for (let i = 0; i < 100 && said.length === n; i++) await p.waitForTimeout(50);
      check(/Couldn't undo/.test(said.at(-1)) && same(await look(), twice), 'one that fails: said, and all as it was', [said.at(-1), await look()]);
      await hold('slow');
      await t.run('slipSheet'); await p.waitForTimeout(300); check(!await p.$('#slipDlg[open]'), 'Slip Sheet waits'); await t.close();
      await p.keyboard.press('Control+Tab'); check(await p.evaluate(() => window.planmark.state.fileName) === 'Job.pdf', 'this PDF stays in front');
      const dl = p.waitForEvent('download', { timeout: 1000 }).then(() => true, () => false); await p.keyboard.press('Control+s'); check(!await dl, 'not saved half undone');
      // Undo again, and a page moved, all while the first one loads; the second one is held too.
      const hint = () => p.textContent('#hint');
      const pages = async () => { await move(2, 0); const a = await hint(); await p.keyboard.press('Control+Shift+Tab'); return a; };
      await p.keyboard.press('Control+z'); check(/^One moment/.test(await pages()), 'a page can\'t be moved meanwhile, and it says so', await hint());
      const next = () => p.evaluate(() => { const go = window.__go; window.__go = null; window.__late = 'slow'; go(); });
      await next(); await p.waitForFunction(() => window.__go); check(/^One moment/.test(await pages()), 'nor while the second one loads', await hint());
      await p.evaluate(() => window.__go()); await at(0); await p.waitForTimeout(300); // (the markups come first, then the pages)
      check(same(await look(), was), 'both are undone, each sheet with its markups', await look());
      await p.keyboard.press('Control+y'); await at(1); await p.waitForTimeout(300); await p.keyboard.press('Control+y'); await at(2); await p.waitForTimeout(300);
      check(same(await look(), twice), 'and both redone', await look());
      await hold('slow'); await p.keyboard.press('Control+y'); await pages(); await next(); await p.waitForFunction(() => window.__go); await pages();
      await p.evaluate(() => window.__go()); await at(2); await p.waitForTimeout(300);
      check(same(await look(), twice), 'Undo, then Redo and a page move meanwhile: as before', await look());
      const saved = await t.saved(); await t.open(saved, 'Saved.pdf');
      check(same(await look(), twice), 'saved and opened again: each sheet with its markups', await look());
      await move(2, 0); await at(0); await p.waitForTimeout(300); check(same(await look(), [twice[2], twice[0], twice[1]]), 'then a page can be moved', await look());
      await t.run('slipSheet'); check(await p.waitForSelector('#slipDlg[open]').then(() => true), 'then Slip Sheet opens'); await t.close();
    },
    // Each new revision goes into the same PDF, in front of the old sheet (the other sheets' pages move down).
    merge: async () => {
      const t = await start('merge'); const { p, check, said } = t;
      const dir = path.join(root, 'm'); fs.mkdirSync(dir);
      const job = path.join(dir, 'Job.pdf'); const file = path.join(dir, 'M.planmarkset');
      fs.writeFileSync(job, Buffer.from(await t.make([...JOB, { ...pipe, id: 'far', page: 2, payItem: '1' }])));
      fs.writeFileSync(file, JSON.stringify({ planmarkSet: 1, name: 'M', payItems: PAY, sheets: [1, 2].map((n) => ({ id: `s${n}`, number: `C-10${n + 1}`, title: '', versions: [{ id: `v${n}`, file: 'Job.pdf', page: n, rev: '0' }] })) }));
      const onDisk = () => JSON.parse(fs.readFileSync(file, 'utf8'));
      await p.evaluate((f) => localStorage.setItem('planmark.recentSets', JSON.stringify([f])), file);
      await p.goto(URL); await t.later();
      await p.evaluate((f) => { window.__devSetPath = f; }, file);
      if (!await p.isVisible('#dsRecent')) await p.click('[data-ltab="sets"]');
      await p.click('#dsRecent li[data-path] .rcn'); await p.waitForSelector('#dsList li.sheet');
      // One sheet, C-102, as the revisions given (one file each, all added together).
      const add = async (revs) => {
        const files = await p.evaluate(async ([b, n]) => {
          const { PDFDocument } = await import('/vendor/pdf-lib.esm.min.js');
          const d = await PDFDocument.load(new Uint8Array(b)); const out = [];
          for (let i = 0; i < n; i++) { const o = await PDFDocument.create(); o.addPage((await o.copyPages(d, [1]))[0]); out.push([...await o.save()]); }
          return out;
        }, [[...OLD], revs.length]);
        const paths = files.map((b, i) => { const q = path.join(dir, `C-102 Rev ${revs[i]}.pdf`); fs.writeFileSync(q, Buffer.from(b)); return q; });
        await p.evaluate((f) => { window.__devPick = () => f; document.querySelector('#hint').textContent = ''; }, paths);
        await p.click('#dsAdd'); await p.waitForSelector('#addDlg[open]'); await p.uncheck('#daReport', { force: true }).catch(() => {});
        await p.check('#addDlg input[value=merge]', { force: true });
        for (let i = 0; i < revs.length; i++) for (const [f, v] of [['sheetId', 's1'], ['rev', revs[i]]]) { const s = p.locator(`#daRows tr:nth-child(${i + 1}) [data-f="${f}"]`); if (f === 'rev') { await s.fill(v); await s.press('Tab'); } else if (await s.inputValue() !== v) await s.selectOption(v); }
        const n = said.length; await p.click('#addDlg button[value="ok"]');
        for (let i = 0; i < 300 && said.length === n && !/^Added/.test(await p.textContent('#hint')); i++) await p.waitForTimeout(50);
        await p.waitForTimeout(300);
      };
      const longer = async (ft) => {
        const v = onDisk().sheets[0].versions.at(-1);
        await p.locator('#dsList li.sheet').nth(0).click(); await p.waitForFunction((f) => window.planmark.state.fileName === f, path.basename(v.file)); await p.waitForTimeout(400);
        await t.pipe(v.page, ft);
        // (saved, as Add drawings wants)
        await t.run('save'); await p.waitForFunction(() => !window.planmark.state.dirty);
      };
      await add(['1', '2']);
      let c = onDisk().planChanges?.list;
      check(c?.length === 1 && c[0].sheets.length === 1 && c[0].sheets[0].from === '0' && c[0].sheets[0].to === '2', 'two revisions at once: one change, Rev 0 to Rev 2', [said, c]);
      await longer(130);
      let r = await t.look();
      check(same(r.items, ROW), 'the pipe followed through both, 30 ft longer; the other sheet isn\'t in it', r);
      await add(['3']); await longer(135);
      r = await t.look(true);
      check(r.picks.length === 2 && same(r.items, [['1', '130', '135', '+5', '+$50.00']]), 'Rev 3: from 130', [said, r]);
      await p.selectOption('#pcPick', { index: 0 }); await p.waitForTimeout(400);
      r = await t.look(true);
      check(same(r.items, ROW) && /still newer revision/.test(r.notes), 'the first one keeps its 130', r);
      await p.check('#pcOk'); await p.waitForTimeout(500); await p.selectOption('#pcPick', { index: 1 }); await p.waitForTimeout(400);
      r = await t.look(true);
      check(same(r.checks.map((x) => x.slice(0, 3)), [['1', '+30', '135']]), 'approved, it counts in the next one\'s check', r);
      await p.click('#pcPdf'); await p.waitForFunction(() => window.__out);
      const pics = await p.evaluate(async () => { const d = await (await import('/vendor/pdf.min.mjs')).getDocument({ data: new Uint8Array(window.__out.bytes) }).promise; let n = 0; for (let i = 1; i <= d.numPages; i++) n += (await (await d.getPage(i)).getOperatorList()).fnArray.filter((f) => f === 85).length; return n; });
      check(pics === 3, 'its PDF has the pictures, from the one PDF', pics);
      // Made afterwards, from the revisions already in the set.
      await p.click('#pcNew'); await p.waitForSelector('#pnDlg[open]');
      const offered = await p.locator('#pnList').innerText();
      check(/C-102, Rev 2 to Rev 3 \(in plan change 2\)/.test(offered) && !/C-103/.test(offered), 'New offers the sheets with an old revision', offered);
    },
    // Two sheets that were copies of one PDF: their markups have the same ids. Both get a new revision at once.
    twins: async () => {
      const t = await start('twins'); const { p, check, said } = t;
      const dir = path.join(root, 'tw'); fs.mkdirSync(dir);
      const file = path.join(dir, 'T.planmarkset');
      const extra = { ...pipe, id: 'sleeve', pts: [[144, 400], [432, 400]], subject: 'Sleeve', payItem: undefined };
      const bytes = Buffer.from(await t.make([...JOB, extra]));
      for (const n of ['A', 'B']) fs.writeFileSync(path.join(dir, `${n}.pdf`), bytes);
      fs.writeFileSync(file, JSON.stringify({ planmarkSet: 1, name: 'T', payItems: PAY, sheets: ['A', 'B'].map((n) => ({ id: `s${n}`, number: n === 'A' ? 'C-102' : 'C-202', title: '', versions: [{ id: `v${n}`, file: `${n}.pdf`, page: 1, rev: '0' }] })) }));
      const onDisk = () => JSON.parse(fs.readFileSync(file, 'utf8'));
      await p.evaluate((f) => localStorage.setItem('planmark.recentSets', JSON.stringify([f])), file);
      await p.goto(URL); await t.later();
      await p.evaluate((f) => { window.__devSetPath = f; }, file);
      if (!await p.isVisible('#dsRecent')) await p.click('[data-ltab="sets"]');
      await p.click('#dsRecent li[data-path] .rcn'); await p.waitForSelector('#dsList li.sheet');
      const one = await p.evaluate(async (b) => { const { PDFDocument } = await import('/vendor/pdf-lib.esm.min.js'); const o = await PDFDocument.create(); o.addPage((await o.copyPages(await PDFDocument.load(new Uint8Array(b)), [1]))[0]); return [...await o.save()]; }, [...OLD]);
      const revs = ['A', 'B'].map((n) => { const q = path.join(dir, `${n} Rev 1.pdf`); fs.writeFileSync(q, Buffer.from(one)); return q; });
      await p.evaluate((f) => { window.__devPick = () => f; document.querySelector('#hint').textContent = ''; }, revs);
      await p.click('#dsAdd'); await p.waitForSelector('#addDlg[open]'); await p.uncheck('#daReport', { force: true }).catch(() => {});
      for (const [i, id] of ['sA', 'sB'].entries()) { const s = p.locator(`#daRows tr:nth-child(${i + 1}) [data-f="sheetId"]`); if (await s.inputValue() !== id) await s.selectOption(id); const v = p.locator(`#daRows tr:nth-child(${i + 1}) [data-f="rev"]`); await v.fill('1'); await v.press('Tab'); }
      const n = said.length; await p.click('#addDlg button[value="ok"]');
      for (let i = 0; i < 300 && said.length === n && !/^Added/.test(await p.textContent('#hint')); i++) await p.waitForTimeout(50);
      await p.waitForTimeout(300);
      const c = onDisk().planChanges?.list[0];
      check(c?.sheets.length === 2 && new Set(c.before.map((b) => b.id)).size * 2 === c.before.length, 'one change for both sheets, with the same ids on each', [said, c]);
      const ft = { A: 120, B: 130 };
      for (const k of ['A', 'B']) {
        const v = onDisk().sheets.find((s) => s.id === `s${k}`).versions.at(-1);
        await p.locator('#dsList li.sheet').nth(k === 'A' ? 0 : 1).click(); await p.waitForFunction((f) => window.planmark.state.fileName === f, path.basename(v.file)); await p.waitForTimeout(400);
        await t.pipe(v.page, ft[k]);
        const ids = await p.evaluate(() => window.planmark.state.items.map((i) => i.id));
        const s = c.sheets.find((x) => x.sheet === `s${k}`);
        check(c.before.filter((b) => b.s === s.id).every((b) => ids.includes(b.to)), `sheet ${k}: each quantity kept points at its copy on that sheet`, [ids, c.before]);
        if (k === 'B') await p.evaluate(() => { const st = window.planmark.state; const m = st.items.find((i) => i.subject === 'Sleeve'); m.pts = [m.pts[0], [m.pts[0][0] + 120 * 2.88, m.pts[0][1]]]; window.planmark.markDirty(); });
        await t.run('save'); await p.waitForFunction(() => !window.planmark.state.dirty);
      }
      let r = await t.look(true);
      check(same(r.items, [['1', '200', '250', '+50', '+$500.00']]), 'both counted: 200 to 250 ft, +$500', r);
      // The other work, priced per foot; then that sheet's scale is shown in meters.
      await t.type('#pcWork tr:first-child td:nth-child(5) input', '10');
      r = await t.look();
      check(r.total === 'Total: +$700.00', '20 ft more of work with no item, at $10', r);
      await p.evaluate(() => { const v = window.planmark.state.items.find((i) => i.type === 'viewport'); v.scale = { ...v.scale, display: 'm' }; window.planmark.markDirty(); });
      await t.run('save'); await p.waitForFunction(() => !window.planmark.state.dirty);
      r = await t.look();
      check(r.total === 'Total: +$700.00' && r.work.length === 1 && same(r.items, [['1', '200', '250', '+50', '+$500.00']]), 'shown in meters on that sheet: the same work at the same price', r);
      // No PDF open, only the set: it's the set's that show.
      for (let i = 0; i < 5 && await p.evaluate(() => !!window.planmark.state.pdf); i++) { await t.run('closeTab'); await p.waitForTimeout(300); }
      r = await t.look(true);
      check(await p.evaluate(() => !window.planmark.state.pdf && document.querySelector('#pcScope').value === 'set') && r.picks.length === 1 && r.total === 'Total: +$700.00', 'every PDF closed: the set\'s plan change still shows', r);
    },
    // Files that read and save slowly: what was read for one plan change never ends up in another.
    race: async () => {
      const t = await start('race'); const { p, check, said } = t;
      const dir = path.join(root, 'r'); fs.mkdirSync(dir);
      fs.writeFileSync(path.join(dir, 'Old.pdf'), Buffer.from(await t.make(JOB))); fs.writeFileSync(path.join(dir, 'New.pdf'), Buffer.from(await t.make(JOB)));
      const file = path.join(dir, 'R.planmarkset'); const other = path.join(dir, 'Other.planmarkset');
      const row = (v) => ({ id: 'pipe', s: 'x', no: '1', name: 'Pipe', k: 'len', v, u: 'ft' });
      const change = (id, no, v) => ({ id, no, at: '2027-01-01T00:00:00Z', how: 'set', title: id, reason: '', ok: null, sheets: [{ id: 'x', name: 'C-102', from: '0', to: '1', sheet: 's1', ver: 'v2', oldVer: 'v1' }], before: [row(v)], after: null, work: {}, extra: [] });
      const set = (name, list) => JSON.stringify({ planmarkSet: 1, name, payItems: PAY, sheets: [{ id: 's1', number: 'C-102', title: '', versions: [{ id: 'v1', file: 'Old.pdf', page: 1, rev: '0', superseded: true }, { id: 'v2', file: 'New.pdf', page: 1, rev: '1' }] }], planChanges: { v: 1, limit: null, list } });
      fs.writeFileSync(file, set('R', [change('A', 1, 70), change('B', 2, 80)])); fs.writeFileSync(other, set('Other', [change('A', 1, 60)]));
      const onDisk = (f = file) => JSON.parse(fs.readFileSync(f, 'utf8'));
      const before = (f) => onDisk(f).planChanges.list.map((c) => [c.id, c.title, c.before.map((x) => x.v)]);
      const hold = { read: 0, save: 0, fail: 0 };
      await p.route('**/__host', async (route) => {
        const m = JSON.parse(route.request().postData() || '{}');
        if (m.cmd === 'fileToken' && /Old\.pdf$/.test(m.path || '') && hold.read) await new Promise((r) => setTimeout(r, hold.read));
        if (m.cmd === 'saveFile' && /planmarkset$/.test(m.path || '')) {
          if (hold.save) await new Promise((r) => setTimeout(r, hold.save));
          if (hold.failIn && m.path === hold.failIn) { await route.fulfill({ json: { error: 'The disk is full.' } }); return; }
          if (hold.fail) { hold.fail--; await route.fulfill({ json: { error: 'The disk is full.' } }); return; }
        }
        await route.continue();
      });
      await p.evaluate((f) => localStorage.setItem('planmark.recentSets', JSON.stringify(f)), [file, other]);
      await p.goto(URL); await t.later();
      if (!await p.isVisible('#dsRecent')) await p.click('[data-ltab="sets"]');
      await p.click('#dsRecent li[data-path]:has-text("R.planmarkset") .rcn, #dsRecent li[data-path]:nth-child(1) .rcn'); await p.waitForSelector('#dsList li.sheet');
      await t.look(true);
      const pick = (i) => p.evaluate((n) => { const s = document.querySelector('#pcPick'); s.selectedIndex = n; s.dispatchEvent(new Event('change')); }, i);
      await pick(0); await p.waitForTimeout(800);
      // A measured again while B is picked.
      hold.read = 1800; await p.evaluate(() => document.querySelector('#pcAgain').click()); await p.waitForTimeout(100); await pick(1); await p.waitForTimeout(3500); hold.read = 0;
      check(same(before(), [['A', 'A', [70]], ['B', 'B', [80]]]), 'B picked while A is measured again: both stay as they were', before());
      check(await p.inputValue('#pcTitle') === 'B', 'and B is shown', await p.inputValue('#pcTitle'));
      // Left alone, it goes into A (the old sheet has the pipe, 100 ft, and the hydrant).
      await pick(0); await p.waitForTimeout(800); await p.evaluate(() => document.querySelector('#pcAgain').click()); await p.waitForTimeout(1500);
      check(same(before().map((x) => x[2].map(Math.round)), [[100, 1], [80]]), 'measured again in peace: only A', before());
      // Two edits, slow to save: the first save fails, the second has both.
      hold.save = 400; hold.fail = 1; const n = said.length;
      await p.evaluate(() => { for (const [id, v] of [['#pcTitle', 'First'], ['#pcReason', 'Second']]) { const e = document.querySelector(id); e.value = v; e.dispatchEvent(new Event('change')); } });
      await p.waitForTimeout(1800);
      let c = onDisk().planChanges.list[0];
      check(same([c.title, c.reason, said.length], ['First', 'Second', n]), 'the first of two saves fails: the second keeps both', [c.title, c.reason, said.slice(n)]);
      // Both fail: back to what's on the disk, said once.
      hold.fail = 2;
      await p.evaluate(() => { for (const [id, v] of [['#pcTitle', 'Lost'], ['#pcReason', 'Lost too']]) { const e = document.querySelector(id); e.value = v; e.dispatchEvent(new Event('change')); } });
      await p.waitForTimeout(2200);
      c = onDisk().planChanges.list[0];
      check(same([c.title, await p.inputValue('#pcTitle'), await p.inputValue('#pcReason'), said.length - n], ['First', 'First', 'Second', 1]), 'both fail: what\'s on the disk is shown', [c.title, await p.inputValue('#pcTitle'), said.slice(n)]);
      // Another set opened while an edit waits to be saved.
      await p.evaluate(() => { const e = document.querySelector('#pcTitle'); e.value = 'For R'; e.dispatchEvent(new Event('change')); document.querySelector('#planDlg').close(); });
      await p.evaluate((f) => window.planmark.loadSetForTest(f), other); await p.waitForTimeout(1500); hold.save = 0;
      check(onDisk().planChanges.list[0].title === 'For R' && same(before(other), [['A', 'A', [60]]]), 'another set opened meanwhile: the edit goes into its own', [before(), before(other)]);
      // R waits to be saved, and an edit to the other set can't be: each goes back to its own.
      await p.evaluate((f) => window.planmark.loadSetForTest(f), file); await t.look(true); await pick(0); await p.waitForTimeout(800);
      hold.save = 1500; hold.failIn = other;
      await p.evaluate(() => { const e = document.querySelector('#pcTitle'); e.value = 'R again'; e.dispatchEvent(new Event('change')); document.querySelector('#planDlg').close(); });
      await p.evaluate((f) => window.planmark.loadSetForTest(f), other); await t.look(true);
      const s0 = said.length;
      await p.evaluate(() => { const e = document.querySelector('#pcTitle'); e.value = 'Not kept'; e.dispatchEvent(new Event('change')); });
      check(onDisk().planChanges.list[0].title === 'For R', '(R is still waiting)');
      await p.waitForTimeout(4000); hold.save = 0; hold.failIn = '';
      check(/disk is full/.test(said.slice(s0).join()) && await p.inputValue('#pcTitle') === 'A', 'the other set\'s edit fails: what it had is shown again', [said.slice(s0), await p.inputValue('#pcTitle')]);
      await t.type('#pcReason', 'Saved later'); await p.waitForTimeout(800);
      check(onDisk().planChanges.list[0].title === 'R again' && same(before(other), [['A', 'A', [60]]]) && onDisk(other).planChanges.list[0].reason === 'Saved later', 'and its next save still has all of it', [before(), before(other)]);
      // Approved while it's being measured again, with the approval slow to save.
      hold.read = 1500; hold.save = 3000;
      await p.evaluate(() => { document.querySelector('#pcAgain').click(); const e = document.querySelector('#pcOk'); e.checked = true; e.dispatchEvent(new Event('change')); });
      await p.waitForTimeout(6500); hold.read = 0; hold.save = 0;
      c = onDisk(other).planChanges.list[0];
      check(c.ok && same(before(other), [['A', 'A', [60]]]), 'approved while it\'s measured again: the approved quantities stay', [c.ok, before(other)]);
    },
    // Edits wait to be saved while Add drawings puts a page in, and its PDF can't be saved.
    queued: async () => {
      const t = await start('queued'); const { p, check, said } = t;
      const dir = path.join(root, 'q'); fs.mkdirSync(dir);
      const job = path.join(dir, 'Job.pdf'); const file = path.join(dir, 'Q.planmarkset'); const rev = path.join(dir, 'C-102 Rev 1.pdf');
      fs.writeFileSync(job, Buffer.from(await t.make(JOB))); const was = fs.readFileSync(job);
      const sheets = [1, 2].map((n) => ({ id: `s${n}`, number: `C-10${n + 1}`, title: '', versions: [{ id: `v${n}`, file: 'Job.pdf', page: n, rev: '0' }] }));
      const change = { id: 'A', no: 1, at: '2027-01-01T00:00:00Z', how: 'now', title: 'A', reason: '', ok: null, sheets: [{ id: 'x', name: 'C-103', from: '', to: '', sheet: 's2', ver: 'v2', oldVer: null }], before: [{ id: 'z', s: 'x', no: '1', name: 'Pipe', k: 'len', v: 70, u: 'ft' }], after: null, work: {}, extra: [] };
      fs.writeFileSync(file, JSON.stringify({ planmarkSet: 1, name: 'Q', payItems: PAY, sheets, planChanges: { v: 1, limit: null, list: [change] } }));
      const onDisk = () => JSON.parse(fs.readFileSync(file, 'utf8'));
      const places = () => onDisk().sheets.map((s) => [s.id, s.versions.map((v) => [v.id, v.file, v.page])]);
      const there = places();
      fs.writeFileSync(rev, Buffer.from(await p.evaluate(async (b) => { const { PDFDocument } = await import('/vendor/pdf-lib.esm.min.js'); const d = await PDFDocument.load(new Uint8Array(b)); const o = await PDFDocument.create(); o.addPage((await o.copyPages(d, [1]))[0]); return [...await o.save()]; }, [...OLD])));
      const hold = { save: 0, pdf: 0 }; const seen = [];
      await p.route('**/__host', async (route) => {
        const m = JSON.parse(route.request().postData() || '{}');
        if (m.cmd === 'saveFile' && /planmarkset$/.test(m.path || '')) { const n = hold.save; hold.save = 0; seen.push('set'); if (n) await new Promise((r) => setTimeout(r, n)); }
        if (hold.pdf && m.path && /Job\.pdf$/.test(m.path) && m.cmd === 'save') { seen.push('pdf'); await new Promise((r) => setTimeout(r, hold.pdf)); await route.fulfill({ json: { error: 'The disk is full.' } }); return; }
        await route.continue();
      });
      await p.evaluate((f) => localStorage.setItem('planmark.recentSets', JSON.stringify([f])), file);
      await p.goto(URL); await t.later(); await p.evaluate((f) => { window.__devSetPath = f; }, file);
      if (!await p.isVisible('#dsRecent')) await p.click('[data-ltab="sets"]');
      await p.click('#dsRecent li[data-path] .rcn'); await p.waitForSelector('#dsList li.sheet');
      const add = async () => {
        await p.evaluate((f) => { window.__devPick = () => [f]; document.querySelector('#hint').textContent = ''; }, rev);
        await p.click('#dsAdd'); await p.waitForSelector('#addDlg[open]'); await p.uncheck('#daReport', { force: true }).catch(() => {});
        await p.check('#addDlg input[value=merge]', { force: true });
        await p.selectOption('#daRows tr [data-f="sheetId"]', 's1').catch(() => {}); await p.fill('#daRows tr [data-f="rev"]', '1'); await p.press('#daRows tr [data-f="rev"]', 'Tab');
        const n = said.length; await p.click('#addDlg button[value="ok"]');
        for (let i = 0; i < 300 && said.length === n && !/^Added/.test(await p.textContent('#hint')); i++) await p.waitForTimeout(50);
        await p.waitForTimeout(600);
      };
      await t.look(true); hold.save = 4000; hold.pdf = 4500;
      await p.evaluate(() => { for (const [id, v] of [['#pcTitle', 'First'], ['#pcReason', 'Second'], ['#pcLimit', '20']]) { const e = document.querySelector(id); e.value = v; e.dispatchEvent(new Event('change')); } });
      await t.close(); await add();
      check(seen.includes('pdf') && /disk is full/.test(said.at(-1)) && /Nothing was added/.test(said.at(-1)), 'the PDF can\'t be saved: nothing added', [seen, said]);
      check(same(places(), there) && fs.readFileSync(job).equals(was), 'the set on the disk still fits its PDF: no new revision, no moved pages', places());
      let d = onDisk().planChanges;
      check(same([d.list[0].title, d.list[0].reason, d.limit, d.list[0].before.map((r) => r.v)], ['First', 'Second', 20, [70]]), 'and the edits before it are all in it', d);
      hold.pdf = 0; await add();
      check(same(places().map((s) => s[1].map((v) => v[2])), [[2, 1], [3]]), 'added again, it works', [places(), said.at(-1)]);
      await t.look(true); await t.type('#pcTitle', 'After'); await p.waitForTimeout(500);
      check(onDisk().planChanges.list.some((c) => c.title === 'After') && onDisk().sheets[0].versions.length === 2, 'and edits are saved as before');
      // As-built closeout opened while an edit is still being saved: that's not a change made somewhere else.
      const own = await p.evaluate(async ([b, c]) => { const { exportPdf, importPdf } = await import('/src/pdfio.js'); const r = await importPdf(new Uint8Array(b), () => '#000'); return [...await exportPdf(r.bytes, r.items, { payItems: r.payItems, planChanges: { v: 1, limit: null, list: [c] } })]; }, [[...fs.readFileSync(job)], { ...change, title: 'In the PDF', sheets: [{ id: 'x', name: 'C-103', from: '', to: '', page: 3, old: null }] }]);
      fs.writeFileSync(job, Buffer.from(own));
      await t.close(); await p.evaluate((f) => window.planmark.loadSetForTest(f), file); await t.look(true);
      hold.save = 2500; await t.type('#pcReason', 'Just before'); await t.close();
      const k = said.length;
      await t.run('asBuilt'); await p.waitForSelector('#asBuiltDlg[open]');
      for (const [id, v] of [['#abContract', 'SAMPLE-0427'], ['#abEngineer', 'Alex Rivera, PE'], ['#abAccepted', '2026-11-20']]) { await p.fill(id, v); await p.press(id, 'Tab'); }
      await p.click('#abStamp'); await p.waitForFunction(() => /tamped \d/.test(document.querySelector('#abNote').textContent));
      d = await p.evaluate(async (b) => { const r = await (await import('/src/pdfio.js')).importPdf(new Uint8Array(b), () => '#000'); return [r.items.filter((i) => i.asBuilt).length, r.planChanges.list.map((c) => c.title)]; }, [...fs.readFileSync(job)]);
      check(same(d, [2, ['In the PDF']]) && onDisk().planChanges.list.some((c) => c.reason === 'Just before') && !said.slice(k).some((m) => /somewhere else/.test(m)), 'as-built closeout waits for an edit being saved, and stamping keeps a PDF\'s own plan changes', [d, said.slice(k)]);
    },
    // A plan change kept in a PDF, and the set puts a new sheet into that PDF before its page.
    insert: async () => {
      const t = await start('insert'); const { p, check, said } = t;
      const dir = path.join(root, 'i'); fs.mkdirSync(dir);
      const job = path.join(dir, 'Job.pdf'); const file = path.join(dir, 'I.planmarkset');
      // On the last sheet: 100 ft before, and nothing left there. On the one before it: another pipe.
      const mk = await p.evaluate(async ([b, list, pay]) => {
        const { exportPdf } = await import('/src/pdfio.js'); const { initFonts } = await import('/src/fonts.js'); await initFonts();
        const row = (id, s, v) => ({ id, s, no: '1', name: 'Pipe', k: 'len', v, u: 'ft' });
        const ch = (id, no, page, v) => ({ id, no, at: '2027-01-01T00:00:00Z', how: 'now', title: id, reason: '', ok: null, sheets: [{ id: 'x', name: 'sheet', from: '', to: '', page, old: null }], before: [row(`${id}-was`, 'x', v)], after: null, work: {}, extra: [] });
        return [...await exportPdf(new Uint8Array(b), list, { payItems: pay, planChanges: { v: 1, limit: null, list: [ch('last', 1, 2, 100), ch('mid', 2, 1, 90)] } })];
      }, [[...OLD], JOB, PAY]);
      fs.writeFileSync(job, Buffer.from(mk));
      fs.writeFileSync(path.join(dir, 'C-102 Rev 1.pdf'), Buffer.from(await p.evaluate(async (b) => { const { PDFDocument } = await import('/vendor/pdf-lib.esm.min.js'); const d = await PDFDocument.load(new Uint8Array(b)); const o = await PDFDocument.create(); o.addPage((await o.copyPages(d, [1]))[0]); return [...await o.save()]; }, [...OLD])));
      fs.writeFileSync(file, JSON.stringify({ planmarkSet: 1, name: 'I', payItems: PAY, sheets: [{ id: 's1', number: 'C-102', title: '', versions: [{ id: 'v1', file: 'Job.pdf', page: 1, rev: '0' }] }] }));
      await p.evaluate((f) => localStorage.setItem('planmark.recentSets', JSON.stringify([f])), file);
      await p.goto(URL); await t.later(); await p.evaluate((f) => { window.__devSetPath = f; }, file);
      if (!await p.isVisible('#dsRecent')) await p.click('[data-ltab="sets"]');
      await p.click('#dsRecent li[data-path] .rcn'); await p.waitForSelector('#dsList li.sheet');
      await p.evaluate((f) => { window.__devPick = () => [f]; }, path.join(dir, 'C-102 Rev 1.pdf'));
      await p.click('#dsAdd'); await p.waitForSelector('#addDlg[open]'); await p.uncheck('#daReport', { force: true }).catch(() => {});
      await p.check('#addDlg input[value=merge]', { force: true });
      await p.selectOption('#daRows tr [data-f="sheetId"]', 's1').catch(() => {}); await p.fill('#daRows tr [data-f="rev"]', '1'); await p.press('#daRows tr [data-f="rev"]', 'Tab');
      await p.click('#addDlg button[value="ok"]');
      for (let i = 0; i < 300 && !/^Added/.test(await p.textContent('#hint')); i++) await p.waitForTimeout(50);
      await t.open(fs.readFileSync(job));
      const list = (await t.plan()).list;
      check(same(list.map((c) => [c.sheets[0].page, c.after?.why || null]), [[3, null], [2, 'rev']]), 'its own plan changes follow their sheets; the one under the new revision keeps what it had', [said, list]);
      await p.evaluate(() => { const s = document.querySelector('#pcScope'); s.value = 'doc'; });
      await t.run('planChange'); await p.waitForSelector('#planDlg[open]'); await p.selectOption('#pcScope', 'doc'); await p.waitForTimeout(500); await p.selectOption('#pcPick', 'last'); await p.waitForTimeout(500);
      let r = await t.look(true);
      check(same(r.items, [['1', '100', '0', '-100', '-$1,000.00']]), 'the last sheet: still 100 before, nothing after (not the pipe on the sheet now at its old place)', r);
      await p.selectOption('#pcPick', 'mid'); await p.waitForTimeout(500); r = await t.look(true);
      check(same(r.items[0], ['1', '90', '100', '+10', '+$100.00']), 'the other: 90 before, 100 after', r);
    },
    // What a PDF allows, and plan changes that can't be read.
    locked: async () => {
      const t = await start('locked'); const { p, check, said } = t;
      await t.open(await t.make(JOB)); await t.slip();
      await t.open(await t.saved(), 'Again.pdf');
      let saves = 0; p.on('download', () => { saves++; });
      const lock = () => p.evaluate(() => { window.planmark.state.sigLock = { p: 2, kind: 'certify', by: 'Pat Example' }; });
      await lock(); await t.look(true); await t.type('#pcTitle', 'Only the title'); await t.close();
      await t.run('save'); await p.waitForTimeout(600);
      check(/no markup changes can be saved into it/.test(said.at(-1)) && saves === 0, 'certified for form fill-in only: an edit to a plan change alone isn\'t saved into it', [said.at(-1), saves]);
      await t.run('undo'); await p.waitForTimeout(300); const n = said.length;
      await t.run('save'); await p.waitForTimeout(600);
      check(said.length === n && saves === 1, 'undone: saved as always', [said.slice(n), saves]);
      // Only filling in forms allowed.
      await p.evaluate(() => { const s = window.planmark.state; s.sigLock = null; s.crypt = { owner: false, perms: { annotate: false, forms: true, modify: false, print: true, copy: true, assemble: false }, P: -44, stm: 'AES', str: 'AES', length: 128 }; });
      await t.look(true); await t.type('#pcTitle', 'Only the title'); await t.close();
      await t.run('save'); await p.waitForTimeout(600);
      const asked = await p.evaluate(() => [...document.querySelectorAll('dialog[open]')].map((d) => d.textContent).join());
      check(/permissions password/i.test(asked) && saves === 1, 'only form fill-in allowed: asks for the permissions password first', [asked.slice(0, 200), saves]);
      await t.close();
      // In a live session: looked at, not changed.
      await p.evaluate(() => { const s = window.planmark.state; s.crypt = null; window.__plan = s.planChanges; s.live = { info: { host: 'Sam' }, people: new Map() }; }).catch(() => {});
      await t.look(true); const m = said.length; await p.evaluate(() => { const e = document.querySelector('#pcReason'); e.value = 'x'; e.dispatchEvent(new Event('change')); }); await p.waitForTimeout(200);
      check(/during a live session/.test(said.slice(m).join()) && await p.evaluate(() => window.planmark.state.planChanges === window.__plan), 'a live session: not changed', said.slice(m));
      await p.evaluate(() => { window.planmark.state.live = null; });
    },
    unread: async () => {
      const t = await start('unread'); const { p, check, said } = t;
      const odd = JSON.stringify({ v: 9, list: { later: 'a newer PlanMark' } });
      const bytes = await p.evaluate(async ([b, text]) => { const { PDFDocument, PDFName, PDFHexString } = await import('/vendor/pdf-lib.esm.min.js'); const d = await PDFDocument.load(new Uint8Array(b)); d.catalog.set(PDFName.of('PMPlanChanges'), PDFHexString.fromText(text)); return [...await d.save()]; }, [await t.make(JOB), odd]);
      const inFile = (b) => p.evaluate(async (x) => { const { PDFDocument, PDFName } = await import('/vendor/pdf-lib.esm.min.js'); return (await PDFDocument.load(new Uint8Array(x))).catalog.get(PDFName.of('PMPlanChanges'))?.decodeText() ?? null; }, [...b]);
      await t.open(bytes); await t.slip();
      check(!/quantities before the change were kept/.test(await p.textContent('#hint')), 'plan changes it can\'t read: the slip sheet adds none');
      check(await inFile(await t.saved()) === odd, 'and they\'re saved exactly as they were');
      const r = await t.look(true);
      check(r.none && /left as they are/.test(await p.textContent('#pcNone')), 'the window says so', await p.textContent('#pcNone'));
      await t.close();
      // A redaction can't look into them, so they go, once that's agreed to.
      await p.evaluate(() => { const s = window.planmark.state; s.items.push({ id: 'rd', type: 'redact', page: 1, quads: [[[100, 320], [500, 320], [500, 280], [100, 280]]], color: '#000000' }); });
      const redact = async () => { await t.run('applyRedactions'); await p.waitForSelector('#redactDlg[open]'); await p.uncheck('#rdCopy').catch(() => {}); await p.click('#redactDlg button[value=ok]'); };
      await p.evaluate(() => { const was = window.confirm; window.confirm = (m) => { window.__asked = m; window.confirm = was; return false; }; });
      await redact(); await p.waitForTimeout(800);
      check(/ALL of them are taken out/.test(await p.evaluate(() => window.__asked)) && await inFile(await t.saved()) === odd && await p.evaluate(() => window.planmark.state.items.some((i) => i.id === 'rd')), 'a redaction asks first: Cancel leaves everything');
      const asked = said.length;
      await redact();
      await p.waitForFunction(() => /^Redacted/.test(document.querySelector('#hint').textContent), null, { timeout: 30000 });
      check(said.slice(asked).some((m) => /ALL of them are taken out/.test(m)), 'asked again', said.slice(asked));
      check(await inFile(await t.saved()) === null, 'after a redaction they\'re gone from the file');
    },
    // Priced work with no bid item, redacted: no trace of its name in the file, and the same total.
    redact: async () => {
      const t = await start('redact'); const { p, check } = t;
      await t.open(await t.make(JOB)); await t.slip();
      await p.evaluate(() => { const s = window.planmark.state; const m = s.items.find((i) => i.page === 1 && i.subject === 'Pipe'); s.items.push({ ...m, id: 'sec', pts: [[144, 200], [432, 200]], subject: 'Hidden vault', payItem: undefined }); window.planmark.markDirty(); });
      await t.look(true); await t.type('#pcWork tr:first-child td:nth-child(5) input', '100'); await t.type('#pcWork tr:first-child td:nth-child(1) input', 'Hidden vault work');
      const was = (await t.look()).total;
      check(was === 'Total: +$10,000.00', 'priced: 100 ft at $100', was);
      await p.evaluate(() => { const s = window.planmark.state; s.items.push({ id: 'rd', type: 'redact', page: 1, quads: [[[100, 220], [500, 220], [500, 180], [100, 180]]], color: '#000000' }); });
      await t.run('applyRedactions'); await p.waitForSelector('#redactDlg[open]'); await p.uncheck('#rdCopy').catch(() => {}); await p.click('#redactDlg button[value=ok]');
      await p.waitForFunction(() => /^Redacted/.test(document.querySelector('#hint').textContent), null, { timeout: 30000 });
      const file = await t.saved();
      const text = await p.evaluate(async (x) => { const { PDFDocument, PDFName } = await import('/vendor/pdf-lib.esm.min.js'); return (await PDFDocument.load(new Uint8Array(x))).catalog.get(PDFName.of('PMPlanChanges')).decodeText(); }, [...file]);
      check(!/vault/i.test(text) && /Redacted/.test(text), 'its name is nowhere in what the file keeps', text.slice(0, 900));
      await t.open(file, 'Again.pdf');
      const r = await t.look();
      check(r.total === was && r.work[0][0] === 'Redacted' && /A redaction took takeoffs/.test(r.notes), 'saved and opened again: the same total', r);
    },
  };
  const want = process.argv.slice(2);
  const list = Object.entries(cases).filter(([n]) => !want.length || want.includes(n));
  await Promise.all([0, 1, 2].map(async () => { for (let c; (c = list.shift());) try { await c[1](); } catch (e) { failed++; console.log(`FAIL ${c[0]}: ${e.message.slice(0, 600)}`); } }));
  await browser.close(); fs.rmSync(root, { recursive: true, force: true });
  console.log(failed ? `${failed} failed` : 'all passed'); process.exit(failed ? 1 : 0);
})();
