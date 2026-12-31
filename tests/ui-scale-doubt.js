// UI check: a scale set before PlanMark counted its sheet's own units (/UserUnit) is called one thing and
// measures another. Nothing changes by itself: Check Takeoff, the scale window, the pay estimate and exports
// say so, and picking the scale again puts it right, with Undo. It's still said after the page is resized,
// stitched or saved; one that was calibrated keeps its measurements and only gets its name put right; and sheets whose
// scales don't agree aren't stitched under one scale. Every kind of
// measurement that's paid counts, in one PDF or a whole set. Also: Page size gives the size asked for on such a page.
// Run with serve.py running: node tests/ui-scale-doubt.js
const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');

(async () => {
  let failed = 0;
  const check = (ok, what, got) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}${ok ? '' : `: ${JSON.stringify(got)}`}`); if (!ok) failed++; };
  const browser = await chromium.launch();
  try {
    const p = await (await browser.newContext({ viewport: { width: 1500, height: 900 } })).newPage();
    p.setDefaultTimeout(15000);
    p.on('pageerror', (e) => check(false, 'no page error', e.message));
    const asked = []; let answer = true;
    p.on('dialog', (d) => { asked.push(d.message()); return answer ? d.accept() : d.dismiss(); });
    await p.addInitScript(() => {
      window.showSaveFilePicker = async () => ({ name: 'saved.pdf', createWritable: async () => { const parts = []; return { write: async (b) => parts.push(b), close: async () => { window.__saved = [...new Uint8Array(await new Blob(parts).arrayBuffer())]; } }; } });
      const click = HTMLAnchorElement.prototype.click;
      HTMLAnchorElement.prototype.click = function go() { if (this.download) { window.__downloads = (window.__downloads || 0) + 1; return; } click.call(this); };
    });
    // Sheets of 11 × 8.5 in: each with a line 4 in long and a page scale. unit; per: real inches in one unit of it.
    const make = (sheets, more = {}) => p.evaluate(async ([list, opts]) => {
      const { PDFDocument, PDFName } = await import('/vendor/pdf-lib.esm.min.js');
      const { exportPdf } = await import('/src/pdfio.js');
      const doc = await PDFDocument.create();
      const items = [];
      list.forEach(({ unit: u, per, label, two, view, bare, as, line: [x0, x1] = [144, 432] }, page) => {
        const pg = doc.addPage([792 / u, 612 / u]);
        pg.drawLine({ start: { x: 144 / u, y: 300 / u }, end: { x: 432 / u, y: 300 / u } });
        if (u !== 1) pg.node.set(PDFName.of('UserUnit'), doc.context.obj(u));
        if (view) items.push({ id: `w${page}`, type: 'viewport', page, rect: view.rect, name: 'Plan', color: '#868e96', scale: { inchesPerPt: view.per, display: 'ft', label: view.label } });
        if (!bare) items.push({ id: `v${page}`, type: 'viewport', pageScale: true, page, rect: [0, 0, 792 / u, 612 / u], name: 'Page scale', color: '#868e96', scale: { inchesPerPt: per, display: 'ft', label, ...two } });
        items.push({ id: `l${page}`, type: 'measure', page, pts: [[x0 / u, 300 / u], [x1 / u, 300 / u]], color: '#1c62b9', width: 1, payItem: '1', payPeriod: '2026-12', ...as });
        if (as?.type === 'dim') items.at(-1).pts.push([x0 / u, 330 / u]);
      });
      const s = opts.stitch;
      return [...await exportPdf(await doc.save(), items, { payItems: [{ no: '1', desc: 'Pipe', unit: 'LF', price: 10, qty: 500 }, { no: '2', desc: 'Sod', unit: 'SF', price: 1, qty: 500 }], ...(s ? { stitch: s } : {}) })];
    }, [sheets, more]);
    const start = async () => {
      await p.goto('http://127.0.0.1:8765/index.html');
      await p.waitForTimeout(800);
      if (await p.$('#recoverDlg[open]')) await p.click('#recoverDlg button[value="later"]');
    };
    const open = async (bytes) => {
      await start();
      await p.evaluate((b) => window.planmark.openBytes(new Uint8Array(b), 'sheets.pdf'), bytes);
      await p.waitForSelector('.page canvas', { state: 'attached' });
      await p.waitForTimeout(500);
      asked.length = 0;
    };
    const run = (name) => p.evaluate((n) => window.planmarkHost.command(n), name);
    // What the lines measure (feet, or null off any scale), by the app's own reading of them.
    const feet = () => p.evaluate(async () => {
      const { measureInfo } = await import('/src/measure.js');
      const { items } = window.planmark.state;
      return items.filter((x) => x.type === 'measure').map((x) => { const i = measureInfo(items, x); return i.viewport ? +i.value.toFixed(2) : null; });
    });
    const label = () => p.textContent('#pgScale');
    const issues = async () => {
      await run('checkTakeoff');
      await p.waitForFunction(() => !/Checking/.test(document.querySelector('#checkList').textContent));
      const l = await p.$$eval('#checkList .crow', (r) => r.map((e) => e.textContent.replace(/\s+/g, ' ').trim()));
      return l;
    };
    const OLD = { unit: 2, per: 300 / 72, label: '1" = 25\'' }; // as if its units were points: really 1" = 12.5'
    const RIGHT = { unit: 1, per: 300 / 72, label: '1" = 25\'' };
    const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

    // ---- a typed scale from before ----
    await start();
    await open(await make([OLD]));
    let got = [await feet(), await label(), await p.evaluate(() => !!window.planmark.state.dirty)];
    check(same(got, [[50], '⚠ 1" = 25\'', false]), 'opened: it measures as it did, marked ⚠, and nothing to save', got);
    got = await issues();
    check(got.length === 1 && /Set this scale again.*set to 1" = 25'.*measures at 1" = 12\.5'/.test(got[0]), 'Check Takeoff lists it', got);
    await p.click('#checkList .crow');
    await p.waitForSelector('#scaleDlg[open]');
    got = await p.evaluate(() => ({ note: document.querySelector('#vpDoubt').textContent, real: document.querySelector('#cReal').value, shown: !document.querySelector('#vpCustom').hidden }));
    check(got.shown && got.real === '25' && /lengths become 2 times.*areas and volumes 4 times.*1 measurement here uses it, 1 on a pay item/.test(got.note), 'the scale window says what OK changes, with 25 ft typed in', got);
    await p.click('#scaleDlg button[value="cancel"]');
    check(same(await feet(), [50]), 'Cancel changes nothing', await feet());

    // The pay estimate says so, and asks before it goes out.
    await run('payEstimate');
    await p.waitForSelector('#payEstDlg[open]');
    got = await p.textContent('#peNote');
    check(/⚠ 1 measurement is at a scale that measures differently/.test(got), 'the pay estimate says so', got);
    answer = false; asked.length = 0;
    await p.click('#peCsv'); await p.waitForTimeout(300);
    got = [asked.length, /Export anyway/.test(asked[0] || ''), await p.evaluate(() => [window.__downloads || 0, !!window.__saved])];
    check(same(got, [1, true, [0, false]]), 'its export asks first, and Cancel saves nothing', got);
    answer = true;
    await p.keyboard.press('Escape');

    // Onto all pages: not as it is, but by way of the same window.
    await p.evaluate(() => { const s = document.querySelector('#msPages'); s.value = 'all'; s.onchange(); });
    await p.waitForSelector('#scaleDlg[open]');
    check(true, 'All pages opens the window first');
    await p.click('#scaleDlg button[value="cancel"]');

    // Kept as it is: still said. Then put right, undone and done again.
    const edit = async (fn) => { await p.click('#pgScale'); await p.waitForSelector('#scaleDlg[open]'); await fn?.(); await p.click('#scaleDlg button[value="ok"]'); await p.waitForTimeout(300); };
    await edit(() => p.selectOption('#vpPreset', 'keep'));
    check(same([await feet(), await label()], [[50], '⚠ 1" = 25\'']), 'Keep as it is: the same, still marked', [await feet(), await label()]);
    const wrong = await p.evaluate(async () => [...await window.planmark.buildPdf()]);
    await edit();
    got = [await feet(), await label(), await issues()];
    check(same(got, [[100], '1" = 25\'', []]), 'OK: 100 ft at 1" = 25\', and nothing left to look at', got);
    await p.click('#checkClose');
    await p.keyboard.press('Control+z'); await p.waitForTimeout(300);
    check(same([await feet(), await label()], [[50], '⚠ 1" = 25\'']), 'Undo: as it was, marked again', [await feet(), await label()]);
    await p.keyboard.press('Control+Shift+z'); await p.waitForTimeout(300);
    check(same([await feet(), await label()], [[100], '1" = 25\'']), 'Redo', [await feet(), await label()]);

    // ---- saved as it was, opened again, and its page resized ----
    await open(wrong);
    check(same([await feet(), await label()], [[50], '⚠ 1" = 25\'']), 'saved and opened again: still marked', [await feet(), await label()]);
    const size = (w, h) => (async () => {
      await run('pageSize');
      await p.waitForSelector('#rszDlg[open]');
      await p.selectOption('#rzSize', 'custom');
      await p.fill('#rzW', String(w)); await p.fill('#rzH', String(h)); await p.selectOption('#rzUnit', 'in');
      await p.click('#rszDlg button[value="ok"]');
      await p.waitForFunction((x) => Math.abs(window.planmark.state.pages[0].base.width / 72 - x) < 0.01, w);
      await p.waitForTimeout(500);
    })();
    await size(5.5, 4.25);
    got = [await feet(), await label(), (await issues()).map((t) => /Set this scale again.*was set to 1" = 25'.*now be 1" = 50'/.test(t))];
    check(same(got, [[50], '⚠ 1" = 25\'', [true]]), 'half the size, 5.5 × 4.25 in: measures the same, and still marked', got);
    await p.click('#checkClose');
    await edit();
    got = [await feet(), await label(), await issues()];
    check(same(got, [[100], '1" = 50\'', []]), 'put right there: 1" = 50\' on the smaller sheet, 100 ft', got);
    await p.click('#checkClose');

    // ---- calibrated before: right as it is ----
    await open(await make([{ unit: 2, per: 600 / 72, label: '1" = 50\' (calibrated)' }]));
    got = await issues();
    check(got.length === 1 && /Check this scale.*probably right/.test(got[0]), 'a calibrated one: probably right, check it', got);
    await p.click('#checkClose');
    await edit();
    check(same(await feet(), [100]), 'OK in the scale window leaves its measurements', await feet());
    await p.click('#zoomPage'); await p.waitForTimeout(400);
    await run('tool:verifyscale');
    const r = await p.evaluate(() => { const b = document.querySelector('#viewer .page').getBoundingClientRect(); return [b.left, b.top, b.width / 792]; });
    await p.mouse.move(r[0] + 144 * r[2], r[1] + 312 * r[2]); await p.mouse.down();
    await p.mouse.move(r[0] + 300 * r[2], r[1] + 312 * r[2], { steps: 3 }); await p.mouse.move(r[0] + 432 * r[2], r[1] + 312 * r[2], { steps: 3 }); await p.mouse.up();
    await p.waitForSelector('#verDlg[open]');
    await p.fill('#verLen', "100'");
    got = await p.textContent('#verExact');
    check(got === 'Name it 1" = 25\'', 'Verify Scale: it checks out, and can put the name right', got);
    await p.click('#verExact'); await p.waitForTimeout(300);
    got = [await feet(), await label(), await issues()];
    check(same(got, [[100], '1" = 25\'', []]), 'the name is put right, no measurement changed', got);
    await p.click('#checkClose');

    // A calibrated scale saved on this computer before: it can't be told which kind of sheet it's for.
    await p.evaluate(() => localStorage.setItem('planmark.savedScales', JSON.stringify([{ inchesPerPt: 600 / 72, display: 'ft', label: '1" = 50\' (calibrated)' }])));
    await open(await make([{ unit: 2, per: 600 / 72, label: '1" = 25\'' }]));
    await edit(() => p.selectOption('#vpPreset', { label: '1" = 50\' (calibrated)' }));
    got = [await feet(), asked.length, /was saved before/.test(asked[0] || '')];
    check(same(got, [[100], 1, true]), 'a saved calibrated scale from before isn\'t used on such a sheet', got);
    await p.evaluate(() => localStorage.removeItem('planmark.savedScales'));

    // ---- stitching ----
    // Page 1's right side to page 2's left, along their whole height.
    const L = (id, page, unit, x, keep, pair) => ({ id, page, a: [x / unit, 0], b: [x / unit, 612 / unit], name: 'A', pair, keep, off: null });
    const stitch = (a, b) => {
      const box = (page, u, i = 0) => ({ id: `r${page}`, page, pts: [[i, i], [792 / u - i, i], [792 / u - i, 612 / u - i], [i, 612 / u - i]] });
      return { regions: [box(0, a.unit), box(1, b.unit, b.inset)], lines: [L('m0', 0, a.unit, 790, 1, 'm1'), L('m1', 1, b.unit, 2 + (b.inset || 0), -1, 'm0')] };
    };
    const joined = async (a, b, yes) => {
      await open(await make([a, b], { stitch: stitch(a, b) }));
      await run('tool:act:insert:stitch');
      await p.waitForSelector('#stMakeBtn', { state: 'attached' });
      answer = yes; asked.length = 0;
      await p.$eval('#stMakeBtn', (el) => el.click());
      if (yes) await p.waitForFunction(() => window.planmark.state.pages.length === 3); else await p.waitForTimeout(600);
      await p.waitForTimeout(500);
      answer = true;
      return { asked: asked.slice(), feet: await feet(), pages: await p.evaluate(() => window.planmark.state.pages.length) };
    };
    got = await joined(OLD, RIGHT, false);
    check(got.pages === 2 && got.asked.length === 1 && /don't agree/.test(got.asked[0]) && /0\.5 times/.test(got.asked[0]), 'a wrong sheet joined to a right one: asked first, and Cancel makes nothing', got);
    got = await joined(OLD, RIGHT, true);
    check(same(got.feet, [50, 100, null, null]), 'made anyway: no scale on the new page, the sheets as they were', got);
    got = await joined(RIGHT, OLD, false);
    check(got.asked.length === 1 && /2 times/.test(got.asked[0]), 'the other way round too', got);
    got = await joined({ unit: 2, per: 600 / 72, label: '1" = 25\'' }, RIGHT, true);
    check(same([got.asked.length, got.feet], [0, [100, 100, 100, 100]]), 'both right, with different units: 100 ft each on the new page, nothing asked', got);
    got = await joined(OLD, OLD, true);
    const marks = (await issues()).filter((t) => /Set this scale again/.test(t)).length;
    check(same([got.asked.length, got.feet, marks], [0, [50, 50, 50, 50], 3]), 'both wrong the same way: as they measured, and the new page is marked too', { ...got, marks });

    // ---- stitching sheets with viewports of their own (1" = 50' where the first sheet is at 1" = 20') ----
    const TWENTY = { unit: 1, per: 240 / 72, label: '1" = 20\'' }; // 4 in: 80 ft
    const fifty = (rect) => ({ rect, per: 600 / 72, label: '1" = 50\'' }); // 4 in: 200 ft
    got = await joined(TWENTY, { ...TWENTY, inset: 30, view: fifty([10, 10, 780, 600]) }, true);
    check(same([got.asked.length, got.feet], [0, [80, 200, 80, 200]]), 'a viewport right around the part kept comes along: 200 ft stays 200 ft, nothing asked', got);
    got = await joined(TWENTY, { ...TWENTY, inset: 30, view: fifty([100, 10, 500, 600]) }, true);
    check(same([got.asked.length, got.feet], [0, [80, 200, 80, 200]]), 'one across the part kept, with no corner on it, too', got);
    // (a line of the first sheet's, up to the match line, with the next sheet's viewport reaching back over it)
    got = await joined({ ...TWENTY, line: [502, 788] }, { ...TWENTY, view: fifty([-400, 100, 600, 500]) }, true);
    check(same([got.asked.length, got.feet], [0, [79.44, 200, 79.44, 200]]), 'one that reaches past the match line stops at it: the first sheet\'s 79.44 ft stays', got);
    got = await joined(TWENTY, { ...TWENTY, view: fifty([200, 100, 600, 500]), line: [144, 432] }, false);
    check(same([got.asked.length, got.pages], [0, 3]), 'a line that starts outside the viewport goes by the sheet, there as here', got);
    got = await joined({ ...TWENTY, bare: true }, TWENTY, true);
    check(got.asked.length === 1 && /lose their scale/.test(got.asked[0]) && same(got.feet, [null, 80, null, null]), 'the first sheet has no page scale: asked before the other one\'s measurements lose theirs', got);

    // ---- a two-way scale whose names can't be read, resized: each direction is checked on its own ----
    await open(await make([{ unit: 2, per: 300 / 72, label: 'H Scale A · V Scale B', two: { yInchesPerPt: 300 / 72, xLabel: 'Scale A', yLabel: 'Scale B' } }]));
    await size(5.5, 4.25);
    const verify = async (a, b, says) => {
      await p.click('#zoomPage'); await p.waitForTimeout(400);
      await run('tool:verifyscale');
      const q = await p.evaluate(() => { const e = document.querySelector('#viewer .page').getBoundingClientRect(); return [e.left, e.top, e.width, e.height]; });
      const at = ([x, y]) => [q[0] + x * q[2], q[1] + y * q[3]];
      const mid = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
      await p.mouse.move(...at(a)); await p.mouse.down(); await p.mouse.move(...at(mid), { steps: 3 }); await p.mouse.move(...at(b), { steps: 3 }); await p.mouse.up();
      await p.waitForSelector('#verDlg[open]');
      await p.fill('#verLen', says);
      const t = await p.textContent('#verExact');
      await p.click('#verExact'); await p.waitForTimeout(300);
      return t;
    };
    const asks = async () => { const l = await issues(); await p.click('#checkClose'); return l; };
    got = await asks();
    check(got.length === 1 && /can't check it on this sheet/.test(got[0]), 'names that can\'t be read: check both directions', got);
    got = [await verify([144 / 792, 0.7], [432 / 792, 0.7], "50'"), await asks()];
    check(/^Keep it at/.test(got[0]) && got[1].length === 1 && /can't check its vertical scale/.test(got[1][0]), 'across checked: up is still to be checked', got);
    got = [await verify([0.7, 180 / 612], [0.7, 468 / 612], "50'"), await asks(), await feet()];
    check(/^Keep it at/.test(got[0]) && same(got.slice(1), [[], [50]]), 'both checked: nothing left, and nothing changed', got);

    // ---- the pay estimate: every kind of measurement that's paid, and only what it counts ----
    const pay = async (scope) => { // each export, turned down, then the CSV let through: what it asks, and whether anything was saved
      await run('payEstimate');
      await p.waitForSelector('#payEstDlg[open]');
      if (scope) { await p.selectOption('#peScope', scope); await p.waitForTimeout(800); }
      await p.evaluate(() => { window.__downloads = 0; window.__saved = null; });
      asked.length = 0; answer = false;
      for (const b of ['#peCsv', '#peXlsx', '#pePdf']) { await p.click(b); await p.waitForTimeout(300); }
      const out = { asked: asked.length, saved: await p.evaluate(() => (window.__downloads || 0) + (window.__saved ? 1 : 0)), qty: await p.textContent('#peBody tr td:nth-child(6)'), says: asked[0] || '' };
      answer = true;
      await p.keyboard.press('Escape');
      return out;
    };
    for (const [type, more] of [['dim', {}], ['radius', {}], ['radius', { asDiameter: true }], ['radius', { asDiameter: true, around: true }]]) {
      const name = type === 'dim' ? 'a dimension' : more.around ? 'a circumference' : more.asDiameter ? 'a diameter' : 'a radius';
      const want = more.around ? '314.16' : more.asDiameter ? '100' : '50';
      await open(await make([{ ...OLD, as: { type, ...more } }]));
      got = await pay();
      check(same([got.asked, got.saved, got.qty], [3, 0, want]) && /^1 measurement is/.test(got.says), `${name} on a pay item: CSV, Excel and PDF ask first, and Cancel saves nothing`, got);
      await run('checkTakeoff'); await p.click('#checkClose');
    }
    await edit();
    got = await pay();
    check(same([got.asked, got.qty], [0, '628.32']), 'put right: twice as much, and nothing asked', got);
    for (const [name, as] of [['a count', { type: 'count' }], ['an AI markup not kept yet', { unsure: true }], ['one measured in another unit', { payItem: '2' }], ['one whose pay item is gone', { payItem: '9' }]]) {
      await open(await make([{ ...OLD, as }]));
      got = await pay();
      check(got.asked === 0, `${name}: nothing at that scale in the estimate, nothing asked`, got);
    }
    // The markups list as CSV: a grade is up over across, so only a scale off differently each way changes it.
    const csv = async (as, sheet) => { await open(await make([{ ...sheet, as }])); answer = false; asked.length = 0; await p.evaluate(() => document.querySelector('#btnCsv').click()); await p.waitForTimeout(300); answer = true; return asked.length; };
    const twoWay = (y, label) => ({ ...OLD, label: `H 1" = 25' · V ${label}`, two: { yInchesPerPt: y / 72, xLabel: '1" = 25\'', yLabel: label } });
    got = [await csv({ type: 'dim' }, OLD), await csv({ type: 'angle', pts: [[72, 150], [144, 150], [144, 200]] }, OLD), await csv({ type: 'grade' }, OLD), await csv({ type: 'grade' }, twoWay(60, '1" = 5\'')), await csv({ type: 'grade' }, twoWay(120, '1" = 5\''))];
    check(same(got, [1, 0, 0, 0, 1]), 'markups CSV: asks for a dimension, not an angle or a grade the scale doesn\'t change', got);

    // ---- a whole set: the wrong sheet is counted whichever one is showing ----
    const dir = fs.mkdtempSync(path.join(__dirname, '.tmp-scale-doubt-'));
    try {
      for (const [f, sheet] of [['old', { ...OLD, as: { type: 'dim' } }], ['right', RIGHT]]) fs.writeFileSync(path.join(dir, `${f}.pdf`), Buffer.from(await make([sheet])));
      const file = path.join(dir, 'Set.planmarkset');
      fs.writeFileSync(file, JSON.stringify({ planmarkSet: 1, name: 'Set', payItems: [{ no: '1', desc: 'Pipe', unit: 'LF', price: 10, qty: 500 }], sheets: ['old', 'right'].map((f, i) => ({ id: `s${i}`, number: `C-${i + 1}`, title: '', versions: [{ id: `v${i}`, file: `${f}.pdf`, page: 0, rev: '0' }] })) }));
      for (const n of [0, 1]) {
        await p.evaluate((f) => localStorage.setItem('planmark.recentSets', JSON.stringify([f])), file);
        await start();
        if (!await p.isVisible('#dsRecent')) await p.click('[data-ltab="sets"]');
        await p.click('#dsRecent li[data-path] .rcn');
        await p.waitForSelector('#dsList li.sheet');
        await p.locator('#dsList li.sheet').nth(n).click();
        await p.waitForSelector('.page canvas', { state: 'attached' });
        await p.waitForTimeout(800);
        got = await pay('set');
        check(same([got.asked, got.saved, got.qty], [3, 0, '150']) && /^1 measurement is/.test(got.says), `the whole set, sheet ${n + 1} showing: 50 + 100 ft, asks for the wrong one`, got);
      }
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }

    // ---- an estimate made into pay items: its quantities stay after the scale is put right, so it asks too ----
    await open(await make([{ ...OLD, as: { subject: 'Pipe' } }]));
    await run('estimate');
    await p.waitForSelector('#estDlg[open]');
    const before = await p.evaluate(() => JSON.stringify(window.planmark.state.payItems));
    await p.click('#esAddItem'); await p.waitForTimeout(300);
    answer = false; asked.length = 0;
    await p.click('#esXlsx'); await p.waitForTimeout(300);
    check(!asked.length, 'an estimate with only a row typed in: its export doesn\'t ask', asked);
    await p.click('#esAddTake'); await p.locator('#esPick').getByText('Pipe').first().click(); await p.click('#esPickAdd'); await p.waitForTimeout(300);
    asked.length = 0;
    await p.click('#esPay'); await p.waitForTimeout(300);
    got = [asked.length, /Make the pay items anyway\?/.test(asked[0] || ''), await p.evaluate(() => JSON.stringify(window.planmark.state.payItems)) === before];
    check(same(got, [1, true, true]), 'pay items from an estimate: asks first, and Cancel leaves the list as it was', got);
  } finally { await browser.close(); }
  console.log(failed ? `${failed} FAILED` : 'All passed');
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
