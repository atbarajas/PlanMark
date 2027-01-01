// The Excel link after a Slip Sheet that keeps the old sheet: Totals count the pipe once, and notes typed
// in Excel for the markup on the old sheet stay, before and after. A pretend desktop app keeps the files in
// memory, as in ui-excel-link.js. Run with `python3 serve.py` going, then: node tests/ui-excel-link-slip.js
// (XL_OUT=path saves the last workbook, to open in Excel.)
const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');

const OLD = fs.readFileSync(path.join(__dirname, '..', 'samples', 'sheet-links-test.pdf'));
const REV = path.join(__dirname, 'fixtures', 'slip-revision.pdf');
const PDF_PATH = 'C:\\Work\\Plan.pdf';
const XL_PATH = 'C:\\Work\\Plan - takeoff.xlsx';
const files = new Map();
const tokens = new Map([['pdf1', PDF_PATH]]);
let clock = 2000;
function host(m) {
  if (m.cmd === 'fileToken') { if (!files.has(m.path)) return null; const t = `t${tokens.size + 1}`; tokens.set(t, m.path); return { token: t, name: path.win32.basename(m.path), path: m.path }; }
  if (m.cmd === 'fileInfo') { const f = files.get(m.path); return f ? { mtime: f.mtime, size: f.bytes.length, excelOpen: false } : null; }
  if (m.cmd === 'saveFile') {
    const to = m.path || (m.link ? XL_PATH : null);
    if (!to) return null;
    files.set(to, { bytes: Buffer.from(m.data, 'base64'), mtime: clock += 1000 });
    return { path: to, name: path.win32.basename(to), mtime: clock, size: files.get(to).bytes.length };
  }
  return undefined;
}

