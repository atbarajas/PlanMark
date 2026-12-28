// Excel link, clicked through in the real app with a pretend desktop app (Windows-style host) that
// keeps files in memory: link a new workbook, "type in Excel" (change cells and save), see the
// markups take the changes, Undo and see the workbook follow, and see PlanMark wait while Excel
// has the workbook open. Run with `python3 serve.py` going, then: node tests/ui-excel-link.js
// (needs Playwright: NODE_PATH=$(npm root -g) if it's installed globally). Exits 1 on a failure.
const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');

const URL = 'http://127.0.0.1:8765/index.html';
const PDF = path.join(__dirname, '..', 'samples', 'sample-plan.pdf');
const SHOT = process.env.SHOT || '';
let failed = 0;
const check = (ok, name, info) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${info ? ` (${info})` : ''}`); if (!ok) failed++; };

const PDF_PATH = 'C:\\Work\\Plan.pdf';
const XL_PATH = 'C:\\Work\\Plan - takeoff.xlsx';
const files = new Map([[PDF_PATH, { bytes: fs.readFileSync(PDF), mtime: 1000 }]]);
const tokens = new Map([['pdf1', PDF_PATH]]);
let excelOpen = false;
let writes = 0;
let clock = 2000;

function host(m) {
  switch (m.cmd) {
    case 'fileToken': { if (!files.has(m.path)) return null; const t = `t${tokens.size + 1}`; tokens.set(t, m.path); return { token: t, name: path.win32.basename(m.path), path: m.path }; }
    case 'fileInfo': { const f = files.get(m.path); return f ? { mtime: f.mtime, size: f.bytes.length, ...(/\.xlsx$/i.test(m.path) ? { excelOpen } : {}) } : null; }
    case 'saveFile': {
      const to = m.path || (m.link ? XL_PATH : null);
      if (!to) return null;
      if (m.path && !/\.xlsx$/i.test(to)) throw new Error('not allowed');
      if (m.path && excelOpen) throw new Error('is open in Excel.');
      if (m.path && m.expect && files.get(to) && files.get(to).mtime !== m.expect.mtime) throw new Error('was changed on disk just now.');
      files.set(to, { bytes: Buffer.from(m.data, 'base64'), mtime: clock += 1000 });
      writes++;
      const f = files.get(to);
      return { path: to, name: path.win32.basename(to), mtime: f.mtime, size: f.bytes.length };
    }
    default: return undefined;
  }
}

(async () => {
  const b = await chromium.launch();
  const p = await b.newPage({ viewport: { width: 1400, height: 900 } });
  p.on('pageerror', (e) => { console.log('page error:', e.message); failed++; });
  await p.exposeFunction('__fakeHost', (json) => { try { return JSON.stringify({ r: host(JSON.parse(json)) ?? null }); } catch (e) { return JSON.stringify({ e: e.message }); } });
  await p.route('**/__file/*', (route) => {
    const f = files.get(tokens.get(route.request().url().split('/').pop()));
    return f ? route.fulfill({ status: 200, body: f.bytes, contentType: 'application/octet-stream' }) : route.fulfill({ status: 404 });
  });
  await p.addInitScript(() => {
    localStorage.setItem('planmark.styleBar', JSON.stringify('top'));
    localStorage.setItem('planmark.authorName', JSON.stringify('Jane Smith'));
    window.planmarkWinHost = { postMessage: async (m) => { const r = JSON.parse(await window.__fakeHost(JSON.stringify(m))); if (r.e) throw new Error(r.e); return r.r ?? undefined; } };
  });
  await p.goto(URL);
  await p.waitForTimeout(1500);
  await p.evaluate((pp) => window.planmarkHost.open({ token: 'pdf1', name: 'Plan.pdf', path: pp }), PDF_PATH);
  await p.waitForTimeout(3000);
  const later = p.locator('button[value=later]');
  if (await later.isVisible()) { await later.click(); await p.waitForTimeout(500); }
  await p.evaluate(() => document.activeElement?.blur());

  // Two lengths.
  const page = await p.locator('.page').first().boundingBox();
  for (const [x, y] of [[120, 160], [120, 260]]) {
    await p.keyboard.press('m');
    await p.mouse.click(page.x + x, page.y + y);
    await p.mouse.click(page.x + x + 200, page.y + y);
    await p.keyboard.press('Escape');
    await p.waitForTimeout(200);
  }
  await p.keyboard.press('Escape');

  // Link a new workbook.
  await p.evaluate(() => window.planmarkHost.command('excelLink'));
  await p.waitForTimeout(300);
  check(await p.locator('#xlDlg').isVisible(), 'the Excel link window opens');
  await p.click('#xlNew');
  await p.waitForTimeout(800);
  check(files.has(XL_PATH), 'the workbook is saved where picked');
  check(/Linked to/.test(await p.locator('#xlState').textContent()), 'the window says it is linked', await p.locator('#xlState').textContent());
  if (SHOT) await p.locator('#xlDlg').screenshot({ path: `${SHOT}/excel link window.png` });
  await p.click('#xlDlg button[value=cancel]');
  check(await p.locator('#xlChip').isVisible() && /Excel linked/.test(await p.locator('#xlChip').textContent()), 'the chip shows the link');

  // The workbook as written, through the app's own reader.
  const readBook = () => p.evaluate(async (b64) => {
    const { readLinked } = await import('/src/excellink.js');
    const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    const r = await readLinked(bytes);
    return r.problem ? { problem: r.problem } : { rows: [...r.rows.values()] };
  }, files.get(XL_PATH).bytes.toString('base64'));
  let book = await readBook();
  check(book.rows?.length === 2, 'both lengths are in it', JSON.stringify(book).slice(0, 200));
  const firstSubject = book.rows?.[0]?.subject;
  const id = book.rows?.[0]?.id;

  // "In Excel": a new subject, a status and a comment on the first row, saved.
  const edited = await p.evaluate(async ({ b64, rowId }) => {
    const { unzip, zipStore } = await import('/src/xlsx.js');
    const z = unzip(Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)));
    const out = [];
    for (const n of z.names) {
      let t = await z.get(n);
      if (n === 'xl/worksheets/sheet1.xml') {
        let x = new TextDecoder().decode(t);
        const row = new RegExp(`<row r="(\\d+)"[^>]*>(?:(?!</row>).)*${rowId}`).exec(x)[1];
        const put = (col, v) => { x = x.replace(new RegExp(`<c r="${col}${row}"[^>]*?(/>|>.*?</c>)`), `<c r="${col}${row}" t="inlineStr"><is><t>${v}</t></is></c>`); };
        put('D', 'Curb and gutter'); put('L', 'Completed'); put('N', 'Checked in field');
        t = new TextEncoder().encode(x);
      }
      out.push([n, t]);
    }
    const bytes = zipStore(out);
    let s = ''; for (const c of bytes) s += String.fromCharCode(c);
    return btoa(s);
  }, { b64: files.get(XL_PATH).bytes.toString('base64'), rowId: id });
  excelOpen = true; // (saved, and still open in Excel)
  files.set(XL_PATH, { bytes: Buffer.from(edited, 'base64'), mtime: clock += 1000 });
  const writesBefore = writes;
  await p.waitForTimeout(4500);
  const hint = await p.locator('#hint').textContent();
  check(/3 changes from/.test(hint), 'the changes come in from Excel', hint);
  check(writes === writesBefore, 'nothing is written while Excel has it open');
  check(/close to update/.test(await p.locator('#xlChip').textContent()), 'the chip says to close it in Excel');
  if (SHOT) await p.locator('#xlChip').screenshot({ path: `${SHOT}/chip waiting.png` });
  // The markup has them: the Markups List shows the new subject.
  await p.evaluate(() => window.planmarkHost.command('markupsTable'));
  await p.waitForTimeout(500);
  check((await p.locator('body').textContent()).includes('Curb and gutter'), 'the markup has the new subject');

  // Undo here while Excel still has it open, then another save in Excel (same cells): the Undo stays.
  await p.evaluate(() => window.planmarkHost.command('undo'));
  await p.waitForTimeout(500);
  files.set(XL_PATH, { bytes: files.get(XL_PATH).bytes, mtime: clock += 1000 });
  await p.waitForTimeout(4500);
  check(!(await p.locator('#mtBody').textContent()).includes('Curb and gutter'), 'an Undo here isn\'t undone by the next save in Excel');
  await p.evaluate(() => window.planmarkHost.command('redo'));
  await p.waitForTimeout(500);

  // Excel closed: PlanMark writes it, and Excel's edits are now its own (not edits any more).
  excelOpen = false;
  await p.waitForTimeout(4000);
  check(writes > writesBefore, 'written once Excel lets go');
  book = await readBook();
  const r1 = book.rows.find((r) => r.id === id);
  check(r1?.subject === 'Curb and gutter' && r1?.status === 'Completed' && r1?.comment === 'Checked in field', 'the workbook keeps them', JSON.stringify(r1));

  // Undo in PlanMark: the workbook follows.
  await p.evaluate(() => window.planmarkHost.command('undo'));
  await p.waitForTimeout(4500);
  book = await readBook();
  check(book.rows.find((r) => r.id === id)?.subject === firstSubject, 'Undo goes into the workbook too', book.rows.find((r) => r.id === id)?.subject);

  // Unlink: the chip goes.
  await p.evaluate(() => window.planmarkHost.command('excelLink'));
  await p.click('#xlUnlink');
  check(await p.locator('#xlChip').isHidden(), 'unlinked: no chip');

  await b.close();
  console.log(failed ? `${failed} failed` : 'all passed');
  process.exit(failed ? 1 : 0);
})();
