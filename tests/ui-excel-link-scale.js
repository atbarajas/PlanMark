// UI check: the Excel link and a scale that isn't what it's called (see ui-scale-doubt.js). A workbook that
// was right isn't written over with quantities at such a scale: not when the PDF opens, not by itself, not
// by Update now or by linking it again. What's typed in Excel still comes in. It goes on by itself once the
// scale is put right, or for just those quantities when told to. A pretend desktop app keeps the files.
// Run with serve.py running: node tests/ui-excel-link-scale.js [folder to keep a picture of the window in]
const { chromium } = require('playwright');
const path = require('path');

const PDF = 'C:\\Work\\Plan.pdf';
const XL = 'C:\\Work\\Plan - takeoff.xlsx';
const files = new Map();
const tokens = new Map();
let clock = 1000; let writes = 0; let slow = 0; let excelOpen = false;
const put = (at, bytes) => files.set(at, { bytes: Buffer.from(bytes), mtime: clock += 1000 });
const token = (at) => { const t = `t${tokens.size + 1}`; tokens.set(t, at); return { token: t, name: path.win32.basename(at), path: at }; };
async function host(m) {
  switch (m.cmd) {
    case 'fileToken': return files.has(m.path) ? token(m.path) : null;
    case 'open': return token(XL);
    case 'fileInfo': { const f = files.get(m.path); return f ? { mtime: f.mtime, size: f.bytes.length, ...(m.path === XL ? { excelOpen } : {}) } : null; }
    case 'saveFile': {
      const to = m.path || (m.link ? XL : null);
      if (to !== XL) return null;
      if (slow) await new Promise((r) => setTimeout(r, slow));
      if (m.path && m.expect && files.get(to).mtime !== m.expect.mtime) throw new Error('was changed on disk just now.');
      put(to, Buffer.from(m.data, 'base64'));
      writes++;
      return { path: to, name: path.win32.basename(to), mtime: files.get(to).mtime, size: files.get(to).bytes.length };
    }
    default: return undefined;
  }
}

