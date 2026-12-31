// UI check: sheets print at their real size, also from a PDF whose units aren't points (/UserUnit): the Print
// window (all pages, some of them, the part in view) and Print set. Measured in the PDF handed to the printer.
// Run with serve.py running: node tests/ui-print-size.js [folder to keep the printed PDFs in, to measure them]
const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');

// Pages of 7.5 × 9.5 inches as they show, with a magenta box of 2 × 1 inch in the middle and red outside the
// crop box: [unit (points), turn, crop offset (points)].
const PAGES = [[1, 0, 0], [2, 0, 0], [2, 90, 36], [0.5, 270, 36], [1.5, 180, 36]];
function sheets(list) {
  const o = ['<</Type/Catalog/Pages 2 0 R>>', `<</Type/Pages/Count ${list.length}/Kids[${list.map((_, i) => `${3 + 2 * i} 0 R`).join(' ')}]>>`];
  list.forEach(([u, turn, off], i) => {
    const [w, h] = turn % 180 ? [684, 540] : [540, 684]; // (before it's turned)
    const [bw, bh] = turn % 180 ? [72, 144] : [144, 72];
    const v = (...n) => n.map((x) => +(x / u).toFixed(4)).join(' ');
    const draw = `${off ? `1 0 0 rg 0 0 ${v(off - 6, h)} re f ` : ''}1 0 1 rg ${v(off + (w - bw) / 2, off + (h - bh) / 2, bw, bh)} re f`;
    o.push(`<</Type/Page/Parent 2 0 R/MediaBox[0 0 ${v(w + 2 * off, h + 2 * off)}]/CropBox[${v(off, off, off + w, off + h)}]/Rotate ${turn}${u === 1 ? '' : `/UserUnit ${u}`}/Resources<<>>/Contents ${4 + 2 * i} 0 R>>`);
    o.push(`<</Length ${draw.length}>>stream\n${draw}\nendstream`);
  });
  let b = '%PDF-1.6\n';
  const at = o.map((x, i) => { const p = b.length; b += `${i + 1} 0 obj\n${x}\nendobj\n`; return p; });
  return `${b}xref\n0 ${o.length + 1}\n0000000000 65535 f \n${at.map((v) => `${String(v).padStart(10, '0')} 00000 n \n`).join('')}trailer<</Size ${o.length + 1}/Root 1 0 R>>\nstartxref\n${at.at(-1) + o.at(-1).length}\n%%EOF`;
}

