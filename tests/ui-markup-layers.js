// UI check: another app's markups on two layers of one name (one on, one off), on a rule about both, and on
// a layer of another name. Opening the PDF makes them PlanMark's, and each stays on its own layer: on screen,
// switched in the Layers panel, in print, a Snapshot, a copied page, a merge, a paste, a save, after Undo and
// opened again.
// Run with serve.py running: node tests/ui-markup-layers.js
const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');

const BASE = `http://127.0.0.1:${process.env.PORT || 8765}`;
// Four filled squares, left to right: green (Utilities, on), red (Utilities, off), red (both must be on), green (Notes).
const square = (i, oc, rgb) => [`<</Type/Annot/Subtype/Square/F 4/Rect[${i * 100 + 10} 10 ${i * 100 + 90} 190]/C[${rgb}]/IC[${rgb}]/BS<</W 2>>/NM(MARK${i}ABCDEFGH)/T(A)/Contents(m${i})/OC ${oc}/AP<</N ${20 + i} 0 R>>>>`,
  (() => { const s = `${rgb} rg ${rgb} RG 2 w ${i * 100 + 11} 11 78 178 re B`; return `<</Type/XObject/Subtype/Form/BBox[${i * 100 + 10} 10 ${i * 100 + 90} 190]/Length ${s.length}>>\nstream\n${s}\nendstream`; })()];
const marks = [square(0, '4 0 R', '0 0.8 0'), square(1, '5 0 R', '1 0 0'), square(2, '8 0 R', '1 0 0'), square(3, '7 0 R', '0 0.8 0')];
const ops = '/OC /A BDC 0 0 1 rg 0 0 5 5 re f EMC /OC /B BDC 0 0 1 rg 6 0 5 5 re f EMC';
const objs = { 1: '<</Type/Catalog/Pages 2 0 R/OCProperties<</OCGs[4 0 R 5 0 R 7 0 R]/D<</Order[4 0 R 5 0 R 7 0 R]/OFF[5 0 R]>>>>>>', 2: '<</Type/Pages/Count 1/Kids[3 0 R]>>',
  3: '<</Type/Page/Parent 2 0 R/MediaBox[0 0 400 200]/Resources<</Properties<</A 4 0 R/B 5 0 R>>>>/Contents 6 0 R/Annots[10 0 R 11 0 R 12 0 R 13 0 R]>>',
  4: '<</Type/OCG/Name(Utilities)>>', 5: '<</Type/OCG/Name(Utilities)>>', 6: `<</Length ${ops.length}>>\nstream\n${ops}\nendstream`, 7: '<</Type/OCG/Name(Notes)>>',
  8: '<</Type/OCMD/OCGs[4 0 R 5 0 R]/P/AllOn>>' };
marks.forEach(([a, f], i) => { objs[10 + i] = a; objs[20 + i] = f; });
let pdf = '%PDF-1.7\n';
const at = {};
for (const [n, x] of Object.entries(objs)) { at[n] = pdf.length; pdf += `${n} 0 obj\n${x}\nendobj\n`; }
pdf = Buffer.from(`${pdf}xref\n0 24\n${Array.from({ length: 24 }, (_, n) => (at[n] ? `${String(at[n]).padStart(10, '0')} 00000 n \n` : '0000000000 65535 f \n')).join('')}trailer<</Size 24/Root 1 0 R>>\nstartxref\n${pdf.length}\n%%EOF\n`, 'latin1');

