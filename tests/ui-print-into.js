// UI check: Print into an existing PDF (Print… › Margins and more › Or send to). Pages are never added to a
// signed PDF, replacing one's pages says that the signature goes, and nothing is written over a file that
// changed after it was looked at. A layer that's off stays off in the PDF printed into.
// Run with serve.py running: node tests/ui-print-into.js
const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');

const pdf = (o) => { // objects 1…n; 1 is the catalog
  let b = '%PDF-1.7\n';
  const at = o.map((x, i) => { const p = b.length; b += `${i + 1} 0 obj\n${x}\nendobj\n`; return p; });
  return Buffer.from(`${b}xref\n0 ${o.length + 1}\n0000000000 65535 f \n${at.map((v) => `${String(v).padStart(10, '0')} 00000 n \n`).join('')}trailer<</Size ${o.length + 1}/Root 1 0 R>>\nstartxref\n${b.length}\n%%EOF\n`, 'latin1');
};
const sheet = (extra = '', objs = [], cat = '') => pdf([`<</Type/Catalog/Pages 2 0 R${cat}>>`, '<</Type/Pages/Count 1/Kids[3 0 R]>>', `<</Type/Page/Parent 2 0 R/MediaBox[0 0 300 200]${extra}>>`, ...objs]);
const plain = sheet('/Resources<<>>');
// (made up: a signature field with a value, which is what matters here, not whether it checks out)
const signed = sheet('/Resources<<>>/Annots[4 0 R]', ['<</Type/Annot/Subtype/Widget/FT/Sig/T(Signature)/F 132/Rect[0 0 0 0]/V 5 0 R>>', '<</Type/Sig/Filter/Adobe.PPKLite/SubFilter/adbe.pkcs7.detached/ByteRange[0 10 20 10]/Contents<00>>>'], '/AcroForm<</Fields[4 0 R]/SigFlags 3>>');
// A green square on a layer that's on, a red one on a layer that's off.
const ops = '/OC /A BDC 0 0.8 0 rg 0 0 100 200 re f EMC /OC /B BDC 1 0 0 rg 100 0 100 200 re f EMC';
const layered = sheet('/Resources<</Properties<</A 4 0 R/B 5 0 R>>>>/Contents 6 0 R', ['<</Type/OCG/Name(Water)>>', '<</Type/OCG/Name(Sewer)>>', `<</Length ${ops.length}>>\nstream\n${ops}\nendstream`], '/OCProperties<</OCGs[4 0 R 5 0 R]/D<</Order[4 0 R 5 0 R]/OFF[5 0 R]>>>>');

