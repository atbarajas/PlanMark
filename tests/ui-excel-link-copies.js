// The Excel link with a page that was copied in another app, so one PDF has the same markup ids twice: each
// pipe has its own row, Totals count both, and a note typed in Excel goes onto the right one. A pretend
// desktop app keeps the files in memory, as in ui-excel-link.js. Run with `python3 serve.py` going, then:
// node tests/ui-excel-link-copies.js
const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');

const OLD = fs.readFileSync(path.join(__dirname, '..', 'samples', 'sheet-links-test.pdf'));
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
      const { PDFDocument } = await import('/vendor/pdf-lib.esm.min.js');
      await initFonts();
      const doc = await PDFDocument.load(await exportPdf(new Uint8Array(bytes), [
        { id: 'v', type: 'viewport', pageScale: true, page: 0, rect: [0, 0, 792, 612], name: 'Page scale', color: '#868e96', scale: { inchesPerPt: 300 / 72, display: 'ft', label: '1" = 25\'' } },
        { id: 'pipe', type: 'measure', page: 0, pts: [[144, 300], [432, 300]], color: '#1c62b9', width: 1, opacity: 1, subject: 'Pipe' }]));
      const [pg] = await doc.copyPages(doc, [0]);
      doc.addPage(pg);
      return [...await doc.save()];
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
      await p.waitForFunction(([i, v]) => window.planmark.state.items.find((x) => x.id === i)?.comment === v, [id, note]).catch(() => {});
    };
    // The workbook once it's as expected (written a moment after each change), or as it is after 12 seconds.
    const bookWhen = async (good) => { let x; for (let i = 0; i < 40; i++) { x = await book(); if (good(x)) return x; await p.waitForTimeout(300); } return x; };
    const pipes = () => p.evaluate(() => window.planmark.state.items.filter((i) => i.subject === 'Pipe').sort((a, c) => a.page - c.page).map((i) => ({ id: i.id, page: i.page, comment: i.comment || '', len: Math.abs(i.pts[1][0] - i.pts[0][0]) })));

    await p.evaluate(() => window.planmarkHost.command('excelLink')); await p.click('#xlNew'); await p.waitForTimeout(700);
    await p.click('#xlDlg button[value=cancel]');
    const both = (b2) => b2.rows.length === 2 && b2.totals[0]?.[2] === 200;
    let x = await bookWhen(both);
    check(both(x), 'linked: a row for each pipe, Totals 200 ft', x);
    check(!await p.evaluate(() => window.planmark.state.dirty), 'opening and linking it isn\'t a change to the PDF');

    const second = x.rows[1]?.id || 'pipe';
    await typeNote(second, 'On the copied page');
    let m = await pipes();
    check(m.length === 2 && m[0].comment === '' && m[1].comment === 'On the copied page', 'a note typed on the second row goes onto the pipe on the copied page only', m);

    await p.evaluate((id) => { const i = window.planmark.state.items.find((q) => q.id === id); window.planmark.editItemForTest(id, { pts: [i.pts[0], [i.pts[0][0] + 144, i.pts[0][1]]] }); }, second);
    x = await bookWhen((b2) => b2.totals[0]?.[2] === 150);
    m = await pipes();
    check(x.totals[0]?.[2] === 150 && m[0].len === 288 && m[1].len === 144, 'the one on the copied page cut to 50 ft: the other stays 100 ft, Totals 150 ft', { x, m });
  } catch (e) { check(false, 'ran to the end', e.message); } finally { await b.close(); }
  console.log(failed ? `${failed} failed` : 'all passed'); process.exit(failed ? 1 : 0);
})();