(async () => {
  let failed = 0;
  const check = (got, want, what) => { const ok = got === want; console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}${ok ? '' : `: ${got}, not ${want}`}`); if (!ok) failed++; };
  const dir = fs.mkdtempSync(path.join(__dirname, '.tmp-markup-layers-'));
  const file = path.join(dir, 'markups.pdf');
  const browser = await chromium.launch();
  try {
    const page = await (await browser.newContext({ viewport: { width: 1400, height: 900 } })).newPage();
    page.setDefaultTimeout(15000);
    page.on('pageerror', (e) => check(e.message, '', 'no page error'));
    const said = [];
    page.on('dialog', (d) => { said.push(d.message()); d.accept(); });
    fs.writeFileSync(file, pdf);
    const open = async (n = 4) => {
      await page.goto(`${BASE}/index.html`);
      await page.waitForTimeout(800);
      if (await page.$('#recoverDlg[open]')) await page.click('#recoverDlg button[value="later"]');
      await page.evaluate(([b, f]) => window.planmark.openBytes(new Uint8Array(b), 'markups.pdf', { path: f }), [[...fs.readFileSync(file)], file]);
      await page.waitForFunction((k) => window.planmark.state.items.length === k, n);
      await page.waitForTimeout(1000);
      await page.click('[data-ltab="layers"]');
    };
    // Which squares a picture shows, from the color in the middle of each quarter ('-' for none).
    await page.addInitScript(`window.__look = (im, x0, y0, w, h) => { const c = document.createElement('canvas'); c.width = im.width; c.height = im.height; const g = c.getContext('2d', { willReadFrequently: true }); g.drawImage(im, 0, 0);
      return [0, 1, 2, 3].map((k) => { const [r, gr, b] = g.getImageData(x0 + w * (k + 0.5) / 4, y0 + h / 2, 1, 1).data; return r > 200 && gr < 90 ? 'red' : gr > 150 && r < 90 && b < 90 ? 'green' : '-'; }).join(' '); }`);
    const inPdf = (bytes, n = 1) => page.evaluate(async ([b, k]) => {
      const pdfjs = window.pdfjsLib || await import('/vendor/pdf.min.mjs');
      const p = await (await pdfjs.getDocument({ data: new Uint8Array(b) }).promise).getPage(k);
      const vp = p.getViewport({ scale: 1 });
      const c = document.createElement('canvas'); c.width = vp.width; c.height = vp.height;
      await p.render({ canvasContext: c.getContext('2d'), viewport: vp }).promise;
      return window.__look(c, 0, 0, vp.width, vp.height);
    }, [[...bytes], n]);
    const shot = async (n = 0) => {
      await page.waitForTimeout(700);
      const box = await page.locator('.page').nth(n).boundingBox();
      if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT });
      const png = (await page.screenshot({ clip: box })).toString('base64');
      return page.evaluate(async (b) => { const im = new Image(); im.src = `data:image/png;base64,${b}`; await im.decode(); return window.__look(im, 0, 0, im.width, im.height); }, png);
    };
    const printed = async () => {
      await page.evaluate(() => { window.__out = null; window.__printSink = (b) => { window.__out = b; }; });
      await page.click('#btnPrint');
      await page.waitForSelector('#printDlg[open]');
      await page.selectOption('#prScale', 'fit');
      await page.click('#prGo');
      await page.waitForFunction(() => window.__out);
      return page.evaluate(async () => { // (how many squares of each color are on the paper)
        const pdfjs = window.pdfjsLib || await import('/vendor/pdf.min.mjs');
        const p = await (await pdfjs.getDocument({ data: window.__out.slice() }).promise).getPage(1);
        const vp = p.getViewport({ scale: 1 });
        const c = document.createElement('canvas'); c.width = vp.width; c.height = vp.height;
        const g = c.getContext('2d', { willReadFrequently: true });
        await p.render({ canvasContext: g, viewport: vp }).promise;
        const d = g.getImageData(0, 0, c.width, c.height).data;
        const n = { red: 0, green: 0 };
        for (let i = 0; i < d.length; i += 4) if (d[i] > 200 && d[i + 1] < 60) n.red++; else if (d[i] < 60 && d[i + 1] > 150) n.green++;
        const one = Math.max(n.green, n.red) / (n.green >= n.red ? 2 : Math.round(n.red / (n.green / 2 || n.red)));
        return `${Math.round(n.green / one)} green, ${Math.round(n.red / one)} red`;
      });
    };
    // Each markup's own layer in the file, by the drawn square it goes with: A is the one that's on, B the one that's off.
    const layersIn = (bytes) => page.evaluate(async (b) => {
      const { PDFDocument, PDFName } = await import('/vendor/pdf-lib.esm.min.js');
      const N = (k) => PDFName.of(k);
      const d = await PDFDocument.load(new Uint8Array(b));
      return d.getPages().map((p) => {
        const props = p.node.Resources().lookup(N('Properties'));
        const names = new Map(props.entries().map(([k, r]) => [String(r), String(k).slice(1)]));
        const say = (r) => names.get(String(r)) || (String(d.context.lookup(r)?.get(N('Type'))) === '/OCMD' ? `rule ${d.context.lookup(r).lookup(N('OCGs')).asArray().map(say).join('+')}` : d.context.lookup(r)?.lookup(N('Name'))?.decodeText() || 'none');
        return p.node.lookup(N('Annots')).asArray().map((r) => d.context.lookup(r)).filter((a) => String(a.get(N('Subtype'))) === '/Square').sort((x, y) => x.lookup(N('Rect')).lookup(0).asNumber() - y.lookup(N('Rect')).lookup(0).asNumber()).map((a) => say(a.get(N('OC')))).join(', ');
      }).join(' | ');
    }, [...bytes]);
    const save = async () => { await page.click('#btnSave'); await page.waitForTimeout(1500); return fs.readFileSync(file); };
    const eye = (name) => page.click(`#lyList li[data-layer="${name}"] [data-act="eye"]`);
    const same = 'green - - green';
    const own = 'A, B, rule A+B, Notes';

    await open();
    check(await inPdf(pdf), same, 'the PDF as another app shows it');
    check(await page.evaluate(() => [...document.querySelectorAll('#lyList li[data-layer]')].map((l) => l.dataset.layer).join(', ')), 'Utilities, Notes', 'the panel has one line for the name');
    check(await shot(), same, 'opened: markups on hidden layers stay hidden');
    check(await printed(), '2 green, 0 red', 'and don\'t print');

    await eye('Utilities');
    check(await shot(), '- - - green', 'the name switched off: all on it');
    await eye('Utilities');
    check(await shot(), 'green red red green', 'and on: all, the rule\'s too');
    check(await printed(), '2 green, 2 red', 'printed as switched');
    await page.click('#lyReset');
    check(await shot(), same, 'back to how the PDF has them');

    // An edit, undone and done again.
    const first = await page.evaluate(() => window.planmark.state.items.find((i) => i.comment === 'm1').id);
    await page.evaluate((id) => window.planmark.editItemForTest(id, { comment: 'm1 changed' }), first);
    await page.keyboard.press('Control+z'); await page.waitForTimeout(400);
    await page.keyboard.press('Control+Shift+z'); await page.waitForTimeout(400);
    check(await shot(), same, 'edited, undone and done again');
    let bytes = await save();
    check(await layersIn(bytes), own, 'saved: each on its own layer');
    check(await inPdf(bytes), same, 'and another app shows the same');
    check(String(/PMLayer/.test(bytes.toString('latin1'))), 'false', 'nothing of PlanMark\'s own about it in the file');

    await open();
    check(await shot(), same, 'opened again');
    // Its page copied (numbered anew in the PDF), and saved.
    await page.click('[data-ltab="pages"]');
    await page.waitForTimeout(500);
    await page.locator('#thumbs .thumb, .thumb').first().click();
    await page.keyboard.press('Control+d');
    await page.waitForFunction(() => window.planmark.state.pages.length === 2);
    await page.waitForTimeout(1000);
    check(await shot(1), same, 'a copy of the page');
    bytes = await save();
    check(await inPdf(bytes, 2), same, 'and saved');
    const [p1, p2] = (await layersIn(bytes)).split(' | ');
    check(`${p1} / ${p2}`, `${own} / ${own}`, 'each on its own layer on both pages');

    // Put on another layer by hand: it goes there.
    fs.writeFileSync(file, pdf);
    await open();
    await page.evaluate(() => { const S = window.planmark.state; const id = S.items.find((i) => i.comment === 'm1').id; window.planmark.editItemForTest(id, { layer: 'Notes' }); });
    check(await shot(), 'green red - green', 'one put on another layer shows with it');
    check(await layersIn(await save()), 'A, Notes, rule A+B, Notes', 'and is saved on it');
    // Merged from another copy into one without them, and from one where another app put a markup on the other
    // layer of the same name.
    fs.writeFileSync(file, pdf);
    await open();
    const theirs = path.join(dir, 'theirs.pdf');
    const first4 = await save();
    fs.writeFileSync(theirs, first4);
    const merge = async () => {
      said.length = 0;
      await page.evaluate((f) => { window.__devPick = async () => [f]; window.planmarkHost.command('mergeMarkups'); }, theirs);
      for (let i = 0; i < 60 && !said.length; i++) await page.waitForTimeout(250);
      await page.waitForTimeout(800);
      return (said[0] || '').split('\n')[0];
    };
    check(await merge(), 'Nothing new to merge: the 4 PlanMark markups in the other copy are already here.', 'merged: nothing new');
    await page.evaluate(() => { const S = window.planmark.state; for (const it of [...S.items]) window.planmark.deleteItemForTest(it.id); });
    await save();
    await open(0);
    check(await merge(), 'Added 4 markups (A: 4).', 'merged into a copy without them');
    check(await shot(), same, 'the hidden ones stay hidden');
    await page.keyboard.press('Control+z'); await page.waitForTimeout(1200);
    check(String(await page.evaluate(() => window.planmark.state.items.length)), '0', 'undone');
    await page.keyboard.press('Control+Shift+z'); await page.waitForTimeout(1200);
    check(await shot(), same, 'and done again');
    check(await layersIn(await save()), own, 'and saved, each on its own layer');
    fs.writeFileSync(theirs, Buffer.from(await page.evaluate(async (b) => {
      const { PDFDocument, PDFName } = await import('/vendor/pdf-lib.esm.min.js');
      const N = (k) => PDFName.of(k);
      const d = await PDFDocument.load(new Uint8Array(b));
      const list = d.getPages()[0].node.lookup(N('Annots')).asArray().map((r) => d.context.lookup(r)).filter((a) => String(a.get(N('Subtype'))) === '/Square');
      const at = (t) => list.find((a) => a.lookup(N('Contents')).decodeText() === t);
      at('m0').set(N('OC'), at('m1').get(N('OC')));
      return [...await d.save()];
    }, [...first4])));
    check(await merge(), 'Added 0 markups.', 'merged after one was put on the other layer of that name');
    check(await shot(), '- - - green', 'it\'s on that one now');
    check(await layersIn(await save()), 'B, B, rule A+B, Notes', 'and saved on it');

    // One drawn here on that name and saved, then moved to the hidden one of that name in another app: a merge
    // takes the move, though PlanMark (still open) knows it by its layer's name alone.
    fs.writeFileSync(file, pdf);
    await open();
    await page.evaluate(() => { for (const it of [...window.planmark.state.items]) if (it.comment !== 'm3') window.planmark.deleteItemForTest(it.id); });
    await page.evaluate(() => { const { page: p, layer, layerKey, id, ...x } = window.planmark.state.items[0]; window.planmark.addItemForTest({ ...x, id: 'drawnhere1', page: 0, rect: [10, 10, 90, 190], comment: 'mine', layer: 'Utilities', created: '2026-01-01T00:00:00.000Z', modified: '2026-01-01T00:00:00.000Z' }); });
    const drawn = await save();
    check(await layersIn(drawn), 'A, Notes', 'one drawn here is saved on the one that shows');
    fs.writeFileSync(theirs, Buffer.from(await page.evaluate(async (b) => {
      const { PDFDocument, PDFName } = await import('/vendor/pdf-lib.esm.min.js');
      const N = (k) => PDFName.of(k);
      const d = await PDFDocument.load(new Uint8Array(b));
      const a = d.getPages()[0].node.lookup(N('Annots')).asArray().map((r) => d.context.lookup(r)).find((x) => x.lookup(N('Contents'))?.decodeText() === 'mine');
      a.set(N('OC'), d.catalog.lookup(N('OCProperties')).lookup(N('OCGs')).get(1));
      return [...await d.save()];
    }, [...drawn])));
    check(await merge(), 'Added 0 markups.', 'merged after another app moved it to the hidden one');
    check(await shot(), '- - - green', 'it\'s hidden now');
    check(await layersIn(await save()), 'B, Notes', 'and saved on that one');

    // One on a rule, copied and pasted while new markups go on a layer.
    fs.writeFileSync(file, pdf);
    await open();
    await eye('Utilities'); await eye('Utilities');
    await page.selectOption('#lyActive', 'Notes');
    await page.waitForTimeout(400);
    const b0 = await page.locator('.page').first().boundingBox();
    await page.mouse.click(b0.x + b0.width * 0.625, b0.y + b0.height / 2);
    await page.keyboard.press('Control+c');
    await page.keyboard.press('Control+v');
    await page.waitForFunction(() => window.planmark.state.items.length === 5);
    check(await page.evaluate(() => { const [a, b] = [2, 4].map((i) => window.planmark.state.items[i]); return `${b.layer || 'no name'}, ${b.layerKey === a.layerKey && !!b.layerKey}`; }), 'no name, true', 'a copy of one on a rule stays on the rule');
    check(String((await layersIn(await save())).split('rule A+B').length - 1), '2', 'and is saved so');

    // A Snapshot of the whole page, pasted, with the markups themselves taken away.
    fs.writeFileSync(file, pdf);
    await open();
    await page.evaluate(() => document.activeElement?.blur());
    await page.keyboard.press('g');
    const box = await page.locator('.page').first().boundingBox();
    await page.mouse.move(box.x + 2, box.y + 2); await page.mouse.down();
    await page.mouse.move(box.x + box.width - 2, box.y + box.height - 2, { steps: 6 }); await page.mouse.up();
    await page.waitForFunction(() => /Snapshot copied/.test(document.querySelector('#hint').textContent));
    await page.waitForTimeout(1500);
    await page.keyboard.press('Escape');
    await page.keyboard.press('Control+v');
    await page.waitForFunction(() => window.planmark.state.items.length === 5);
    await page.keyboard.press('Escape');
    await page.evaluate(() => { const S = window.planmark.state; for (const it of S.items.slice(0, 4)) window.planmark.deleteItemForTest(it.id); });
    check(await shot(), same, 'a Snapshot has only what showed');
  } catch (e) { check(e.message, '', 'the check ran'); } finally {
    await browser.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
  console.log(failed ? `${failed} failed` : 'All passed');
  process.exit(failed ? 1 : 0);
})();
