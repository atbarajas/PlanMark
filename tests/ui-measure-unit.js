// UI check: measuring reads right on a PDF whose units aren't points (/UserUnit): with a scale picked for all
// pages, a typed one, one read from the sheets, in inches on paper with no scale, after calibrating one sheet
// and using that scale on the others, checked with Verify scale and Check takeoff, in the saved
// PDF opened again, and set for all the sheets of a set.
// Run with serve.py running: node tests/ui-measure-unit.js
const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');

// Sheets of 11 × 8.5 inches as they show, each with a line 4 inches long marked 80.00' (1" = 20').
const UNITS = [1, 2, 0.5];
function sheets(list, note = '1" = 20\'') {
  const n = list.length;
  const o = ['<</Type/Catalog/Pages 2 0 R>>', `<</Type/Pages/Count ${n}/Kids[${list.map((_, i) => `${4 + 2 * i} 0 R`).join(' ')}]>>`, '<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>'];
  list.forEach((u, i) => {
    const v = (...a) => a.map((x) => +(x / u).toFixed(4)).join(' ');
    const text = (x, y, s) => `BT /F ${v(10)} Tf ${v(x, y)} Td (${s}) Tj ET`;
    const draw = `${v(1)} w ${v(144, 300)} m ${v(432, 300)} l S ${text(270, 305, "80.00'")} ${text(620, 40, `SCALE: ${note}`)}`;
    o.push(`<</Type/Page/Parent 2 0 R/MediaBox[0 0 ${v(792, 612)}]${u === 1 ? '' : `/UserUnit ${u}`}/Resources<</Font<</F 3 0 R>>>>/Contents ${5 + 2 * i} 0 R>>`);
    o.push(`<</Length ${draw.length}>>stream\n${draw}\nendstream`);
  });
  let b = '%PDF-1.6\n';
  const at = o.map((x, i) => { const p = b.length; b += `${i + 1} 0 obj\n${x}\nendobj\n`; return p; });
  b += `xref\n0 ${o.length + 1}\n0000000000 65535 f \n${at.map((p) => `${String(p).padStart(10, '0')} 00000 n \n`).join('')}trailer<</Size ${o.length + 1}/Root 1 0 R>>\nstartxref\n${b.length}\n%%EOF`;
  return [...Buffer.from(b, 'latin1')];
}

