// UI check: RFI, submittal and change order pins (Review › RFIs & submittals, and the pin tool).
//   set       a set's list: a pin placed, its status changed once for every sheet, the other PDFs brought up to
//             date, opened again; a change order's link and document
//   saves     a set or PDF that can't be saved, or was changed somewhere else, loses nothing
//   pdf       a PDF with no set: the list is in the PDF; Undo and Redo; saved and opened again; a turned page;
//             words typed on a pin in another app; a list this version can't read
//   revision  pins go onto new revisions, by themselves or with all markups (a set's, and Slip Sheet)
//   excel     a log in, twice, and out
//   closeout  open items are named, and the list goes in the combined set
//   refused   a live session, a certified PDF, a Bluebeam set; a pin's Details; a pin from another list
//   slow      a set that takes long to save: nothing shows before it's saved; another tab or sheet meanwhile
//   ownlist   a PDF that came with its own list: it follows the set's; a log doesn't make its items twice
//   folders   an item's document in another folder than its PDF's, once the item is in the set
//   windows   an item's window names every sheet; what a saved list leaves out; another PDF opened meanwhile
//   switched  another PDF comes to the front in the middle of deleting, linking or saving an item
//   redact    a redacted pin's words are gone from the file
// Run with serve.py running: node tests/ui-pins.js [case ...]  (SHOTS=folder saves pictures)
const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');

// A small PDF: a page per [sheet number, /Rotate], with a border, a title block and some lines.
function pdf(pages) {
  const o = [null, '<</Type/Catalog/Pages 2 0 R>>', `<</Type/Pages/Count ${pages.length}/Kids[${pages.map((_, i) => `${3 + i * 2} 0 R`).join(' ')}]>>`];
  const F = 3 + pages.length * 2;
  pages.forEach(([n, rot = 0], i) => {
    const s = `1 w 20 20 1184 752 re S 1060 20 144 752 re S BT /F 30 Tf 1080 60 Td (${n}) Tj ET 60 300 m 900 300 l S 60 420 m 900 420 l S 200 300 m 260 420 l S 500 330 90 60 re S`;
    o.push(`<</Type/Page/Parent 2 0 R/MediaBox[0 0 1224 792]/Rotate ${rot}/Resources<</Font<</F ${F} 0 R>>>>/Contents ${4 + i * 2} 0 R>>`, `<</Length ${s.length}>>stream\n${s}\nendstream`);
  });
  o.push('<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>');
  let b = '%PDF-1.4\n';
  const at = [];
  for (let i = 1; i < o.length; i++) { at.push(b.length); b += `${i} 0 obj\n${o[i]}\nendobj\n`; }
  const st = b.length;
  return Buffer.from(`${b}xref\n0 ${o.length}\n0000000000 65535 f \n${at.map((v) => `${String(v).padStart(10, '0')} 00000 n \n`).join('')}trailer<</Size ${o.length}/Root 1 0 R>>\nstartxref\n${st}\n%%EOF`, 'latin1');
}

