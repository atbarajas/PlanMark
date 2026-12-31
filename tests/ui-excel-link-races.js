// UI check: the Excel link while something changes under it. An update of the workbook takes a moment: it's
// read, made again, turned into text for the app and sent. If the measurements, the go-ahead for a wrong
// scale, the link, or the PDF in front change on the way, what was being made is never sent. Update now
// pressed on the way doesn't switch off the check for a workbook saved in Excel since. A pretend desktop app
// keeps the files; each step is held where the case needs it. (See ui-excel-link-scale.js for the scale.)
// Run with serve.py running: node tests/ui-excel-link-races.js [only cases with this in their name]
const { chromium } = require('playwright');
const path = require('path');
const zlib = require('zlib');

const PDF = 'C:\\Work\\Plan.pdf';
const PDF2 = 'C:\\Work\\Other.pdf';
const XL = 'C:\\Work\\Plan - takeoff.xlsx';
const XL2 = 'C:\\Work\\Other - takeoff.xlsx';
const files = new Map();
const tokens = new Map();
let clock = 1000;
let sent = []; // each saveFile onto a linked workbook: { path, expect }
let excelOpen = false; let pick = XL; let holdHost = null; let copy = null; // holdHost: { cmd, hit, go }; copy: the recovery copy of the PDF
const put = (at, bytes) => files.set(at, { bytes: Buffer.from(bytes), mtime: clock += 1000 });
const token = (at) => { const t = `t${tokens.size + 1}`; tokens.set(t, at); return { token: t, name: path.win32.basename(at), path: at }; };
const info = (at) => ({ mtime: files.get(at).mtime, size: files.get(at).bytes.length });
async function host(m) {
  if (holdHost && holdHost.cmd === m.cmd && (m.cmd !== 'saveFile' || m.ext === 'xlsx')) { const h = holdHost; holdHost = null; h.hit(); await h.until; }
  switch (m.cmd) {
    case 'fileToken': return files.has(m.path) ? token(m.path) : null;
    case 'open': return token(pick);
    case 'recoveryList': return copy ? [{ ...token(copy), id: 'r1', name: path.win32.basename(PDF), path: PDF, savedAt: Date.now() }] : [];
    case 'fileInfo': return files.has(m.path) ? { ...info(m.path), ...(/xlsx$/.test(m.path) ? { excelOpen } : {}) } : null;
    case 'save': if (!m.path) return null; put(m.path, Buffer.from(m.data, 'base64')); return { path: m.path, name: path.win32.basename(m.path), ...info(m.path) };
    case 'saveFile': {
      const to = m.path || (m.link ? pick : null);
      if (!/xlsx$/.test(to || '')) return null;
      if (m.path) sent.push({ path: to, expect: m.expect });
      if (m.path && excelOpen) throw new Error('is open in Excel.');
      if (m.path && m.expect && (files.get(to).mtime !== m.expect.mtime || files.get(to).bytes.length !== m.expect.size)) throw new Error('was changed on disk just now.');
      put(to, Buffer.from(m.data, 'base64'));
      return { path: to, name: path.win32.basename(to), ...info(to) };
    }
    default: return undefined;
  }
}
const holdAt = (cmd) => { const h = { cmd }; h.reached = new Promise((r) => { h.hit = r; }); h.until = new Promise((r) => { h.go = r; }); holdHost = h; return h; };

// The files in a zip, and one zipped again as Excel would (its first file compressed: unpacking it takes a moment).
function unzip(b) {
  const out = []; const n = b.readUInt16LE(b.length - 12); let at = b.readUInt32LE(b.length - 6);
  for (let i = 0; i < n; i++) {
    const [how, size, nl, xl, cl, from] = [b.readUInt16LE(at + 10), b.readUInt32LE(at + 20), b.readUInt16LE(at + 28), b.readUInt16LE(at + 30), b.readUInt16LE(at + 32), b.readUInt32LE(at + 42)];
    const start = from + 30 + b.readUInt16LE(from + 26) + b.readUInt16LE(from + 28);
    const data = b.subarray(start, start + size);
    out.push([b.toString('utf8', at + 46, at + 46 + nl), how ? zlib.inflateRawSync(data) : data]);
    at += 46 + nl + xl + cl;
  }
  return out;
}
function zip(list) {
  const parts = []; const dir = []; let at = 0;
  list.forEach(([name, data], i) => {
    const d = i ? data : zlib.deflateRawSync(data); const nm = Buffer.from(name);
    const h = Buffer.alloc(30); h.writeUInt32LE(0x04034b50, 0); h.writeUInt16LE(20, 4); h.writeUInt16LE(i ? 0 : 8, 8); h.writeUInt32LE(zlib.crc32(data), 14); h.writeUInt32LE(d.length, 18); h.writeUInt32LE(data.length, 22); h.writeUInt16LE(nm.length, 26);
    const c = Buffer.alloc(46); c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(20, 4); h.copy(c, 6, 4, 30); c.writeUInt32LE(at, 42);
    parts.push(h, nm, d); dir.push(c, nm); at += 30 + nm.length + d.length;
  });
  const cd = Buffer.concat(dir); const e = Buffer.alloc(22); e.writeUInt32LE(0x06054b50, 0); e.writeUInt16LE(list.length, 8); e.writeUInt16LE(list.length, 10); e.writeUInt32LE(cd.length, 12); e.writeUInt32LE(at, 16);
  return Buffer.concat([...parts, cd, e]);
}