(async () => {
  let failed = 0;
  const check = (ok, what, got) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}${ok ? '' : `: ${JSON.stringify(got)}`}`); if (!ok) failed++; };
  const dir = fs.mkdtempSync(path.join(__dirname, '.tmp-measure-unit-'));
  const browser = await chromium.launch();
  try {
    const p = await (await browser.newContext({ viewport: { width: 1500, height: 900 } })).newPage();
    p.setDefaultTimeout(15000);
    p.on('pageerror', (e) => check(false, 'no page error', e.message));
    p.on('dialog', (d) => d.accept());
    await p.addInitScript(() => {
      window.showSaveFilePicker = async () => ({ name: 'saved.pdf', createWritable: async () => { const parts = []; return { write: async (b) => parts.push(b), close: async () => { window.__saved = [...new Uint8Array(await new Blob(parts).arrayBuffer())]; } }; } });
    });
    const open = async (bytes) => {
      await p.goto('http://127.0.0.1:8765/index.html');
      await p.waitForTimeout(800);
      if (await p.$('#recoverDlg[open]')) await p.click('#recoverDlg button[value="later"]');
      await p.evaluate((b) => window.planmark.openBytes(new Uint8Array(b), 'sheets.pdf'), bytes);
      await p.waitForSelector('.page canvas', { state: 'attached' });
      await p.waitForTimeout(500);
    };
    const go = async (i) => {
      await p.fill('#pgNum', String(i + 1)); await p.keyboard.press('Enter');
      await p.waitForTimeout(300);
      await p.click('#zoomPage');
      await p.waitForTimeout(400);
    };
    // From one end of the line to the other (points as shown, from the top left).
    const along = async (i, dy = 0) => {
      const r = await p.evaluate((n) => { const b = document.querySelector(`#viewer .page[data-index="${n}"]`).getBoundingClientRect(); return [b.left, b.top, b.width / 792]; }, i);
      const at = (x, y) => [r[0] + x * r[2], r[1] + y * r[2]];
      await p.mouse.move(...at(144, 312 + dy)); await p.mouse.down();
      await p.mouse.move(...at(300, 312 + dy), { steps: 3 }); await p.mouse.move(...at(432, 312 + dy), { steps: 3 }); await p.mouse.up();
      await p.waitForTimeout(250);
    };
    const said = (i) => p.evaluate((n) => [...document.querySelectorAll(`#viewer .page[data-index="${n}"] svg text`)].map((t) => t.textContent.trim()).filter((t) => /\d/.test(t)), i);
    const readings = async () => { const all = []; for (const i of UNITS.keys()) { await go(i); all.push((await said(i))[0] || ''); } return all; };
    const near = (list, want, tol = 0.02) => list.every((t) => Math.abs(parseFloat(t) / want - 1) < tol);
    const setScale = async (fn) => {
      await p.click('#pgScale');
      await p.waitForSelector('#scaleDlg[open]');
      await fn();
      await p.click('#scaleDlg button[value="ok"]');
      await p.waitForTimeout(300);
    };
    const label = () => p.textContent('#pgScale');

    await open(sheets(UNITS));
    for (const i of UNITS.keys()) { await go(i); await p.keyboard.press('Escape'); await p.keyboard.press('m'); await along(i); await p.keyboard.press('Escape'); }
    let got = await readings();
    check(near(got, 4), 'no scale: 4 inches on paper on every sheet', got);

    // Verify scale where there's none yet.
    const run = (name) => p.evaluate((n) => window.planmarkHost.command(n), name);
    await go(1);
    await run('tool:verifyscale');
    await along(1);
    await p.waitForSelector('#verDlg[open]');
    await p.click('#verStd');
    await p.waitForTimeout(300);
    got = await said(1);
    check(near([got.find((t) => /^[\d.]+'$/.test(t)) || ''], 80), 'Verify scale on a sheet with no scale yet: 80 ft', got);
    await p.keyboard.press('Control+z');
    await p.waitForTimeout(300);
    got = await readings();
    check(near(got, 4), 'and undone: 4 inches on paper again', got);

    await go(1);
    await setScale(async () => { await p.selectOption('#vpPages', 'all'); await p.selectOption('#vpPreset', { label: '1" = 20\'' }); await p.selectOption('#vpDisplay', 'ft'); });
    got = await readings();
    check(near(got, 80), '1" = 20\' picked for all pages: 80 ft on every sheet', got);

    await go(2);
    await setScale(async () => { await p.selectOption('#vpPages', 'all'); await p.selectOption('#vpPreset', 'custom'); await p.fill('#cReal', '25'); });
    got = await readings();
    check(near(got, 100) && await label() === '1" = 25\'', 'a typed scale, 1" = 25\': 100 ft on every sheet', { got, label: await label() });

    // The typed scale is kept, for a sheet with other units too.
    await go(0);
    await setScale(async () => { await p.selectOption('#vpPages', 'this'); await p.selectOption('#vpPreset', { label: '1" = 40\'' }); });
    await setScale(async () => { await p.selectOption('#vpPages', 'this'); await p.selectOption('#vpPreset', { label: '1" = 25\'' }); });
    got = await readings();
    check(near(got, 100), 'the saved scale, picked on another sheet: 100 ft', got);

    // Calibrated on the second sheet, for all pages: 60 ft along the line, so 1" = 15'.
    await go(1);
    await p.click('#pgScale'); await p.waitForSelector('#scaleDlg[open]');
    await p.selectOption('#vpPages', 'all');
    await p.click('#scaleDlg button[value="calibrate"]');
    await along(1);
    await p.waitForSelector('#calDlg[open]');
    await p.fill('#calLen', "60'"); await p.click('#calDlg button[value="ok"]');
    await p.waitForTimeout(300);
    got = await readings();
    const cal = /^1" = (.*)'$/.exec(await label());
    check(near(got, 60) && cal && Math.abs(cal[1] - 15) < 0.2, 'calibrated on one sheet for all of them: 60 ft on every one, and named about 1" = 15\'', { got, label: await label() });

    // Back at 1" = 20', saved and opened again.
    await setScale(async () => { await p.selectOption('#vpPages', 'all'); await p.selectOption('#vpPreset', { label: '1" = 20\'' }); });
    await p.keyboard.press('Control+Shift+s');
    await p.waitForTimeout(500);
    if (await p.$('#saveAsDlg[open]')) await p.click('#saveAsDlg button.primary');
    await p.waitForFunction(() => window.__saved);
    await open(await p.evaluate(() => window.__saved));
    got = await readings();
    check(near(got, 80) && await label() === '1" = 20\'', 'saved and opened again: 80 ft, 1" = 20\'', { got, label: await label() });

    // Read scales: 1" = 20' is written on every sheet, and the dimensions there agree.
    await open(sheets(UNITS, '1" = 40\''));
    await run('tool:act:measure:readscales');
    await p.waitForSelector('#readScalesDlg[open]');
    await p.click('#readScalesDlg button[value="ok"]');
    await p.waitForTimeout(400);
    for (const i of UNITS.keys()) { await go(i); await p.keyboard.press('Escape'); await p.keyboard.press('m'); await along(i, 20); await p.keyboard.press('Escape'); }
    got = await readings();
    check(near(got, 160), 'Read scales, 1" = 40\' written on the sheets: 160 ft on every one', got);

    // Verify scale on the second sheet: the dimension says 80', so the scale is 1" = 20'.
    await go(1);
    await run('tool:verifyscale');
    await along(1);
    await p.waitForSelector('#verDlg[open]');
    got = await p.textContent('#verDlg');
    check(/Use 1" = 20'/.test(got), 'Verify scale offers 1" = 20\'', got);
    await p.click('#verStd');
    await p.waitForTimeout(300);
    got = [(await said(1))[0], await label()];
    check(near([got[0]], 80) && got[1] === '1" = 20\'', 'and using it, 80 ft', got);
    await run('tool:act:measure:checktakeoff');
    await p.waitForSelector('#checkList .crow');
    got = await p.$$eval('#checkList .crow', (l) => l.map((e) => e.textContent.replace(/\s+/g, ' ').trim()));
    check(got.length === 1 && /Page 2/.test(got[0]) && /set to 1" = 20'.*says.*1" = 40['’]/.test(got[0]), 'Check takeoff: only that sheet, now not at the scale written on it', got);
    await p.click('#checkClose');

    // Set scale for all the sheets of a set, saved in their PDF.
    const file = path.join(dir, 'sheets.pdf');
    const set = path.join(dir, 'units.planmarkset');
    fs.writeFileSync(file, Buffer.from(sheets(UNITS)));
    fs.writeFileSync(set, JSON.stringify({ planmarkSet: 1, name: 'units', sheets: UNITS.map((_, i) => ({ id: `s${i}`, number: `C-${i + 1}`, title: '', versions: [{ id: `v${i}`, file: 'sheets.pdf', page: i, rev: '0' }] })) }));
    await p.evaluate((f) => { localStorage.setItem('planmark.recentSets', JSON.stringify([f])); }, set);
    await p.goto('http://127.0.0.1:8765/index.html');
    await p.waitForTimeout(800);
    if (await p.$('#recoverDlg[open]')) await p.click('#recoverDlg button[value="later"]');
    if (!await p.isVisible('#dsRecent')) await p.click('[data-ltab="sets"]');
    await p.click('#dsRecent li[data-path] .rcn');
    await p.waitForSelector('#dsList li.sheet');
    const before = fs.statSync(file).mtimeMs;
    await p.click('#dsMore');
    await p.getByText('Set scale for all sheets…', { exact: true }).click();
    await p.waitForSelector('#setScaleDlg[open]');
    await p.selectOption('#ssPreset', { label: '1" = 20\'' });
    await p.click('#setScaleDlg button[value="ok"]');
    for (let i = 0; i < 50 && fs.statSync(file).mtimeMs === before; i++) await p.waitForTimeout(100);
    await open([...fs.readFileSync(file)]);
    for (const i of UNITS.keys()) { await go(i); await p.keyboard.press('Escape'); await p.keyboard.press('m'); await along(i); await p.keyboard.press('Escape'); }
    got = await readings();
    check(near(got, 80), 'Set scale for all the sheets of a set: 80 ft on every one', got);
  } finally { await browser.close(); fs.rmSync(dir, { recursive: true, force: true }); }
  console.log(failed ? `${failed} FAILED` : 'All passed');
  process.exit(failed ? 1 : 0);
})();
