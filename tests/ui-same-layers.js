// UI check: a PDF with two layers of the same name, one on and one off. Each stays as the PDF has it, on
// screen, in print and in a save, until the name is switched in the Layers panel, which has one line for it.
// Run with serve.py running: node tests/ui-same-layers.js
const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');

// Three squares: green (Utilities, on), red (Utilities, off), green (Notes, on).
const ops = '/OC /A BDC 0 0.8 0 rg 0 0 100 200 re f EMC /OC /B BDC 1 0 0 rg 100 0 100 200 re f EMC /OC /C BDC 0 0.8 0 rg 200 0 100 200 re f EMC';
const objs = ['<</Type/Catalog/Pages 2 0 R/OCProperties<</OCGs[4 0 R 5 0 R 7 0 R]/D<</Order[4 0 R 5 0 R 7 0 R]/OFF[5 0 R]>>>>>>', '<</Type/Pages/Count 1/Kids[3 0 R]>>',
  '<</Type/Page/Parent 2 0 R/MediaBox[0 0 300 200]/Resources<</Properties<</A 4 0 R/B 5 0 R/C 7 0 R>>>>/Contents 6 0 R>>',
  '<</Type/OCG/Name(Utilities)>>', '<</Type/OCG/Name(Utilities)>>', `<</Length ${ops.length}>>\nstream\n${ops}\nendstream`, '<</Type/OCG/Name(Notes)>>'];
let pdf = '%PDF-1.7\n';
const at = objs.map((x, i) => { const p = pdf.length; pdf += `${i + 1} 0 obj\n${x}\nendobj\n`; return p; });
pdf = Buffer.from(`${pdf}xref\n0 8\n0000000000 65535 f \n${at.map((v) => `${String(v).padStart(10, '0')} 00000 n \n`).join('')}trailer<</Size 8/Root 1 0 R>>\nstartxref\n${pdf.length}\n%%EOF\n`, 'latin1');

