// Snapshot (G): the other ways a snapshot is kept or travels never hold what's outside its area, nor
// its quick untrimmed copy: the Library (added while it's still being trimmed, PlanMark restarted
// then, and afterwards), a recovery copy (autosave) and reopening it after a restart, a tool set and
// a setup exported, and Copy with Base Point into another window (while it's being trimmed: not
// pasted there until it's finished; an older copy finishing late never replaces a newer one).
// Every stored copy is decoded and searched (streams, forms, PDFs stored inside).
// Run with `python3 serve.py` going, then: node tests/ui-snapshot-safe-paths.js. Exits 1 on a failure.
const { chromium } = require('playwright');
const fs = require('fs');

const URL = 'http://127.0.0.1:8765/index.html';
let failed = 0;
const check = (ok, name, info) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${info ? ` (${info})` : ''}`); if (!ok) failed++; };
const OUT = ['SECRETOUT', 'FORMLEAK', 'OLDSECRET'];
const KEEP = ['INSIDEKEEP', 'LEAKKEEP'];

(async () => {
  const b = await chromium.launch();
  const ctx = await b.newContext({ viewport: { width: 1400, height: 900 }, acceptDownloads: true });
  await ctx.addInitScript(() => { localStorage.setItem('planmark.styleBar', JSON.stringify('top')); localStorage.setItem('planmark.snap', 'false'); });
  const dialogs = [];
  const setup = (p) => {
    p.on('pageerror', (e) => { console.log('page error:', e.message); failed++; });
    p.on('dialog', (d) => { dialogs.push(d.message()); d.type() === 'prompt' ? d.accept('Snapshots') : d.accept(); });
    p.on('console', (m) => { if (/Snapshot (not|picture)/.test(m.text())) console.log('  page:', m.text().slice(0, 200)); });
    return p;
  };
  // Recovery copies sent to the host (autosave): kept to look into.
  const recovered = [];
  ctx.on('request', (r) => {
    if (!r.url().endsWith('/__host') || r.method() !== 'POST') return;
    try { const m = JSON.parse(r.postData() || '{}'); if (m.cmd === 'recoverySave') recovered.push(Buffer.from(m.data, 'base64')); } catch { /* not ours */ }
  });
  const A = setup(await ctx.newPage());
  await A.goto(URL);
  await A.waitForTimeout(1500);
  // (no recovery copies from earlier runs)
  await A.evaluate(async () => {
    const post = (msg) => fetch('/__host', { method: 'POST', body: JSON.stringify(msg) }).then((r) => r.json()).catch(() => ({}));
    for (const r of (await post({ cmd: 'recoveryList' })).result || []) await post({ cmd: 'recoveryDelete', id: r.id });
  });

  // A busy sheet (trimming takes a few seconds): INSIDEKEEP and a form (LEAKKEEP, drawing FORMLEAK
  // outside its own box) in the middle; SECRETOUT, a picture (37x23) and an older crop-only snapshot
  // (OLDSECRET behind a small box) outside the area.
  const make = (p, lines) => p.evaluate(async (n) => {
    const { PDFDocument, StandardFonts, PDFName } = await import('/vendor/pdf-lib.esm.min.js');
    const d = await PDFDocument.create();
    const W = 2448, H = 1584;
    const pg = d.addPage([W, H]);
    const f = await d.embedFont(StandardFonts.Helvetica);
    const raw = (ops, bbox) => d.context.register(d.context.stream(ops, { Type: 'XObject', Subtype: 'Form', BBox: bbox, Resources: { Font: { F1: f.ref } } }));
    const img = d.context.register(d.context.stream(new Uint8Array(37 * 23).map((_, i) => (i * 7) % 256), { Type: 'XObject', Subtype: 'Image', Width: 37, Height: 23, ColorSpace: 'DeviceGray', BitsPerComponent: 8 }));
    let sheet = '';
    for (let i = 0; i < 6; i++) sheet += `BT /F1 14 Tf ${-600 + i * 250} -300 Td (OLDSECRET) Tj ET `;
    pg.node.setFontDictionary(PDFName.of('F1'), f.ref);
    pg.node.Resources().set(PDFName.of('XObject'), d.context.obj({
      Lk: raw('BT /F1 12 Tf 2 4 Td (LEAKKEEP) Tj ET BT /F1 12 Tf -1100 4 Td (FORMLEAK) Tj ET', [0, 0, 120, 20]),
      Old: raw(`${sheet}BT /F1 14 Tf 10 40 Td (OLDIN) Tj ET`, [0, 0, 200, 100]),
      Im: img,
    }));
    let seed = 7;
    const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
    let ops = '0.3 w 0.5 G\n';
    for (let i = 0; i < n; i++) { const x = rnd() * W, y = rnd() * H; ops += `${x.toFixed(1)} ${y.toFixed(1)} m ${(x + rnd() * 40 - 20).toFixed(1)} ${(y + rnd() * 40 - 20).toFixed(1)} l S\n`; }
    ops += 'BT /F1 14 Tf 1 0 0 1 1150 790 Tm (INSIDEKEEP) Tj ET\n';
    ops += 'q 1 0 0 1 1200 700 cm /Lk Do Q\n';
    for (const [x, y] of [[20, 20], [2300, 20], [20, 1540], [2300, 1540], [1200, 30], [1200, 1550]]) ops += `BT /F1 14 Tf 1 0 0 1 ${x} ${y} Tm (SECRETOUT) Tj ET\n`;
    ops += 'q 50 0 0 30 10 1500 cm /Im Do Q\n';
    ops += 'q 1 0 0 1 30 60 cm /Old Do Q\n'; // (bottom-left corner, outside the area)
    pg.node.set(PDFName.of('Contents'), d.context.register(d.context.flateStream(ops)));
    return Array.from(await d.save());
  }, lines);
  const blankPdf = async (p) => p.evaluate(async () => {
    const { PDFDocument } = await import('/vendor/pdf-lib.esm.min.js');
    const d = await PDFDocument.create();
    d.addPage([2448, 1584]);
    return Array.from(await d.save());
  });
  const installInspect = (p) => p.evaluate(() => {
    window.__inspect = async (b64) => {
      const arr = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
      const { PDFDocument, PDFRawStream, decodePDFRawStream, PDFName } = await import('/vendor/pdf-lib.esm.min.js');
      const out = { text: '', imgs: [], nested: 0 };
      const walk = async (bytes) => {
        const d = await PDFDocument.load(bytes, { updateMetadata: false, ignoreEncryption: true });
        for (const [, o] of d.context.enumerateIndirectObjects()) {
          if (!(o instanceof PDFRawStream)) continue;
          let data;
          try { data = decodePDFRawStream(o).decode(); } catch { data = o.contents; }
          if (String(o.dict.get(PDFName.of('Subtype'))) === '/Image') { out.imgs.push(`${o.dict.get(PDFName.of('Width'))}x${o.dict.get(PDFName.of('Height'))}`); continue; }
          let head = ''; for (let i = 0; i < 5 && i < data.length; i++) head += String.fromCharCode(data[i]);
          if (head === '%PDF-') { out.nested++; await walk(data); continue; }
          let t = ''; for (let i = 0; i < data.length; i += 0x8000) t += String.fromCharCode.apply(null, data.subarray(i, i + 0x8000));
          out.text += `${t}\n`;
        }
      };
      await walk(arr);
      return out;
    };
  });
  const hex = (w) => Buffer.from(w).toString('hex');
  const has = (r, w) => r.text.includes(w) || r.text.toLowerCase().includes(hex(w));
  const inspect = (p, bytes) => p.evaluate((x) => window.__inspect(x), Buffer.from(bytes).toString('base64'));
  const clean = (r, label, keep = KEEP) => {
    const leaked = OUT.filter((w) => has(r, w));
    check(!leaked.length && !r.imgs.includes('37x23'), `${label}: nothing from outside the area`, leaked.length || r.imgs.includes('37x23') ? `found ${[...leaked, ...(r.imgs.includes('37x23') ? ['outside picture'] : [])].join(', ')}` : `${r.nested} stored PDF(s)`);
    const lost = keep.filter((w) => !has(r, w));
    check(!lost.length, `${label}: what's inside is there`, lost.length ? `missing ${lost.join(', ')}` : '');
  };

  const open = async (p, bytes, name, recover = false) => {
    await p.setInputFiles('#fileInput', { name, mimeType: 'application/pdf', buffer: Buffer.from(bytes) });
    await p.waitForFunction(() => document.querySelector('.page canvas')?.width > 0, null, { timeout: 30000 });
    await p.waitForTimeout(1000);
    const later = p.locator(`#recoverDlg button[value=${recover ? 'ok' : 'later'}]`);
    if (await later.isVisible()) { await later.click(); await p.waitForTimeout(300); }
    await p.evaluate(() => document.activeElement?.blur());
  };
  const tab = (p, name) => p.click(`.tab:has(.tname:text-is("${name}"))`).then(() => p.waitForTimeout(600)).then(() => p.evaluate(() => document.activeElement?.blur()));
  const report = async (p) => {
    const t = await p.evaluate(() => { window.planmarkHost.command('drawReport'); return document.querySelector('#drawRepText').value; });
    await p.keyboard.press('Escape');
    return t.split('\n').filter((l) => /snapshot=/.test(l)).pop() || '';
  };
  // (each snapshot takes at least 8 s to trim here, so what's done meanwhile is done while it's pending)
  const snapshot = async (p) => {
    await p.evaluate(() => { window.__planmarkTest = { trimDelay: 8000 }; });
    const pg = await p.locator('.page >> visible=true').first().boundingBox();
    await p.keyboard.press('g');
    await p.mouse.move(pg.x + pg.width * 0.1, pg.y + pg.height * 0.1); await p.mouse.down();
    await p.mouse.move(pg.x + pg.width * 0.9, pg.y + pg.height * 0.9, { steps: 8 });
    await p.mouse.up();
    await p.waitForFunction(() => /Snapshot copied|picture this time/.test(document.querySelector('#hint')?.textContent || ''), null, { timeout: 60000 });
  };
  const pasteInPlace = async (p) => {
    const before = await p.locator('g.item').count();
    await p.keyboard.press('Control+Shift+v'); await p.waitForTimeout(80);
    if (await p.locator('g.item').count() === before) await p.keyboard.press('Meta+Shift+v');
    await p.waitForFunction((n) => document.querySelectorAll('g.item').length > n, before, { timeout: 5000 });
  };
  const trimming = async (p) => /snapshot=trimming/.test(await report(p));
  const waitTrimmed = (p) => p.waitForFunction(() => {
    window.planmarkHost.command('drawReport');
    const t = document.querySelector('#drawRepText').value.split('\n').filter((l) => /snapshot=/.test(l)).pop() || '';
    document.querySelector('#drawRepText').closest('dialog')?.close();
    return /trimmed=/.test(t);
  }, null, { timeout: 120000, polling: 1000 });
  const save = async (p) => {
    await p.evaluate(() => {
      window.__saved = null;
      const b64 = (u8) => { let t = ''; for (let i = 0; i < u8.length; i += 0x8000) t += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000)); return btoa(t); };
      window.__tamperSave = async (bytes) => { window.__saved = { b64: b64(bytes) }; return bytes; };
      window.showSaveFilePicker = undefined;
    });
    await p.evaluate(() => { planmarkHost.command('save'); });
    await p.waitForFunction(() => window.__saved, null, { timeout: 120000 });
    return Buffer.from(await p.evaluate(() => window.__saved.b64), 'base64');
  };
  const chest = (p) => p.evaluate(() => JSON.parse(localStorage.getItem('planmark.toolChest') || 'null') || []);
  const stampTools = async (p) => (await chest(p)).flatMap((s) => s.tools.filter((t) => t.item?.type === 'stamp' && t.item.asset).map((t) => ({ set: s.name, name: t.name, asset: t.item.asset })));
  const storedAsset = (p, id) => p.evaluate((x) => { try { return JSON.parse(localStorage.getItem(`planmark.asset.${x}`) || 'null'); } catch { return null; } }, id);
  const addToLibrary = async (p) => {
    const g = await p.locator('g.item').last().boundingBox();
    await p.mouse.click(g.x + g.width / 2, g.y + g.height / 2);
    await p.mouse.click(g.x + g.width / 2, g.y + g.height / 2, { button: 'right' });
    await p.waitForTimeout(300);
    await p.locator('#ctxMenu button', { hasText: 'Add to Library' }).first().hover();
    await p.waitForTimeout(300);
    await p.locator('#ctxMenu button:visible, #ctxSubMenu button:visible', { hasText: 'My Tools' }).first().click();
    await p.waitForTimeout(200);
  };

  await installInspect(A);
  const src = await make(A, 60000);
  const blank = await blankPdf(A);

  // 1. Added to the Library while still being trimmed, and PlanMark restarted before it's finished:
  //    the Library never points at artwork that isn't stored.
  const before = (await stampTools(A)).length;
  await open(A, src, 'src.pdf');
  await snapshot(A);
  await open(A, blank, 'into.pdf');
  await pasteInPlace(A);
  check(await trimming(A), 'Library: added while the snapshot is still being trimmed');
  await addToLibrary(A);
  const mid = await stampTools(A);
  check(mid.length === before, 'Library: not added before its finished artwork is stored', `${mid.length} stamp tools`);
  await A.reload();
  await A.waitForTimeout(2500);
  await A.locator('#recoverDlg button[value=later]').click({ timeout: 1000 }).catch(() => {});
  await installInspect(A);
  const afterRestart = await stampTools(A);
  if (process.env.DEBUG) console.log('after restart', JSON.stringify(afterRestart), 'mid', JSON.stringify(mid));
  const dangling = [];
  for (const t of afterRestart) if (!(await storedAsset(A, t.asset))) dangling.push(t.name);
  check(!dangling.length, 'Library after a restart mid-trim: every stamp tool has its artwork stored', dangling.join(', ') || `${afterRestart.length} stamp tools`);

  // 2. Added and left to finish: stored trimmed. Meanwhile a recovery copy is made (autosave).
  await open(A, src, 'src.pdf');
  await snapshot(A);
  await open(A, blank, 'into.pdf');
  await pasteInPlace(A);
  const recBefore = recovered.length;
  await addToLibrary(A);
  await A.waitForFunction((n) => (JSON.parse(localStorage.getItem('planmark.toolChest') || '[]')).flatMap((s) => s.tools).filter((t) => t.item?.type === 'stamp' && t.item.asset).length > n, afterRestart.length, { timeout: 120000 });
  const added = (await stampTools(A)).filter((t) => !afterRestart.some((x) => x.asset === t.asset));
  check(added.length === 1, 'Library: added once its artwork is finished', JSON.stringify(added));
  const stored = added[0] && await storedAsset(A, added[0].asset);
  check(!!stored?.b64, 'Library: its artwork is stored on this computer');
  if (stored?.b64) clean(await inspect(A, Buffer.from(stored.b64, 'base64')), 'Library artwork');
  // (a recovery copy: made once the window is still and the snapshot finished)
  await A.mouse.move(5, 5);
  await A.waitForFunction(() => true);
  for (let i = 0; i < 60 && recovered.length === recBefore; i++) await A.waitForTimeout(1000);
  check(recovered.length > recBefore, 'autosave made a recovery copy', `${recovered.length - recBefore}`);
  for (const [i, bytes] of recovered.slice(recBefore).entries()) clean(await inspect(A, bytes), `recovery copy ${i + 1}`);

  // 3. Restart: the recovery copy reopened and saved; the Library tool still there with its artwork.
  await A.reload();
  await A.waitForTimeout(2500);
  const reopen = A.locator('#recoverDlg button[value=ok]');
  const offered = await reopen.isVisible().catch(() => false);
  check(offered, 'after a restart: offers the recovery copy');
  if (offered) {
    await reopen.click();
    await A.waitForFunction(() => document.querySelectorAll('g.item').length > 0, null, { timeout: 30000 }).catch(() => {});
    await installInspect(A);
    check(await A.locator('g.item').count() >= 1, 'recovery copy reopened with the snapshot');
    clean(await inspect(A, await save(A)), 'recovery copy reopened and saved');
  } else await installInspect(A);
  check(added[0] && (await stampTools(A)).some((t) => t.asset === added[0].asset) && !!(await storedAsset(A, added[0].asset)), 'after a restart: the Library tool and its artwork are both there');

  // 4. Exports: the tool set and the whole setup, each stamp's artwork in the file, trimmed.
  const download = async (p, act) => {
    const [dl] = await Promise.all([p.waitForEvent('download', { timeout: 60000 }), act()]);
    return JSON.parse(fs.readFileSync(await dl.path(), 'utf8'));
  };
  const exportSet = (p) => download(p, async () => {
    await p.evaluate(() => window.planmarkHost.command('panel:tools')).catch(() => {});
    const set = p.locator('.tset', { hasText: 'My Tools' }).first();
    await set.locator('.tset-head').hover();
    await set.locator('[data-act="export"]').click();
    await p.waitForTimeout(200);
    await p.locator('#ctxMenu button, .menu button', { hasText: 'For PlanMark' }).first().click();
  });
  const checkExport = async (data, label) => {
    const tools = (data.tools || (data.settings?.toolChest || []).flatMap((s) => s.tools)).filter((t) => t.item?.asset);
    const ids = new Set((data.assets || []).map((a) => a.id));
    check(tools.length > 0 && tools.every((t) => ids.has(t.item.asset)), `${label}: every stamp tool's artwork is in the file`, `${tools.length} tools, ${ids.size} artworks`);
    const snap = (data.assets || []).find((a) => a.id === added[0]?.asset);
    check(!!snap, `${label}: the snapshot's artwork is in it`);
    if (snap) clean(await inspect(A, Buffer.from(snap.b64, 'base64')), `${label}: snapshot artwork`);
  };
  try { await checkExport(await exportSet(A), 'tool set export'); } catch (err) { check(false, 'tool set exported', err.message); }
  try { await checkExport(await download(A, () => A.evaluate(() => document.querySelector('#setupExport').click())), 'setup export'); } catch (err) { check(false, 'setup exported', err.message); }
  // A tool whose artwork is missing: nothing written, and it says which.
  await A.evaluate(() => {
    const c = JSON.parse(localStorage.getItem('planmark.toolChest'));
    const mine = c.find((s) => s.name === 'My Tools');
    mine.tools.push({ id: 'ghost', name: 'Ghost stamp', mode: 'place', item: { type: 'stamp', kind: 'pdf', asset: 'aGhostMissing', rect: [0, 0, 10, 10] } });
    localStorage.setItem('planmark.toolChest', JSON.stringify(c));
  });
  await A.reload();
  await A.waitForTimeout(2500);
  await A.locator('#recoverDlg button[value=later]').click({ timeout: 1000 }).catch(() => {});
  await installInspect(A);
  dialogs.length = 0;
  let wrote = true;
  try { await Promise.race([exportSet(A), new Promise((_, no) => setTimeout(() => no(new Error('none')), 5000))]); } catch { wrote = false; }
  check(!wrote && dialogs.some((m) => /Ghost stamp/.test(m) && /nothing was written/.test(m)), 'tool set with missing artwork: nothing written, says which tool', dialogs.join(' | ').slice(0, 160));
  await A.evaluate(() => {
    const c = JSON.parse(localStorage.getItem('planmark.toolChest'));
    for (const s of c) s.tools = s.tools.filter((t) => t.id !== 'ghost');
    localStorage.setItem('planmark.toolChest', JSON.stringify(c));
  });

  // 5. Copy with Base Point into another window while it's still being trimmed.
  await A.reload();
  await A.waitForTimeout(2500);
  await A.locator('#recoverDlg button[value=later]').click({ timeout: 1000 }).catch(() => {});
  await installInspect(A);
  const B = setup(await ctx.newPage());
  await B.goto(URL);
  await B.waitForTimeout(1500);
  await installInspect(B);
  await open(B, blank, 'other window.pdf');
  await open(A, src, 'src.pdf');
  await snapshot(A);
  await open(A, blank, 'into.pdf');
  await pasteInPlace(A);
  const copyBase = async (p) => {
    const g = await p.locator('g.item').last().boundingBox();
    await p.evaluate(() => window.planmarkHost.command('selectAll'));
    await p.keyboard.press('Control+Alt+KeyC');
    await p.waitForTimeout(200);
    await p.mouse.click(g.x + 10, g.y + 10);
    await p.waitForTimeout(200);
    return p.evaluate(() => document.querySelector('#hint').textContent);
  };
  check(await trimming(A), 'two windows: copied while still being trimmed');
  const copied = await copyBase(A);
  check(/base point/.test(copied), 'two windows: copied with a base point', copied);
  const shared = await B.evaluate(() => JSON.parse(localStorage.getItem('planmark.baseClip') || 'null'));
  check(!shared?.assets?.length && (shared?.unshared || !shared), 'two windows: nothing shareable stored while it\'s being trimmed', JSON.stringify(shared && { at: shared.at, unshared: shared.unshared, preparing: shared.preparing, assets: shared.assets?.length }));
  await B.bringToFront();
  const vb = await B.locator('#viewer').boundingBox();
  await B.mouse.move(vb.x + 400, vb.y + 300);
  await B.keyboard.press('Control+KeyV');
  await B.waitForTimeout(400);
  const bHint = await B.evaluate(() => document.querySelector('#hint').textContent);
  check(await B.locator('g.item').count() === 0 && /still being finished/.test(bHint), 'two windows: the other window waits (no older or untrimmed copy pasted)', bHint);
  await B.keyboard.press('Escape');
  await A.bringToFront();
  await waitTrimmed(A);
  await A.waitForTimeout(500);
  const whole = await B.evaluate(() => JSON.parse(localStorage.getItem('planmark.baseClip') || 'null'));
  check(whole?.assets?.length === 1 && !whole.unshared, 'two windows: shared whole once finished');
  if (whole?.assets?.[0]) clean(await inspect(B, Buffer.from(whole.assets[0].b64, 'base64')), 'shared between windows');
  await B.bringToFront();
  await B.mouse.move(vb.x + 400, vb.y + 300);
  await B.keyboard.press('Control+KeyV');
  await B.waitForTimeout(300);
  await B.mouse.click(vb.x + 400, vb.y + 300);
  await B.waitForTimeout(500);
  check(await B.locator('g.item').count() === 1, 'two windows: pasted in the other window once finished');
  clean(await inspect(B, await save(B)), 'other window saved');

  // An older copy finishing late doesn't replace a newer one from another window.
  await A.bringToFront();
  await tab(A, 'src.pdf');
  await snapshot(A);
  await tab(A, 'into.pdf');
  await pasteInPlace(A);
  check(await trimming(A), 'late copy: still being trimmed');
  await copyBase(A);
  await B.bringToFront();
  await B.keyboard.press('r');
  await B.mouse.move(vb.x + 600, vb.y + 200); await B.mouse.down(); await B.mouse.move(vb.x + 680, vb.y + 260, { steps: 5 }); await B.mouse.up();
  await B.waitForTimeout(200);
  await B.keyboard.press('Escape');
  const newer = await copyBase(B);
  const bAt = await B.evaluate(() => JSON.parse(localStorage.getItem('planmark.baseClip') || 'null')?.at);
  check(/base point/.test(newer) && bAt, 'late copy: the other window copied after it', newer);
  await A.bringToFront();
  await waitTrimmed(A);
  await A.waitForTimeout(800);
  const last = await A.evaluate(() => JSON.parse(localStorage.getItem('planmark.baseClip') || 'null'));
  check(last?.at === bAt && last.clip?.items?.some((x) => x.type === 'rect'), 'late copy: the newer copy stays shared (the older one doesn\'t overwrite it)', JSON.stringify({ at: last?.at, b: bAt, types: last?.clip?.items?.map((x) => x.type) }));

  await b.close();
  console.log(failed ? `${failed} failed` : 'all ok');
  process.exit(failed ? 1 : 0);
})();
