// UI check: adding revisions to a drawing set stamps every old one SUPERSEDED, and only old ones: one
// at a time, several at once, a new set with several, an older one added later, as their own files or
// in one PDF. Also ⋯ › Stamp old revisions, and that a failed save changes nothing.
// Run with serve.py running: node tests/ui-set-revisions.js
const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');

// A small PDF: one page per [sheet number, revision].
function pdf(pages) {
  const o = [null, '<</Type/Catalog/Pages 2 0 R>>', `<</Type/Pages/Count ${pages.length}/Kids[${pages.map((_, i) => `${3 + i * 2} 0 R`).join(' ')}]>>`];
  const F = 3 + pages.length * 2;
  pages.forEach(([n, r], i) => {
    const s = `BT /F 18 Tf 500 40 Td (SHEET ${n}) Tj 0 -20 Td (${r === '' ? '' : `REV ${r}`}) Tj ET 100 100 300 200 re S`;
    o.push(`<</Type/Page/Parent 2 0 R/MediaBox[0 0 792 612]/Resources<</Font<</F ${F} 0 R>>>>/Contents ${4 + i * 2} 0 R>>`, `<</Length ${s.length}>>stream\n${s}\nendstream`);
  });
  o.push('<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>');
  let b = '%PDF-1.4\n';
  const at = [];
  for (let i = 1; i < o.length; i++) { at.push(b.length); b += `${i} 0 obj\n${o[i]}\nendobj\n`; }
  const st = b.length;
  return `${b}xref\n0 ${o.length}\n0000000000 65535 f \n${at.map((v) => `${String(v).padStart(10, '0')} 00000 n \n`).join('')}trailer<</Size ${o.length}/Root 1 0 R>>\nstartxref\n${st}\n%%EOF`;
}