(async () => {
  let failed = 0; let name = '';
  const check = (ok, what, got) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${what}${ok ? '' : `: ${JSON.stringify(got)}`}`); if (!ok) failed++; };
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const browser = await chromium.launch();
  try {
    const p = await (await browser.newContext({ viewport: { width: 1400, height: 900 } })).newPage();
    p.setDefaultTimeout(15000);
    p.on('pageerror', (e) => check(false, 'no page error', e.message));
    const asked = []; let answer = true;
    p.on('dialog', (d) => { asked.push(d.message()); return answer ? d.accept() : d.dismiss(); });
    await p.exposeFunction('__fakeHost', async (json) => { try { return JSON.stringify({ r: await host(JSON.parse(json)) ?? null }); } catch (e) { return JSON.stringify({ e: e.message }); } });
    await p.route('**/__file/*', (route) => { const f = files.get(tokens.get(route.request().url().split('/').pop())); return f ? route.fulfill({ status: 200, body: f.bytes, contentType: 'application/octet-stream' }) : route.fulfill({ status: 404 }); });
    await p.addInitScript(() => {
      window.planmarkWinHost = { postMessage: async (m) => { const r = JSON.parse(await window.__fakeHost(JSON.stringify(m))); if (r.e) throw new Error(r.e); return r.r ?? undefined; } };
      // Held once, where asked: unpacking a workbook (the `skip`th time from now), or turning one into text.
      const gate = { at: null, skip: 0, hit: false, go: null };
      window.__gate = gate;
      const wait = () => { gate.at = null; gate.hit = true; return new Promise((r) => { gate.go = r; }); };
      const Inflate = window.DecompressionStream;
      window.DecompressionStream = function held(format) {
        const real = new Inflate(format);
        if (format !== 'deflate-raw' || gate.at !== 'unpack' || gate.skip-- > 0) return real;
        const w = wait();
        const through = new TransformStream({ start: () => w });
        through.readable.pipeTo(real.writable).catch(() => {});
        return { writable: through.writable, readable: real.readable };
      };
      const read = FileReader.prototype.readAsDataURL;
      FileReader.prototype.readAsDataURL = function go(blob) {
        if (gate.at !== 'text') { read.call(this, blob); return; }
        blob.slice(0, 2).text().then(async (t) => { if (t === 'PK' && gate.at === 'text') await wait(); read.call(this, blob); });
      };
    });
    const hold = (at, skip = 0) => p.evaluate(([a, s]) => Object.assign(window.__gate, { at: a, skip: s, hit: false }), [at, skip]);
    const held = () => p.waitForFunction(() => window.__gate.hit);
    const release = async () => { await p.evaluate(() => window.__gate.go()); await p.waitForTimeout(700); };
    const show = async (at) => {
      const n = await p.evaluate(() => window.planmark.state.fileName);
      if (n === path.win32.basename(at)) return;
      await p.evaluate((f) => window.planmarkHost.open(f), token(at));
      await p.waitForFunction((w) => window.planmark.state.fileName === w && document.querySelector('.page canvas'), path.win32.basename(at));
      await p.waitForTimeout(300);
    };
    // PlanMark started with these PDFs open (the last one in front) and these links.
    const start = async (pdfs, links) => {
      await p.goto('http://127.0.0.1:8765/index.html');
      await p.evaluate((l) => { localStorage.setItem('planmark.excelLinks', JSON.stringify(l)); localStorage.removeItem('planmark.excelTaken'); localStorage.removeItem('planmark.excelUnsaved'); }, links);
      await p.reload();
      await p.waitForTimeout(700);
      if (await p.$('#recoverDlg[open]')) await p.click('#recoverDlg button[value="later"]');
      for (const at of pdfs) await show(at);
      if (await p.$('#recoverDlg[open]')) await p.click('#recoverDlg button[value="later"]');
      asked.length = 0; answer = true; sent = [];
    };
    const make = (per, id = 'l') => p.evaluate(async ([ipp, lid]) => {
      const { PDFDocument, PDFName } = await import('/vendor/pdf-lib.esm.min.js');
      const { exportPdf } = await import('/src/pdfio.js');
      const doc = await PDFDocument.create();
      doc.addPage([396, 306]).node.set(PDFName.of('UserUnit'), doc.context.obj(2));
      return [...await exportPdf(await doc.save(), [
        { id: 'v', type: 'viewport', pageScale: true, page: 0, rect: [0, 0, 396, 306], name: 'Page scale', color: '#868e96', scale: { inchesPerPt: ipp, display: 'ft', label: '1" = 25\'' } },
        { id: lid, type: 'measure', page: 0, pts: [[72, 150], [216, 150]], color: '#1c62b9', width: 1, comment: 'Field note' },
      ])];
    }, [per, id]);
    // The workbook a PDF's measurements make, by PlanMark's own link; then typed in, as saved by Excel.
    const book = (at, set) => p.evaluate(async ([b64, typed]) => {
      const { unzip: un, zipStore } = await import('/src/xlsx.js');
      const z = un(Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)));
      const d = new DOMParser().parseFromString(new TextDecoder().decode(await z.get('xl/worksheets/sheet1.xml')), 'application/xml');
      const row = [...d.getElementsByTagName('row')].find((r) => ['l', 'm'].includes(r.querySelector('c')?.textContent));
      const cell = (l) => [...row.children].find((e) => e.getAttribute('r').replace(/\d/g, '') === l);
      if (Array.isArray(typed)) return typed.map((l) => { const c = cell(l); return c?.querySelector('f')?.textContent ?? c?.textContent ?? null; });
      for (const [l, v] of Object.entries(typed)) {
        let c = cell(l);
        if (!c) { c = d.createElementNS(row.namespaceURI, 'c'); c.setAttribute('r', l + row.getAttribute('r')); row.append(c); }
        c.removeAttribute('t'); c.textContent = '';
        const el = (n, text) => { const e = d.createElementNS(row.namespaceURI, n); if (text != null) e.textContent = text; return e; };
        if (v[0] === '=') c.append(el('f', v.slice(1))); else { c.setAttribute('t', 'inlineStr'); const is = el('is'); is.append(el('t', v)); c.append(is); }
      }
      const out = [];
      for (const n of z.names) out.push([n, n === 'xl/worksheets/sheet1.xml' ? new TextEncoder().encode(new XMLSerializer().serializeToString(d)) : await z.get(n)]);
      let s = ''; for (const c of zipStore(out)) s += String.fromCharCode(c);
      return btoa(s);
    }, [files.get(at).bytes.toString('base64'), set]);
    // (with a file of its own in it, for "nothing else in the workbook is lost")
    const MINE = ['xl/mine.bin', Buffer.from('a sheet of my own')];
    const typed = async (at, set) => { const l = unzip(Buffer.from(await book(at, set), 'base64')); if (!l.some(([n]) => n === MINE[0])) l.push(MINE); return zip(l); };
    const mine = (at) => unzip(files.get(at).bytes).some(([n, d]) => n === MINE[0] && d.equals(MINE[1]));
    const look = async (ms = 1200) => { await p.evaluate(() => window.dispatchEvent(new Event('focus'))); await p.waitForTimeout(ms); };
    const chip = async () => (await p.isVisible('#xlChip') ? p.textContent('#xlChip') : null);
    const dlg = async () => { if (!await p.$('#xlDlg[open]')) await p.evaluate(() => window.planmarkHost.command('excelLink')); await p.waitForSelector('#xlDlg[open]'); };
    const done = () => p.click('#xlDlg button[value=cancel]');
    const run = (c) => p.evaluate((n) => window.planmarkHost.command(n), c);
    const comment = () => p.evaluate(() => window.planmark.state.items.find((i) => i.type === 'measure').comment || '');
    const edit = (patch, id = 'l') => p.evaluate(([i, x]) => window.planmark.editItemForTest(i, x), [id, patch]);
    const fixScale = async () => { await p.click('#pgScale'); await p.waitForSelector('#scaleDlg[open]'); await p.click('#scaleDlg button[value="ok"]'); };
    const links = () => p.evaluate(() => JSON.parse(localStorage.getItem('planmark.excelLinks') || '{}'));
    const SHORT = [[72, 150], [108, 150]]; // a quarter of the line

    // The PDFs and their workbooks: 100 ft, with a note, a formula and a file of the person's own.
    await p.goto('http://127.0.0.1:8765/index.html');
    const right = await make(600 / 72);
    const old = await make(300 / 72); // the same, but its scale measures 50 ft
    put(PDF2, await make(600 / 72, 'm'));
    const books = {};
    for (const [pdf, xl] of [[PDF, XL], [PDF2, XL2]]) {
      if (pdf === PDF) put(PDF, right);
      await start([pdf], {}); pick = xl;
      await dlg(); await p.click('#xlNew');
      await p.waitForFunction(() => /Linked to/.test(document.querySelector('#xlState').textContent));
      put(xl, await typed(xl, { N: 'Field note', P: '=F4*10' }));
      await look();
      books[xl] = await typed(xl, {});
    }
    // (`now`: the workbook has the note already, so there's nothing to take from it, only to write)
    const reset = async (pdf, { both = false, link = { [PDF]: XL, [PDF2]: XL2 } } = {}) => {
      put(PDF, pdf); put(XL, books[XL]); put(XL2, books[XL2]); excelOpen = false; pick = XL;
      await start(both ? [PDF2, PDF] : [PDF], link);
      await look(both ? 2000 : 1200);
      if (pdf === right) { put(XL, books[XL]); await look(); put(XL, books[XL]); }
      sent = [];
    };
    const only = process.argv[2] || '';
    const test = async (what, fn) => { if (!what.includes(only)) return; name = what; try { await fn(); } catch (e) { check(false, 'ran', e.message.split('\n')[0]); } };
    // The two places an update can be caught: while it's made from the workbook, and while it's turned into text.
    const PLACES = [['while it\'s made', 'unpack'], ['while it\'s sent to the app', 'text']];
    let got; let was;

    for (const [when, at] of PLACES) {
      await test(`Undo of a corrected scale ${when}`, async () => {
        await reset(old); was = files.get(XL).bytes;
        await hold(at); await fixScale(); await held();
        await p.keyboard.press('Control+z'); await p.waitForTimeout(200);
        await release(); await look();
        got = [sent.length, files.get(XL).bytes.equals(was), await chip()];
        check(same(got, [0, true, 'Excel: check the scale']), 'not sent, and held again', got);
        await p.keyboard.press('Control+Shift+z'); await p.waitForTimeout(2500);
        got = [await book(XL, ['F', 'N', 'P']), await chip(), mine(XL)];
        check(same(got, [['100', 'Field note', 'F4*10'], 'Excel linked', true]), 'and Redo lets it go on', got);
      });
      await test(`a go-ahead that no longer holds ${when}`, async () => {
        await reset(old); was = files.get(XL).bytes;
        await dlg(); await hold(at); await p.click('#xlAnyway'); await held();
        await edit({ pts: SHORT });
        await release(); await look();
        got = [sent.length, files.get(XL).bytes.equals(was), await chip()];
        check(same(got, [0, true, 'Excel: check the scale']), 'the old 50 ft isn\'t sent, nor the new length', got);
        await p.click('#xlAnyway'); await p.waitForTimeout(1000);
        got = [sent.length, (await book(XL, ['F']))[0], await p.evaluate(() => window.planmark.state.items.length)];
        check(same(got.slice(0, 2), [1, '12.5']), 'told again: the new length goes in', got);
      });
      await test(`a go-ahead, then the scale put right ${when}`, async () => {
        await reset(old); // (100 ft in the workbook, 50 on the drawing)
        await dlg(); await hold(at); await p.click('#xlAnyway'); await held();
        await done(); await fixScale();
        await p.evaluate(() => window.__gate.go()); await p.waitForTimeout(300);
        excelOpen = true; // (opened in Excel right after)
        got = [(await book(XL, ['F']))[0]]; await look(); got.push((await book(XL, ['F']))[0]);
        check(same(got, ['100', '100']), 'Excel shows 100 ft, not the 50 that was on its way', got);
      });
      await test(`unlinked ${when}`, async () => {
        await reset(right); was = files.get(XL).bytes;
        await dlg(); await hold(at, at === 'unpack' ? 1 : 0); await look(100); await held();
        await p.click('#xlUnlink');
        await release(); await look(3500);
        got = [sent.length, files.get(XL).bytes.equals(was), (await links())[PDF] ?? null, await chip()];
        check(same(got, [0, true, null, null]), 'nothing sent, and still unlinked', got);
      });
      await test(`linked to the same workbook again ${when}`, async () => {
        await reset(right);
        await dlg(); await hold(at, at === 'unpack' ? 1 : 0); await look(100); await held();
        await p.click('#xlUnlink');
        put(XL, await typed(XL, { N: 'Typed since', P: '=F4*99' }));
        await p.click('#xlExisting'); await p.waitForTimeout(500);
        got = [sent.length];
        await release(); await p.waitForTimeout(1500);
        got = [...got, sent.length, await book(XL, ['F', 'N', 'P']), await comment(), await chip(), mine(XL)];
        check(same(got, [0, 1, ['100', 'Typed since', 'F4*99'], 'Typed since', 'Excel linked', true]), 'only the new link\'s own update goes in, with what was typed', got);
      });
      await test(`another tab in front ${when}`, async () => {
        await reset(right, { both: true }); const was2 = files.get(XL2).bytes;
        await edit({ subject: 'Curb' });
        await hold(at, at === 'unpack' ? 1 : 0); await look(100); await held();
        was = files.get(XL).bytes;
        await run('nextTab'); await p.waitForFunction(() => window.planmark.state.fileName === 'Other.pdf');
        await release(); await look();
        got = [sent.filter((s) => s.path === XL).length, files.get(XL).bytes.equals(was), await chip(), unzip(files.get(XL2).bytes).length === unzip(was2).length, (await book(XL2, ['A', 'F']))];
        check(same(got, [0, true, 'Excel linked', true, ['m', '100']]), 'nothing sent to the first PDF\'s workbook, and the other\'s is its own', got);
        await show(PDF); await look();
        got = [await book(XL, ['A', 'D', 'F']), await chip()];
        check(same(got, [['l', 'Curb', '100'], 'Excel linked']), 'back in front: its workbook gets what it was waiting for', got);
      });
      await test(`closed and opened again at the wrong scale ${when}`, async () => {
        await reset(right); was = files.get(XL).bytes;
        await hold(at, at === 'unpack' ? 1 : 0); await look(100); await held();
        put(PDF, old);
        await run('closeTab'); await p.waitForSelector('.page canvas', { state: 'detached' });
        await show(PDF);
        await release(); await look();
        got = [sent.length, files.get(XL).bytes.equals(was), await chip()];
        check(same(got, [0, true, 'Excel: check the scale']), 'nothing sent, and held', got);
      });
    }

    await test('unlinked while the workbook is read', async () => {
      await reset(right);
      put(XL, await typed(XL, { N: 'Not for this PDF any more' })); was = files.get(XL).bytes;
      await dlg(); await hold('unpack'); await look(100); await held();
      await p.click('#xlUnlink');
      await release(); await look(1500);
      got = [await comment(), sent.length, files.get(XL).bytes.equals(was)];
      check(same(got, ['Field note', 0, true]), 'its changes don\'t come in, and nothing is sent', got);
    });
    await test('unlinked while the app is asked about the workbook', async () => {
      await reset(right); was = files.get(XL).bytes;
      await dlg(); const h = holdAt('fileInfo'); await look(100); await h.reached;
      await p.click('#xlUnlink'); h.go(); await look(1500);
      got = [sent.length, files.get(XL).bytes.equals(was)];
      check(same(got, [0, true]), 'nothing sent', got);
    });

    // ---- already sent: that one can't be called back, and nothing goes after it ----
    await test('unlinked once it\'s sent', async () => {
      await reset(right);
      await dlg(); const h = holdAt('saveFile'); await look(100); await h.reached;
      await edit({ subject: 'After' });
      await p.click('#xlUnlink'); h.go(); await look(3500);
      got = [sent.length, (await book(XL, ['D']))[0] === 'After', await chip(), (await links())[PDF] ?? null];
      check(same(got, [1, false, null, null]), 'the one sent is the last', got);
    });
    await test('changed once it\'s sent', async () => {
      await reset(old);
      await dlg(); const h = holdAt('saveFile'); await p.click('#xlAnyway'); await h.reached;
      await edit({ pts: SHORT }); h.go(); await look(2500);
      got = [sent.length, (await book(XL, ['F']))[0], await chip()];
      check(same(got, [1, '50', 'Excel: check the scale']), 'the go-ahead covered that one only: the new length is held', got);
    });
    await test('another tab in front once it\'s sent', async () => {
      await reset(right, { both: true });
      const h = holdAt('saveFile'); await look(100); await h.reached;
      await run('nextTab'); await p.waitForFunction(() => window.planmark.state.fileName === 'Other.pdf');
      h.go(); await look();
      const n = sent.filter((s) => s.path === XL).length;
      await show(PDF); await look();
      got = [n, sent.filter((s) => s.path === XL).length, await chip()];
      check(same(got, [1, 1, 'Excel linked']), 'known as written: not written again', got);
    });

    // ---- the workbook saved in Excel while an update of it is being made ----
    for (const [when, at] of PLACES) {
      for (const now of [false, true]) {
        await test(`saved in Excel ${when}${now ? ', and Update now pressed' : ''}`, async () => {
          await reset(right);
          await dlg(); await hold(at, at === 'unpack' ? 1 : 0); await look(100); await held();
          put(XL, await typed(XL, { N: 'New Excel note', P: '=F4*99' }));
          if (now) await p.click('#xlNow');
          await release(); await look(1800);
          got = [await book(XL, ['F', 'N', 'P']), await comment(), mine(XL), sent.every((s) => Number.isFinite(s.expect?.mtime) && Number.isFinite(s.expect?.size)), await chip()];
          check(same(got, [['100', 'New Excel note', 'F4*99'], 'New Excel note', true, true, 'Excel linked']), 'not written over: the note comes in, the formula stays', got);
        });
      }
    }
    await test('saved in Excel with the same size, and Update now pressed', async () => {
      await reset(right);
      await dlg(); await hold('text'); await look(100); await held();
      const b = await typed(XL, { P: '=F4*77' }); check(b.length === files.get(XL).bytes.length, 'the same size', [b.length, files.get(XL).bytes.length]);
      put(XL, b); await p.click('#xlNow');
      await release(); await look(1800);
      got = await book(XL, ['F', 'N', 'P']);
      check(same(got, ['100', 'Field note', 'F4*77']), 'not written over', got);
    });
    await test('opened in Excel, and Update now pressed', async () => {
      await reset(right);
      await dlg(); await hold('text'); await look(100); await held();
      excelOpen = true; was = files.get(XL).bytes; await p.click('#xlNow');
      await release(); await look();
      got = [files.get(XL).bytes.equals(was), await chip()];
      check(same(got, [true, 'Excel: close to update']), 'waits for Excel', got);
      excelOpen = false; await look(1800);
      got = [files.get(XL).bytes.equals(was), await chip()];
      check(same(got, [false, 'Excel linked']), 'and goes in once it\'s closed', got);
    });

    // ---- what came in from Excel, and the PDF closed without saving ----
    const reopen = async (ms = 1500) => {
      await run('closeTab'); await p.waitForSelector('.page canvas', { state: 'detached' });
      await show(PDF); await look(ms);
    };
    const both = async () => [(await book(XL, ['N']))[0], await comment()];
    const save = async () => { await run('save'); await p.waitForFunction(() => !window.planmark.state.dirty); await p.waitForTimeout(300); };
    await test('closed without saving a note from Excel', async () => {
      await reset(right);
      put(XL, await typed(XL, { D: 'Curb', N: 'From Excel', P: '=F4*99' })); await look(1500);
      check(same(await both(), ['From Excel', 'From Excel']), 'it comes in', await both());
      await reopen();
      got = [await both(), await book(XL, ['D', 'F', 'P']), await p.evaluate(() => window.planmark.state.dirty)];
      check(same(got, [['From Excel', 'From Excel'], ['Curb', '100', 'F4*99'], true]), 'still in the workbook, and on the markup again', got);
      await reopen();
      check(same(await both(), ['From Excel', 'From Excel']), 'and the time after that', await both());
      await p.keyboard.press('Control+z'); await look(2500);
      check(same(await both(), ['Field note', 'Field note']), 'Undo takes it back, in the workbook too', await both());
    });
    await test('closed without saving, while Excel still has the workbook open', async () => {
      await reset(right); excelOpen = true;
      put(XL, await typed(XL, { N: 'From Excel' })); await look(1500);
      await reopen();
      check(same(await both(), ['From Excel', 'From Excel']), 'on the markup again', await both());
      excelOpen = false; await look(2000);
      check(same(await both(), ['From Excel', 'From Excel']), 'and kept once Excel closes it', await both());
    });
    await test('PlanMark closed without saving a note from Excel', async () => {
      await reset(right);
      put(XL, await typed(XL, { N: 'From Excel' })); await look(1500);
      await p.reload(); await p.waitForTimeout(700);
      if (await p.$('#recoverDlg[open]')) await p.click('#recoverDlg button[value="later"]');
      await show(PDF); await look(1500);
      check(same(await both(), ['From Excel', 'From Excel']), 'still in both', await both());
    });
    await test('a note cleared in Excel, and closed without saving', async () => {
      await reset(right);
      put(XL, await typed(XL, { N: '' })); await look(1500);
      await reopen();
      check(same((await both()).map((x) => x || ''), ['', '']), 'stays cleared', await both());
    });
    await test('saved, then changed here', async () => {
      await reset(right);
      put(XL, await typed(XL, { N: 'From Excel' })); await look(1500);
      await save(); await edit({ comment: 'Changed here' }); await look(2000);
      await save(); await reopen();
      check(same(await both(), ['Changed here', 'Changed here']), 'the older note from Excel doesn\'t come back', await both());
    });
    await test('saved, and changed since without saving', async () => {
      await reset(right);
      put(XL, await typed(XL, { N: 'From Excel' })); await look(1500);
      await save(); await edit({ comment: 'Changed here' }); await look(2000);
      await reopen(2500);
      check(same(await both(), ['From Excel', 'From Excel']), 'back to what was saved, in both', await both());
    });
    await test('opened again and saved while the workbook is out of reach', async () => {
      await reset(right);
      put(XL, await typed(XL, { N: 'From Excel' })); await look(1500);
      const away = files.get(XL); files.delete(XL);
      await reopen(); await edit({ subject: 'Curb' }); await save();
      files.set(XL, away); await look(2500);
      check(same(await both(), ['From Excel', 'From Excel']), 'comes in once it\'s back', await both());
    });
    await test('typed in Excel while a change it brought isn\'t saved, then closed', async () => {
      await reset(right);
      put(XL, await typed(XL, { N: 'First' })); await look(1500);
      await run('closeTab'); await p.waitForSelector('.page canvas', { state: 'detached' });
      put(XL, await typed(XL, { N: 'Second' }));
      await show(PDF); await look(1500);
      check(same(await both(), ['Second', 'Second']), 'the latest one', await both());
    });

    await test('changed here since it came in, unsaved, and the PDF loaded afresh', async () => {
      await reset(right); excelOpen = true;
      put(XL, await typed(XL, { N: 'From Excel' })); await look(1500);
      await edit({ comment: 'Changed here' });
      const seen = await p.evaluateHandle(() => window.planmark.state.pdf);
      await p.click('.thumb', { button: 'right' }); await p.click('[data-act="rotR"]');
      await p.waitForFunction((d) => window.planmark.state.pdf !== d, seen); await look(2000);
      excelOpen = false; await look(2000);
      check(same(await both(), ['Changed here', 'Changed here']), 'the newer one stays', await both());
    });

    // (the workbook out of reach, and back)
    const away = () => { const f = files.get(XL); files.delete(XL); return () => files.set(XL, f); };
    const cell = async () => (await book(XL, ['N']))[0];
    for (const [when, synced] of [['', true], [', while Excel has the workbook open', false]]) {
      await test(`closed without saving, then the PDF opens read-only${when}`, async () => {
        await reset(right); excelOpen = !synced;
        put(XL, await typed(XL, { N: 'From Excel' })); await look(1500);
        const back = away(); await reopen(300);
        await p.evaluate(() => { window.planmark.state.readOnly = true; }); back(); await look(1500);
        excelOpen = false; await look(2000);
        got = [await cell(), await comment(), await chip()];
        check(same(got, ['From Excel', 'Field note', 'Excel link: problem']), 'the workbook is left as it is, and it says so', got);
        await p.evaluate(() => { window.planmark.state.readOnly = false; }); await look(1500);
        check(same(await both(), ['From Excel', 'From Excel']), 'and it comes in once the PDF can be changed', await both());
      });
    }
    const relink = async () => { await dlg(); await p.click('#xlExisting'); await p.waitForTimeout(1500); await done(); await look(1500); };
    const unlink = async () => { await dlg(); await p.click('#xlUnlink'); await done(); };
    for (const again of [false, true]) {
      await test(`unlinked, changed and saved here${again ? ', PlanMark started again' : ''}, then linked again`, async () => {
        await reset(right);
        put(XL, await typed(XL, { N: 'From Excel' })); await look(1500);
        await unlink(); await edit({ comment: 'Newer note' }); await save();
        if (again) { await p.reload(); await p.waitForTimeout(700); await show(PDF); }
        await relink();
        check(same(await both(), ['Newer note', 'Newer note']), 'the newer note stays', await both());
      });
    }
    await test('unlinked while Excel has the workbook open, changed and saved here, then linked again', async () => {
      await reset(right); excelOpen = true;
      put(XL, await typed(XL, { N: 'From Excel' })); await look(1500);
      await unlink(); await edit({ comment: 'Newer note' }); await save();
      excelOpen = false; await relink();
      check(same(await both(), ['Newer note', 'Newer note']), 'the newer note stays', await both());
      await unlink(); put(XL, await typed(XL, { N: 'Typed since' })); await relink();
      check(same(await both(), ['Typed since', 'Typed since']), 'and one typed in Excel since comes in', await both());
    });
    await test('unlinked, closed without saving, then linked again', async () => {
      await reset(right);
      put(XL, await typed(XL, { N: 'From Excel' })); await look(1500);
      await unlink(); await reopen(); await relink();
      check(same(await both(), ['From Excel', 'From Excel']), 'the note from Excel isn\'t lost', await both());
    });
    for (const [what, first] of [['twice in Excel', () => typed(XL, { N: 'First' })], ['here, then in Excel', null]]) {
      await test(`changed ${what}, closed without saving, and another change before the workbook is read`, async () => {
        await reset(right);
        if (first) put(XL, await first()); else await edit({ comment: 'Typed here' });
        await look(1500);
        put(XL, await typed(XL, { N: 'Second' })); await look(1500);
        const back = away(); await reopen();
        await edit({ subject: 'Curb' }); back(); await look(2500);
        check(same(await both(), ['Second', 'Second']), 'the latest note from Excel comes in', await both());
      });
    }
    const recover = async () => {
      await p.reload(); await p.click('#recoverDlg[open] button[value="ok"]'); copy = null; await p.waitForSelector('.page canvas'); await look(2000);
    };
    await test('crashed after two notes from Excel, and work from before them brought back', async () => {
      await reset(right);
      put(XL, await typed(XL, { N: 'First' })); await look(1500);
      put(XL, await typed(XL, { N: 'Second' })); await look(1500);
      put('C:\\Recovery\\r1.pdf', right); copy = 'C:\\Recovery\\r1.pdf'; await recover();
      check(same(await both(), ['Second', 'Second']), 'the latest note from Excel comes in', await both());
    });
    await test('crashed after a note from Excel was changed here, and that work brought back', async () => {
      await reset(right); await edit({ comment: 'Newer note' }); await save();
      const newer = files.get(PDF).bytes;
      await reset(right); excelOpen = true;
      put(XL, await typed(XL, { N: 'From Excel' })); await look(1500);
      await edit({ comment: 'Newer note' }); await look(500);
      put('C:\\Recovery\\r1.pdf', newer); copy = 'C:\\Recovery\\r1.pdf'; await recover();
      excelOpen = false; await look(2000);
      check(same(await both(), ['Newer note', 'Newer note']), 'the newer note stays', await both());
    });
    await test('opened again, then changed and saved here before the workbook is read', async () => {
      await reset(right);
      put(XL, await typed(XL, { N: 'From Excel' })); await look(1500);
      const back = away(); await reopen();
      await edit({ comment: 'Newer note' }); await save(); back(); await look(2500);
      check(same(await both(), ['Newer note', 'Newer note']), 'the newer note stays', await both());
    });
    await test('turned and saved at once, then changed in another app', async () => {
      await reset(right);
      put(XL, await typed(XL, { N: 'From Excel' })); await look(1500);
      const back = away();
      const seen = await p.evaluateHandle(() => window.planmark.state.pdf);
      await p.click('.thumb', { button: 'right' }); await p.click('[data-act="rotR"]');
      await p.waitForFunction((d) => window.planmark.state.pdf !== d, seen); await save(); back(); await look(1500);
      check(same(await p.evaluate(() => JSON.parse(localStorage.getItem('planmark.excelUnsaved') || '{}')), {}), 'nothing is left to bring in again', await p.evaluate(() => localStorage.getItem('planmark.excelUnsaved')));
    });

    // ---- making a link: for the PDF it was asked for ----
    await test('a new workbook, with another tab in front before it\'s made', async () => {
      await reset(right, { both: true, link: {} }); files.delete(XL);
      await dlg(); await hold('text'); await p.click('#xlNew'); await held();
      await show(PDF2); // (opened from the desktop: the window's keys don't reach it now)
      await release();
      got = [files.has(XL), await links(), asked.length];
      check(same(got, [false, {}, 1]), 'none made, none linked, and it says so', got);
    });
    await test('a new workbook, changed before it\'s made', async () => {
      await reset(right, { link: {} }); files.delete(XL);
      await dlg(); await hold('text'); await p.click('#xlNew'); await held();
      await edit({ pts: SHORT }); await release();
      got = [files.has(XL), await links(), asked.length];
      check(same(got, [false, {}, 1]), 'the old quantity isn\'t saved, and it says so', got);
      await p.click('#xlNew'); await p.waitForTimeout(1000);
      check((await book(XL, ['F']))[0] === '25', 'tried again: the new one is', await book(XL, ['F']));
    });
    await test('a new workbook, changed while its place is picked', async () => {
      await reset(right, { link: {} }); files.delete(XL);
      await dlg(); const h = holdAt('saveFile'); await p.click('#xlNew'); await h.reached;
      await edit({ pts: SHORT }); h.go(); await p.waitForTimeout(500); await look(1500);
      got = [(await links())[PDF], (await book(XL, ['F']))[0]];
      check(same(got, [XL, '25']), 'linked, and the change goes in after', got);
    });
    await test('an existing workbook, with another tab in front while it\'s picked', async () => {
      await reset(right, { both: true, link: {} }); was = files.get(XL).bytes;
      await dlg(); const h = holdAt('open'); await p.click('#xlExisting'); await h.reached;
      await show(PDF2); // (opened from the desktop: the window's keys don't reach it now)
      h.go(); await look(1500);
      got = [await links(), files.get(XL).bytes.equals(was), asked.length, /nothing was linked/.test(asked[0] || '')];
      check(same(got, [{}, true, 1, true]), 'not linked to the one now in front, and it says so', got);
    });
    await done().catch(() => {});
  } finally { await browser.close(); }
  console.log(failed ? `${failed} FAILED` : 'All passed');
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
