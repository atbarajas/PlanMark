// Bates numbers, clicked through in the real app (main.js isn't covered by tests/index.html):
//   - Page › Bates Numbering… opens Header & footer with {bates} already in the footer's right spot
//   - prefix PM-, 5 digits, start 10 on a 3-page PDF: pages read PM-00010 … PM-00012 (real text)
//   - opened again, "Continue from the last file (PM-00013)" puts the next number in Start at
//   - Batch › a whole folder with Bates ticked: three files (a-1, A-2 with 3 pages, A-10) get one
//     running range in natural order (a-1 PM-00100, A-2 PM-00101–103, A-10 PM-00104), a list
//     "Bates numbers.csv" is saved with the copies, and the next run would start at PM-00105
// Run with `python3 serve.py` going, then: node tests/ui-bates.js
// (needs Playwright: NODE_PATH=$(npm root -g) if it's installed globally). Exits 1 on a failure.
// BATES_OUT=folder keeps the batch copies there (files to try in Bluebeam / Foxit).
const { chromium } = require('playwright');
const path = require('path');
const fs = require('fs');

const URL = 'http://127.0.0.1:8765/index.html';
const ROOT = path.join(__dirname, '..');
const THREE = fs.readFileSync(path.join(ROOT, 'samples', 'sheet-links-test.pdf'));
const ONE = fs.readFileSync(path.join(ROOT, 'samples', 'sample-plan.pdf'));
let failed = 0;
const check = (ok, name, info) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${info ? ` (${info})` : ''}`); if (!ok) failed++; };

(async () => {
  const dir = path.join(__dirname, '.tmp-bates');
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir, 'A-10.pdf'), ONE);
  fs.writeFileSync(path.join(dir, 'A-2.pdf'), THREE);
  fs.writeFileSync(path.join(dir, 'a-1.pdf'), ONE);

  const b = await chromium.launch();
  const p = await b.newPage({ viewport: { width: 1400, height: 1000 }, acceptDownloads: true });
  p.on('pageerror', (e) => { console.log('page error:', e.message); failed++; });
  const alerts = [];
  p.on('dialog', async (d) => { alerts.push(d.message()); await d.accept(); });
  await p.addInitScript((folder) => {
    localStorage.setItem('planmark.styleBar', JSON.stringify('top'));
    delete window.showSaveFilePicker;
    window.__devFolder = folder;
  }, dir);
  await p.goto(URL);
  await p.setInputFiles('#fileInput', { name: 'Set.pdf', mimeType: 'application/pdf', buffer: THREE });
  await p.waitForTimeout(3000);
  const later = p.locator('button[value=later]');
  if (await later.isVisible()) { await later.click(); await p.waitForTimeout(500); }

  const textOf = (bytes) => p.evaluate(async (arr) => {
    const pdfjs = await import('/vendor/pdf.min.mjs');
    const pdf = await pdfjs.getDocument({ data: new Uint8Array(arr) }).promise;
    const out = [];
    for (let i = 1; i <= pdf.numPages; i++) out.push((await (await pdf.getPage(i)).getTextContent()).items.map((t) => t.str).join(' '));
    await pdf.destroy();
    return out;
  }, Array.from(bytes));
  const bates = (t) => (t.match(/PM-\d{5}/g) || []).join(' ');

  // ---- one file: Page › Bates Numbering…
  await p.evaluate(() => { window.planmarkHost.command('batesNumbers'); });
  await p.waitForSelector('#hfDlg[open]');
  check(/\{bates\}/.test(await p.inputValue('#hf_fr')), 'Bates Numbering puts {bates} in the footer right', await p.inputValue('#hf_fr'));
  await p.fill('#hfBPrefix', 'PM-');
  await p.fill('#hfBDigits', '5');
  await p.fill('#hfBStart', '10');
  check(/PM-00010 – PM-00012/.test(await p.textContent('#hfBShow')), 'shows the range the pages get', await p.textContent('#hfBShow'));
  await p.screenshot({ path: process.env.BATES_SHOT || path.join(dir, 'dialog.png'), clip: await p.locator('#hfDlg').boundingBox() });
  await p.click('#hfDlg button[value=ok]');
  await p.waitForTimeout(2500);
  const dl = p.waitForEvent('download', { timeout: 30000 });
  await p.evaluate(() => window.planmarkHost.command('save'));
  const saved = fs.readFileSync(await (await dl).path());
  const t1 = await textOf(saved);
  check(t1.map(bates).join(',') === 'PM-00010,PM-00011,PM-00012', 'each page has its own number, as page text', t1.map(bates).join(','));

  await p.evaluate(() => { window.planmarkHost.command('batesNumbers'); });
  await p.waitForSelector('#hfDlg[open]');
  const nextBtn = p.locator('#hfBNext');
  check(await nextBtn.isVisible() && /PM-00013/.test(await nextBtn.textContent()), 'offers to continue from the last file', await nextBtn.textContent());
  await nextBtn.click();
  check(await p.inputValue('#hfBStart') === '13', 'Continue puts the next number in Start at');
  check((await p.inputValue('#hf_fr')).match(/\{bates\}/g).length === 1, 'opening again does not add {bates} twice');
  await p.click('#hfDlg button[value=cancel]');

  // ---- a whole folder
  await p.evaluate(() => { window.planmarkHost.command('tool:act:insert:batch'); });
  await p.waitForSelector('#bfDlg[open]');
  await p.click('#bfPick');
  await p.waitForTimeout(800);
  const listed = await p.$$eval('#bfFiles label', (ls) => ls.map((l) => l.textContent.trim().split(' ')[0]));
  check(listed.join(',') === 'a-1.pdf,A-2.pdf,A-10.pdf', 'files listed in natural order', listed.join(','));
  for (const id of ['#bfHF', '#bfWM', '#bfFlat', '#bfOcr', '#bfReduce']) if (await p.isChecked(id) && await p.isEnabled(id)) await p.uncheck(id);
  // Header & footer ticked too: its saved text still has {bates} in the footer's right spot (from
  // above), but the Bates spot chosen here (header right) wins, so each page gets one number.
  await p.check('#bfHF');
  await p.check('#bfBates');
  await p.selectOption('#bfBSlot', 'hr');
  check(await p.isVisible('#bfBatesOpts'), 'Bates settings show when ticked');
  await p.uncheck('#bfBates');
  check(!(await p.isVisible('#bfBatesOpts')), 'and hide when unticked');
  await p.check('#bfBates');
  check(await p.inputValue('#bfBPrefix') === 'PM-', 'uses the same Bates settings as Header & footer');
  await p.fill('#bfBStart', '100');
  await p.fill('#bfOutName', 'Bates out');
  await p.screenshot({ path: path.join(dir, 'batch.png'), clip: await p.locator('#bfDlg').boundingBox() });
  await p.click('#bfGo');
  for (let i = 0; i < 60 && !alerts.some((a) => /^Done|Nothing/.test(a)); i++) await p.waitForTimeout(500);
  const msg = alerts.find((a) => /^Done|Nothing/.test(a)) || '';
  check(/PM-00100 – PM-00104/.test(msg), 'the message gives the whole range', msg.replace(/\n/g, ' | '));
  const out = path.join(dir, 'Bates out');
  const got = {};
  for (const f of ['a-1.pdf', 'A-2.pdf', 'A-10.pdf']) got[f] = (await textOf(fs.readFileSync(path.join(out, f)))).map(bates).join(',');
  check(got['a-1.pdf'] === 'PM-00100', 'a-1 starts the run', got['a-1.pdf']);
  check(got['A-2.pdf'] === 'PM-00101,PM-00102,PM-00103', 'A-2 carries on', got['A-2.pdf']);
  check(got['A-10.pdf'] === 'PM-00104', 'A-10 (after A-2, not before) carries on', got['A-10.pdf']);
  const csv = fs.existsSync(path.join(out, 'Bates numbers.csv')) ? fs.readFileSync(path.join(out, 'Bates numbers.csv'), 'utf8') : '';
  check(/"A-2.pdf","PM-00101","PM-00103",3/.test(csv), 'Bates numbers.csv lists each file\'s range', csv.replace(/\r?\n/g, ' | '));
  const a2 = (await textOf(fs.readFileSync(path.join(out, 'A-2.pdf'))))[0];
  check(/Page 1 of 3/.test(a2), 'Header & footer text is there too', a2.slice(-60));

  // Header & footer alone (Bates numbers unticked): no Bates number, though its saved text has {bates}.
  await p.evaluate(() => { window.planmarkHost.command('tool:act:insert:batch'); });
  await p.waitForSelector('#bfDlg[open]');
  await p.click('#bfPick');
  await p.waitForTimeout(800);
  await p.uncheck('#bfBates');
  await p.fill('#bfOutName', 'HF only');
  alerts.length = 0;
  await p.click('#bfGo');
  for (let i = 0; i < 60 && !alerts.some((a) => /^Done|Nothing/.test(a)); i++) await p.waitForTimeout(500);
  const hfOnly = (await textOf(fs.readFileSync(path.join(dir, 'HF only', 'A-2.pdf')))).join(' ');
  check(/Page 1 of 3/.test(hfOnly) && !/PM-\d/.test(hfOnly), 'no Bates number when Bates numbers is unticked', hfOnly.slice(-80));
  check(!fs.existsSync(path.join(dir, 'HF only', 'Bates numbers.csv')), 'and no Bates list');

  const next = await p.evaluate(() => JSON.parse(localStorage.getItem('planmark.batesNext') || 'null'));
  check(next?.n === 105, 'the next run would start at 105', JSON.stringify(next));

  if (process.env.BATES_OUT) {
    fs.mkdirSync(process.env.BATES_OUT, { recursive: true });
    for (const f of fs.readdirSync(out)) fs.copyFileSync(path.join(out, f), path.join(process.env.BATES_OUT, f));
    fs.writeFileSync(path.join(process.env.BATES_OUT, 'Set.pdf (one file, PM-00010 to 12).pdf'), saved);
    fs.copyFileSync(path.join(dir, 'dialog.png'), path.join(process.env.BATES_OUT, 'dialog.png'));
    fs.copyFileSync(path.join(dir, 'batch.png'), path.join(process.env.BATES_OUT, 'batch.png'));
  }
  await b.close();
  fs.rmSync(dir, { recursive: true, force: true });
  console.log(failed ? `${failed} failed` : 'all passed');
  process.exit(failed ? 1 : 0);
})();