let failed = 0;
const same = (a, b, what) => { const ok = JSON.stringify(a) === JSON.stringify(b); console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}${ok ? '' : `\n     got  ${JSON.stringify(a)}\n     want ${JSON.stringify(b)}`}`); if (!ok) failed++; };

(async () => {
  const root = fs.mkdtempSync(path.join(__dirname, '.tmp-set-'));
  const browser = await chromium.launch();
  async function open(name, set, files = {}) {
    const dir = path.join(root, name);
    fs.mkdirSync(dir);
    for (const [f, p] of Object.entries(files)) fs.writeFileSync(path.join(dir, f), pdf(p), 'latin1');
    const setPath = path.join(dir, 'S.planmarkset');
    const page = await (await browser.newContext({ viewport: { width: 1400, height: 900 } })).newPage();
    page.setDefaultTimeout(15000);
    const said = [];
    page.on('pageerror', (e) => { console.log(`page error (${name}):`, e.message); failed++; });
    page.on('dialog', (d) => { said.push(d.message()); return d.accept(d.type() === 'prompt' ? d.defaultValue() || 'S' : undefined); });
    if (set) { fs.writeFileSync(setPath, JSON.stringify(set)); await page.addInitScript((p) => localStorage.setItem('planmark.recentSets', JSON.stringify([p])), setPath); }
    await page.goto('http://127.0.0.1:8765/index.html');
    await page.waitForTimeout(800);
    if (await page.$('#recoverDlg[open]')) await page.click('#recoverDlg button[value="later"]');
    await page.evaluate((s) => { window.__devSetPath = s; }, setPath);
    await page.click('[data-ltab="sets"]');
    const t = { page, dir, setPath, said, first: !set };
    if (set) await page.click('#dsRecent li[data-path] .rcn');
    // Add drawings (the first time: New set). before(): changes in the window before Add.
    t.add = async (files, before) => {
      const paths = Object.entries(files).map(([f, p]) => { const q = path.join(dir, f); fs.writeFileSync(q, Buffer.isBuffer(p) ? p : pdf(p), 'latin1'); return q; });
      await page.evaluate((f) => { window.__devPick = () => f; document.querySelector('#hint').textContent = ''; }, paths);
      await page.click(t.first ? '#dsNew' : '#dsAdd');
      t.first = false;
      await page.waitForSelector('#addDlg[open]');
      await page.uncheck('#daReport', { force: true }).catch(() => {});
      await before?.();
      const n = said.length;
      await page.click('#addDlg button[value="ok"]');
      while (!/^Added/.test(await page.$eval('#hint', (h) => h.textContent)) && said.length === n) await page.waitForTimeout(50);
      await page.waitForTimeout(300);
    };
    // Every version in the set file: [number, rev, page, stamps on its page in the PDF on disk], oldest first.
    t.state = async () => {
      const out = [];
      for (const s of JSON.parse(fs.readFileSync(setPath, 'utf8')).sheets) for (const v of s.versions) {
        const bytes = [...fs.readFileSync(path.join(dir, v.file))];
        out.push([s.number, v.rev, v.page, await page.evaluate(async ([b, pn]) => {
          const { importPdf } = await import('/src/pdfio.js');
          return (await importPdf(new Uint8Array(b), () => '#000')).items.filter((i) => i.superseded && i.page === pn).length;
        }, [bytes, v.page])]);
      }
      return out;
    };
    return t;
  }
  const r = (n, ...revs) => Object.fromEntries(revs.map((v) => [`${n} Rev ${v}.pdf`, [[n, v]]]));
  const merge = (t) => () => t.page.check('#daMerge');
  const cases = {
    one: async () => {
      const t = await open('one');
      await t.add(r('C-101', 0)); await t.add(r('C-101', 1));
      same(await t.state(), [['C-101', '0', 0, 1], ['C-101', '1', 0, 0]], 'one new revision: the old one is stamped');
    },
    two: async () => {
      const t = await open('two');
      await t.add(r('C-101', 0)); await t.add(r('C-101', 2, 1));
      same(await t.state(), [['C-101', '0', 0, 1], ['C-101', '1', 0, 1], ['C-101', '2', 0, 0]], 'two at once: both old ones are stamped');
    },
    // An old sheet certified against markups: the new one is added, and the old file isn't touched.
    certified: async () => {
      const t = await open('certified');
      const old = Buffer.from(await t.page.evaluate(async (text) => {
        const S = await import('/src/sign.js');
        const host = async (m) => (await (await fetch('/__host', { method: 'POST', body: JSON.stringify(m) })).json()).result;
        const b64 = (u) => btoa(Array.from(u, (c) => String.fromCharCode(c)).join(''));
        let ids = await host({ cmd: 'idList' });
        if (!ids.length) { await host({ cmd: 'idCreate', name: 'Test Engineer' }); ids = await host({ cmd: 'idList' }); }
        const prep = await S.prepareSignature(new TextEncoder().encode(text), { page: 0, rect: [40, 540, 200, 590], name: 'Test Engineer', look: { lines: ['Signed'] }, lock: 'certify2' });
        const { cms } = await host({ cmd: 'sign', id: ids[0].id, data: b64(prep.toSign) });
        return [...S.fillSignature(prep, Uint8Array.from(atob(cms), (c) => c.charCodeAt(0)))];
      }, pdf([['C-101', 0]])));
      await t.add({ 'C-101 Rev 0.pdf': old }); await t.add(r('C-101', 1));
      same(await t.state(), [['C-101', '0', 0, 0], ['C-101', '1', 0, 0]], 'a certified old sheet isn\'t stamped, and the new one is added');
      same(fs.readFileSync(path.join(t.dir, 'C-101 Rev 0.pdf')).equals(old), true, 'its file is as it was');
      same(/not stamped, as it would break the signature: C-101 Rev 0/.test(await t.page.$eval('#hint', (h) => h.textContent)), true, 'and it says so');
    },
    twoMerged: async () => {
      const t = await open('twoMerged');
      await t.add(r('C-101', 0)); await t.add(r('C-101', 1, 2), merge(t));
      same(await t.state(), [['C-101', '0', 2, 1], ['C-101', '1', 1, 1], ['C-101', '2', 0, 0]], 'two at once in one PDF: newest on top, both old ones stamped');
    },
    fresh: async () => {
      const t = await open('fresh');
      let adds;
      await t.add({ ...r('C-101', 0, 1), 'C-102.pdf': [['C-102', '']], 'copy C-102.pdf': [['C-102', '']] }, async () => {
        adds = await t.page.$eval('#daRows tr:nth-child(2) [data-f="sheetId"]', (s) => s.selectedOptions[0].textContent);
        same(await t.page.$eval('#daSummary', (e) => /1 new revision, 3 new sheets/.test(e.textContent) && /same number: C-102/.test(e.textContent)), true, 'the line under the table says what will happen');
        same(await t.page.$eval('#daOld', (e) => e.hidden), false, 'the revision options show in a new set with revisions');
      });
      same(adds, 'Same sheet as C-101 Rev 0 (in this list)', 'a new set: the later revision goes with the first');
      same(await t.state(), [['C-101', '0', 0, 1], ['C-101', '1', 0, 0], ['C-102', '', 0, 0], ['C-102', '', 0, 0]], 'a new set with both revisions: one sheet, the old one stamped; no guess without revisions');
    },
    typed: async () => {
      const t = await open('typed');
      await t.add({ 'a.pdf': [['C-102', '']], 'b.pdf': [['C-102', '']] }, async () => {
        for (const [i, v] of [[1, 'A'], [2, 'B']]) { await t.page.fill(`#daRows tr:nth-child(${i}) [data-f="rev"]`, v); await t.page.press(`#daRows tr:nth-child(${i}) [data-f="rev"]`, 'Tab'); }
      });
      same(await t.state(), [['C-102', 'A', 0, 1], ['C-102', 'B', 0, 0]], 'revisions typed in: they become one sheet');
    },
    late: async () => {
      const t = await open('late');
      await t.add(r('C-101', 2)); await t.add(r('C-101', 1));
      same(await t.state(), [['C-101', '1', 0, 1], ['C-101', '2', 0, 0]], 'an older one added later is stamped, the current one is not');
    },
    lateMerged: async () => {
      const t = await open('lateMerged');
      await t.add(r('C-101', 2)); await t.add(r('C-101', 1), merge(t));
      same(await t.state(), [['C-101', '1', 1, 1], ['C-101', '2', 0, 0]], 'an older one in one PDF: behind the current page');
    },
    rollover: async () => {
      const t = await open('rollover');
      await t.add(r('C-101', 'Z'));
      await t.add({ 'next.pdf': [['C-101', '']] });
      same(await t.state(), [['C-101', 'Z', 0, 1], ['C-101', 'AA', 0, 0]], 'after Rev Z comes Rev AA: Z is stamped');
    },
    // Markups on two layers of one name (one hidden), carried onto a revision that has only the one that shows.
    layers: async () => {
      const t = await open('layers');
      const make = (rev, n, marks) => t.page.evaluate(async ([b, k, m]) => {
        const { exportPdf } = await import('/src/pdfio.js');
        const { PDFDocument, PDFName, PDFString } = await import('/vendor/pdf-lib.esm.min.js');
        const N = (x) => PDFName.of(x);
        const items = m.map((id, i) => ({ id, type: 'rect', page: 0, rect: [120 + i * 60, 120, 160 + i * 60, 160], color: '#ff0000', width: 2, author: 'A', created: '2026-01-01T00:00:00.000Z', modified: '2026-01-01T00:00:00.000Z' }));
        const d = await PDFDocument.load(await exportPdf(new TextEncoder().encode(b), items, {}));
        const L = Array.from({ length: k }, () => d.context.register(d.context.obj({ Type: 'OCG', Name: PDFString.of('Utilities') })));
        d.catalog.set(N('OCProperties'), d.context.obj({ OCGs: L, D: { Order: L, OFF: L.slice(1) } }));
        (d.getPages()[0].node.lookup(N('Annots'))?.asArray() || []).map((x) => d.context.lookup(x)).filter((a) => String(a.get(N('Subtype'))) === '/Square').forEach((a, i) => a.set(N('OC'), L[i]));
        return [...await d.save()];
      }, [pdf([['C-101', rev]]), n, marks]).then((b) => Buffer.from(b));
      await t.add({ 'C-101 Rev 0.pdf': await make(0, 2, ['shown1', 'hidden']) });
      await t.add({ 'C-101 Rev 1.pdf': await make(1, 1, []) });
      same(await t.page.evaluate(async (b) => {
        const { PDFDocument, PDFName } = await import('/vendor/pdf-lib.esm.min.js');
        const N = (x) => PDFName.of(x);
        const d = await PDFDocument.load(new Uint8Array(b));
        const off = (d.catalog.lookup(N('OCProperties')).lookup(N('D')).lookup(N('OFF'))?.asArray() || []).map(String);
        return d.getPages()[0].node.lookup(N('Annots')).asArray().map((x) => d.context.lookup(x)).filter((a) => String(a.get(N('Subtype'))) === '/Square').map((a) => [a.lookup(N('Rect')).lookup(0).asNumber() < 150 ? 'first' : 'second', off.includes(String(a.get(N('OC')))) ? 'hidden' : 'shown']);
      }, [...fs.readFileSync(path.join(t.dir, 'C-101 Rev 1.pdf'))]), [['first', 'shown'], ['second', 'hidden']], 'markups carried onto a revision: one on a hidden layer stays hidden');
    },
    mixed: async () => {
      const t = await open('mixed');
      await t.add(r('C-101', 2)); await t.add(r('C-101', 'A', 1));
      same(await t.state(), [['C-101', 'A', 0, 1], ['C-101', '1', 0, 1], ['C-101', '2', 0, 0]], 'A and 1 added to Rev 2: 2 stays current, not stamped');
    },
    shared: async () => {
      const set = { planmarkSet: 1, name: 'S', sheets: ['A-1', 'B-1'].map((n) => ({ id: n, number: n, title: '', versions: [{ id: `${n}v`, file: 'both.pdf', page: 0, rev: '0' }] })) };
      const t = await open('shared', set, { 'both.pdf': [['A-1', 0]] });
      await t.add(r('A-1', 1));
      same(await t.state(), [['A-1', '0', 0, 0], ['A-1', '1', 0, 0], ['B-1', '0', 0, 0]], 'a page two sheets use is not stamped while one still has it as current');
      await t.add(r('B-1', 1));
      same((await t.state()).map((x) => x[3]), [1, 0, 1, 0], 'and is stamped once neither has');
    },
    reused: async () => {
      const set = { planmarkSet: 1, name: 'S', sheets: [{ id: 'A', number: 'A-1', title: '', versions: [{ id: 'v1', file: 'a.pdf', page: 0, rev: '1' }, { id: 'v2', file: 'b.pdf', page: 0, rev: '2' }] }] };
      const t = await open('reused', set, { 'a.pdf': [['A-1', 1]] });
      await t.add({ 'b.pdf': [['A-1', 2]] }, async () => {
        await t.page.check('#daRows [data-f="include"]');
        await t.page.fill('#daRows [data-f="rev"]', '0');
        await t.page.press('#daRows [data-f="rev"]', 'Tab');
      });
      same((await t.state()).map((x) => [x[1], x[3]]), [['0', 0], ['1', 0], ['2', 0]], "the current sheet's own page added again as an older revision is not stamped");
    },
    off: async () => {
      const t = await open('off');
      await t.add(r('C-101', 0)); await t.add(r('C-101', 1), () => t.page.uncheck('#daStamp'));
      same(await t.state(), [['C-101', '0', 0, 0], ['C-101', '1', 0, 0]], 'stamp switched off: none');
      const go = async () => { await t.page.click('#dsMore'); await t.page.evaluate(() => { document.querySelector('#hint').textContent = ''; }); await t.page.click('#ctxMenu >> text=Stamp old revisions'); await t.page.waitForFunction(() => /tamped/.test(document.querySelector('#hint').textContent)); };
      await go();
      same(await t.state(), [['C-101', '0', 0, 1], ['C-101', '1', 0, 0]], 'Stamp old revisions stamps the old one only');
      await go();
      same((await t.state())[0][3], 1, 'and never twice');
    },
    fails: async () => {
      const t = await open('fails');
      await t.add(r('C-101', 0));
      const old = fs.readFileSync(path.join(t.dir, 'C-101 Rev 0.pdf'));
      const list = fs.readFileSync(t.setPath, 'utf8');
      let saves = 0;
      await t.page.route('**/__host', (route) => {
        const m = route.request().postDataJSON();
        if (m.cmd === 'save' && ++saves === 3) return route.fulfill({ json: { error: 'The disk is full.' } });
        return route.continue();
      });
      const add = r('C-101', 1, 2);
      await t.add(add);
      same([saves > 3, /disk is full[\s\S]*as they were/.test(t.said.at(-1))], [true, true], 'a failed save says so, and that nothing changed');
      same([old.equals(fs.readFileSync(path.join(t.dir, 'C-101 Rev 0.pdf'))), fs.readFileSync(t.setPath, 'utf8') === list], [true, true], 'the PDF already stamped and the set are put back');
      same(Object.entries(add).every(([f, p]) => fs.readFileSync(path.join(t.dir, f), 'latin1') === pdf(p)), true, 'and so are the new PDFs');
      await t.page.unroute('**/__host');
      await t.add(add);
      same((await t.state()).map((x) => x[3]), [1, 1, 0], 'adding them again then works');
    },
    // A PDF whose page was copied in another app: two markups came with one id. Each way the set itself saves it
    // gives them their own, and says so in the PDF (live sessions go by that: see PMIdsGiven in pdfio.js).
    copies: async () => {
      for (const way of ['add', 'scale']) {
        const t = await open(`copies-${way}`, { planmarkSet: 1, name: 'S', sheets: [{ id: 's1', number: 'C-101', title: '', versions: [{ id: 'v1', file: 'Old.pdf', page: 0, rev: '0' }] }] }, { 'Old.pdf': [['C-101', 0]] });
        const f = path.join(t.dir, 'Old.pdf');
        fs.writeFileSync(f, Buffer.from(await t.page.evaluate(async (b) => {
          const { exportPdf } = await import('/src/pdfio.js');
          const { PDFDocument } = await import('/vendor/pdf-lib.esm.min.js');
          const d = await PDFDocument.load(await exportPdf(new Uint8Array(b), [{ id: 'box', type: 'rect', page: 0, rect: [100, 100, 200, 160], color: '#e03131', width: 1, opacity: 1 }]));
          d.addPage((await d.copyPages(d, [0]))[0]);
          return [...await d.save()];
        }, [...fs.readFileSync(f)])));
        const was = fs.readFileSync(f);
        if (way === 'add') await t.add(r('C-101', 1));
        else {
          await t.page.click('#dsMore'); await t.page.getByText('Set scale for all sheets…', { exact: true }).click();
          await t.page.waitForSelector('#setScaleDlg[open]'); await t.page.selectOption('#ssPreset', { label: '1" = 20\'' }); await t.page.click('#setScaleDlg button[value="ok"]');
        }
        for (let i = 0; i < 100 && fs.readFileSync(f).equals(was); i++) await t.page.waitForTimeout(50);
        await t.page.waitForTimeout(200);
        const got = await t.page.evaluate(async (b) => { const q = await (await import('/src/pdfio.js')).importPdf(new Uint8Array(b), () => '#000'); return [q.items.filter((i) => i.type === 'rect').map((i) => i.id), q.renamed.size, q.idsGiven]; }, [...fs.readFileSync(f)]);
        same(got, [['box', 'box~copy2'], 0, true], `repeated markups, ${way === 'add' ? 'a revision added' : 'the set\'s scale set'}: each has its own id, and the PDF says so`);
      }
    },
    // Someone saves and signs a sheet between PlanMark reading it and writing it: theirs is never written over.
    meanwhile: async () => {
      const signed = (t, b) => t.page.evaluate(async (from) => {
        const S = await import('/src/sign.js');
        const host = async (m) => (await (await fetch('/__host', { method: 'POST', body: JSON.stringify(m) })).json()).result;
        const b64 = (u) => { let x = ''; for (const c of u) x += String.fromCharCode(c); return btoa(x); };
        let [id] = await host({ cmd: 'idList' });
        if (!id) { await host({ cmd: 'idCreate', name: 'Test Engineer', email: 'pe@example.com' }); [id] = await host({ cmd: 'idList' }); }
        const prep = await S.prepareSignature(new Uint8Array(from), { page: 0, rect: [400, 200, 620, 270], name: id.name, look: { lines: ['Signed'] }, lock: 'certify2' });
        const { cms } = await host({ cmd: 'sign', id: id.id, data: b64(prep.toSign) });
        return [...S.fillSignature(prep, Uint8Array.from(atob(cms), (c) => c.charCodeAt(0)))];
      }, [...b]).then((x) => Buffer.from(x));
      const isPdf = (m) => m.cmd === 'save' && /\.pdf$/i.test(m.path);
      for (const way of ['scale', 'stamp', 'add']) {
        const set = { planmarkSet: 1, name: 'S', sheets: [{ id: 's1', number: 'C-101', title: '', versions: ['0', ...(way === 'stamp' ? ['1'] : [])].map((rev, i) => ({ id: `v${i}`, file: `Rev${i}.pdf`, page: 0, rev })) }] };
        const t = await open(`meanwhile-${way}`, set, { 'Rev0.pdf': [['C-101', 0]], ...(way === 'stamp' ? { 'Rev1.pdf': [['C-101', 1]] } : {}) });
        const f = path.join(t.dir, 'Rev0.pdf');
        const theirs = await signed(t, fs.readFileSync(f));
        let put = false;
        await t.page.route('**/__host', (route) => {
          const m = route.request().postDataJSON();
          if (isPdf(m) && path.basename(m.path) === 'Rev0.pdf' && !put) { put = true; fs.writeFileSync(f, theirs); }
          return route.continue();
        });
        const n = t.said.length;
        if (way === 'add') await t.add(r('C-101', 1));
        else {
          await t.page.click('#dsMore');
          await t.page.getByText(way === 'stamp' ? /^Stamp old revisions/ : 'Set scale for all sheets…', { exact: way !== 'stamp' }).click();
          if (way === 'scale') { await t.page.waitForSelector('#setScaleDlg[open]'); await t.page.selectOption('#ssPreset', { label: '1" = 20\'' }); await t.page.click('#setScaleDlg button[value="ok"]'); }
          for (let i = 0; i < 100 && !(put && t.said.slice(n).some((x) => /couldn't|Couldn't/.test(x))); i++) await t.page.waitForTimeout(50);
        }
        const what = { scale: 'a scale set for every sheet', stamp: 'Stamp old revisions', add: 'a revision added' }[way];
        same([put, fs.readFileSync(f).equals(theirs)], [true, true], `${what}: a sheet signed meanwhile stays as it is`);
        same(/couldn't|Couldn't/.test(t.said.at(-1)), true, `${what}: and it's said`);
      }
      // The same while a change that failed is put back: what was written here is, but not what someone changed since.
      for (const how of ['later', 'at once', 'no stamp']) {
      const t = await open(`meanwhile-back-${how.replace(' ', '-')}`);
      await t.add(r('C-101', 0));
      let first = null, saves = 0, theirs = null;
      const change = () => { theirs = Buffer.concat([fs.readFileSync(first), Buffer.from('% theirs\n')]); fs.writeFileSync(first, theirs); };
      await t.page.route('**/__host', async (route) => {
        const m = route.request().postDataJSON();
        if (how === 'no stamp' && m.cmd === 'fileInfo' && first && m.path === first) return route.fulfill({ json: { result: null } });
        if (m.cmd !== 'save') return route.continue();
        saves++;
        if (isPdf(m) && !first) { // (the first PDF written: changed right after, and the answer may come without its stamp, as the apps' can)
          first = m.path;
          if (how === 'later') return route.continue();
          await route.fetch();
          change();
          return route.fulfill({ json: { result: { path: m.path, name: path.basename(m.path) } } });
        }
        if (saves !== 3) return route.continue();
        if (how === 'later') change();
        return route.fulfill({ json: { error: 'The disk is full.' } });
      });
      await t.add(r('C-101', 1, 2));
      const what = { later: 'changed later', 'at once': 'changed right after it was written', 'no stamp': 'that can\'t be checked' }[how];
      same(fs.readFileSync(first).equals(theirs), true, `putting back: a sheet ${what} stays as it is`);
      same(t.said.at(-1).includes(`couldn't be put back: ${path.basename(first)}`), true, `a sheet ${what}: it's named`);
      }
    },
  };
  try {
    const only = process.argv.slice(2);
    const list = Object.entries(cases).filter(([k]) => !only.length || only.includes(k));
    // Four at a time: each has its own page, folder and set.
    await Promise.all([0, 1, 2, 3].map(async () => { for (let c; (c = list.shift());) try { await c[1](); } catch (e) { failed++; console.log(`FAIL ${c[0]}: ${e.message}`); } }));
  } finally { await browser.close(); fs.rmSync(root, { recursive: true, force: true }); }
  console.log(failed ? `${failed} failed` : 'All passed.');
  process.exit(failed ? 1 : 0);
})();
