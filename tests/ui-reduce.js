// Reduce file size, clicked through in the real app: a black-and-white scan made 1-bit in place, and
// "Save a smaller copy" leaving the open file as it is (with a markup in the copy).
// Run with `python3 serve.py` going, then: node tests/ui-reduce.js [folder for screenshots]. Exits 1 on a failure.
const { chromium } = require('playwright');
const path = require('path');

const URL = 'http://127.0.0.1:8765/index.html';
const PDF = path.join(__dirname, '..', 'samples', 'scanned-sample.pdf');
const shots = process.argv[2];
let failed = 0;
const check = (ok, name, info) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${info ? ` (${info})` : ''}`); if (!ok) failed++; };

(async () => {
  const b = await chromium.launch();
  const p = await b.newPage({ viewport: { width: 1400, height: 900 } });
  p.on('pageerror', (e) => { console.log('page error:', e.message); failed++; });
  await p.addInitScript(() => {
    localStorage.setItem('planmark.styleBar', JSON.stringify('top'));
    window.__alerts = [];
    window.alert = (t) => window.__alerts.push(String(t));
    window.__exported = [];
    window.__exportSink = (bytes, name) => window.__exported.push({ name, size: bytes.length, head: String.fromCharCode(...bytes.slice(0, 5)), bytes: Array.from(bytes) });
  });
  await p.goto(URL);
  await p.setInputFiles('#fileInput', PDF);
  await p.waitForTimeout(3000);
  const later = p.locator('button[value=later]');
  if (await later.isVisible()) { await later.click(); await p.waitForTimeout(500); }
  await p.evaluate(() => document.activeElement?.blur());

  // A rectangle markup, so the copy has something to carry.
  const box = await p.locator('#viewer').boundingBox();
  await p.keyboard.press('r');
  await p.mouse.move(box.x + 300, box.y + 200); await p.mouse.down();
  await p.mouse.move(box.x + 420, box.y + 280, { steps: 5 }); await p.mouse.up();
  await p.waitForTimeout(300);
  await p.keyboard.press('v');

  // 1. Save a smaller copy.
  await p.evaluate(() => planmarkHost.command('reduceSize'));
  await p.waitForTimeout(500);
  check(await p.locator('#reduceDlg').isVisible(), 'the dialog opens');
  check(!(await p.locator('#rdBw').isChecked()), 'black-and-white scans not ticked at first (it\'s lossy)');
  await p.check('#rdBw');
  if (shots) await p.locator('#reduceDlg').screenshot({ path: path.join(shots, 'Reduce file size window.png') });
  await p.selectOption('#rdWhere', 'copy');
  await p.click('#reduceDlg button[value=ok]');
  await p.waitForFunction(() => window.__exported.length > 0, null, { timeout: 60000 });
  const ex = await p.evaluate(() => window.__exported.map(({ name, size, head }) => ({ name, size, head })));
  const copy = Uint8Array.from(await p.evaluate(() => window.__exported[0].bytes));
  const { PDFDocument, PDFName } = await import(path.join(__dirname, '..', 'vendor', 'pdf-lib.esm.min.js'));
  const doc = await PDFDocument.load(copy);
  const annots = doc.getPages()[0].node.lookup(PDFName.of('Annots'));
  ex[0].annot = !!annots && annots.asArray().some((r) => doc.context.lookup(r).get(PDFName.of('Subtype'))?.toString() === '/Square');
  check(ex[0].name === 'scanned-sample (reduced).pdf', 'copy named “(reduced)”', ex[0].name);
  check(ex[0].head === '%PDF-' && ex[0].size < 500000, 'copy is a small PDF', `${ex[0].size} bytes`);
  check(ex[0].annot, 'the markup is in the copy');
  let al = await p.evaluate(() => window.__alerts.slice());
  check(/Saved “scanned-sample \(reduced\)\.pdf”: .* → .*1 black-and-white scan made crisp 1-bit.*This file is unchanged/s.test(al.at(-1) || ''), 'says what it did', al.at(-1));

  // 2. In place: the open document changes (undoable).
  await p.evaluate(() => planmarkHost.command('reduceSize'));
  await p.waitForTimeout(500);
  check(await p.$eval('#rdWhere', (e) => e.value) === 'copy', 'remembers where the result goes');
  check(!(await p.locator('#rdBw').isChecked()), 'black-and-white is unticked again (never carried over)');
  await p.check('#rdBw');
  await p.selectOption('#rdWhere', 'here');
  await p.click('#reduceDlg button[value=ok]');
  await p.waitForFunction((n) => window.__alerts.length > n, al.length, { timeout: 60000 });
  al = await p.evaluate(() => window.__alerts.slice());
  check(/MB → .*% smaller.*1 black-and-white scan made crisp 1-bit.*Undo puts it back/s.test(al.at(-1)), 'reduced in place', al.at(-1));
  await p.waitForTimeout(1500);
  if (shots) await p.screenshot({ path: path.join(shots, 'scan after reducing.png') });
  await b.close();
  console.log(failed ? `${failed} failed` : 'all passed');
  process.exit(failed ? 1 : 0);
})();
