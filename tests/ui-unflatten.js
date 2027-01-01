// Unflatten with Bluebeam, clicked through in the real app (main.js isn't covered by tests/index.html):
// a PDF flattened in Bluebeam Revu 21 with "Allow Markup Recovery" (tests/fixtures/bluebeam-melted.pdf,
// 5 markups flattened, a note left as it was) shows its flattened markups as part of the page; Unflatten
// brings all 5 back as editable markups; flattening them again in PlanMark and unflattening once more
// brings them back again, once each. Then the same file with an editable PlanMark markup and a form
// field on it: Unflatten adds the 5 and leaves the markup and the field once each, saved and reopened too.
// Run with `python3 serve.py` going, then: node tests/ui-unflatten.js
// (needs Playwright: NODE_PATH=$(npm root -g) if it's installed globally). Exits 1 on a failure.
const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');

const URL = 'http://127.0.0.1:8765/index.html';
let failed = 0;
const check = (ok, name, info) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${info ? ` (${info})` : ''}`); if (!ok) failed++; };

(async () => {
  const b = await chromium.launch();
  const p = await b.newPage({ viewport: { width: 1400, height: 900 } });
  p.on('pageerror', (e) => { console.log('page error:', e.message); failed++; });
  const alerts = [];
  p.on('dialog', async (d) => { alerts.push(d.message()); await d.accept(); });
  await p.addInitScript(() => localStorage.setItem('planmark.styleBar', JSON.stringify('top')));
  await p.goto(URL);
  await p.setInputFiles('#fileInput', { name: 'bluebeam-melted.pdf', mimeType: 'application/pdf', buffer: fs.readFileSync(path.join(__dirname, 'fixtures', 'bluebeam-melted.pdf')) });
  await p.waitForTimeout(3000);
  const later = p.locator('button[value=later]');
  if (await later.isVisible()) { await later.click(); await p.waitForTimeout(500); }
  const marks = () => p.evaluate(() => document.querySelectorAll('g.item').length);
  const n0 = await marks();
  const unflatten = async () => {
    await p.keyboard.press('Control+Shift+U');
    await p.waitForTimeout(500);
    const open = await p.evaluate(() => document.querySelector('#unflatDlg').open);
    if (!open) return false;
    await p.click('#unflatDlg button[value=ok]');
    await p.waitForTimeout(3500);
    return true;
  };
  check(await unflatten(), 'Unflatten offers the Bluebeam-flattened markups', alerts.at(-1));
  const n1 = await marks();
  check(n1 === n0 + 5, 'all 5 come back as markups', `${n0} -> ${n1}`);
  // Flatten everything again (unflattening allowed), then unflatten once more.
  await p.keyboard.press('Control+Shift+M');
  await p.waitForTimeout(500);
  await p.check('input[name=fScope][value=all]');
  check(await p.isChecked('#flatKeep'), 'unflattening allowed by default');
  await p.click('#flatDlg button[value=ok]');
  await p.waitForTimeout(3500);
  const n2 = await marks();
  check(n2 < n1, 'flattened again', `${n1} -> ${n2}`);
  check(await unflatten(), 'Unflatten offers them again');
  check(await marks() === n1, 'back again, once each', `${await marks()} (expected ${n1})`);

  // The Bluebeam file with an editable PlanMark markup and a form field added (saved by PlanMark).
  const b64 = await p.evaluate(async (src) => {
    const f = await import('/src/fonts.js'); await f.initFonts();
    const m = await import('/src/pdfio.js');
    const bytes = Uint8Array.from(atob(src), (c) => c.charCodeAt(0));
    const out = await m.exportPdf(bytes, [
      { id: 'keep-me', type: 'rect', page: 0, rect: [600, 60, 700, 120], color: '#2f9e44', width: 2 },
      { id: 'fld', type: 'field', ftype: 'text', page: 0, rect: [600, 150, 740, 175], name: 'Notes', color: '#6b7480', fontSize: 0, value: 'Hello' },
    ]);
    let s = ''; for (const x of out) s += String.fromCharCode(x); return btoa(s);
  }, fs.readFileSync(path.join(__dirname, 'fixtures', 'bluebeam-melted.pdf')).toString('base64'));
  await p.setInputFiles('#fileInput', { name: 'with-markup.pdf', mimeType: 'application/pdf', buffer: Buffer.from(b64, 'base64') });
  await p.waitForTimeout(3000);
  // (the markups of the tab in front, as PlanMark's AI connection lists them; the page's drawing also holds other tabs')
  const ids = () => p.evaluate(async () => {
    const r = JSON.parse(await window.planmarkMCP.handle(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'list_markups', arguments: { limit: 500 } } }), '1'));
    const t = JSON.parse(r.result.content.find((c) => c.type === 'text').text);
    return (t.markups || t.items || t).map((m) => m.id);
  });
  const before = await ids();
  check(before.filter((x) => x === 'keep-me').length === 1, 'the PlanMark markup opens once', before.join(','));
  check(await unflatten(), 'Unflatten offers the Bluebeam-flattened markups');
  const after = await ids();
  check(after.length === before.length + 5, '5 added, nothing else', `${before.length} -> ${after.length}`);
  check(after.filter((x) => x === 'keep-me').length === 1, 'the PlanMark markup still once, same id');
  check(before.filter((x) => x === 'fld').length === 1 && after.filter((x) => x === 'fld').length === 1, 'the form field there once, not doubled', `${before.filter((x) => x === 'fld').length} -> ${after.filter((x) => x === 'fld').length}`);
  check(new Set(after).size === after.length, 'every markup once');
  // Saved and opened again: the same markups, each once.
  await p.evaluate(() => { window.__saved = null; window.showSaveFilePicker = async () => ({ name: 'with-markup.pdf', createWritable: async () => { const parts = []; return { write: async (b) => parts.push(b), close: async () => { window.__saved = [...parts[0]]; } }; } }); });
  await p.evaluate(() => window.planmarkHost.command('save'));
  await p.waitForFunction(() => window.__saved, null, { timeout: 30000 }).catch(() => {});
  const saved = await p.evaluate(() => window.__saved);
  check(!!saved?.length, 'saved');
  if (saved?.length) {
    await p.setInputFiles('#fileInput', { name: 'reopened.pdf', mimeType: 'application/pdf', buffer: Buffer.from(saved) });
    await p.waitForTimeout(3500);
    const again = await ids();
    check(again.length === after.length && again.filter((x) => x === 'keep-me').length === 1 && new Set(again).size === again.length, 'reopened: the same markups, each once', `${after.length} -> ${again.length}`);
    check(again.filter((x) => x === 'fld').length === 1, 'reopened: the form field once');
    check([...again].sort().join(',') === [...after].sort().join(','), 'reopened: exactly the same markup ids');
  }
  // A markup on a page copied in another app, both copies flattened in Bluebeam (its way: no record of
  // PlanMark's own): Unflatten brings back both, one sheet at a time too, and they're still two when saved.
  const copied = await p.evaluate(async (src) => {
    const m = await import('/src/pdfio.js');
    const L = await import('/vendor/pdf-lib.esm.min.js');
    const pipe = { id: 'pipe', type: 'rect', page: 0, rect: [600, 60, 700, 120], color: '#2f9e44', width: 2, subject: 'Copied', comment: 'Mine' };
    const blank = await L.PDFDocument.create(); blank.addPage([792, 612]);
    const flat = await m.flattenItems(await m.exportPdf(await blank.save(), []), [pipe], [pipe], { keepData: true });
    const doc = await L.PDFDocument.load(flat);
    for (const k of doc.getPage(0).node.keys()) if (/PMFlat/i.test(String(k))) doc.getPage(0).node.delete(k);
    const [pg] = await doc.copyPages(doc, [0]);
    doc.addPage(pg);
    let s = ''; for (const x of await doc.save()) s += String.fromCharCode(x); return btoa(s);
  });
  const copies = () => p.evaluate(() => window.planmark.state.items.filter((i) => i.subject === 'Copied').map((i) => `${i.page} ${i.id} ${i.comment}`).sort());
  const openIt = async () => { await p.setInputFiles('#fileInput', { name: 'copied.pdf', mimeType: 'application/pdf', buffer: Buffer.from(copied, 'base64') }); await p.waitForTimeout(2500); };
  const unflattenOnly = async (scope) => { await p.keyboard.press('Control+Shift+U'); await p.waitForSelector('#unflatDlg[open]'); await p.check(`input[name=uScope][value=${scope}]`); await p.click('#unflatDlg button[value=ok]'); await p.waitForTimeout(2500); };
  await openIt();
  check((await copies()).length === 0, 'a copied page, flattened in Bluebeam: nothing editable yet');
  await unflattenOnly('all');
  let two = await copies();
  check(two.join() === '0 pipe Mine,1 pipe~copy2 Mine', 'Unflatten all: both copies are back, each with its own id', two.join());
  await openIt();
  await unflattenOnly('page');
  check((await copies()).join() === '0 pipe Mine', 'one sheet: its markup', (await copies()).join());
  await unflattenOnly('all');
  two = await copies();
  check(two.join() === '0 pipe Mine,1 pipe~copy2 Mine', 'then the other: both are there', two.join());
  const again = await p.evaluate(async () => { const m = await import('/src/pdfio.js'); const s = window.planmark.state; return (await m.importPdf(await m.exportPdf(s.baseBytes, s.items), () => '#000')).items.filter((i) => i.subject === 'Copied').map((i) => i.id).sort().join(); });
  check(again === 'pipe,pipe~copy2', 'saved and opened again: still both', again);

  await b.close();
  console.log(failed ? `${failed} failed` : 'all passed');
  process.exit(failed ? 1 : 0);
})();
