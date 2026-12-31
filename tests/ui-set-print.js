// UI check: Print set (Drawing Sets panel › ⋯) draws signatures, form fields and other apps' markups into the
// sheets. Windows draws no form fields from what it's handed, so they have to be part of the page by then.
// Run with serve.py running: node tests/ui-set-print.js [folder to keep the printed PDFs in, to draw them]
const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');

// A page with a stamp from another app that has no look of its own: it can't be drawn.
function stampPdf() {
  const o = [null, '<</Type/Catalog/Pages 2 0 R>>', '<</Type/Pages/Count 1/Kids[3 0 R]>>', '<</Type/Page/Parent 2 0 R/MediaBox[0 0 360 100]/Resources<<>>/Annots[4 0 R]>>', '<</Type/Annot/Subtype/Stamp/F 4/Rect[10 10 30 30]/Contents(Check this)>>'];
  let b = '%PDF-1.4\n';
  const at = [];
  for (let i = 1; i < o.length; i++) { at.push(b.length); b += `${i} 0 obj\n${o[i]}\nendobj\n`; }
  return `${b}xref\n0 5\n0000000000 65535 f \n${at.map((v) => `${String(v).padStart(10, '0')} 00000 n \n`).join('')}trailer<</Size 5/Root 1 0 R>>\nstartxref\n${b.length}\n%%EOF`;
}