let failed = 0;
const same = (a, b, what) => { const ok = JSON.stringify(a) === JSON.stringify(b); console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}${ok ? '' : `\n     got  ${JSON.stringify(a)}\n     want ${JSON.stringify(b)}`}`); if (!ok) failed++; };
const sheet = (n, title, file, page = 0) => ({ id: n, number: n, title, versions: [{ id: `v${n}`, file, page, rev: '0' }] });

(async () => {
  const root = fs.mkdtempSync(path.join(__dirname, '.tmp-pins-'));
  const browser = await chromium.launch();
  async function open(name, { set = true, extra = {} } = {}) {
    const dir = path.join(root, name);
    fs.mkdirSync(dir);
    const setPath = path.join(dir, 'S.planmarkset');
    fs.writeFileSync(path.join(dir, 'a.pdf'), pdf([['C-1'], ['C-2', 90]]));
    fs.writeFileSync(path.join(dir, 'c3.pdf'), pdf([['C-3']]));
    fs.writeFileSync(path.join(dir, 'Answer.pdf'), pdf([['ANSWER']]));
    if (set) fs.writeFileSync(setPath, JSON.stringify({ planmarkSet: 1, name: 'Sample Ave', sheets: [sheet('C-1', 'Title', 'a.pdf'), sheet('C-2', 'Water', 'a.pdf', 1), sheet('C-3', 'Details', 'c3.pdf')], ...extra }));
    const page = await (await browser.newContext({ viewport: { width: 1400, height: 900 } })).newPage();
    page.setDefaultTimeout(15000);
    const t = { page, dir, setPath, said: [], answer: true, file: (f) => path.join(dir, f), bytes: (f) => fs.readFileSync(path.join(dir, f)) };
    page.on('pageerror', (e) => { console.log(`page error (${name}):`, e.message); failed++; });
    page.on('dialog', (d) => { t.said.push(d.message()); return t.answer ? d.accept() : d.dismiss(); });
    await page.addInitScript(() => { delete window.showSaveFilePicker; window.__exportSink = (bytes, n, dir) => { window.__out = { n, dir, bytes: [...bytes] }; }; });
    await page.goto('http://127.0.0.1:8765/index.html');
    await page.waitForTimeout(700);
    if (await page.$('#recoverDlg[open]')) await page.click('#recoverDlg button[value="later"]');
    const P = (fn, arg) => page.evaluate(fn, arg);
    t.P = P;
    t.load = (f) => P(async (p) => { const r = await (await fetch('/__host', { method: 'POST', body: JSON.stringify({ cmd: 'fileToken', path: p }) })).json(); const b = new Uint8Array(await (await fetch(`/__file/${r.result.token}`)).arrayBuffer()); await window.planmark.openBytes(b, p.split('/').pop(), { path: p }); }, t.file(f));
    t.openSet = async () => { await P((s) => window.planmark.loadSetForTest(s), setPath); await page.click('[data-ltab="sets"]'); };
    t.sheet = async (n) => { await page.click(`#dsList li.sheet[data-sheet="${n}"]`); await page.waitForFunction((x) => document.querySelector('#dsList li.sheet.cur')?.dataset.sheet === x, n); await page.waitForTimeout(300); };
    t.cmd = (c) => P((x) => window.planmarkHost.command(x), c);
    // Clicks a point of the page in front (PDF points).
    t.click = async (pt) => { const q = await P((p) => { const s = window.planmark.state; const pv = s.pages[s.currentPage]; const v = pv.vp.convertToViewportPoint(...p); const r = pv.el.getBoundingClientRect(); return [r.left + v[0], r.top + v[1]]; }, pt); await page.mouse.click(...q); };
    t.pins = () => P(() => window.planmark.state.items.filter((i) => i.pin).map((i) => [i.pin.k, i.pin.n, i.pin.st, i.page]));
    t.set = () => JSON.parse(fs.readFileSync(setPath, 'utf8'));
    t.disk = (f) => P(async (b) => { const r = await (await import('/src/pdfio.js')).importPdf(new Uint8Array(b), () => '#000'); return { pins: r.items.filter((i) => i.pin).map((i) => [i.page, i.text]), log: r.pinLog }; }, [...t.bytes(f)]);
    t.rows = () => page.$$eval('#pnlBody tr[data-i]', (l) => l.map((r) => [...r.cells].map((c) => c.textContent.trim())));
    t.list = async () => { if (!await page.$('#pinsDlg[open]')) await t.cmd('pins'); await page.waitForSelector('#pinsDlg[open]'); await page.selectOption('#pnlShow', 'all'); };
    t.close = () => page.click('#pinsDlg button[value=cancel]');
    t.item = async (f) => { await page.waitForSelector('#pinDlg[open]'); for (const [id, v] of Object.entries(f)) { if (await page.$eval(id, (e) => e.tagName) === 'SELECT') await page.selectOption(id, v); else await page.fill(id, v); } };
    t.save = async () => { await page.click('#pneSave'); await page.waitForFunction(() => !document.querySelector('#pinDlg').open); await page.waitForTimeout(250); };
    t.save1 = async () => { await P(() => window.planmark.save(false)); await page.waitForFunction(() => !window.planmark.state.dirty); };
    t.tip = (i = 0) => P(async (n) => (await import('/src/pins.js')).pinSpot(window.planmark.state.items.filter((x) => x.pin)[n]).tip.map(Math.round), i);
    return t;
  }
  const shot = async (t, n) => { if (process.env.SHOTS) await t.page.screenshot({ path: path.join(process.env.SHOTS, `${n}.png`) }); };
  const cases = {
    set: async () => {
      const t = await open('set');
      await t.openSet();
      await t.sheet('C-1');
      await t.cmd('tool:pin');
      await t.click([400, 420]);
      await t.item({ '#pneTitle': 'Storm drain hits the gas line', '#pneStatus': 'Waiting for answer', '#pneWho': 'Design engineer', '#pneDue': '2020-01-05' });
      await shot(t, 'item');
      await t.save();
      same(await t.pins(), [['rfi', '1', 'Waiting for answer', 0]], 'a click with the pin tool makes an item and its pin');
      same(await t.tip(), [400, 420], 'the pin\'s point is where it was clicked');
      same(t.set().pinLog?.list.map((e) => [e.k, e.n, e.t]), [['rfi', '1', 'Storm drain hits the gas line']], 'the item is kept in the set');
      await shot(t, 'placed');
      await t.sheet('C-2');
      await t.cmd('tool:pin');
      await t.click([500, 300]);
      const id = t.set().pinLog.list[0].id;
      await t.item({ '#pneItem': id });
      await t.save();
      same([(await t.pins()).map((p) => p[3]), t.set().pinLog.list.length, await t.tip(1)], [[0, 1], 1, [500, 300]], 'the same item pinned on a second sheet, turned 90°');
      await shot(t, 'turned');
      await t.save1();
      await t.sheet('C-3');
      await t.cmd('tool:pin');
      await t.click([300, 300]);
      await t.item({ '#pneItem': id });
      await t.save();
      await t.save1();
      // (C-3's PDF is the one in front; a.pdf isn't open: one tab is reused for the set's sheets)
      await t.list();
      same(await t.rows(), [['RFI 1', 'Storm drain hits the gas line', 'C-1 C-2 C-3', 'Waiting for answer', 'Design engineer', '1/5/2020']], 'one row for the three sheets');
      same([await t.page.textContent('#pnlSum'), await t.page.isHidden('#pnlStale')], ['1 of 1 is still open. RFI 1 is overdue.', true], 'what\'s open and overdue');
      await shot(t, 'list');
      // A change order, and the RFI led to it.
      await t.page.click('#pnlNew');
      await t.item({ '#pneItem': 'new:co' });
      await t.item({ '#pneTitle': 'Move the storm drain <b>', '#pneAmt': '$12,500.50' });
      await t.save();
      await t.page.click('#pnlBody tr[data-i="0"] td:nth-child(2)');
      await t.page.evaluate((f) => { window.__devPick = () => [f]; }, t.file('Answer.pdf'));
      await t.page.waitForSelector('#pinDlg[open]');
      await t.page.click('#pneDocPick');
      await t.page.waitForFunction(() => document.querySelector('#pneDoc').textContent === 'Answer.pdf');
      const co = t.set().pinLog.list[1].id;
      await shot(t, 'edit');
      await t.item({ '#pneStatus': 'Answered', '#pneLink': co });
      await t.save();
      const e = t.set().pinLog.list[0];
      same([e.st, e.link === co, e.doc, t.set().pinLog.list[1].amt], ['Answered', true, 'Answer.pdf', 12500.5], 'status, link, document and amount are kept');
      same((await t.rows())[1].slice(0, 3), ['CO 1', 'Move the storm drain <b>', 'Not on a sheet'], 'an item with no pin, and its title shown as typed');
      same(await t.pins(), [['rfi', '1', 'Answered', 0]], 'the pin on the sheet in front follows at once');
      same([await t.page.isVisible('#pnlStale'), (await t.disk('a.pdf')).pins.map((x) => x[1].split('\n')[1])], [true, ['Status: Waiting for answer', 'Status: Waiting for answer']], 'pins in a PDF that isn\'t open still say the old status there, and the window says so');
      await t.page.click('#pnlUpdate');
      await t.page.waitForFunction(() => /Updated the pins/.test(document.querySelector('#pnlNote').textContent));
      same([await t.page.isHidden('#pnlStale'), (await t.disk('a.pdf')).pins.map((x) => x[1].split('\n')[1])], [true, ['Status: Answered', 'Status: Answered']], 'Update pins writes them');
      const priv = t.bytes('a.pdf').toString('latin1') + JSON.stringify((await t.disk('a.pdf')));
      same([/12500|12,500|Answer\.pdf/.test(priv), (await t.disk('a.pdf')).log], [false, null], 'amounts, documents and the list aren\'t in the sheets\' PDFs');
      await t.save1();
      // Opens the sheet a pin is on.
      await t.page.click('#pnlBody tr[data-i="0"] [data-go="1"]');
      await t.page.waitForTimeout(900);
      same(await t.P(() => [window.planmark.state.fileName, window.planmark.state.currentPage, !!window.planmark.state.sel]), ['a.pdf', 1, true], 'a click on a sheet goes to its pin');
      same(await t.P(() => window.planmark.state.dirty), false, 'looking at it doesn\'t change the PDF');
      await shot(t, 'closed');
      // Hide closed.
      await t.P(() => { window.planmark.state.sel = null; });
      await t.list();
      await t.page.check('#pnlHide');
      await t.close();
      await t.P(() => window.planmark.renderAll()); await t.page.waitForTimeout(300);
      same(await t.page.$$eval('.overlay [data-id]', (l) => l.length), 0, 'closed pins can be hidden here');
      await t.list(); await t.page.uncheck('#pnlHide'); await t.close();
      // The same number twice.
      await t.list();
      await t.page.click('#pnlNew');
      await t.item({ '#pneItem': 'new:rfi' });
      await t.item({ '#pneNo': 'RFI-001', '#pneTitle': 'Again' });
      await t.page.click('#pneSave');
      same([await t.page.isVisible('#pneErr'), t.set().pinLog.list.length], [true, 2], 'a number that\'s in the list already is stopped');
      await t.page.click('#pinDlg button[value=cancel]');
      // Deleted from the list: its pins come off, in the PDFs not open when they're updated.
      await t.page.click('#pnlBody tr[data-i="0"] td:nth-child(2)');
      await t.page.click('#pneDelete');
      await t.page.waitForFunction(() => document.querySelectorAll('#pnlBody tr[data-i]').length === 1);
      same([await t.pins(), t.set().pinLog.list.map((x) => x.k), (await t.disk('c3.pdf')).pins.length], [[], ['co'], 1], 'deleted: off the sheet in front and the list');
      await t.page.click('#pnlUpdate');
      await t.page.waitForFunction(() => /Updated the pins/.test(document.querySelector('#pnlNote').textContent));
      same((await t.disk('c3.pdf')).pins.length, 0, 'and off the other PDF once updated');
    },

    saves: async () => {
      const t = await open('saves');
      const no = { set: false, pdf: false };
      await t.page.route('**/__host', async (route) => {
        const m = JSON.parse(route.request().postData() || '{}');
        if ((no.set && m.cmd === 'saveFile' && /planmarkset$/.test(m.path || m.name || '')) || (no.pdf && m.cmd === 'save')) { await route.fulfill({ json: { error: 'The disk is full.' } }); return; }
        await route.continue();
      });
      await t.openSet();
      await t.sheet('C-1');
      const was = t.set();
      no.set = true;
      const add = async (pt, more) => { await t.cmd('tool:pin'); await t.click(pt); await t.item(more); await t.save(); };
      await add([400, 420], { '#pneTitle': 'One' });
      same([await t.pins(), t.set(), /disk is full/.test(t.said.at(-1))], [[], was, true], 'the set can\'t be saved: no pin, no item, and it says so');
      no.set = false;
      await add([400, 420], { '#pneTitle': 'One' });
      await t.save1();
      same((await t.pins()).length, 1, 'then it works');
      no.set = true;
      await t.list();
      await t.page.click('#pnlBody tr[data-i="0"] td:nth-child(2)');
      await t.item({ '#pneStatus': 'Void' });
      await t.save();
      no.set = false;
      same([(await t.pins())[0][2], t.set().pinLog.list[0].st, (await t.rows())[0][3]], ['Draft', 'Draft', 'Draft'], 'an edit that can\'t be saved goes back, on the sheet too');
      await t.close();
      // A PDF that can't be written keeps its old pins, and is still listed.
      await t.sheet('C-3');
      await t.list();
      await t.page.click('#pnlBody tr[data-i="0"] td:nth-child(2)');
      await t.item({ '#pneStatus': 'Answered' });
      await t.save();
      const before = t.bytes('a.pdf');
      no.pdf = true;
      await t.page.click('#pnlUpdate');
      await t.page.waitForFunction(() => /Updated the pins in 0/.test(document.querySelector('#pnlNote').textContent));
      no.pdf = false;
      same([t.bytes('a.pdf').equals(before), await t.page.isVisible('#pnlStale'), /disk is full/.test(t.said.at(-1))], [true, true, true], 'a PDF that can\'t be saved stays as it was, and is said');
      // Changed by someone else since it was read.
      await t.page.waitForTimeout(20);
      const d = new Date(Date.now() + 5000);
      fs.utimesSync(t.file('a.pdf'), d, d);
      await t.page.click('#pnlUpdate');
      await t.page.waitForFunction(() => /Updated the pins in 0/.test(document.querySelector('#pnlNote').textContent) && !document.querySelector('#pnlForm').disabled);
      same([t.bytes('a.pdf').equals(before), /changed meanwhile/.test(t.said.at(-1))], [true, true], 'a PDF changed meanwhile isn\'t written over');
      await t.page.click('#pnlUpdate');
      await t.page.waitForFunction(() => /Updated the pins in 1/.test(document.querySelector('#pnlNote').textContent));
      same((await t.disk('a.pdf')).pins[0][1].split('\n')[1], 'Status: Answered', 'the next try does it');
      // The set changed by someone else: their item and their version stay.
      const theirs = t.set();
      theirs.pinLog.list.push({ ...theirs.pinLog.list[0], id: 'theirs', n: '9', t: 'Theirs' });
      fs.writeFileSync(t.setPath, JSON.stringify(theirs));
      fs.utimesSync(t.setPath, d, d);
      await t.page.click('#pnlBody tr[data-i="0"] td:nth-child(2)');
      await t.item({ '#pneStatus': 'Void' });
      await t.save();
      await t.page.waitForTimeout(400);
      same([t.set().pinLog.list.map((x) => [x.n, x.st]), (await t.pins()).length], [[['1', 'Answered'], ['9', 'Answered']], 0], 'the set was changed elsewhere: the newer one is opened, and kept');
    },

    pdf: async () => {
      const t = await open('pdf', { set: false });
      await t.load('a.pdf');
      await t.cmd('tool:pin');
      await t.click([400, 420]);
      await t.item({ '#pneItem': 'new:sub', '#pneTitle': 'Slurry mix', '#pneText': 'Mix 7 <i>', '#pneDue': '2099-01-05' });
      await t.save();
      const state = () => t.P(() => [window.planmark.state.items.length, window.planmark.state.pinLog?.list.length || 0]);
      same(await state(), [1, 1], 'a pin and its item');
      await t.cmd('undo'); await t.page.waitForTimeout(200);
      same(await state(), [0, 0], 'Undo takes both back');
      await t.cmd('redo'); await t.page.waitForTimeout(200);
      same(await state(), [1, 1], 'Redo puts them back');
      await t.list();
      await t.page.click('#pnlBody tr[data-i="0"] td:nth-child(2)');
      await t.item({ '#pneStatus': 'Approved as noted' });
      await t.save(); await t.close();
      const tipWas = await t.tip();
      await shot(t, 'done');
      await t.cmd('undo'); await t.page.waitForTimeout(200);
      same([await t.pins(), await t.tip()], [[['sub', '1', 'In review', 0]], tipWas], 'Undo of a status takes the pin back too; its point never moves');
      await t.cmd('redo'); await t.page.waitForTimeout(200);
      await t.save1();
      const d = await t.disk('a.pdf');
      same([d.log.list.map((e) => [e.n, e.st, e.text]), d.pins], [[['1', 'Approved as noted', 'Mix 7 <i>']], [[0, 'Submittal 1: Slurry mix\nStatus: Approved as noted\nDue: 1/5/2099']]], 'saved in the PDF: the list, and the pin\'s words without the notes');
      // Turned: the point stays where it was, and the pin is upright again.
      await t.page.evaluate(() => window.planmark.rotateForTest(90)); await t.page.waitForTimeout(700);
      same([await t.tip(), await t.P(() => window.planmark.state.items[0].rot)], [tipWas, 90], 'the page turned: the point stays, the pin is upright');
      await shot(t, 'pdf-turned');
      await t.cmd('undo'); await t.page.waitForTimeout(500);
      // Words typed on the pin in another app.
      await t.P(async () => {
        const s = window.planmark.state;
        s.items[0].text += '\nCall the supplier';
        window.planmark.syncAllPinsForTest();
      });
      same(await t.P(() => [window.planmark.state.items[0].comment, window.planmark.state.items[0].text.split('\n').length]), ['Call the supplier', 3], 'words typed on a pin somewhere else are kept as its comment');
      // A list from a later version.
      const odd = await t.P(async (b) => {
        const { PDFDocument, PDFName, PDFHexString } = await import('/vendor/pdf-lib.esm.min.js');
        const doc = await PDFDocument.load(new Uint8Array(b));
        doc.catalog.set(PDFName.of('PMPins'), PDFHexString.fromText('{"v":2,"later":"KEEP"}'));
        return [...await doc.save({ useObjectStreams: false })];
      }, [...t.bytes('a.pdf')]);
      fs.writeFileSync(t.file('later.pdf'), Buffer.from(odd));
      await t.load('later.pdf');
      await t.cmd('pins'); await t.page.waitForTimeout(200);
      same([/newer PlanMark/.test(t.said.at(-1)), !!await t.page.$('#pinsDlg[open]')], [true, false], 'a list this version can\'t read isn\'t opened');
      await t.P(() => { const pm = window.planmark; pm.editItemForTest(pm.state.items[0].id, { comment: 'x' }); });
      await t.save1();
      same((await t.disk('later.pdf')).log, { v: 2, later: 'KEEP' }, 'and stays in the PDF as it is');
    },

    windows: async () => {
      const t = await open('windows');
      await t.openSet();
      await t.sheet('C-3');
      await t.cmd('tool:pin'); await t.click([300, 300]);
      same(await t.page.$$eval('#pneItem optgroup', (l) => l.length), 0, 'nothing in the list yet: no headings for it');
      await t.item({ '#pneTitle': 'Depth?', '#pneDue': '2099-01-05' });
      same(await t.page.$$eval('#pinDlg input[type=date]', (l) => l.map((d) => d.classList.contains('nodate'))), [true, false, true], 'the empty dates are marked (the Mac app would show today\'s in them)');
      // A date typed only in part: not dropped unsaid, still seen, and not in the next item's window.
      const box = async () => t.page.$eval('#pneSent', (d) => [d.value, d.validity.badInput, d.classList.contains('nodate')]);
      await t.page.focus('#pneSent'); await t.page.keyboard.type('03'); await t.page.focus('#pneTitle');
      same(await box(), ['', true, false], 'a half-typed date isn\'t taken for an empty one');
      await t.page.click('#pneSave');
      same([await t.page.textContent('#pneErr'), t.set().pinLog], ['The sent date isn\'t complete. Finish it, or clear it.', undefined], 'and isn\'t dropped unsaid');
      await t.page.click('#pinDlg button[value=cancel]');
      await t.cmd('tool:pin'); await t.click([300, 300]); await t.page.waitForSelector('#pinDlg[open]');
      same(await box(), ['', false, true], 'nor left in the next item\'s window');
      await t.item({ '#pneTitle': 'Depth?', '#pneDue': '2099-01-05' });
      await t.save(); await t.save1();
      const id = t.set().pinLog.list[0].id;
      await t.sheet('C-1');
      await t.cmd('tool:pin'); await t.click([400, 420]);
      same(await t.page.$$eval('#pneItem optgroup', (l) => l.map((g) => g.label)), ['In the list: open'], 'nothing closed: no heading for it');
      await t.item({ '#pneItem': id }); await t.save(); await t.save1();
      // Opened from its pin: the sheets in the set's other PDFs too.
      const on = () => t.page.textContent('#pneSheets');
      await t.cmd('tool:select'); await t.page.waitForTimeout(200);
      const q = await t.page.evaluate(() => { const r = document.querySelector('.overlay [data-id]').getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 3]; });
      await t.page.mouse.dblclick(...q);
      await t.page.click('#pPinOpen'); await t.page.waitForSelector('#pinDlg[open]');
      await t.page.waitForFunction(() => !/Looking/.test(document.querySelector('#pneSheets').textContent));
      same(await on(), 'C-1 C-3', 'an item opened from its pin names every sheet it\'s on');
      await t.page.click('#pneSheets [data-go="1"]'); await t.page.waitForTimeout(900);
      same(await t.P(() => window.planmark.state.fileName), 'c3.pdf', 'and goes there');
      // What a saved list leaves out.
      await t.list();
      await t.page.click('#pnlNew'); await t.item({ '#pneTitle': 'Curb', '#pneStatus': 'Answered' }); await t.save();
      const saved = async (b) => { await t.P(() => { window.__out = null; }); await t.page.click(b); await t.page.waitForFunction(() => window.__out); return t.P(async (x) => { const u = new Uint8Array(window.__out.bytes); if (x) return (await (await import('/src/xlsx.js')).readXlsx(u)).flat().join(' '); const d = await window.pdfjsLib.getDocument({ data: u }).promise; return (await (await d.getPage(1)).getTextContent()).items.map((i) => i.str).join(' '); }, b === '#pnlXlsx'); };
      same([/Only part/.test(await saved('#pnlPdf')), /Only part/.test(await saved('#pnlXlsx'))], [false, false], 'the whole list doesn\'t say it\'s a part');
      await t.page.selectOption('#pnlShow', 'open');
      const part = 'Only part of the list: 1 of its 2 items (Still open).';
      const said = await saved('#pnlPdf');
      same([said.includes(part), said.includes('In the whole list, 1 of 2 is still open.'), (await saved('#pnlXlsx')).includes(part)], [true, true, true], 'a list saved with only the open ones says so');
      // Another PDF comes to the front (from Finder), with the list open, then with an item's window open.
      fs.writeFileSync(t.file('other.pdf'), pdf([['X-1']]));
      await t.page.selectOption('#pnlShow', 'all');
      await t.load('other.pdf'); await t.page.waitForTimeout(500);
      same([await t.page.textContent('#pnlScope'), await t.rows()], ['This PDF', []], 'the list window follows to the PDF in front');
      await t.page.click('#pnlNew'); await t.item({ '#pneTitle': 'Only in other.pdf' });
      await t.load('a.pdf'); await t.page.waitForTimeout(500);
      await t.save();
      same([await t.P(() => [window.planmark.state.fileName, window.planmark.state.pinLog?.list.map((e) => e.t)]), t.set().pinLog.list.map((e) => e.t)], [['other.pdf', ['Only in other.pdf']], ['Depth?', 'Curb']], 'an item being typed goes in the list it was opened for, not the one of a PDF opened meanwhile');
      same((await t.rows()).map((r) => r[1]), ['Only in other.pdf'], 'and the window shows that list');
      await t.page.click('#pnlBody tr[data-i="0"] td:nth-child(2)'); await t.item({ '#pneStatus': 'Answered' });
      await t.load('c3.pdf'); await t.page.waitForTimeout(300);
      await t.save();
      same([await t.P(() => window.planmark.state.pinLog?.list.map((e) => e.st)), t.set().pinLog.list.length], [['Answered'], 2], 'the same for a change to an item');
      await t.close();
      // The pin tool's button has a short name.
      same(await t.page.$$eval('[data-tool="pin"]', (l) => l.every((b) => b.textContent.length < 12)), true, 'the pin tool\'s button has a short name');
    },

    switched: async () => {
      const t = await open('switched');
      await t.openSet();
      await t.sheet('C-1');
      await t.cmd('tool:pin'); await t.click([400, 420]); await t.item({ '#pneTitle': 'Depth?' }); await t.save(); await t.save1();
      const id = t.set().pinLog.list[0].id;
      await t.sheet('C-3');
      await t.cmd('tool:pin'); await t.click([300, 300]); await t.item({ '#pneItem': id }); await t.save(); await t.save1();
      await t.sheet('C-1');
      // A copy of the sheet, with the same item on it, that isn't in the set.
      fs.copyFileSync(t.file('a.pdf'), t.file('copy.pdf'));
      // (reading C-3's PDF waits until it's let go)
      await t.P(() => { const real = window.fetch; window.__held = 0; const gate = new Promise((r) => { window.__go = r; }); window.fetch = async (u, o) => { if (typeof o?.body === 'string' && o.body.includes('c3.pdf')) { window.__held++; await gate; } return real(u, o); }; });
      const openPin = async () => {
        await t.cmd('tool:select'); await t.page.waitForTimeout(200);
        const q = await t.page.evaluate(() => { const x = document.querySelector('.overlay [data-id]').getBoundingClientRect(); return [x.left + x.width / 2, x.top + x.height / 3]; });
        await t.page.mouse.dblclick(...q); await t.page.click('#pPinOpen'); await t.page.waitForSelector('#pinDlg[open]');
      };
      await openPin();
      await t.page.click('#pneDelete');
      await t.page.waitForTimeout(300);
      same([await t.P(() => window.__held > 0), t.set().pinLog.list.length, t.said.length], [true, 1, 0], 'Delete waits for the set\'s other sheets to be read');
      await t.load('copy.pdf'); await t.page.waitForTimeout(300);
      await t.P(() => window.__go());
      await t.page.waitForTimeout(1500);
      same([t.said.map((x) => x.split('\n')[0]), /C-1, C-3/.test(t.said[0]), t.set().pinLog.list.length, t.set().pinLog.gone], [['Delete RFI 1 from the list?'], true, 0, [id]], 'the item is deleted from the set it was opened in');
      await t.load('copy.pdf'); await t.page.waitForTimeout(400);
      same([await t.pins(), await t.P(() => window.planmark.state.pinLog)], [[['rfi', '1', 'Draft', 0]], null], 'not from the PDF that came to the front meanwhile');
      await t.page.context().close();

      // A document linked while another folder's PDF is in front.
      const d = await open('linked', { set: false });
      for (const x of ['Drawings', 'Letters', 'Phase2', 'Phase2/Drawings']) fs.mkdirSync(d.file(x));
      fs.copyFileSync(d.file('a.pdf'), d.file('Drawings/C1.pdf')); fs.copyFileSync(d.file('a.pdf'), d.file('Phase2/Drawings/C2.pdf')); fs.copyFileSync(d.file('Answer.pdf'), d.file('Letters/RFI1.pdf'));
      await d.load('Drawings/C1.pdf');
      await d.list(); await d.page.click('#pnlNew'); await d.item({ '#pneTitle': 'Depth?' });
      await d.load('Phase2/Drawings/C2.pdf'); await d.page.waitForTimeout(300);
      await d.P((f) => { window.__devPick = () => [f]; }, d.file('Letters/RFI1.pdf'));
      await d.page.click('#pneDocPick'); await d.page.waitForFunction(() => document.querySelector('#pneDoc').textContent !== 'None');
      await d.save();
      same(await d.P(() => [window.planmark.state.fileName, window.planmark.state.pinLog?.list.map((e) => e.doc)]), ['C1.pdf', ['../Letters/RFI1.pdf']], 'a document is linked from the PDF the item is in');
      // And opened from there, with another PDF in front when it's asked for.
      await d.page.click('#pnlBody tr[data-i="0"] td:nth-child(2)'); await d.page.waitForSelector('#pinDlg[open]');
      await d.load('Phase2/Drawings/C2.pdf'); await d.page.waitForTimeout(300);
      await d.page.click('#pneDocGo'); await d.page.waitForTimeout(900);
      same([await d.P(() => window.planmark.state.fileName), d.said], ['RFI1.pdf', []], 'and opened from there');
      // The list saved as a PDF, with another PDF in front by the time it's made: still offered beside its own.
      await d.load('Drawings/C1.pdf'); await d.list();
      const was = await d.P((p) => { window.__out = null; document.querySelector('#pnlPdf').click(); return window.planmark.openBytes(new Uint8Array(), 'C2.pdf', { path: p }).then(() => !window.__out); }, d.file('Phase2/Drawings/C2.pdf'));
      await d.page.waitForFunction(() => window.__out);
      same([was, await d.P(() => [window.planmark.state.fileName, window.__out.n, window.__out.dir])], [true, ['C2.pdf', 'C1 - RFIs, submittals and change orders.pdf', d.file('Drawings')]], 'a list being saved is offered in its own PDF\'s folder');
    },

    revision: async () => {
      for (const carry of [true, false]) { // (with all markups, and the pins by themselves)
        const t = await open(`revision-${carry}`);
        await t.openSet();
        await t.sheet('C-3');
        await t.cmd('tool:pin'); await t.click([300, 300]); await t.item({ '#pneTitle': 'Depth?' }); await t.save();
        await t.P(() => { const pm = window.planmark; pm.addItemForTest({ id: 'box', type: 'rect', page: 0, rect: [100, 350, 200, 400], color: '#e03131', width: 2 }); });
        await t.save1();
        fs.writeFileSync(t.file('C-3 Rev 1.pdf'), pdf([['C-3']]));
        await t.page.evaluate((f) => { window.__devPick = () => [f]; document.querySelector('#hint').textContent = ''; }, t.file('C-3 Rev 1.pdf'));
        await t.page.click('#dsAdd'); await t.page.waitForSelector('#addDlg[open]');
        await t.page.uncheck('#daReport'); await t.page.setChecked('#daCarry', carry);
        same(await t.page.isDisabled('#daPins'), carry, `the pins' own choice counts when markups ${carry ? 'come along anyway' : 'stay behind'}`);
        await t.page.click('#addDlg button[value="ok"]');
        await t.page.waitForFunction(() => /^Added/.test(document.querySelector('#hint').textContent) && !document.querySelector('#addDlg').open);
        const now = await t.P(async (b) => { const r = await (await import('/src/pdfio.js')).importPdf(new Uint8Array(b), () => '#000'); const P = await import('/src/pins.js'); return r.items.map((i) => (i.pin ? ['pin', P.pinSpot(i).tip.map(Math.round)] : [i.type])); }, [...t.bytes('C-3 Rev 1.pdf')]);
        same(now, carry ? [['pin', [300, 300]], ['rect']] : [['pin', [300, 300]]], `on the new revision, at the same spot (${carry ? 'with' : 'without'} the other markups)`);
        await t.list();
        same((await t.rows()).map((r) => r.slice(0, 3)), [['RFI 1', 'Depth?', 'C-3']], 'still one item, on the sheet as it is now');
        await t.page.context().close();
      }
      // Slip Sheet in a PDF with its own list.
      const t = await open('slip', { set: false });
      await t.load('a.pdf');
      await t.cmd('tool:pin'); await t.click([400, 420]); await t.item({ '#pneTitle': 'Depth?' }); await t.save();
      await t.P(() => { const pm = window.planmark; pm.addItemForTest({ id: 'box', type: 'rect', page: 0, rect: [100, 350, 200, 400], color: '#e03131', width: 2 }); });
      await t.P(() => window.planmarkHost.command('slipSheet')); await t.page.waitForSelector('#slipDlg[open]');
      await t.page.setInputFiles('#slipDlg input[type=file], #slFile', { name: 'C-1 Rev 1.pdf', mimeType: 'application/pdf', buffer: pdf([['C-1']]) });
      await t.page.waitForFunction(() => !document.querySelector('#slOk').disabled);
      await t.page.uncheck('#slCarry');
      await t.page.click('#slOk');
      await t.page.waitForFunction(() => /^Slip sheet done/.test(document.querySelector('#hint').textContent));
      same(await t.P(() => window.planmark.state.items.filter((i) => i.pin || i.type === 'rect').map((i) => [i.type, i.page])), [['flag', 1], ['rect', 1], ['flag', 0]], 'Slip Sheet: the pin is on the new page too, the other markup only on the old one');
      await t.list();
      same((await t.rows())[0][2], 'p.1', 'the list counts the new page, not the old one behind it');
      await t.page.context().close();
      // A blank new sheet on another paper size, and only the pins come along: asked about its place for a pin, not
      // for a markup that stays behind.
      const b = await open('paper', { set: false });
      await b.load('a.pdf');
      await b.P(() => { const pm = window.planmark; pm.addItemForTest({ id: 'box', type: 'rect', page: 0, rect: [100, 350, 200, 400], color: '#e03131', width: 2 }); });
      const blank = Buffer.from(pdf([['C-1']]).toString('latin1').replace('[0 0 1224 792]', '[0 0 612 792] ').replace(/stream\n[^]*?\nendstream/, (x) => `stream\n${'BT /F 12 Tf 540 30 Td (C-1) Tj ET'.padEnd(x.length - 17)}\nendstream`), 'latin1');
      const slip = async (page) => {
        await b.P((i) => { document.querySelector('#hint').textContent = ''; window.planmark.state.currentPage = i; }, page);
        await b.cmd('slipSheet'); await b.page.waitForSelector('#slipDlg[open]');
        await b.page.setInputFiles('#slipDlg input[type=file], #slFile', { name: 'C-1 Rev 1.pdf', mimeType: 'application/pdf', buffer: blank });
        await b.page.waitForFunction(() => !document.querySelector('#slOk').disabled);
        await b.page.uncheck('#slCarry');
        const n = b.said.length;
        await b.page.click('#slOk'); await b.page.waitForTimeout(2500);
        return b.said.slice(n).map((x) => /can't tell where the drawing is/.test(x));
      };
      const at = () => b.P(() => window.planmark.state.items.filter((i) => i.pin || i.type === 'rect').map((i) => [i.type, i.page]));
      await b.cmd('tool:pin'); await b.click([400, 420]); await b.item({ '#pneTitle': 'Depth?' }); await b.save();
      b.answer = false;
      same([await slip(0), await at()], [[true], [['rect', 0], ['flag', 0]]], 'on another paper size, a pin\'s place is asked about, and Cancel changes nothing');
      b.answer = true;
      await b.P(() => { window.planmark.state.items.find((x) => x.pin).page = 1; }); // (the only pin is on the other sheet)
      same([await slip(0), await at()], [[], [['rect', 1], ['flag', 2]]], 'not for a markup that isn\'t coming along');
    },

    excel: async () => {
      const t = await open('excel');
      await t.openSet();
      await t.sheet('C-1');
      const book = async (f, rows) => { const b = await t.P(async (r) => [...(await import('/src/xlsx.js')).makeXlsx([{ name: 'Log', widths: [], rows: r }])], rows); fs.writeFileSync(t.file(f), Buffer.from(b)); await t.page.evaluate((p) => { window.__devPick = () => [p]; }, t.file(f)); };
      const bring = async () => { const n = t.said.length; await t.page.click('#pnlImport'); await t.page.waitForTimeout(700); return t.said.slice(n); };
      await t.list();
      await book('log.xlsx', [['Sample Ave RFI log'], [], ['RFI No.', 'Subject', 'Status', 'Ball in Court', 'Date Sent', 'Due Date', 'CO No.'], ['RFI-003', 'Gas line <b>', 'Open', 'Engineer', 46400, '1/5/2027', ''], ['RFI-004', 'Curb', 'Closed', '', 46401, 'soon', ''], ['', '', ''], ['RFI-004', 'Twice', '', '', '', '', '']]);
      const said = await bring();
      same([/2 new, 0 changed/.test(said[0]), /more than once.*RFI 004/.test(said[0].replace(/\n/g, ' ')), /1 date couldn't/.test(said[0])], [true, true, true], 'a log: what it has is said before it goes in');
      same(t.set().pinLog.list.map((e) => [e.k, e.n, e.t, e.st, e.who, e.sent, e.due, e.text]), [['rfi', '003', 'Gas line <b>', 'Open', 'Engineer', '2027-01-13', '2027-01-05', ''], ['rfi', '004', 'Curb', 'Closed', '', '2027-01-14', '', 'Due: soon']], 'its rows are in the list, Excel\'s dates read');
      same(/list already/.test((await bring())[0]), true, 'the same log again changes nothing');
      await t.page.click('#pnlXlsx'); await t.page.waitForFunction(() => window.__out);
      const out = await t.P(async () => { const X = await import('/src/xlsx.js'); const P = await import('/src/pins.js'); return P.readPinLog(await X.readXlsx(new Uint8Array(window.__out.bytes))).rows.map((r) => [r.k, r.n, r.t, r.st, r.sent]); });
      same(out, [['rfi', '003', 'Gas line <b>', 'Open', '2027-01-13'], ['rfi', '004', 'Curb', 'Closed', '2027-01-14']], 'the list out to Excel reads back the same');
      await book('subs.xlsx', [['No.', 'Description', 'Status'], ['12', 'Slurry', 'Approved']]);
      await t.page.click('#pnlImport'); await t.page.waitForSelector('#pinKindDlg[open]');
      await t.page.selectOption('#pkKind', 'sub'); await t.page.click('#pinKindDlg button[value=ok]'); await t.page.waitForTimeout(600);
      same((await t.rows()).map((r) => r[0]), ['RFI 003', '✓ RFI 004', '✓ SUB 12'], 'a log that doesn\'t say what it is: asked once');
      await shot(t, 'excel');
      await book('other.xlsx', [['Name', 'Phone'], ['A', '1']]);
      same(/No log was found/.test((await bring())[0]), true, 'a workbook with no log in it');
    },

    closeout: async () => {
      const E = (id, k, n, st, t) => ({ id, k, n, st, t, who: '', sent: '', due: '', back: '', text: 'PRIVATE', amt: null, doc: '', link: null, plan: null });
      const t = await open('closeout', { extra: { pinLog: { v: 1, id: 'L', gone: [], list: [E('a', 'rfi', '16', 'Waiting for answer', 'Gas line'), E('b', 'sub', '3', 'Approved', 'Pipe'), E('c', 'co', '2', 'In review', 'No pin')] } } });
      await t.openSet();
      await t.sheet('C-1');
      for (const [id, pt] of [['a', [400, 420]], ['b', [200, 300]]]) { await t.cmd('tool:pin'); await t.click(pt); await t.item({ '#pneItem': id }); await t.save(); }
      await t.save1();
      await t.cmd('asBuilt'); await t.page.waitForSelector('#asBuiltDlg[open]');
      const needs = await t.page.$$eval('#abBody tr', (l) => l.map((r) => r.cells[5].innerText));
      same([/RFI 16 is still open \(Waiting for answer\)/.test(needs[0]), /Submittal 3/.test(needs[0]), /RFI/.test(needs[1])], [true, false, false], 'the closeout names what\'s open on a sheet, not what\'s closed');
      same(/Still open, and not pinned on a sheet: CO 2\./.test(await t.page.textContent('#abNote')), true, 'and what\'s open with no pin');
      await shot(t, 'closeout');
      await t.page.click('#abExport'); await t.page.waitForSelector('#setPdfDlg[open]');
      await t.page.check('#spPins'); await t.page.click('#spGo');
      await t.page.waitForFunction(() => window.__out);
      const got = await t.P(async () => { const pdf = await (await import('/vendor/pdf.min.mjs').catch(() => ({ getDocument: window.pdfjsLib?.getDocument }))).getDocument({ data: new Uint8Array(window.__out.bytes) }).promise; const words = []; for (let i = 1; i <= pdf.numPages; i++) words.push((await (await pdf.getPage(i)).getTextContent()).items.map((x) => x.str).join(' ')); return [words, await pdf.getPageLabels(), (await pdf.getOutline()).at(-1).title]; }).catch((e) => e.message);
      same([got[0]?.length, /RFI 16/.test(got[0]?.[0]), /Gas line/.test(got[0]?.[3]), /CO 2.*Not on a sheet/.test(got[0]?.[3]), /PRIVATE/.test(got[0]?.join(' ')), got[1]?.at(-1), got[2]], [4, true, true, true, false, 'List 1', 'RFIs, submittals and change orders'], 'the combined set: pins on the sheets, and the list as the last page');
      if (process.env.SHOTS) fs.writeFileSync(path.join(process.env.SHOTS, 'combined.pdf'), Buffer.from(await t.P(() => window.__out.bytes)));
    },

    refused: async () => {
      const t = await open('refused', { set: false });
      await t.load('c3.pdf');
      await t.cmd('tool:pin'); await t.click([300, 300]); await t.item({ '#pneTitle': 'Depth?' }); await t.save();
      const all = () => t.P(() => JSON.stringify([window.planmark.state.items, window.planmark.state.pinLog]));
      const was = await all();
      const tryIt = async () => { const n = t.said.length; await t.cmd('tool:pin'); await t.click([500, 200]); await t.page.waitForTimeout(150); if (await t.page.$('#pinDlg[open]')) await t.save(); return t.said.slice(n).join(); };
      await t.P(() => { window.planmark.state.sigLock = { p: 2, kind: 'certify', by: 'Sam' }; });
      same([/certified by Sam/.test(await tryIt()), await all() === was], [true, true], 'a certified PDF takes no pin');
      await t.P(() => { window.planmark.state.sigLock = null; window.planmark.state.live = { stub: 1 }; });
      same([/live session/.test(await tryIt()), await all() === was], [true, true], 'nor does a live session');
      await t.P(() => { window.planmark.state.live = null; });
      // Details: double-click.
      const q = await t.P(() => { const r = document.querySelector('.overlay [data-id]').getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 3]; });
      await t.cmd('tool:select'); await t.page.waitForTimeout(200); await t.page.mouse.dblclick(...q); await t.page.waitForTimeout(400); await shot(t, 'dbl');
      await t.page.waitForSelector('#pPinSt');
      await t.page.selectOption('#pPinSt', 'Answered'); await t.page.waitForTimeout(200);
      same((await t.pins())[0][2], 'Answered', 'the status can be changed in Details');
      await shot(t, 'details');
      same([await t.tip(), await t.P(() => window.planmark.state.items.length)], [[300, 300], 1], 'the double-click left it where it was');
      const looks = await t.P(() => JSON.stringify(window.planmark.state.items));
      for (const c of ['addToLibrary', 'setDefaultStyle', 'formatPainter']) await t.cmd(c);
      same([await t.P(() => !!document.querySelector('#toolDlg[open]') || !!window.planmark.state.painter), await t.P(() => JSON.stringify(window.planmark.state.items)) === looks], [false, true], 'a pin is no tool, default or style');
      // A set's pin opened without its set.
      await t.P(() => { const s = window.planmark.state; s.items[0].pin = { ...s.items[0].pin, id: 'other', set: 'ANOTHER' }; window.planmark.renderAll(); });
      t.answer = false;
      await t.page.selectOption('#pPinSt', 'Void'); await t.page.waitForTimeout(200);
      same([/kept in another list/.test(t.said.at(-1)), (await t.pins())[0][2]], [true, 'Answered'], 'a pin from a set that isn\'t open: said first');
      await t.page.context().close();
      const b = await open('bex');
      await b.openSet(); await b.sheet('C-3');
      await b.P(() => { window.planmark.setForTest.path = window.planmark.setForTest.path.replace('.planmarkset', '.bex'); });
      await b.cmd('tool:pin'); await b.click([300, 300]); await b.item({ '#pneTitle': 'x' }); await b.save();
      same([/Bluebeam set/.test(b.said.at(-1)), (await b.pins()).length], [true, 0], 'a Bluebeam set can\'t keep a list: nothing is pinned');
    },

    slow: async () => {
      const t = await open('slow');
      const gate = { on: false, fail: false, go: null, at: null };
      await t.page.route('**/__host', async (route) => {
        const m = JSON.parse(route.request().postData() || '{}');
        if (gate.on && m.cmd === 'saveFile' && /planmarkset$/.test(m.path || '')) { gate.at(); if (await new Promise((r) => { gate.go = r; })) { await route.fulfill({ json: { error: 'The disk is full.' } }); return; } }
        await route.continue();
      });
      const hold = () => { gate.on = true; return new Promise((r) => { gate.at = r; }); };
      const free = async (fail) => { gate.on = false; gate.go(fail); await t.page.waitForTimeout(400); };
      await t.openSet(); await t.sheet('C-1');
      await t.cmd('tool:pin'); await t.click([400, 420]); await t.item({ '#pneTitle': 'One' }); await t.save(); await t.save1();
      const all = () => t.P(() => JSON.stringify([window.planmark.state.items, window.planmark.setForTest.pinLog]));
      const was = await all();
      // A status, and a deletion, whose save fails after the sheets were looked at again meanwhile.
      for (const what of ['status', 'delete']) {
        await t.list(); await t.page.click('#pnlBody tr[data-i="0"] td:nth-child(2)'); await t.page.waitForSelector('#pinDlg[open]');
        const at = hold();
        if (what === 'status') { await t.page.selectOption('#pneStatus', 'Void'); await t.page.click('#pneSave'); } else await t.page.click('#pneDelete');
        await at;
        await t.P(() => { window.planmark.syncAllPinsForTest(); });
        same(await all(), was, `${what}: nothing shows it before it's saved`);
        await free(true);
        same([await all(), /disk is full/.test(t.said.at(-1)), (await t.pins()).length], [was, true, 1], `${what}: the save failed, and the pin and its item are as they were`);
        await t.close();
      }
      // Another tab comes to the front while the pin's item is being saved.
      await t.cmd('tool:pin'); await t.click([200, 300]); await t.page.waitForSelector('#pinDlg[open]'); await t.page.fill('#pneTitle', 'Two');
      let at = hold(); await t.page.click('#pneSave'); await at;
      await t.load('Answer.pdf');
      same(await t.P(() => window.planmark.state.fileName), 'Answer.pdf', 'another PDF is in front');
      await free(false);
      same([(await t.pins()).length, t.set().pinLog.list.length], [0, 2], 'the item is saved, and no pin on the wrong PDF');
      await t.page.locator('.tab', { hasText: 'a.pdf' }).first().click(); await t.page.waitForTimeout(400);
      same([(await t.pins()).map((p) => p[1]), await t.tip(1), await t.P(() => window.planmark.state.dirty)], [['1', '2'], [200, 300], true], 'the pin is on the sheet it was put on, to be saved');
      await t.cmd('undo'); await t.page.waitForTimeout(300);
      same((await t.pins()).length, 1, 'and Undo takes it off');
      await t.cmd('redo'); await t.page.waitForTimeout(300); await t.save1();
      same((await t.disk('a.pdf')).pins.length, 2, 'saved');
      // A second pin for an item whose new status and notes are still being saved.
      await t.list(); await t.page.click('#pnlBody tr[data-i="0"] td:nth-child(2)'); await t.page.waitForSelector('#pinDlg[open]');
      await t.page.selectOption('#pneStatus', 'Answered'); await t.page.fill('#pneText', 'new field notes');
      at = hold(); await t.page.click('#pneSave'); await at; await t.close();
      const first = t.set().pinLog.list[0].id;
      const place = async (pt, item) => { await t.cmd('tool:pin'); await t.click(pt); await t.page.waitForSelector('#pinDlg[open]'); for (const [id, v] of Object.entries(item)) { if (id === '#pneItem') await t.page.selectOption(id, v); else await t.page.fill(id, v); } await t.page.click('#pneSave'); await t.page.waitForTimeout(150); };
      await place([700, 300], { '#pneItem': first });
      await free(false); await t.page.waitForTimeout(400);
      same([t.set().pinLog.list.slice(0, 1).map((e) => [e.st, e.text]), (await t.pins()).filter((p) => p[1] === '1').map((p) => p[2])], [[['Answered', 'new field notes']], ['Answered', 'Answered']], 'the second pin doesn\'t take the new status and notes back');
      // Two new items one after the other: both were offered the same number.
      await t.cmd('tool:pin'); await t.click([800, 300]); await t.page.waitForSelector('#pinDlg[open]'); await t.page.fill('#pneTitle', 'Gas');
      at = hold(); await t.page.click('#pneSave'); await at;
      await place([800, 500], { '#pneTitle': 'Water' });
      await free(false); await t.page.waitForSelector('#pinDlg[open]');
      same([t.set().pinLog.list.map((e) => e.n), await t.page.inputValue('#pneTitle'), await t.page.inputValue('#pneNo'), /taken/.test(await t.page.textContent('#pneErr'))], [['1', '2', '3'], 'Water', '4', true], 'the number was taken meanwhile: the window comes back with what was typed, and the next number');
      await shot(t, 'taken');
      await t.page.click('#pneSave'); await t.page.waitForTimeout(500);
      same([t.set().pinLog.list.map((e) => [e.n, e.t]).slice(2), (await t.pins()).length], [[['3', 'Gas'], ['4', 'Water']], 5], 'both are in, each with its pin');
      // Renumbered to a number taken meanwhile, while the item's own new status and notes were being saved.
      const edit = async (f) => { await t.page.click('#pnlBody tr[data-i="1"] td:nth-child(2)'); await t.page.waitForSelector('#pinDlg[open]'); for (const [id, v] of Object.entries(f)) { if (id === '#pneStatus') await t.page.selectOption(id, v); else await t.page.fill(id, v); } await t.page.click('#pneSave'); await t.page.waitForTimeout(150); };
      await t.list();
      await edit({ '#pneText': 'First visit' }); await t.page.waitForTimeout(400);
      at = hold();
      await edit({ '#pneStatus': 'Answered', '#pneText': 'First visit\nChecked MH-10' }); await at;
      await t.page.click('#pnlNew'); await t.page.waitForSelector('#pinDlg[open]'); await t.page.fill('#pneNo', '9'); await t.page.fill('#pneTitle', 'Nine'); await t.page.click('#pneSave'); await t.page.waitForTimeout(150);
      await edit({ '#pneNo': '9', '#pneWho': 'County', '#pneText': 'First visit\nChecked MH-1' });
      await free(false); await t.page.waitForSelector('#pinDlg[open]');
      same(await t.P(() => ['#pneNo', '#pneStatus', '#pneWho', '#pneText'].map((q) => document.querySelector(q).value)), ['2', 'Answered', 'County', 'First visit\nChecked MH-10\nChecked MH-1'], 'the window comes back with the item as it is now, and what was changed here');
      await t.page.fill('#pneNo', '10'); await t.page.click('#pneSave'); await t.page.waitForTimeout(500);
      same(t.set().pinLog.list.filter((e) => e.t === 'Two').map((e) => [e.n, e.st, e.who, e.text]), [['10', 'Answered', 'County', 'First visit\nChecked MH-10\nChecked MH-1']], 'the newer status and notes stay');
      await t.close();
      // A pin for an item that was being deleted.
      await t.list(); await t.page.click('#pnlBody tr:has-text("Water") td:nth-child(2)'); await t.page.waitForSelector('#pinDlg[open]');
      const last = t.set().pinLog.list.find((e) => e.t === 'Water').id;
      at = hold(); await t.page.click('#pneDelete'); await at; await t.close();
      await place([900, 300], { '#pneItem': last });
      await free(false); await t.page.waitForTimeout(400);
      same([t.set().pinLog.list.length, (await t.pins()).length, /was deleted/.test(t.said.at(-1))], [4, 4, true], 'a deleted item isn\'t brought back');
      await t.save1();
      // Its PDF is closed meanwhile: it says so.
      await t.cmd('tool:pin'); await t.click([500, 330]); await t.page.waitForSelector('#pinDlg[open]'); await t.page.fill('#pneTitle', 'Three');
      at = hold(); await t.page.click('#pneSave'); await at;
      await t.cmd('closeTab'); await t.page.waitForTimeout(300);
      await free(false);
      same([t.set().pinLog.list.length, /couldn't be put on the sheet/.test(t.said.at(-1))], [5, true], 'its PDF was closed: the item is kept, and it says the pin isn\'t on');
    },

    ownlist: async () => {
      const t = await open('ownlist');
      await t.load('c3.pdf');
      await t.cmd('tool:pin'); await t.click([300, 300]); await t.item({ '#pneTitle': 'Depth?', '#pneText': 'my notes' }); await t.save(); await t.save1();
      await t.cmd('closeTab'); await t.page.waitForTimeout(200);
      await t.openSet(); await t.sheet('C-1');
      await t.list();
      same((await t.rows()).map((r) => r[0]), ['RFI 1'], 'an item that came with a PDF is in the set\'s list');
      const book = await t.P(async () => [...(await import('/src/xlsx.js')).makeXlsx([{ name: 'Log', widths: [], rows: [['RFI No.', 'Status', 'Due', 'Notes'], ['RFI-001', 'Answered', 'soon', '']] }])]);
      fs.writeFileSync(t.file('log.xlsx'), Buffer.from(book));
      await t.page.evaluate((p) => { window.__devPick = () => [p]; }, t.file('log.xlsx'));
      await t.page.click('#pnlImport'); await t.page.waitForTimeout(800);
      same([(await t.rows()).map((r) => [r[0], r[3]]), t.set().pinLog.list.map((e) => [e.n, e.text])], [[['✓ RFI 1', 'Answered']], [['1', 'my notes\nDue: soon']]], 'a log updates it: not a second RFI 1, and its notes stay');
      await t.page.click('#pnlUpdate');
      await t.page.waitForFunction(() => /Updated the pins in 1/.test(document.querySelector('#pnlNote').textContent));
      same(await t.page.isHidden('#pnlStale'), true, 'the PDF is up to date');
      await t.close();
      const d = await t.disk('c3.pdf');
      same([d.log.list.map((e) => [e.st, e.text]), d.pins[0][1].split('\n')[1]], [[['Answered', 'my notes']], 'Status: Answered'], 'its own list says the same as its pin');
      // Opened without the set.
      const p = await (await browser.newContext({ viewport: { width: 1400, height: 900 } })).newPage();
      await p.goto('http://127.0.0.1:8765/index.html'); await p.waitForTimeout(600);
      if (await p.$('#recoverDlg[open]')) await p.click('#recoverDlg button[value="later"]');
      const alone = await p.evaluate(async (b) => { await window.planmark.openBytes(new Uint8Array(b), 'c3.pdf', {}); const s = window.planmark.state; return [s.items[0].pin.st, s.pinLog.list[0].st, s.dirty]; }, [...t.bytes('c3.pdf')]);
      same(alone, ['Answered', 'Answered', false], 'opened by itself it doesn\'t go back to the old status');
      await p.context().close();
      // Redacted in the set: the set's words don't come back into the PDF's own list.
      await t.sheet('C-3');
      await t.P(() => { const pm = window.planmark; pm.addItemForTest({ id: 'rd', type: 'redact', page: 0, quads: [[[280, 330], [320, 330], [320, 280], [280, 280]]], color: '#000000' }); });
      await t.cmd('applyRedactions'); await t.page.waitForSelector('#redactDlg[open]'); await t.page.click('#redactDlg button[value=ok]');
      await t.page.waitForFunction(() => window.planmark.state.pinLog?.list[0].t === '(redacted)');
      await t.P(() => window.planmark.syncAllPinsForTest());
      same(await t.P(() => /Depth|my notes/.test(JSON.stringify([window.planmark.state.pinLog, window.planmark.state.items]))), false, 'redacted: its words stay out');
    },

    folders: async () => {
      const t = await open('folders');
      for (const d of ['drawings', 'letters']) fs.mkdirSync(t.file(d));
      fs.renameSync(t.file('c3.pdf'), t.file('drawings/c3.pdf'));
      fs.renameSync(t.file('Answer.pdf'), t.file('letters/Answer.pdf'));
      const d = t.set(); d.sheets[2].versions[0].file = 'drawings/c3.pdf'; fs.writeFileSync(t.setPath, JSON.stringify(d));
      await t.load('drawings/c3.pdf');
      await t.P((f) => { window.__devPick = () => [f]; }, t.file('letters/Answer.pdf'));
      await t.cmd('tool:pin'); await t.click([300, 300]); await t.item({ '#pneTitle': 'Depth?' });
      await t.page.click('#pneDocPick'); await t.page.waitForFunction(() => document.querySelector('#pneDoc').textContent === 'Answer.pdf');
      await t.save(); await t.save1();
      const own = async () => (await t.disk('drawings/c3.pdf')).log.list[0].doc;
      same(await own(), '../letters/Answer.pdf', 'kept from the PDF\'s folder');
      await t.cmd('closeTab'); await t.page.waitForTimeout(200);
      await t.openSet(); await t.sheet('C-1');
      await t.list();
      const book = await t.P(async () => [...(await import('/src/xlsx.js')).makeXlsx([{ name: 'Log', widths: [], rows: [['RFI No.', 'Status'], ['1', 'Answered']] }])]);
      fs.writeFileSync(t.file('log.xlsx'), Buffer.from(book));
      await t.P((f) => { window.__devPick = () => [f]; }, t.file('log.xlsx'));
      await t.page.click('#pnlImport'); await t.page.waitForTimeout(800);
      same(t.set().pinLog.list.map((e) => [e.st, e.doc]), [['Answered', 'letters/Answer.pdf']], 'in the set: from the set\'s folder');
      await t.page.click('#pnlBody tr[data-i="0"] td:nth-child(2)'); await t.page.waitForSelector('#pinDlg[open]');
      await t.page.click('#pneDocGo'); await t.page.waitForTimeout(700);
      same(await t.P(() => window.planmark.state.fileHandle?.path), t.file('letters/Answer.pdf'), 'and the set opens the same letter');
      await t.sheet('C-3'); await t.P(() => { window.planmark.state.dirty = true; }); await t.save1();
      same(await own(), '../letters/Answer.pdf', 'the PDF\'s own link stays as it was');
    },

    redact: async () => {
      const t = await open('redact', { set: false });
      await t.load('a.pdf');
      for (const [pt, title] of [[[400, 420], 'SECRETNAME wall'], [[700, 420], 'Keep me']]) { await t.cmd('tool:pin'); await t.click(pt); await t.item({ '#pneTitle': title, '#pneText': `${title} notes` }); await t.save(); }
      await t.P(() => { const pm = window.planmark; pm.addItemForTest({ id: 'rd', type: 'redact', page: 0, quads: [[[350, 400], [450, 400], [450, 460], [350, 460]]], color: '#000000' }); });
      await t.P(() => window.planmarkHost.command('applyRedactions')); await t.page.waitForSelector('#redactDlg[open]');
      same(await t.page.isVisible('#rdPins'), true, 'Apply says what happens to the list');
      if (await t.page.isVisible('#rdCopy')) await t.page.uncheck('#rdCopy');
      await t.page.click('#redactDlg button[value=ok]');
      await t.page.waitForFunction(() => /^Redacted/.test(document.querySelector('#hint').textContent));
      await t.save1();
      const d = await t.disk('a.pdf');
      same([d.pins.length, d.log.list.map((e) => [e.n, e.t, e.text]), JSON.stringify(d).includes('SECRETNAME')], [1, [['1', '(redacted)', ''], ['2', 'Keep me', 'Keep me notes']], false], 'the redacted pin is gone, and so are its words; the other stays');
    },
  };
  const only = process.argv.slice(2);
  for (const [n, f] of Object.entries(cases)) {
    if (only.length && !only.includes(n)) continue;
    console.log(`-- ${n}`);
    try { await f(); } catch (e) { console.log(`FAIL ${n}: ${e.message.split('\n').slice(0, 3).join(' ')}`); failed++; }
  }
  await browser.close();
  fs.rmSync(root, { recursive: true, force: true });
  console.log(failed ? `${failed} failed` : 'All passed');
  process.exit(failed ? 1 : 0);
})();