(async () => {
  let failed = 0;
  const check = (got, want, what) => { const ok = got === want; console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}${ok ? '' : `: ${got}, not ${want}`}`); if (!ok) failed++; };
  const dir = fs.mkdtempSync(path.join(__dirname, '.tmp-same-layers-'));
  const file = path.join(dir, 'layers.pdf');
  const browser = await chromium.launch();
  try {
    const page = await (await browser.newContext({ viewport: { width: 1400, height: 900 } })).newPage();
    page.setDefaultTimeout(15000);
    page.on('pageerror', (e) => check(e.message, '', 'no page error'));
    const said = [];
    page.on('dialog', (d) => { said.push(d.message()); d.accept(); });
    fs.writeFileSync(file, pdf);
    const open = async () => { // (PlanMark started afresh, so that nothing's left from the tab before)
      await page.goto('http://127.0.0.1:8765/index.html');
      await page.waitForTimeout(800);
      if (await page.$('#recoverDlg[open]')) await page.click('#recoverDlg button[value="later"]');
      await page.evaluate(([b, f]) => window.planmark.openBytes(new Uint8Array(b), 'layers.pdf', { path: f }), [[...fs.readFileSync(file)], file]);
      await page.waitForTimeout(1000);
      await page.click('[data-ltab="layers"]');
    };
    // The three squares in a PDF.
    const inPdf = (bytes) => page.evaluate(async (b) => {
      const { pdfjsLib } = window.pdfjsLib ? window : { pdfjsLib: await import('/vendor/pdf.min.mjs') };
      const d = await pdfjsLib.getDocument({ data: new Uint8Array(b) }).promise;
      const p = await d.getPage(1);
      const vp = p.getViewport({ scale: 1 });
      const c = document.createElement('canvas'); c.width = vp.width; c.height = vp.height;
      const g = c.getContext('2d', { willReadFrequently: true });
      await p.render({ canvasContext: g, viewport: vp }).promise;
      return [1, 3, 5].map((k) => { const [r, gr] = g.getImageData(vp.width * k / 6, vp.height / 2, 1, 1).data; return r > 200 && gr > 200 ? 'none' : r > 200 ? 'red' : 'green'; }).join(' ');
    }, [...bytes]);
    // And on screen: a picture of the page as it's shown.
    const onScreen = async () => {
      await page.waitForTimeout(700);
      const box = await page.evaluate(() => { const r = [...document.querySelectorAll('.viewer canvas, #viewer canvas')].map((c) => c.getBoundingClientRect()).find((x) => x.width > 100); return r && { x: r.x, y: r.y, width: r.width, height: r.height }; });
      const png = (await page.screenshot({ clip: box })).toString('base64');
      return page.evaluate(async (b) => {
        const im = new Image(); im.src = `data:image/png;base64,${b}`; await im.decode();
        const c = document.createElement('canvas'); c.width = im.width; c.height = im.height;
        const g = c.getContext('2d'); g.drawImage(im, 0, 0);
        return [1, 3, 5].map((k) => { const [r, gr] = g.getImageData(im.width * k / 6, im.height / 2, 1, 1).data; return r > 200 && gr > 200 ? 'none' : r > 200 ? 'red' : 'green'; }).join(' ');
      }, png);
    };
    const printed = async () => {
      await page.evaluate(() => { window.__out = null; window.__printSink = (b) => { window.__out = b; }; });
      await page.click('#btnPrint');
      await page.waitForSelector('#printDlg[open]');
      await page.selectOption('#prScale', 'fit');
      await page.click('#prGo');
      await page.waitForFunction(() => window.__out);
      // (the sheet on the paper: what shows of it, from the colors anywhere on the page)
      return page.evaluate(async () => {
        const { pdfjsLib } = window.pdfjsLib ? window : { pdfjsLib: await import('/vendor/pdf.min.mjs') };
        const p = await (await pdfjsLib.getDocument({ data: window.__out.slice() }).promise).getPage(1);
        const vp = p.getViewport({ scale: 0.5 });
        const c = document.createElement('canvas'); c.width = vp.width; c.height = vp.height;
        const g = c.getContext('2d', { willReadFrequently: true });
        await p.render({ canvasContext: g, viewport: vp }).promise;
        const d = g.getImageData(0, 0, c.width, c.height).data;
        const n = { red: 0, green: 0 };
        for (let i = 0; i < d.length; i += 4) if (d[i] > 200 && d[i + 1] < 60) n.red++; else if (d[i] < 60 && d[i + 1] > 150) n.green++;
        return `${n.green > 100 ? 'green' : 'no green'}, ${n.red > 100 ? 'red' : 'no red'}`;
      });
    };
    const save = async () => { await page.click('#btnSave'); await page.waitForTimeout(1500); return inPdf(fs.readFileSync(file)); };
    const eye = (name) => page.click(`#lyList li[data-layer="${name}"] [data-act="eye"]`);
    const same = 'green none green';

    await open();
    check(await page.evaluate(() => [...document.querySelectorAll('#lyList li[data-layer]')].map((l) => `${l.dataset.layer}${l.classList.contains('off') ? ' off' : ''}`).join(', ')), 'Utilities, Notes', 'the panel has one line for the name, on');
    check(await onScreen(), same, 'opened: the hidden one stays hidden');
    check(await printed(), 'green, no red', 'printed: the hidden one doesn\'t print');

    await eye('Notes');
    check(await onScreen(), 'green none none', 'another layer switched off');
    check(await save(), 'green none none', 'and saved');
    await open();
    check(await onScreen(), 'green none none', 'opened again');
    await eye('Notes');
    check(await onScreen(), same, 'and on again');

    await eye('Utilities');
    check(await onScreen(), 'none none green', 'the name switched off: both');
    await eye('Utilities');
    check(await onScreen(), 'green red green', 'and on: both');
    check(await printed(), 'green, red', 'printed as switched');
    await page.click('#lyReset');
    check(await onScreen(), 'green none none', 'back to how the PDF has them'); // (Notes was saved off)
    await eye('Utilities'); await eye('Utilities');
    check(await save(), 'green red none', 'saved after switching: both on');
    fs.writeFileSync(file, pdf);
    await open();
    check(await onScreen(), same, 'the PDF as it was, opened after that');
  } catch (e) { check(e.message, '', 'the check ran'); } finally {
    await browser.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
  console.log(failed ? `${failed} failed` : 'All passed');
  process.exit(failed ? 1 : 0);
})();