(async () => {
  let failed = 0;
  const check = (ok, what, got) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}${ok ? '' : `: ${JSON.stringify(got)}`}`); if (!ok) failed++; };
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
    });
    // PlanMark started (again) with the PDF open.
    const start = async () => {
      await p.goto('http://127.0.0.1:8765/index.html');
      await p.waitForTimeout(800);
      if (await p.$('#recoverDlg[open]')) await p.click('#recoverDlg button[value="later"]');
      await p.evaluate((f) => window.planmarkHost.open(f), token(PDF));
      await p.waitForSelector('.page canvas', { state: 'attached' });
      await p.waitForTimeout(500);
      if (await p.$('#recoverDlg[open]')) await p.click('#recoverDlg button[value="later"]');
      asked.length = 0;
    };
    // An 11 × 8.5 in sheet in units of 2 points: a line 4 in long (100 ft at 1" = 25'), an area 2 in square and a count.
    const make = (per) => p.evaluate(async (ipp) => {
      const { PDFDocument, PDFName } = await import('/vendor/pdf-lib.esm.min.js');
      const { exportPdf } = await import('/src/pdfio.js');
      const doc = await PDFDocument.create();
      doc.addPage([396, 306]).node.set(PDFName.of('UserUnit'), doc.context.obj(2));
      const on = (id, type, pts, more) => ({ id, type, page: 0, pts, color: '#1c62b9', width: 1, ...more });
      return [...await exportPdf(await doc.save(), [
        { id: 'v', type: 'viewport', pageScale: true, page: 0, rect: [0, 0, 396, 306], name: 'Page scale', color: '#868e96', scale: { inchesPerPt: ipp, display: 'ft', label: '1" = 25\'' } },
        on('l', 'measure', [[72, 150], [216, 150]]), on('n', 'count', [[40, 40]], { name: 'Tree' }), on('ai', 'measure', [[72, 90], [216, 90]], { unsure: true }),
      ])];
    }, per);
    // The workbook: what's in cells of the line's row, by column letter.
    const cells = (cols) => p.evaluate(async ([b64, letters]) => {
      const { unzip } = await import('/src/xlsx.js');
      const z = unzip(Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)));
      const x = new DOMParser().parseFromString(new TextDecoder().decode(await z.get('xl/worksheets/sheet1.xml')), 'application/xml');
      const row = [...x.getElementsByTagName('row')].find((r) => r.querySelector('c')?.textContent === 'l');
      return letters.map((l) => { const c = [...row.children].find((e) => e.getAttribute('r').replace(/\d/g, '') === l); return c?.querySelector('f')?.textContent ?? c?.textContent ?? null; });
    }, [files.get(XL).bytes.toString('base64'), cols]);
    // Typed in Excel in the line's row, and saved: { column letter: text, or =formula }.
    const excel = async (typed) => put(XL, Buffer.from(await p.evaluate(async ([b64, set]) => {
      const { unzip, zipStore } = await import('/src/xlsx.js');
      const z = unzip(Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)));
      const out = [];
      for (const n of z.names) {
        let t = await z.get(n);
        if (n === 'xl/worksheets/sheet1.xml') {
          const d = new DOMParser().parseFromString(new TextDecoder().decode(t), 'application/xml');
          const row = [...d.getElementsByTagName('row')].find((r) => r.querySelector('c')?.textContent === 'l');
          const at = row.getAttribute('r');
          for (const [l, v] of Object.entries(set)) {
            let c = [...row.children].find((e) => e.getAttribute('r') === l + at);
            if (!c) { c = d.createElementNS(row.namespaceURI, 'c'); c.setAttribute('r', l + at); row.append(c); }
            c.removeAttribute('t'); c.textContent = '';
            const el = (name, text) => { const e = d.createElementNS(row.namespaceURI, name); if (text != null) e.textContent = text; return e; };
            if (v[0] === '=') c.append(el('f', v.slice(1)));
            else { c.setAttribute('t', 'inlineStr'); const is = el('is'); is.append(el('t', v)); c.append(is); }
          }
          t = new TextEncoder().encode(new XMLSerializer().serializeToString(d));
        }
        out.push([n, t]);
      }
      let s = ''; for (const c of zipStore(out)) s += String.fromCharCode(c);
      return btoa(s);
    }, [files.get(XL).bytes.toString('base64'), typed]), 'base64'));
    const chip = () => p.textContent('#xlChip');
    const dlg = async () => { if (!await p.$('#xlDlg[open]')) await p.evaluate(() => window.planmarkHost.command('excelLink')); await p.waitForSelector('#xlDlg[open]'); };
    const done = () => p.click('#xlDlg button[value=cancel]');
    const comment = () => p.evaluate(() => window.planmark.state.items.find((i) => i.id === 'l').comment || '');
    const edit = (id, patch) => p.evaluate(([i, x]) => window.planmark.editItemForTest(i, x), [id, patch]);
    const look = 4500; // longer than between two looks at the workbook

    await p.goto('http://127.0.0.1:8765/index.html');
    const right = await make(600 / 72);
    const old = await make(300 / 72); // the same, but its scale measures 50 ft

    // ---- a right scale: linked, with something of the person's own in the workbook ----
    put(PDF, right);
    await start();
    await dlg();
    await p.click('#xlNew');
    await p.waitForFunction(() => /Linked to/.test(document.querySelector('#xlState').textContent));
    await done();
    await excel({ N: 'Field note', P: '=F4*10' });
    await p.waitForTimeout(look);
    let got = [asked.length, await cells(['F', 'N', 'P']), await comment(), await chip()];
    check(same(got, [0, ['100', 'Field note', 'F4*10'], 'Field note', 'Excel linked']), 'a right scale: 100 ft in the workbook, nothing asked', got);

    // ---- the PDF with the scale from before, opened where that one was: without closing PlanMark, then with ----
    put(PDF, old);
    writes = 0;
    await p.evaluate(() => window.planmarkHost.command('closeTab'));
    await p.waitForSelector('.page canvas', { state: 'detached' });
    check(asked.length === 1 && /save/i.test(asked[0]), 'closing it asks only about the note from Excel, not saved in the PDF', asked);
    asked.length = 0;
    await p.evaluate((f) => window.planmarkHost.open(f), token(PDF));
    await p.waitForSelector('.page canvas', { state: 'attached' });
    await p.waitForTimeout(look);
    got = [asked.length, writes, await chip()];
    check(same(got, [0, 0, 'Excel: check the scale']), 'closed and opened again at the wrong scale: not written, and the chip says why', got);
    let was = files.get(XL).bytes; writes = 0;
    await start();
    await p.waitForTimeout(look);
    got = [asked.length, writes, files.get(XL).bytes.equals(was), await chip()];
    check(same(got, [0, 0, true, 'Excel: check the scale']), 'opened at the wrong scale: the workbook stays as it was, and the chip says why', got);
    await edit('l', { subject: 'Curb' });
    await p.evaluate(() => window.dispatchEvent(new Event('focus')));
    await p.waitForTimeout(look);
    await dlg();
    await p.click('#xlNow'); await p.waitForTimeout(500);
    got = [asked.length, writes, await p.textContent('#xlState'), await p.isVisible('#xlAnyway'), await p.isVisible('#xlCheck')];
    check(same([...got.slice(0, 2), ...got.slice(3)], [0, 0, true, true]) && /Not being updated: 1 measurement is/.test(got[2]), 'an edit, coming back to PlanMark and Update now: still not written, no questions, and the window says one is wrong', got);
    if (process.argv[2]) await p.locator('#xlDlg').screenshot({ path: path.join(process.argv[2], 'excel link held.png') });
    await done();

    // Typed in Excel meanwhile: it comes in, once, and stays in the workbook.
    await excel({ N: 'Second note' });
    was = files.get(XL).bytes;
    await p.waitForTimeout(look);
    got = [await comment(), writes, files.get(XL).bytes.equals(was)];
    check(same(got, ['Second note', 0, true]), 'changes made in Excel still come in', got);
    await edit('l', { comment: 'Changed here' });
    put(XL, was); // (saved in Excel again, with the same note)
    await p.waitForTimeout(look);
    check(await comment() === 'Changed here', 'and aren\'t taken again over a later change here', await comment());

    // Unlinked, then linked to it again.
    await dlg();
    await p.click('#xlUnlink');
    await p.click('#xlExisting'); await p.waitForTimeout(1500);
    got = [writes, await p.textContent('#xlState')];
    check(got[0] === 0 && /Not being updated/.test(got[1]) && await comment() === 'Changed here', 'linked again: still not written, and the later change here stays', got);

    // ---- told to go on: just these quantities ----
    await p.click('#xlAnyway'); await p.waitForTimeout(1000);
    got = [asked.length, writes, await cells(['F', 'N', 'P']), await p.evaluate(() => !!document.querySelector('#xlAnyway').parentElement.offsetHeight)];
    check(same(got, [0, 1, ['50', 'Changed here', 'F4*10'], false]), 'Update the workbook anyway: written, with what\'s the person\'s kept', got);
    await done();
    await edit('l', { subject: 'Gutter' }); await p.waitForTimeout(look);
    got = [writes, await cells(['D', 'F']), await chip()];
    check(same(got, [2, ['Gutter', '50'], 'Excel linked']), 'other changes go in without asking again', got);
    await edit('l', { pts: [[72, 150], [144, 150]] }); await p.waitForTimeout(look);
    got = [writes, await cells(['F']), await chip()];
    check(same(got, [2, ['50'], 'Excel: check the scale']), 'its length changed: held again, though it\'s still one', got);
    await p.keyboard.press('Control+z'); await p.waitForTimeout(look);
    check(writes === 2 && await chip() === 'Excel: check the scale', 'and Undo doesn\'t bring the go-ahead back', [writes, await chip()]);

    // ---- put right: goes on by itself (slowly: looked at while it's still being written) ----
    slow = 5000;
    await p.click('#pgScale'); await p.waitForSelector('#scaleDlg[open]'); await p.click('#scaleDlg button[value="ok"]');
    await p.waitForTimeout(2500);
    await p.evaluate(() => window.dispatchEvent(new Event('focus'))); // (looks at the workbook again)
    await dlg();
    got = [writes, await chip(), await p.isVisible('#xlAnyway'), /Not being updated/.test(await p.textContent('#xlState'))];
    check(same(got, [2, 'Excel linked', false, false]), 'while that\'s being written: no longer held, and the window opens', got);
    await done();
    await p.waitForTimeout(look);
    slow = 0;
    got = [asked.length, writes, await cells(['F', 'N', 'P']), await chip()];
    check(same(got, [0, 3, ['100', 'Changed here', 'F4*10'], 'Excel linked']), 'the scale put right: 100 ft, written by itself', got);
    await p.keyboard.press('Control+z'); await p.waitForTimeout(look);
    got = [writes, await cells(['F']), await chip()];
    check(same(got, [3, ['100'], 'Excel: check the scale']), 'that undone: held again', got);
    await p.keyboard.press('Control+Shift+z'); await p.waitForTimeout(look);
    check(await chip() === 'Excel linked', 'and done again: goes on', await chip());

    // ---- a change made while the workbook is being written isn't lost ----
    slow = 2500;
    await edit('l', { subject: 'First' }); await p.waitForTimeout(2200);
    await edit('l', { subject: 'Last' }); await p.waitForTimeout(9000);
    slow = 0;
    check(same(await cells(['D']), ['Last']), 'a change made while it\'s being written goes in after', await cells(['D']));

    // ---- a go-ahead is for this time only ----
    put(PDF, old);
    await start(); await p.waitForTimeout(look);
    await dlg(); await p.click('#xlAnyway'); await p.waitForTimeout(1000);
    const n = writes;
    await start(); await p.waitForTimeout(look);
    got = [writes - n, await chip()];
    check(same(got, [0, 'Excel: check the scale']), 'PlanMark started again: held again', got);

    // ---- a new workbook at the wrong scale: asked first ----
    await dlg(); await p.click('#xlUnlink');
    files.delete(XL); answer = false; asked.length = 0;
    await p.click('#xlNew'); await p.waitForTimeout(500);
    got = [asked.length, files.has(XL), await p.textContent('#xlState')];
    check(got[0] === 1 && !got[1] && /isn't linked/.test(got[2]) && /^1 measurement is/.test(asked[0]), 'a new workbook: asks (the AI line and the count aren\'t in it), and Cancel makes none and links nothing', [got, asked]);
    answer = true;
    await p.click('#xlNew'); await p.waitForTimeout(1500);
    await done(); await p.waitForTimeout(look);
    got = [same(await cells(['F']), ['50']), await chip()];
    check(same(got, [true, 'Excel linked']), 'made anyway: linked, and not asked about again', got);
  } finally { await browser.close(); }
  console.log(failed ? `${failed} FAILED` : 'All passed');
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
