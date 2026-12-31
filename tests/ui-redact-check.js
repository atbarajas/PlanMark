// Redact's safety check in the real app: the Apply window names a word the box's edge cuts, and text
// away from the boxes that would go stops it, with nothing changed (the marks and the drawing stay).
// When the drawing also shows on another page, the message afterwards names it.
// Run with `python3 serve.py` going, then: node tests/ui-redact-check.js. Exits 1 on a failure.
const { chromium } = require('playwright');
const path = require('path');

const URL = 'http://127.0.0.1:8765/index.html';
let failed = 0;
const check = (ok, name, info) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${info ? ` (${info})` : ''}`); if (!ok) failed++; };

(async () => {
  const { PDFDocument, PDFName, PDFString, StandardFonts } = await import(path.join(__dirname, '..', 'vendor', 'pdf-lib.esm.min.js'));
  const N = (s) => PDFName.of(s);
  // Two sheets: STEEL DECK in Helvetica; and a line in a font with codes one or two bytes long, which
  // Redact can't take part of: any box on it takes the line whole.
  const d = await PDFDocument.create();
  const ctx = d.context;
  const f = await d.embedFont(StandardFonts.Helvetica);
  const one = d.addPage([600, 400]);
  one.drawText('STEEL DECK', { x: 100, y: 300, size: 24, font: f });
  one.drawText('CLEAR OF IT', { x: 100, y: 100, size: 24, font: f });
  const cid = { Registry: PDFString.of('Adobe'), Ordering: PDFString.of('Identity'), Supplement: 0 };
  const head = '/CIDInit /ProcSet findresource begin 12 dict begin begincmap /CMapName /Mixed def /CMapType 1 def';
  const cmap = ctx.register(ctx.stream(`${head} 2 begincodespacerange <00> <7f> <8000> <ffff> endcodespacerange 1 begincidrange <20> <7e> 1 endcidrange endcmap end end`, { Type: 'CMap', CMapName: 'Mixed', CIDSystemInfo: cid }));
  const uni = ctx.register(ctx.stream(`${head} 1 begincodespacerange <00> <7f> endcodespacerange 1 beginbfrange <20> <7e> <0020> endbfrange endcmap end end`));
  const desc = ctx.register(ctx.obj({ Type: 'FontDescriptor', FontName: 'Arial', Flags: 32, FontBBox: [0, -200, 1000, 900], ItalicAngle: 0, Ascent: 900, Descent: -200, CapHeight: 700, StemV: 80 }));
  const kid = ctx.register(ctx.obj({ Type: 'Font', Subtype: 'CIDFontType2', BaseFont: 'Arial', CIDSystemInfo: cid, DW: 600, FontDescriptor: desc }));
  const two = d.addPage([600, 400]);
  two.node.set(N('Resources'), ctx.obj({ Font: { F2: { Type: 'Font', Subtype: 'Type0', BaseFont: 'Arial', Encoding: cmap, ToUnicode: uni, DescendantFonts: [kid] } } }));
  two.node.set(N('Contents'), ctx.register(ctx.stream('BT /F2 24 Tf 100 300 Td (PLAN AND PROFILE) Tj ET')));
  // A drawing with STEEL DECK in it, on two sheets.
  const both = await PDFDocument.create();
  const bf = await both.embedFont(StandardFonts.Helvetica);
  const shared = both.context.register(both.context.stream('BT /F1 24 Tf 100 300 Td (STEEL DECK) Tj ET', { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 600, 400], Resources: { Font: { F1: bf.ref } } }));
  for (let i = 0; i < 2; i++) { const g = both.addPage([600, 400]); g.node.set(N('Resources'), both.context.obj({ XObject: { X0: shared } })); g.node.set(N('Contents'), both.context.register(both.context.stream('/X0 Do'))); }
  const twice = { name: 'Plan.pdf', mimeType: 'application/pdf', buffer: Buffer.from(await both.save({ useObjectStreams: false })) };
  const pdf = async (keep) => { const c = await PDFDocument.create(); const [p] = await c.copyPages(await PDFDocument.load(await d.save()), [keep]); c.addPage(p); return { name: 'Plan.pdf', mimeType: 'application/pdf', buffer: Buffer.from(await c.save({ useObjectStreams: false })) }; };

  const b = await chromium.launch();
  const p = await b.newPage({ viewport: { width: 1400, height: 900 } });
  p.on('pageerror', (e) => { console.log('page error:', e.message); failed++; });
  let said = '';
  p.on('dialog', (x) => { said = x.message(); x.accept(); });
  // Opens a sheet, marks a box from (x0, y0) to (x1, y1), in points from the top left, and opens Apply.
  const mark = async (keep, x0, y0, x1, y1) => {
    await p.goto(URL);
    await p.waitForTimeout(800);
    const later = p.locator('button[value=later]');
    if (await later.isVisible()) { await later.click(); await p.waitForTimeout(300); }
    await p.setInputFiles('#fileInput', keep === 'twice' ? twice : await pdf(keep));
    await p.waitForSelector('#viewer .page');
    await p.waitForTimeout(1500);
    await p.evaluate(() => document.activeElement?.blur());
    const pg = await p.locator('#viewer .page').first().boundingBox();
    const k = pg.width / 600;
    await p.keyboard.press('Shift+R');
    await p.keyboard.down('Alt'); // (always a box)
    await p.mouse.move(pg.x + x0 * k, pg.y + y0 * k); await p.mouse.down();
    await p.mouse.move(pg.x + x1 * k, pg.y + y1 * k, { steps: 6 }); await p.mouse.up();
    await p.keyboard.up('Alt');
    await p.waitForTimeout(300);
    await p.click('#rdApply');
    await p.uncheck('#rdCopy');
  };
  const marks = () => p.locator('#viewer .page svg g.item[data-id]').count();
  const cut = p.locator('#rdCut');

  // The box starts partway through DECK.
  await mark(0, 230, 60, 400, 120);
  await cut.waitFor({ state: 'visible', timeout: 10000 }).catch(() => {});
  const line = await cut.textContent();
  check(/A word crosses.*“DECK” loses “(E?CK|K)” \(page 1\)/.test(line), 'the window names the word that would be cut', line);
  if (process.argv[2]) await p.locator('#redactDlg').screenshot({ path: process.argv[2] });
  await p.click('#redactDlg button[value=ok]');
  await p.waitForFunction(() => /Save to make it permanent/.test(document.querySelector('#hint').textContent), null, { timeout: 20000 });
  check(await marks() === 0 && !said, 'and it redacts when told to', said);

  // A box well clear of any edge: nothing to say.
  await mark(0, 80, 60, 400, 120);
  await p.waitForTimeout(1500);
  check(!(await cut.isVisible()), 'no line when no word is cut');
  await p.click('#redactDlg button[value=cancel]');

  // The second sheet: the whole line would go for a box on its first letters.
  await mark(1, 90, 70, 130, 110);
  await p.click('#redactDlg button[value=ok]');
  await p.waitForFunction(() => !document.querySelector('#redactDlg').open, null, { timeout: 5000 });
  for (let i = 0; i < 40 && !said; i++) await p.waitForTimeout(250);
  check(/Nothing was redacted, and the PDF is as it was\. On page 1, \d+ letters outside the boxes/.test(said), 'text outside the box that would go stops it, and says which page', said);
  check(await marks() === 1, 'the mark is still there', await marks());
  check(!(await p.locator('#rdApply').isHidden()), 'still waiting to be applied');

  // The same drawing on two sheets, redacted on the first: the message says where else it shows.
  said = '';
  await mark('twice', 80, 60, 400, 120);
  await p.click('#redactDlg button[value=ok]');
  await p.waitForFunction(() => /Save to make it permanent/.test(document.querySelector('#hint').textContent), null, { timeout: 20000 });
  const hint = await p.locator('#hint').textContent();
  check(/The same drawing or picture also shows on page 2: check it there too\./.test(hint) && !said, 'a drawing that also shows on another page: the message names it', hint);
  await b.close();
  console.log(failed ? `${failed} failed` : 'all passed');
  process.exit(failed ? 1 : 0);
})();
