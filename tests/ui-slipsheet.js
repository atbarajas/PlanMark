// Slip Sheet (Page › Slip Sheet…), clicked through in the real app (main.js isn't covered by
// tests/index.html). The old set is samples/sheet-links-test.pdf (C-101, C-102, C-501) with a
// rectangle on C-102; the new revisions are tests/fixtures/slip-revision.pdf: C-102 with its drawing
// moved 30 pt right and 20 pt down, and a new sheet C-103.
//   - matched by sheet number: C-102 replaces page 2, C-103 goes at the end
//   - replace: 4 pages, the rectangle copied onto the new C-102 and moved with the drawing; saved,
//     it's an ordinary PDF Square annotation (what Bluebeam and Foxit read)
//   - undo puts it all back
//   - keep (the default): the new C-102 goes in front of the old one, which keeps its rectangle and
//     gets a SUPERSEDED stamp (just the word); a second slip sheet then matches the new C-102, not the
//     old one behind it
//   - two revisions of C-102 sent together (tests/fixtures/slip-revision-2.pdf added last is the
//     latest): it goes in front, the earlier revision and the old page behind it, both stamped
// Run with `python3 serve.py` going, then: node tests/ui-slipsheet.js
// (needs Playwright: NODE_PATH=$(npm root -g) if it's installed globally). Exits 1 on a failure.
const { chromium } = require('playwright');
const path = require('path');
const fs = require('fs');