(async () => {
  let failed = 0;
  const check = (ok, what, got) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}${ok ? '' : `: ${got}`}`); if (!ok) failed++; };
  const dir = fs.mkdtempSync(path.join(__dirname, '.tmp-print-into-'));
  const browser = await chromium.launch();
  try {
    const page = await (await browser.newContext({ viewport: { width: 1400, height: 900 } })).newPage();
    page.setDefaultTimeout(15000);
    page.on('pageerror', (e) => check(false, 'no page error', e.message));
    const said = [];
    let onAsk = null; // what happens while a question is up: returns the answer
    page.on('dialog', (d) => { said.push(d.message()); return d.type() === 'confirm' && onAsk && !onAsk() ? d.dismiss() : d.accept(); });
    let unreachable = false;
    await page.route('**/__host', (r) => (unreachable && r.request().postDataJSON()?.cmd === 'fileInfo' ? r.fulfill({ json: { result: null } }) : r.continue()));
    await page.goto('http://127.0.0.1:8765/index.html');
    await page.waitForTimeout(800);
    if (await page.$('#recoverDlg[open]')) await page.click('#recoverDlg button[value="later"]');
    await page.evaluate((b) => window.planmark.openBytes(new Uint8Array(b), 'layers.pdf'), [...layered]);
    await page.waitForFunction(() => document.querySelectorAll('#lyList li[data-layer]').length === 2, null, { polling: 100 }).catch(() => {});

    const into = async (name, bytes, how) => {
      const file = path.join(dir, name);
      if (bytes) fs.writeFileSync(file, bytes);
      const before = { bytes: fs.readFileSync(file), mtime: fs.statSync(file).mtimeMs };
      said.length = 0;
      await page.evaluate((f) => { window.__devPick = () => [f]; }, file);
      await page.click('#btnPrint');
      await page.waitForSelector('#printDlg[open]');
      await page.evaluate(() => { document.querySelector('#prMore').open = true; });
      await page.selectOption('#prDest', how);
      await page.click('#prGo');
      const end = Date.now() + 10000;
      while (Date.now() < end && !(said.length && await page.evaluate(() => document.querySelector('#busy').hidden))) await page.waitForTimeout(100);
      await page.waitForTimeout(300);
      const now = fs.readFileSync(file);
      return { same: now.equals(before.bytes) && fs.statSync(file).mtimeMs === before.mtime, now, before: before.bytes };
    };
    // Each page's colors at the green and the red square.
    const shows = (bytes) => page.evaluate(async (b) => {
      const { pdfjsLib } = window.pdfjsLib ? window : { pdfjsLib: await import('/vendor/pdf.min.mjs') };
      const d = await pdfjsLib.getDocument({ data: new Uint8Array(b) }).promise;
      const out = [];
      for (let n = 1; n <= d.numPages; n++) {
        const p = await d.getPage(n);
        const vp = p.getViewport({ scale: 1 });
        const c = document.createElement('canvas'); c.width = vp.width; c.height = vp.height;
        const g = c.getContext('2d', { willReadFrequently: true });
        await p.render({ canvasContext: g, viewport: vp }).promise;
        out.push([50, 150].map((x) => { const [r, gr] = g.getImageData(x, 100, 1, 1).data; return r > 200 && gr > 200 ? 'none' : r > 200 ? 'red' : 'green'; }).join(' '));
      }
      return out.join(' | ');
    }, [...bytes]);

    let r;
    for (const how of ['end', 'start']) {
      r = await into(`signed-${how}.pdf`, signed, how);
      check(r.same && said.length === 1 && /digitally signed/.test(said[0]) && /new PDF file/.test(said[0]), `signed, add to the ${how}: refused, the file untouched`, said);
      r = await into(`plain-${how}.pdf`, plain, how);
      const got = await shows(r.now);
      check(got === (how === 'end' ? 'none none | green none' : 'green none | none none'), `not signed, add to the ${how}: the pages go in, the hidden layer stays hidden`, `${got} ${said}`);
    }

    onAsk = () => false;
    r = await into('replace.pdf', signed, 'replace');
    check(r.same && said.length === 1 && /digitally signed/.test(said[0]) && /removes the signature/.test(said[0]), 'signed, replace: says the signature goes; Cancel leaves the file untouched', said);
    r = await into('replace-plain.pdf', plain, 'replace');
    check(r.same && !/signed/.test(said[0]), 'not signed, replace: no word about signatures', said);

    // A coworker saves the file while the question is up: theirs stays.
    onAsk = () => { fs.writeFileSync(path.join(dir, 'busy.pdf'), signed); return true; };
    r = await into('busy.pdf', plain, 'replace');
    check(r.now.equals(signed) && said.length === 2 && /changed on disk/.test(said[1]), 'the file changes before it\'s written: the newer one stays', said);
    onAsk = () => true;
    r = await into('replace.pdf', signed, 'replace');
    check(await shows(r.now) === 'green none' && !r.now.includes('/ByteRange'), 'signed, replace, OK: the printed pages, and no signature left behind', said);

    unreachable = true;
    r = await into('gone.pdf', plain, 'end');
    check(r.same && /couldn't check the file/.test(said[0]), 'the disk can\'t be asked about the file: nothing is written', said);
  } catch (e) { check(false, 'the check ran', e.message); } finally {
    await browser.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
  console.log(failed ? `${failed} failed` : 'All passed');
  process.exit(failed ? 1 : 0);
})();