(async () => {
  let failed = 0;
  const check = (ok, what, got) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}${ok ? '' : `: ${JSON.stringify(got)}`}`); if (!ok) failed++; };
  const dir = fs.mkdtempSync(path.join(__dirname, '.tmp-print-size-'));
  const browser = await chromium.launch();
  try {
    const file = path.join(dir, 'sheets.pdf');
    fs.writeFileSync(file, sheets(PAGES), 'latin1');
    const page = await (await browser.newContext({ viewport: { width: 1400, height: 900 } })).newPage();
    page.setDefaultTimeout(15000);
    page.on('pageerror', (e) => check(false, 'no page error', e.message));
    page.on('dialog', (d) => { check(false, 'nothing to ask', d.message()); d.dismiss(); });
    const start = async () => {
      await page.waitForTimeout(800);
      if (await page.$('#recoverDlg[open]')) await page.click('#recoverDlg button[value="later"]');
      await page.evaluate(() => { window.__printSink = (b, scaling) => { window.__out = b; window.__scaling = scaling; }; });
    };
    const printed = async (name) => {
      await page.waitForFunction(() => window.__out);
      const bytes = await page.evaluate(() => { const b = [...window.__out]; window.__out = null; return b; });
      if (process.argv[2]) fs.writeFileSync(path.join(process.argv[2], `${name}.pdf`), Buffer.from(bytes));
      // Each page: its size and the magenta box's, in points without any unit, and whether red shows.
      return page.evaluate(async (b) => {
        const pdf = await (await import('/vendor/pdf.min.mjs')).getDocument({ data: new Uint8Array(b) }).promise;
        const all = [];
        for (let n = 1; n <= pdf.numPages; n++) {
          const p = await pdf.getPage(n);
          const vp = p.getViewport({ scale: 1 / p.userUnit });
          const c = document.createElement('canvas'); c.width = Math.round(vp.width); c.height = Math.round(vp.height);
          const g = c.getContext('2d', { willReadFrequently: true });
          await p.render({ canvasContext: g, viewport: vp }).promise;
          const px = g.getImageData(0, 0, c.width, c.height).data;
          let [x0, y0, x1, y1, red] = [1e9, 1e9, -1, -1, false];
          for (let i = 0; i < px.length; i += 4) {
            if (px[i] < 200 || px[i + 1] > 55) continue;
            if (px[i + 2] < 55) { red = true; continue; }
            if (px[i + 2] < 200) continue;
            const x = (i / 4) % c.width; const y = Math.floor(i / 4 / c.width);
            x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y);
          }
          all.push({ page: [c.width, c.height], box: [x1 - x0 + 1, y1 - y0 + 1], red });
        }
        return all;
      }, bytes);
    };
    const right = (got, n, size, s) => got.length === n && got.every((p) => p.page.join() === size.join() && Math.abs(p.box[0] - 144 * s) <= 2 && Math.abs(p.box[1] - 72 * s) <= 2 && !p.red);

    await page.goto('http://127.0.0.1:8765/index.html');
    await start();
    await page.evaluate((b) => window.planmark.openBytes(new Uint8Array(b), 'sheets.pdf'), [...fs.readFileSync(file)]);
    await page.waitForSelector('.page canvas');
    const print = async (name, { scale, percent, pages = 'all', range } = {}) => {
      await page.click('#btnPrint');
      await page.waitForSelector('#printDlg[open]');
      await page.selectOption('#prScale', scale);
      if (percent) await page.fill('#prPercent', String(percent));
      if (range) await page.fill('#prRange', range); else await page.check(`input[name=prPages][value=${pages}]`);
      await page.click('#prGo');
      return printed(name);
    };
    const letter = [612, 792];
    let got = await print('actual', { scale: 'actual' });
    check(right(got, 5, letter, 1), 'Print, Actual size: the box is 2 × 1 inch on every sheet', got);
    got = await print('shrink', { scale: 'shrink' });
    check(right(got, 5, letter, 1), 'Print, Shrink: the same, as the sheets fit', got);
    got = await print('fit', { scale: 'fit' });
    check(right(got, 5, letter, Math.min((612 - 36) / 540, (792 - 36) / 684)), 'Print, Fit to paper: as much bigger as the sheet', got);
    got = await print('half', { scale: 'custom', percent: 50 });
    check(right(got, 5, letter, 0.5), 'Print, 50%: half as big', got);
    got = await print('range', { scale: 'actual', range: '2, 4-5' });
    check(right(got, 3, letter, 1), 'Print, some of the pages', got);
    await page.evaluate(() => document.querySelectorAll('.page')[1].scrollIntoView({ block: 'center' }));
    await page.waitForTimeout(400);
    got = await print('view', { scale: 'actual', pages: 'view' });
    check(got.length === 1 && Math.abs(got[0].box[0] - 144) <= 2 && Math.abs(got[0].box[1] - 72) <= 2, 'Print, the part in view of a sheet with units of its own', got);

    const set = path.join(dir, 'units.planmarkset');
    fs.writeFileSync(set, JSON.stringify({ planmarkSet: 1, name: 'units', sheets: PAGES.map((_, i) => ({ id: `s${i}`, number: `C-${i + 1}`, title: '', versions: [{ id: `v${i}`, file: 'sheets.pdf', page: i, rev: '0' }] })) }));
    await page.evaluate((f) => { localStorage.setItem('planmark.recentSets', JSON.stringify([f])); }, set);
    await page.reload();
    await start();
    if (!await page.isVisible('#dsRecent')) await page.click('[data-ltab="sets"]');
    await page.click('#dsRecent li[data-path] .rcn');
    await page.waitForSelector('#dsList li.sheet');
    for (const size of ['actual', 'shrink', 'fit']) {
      await page.click('#dsMore');
      await page.getByRole('button', { name: 'Print set' }).hover();
      await page.getByText('Print latest revisions…', { exact: true }).click();
      await page.waitForSelector('#setPdfDlg[open]');
      await page.selectOption('#spSize', size);
      await page.click('#spGo');
      got = await printed(`set-${size}`);
      check(right(got, 5, [540, 684], 1) && await page.evaluate(() => window.__scaling) === size, `Print set, ${size}: every sheet is handed over at its real size, in points`, got);
    }
    check(fs.readFileSync(file, 'latin1') === sheets(PAGES), 'the sheets\' own file isn\'t touched', 'it is');
  } catch (e) { check(false, 'the check ran', e.message); } finally {
    await browser.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
  console.log(failed ? `${failed} failed` : 'All passed');
  process.exit(failed ? 1 : 0);
})();