(async () => {
  let failed = 0;
  const check = (ok, what, got) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}${ok ? '' : `: ${JSON.stringify(got)}`}`); if (!ok) failed++; };
  const b = await chromium.launch();
  try {
    const p = await b.newPage({ viewport: { width: 1400, height: 900 } });
    p.setDefaultTimeout(10000);
    p.on('pageerror', (e) => check(false, 'no page error', e.message));
    await p.exposeFunction('__fakeHost', (json) => { try { return JSON.stringify({ r: host(JSON.parse(json)) ?? null }); } catch (e) { return JSON.stringify({ e: e.message }); } });
    await p.route('**/__file/*', (route) => { const f = files.get(tokens.get(route.request().url().split('/').pop())); return f ? route.fulfill({ status: 200, body: f.bytes, contentType: 'application/octet-stream' }) : route.fulfill({ status: 404 }); });
    await p.addInitScript(() => { window.planmarkWinHost = { postMessage: async (m) => { const r = JSON.parse(await window.__fakeHost(JSON.stringify(m))); if (r.e) throw new Error(r.e); return r.r ?? undefined; } }; });
    await p.goto('http://127.0.0.1:8765/index.html');
    files.set(PDF_PATH, { mtime: 1000, bytes: Buffer.from(await p.evaluate(async (bytes) => {
      const { exportPdf } = await import('/src/pdfio.js');
      const { initFonts } = await import('/src/fonts.js');
      await initFonts();
      return [...await exportPdf(new Uint8Array(bytes), [
        { id: 'v', type: 'viewport', pageScale: true, page: 1, rect: [0, 0, 792, 612], name: 'Page scale', color: '#868e96', scale: { inchesPerPt: 300 / 72, display: 'ft', label: '1" = 25\'' } },
        { id: 'pipe', type: 'measure', page: 1, pts: [[144, 300], [432, 300]], color: '#1c62b9', width: 1, opacity: 1, subject: 'Pipe' }])];
    }, [...OLD])) });
    await p.evaluate((pp) => window.planmarkHost.open({ token: 'pdf1', name: 'Plan.pdf', path: pp }), PDF_PATH);
    await p.waitForSelector('.page canvas', { state: 'attached' }); await p.waitForTimeout(800);
    if (await p.$('#recoverDlg[open]')) await p.click('#recoverDlg button[value="later"]');

    const b64 = () => files.get(XL_PATH).bytes.toString('base64');
    // The Takeoff rows, and what each of Totals' SUMIFS comes to from them (as Excel works it out).
    const book = () => p.evaluate(async (s) => {
      const { readLinked } = await import('/src/excellink.js');
      const { unzip } = await import('/src/xlsx.js');
      const bytes = Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
      const rows = [...(await readLinked(bytes)).rows.values()].map((r) => ({ id: r.id, subject: r.subject, qty: +r.qty, unit: r.unit, comment: r.comment, type: r.type }));
      const d = new DOMParser().parseFromString(new TextDecoder().decode(await unzip(bytes).get('xl/worksheets/sheet2.xml')), 'application/xml');
      const totals = [...d.getElementsByTagName('row')].filter((r) => /SUMIFS/.test(r.textContent)).map((r) => {
        const [subject, unit] = [...r.getElementsByTagName('c')].map((c) => c.textContent);
        return [subject, unit, rows.filter((x) => x.subject === subject && x.unit === unit).reduce((a, x) => a + x.qty, 0)];
      });
      return { rows, totals };
    }, b64());
    // "In Excel": a comment typed on a markup's row, and saved.
    const typeNote = async (id, note) => {
      const out = await p.evaluate(async ([s, rowId, v]) => {
        const { unzip, zipStore } = await import('/src/xlsx.js');
        const z = unzip(Uint8Array.from(atob(s), (c) => c.charCodeAt(0)));
        const parts = [];
        for (const n of z.names) {
          let t = await z.get(n);
          if (n === 'xl/worksheets/sheet1.xml') {
            let x = new TextDecoder().decode(t);
            const row = new RegExp(`<row r="(\\d+)"[^>]*>(?:(?!</row>).)*>${rowId}<`).exec(x)[1];
            x = x.replace(new RegExp(`<c r="N${row}"[^>]*?(/>|>.*?</c>)`), `<c r="N${row}" t="inlineStr"><is><t>${v}</t></is></c>`);
            t = new TextEncoder().encode(x);
          }
          parts.push([n, t]);
        }
        return [...zipStore(parts)];
      }, [b64(), id, note]);
      files.set(XL_PATH, { bytes: Buffer.from(out), mtime: clock += 1000 });
      await p.waitForFunction(([i, v]) => window.planmark.state.items.find((x) => x.id === i)?.comment === v, [id, note]);
    };
    // The workbook once it's as expected (written a moment after each change), or as it is after 12 seconds.
    const bookWhen = async (good) => { let x; for (let i = 0; i < 40; i++) { x = await book(); if (good(x)) return x; await p.waitForTimeout(300); } return x; };
    const totals = (x) => JSON.stringify(x.totals.filter((t) => t[2]));
    const row = (x) => x.rows.find((r) => r.id === 'pipe');

    await p.evaluate(() => window.planmarkHost.command('excelLink')); await p.click('#xlNew'); await p.waitForTimeout(700);
    await p.click('#xlDlg button[value=cancel]');
    let x = await book();
    check(JSON.stringify(x.totals) === '[["Pipe","ft",100]]', 'linked: Pipe, 100 ft', x);
    await typeNote('pipe', 'Before the slip sheet');

    await p.evaluate(() => window.planmarkHost.command('slipSheet')); await p.waitForSelector('#slipDlg[open]');
    await p.setInputFiles('#slipInput', REV);
    await p.waitForFunction(() => document.querySelectorAll('#slRows select').length === 2);
    await p.click('#slOk'); await p.waitForFunction(() => /Slip sheet done/.test(document.querySelector('#hint').textContent));
    x = await bookWhen((b2) => b2.rows.length === 2);
    const old = () => row(x);
    check(x.rows.length === 2 && JSON.stringify(x.totals) === '[["Pipe","ft",100]]', 'slip-sheeted: both rows are there, Totals still 100 ft', x);
    check(old().unit === 'ft (superseded)' && old().comment === 'Before the slip sheet' && !/Deleted/.test(old().type), 'the old sheet\'s row keeps its note, and says superseded', old());

    await typeNote('pipe', 'After the slip sheet');
    check(true, 'a note typed on that row now goes onto the markup on the old sheet');
    await p.evaluate(() => { const m = window.planmark.state.items.find((i) => i.subject === 'Pipe' && i.id !== 'pipe'); window.planmark.editItemForTest(m.id, { pts: [m.pts[0], [m.pts[0][0] + 144, m.pts[0][1]]] }); });
    x = await bookWhen((b2) => totals(b2) === '[["Pipe","ft",50]]');
    check(totals(x) === '[["Pipe","ft",50]]' && old().comment === 'After the slip sheet' && old().qty === 100, 'the new sheet\'s pipe cut to 50 ft: Totals follow it, the old row and its note stay', x);
    if (process.env.XL_OUT) fs.writeFileSync(process.env.XL_OUT, files.get(XL_PATH).bytes);

    for (let i = 0; i < 6 && await p.evaluate(() => window.planmark.state.items.some((m) => m.superseded)); i++) { await p.evaluate(() => window.planmarkHost.command('undo')); await p.waitForTimeout(700); }
    x = await bookWhen((b2) => row(b2)?.unit === 'ft');
    check(old()?.unit === 'ft' && totals(x) === '[["Pipe","ft",100]]', 'the slip sheet undone: the row counts again', x);
  } catch (e) { check(false, 'ran to the end', e.message); } finally { await b.close(); }
  console.log(failed ? `${failed} failed` : 'all passed'); process.exit(failed ? 1 : 0);
})();
