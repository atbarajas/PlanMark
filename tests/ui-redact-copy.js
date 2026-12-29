// Applying redactions, clicked through in the real app: the boxes for hidden information and for a new
// file, the name Save As suggests, and that bookmarks PlanMark holds don't come back with the save.
// Run with `python3 serve.py` going, then: node tests/ui-redact-copy.js [folder for screenshots]. Exits 1 on a failure.
const { chromium } = require('playwright');
const path = require('path');

const URL = 'http://127.0.0.1:8765/index.html';
const shots = process.argv[2];
let failed = 0;
const check = (ok, name, info) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${info ? ` (${info})` : ''}`); if (!ok) failed++; };

(async () => {
  const lib = await import(path.join(__dirname, '..', 'vendor', 'pdf-lib.esm.min.js'));
  const { PDFDocument, PDFName, PDFString, StandardFonts } = lib;
  const make = async () => {
    const d = await PDFDocument.create();
    const f = await d.embedFont(StandardFonts.Helvetica);
    const pg = d.addPage([600, 400]);
    pg.drawText('SECRET', { x: 60, y: 300, size: 30, font: f });
    d.setTitle('SECRET plan');
    const root = d.context.nextRef(); const one = d.context.nextRef();
    d.context.assign(root, d.context.obj({ Type: 'Outlines', First: one, Last: one, Count: 1 }));
    d.context.assign(one, d.context.obj({ Title: PDFString.of('SECRET mark'), Parent: root, Dest: [pg.ref, 'Fit'] }));
    d.catalog.set(PDFName.of('Outlines'), root);
    await d.attach(new TextEncoder().encode('SECRET'), 'a.txt', {});
    return Buffer.from(await d.save({ useObjectStreams: false }));
  };
  const b = await chromium.launch();
  const p = await b.newPage({ viewport: { width: 1400, height: 900 } });
  p.on('pageerror', (e) => { console.log('page error:', e.message); failed++; });
  p.on('dialog', async (d) => { console.log('dialog:', d.message().slice(0, 100)); await d.accept(); });
  await p.addInitScript(() => {
    window.__saves = []; window.__cancel = false;
    window.showSaveFilePicker = async ({ suggestedName }) => {
      const s = { name: suggestedName, bytes: null }; window.__saves.push(s);
      if (window.__cancel) throw new DOMException('cancelled', 'AbortError');
      return { name: suggestedName, createWritable: async () => ({ write: async (x) => { s.bytes = Array.from(x); }, close: async () => {} }) };
    };
  });
  const open = async () => {
    await p.goto(URL);
    await p.waitForTimeout(800);
    const later = p.locator('button[value=later]');
    if (await later.isVisible()) { await later.click(); await p.waitForTimeout(300); }
    await p.setInputFiles('#fileInput', { name: 'Plan.pdf', mimeType: 'application/pdf', buffer: await make() });
    await p.waitForTimeout(2000);
    if (await later.isVisible()) { await later.click(); await p.waitForTimeout(300); }
    await p.evaluate(() => document.activeElement?.blur());
  };
  const mark = async () => {
    const pg = await p.locator('#viewer .page').first().boundingBox();
    const k = pg.width / 600;
    await p.keyboard.press('Shift+R');
    await p.mouse.move(pg.x + 40 * k, pg.y + 60 * k); await p.mouse.down();
    await p.mouse.move(pg.x + 220 * k, pg.y + 115 * k, { steps: 6 }); await p.mouse.up();
    await p.waitForTimeout(400);
  };
  const apply = async () => { await p.click('#rdApply'); await p.waitForTimeout(300); };
  const hint = () => p.locator('#hint').textContent();
  const waitHint = (re) => p.waitForFunction((s) => new RegExp(s).test(document.querySelector('#hint').textContent), re, { timeout: 20000 });
  const saveAs = async () => { await p.evaluate(() => { planmarkHost.command('saveAs'); }); await p.waitForTimeout(400); await p.selectOption('#saFormat', 'pdf'); await p.click('#saOk'); await p.waitForTimeout(1500); };
  const saved = (i) => p.evaluate((k) => window.__saves[k], i);
  const load = (s) => PDFDocument.load(Uint8Array.from(s.bytes), { updateMetadata: false });

  // 1. As it comes: hidden information goes, and a new file is offered.
  await open(); await mark(); await apply();
  check(await p.isChecked('#rdHidden') && await p.isChecked('#rdCopy'), 'both boxes ticked to start');
  check((await p.locator('#rdCopyName').textContent()) === 'Plan_Redacted.pdf', 'the new name is shown');
  if (shots) await p.locator('#redactDlg').screenshot({ path: path.join(shots, 'Apply redactions window.png') });
  await p.click('#redactDlg button[value=ok]');
  await waitHint('Saved as');
  let s = await saved(0);
  check(s.name === 'Plan_Redacted.pdf', 'saved under the new name', s.name);
  let d = await load(s);
  check(!d.context.trailerInfo.Info && !d.catalog.has(PDFName.of('Outlines')) && !d.catalog.lookup(PDFName.of('Names'))?.has(PDFName.of('EmbeddedFiles')), 'no properties, bookmarks or attachments in the saved file');
  check(!Buffer.from(s.bytes).toString('latin1').includes('SECRET'), 'the word isn\'t in the saved file');
  check(/properties, 1 bookmark, 1 attachment/.test(await hint()), 'says what went', await hint());

  // 2. Cancelled in the save window: said so, and Save As still suggests the name; undone, it doesn't.
  await open(); await mark(); await p.evaluate(() => { window.__cancel = true; }); await apply();
  await p.click('#redactDlg button[value=ok]');
  await waitHint('Not saved yet');
  check((await saved(0)).name === 'Plan_Redacted.pdf', 'asked where to save');
  await p.evaluate(() => { window.__cancel = false; });
  await saveAs();
  check((await saved(1))?.name === 'Plan_Redacted.pdf', 'a later Save As suggests it too', (await saved(1))?.name);

  // 3. Undone before any save: the redacted name isn't suggested for the unredacted PDF.
  await open(); await mark(); await apply(); await p.uncheck('#rdCopy');
  await p.click('#redactDlg button[value=ok]');
  await waitHint('Save to make it permanent');
  check((await p.evaluate(() => window.__saves.length)) === 0, 'unticked: no save window');
  await p.evaluate(() => planmarkHost.command('undo')); await p.waitForTimeout(1500);
  await saveAs();
  s = await saved(0);
  check(s?.name === 'Plan.pdf', 'after undo, Save As suggests the original name', s?.name);
  d = await load(s);
  check(d.getTitle() === 'SECRET plan' && d.catalog.has(PDFName.of('Outlines')), 'undo brings the properties and bookmarks back');

  // 4. Unticked: bookmarks, properties and attachments stay.
  await open(); await mark(); await apply(); await p.uncheck('#rdHidden');
  await p.click('#redactDlg button[value=ok]');
  await waitHint('Saved as');
  d = await load(await saved(0));
  check(d.getTitle() === 'SECRET plan' && d.catalog.has(PDFName.of('Outlines')), 'unticked: kept');
  await mark(); await apply();
  check(await p.isChecked('#rdHidden'), 'ticked again the next time');
  check((await p.locator('#rdCopyName').textContent()) === 'Plan_Redacted.pdf', 'the name isn\'t doubled');

  // 5. A browser with no save window: it downloads, and PlanMark can't know that it arrived.
  await p.addInitScript(() => { delete window.showSaveFilePicker; });
  await open(); await p.evaluate(() => { window.showSaveFilePicker = undefined; });
  await mark(); await apply();
  const [dl] = await Promise.all([p.waitForEvent('download'), p.click('#redactDlg button[value=ok]')]);
  await waitHint('Downloading');
  check(dl.suggestedFilename() === 'Plan_Redacted.pdf', 'downloaded under the new name', dl.suggestedFilename());
  check(/Downloading “Plan_Redacted\.pdf”: check that it arrived/.test(await hint()), 'not called saved', await hint());
  check(await p.evaluate(() => { const e = new Event('beforeunload', { cancelable: true }); window.dispatchEvent(e); return e.defaultPrevented; }), 'the PDF still counts as unsaved');

  await b.close();
  console.log(failed ? `${failed} failed` : 'All passed');
  process.exit(failed ? 1 : 0);
})();