const URL = 'http://127.0.0.1:8765/index.html';
const OLD = fs.readFileSync(path.join(__dirname, '..', 'samples', 'sheet-links-test.pdf'));
const REV = path.join(__dirname, 'fixtures', 'slip-revision.pdf');
const REV2 = path.join(__dirname, 'fixtures', 'slip-revision-2.pdf'); // C-102 again, a later revision
let failed = 0;
const check = (ok, name, info) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${info ? ` (${info})` : ''}`); if (!ok) failed++; };

(async () => {
  const b = await chromium.launch();
  const p = await b.newPage({ viewport: { width: 1400, height: 900 }, acceptDownloads: true });
  p.on('pageerror', (e) => { console.log('page error:', e.message); failed++; });
  const alerts = [];
  p.on('dialog', async (d) => { alerts.push(d.message()); await d.accept(); });
  await p.addInitScript(() => {
    localStorage.setItem('planmark.styleBar', JSON.stringify('top'));
    delete window.showSaveFilePicker; // (Save downloads the file instead)
  });
  await p.goto(URL);
  // The old set, with a red rectangle (PlanMark's own) on C-102 around its title.
  const withRect = await p.evaluate(async (bytes) => {
    const { exportPdf } = await import('/src/pdfio.js');
    const { initFonts } = await import('/src/fonts.js');
    await initFonts();
    const out = await exportPdf(new Uint8Array(bytes), [{ id: 'r1', type: 'rect', page: 1, rect: [100, 100, 300, 200], color: '#e03131', width: 2, opacity: 1, created: null }]);
    // …and a blue ellipse as Bluebeam would leave it (no PlanMark keys).
    const { PDFDocument, PDFName, PDFString } = await import('/vendor/pdf-lib.esm.min.js');
    const doc = await PDFDocument.load(out);
    const pg = doc.getPage(1);
    const ctx = doc.context;
    const a = ctx.obj({ Type: 'Annot', Subtype: 'Circle', Rect: [400, 400, 500, 460], C: [0, 0, 1], BS: { W: 2 }, F: 4 });
    a.set(PDFName.of('T'), PDFString.of('Bluebeam User'));
    a.set(PDFName.of('Subj'), PDFString.of('Ellipse'));
    a.set(PDFName.of('NM'), PDFString.of('BBELLIPSE1'));
    const ref = ctx.register(a);
    const annots = pg.node.Annots();
    annots.push(ref);
    // Page labels (sheet numbers), as Bluebeam's page labels.
    doc.catalog.set(PDFName.of('PageLabels'), ctx.obj({ Nums: [0, { P: PDFString.of('C-101') }, 1, { P: PDFString.of('C-102') }, 2, { P: PDFString.of('C-501') }] }));
    return Array.from(await doc.save());
  }, Array.from(OLD));
  await p.setInputFiles('#fileInput', { name: 'Set.pdf', mimeType: 'application/pdf', buffer: Buffer.from(withRect) });
  await p.waitForTimeout(3000);
  const later = p.locator('button[value=later]');
  if (await later.isVisible()) { await later.click(); await p.waitForTimeout(500); }
  const pages = () => p.evaluate(() => document.querySelectorAll('#viewer .page').length);
  check(await pages() === 3, 'the old set has 3 pages', await pages());

  // What the open PDF is now, as a file: pages, their text, and each page's annotations.
  const saved = async () => {
    // Save (in the browser: a download, as there's no save panel here).
    const dl = p.waitForEvent('download', { timeout: 30000 });
    await p.evaluate(() => window.planmarkHost.command('save'));
    const bytes = fs.readFileSync(await (await dl).path());
    if (process.env.SLIP_OUT) fs.writeFileSync(process.env.SLIP_OUT, bytes); // (the last one saved: a file to try in Bluebeam / Foxit)
    await p.evaluate((b) => { window.__saved = b; }, Array.from(bytes));
    return p.evaluate(async () => {
      const pdfjs = await import('/vendor/pdf.min.mjs');
      const pdf = await pdfjs.getDocument({ data: new Uint8Array(window.__saved) }).promise;
      const out = [];
      out.labels = await pdf.getPageLabels();
      for (let i = 1; i <= pdf.numPages; i++) {
        const pg = await pdf.getPage(i);
        const text = (await pg.getTextContent()).items.map((t) => t.str).join(' ');
        const annots = (await pg.getAnnotations()).map((a) => ({ subtype: a.subtype, rect: a.rect.map((v) => Math.round(v)), contents: a.contentsObj?.str || '' }));
        out.push({ text, annots });
      }
      return { pages: out, labels: out.labels };
    });
  };

  const slip = async ({ keep = false, files = [REV] } = {}) => {
    await p.evaluate(() => window.planmarkHost.command('slipSheet'));
    await p.waitForSelector('#slipDlg[open]');
    await p.check(`input[name=slMode][value=${keep ? 'keep' : 'replace'}]`);
    let rowsWanted = 0;
    for (const f of files) {
      rowsWanted += f === REV ? 2 : 1;
      await p.setInputFiles('#slipInput', f);
      await p.waitForFunction((k) => document.querySelectorAll('#slRows select').length === k, rowsWanted, { timeout: 20000 });
    }
    return p.evaluate(() => [...document.querySelectorAll('#slRows select')].map((s) => s.value));
  };
  const run = async () => {
    await p.click('#slOk');
    await p.waitForFunction(() => /Slip sheet done/.test(document.querySelector('#hint').textContent), null, { timeout: 30000 });
    await p.waitForTimeout(800);
    return p.evaluate(() => document.querySelector('#hint').textContent);
  };

  // Cancel, and wait for the app to hear that the window closed: the browser tells it a moment later, and
  // a window opened again before that (only a script is that quick) is taken for the one just cancelled.
  const cancel = async () => {
    await p.evaluate(() => {
      window.__slipClosed = false;
      document.querySelector('#slipDlg').addEventListener('close', () => { window.__slipClosed = true; }, { once: true });
    });
    await p.click('#slipDlg button[value=cancel]');
    await p.waitForFunction(() => window.__slipClosed);
  };

  // Keeping the old pages is the default (owner: old versions always kept and stamped).
  await p.evaluate(() => window.planmarkHost.command('slipSheet'));
  await p.waitForSelector('#slipDlg[open]');
  check(await p.isChecked('input[name=slMode][value=keep]') && !(await p.$('#slStamp')), 'keep + stamp is the default, with no box to untick the stamp');
  await cancel();

  // Replace.
  let targets = await slip();
  check(targets[0] === '1' && targets[1] === 'add', 'C-102 matched to page 2, C-103 added at the end', targets.join(', '));
  check(/1 replaces an old sheet, 1 added at the end/.test(await p.textContent('#slSummary')), 'the dialog says what will happen');
  let hint = await run();
  check(/1 sheet replaced/.test(hint) && /1 added at the end/.test(hint) && /2 markups copied/.test(hint) && /lined up 1 sheet/.test(hint), 'done message', hint);
  check(await pages() === 4, 'replace: 4 pages', await pages());
  let file = await saved();
  let doc = file.pages;
  check(JSON.stringify(file.labels) === JSON.stringify(['C-101', 'C-102', 'C-501', 'C-103']), 'page labels: the new C-102 keeps its label, C-103 gets its own', JSON.stringify(file.labels));
  check(/REVISED/.test(doc[1].text) && /C-102/.test(doc[1].text), 'page 2 is the new C-102');
  check(/C-501/.test(doc[2].text) && /C-103/.test(doc[3].text), 'C-501 stays page 3, C-103 is page 4');
  const sq = doc[1].annots.find((a) => a.subtype === 'Square');
  check(!!sq, 'the rectangle came over to the new C-102 as a Square annotation', JSON.stringify(doc[1].annots));
  // (the drawing moved 30 right, 20 down; the rectangle went with it, within its line width)
  check(sq && Math.abs(sq.rect[0] - 129) <= 2 && Math.abs(sq.rect[1] - 79) <= 2, 'and moved with the drawing', sq && sq.rect.join(' '));
  check(doc.every((pg, i) => i === 1 || !pg.annots.some((a) => a.subtype === 'Square')), 'only there');
  const el = doc[1].annots.find((a) => a.subtype === 'Circle');
  check(!!el && Math.abs(el.rect[0] - 429) <= 3 && Math.abs(el.rect[1] - 379) <= 3, 'the Bluebeam ellipse came over too, moved with the drawing', JSON.stringify(doc[1].annots));

  // Undo.
  await p.evaluate(() => window.planmarkHost.command('undo'));
  await p.waitForTimeout(1500);
  check(await pages() === 3, 'undo: 3 pages again', await pages());

  // Keep the old page behind the new one.
  targets = await slip({ keep: true });
  hint = await run();
  check(/put in front of the old ones/.test(hint), 'done message (keep)', hint);
  check(await pages() === 5, 'keep: 5 pages', await pages());
  file = await saved();
  doc = file.pages;
  check(JSON.stringify(file.labels) === JSON.stringify(['C-101', 'C-102', 'C-102 (superseded)', 'C-501', 'C-103']), 'page labels when keeping the old page', JSON.stringify(file.labels));
  check(/REVISED/.test(doc[1].text), 'page 2 is the new C-102');
  check(/C-102/.test(doc[2].text) && !/REVISED/.test(doc[2].text), 'page 3 is the old C-102');
  check(doc[1].annots.some((a) => a.subtype === 'Square'), 'the new one has the rectangle');
  check(doc[2].annots.some((a) => a.subtype === 'Square') && doc[2].annots.some((a) => a.subtype === 'Stamp'), 'the old one keeps its rectangle and is stamped', doc[2].annots.map((a) => a.subtype).join(', '));
  const stampText = doc[2].annots.find((a) => a.subtype === 'Stamp')?.contents || '';
  check(/SUPERSEDED/i.test(stampText) && !/\d/.test(stampText), 'the stamp is just the word, no date', stampText);

  // A second slip sheet goes onto the sheet in use, not the superseded one behind it.
  targets = await slip({ keep: true });
  check(targets[0] === '1', 'a second slip sheet matches the new C-102 (page 2)', targets.join(', '));
  check(targets[1] === '4', 'and C-103 (now page 5) by its number', targets[1]);
  await cancel();

  // Two revisions of C-102 at once, onto the old set: the later one in front, then the earlier, then
  // the old page; both behind it stamped.
  await p.evaluate(() => window.planmarkHost.command('undo'));
  await p.waitForTimeout(1500);
  check(await pages() === 3, 'undo: 3 pages again', await pages());
  targets = await slip({ keep: true, files: [REV, REV2] });
  check(targets[0] === 'under' && targets[1] === 'add' && targets[2] === '1', 'the first C-102 is kept behind the later one, which goes in place of page 2', targets.join(', '));
  check(/1 earlier revision kept behind the latest/.test(await p.textContent('#slSummary')), 'the dialog says so', await p.textContent('#slSummary'));
  hint = await run();
  check(/1 earlier revision kept behind the latest, stamped SUPERSEDED/.test(hint), 'done message (chain)', hint);
  check(await pages() === 6, 'chain: 6 pages', await pages());
  file = await saved();
  doc = file.pages;
  check(JSON.stringify(file.labels) === JSON.stringify(['C-101', 'C-102', 'C-102 (superseded)', 'C-102 (superseded)', 'C-501', 'C-103']), 'page labels (chain)', JSON.stringify(file.labels));
  check(/SECOND REVISION/.test(doc[1].text) && /REVISED/.test(doc[2].text) && !/REVISED|SECOND/.test(doc[3].text), 'order: latest, earlier revision, old page');
  const stamped = doc.map((pg) => pg.annots.filter((a) => a.subtype === 'Stamp').length);
  check(JSON.stringify(stamped) === JSON.stringify([0, 0, 1, 1, 0, 0]), 'each old version stamped once, the latest not', stamped.join(' '));
  check(doc[1].annots.some((a) => a.subtype === 'Square') && doc[1].annots.some((a) => a.subtype === 'Circle'), 'the markups went to the latest revision');

  check(!alerts.length, 'no alerts', alerts.join(' / '));
  await b.close();
  console.log(failed ? `${failed} failed` : 'all passed');
  process.exit(failed ? 1 : 0);
})();