(async () => {
  let failed = 0;
  const check = (ok, what, got) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}${ok ? '' : `: ${got}`}`); if (!ok) failed++; };
  const dir = fs.mkdtempSync(path.join(__dirname, '.tmp-set-print-'));
  const browser = await chromium.launch();
  try {
    fs.copyFileSync(path.join(__dirname, 'fixtures/form-boxes.pdf'), path.join(dir, 'form.pdf'));
    fs.writeFileSync(path.join(dir, 'stamp.pdf'), stampPdf(), 'latin1');
    const page = await (await browser.newContext({ viewport: { width: 1400, height: 900 } })).newPage();
    page.setDefaultTimeout(15000);
    page.on('pageerror', (e) => check(false, 'no page error', e.message));
    const said = [];
    let yes = true;
    page.on('dialog', (d) => { said.push(d.message()); return yes ? d.accept() : d.dismiss(); });
    await page.goto('http://127.0.0.1:8765/index.html');
    await page.waitForTimeout(800);
    if (await page.$('#recoverDlg[open]')) await page.click('#recoverDlg button[value="later"]');

    let offered = ''; // the size the window opened with
    let note = ''; // and what it says about the one picked
    // Prints a set of these [file, page] sheets; resolves to the PDF handed over (null: none).
    const print = async (name, sheets, markups = 'with', size = null) => {
      const file = path.join(dir, `${name}.planmarkset`);
      fs.writeFileSync(file, JSON.stringify({ planmarkSet: 1, name, sheets: sheets.map(([f, n], i) => ({ id: `s${i}`, number: `C-${i + 1}`, title: '', versions: [{ id: `v${i}`, file: f, page: n, rev: '0' }] })) }));
      await page.evaluate((f) => { localStorage.setItem('planmark.recentSets', JSON.stringify([f])); }, file);
      await page.reload();
      await page.waitForTimeout(800);
      if (await page.$('#recoverDlg[open]')) await page.click('#recoverDlg button[value="later"]');
      if (!await page.isVisible('#dsRecent')) await page.click('[data-ltab="sets"]');
      await page.click('#dsRecent li[data-path] .rcn');
      await page.waitForSelector('#dsList li.sheet');
      await page.evaluate(() => { window.__out = undefined; window.__printSink = (b, scaling) => { window.__out = b; window.__scaling = scaling; }; });
      said.length = 0;
      await page.click('#dsMore');
      await page.getByText('Print set', { exact: true }).hover();
      await page.getByText('Print latest revisions…', { exact: true }).click();
      await page.waitForSelector('#setPdfDlg[open]');
      await page.selectOption('#spMarkups', markups);
      offered = await page.inputValue('#spSize');
      if (size) await page.selectOption('#spSize', size);
      note = await page.textContent('#spSizeNote');
      if (process.argv[2]) await page.locator('#setPdfDlg').screenshot({ path: path.join(process.argv[2], `${name}.png`) });
      await page.click('#spGo');
      await page.waitForTimeout(200);
      await page.waitForFunction(() => window.__out || document.querySelector('#busy').hidden);
      const bytes = await page.evaluate(() => (window.__out ? [...window.__out] : null));
      if (bytes && process.argv[2]) fs.writeFileSync(path.join(process.argv[2], `${name}.pdf`), Buffer.from(bytes));
      return bytes;
    };
    // The colors at these spots of a page, from the page's own content alone (no fields or markups).
    const colors = (bytes, n, spots) => page.evaluate(async ([b, n, spots]) => {
      const { pdfjsLib } = window.pdfjsLib ? window : { pdfjsLib: await import('/vendor/pdf.min.mjs') };
      const pdf = await pdfjsLib.getDocument({ data: new Uint8Array(b) }).promise;
      const p = await pdf.getPage(n);
      const vp = p.getViewport({ scale: 1 });
      const c = document.createElement('canvas'); c.width = vp.width; c.height = vp.height;
      const g = c.getContext('2d', { willReadFrequently: true });
      await p.render({ canvasContext: g, viewport: vp, annotationMode: 0 }).promise;
      return spots.map((x) => { const [r, , bl] = g.getImageData(...vp.convertToViewportPoint(x, 30).map(Math.round), 1, 1).data; return r > 200 && bl > 200 ? 'none' : r > 200 ? 'red' : bl > 200 ? 'blue' : '?'; }).join(' ');
    }, [bytes, n, spots]);

    const spots = [30, 80, 130, 180, 230, 280, 330]; // signature, push button, field, read-only field, another app's box, hidden, prints but isn't shown
    let out = await print('Forms', [['form.pdf', 0], ['form.pdf', 1], ['form.pdf', 2]]);
    let got = await colors(out, 1, spots);
    check(got === 'red red blue red red none blue', 'signature, fields and another app\'s box are drawn into the sheet, a hidden one isn\'t', got);
    got = await colors(out, 2, [60, 200]);
    check(got === 'red none', 'the next sheet\'s signature too', got);
    got = await colors(out, 3, [90, 200]);
    check(got === 'red none', 'and on a turned sheet', got);
    check(!said.length, 'nothing to ask', said);

    out = await print('No markups', [['form.pdf', 0]], 'without');
    got = await colors(out, 1, spots);
    check(got === 'red red blue red none none blue', 'markups left out: another app\'s box goes, the form stays', got);

    // The size: Fit until another is picked, handed to the app's print window, and remembered.
    const scaling = () => page.evaluate(() => window.__scaling);
    check(offered === 'fit' && await scaling() === 'fit', 'the size is Fit to paper at first', `${offered}, ${await scaling()}`);
    out = await print('Actual', [['form.pdf', 0]], 'with', 'actual');
    check(await scaling() === 'actual' && /prints to scale/.test(note), 'Actual size is what the printer is told', `${await scaling()}: ${note}`);
    const sizes = (b) => page.evaluate(async (x) => {
      const pdf = await (await import('/vendor/pdf.min.mjs')).getDocument({ data: new Uint8Array(x) }).promise;
      return (await pdf.getPage(1)).view.join(' ');
    }, b);
    const own = await sizes([...fs.readFileSync(path.join(dir, 'form.pdf'))]);
    check(await sizes(out) === own, 'and the sheet is handed over at its own size', `${await sizes(out)}, not ${own}`);
    out = await print('Shrink', [['form.pdf', 0]], 'with', 'shrink');
    check(offered === 'actual' && await scaling() === 'shrink' && /made smaller to fit/.test(note), 'the last size is remembered; Shrink oversized only too', `${offered}, ${await scaling()}: ${note}`);
    await page.click('#dsMore');
    await page.getByRole('button', { name: 'Make PDF' }).hover();
    await page.getByText('Latest revisions…', { exact: true }).click();
    await page.waitForSelector('#setPdfDlg[open]');
    check(!await page.isVisible('#spSize') && !await page.isVisible('#spSizeNote'), 'making a PDF of the set doesn\'t ask for a size', 'it does');
    await page.click('#setPdfDlg button[value="cancel"]');

    await page.evaluate(() => { delete window.__printSink; });
    await page.click('#dsMore');
    await page.getByText('Print set', { exact: true }).hover();
    await page.getByText('Print latest revisions…', { exact: true }).click();
    await page.waitForSelector('#setPdfDlg[open]');
    check(!await page.isVisible('#spSize') && !await page.isVisible('#spSizeNote'), 'nor does a browser, whose own print window sizes the sheets', 'it does');
    await page.click('#setPdfDlg button[value="cancel"]');

    yes = false;
    out = await print('Asked', [['form.pdf', 0], ['stamp.pdf', 0]]);
    check(!out && said.length === 1 && /1 is left out \(stamp\)/.test(said[0]) && /Print anyway\?/.test(said[0]), 'something that can\'t be drawn: asked first, Cancel prints nothing', said);
    yes = true;
    out = await print('Anyway', [['form.pdf', 0], ['stamp.pdf', 0]]);
    check(!!out && said.length === 1, 'OK prints the rest', said);
  } catch (e) { check(false, 'the check ran', e.message); } finally {
    await browser.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
  console.log(failed ? `${failed} failed` : 'All passed');
  process.exit(failed ? 1 : 0);
})();
