// UI check: Sets panel ⋯ › As-built closeout. Stamps the current revision of every sheet, in a clear spot,
// says what each sheet still needs, and leaves every file whole when a save fails or the set was changed.
// Run with serve.py running: node tests/ui-asbuilt.js  (SHOTS=folder saves pictures)
const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');

// A small PDF: a page per [sheet number, /Rotate], with a border, a title block on the right and a drawing.
function pdf(pages) {
  const o = [null, '<</Type/Catalog/Pages 2 0 R>>', `<</Type/Pages/Count ${pages.length}/Kids[${pages.map((_, i) => `${3 + i * 2} 0 R`).join(' ')}]>>`];
  const F = 3 + pages.length * 2;
  pages.forEach(([n, rot = 0], i) => {
    const s = `1 w 20 20 1184 752 re S 1060 20 144 752 re S BT /F 30 Tf 1080 60 Td (${n}) Tj ET 60 300 m 1000 300 l S 60 420 m 1000 420 l S 700 30 340 40 re S`;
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
const ver = (id, file, page = 0, rev = '0') => ({ id, file, page, rev });
const sheet = (n, title, ...versions) => ({ id: n, number: n, title, versions });

(async () => {
  const root = fs.mkdtempSync(path.join(__dirname, '.tmp-asbuilt-'));
  const browser = await chromium.launch();
  // Four sheets: C-1 and C-2 in one PDF (C-2 turned, with a redline), C-3 with an open issue, C-4 plain.
  async function open(name) {
    const dir = path.join(root, name);
    fs.mkdirSync(dir);
    const setPath = path.join(dir, 'S.planmarkset');
    fs.writeFileSync(setPath, JSON.stringify({ planmarkSet: 1, name: 'Sample Ave', sheets: [
      sheet('C-1', 'Title sheet', ver('a', 'both.pdf')), sheet('C-2', 'Water plan', ver('b', 'both.pdf', 1)),
      sheet('C-3', 'Details', ver('c', 'c3.pdf')), sheet('C-4', 'Striping', ver('d', 'c4.pdf'))] }));
    const page = await (await browser.newContext({ viewport: { width: 1400, height: 900 } })).newPage();
    page.setDefaultTimeout(20000);
    const t = { page, dir, setPath, said: [], answer: true, file: (f) => path.join(dir, f), bytes: (f) => fs.readFileSync(path.join(dir, f)) };
    page.on('pageerror', (e) => { console.log(`page error (${name}):`, e.message); failed++; });
    page.on('dialog', (d) => { t.said.push(d.message()); return t.answer ? d.accept() : d.dismiss(); });
    await page.addInitScript((p) => localStorage.setItem('planmark.recentSets', JSON.stringify([p])), setPath);
    await page.goto('http://127.0.0.1:8765/index.html');
    await page.waitForTimeout(800);
    if (await page.$('#recoverDlg[open]')) await page.click('#recoverDlg button[value="later"]');
    const withMarks = (bytes, items) => page.evaluate(async ([b, m]) => [...await (await import('/src/pdfio.js')).exportPdf(new Uint8Array(b), m, {})], [[...bytes], items]).then((b) => Buffer.from(b));
    const rect = (id, pg, more = {}) => ({ id, type: 'rect', page: pg, rect: [300, 320, 400, 380], color: '#e03131', width: 2, author: 'A', created: '2026-01-01T00:00:00.000Z', ...more });
    fs.writeFileSync(t.file('both.pdf'), await withMarks(pdf([['C-1'], ['C-2', 90]]), [rect('red', 1)]));
    fs.writeFileSync(t.file('c3.pdf'), await withMarks(pdf([['C-3']]), [rect('rfi', 0, { status: 'open', comment: 'RFI 7 not answered' })]));
    fs.writeFileSync(t.file('c4.pdf'), pdf([['C-4']]));
    await page.evaluate((s) => { window.__devSetPath = s; }, setPath);
    await page.click('[data-ltab="sets"]');
    await page.click('#dsRecent li[data-path] .rcn');
    t.window = async () => { await page.click('#dsMore'); await page.click('#ctxMenu >> text=As-built closeout'); await page.waitForSelector('#asBuiltDlg[open]'); };
    t.fill = async () => { await page.fill('#abContract', 'SAMPLE-0427'); await page.fill('#abEngineer', 'Alex Rivera, PE'); await page.fill('#abAccepted', '2026-11-20'); await page.press('#abAccepted', 'Tab'); };
    t.rows = () => page.$$eval('#abBody tr', (l) => l.map((r) => [r.cells[0].textContent.trim(), r.cells[3].textContent, r.querySelector('select').value, r.cells[5].innerText.trim().replace(/\n+/g, '; ')]));
    t.stamp = async () => { await page.evaluate(() => { document.querySelector('#abNote').textContent = ''; }); const n = t.said.length; await page.click('#abStamp'); await page.waitForFunction(() => /tamped/.test(document.querySelector('#abNote').textContent)); await t.idle(); return t.said.slice(n); };
    t.idle = () => page.waitForFunction(() => document.querySelector('#abWork').hidden && !document.querySelector('#abForm').disabled);
    // (a file written by someone else gets a new time)
    t.theirs = async (f, b) => { await page.waitForTimeout(20); fs.writeFileSync(t.file(f), b); fs.utimesSync(t.file(f), new Date(), new Date(Date.now() + 5000)); };
    // The as-built stamps in a PDF on disk: [page, what the last field says].
    t.stamps = (f) => page.evaluate(async (b) => (await (await import('/src/pdfio.js')).importPdf(new Uint8Array(b), () => '#000')).items.filter((i) => i.asBuilt).map((i) => [i.page, i.fields.map((x) => x.v).join('|'), i.rect.map(Math.round)]), [...t.bytes(f)]);
    return t;
  }
  const shot = async (t, n) => { if (process.env.SHOTS) await t.page.screenshot({ path: path.join(process.env.SHOTS, `${n}.png`) }); };
  const D = 'SAMPLE-0427|Alex Rivera, PE|11/20/2026';
  const cases = {
    whole: async () => {
      const t = await open('whole');
      await t.window();
      same((await t.rows()).map((r) => r[1]), ['Missing', 'Missing', 'Missing', 'Missing'], 'no sheet has a stamp yet');
      await t.page.click('#abStamp');
      same(/contract number and the resident engineer and the acceptance date/.test(t.said.at(-1)), true, 'the details are needed first');
      await t.fill();
      await t.page.click('#abSuggest');
      same((await t.rows()).map((r) => r[2]), ['no', 'yes', 'yes', 'no'], 'changes filled in from the markups');
      await shot(t, 'before');
      await t.stamp();
      same(await t.rows(), [['C-1', 'Yes', 'no', 'Ready'], ['C-2', 'Yes', 'yes', 'Ready'], ['C-3', 'Yes', 'yes', '1 open issue: RFI 7 not answered'], ['C-4', 'Yes', 'no', 'Ready']], 'every sheet is stamped; the one with an open issue still says so');
      await shot(t, 'after');
      const both = await t.stamps('both.pdf');
      same(both.map((s) => s.slice(0, 2)), [[0, `${D}|No changes`], [1, `${D}|Has field changes`]], 'each page has one stamp with its own answer');
      same(both[0][2][2] <= 1060 && both[0][2][1] >= 70, true, 'beside the title block, above what is drawn in the corner');
      const [w, h] = [0, 1].map((i) => both[1][2][i + 2] - both[1][2][i]);
      same(h > w, true, 'on a turned sheet it reads upright');
      const s = JSON.parse(fs.readFileSync(t.setPath, 'utf8'));
      same([s.asBuilt.contract, s.sheets.map((x) => x.versions[0].asBuilt)], ['SAMPLE-0427', ['no', 'yes', 'yes', 'no']], 'the details and answers are in the set');
      // Changed details: stamps are brought up to date in place, never doubled.
      await t.page.fill('#abContract', 'SAMPLE-0428'); await t.page.press('#abContract', 'Tab');
      same((await t.rows())[3].slice(1), ['Needs updating', 'no', 'The stamp has a different contract number (SAMPLE-0427)'], 'a different contract number shows');
      await t.stamp();
      const again = await t.stamps('both.pdf');
      same([again.length, again[0][1].split('|')[0], again[0][2]], [2, 'SAMPLE-0428', both[0][2]], 'the same stamp, in the same place, with the new number');
      // The list, and the combined set.
      await t.page.evaluate(() => { window.__out = {}; window.__exportSink = async (b, n) => { const { getDocument } = await import('/vendor/pdf.min.mjs'); const d = await getDocument({ data: b.slice() }).promise; window.__out[n] = [d.numPages, (await (await d.getPage(1)).getTextContent()).items.map((i) => i.str).join(' ')]; window.__raw = [...b]; }; });
      await t.page.click('#abList');
      await t.page.waitForFunction(() => window.__out['Sample Ave - as-built closeout.pdf']);
      const list = await t.page.evaluate(() => window.__out['Sample Ave - as-built closeout.pdf'][1]);
      same([/3 of 4 sheets are ready/.test(list), /Needs attention/.test(list), /RFI 7/.test(list)], [true, true, true], 'the list as a PDF');
      if (process.env.SHOTS) fs.writeFileSync(path.join(process.env.SHOTS, 'list.pdf'), Buffer.from(await t.page.evaluate(() => window.__raw)));
      await t.page.click('#abExport');
      await t.page.waitForSelector('#setPdfDlg[open]');
      await t.page.click('#spGo');
      await t.page.waitForFunction(() => window.__out['Sample Ave.pdf']);
      same(await t.page.evaluate(() => window.__out['Sample Ave.pdf'][0]), 4, 'combined into one PDF with every sheet');
      if (process.env.SHOTS) fs.writeFileSync(path.join(process.env.SHOTS, 'set.pdf'), Buffer.from(await t.page.evaluate(() => window.__raw)));
      // Removing them leaves the other markups.
      await t.window();
      await t.page.click('#abRemove');
      await t.page.waitForFunction(() => /Removed/.test(document.querySelector('#abNote').textContent)); await t.idle();
      same([(await t.stamps('both.pdf')).length, (await t.rows()).map((r) => r[2])], [0, ['no', 'yes', 'yes', 'no']], 'stamps removed, answers kept');
    },
    revision: async () => {
      const t = await open('revision');
      await t.window(); await t.fill(); await t.page.click('#abSuggest'); await t.stamp(); await t.page.click('#abClose');
      const q = t.file('C-4 Rev 1.pdf');
      fs.writeFileSync(q, pdf([['C-4']]));
      await t.page.evaluate((f) => { window.__devPick = () => [f]; document.querySelector('#hint').textContent = ''; }, q);
      await t.page.click('#dsAdd');
      await t.page.waitForSelector('#addDlg[open]');
      await t.page.uncheck('#daReport', { force: true }).catch(() => {});
      await t.page.selectOption('#daRows [data-f="sheetId"]', 'C-4');
      await t.page.fill('#daRows [data-f="rev"]', '1'); await t.page.press('#daRows [data-f="rev"]', 'Tab');
      await t.page.click('#addDlg button[value="ok"]');
      await t.page.waitForFunction(() => /^Added/.test(document.querySelector('#hint').textContent));
      same((await t.stamps('C-4 Rev 1.pdf')).length, 0, 'a new revision does not take over the old one\'s stamp');
      await t.window();
      same((await t.rows())[3], ['C-4', 'Missing', '', 'Rev 1 was added after Rev 0 was stamped, and has no stamp; Not marked as having changes or not'], 'and the list says so');
    },
    fails: async () => {
      const t = await open('fails');
      await t.window(); await t.fill(); await t.page.click('#abSuggest');
      const c3 = t.bytes('c3.pdf');
      let dead = (m) => /c3\.pdf$/.test(m.path || '');
      await t.page.route('**/__host', (route) => { const m = route.request().postDataJSON(); return /^save/.test(m.cmd) && dead(m) ? route.fulfill({ json: { error: 'The disk is full.' } }) : route.continue(); });
      const said = await t.stamp();
      same([/c3\.pdf: .*disk is full/.test(said.at(-1)), c3.equals(t.bytes('c3.pdf'))], [true, true], 'a PDF that can\'t be saved is named, and is as it was');
      same((await t.rows()).map((r) => r[1]), ['Yes', 'Yes', 'Missing', 'Yes'], 'the others are stamped, and the list shows the one left');
      dead = () => false;
      await t.stamp();
      same([(await t.rows()).map((r) => r[1]), (await t.stamps('both.pdf')).length, (await t.stamps('c3.pdf')).length], [['Yes', 'Yes', 'Yes', 'Yes'], 2, 1], 'stamping again does only that one');
      // The set itself can't be saved: no PDF is touched.
      await t.page.fill('#abContract', 'OTHER'); await t.page.press('#abContract', 'Tab');
      const was = ['both.pdf', 'c3.pdf', 'c4.pdf'].map(t.bytes);
      dead = (m) => /planmarkset$/.test(m.path || '');
      const n = t.said.length;
      await t.page.click('#abStamp');
      while (t.said.length < n + 2) await t.page.waitForTimeout(50);
      same([/nothing was stamped/.test(t.said.at(-1)), ['both.pdf', 'c3.pdf', 'c4.pdf'].every((f, i) => was[i].equals(t.bytes(f)))], [true, true], 'if the set can\'t be saved, no sheet is stamped');
    },
    elsewhere: async () => {
      const t = await open('elsewhere');
      await t.window(); await t.fill(); await t.page.click('#abSuggest');
      const was = t.bytes('c4.pdf');
      // A coworker saves the sheet while it's being stamped.
      let theirs = null;
      await t.page.route('**/__host', (route) => { const m = route.request().postDataJSON(); if (m.cmd === 'save' && /c4\.pdf$/.test(m.path || '') && !theirs) { theirs = Buffer.concat([was, Buffer.from('\n% theirs\n')]); fs.writeFileSync(t.file('c4.pdf'), theirs); } return route.continue(); });
      await t.stamp();
      same([!!theirs, theirs?.equals(t.bytes('c4.pdf'))], [true, true], 'a sheet a coworker saves meanwhile is never written over');
      same((await t.rows())[3][1], 'Missing', 'and is still on the list');
      await t.page.unroute('**/__host');
      // A coworker changed the set: theirs is opened, and nothing is stamped.
      const s = JSON.parse(fs.readFileSync(t.setPath, 'utf8')); s.note = 'theirs';
      await t.page.waitForTimeout(1100);
      fs.writeFileSync(t.setPath, JSON.stringify(s));
      const both = t.bytes('both.pdf');
      await t.page.fill('#abContract', 'OTHER'); await t.page.press('#abContract', 'Tab');
      await t.page.click('#abStamp');
      await t.idle();
      same([await t.page.inputValue('#abContract'), /changed somewhere else/.test(t.said.at(-1))], ['OTHER', true], 'it says so, and keeps what was typed');
      same([both.equals(t.bytes('both.pdf')), JSON.parse(fs.readFileSync(t.setPath, 'utf8')).note], [true, 'theirs'], 'a set changed by a coworker: theirs is opened and nothing is stamped');
    },
    // A PDF or the set that changed after the window read it, before anything is stamped.
    stale: async () => {
      const t = await open('stale');
      await t.window(); await t.fill(); await t.page.click('#abSuggest');
      const theirs = pdf([['C-9'], ['C-4']]);
      await t.theirs('c4.pdf', theirs);
      const said = await t.stamp();
      same([/c4\.pdf: it changed since/.test(said.at(-1)), theirs.equals(t.bytes('c4.pdf'))], [true, true], 'a PDF replaced after the list was made is left alone');
      same((await t.rows())[3].slice(1, 3), ['Missing', ''], 'and its answer is asked again');
      // The same details again, after someone added a revision to the set: nothing is stamped or removed.
      const addRev = async (rev) => { const s = JSON.parse(fs.readFileSync(t.setPath, 'utf8')); fs.writeFileSync(t.file(`c4-${rev}.pdf`), pdf([['C-4']])); s.sheets[3].versions.push(ver(`d${rev}`, `c4-${rev}.pdf`, 0, String(rev))); await t.theirs('S.planmarkset', JSON.stringify(s)); };
      await t.page.selectOption('#abBody tr:nth-child(4) select', 'no');
      await addRev(1);
      const files = () => ['both.pdf', 'c3.pdf', 'c4.pdf', 'c4-1.pdf'].map((f) => t.bytes(f).toString('base64').length + ':' + fs.statSync(t.file(f)).mtimeMs).join();
      let was = files();
      await t.page.click('#abStamp'); await t.idle();
      same([files() === was, /nothing was stamped/.test(t.said.at(-1)), (await t.rows())[3][3].startsWith('No as-built stamp')], [true, true, true], 'stamping again after a revision was added elsewhere: nothing is stamped, and the new revision is listed');
      await addRev(2);
      was = files();
      await t.page.click('#abRemove'); await t.idle();
      same([files() === was, /nothing was removed/.test(t.said.at(-1))], [true, true], 'the same for removing');
    },
    // Two sheets in one PDF, one already done: replaced by someone else, both are asked about again.
    shared: async () => {
      const t = await open('shared');
      await t.window(); await t.fill(); await t.page.click('#abSuggest'); await t.stamp();
      await t.page.selectOption('#abBody tr:nth-child(2) select', 'no'); // C-2's stamp needs updating; C-1 is ready
      await t.theirs('both.pdf', pdf([['C-1'], ['C-2', 90]]));
      await t.stamp();
      const rows = async () => (await t.rows()).slice(0, 2).map((r) => [r[1], r[2], /Look at this sheet again/.test(r[3])]);
      same(await rows(), [['Missing', '', true], ['Missing', '', true]], 'a PDF replaced: every sheet in it is asked about again, also one that was ready');
      same([await t.page.isDisabled('#abStamp'), await t.page.isHidden('#abSuggest')], [true, true], 'and none can be stamped, or filled in for you, until it is answered');
      same(JSON.parse(fs.readFileSync(t.setPath, 'utf8')).sheets.slice(0, 2).map((x) => x.versions[0].asBuilt), ['ask', 'ask'], 'and the set file says so too');
      await t.page.selectOption('#abBody tr:nth-child(1) select', 'yes');
      await t.stamp();
      same((await t.stamps('both.pdf')).map((x) => [x[0], x[1].split('|')[3]]), [[0, 'Has field changes']], 'then only the one answered is stamped');
    },
    // Replaced with the old stamps still on it: answering one sheet doesn't answer the other.
    stamped: async () => {
      const t = await open('stamped');
      await t.window(); await t.fill(); await t.page.click('#abSuggest'); await t.stamp();
      const theirs = Buffer.concat([t.bytes('both.pdf'), Buffer.from('\n% theirs\n')]);
      await t.page.selectOption('#abBody tr:nth-child(1) select', 'yes');
      await t.theirs('both.pdf', theirs);
      await t.stamp();
      await t.page.selectOption('#abBody tr:nth-child(1) select', 'yes');
      await t.stamp();
      const c2 = async () => { const r = (await t.rows())[1]; return [r[2], /Look at this sheet again/.test(r[3])]; };
      same([(await t.stamps('both.pdf')).map((x) => x[1].split('|')[3]), await c2()], [['Has field changes', 'Has field changes'], ['', true]], 'the sheet not answered yet is still not ready, whatever its stamp says');
      await t.page.click('#abClose'); await t.window();
      same(await c2(), ['', true], 'also after the window is opened again');
      await t.page.click('#abRemove'); await t.idle();
      same((await t.stamps('both.pdf')).map((x) => x[0]), [1], 'and its stamp is not removed with the others');
    },
    // The folder can't be reached for a moment: nothing is written, and no answer is lost.
    offline: async () => {
      const t = await open('offline');
      await t.window(); await t.fill(); await t.page.click('#abSuggest');
      const was = t.bytes('both.pdf');
      let away = true;
      await t.page.route('**/__host', (route) => { const m = route.request().postDataJSON(); return away && m.cmd === 'fileInfo' && /both\.pdf$/.test(m.path || '') ? route.fulfill({ json: { error: 'Not reachable.' } }) : route.continue(); });
      const said = await t.stamp();
      same([/both\.pdf: it can't be checked/.test(said.at(-1)), was.equals(t.bytes('both.pdf')), JSON.parse(fs.readFileSync(t.setPath, 'utf8')).sheets.map((x) => x.versions[0].asBuilt)], [true, true, ['no', 'yes', 'yes', 'no']], 'a PDF that can\'t be checked is not written, and its answers stay');
      away = false;
      await t.stamp();
      same((await t.stamps('both.pdf')).map((x) => x[1].split('|')[3]), ['No changes', 'Has field changes'], 'once it can, it is stamped with them');
    },
    // Its version couldn't be read when the window opened: it can't be answered or stamped from that list.
    unknown: async () => {
      const t = await open('unknown');
      await t.window(); await t.fill(); await t.page.click('#abSuggest'); await t.page.click('#abClose');
      await t.page.waitForSelector('#asBuiltDlg:not([open])', { state: 'attached' });
      let away = true;
      await t.page.route('**/__host', (route) => { const m = route.request().postDataJSON(); return away && m.cmd === 'fileInfo' && /both\.pdf$/.test(m.path || '') ? route.fulfill({ json: { error: 'Not reachable.' } }) : route.continue(); });
      await t.window();
      same([(await t.rows()).map((r) => /can't be checked for changes/.test(r[3])), await t.page.$$eval('#abBody select', (l) => l.map((x) => x.disabled))], [[true, true, false, false], [true, true, false, false]], 'its sheets say so, and can\'t be answered');
      const theirs = Buffer.concat([t.bytes('both.pdf'), Buffer.from('\n% theirs\n')]);
      await t.theirs('both.pdf', theirs);
      away = false;
      await t.stamp();
      same([await t.page.isDisabled('#abStamp'), theirs.equals(t.bytes('both.pdf')), (await t.stamps('c4.pdf')).length], [true, true, 1], 'the others are stamped, and it is left alone, also when stamping again');
      await t.page.click('#abClose'); await t.window();
      same((await t.rows()).slice(0, 2).map((r) => r.slice(1, 3)), [['Missing', 'no'], ['Missing', 'yes']], 'opened again, its sheets are listed with the answers they had');
    },
    // Leaving a field just typed in redraws nothing, so the click that left it isn't lost (in WebKit it was).
    typed: async () => {
      const t = await open('typed');
      await t.window(); await t.fill(); await t.page.click('#abSuggest'); await t.stamp();
      await t.page.click('#abContract'); await t.page.keyboard.type('9');
      same(await t.page.evaluate(() => { const at = () => [document.querySelector('#abStamp').firstChild, document.querySelector('#abBody tr')]; const a = at(); document.querySelector('#abContract').blur(); const b = at(); return [a[0].data, a[0] === b[0], a[1] === b[1]]; }), ['Stamp 4 sheets', true, true], 'the list follows while typing, and stays as it is when the field is left');
      await t.page.click('#abEngineer'); await t.page.keyboard.type('x');
      await t.page.evaluate(() => { document.querySelector('#abNote').textContent = ''; });
      await t.page.click('#abStamp'); await t.page.waitForFunction(() => /Stamped 4/.test(document.querySelector('#abNote').textContent)); await t.idle();
      // An answer picked again after its PDF changed, not saved yet, outlives a newer set that still asks.
      await t.theirs('c4.pdf', pdf([['C-4']]));
      await t.page.fill('#abContract', 'SAMPLE-0500'); await t.stamp();
      same((await t.rows())[3][2], '', 'C-4 is asked about again');
      await t.page.selectOption('#abBody tr:nth-child(4) select', 'no');
      const s = JSON.parse(fs.readFileSync(t.setPath, 'utf8'));
      await t.theirs('S.planmarkset', JSON.stringify({ ...s, name: 'Renamed Ave' }));
      await t.page.click('#abStamp'); await t.idle();
      same([await t.page.textContent('#abTitle'), (await t.rows())[3][2]], ['As-built closeout: Renamed Ave', 'no'], 'the newer set is opened under its own name, with the answer just picked');
    },
    // The set changes while its last PDF is being prepared, or while the set itself is being saved.
    during: async () => {
      const t = await open('during');
      await t.window(); await t.fill(); await t.page.click('#abSuggest');
      const was = ['both.pdf', 'c3.pdf', 'c4.pdf'].map(t.bytes);
      const newer = () => { const s = JSON.parse(fs.readFileSync(t.setPath, 'utf8')); s.note = `theirs ${Date.now()}`; const x = JSON.stringify(s); fs.writeFileSync(t.setPath, x); fs.utimesSync(t.setPath, new Date(), new Date(Date.now() + 9000)); return x; };
      let hit = null;
      let when = (m) => m.cmd === 'saveFile' && /planmarkset$/.test(m.path || '');
      await t.page.route('**/__host', (route) => { const m = route.request().postDataJSON(); if (!hit && when(m)) hit = newer(); return route.continue(); });
      await t.page.click('#abStamp'); await t.idle();
      same([!!hit, fs.readFileSync(t.setPath, 'utf8') === hit, ['both.pdf', 'c3.pdf', 'c4.pdf'].every((f, i) => was[i].equals(t.bytes(f)))], [true, true, true], 'a newer set saved at the same moment is kept, and nothing is stamped');
      await t.page.click('#abStamp'); await t.idle(); // (the newer set is opened)
      hit = null; when = (m) => m.cmd === 'fileToken' && /both\.pdf$/.test(m.path || '');
      await t.page.click('#abStamp'); await t.idle();
      same([!!hit, /set was changed somewhere else meanwhile/.test(t.said.at(-1)), ['both.pdf', 'c3.pdf', 'c4.pdf'].every((f, i) => was[i].equals(t.bytes(f)))], [true, true, true], 'a set changed while a PDF is being prepared: that PDF is not written');
    },
    // Close is saving the details: nothing else can start.
    closing: async () => {
      const t = await open('closing');
      await t.window(); await t.fill();
      let go; const held = new Promise((r) => { go = r; });
      await t.page.route('**/__host', async (route) => { if (route.request().postDataJSON().cmd === 'saveFile') await held; return route.continue(); });
      await t.page.click('#abClose');
      await t.page.waitForTimeout(200);
      same([await t.page.isDisabled('#abStamp'), await t.page.isDisabled('#abRemove')], [true, true], 'while Close saves, stamping can\'t start');
      await t.page.keyboard.press('Escape'); await t.page.keyboard.press('Escape'); await t.page.keyboard.press('Escape');
      same(await t.page.$eval('#asBuiltDlg', (d) => d.open), true, 'and the window stays until it is saved');
      go();
      await t.page.waitForFunction(() => !document.querySelector('#asBuiltDlg').open);
      same([JSON.parse(fs.readFileSync(t.setPath, 'utf8')).asBuilt.contract, await t.page.isDisabled('#abForm')], ['SAMPLE-0427', false], 'then it closes, with the details kept');
    },
    // An older copy of the set, without the answers, is put back: they're saved again before a stamp goes.
    restored: async () => {
      const t = await open('restored');
      await t.window(); await t.fill(); await t.page.click('#abSuggest'); await t.stamp();
      const s = JSON.parse(fs.readFileSync(t.setPath, 'utf8')); s.sheets.forEach((x) => { delete x.versions[0].asBuilt; });
      await t.theirs('S.planmarkset', JSON.stringify(s));
      await t.page.click('#abRemove'); await t.idle();
      same([/nothing was removed/.test(t.said.at(-1)), (await t.stamps('both.pdf')).length], [true, 2], 'first the newer set is opened');
      const order = [];
      await t.page.route('**/__host', (route) => { const m = route.request().postDataJSON(); if (/^save/.test(m.cmd)) order.push(path.extname(m.path || '')); return route.continue(); });
      await t.page.click('#abRemove'); await t.idle();
      same([order[0], JSON.parse(fs.readFileSync(t.setPath, 'utf8')).sheets.map((x) => x.versions[0].asBuilt), (await t.stamps('both.pdf')).length], ['.planmarkset', ['no', 'yes', 'yes', 'no'], 0], 'then the answers are saved before any stamp is removed');
    },
    // At work: the window can't be closed or used, and Stop leaves the rest alone.
    busy: async () => {
      const t = await open('busy');
      await t.window(); await t.fill(); await t.page.click('#abSuggest');
      let go; const held = new Promise((r) => { go = r; });
      let at; const atSave = new Promise((r) => { at = r; }); // (Stop any earlier rightly leaves this PDF alone too)
      await t.page.route('**/__host', async (route) => { const m = route.request().postDataJSON(); if (m.cmd === 'save' && /both\.pdf$/.test(m.path || '')) { at(); await held; } return route.continue(); });
      await t.page.click('#abStamp');
      await t.page.waitForFunction(() => /both\.pdf/.test(document.querySelector('#abWorkText').textContent));
      await atSave;
      await t.page.keyboard.press('Escape'); await t.page.keyboard.press('Escape'); await t.page.keyboard.press('Escape');
      await t.page.waitForTimeout(100);
      same(await t.page.evaluate(() => [document.querySelector('#asBuiltDlg').open, ...['#abStamp', '#abRemove', '#abClose', '#abContract'].map((q) => document.querySelector(q).matches(':disabled'))]), [true, true, true, true, true], 'at work: the window stays, its controls are off');
      const rest = ['c3.pdf', 'c4.pdf'].map(t.bytes);
      await t.page.click('#abStop');
      go();
      await t.idle();
      same([(await t.stamps('both.pdf')).length, ['c3.pdf', 'c4.pdf'].every((f, i) => rest[i].equals(t.bytes(f))), /^Stopped/.test(await t.page.textContent('#abNote'))], [2, true, true], 'Stop: the PDF being saved is finished, the others are untouched');
    },
    // Certified and locked PDFs: only one that allows markups is stamped.
    signed: async () => {
      const t = await open('signed');
      const sign = async (f, lock) => fs.writeFileSync(t.file(f), Buffer.from(await t.page.evaluate(async ([b, lk]) => {
        const S = await import('/src/sign.js');
        const h = async (m) => (await fetch('/__host', { method: 'POST', body: JSON.stringify(m) })).json();
        const u8 = (x) => Uint8Array.from(atob(x), (c) => c.charCodeAt(0));
        const b64 = (u) => { let o = ''; for (const c of u) o += String.fromCharCode(c); return btoa(o); };
        let ids = await h({ cmd: 'idList' });
        if (!(ids.result ?? ids).length) { await h({ cmd: 'idCreate', name: 'Test Engineer', email: 'pe@example.com' }); ids = await h({ cmd: 'idList' }); }
        const id = (ids.result ?? ids)[0];
        const prep = await S.prepareSignature(new Uint8Array(b), { page: 0, rect: [400, 500, 620, 570], name: id.name, reason: 'Testing', look: { lines: ['Signed'] }, ...(lk ? { lock: lk } : {}) });
        const r = await h({ cmd: 'sign', id: id.id, data: b64(prep.toSign) });
        return [...S.fillSignature(prep, u8((r.result ?? r).cms))];
      }, [[...t.bytes(f)], lock])));
      await sign('both.pdf', 'certify1'); await sign('c3.pdf', 'certify2'); await sign('c4.pdf', 'certify3');
      const was = ['both.pdf', 'c3.pdf'].map(t.bytes);
      const p3 = t.bytes('c4.pdf');
      await t.window(); await t.fill(); await t.page.click('#abSuggest');
      const said = await t.stamp();
      same([/both\.pdf: it's certified/.test(said.at(-1)), /c3\.pdf: it's certified/.test(said.at(-1)), ['both.pdf', 'c3.pdf'].every((f, i) => was[i].equals(t.bytes(f)))], [true, true, true], 'PDFs certified against markups are named and left as they were');
      same([(await t.stamps('c4.pdf')).length, p3.equals(t.bytes('c4.pdf').subarray(0, p3.length))], [1, true], 'one certified to allow markups is stamped, with what was signed untouched');
    },
    // The answer only its stamp had is in the set before the stamp goes.
    remove: async () => {
      const t = await open('remove');
      await t.window(); await t.fill(); await t.page.click('#abSuggest'); await t.stamp(); await t.page.click('#abClose');
      const s = JSON.parse(fs.readFileSync(t.setPath, 'utf8')); s.sheets.forEach((x) => { delete x.versions[0].asBuilt; });
      await t.theirs('S.planmarkset', JSON.stringify(s));
      await t.page.reload(); await t.page.waitForTimeout(800);
      if (await t.page.$('#recoverDlg[open]')) await t.page.click('#recoverDlg button[value="later"]');
      if (!(await t.page.isVisible('#dsMore'))) { await t.page.click('[data-ltab="sets"]'); if (await t.page.isVisible('#dsRecent li[data-path] .rcn')) await t.page.click('#dsRecent li[data-path] .rcn'); }
      await t.window();
      same((await t.rows()).map((r) => r[2]), ['no', 'yes', 'yes', 'no'], 'answers read from the stamps');
      let full = true;
      const order = [];
      await t.page.route('**/__host', (route) => { const m = route.request().postDataJSON(); if (/^save/.test(m.cmd)) order.push(path.extname(m.path || '')); return full && /^save/.test(m.cmd) && /planmarkset$/.test(m.path || '') ? route.fulfill({ json: { error: 'The disk is full.' } }) : route.continue(); });
      const was = ['both.pdf', 'c3.pdf', 'c4.pdf'].map(t.bytes);
      await t.page.click('#abRemove'); await t.idle();
      same([/nothing was removed/.test(t.said.at(-1)), ['both.pdf', 'c3.pdf', 'c4.pdf'].every((f, i) => was[i].equals(t.bytes(f)))], [true, true], 'the set can\'t be saved: no stamp is removed');
      full = false; order.length = 0;
      await t.page.click('#abRemove'); await t.idle();
      same([order[0], order.slice(1).every((x) => x === '.pdf'), JSON.parse(fs.readFileSync(t.setPath, 'utf8')).sheets.map((x) => x.versions[0].asBuilt), (await t.stamps('both.pdf')).length], ['.planmarkset', true, ['no', 'yes', 'yes', 'no'], 0], 'otherwise the answers are saved first, then the stamps go');
    },
    unsaved: async () => {
      const t = await open('unsaved');
      await t.page.click('#dsList li.sheet >> text=C-4');
      await t.page.waitForFunction(() => document.querySelector('#pages canvas, .page canvas'));
      await t.page.waitForTimeout(500);
      await t.page.keyboard.press('r');
      const b = await (await t.page.$('.page')).boundingBox();
      await t.page.mouse.move(b.x + 200, b.y + 200); await t.page.mouse.down(); await t.page.mouse.move(b.x + 300, b.y + 260, { steps: 5 }); await t.page.mouse.up();
      await t.window(); await t.fill(); await t.page.click('#abSuggest');
      same((await t.rows())[3][2], 'yes', 'markups not saved yet count as changes');
      const was = t.bytes('c4.pdf');
      await t.page.click('#abStamp');
      await t.page.waitForTimeout(500);
      same([/open with unsaved changes/.test(t.said.at(-1)), was.equals(t.bytes('c4.pdf')), (await t.stamps('both.pdf')).length], [true, true, 0], 'a sheet with unsaved changes stops it before anything is written');
    },
  };
  try {
    const only = process.argv.slice(2);
    const list = Object.entries(cases).filter(([k]) => !only.length || only.includes(k));
    // Three at a time: each has its own page, folder and set.
    await Promise.all([0, 1, 2].map(async () => { for (let c; (c = list.shift());) try { await c[1](); } catch (e) { failed++; console.log(`FAIL ${c[0]}: ${e.message}`); } }));
  } finally { await browser.close(); fs.rmSync(root, { recursive: true, force: true }); }
  console.log(failed ? `${failed} failed` : 'All passed.');
  process.exit(failed ? 1 : 0);
})();
