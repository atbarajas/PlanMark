// A Snapshot of most of a big sheet taken zoomed out, in the Mac/Windows app (its host faked here,
// the system engine drawing grey): its quick picture is drawn sharp by the system's engine (not
// copied from the screen, which zoomed out is a blur), and other apps get it at once, not only after
// the trimming (on the Mac that took 10 s, and pasting in another app pasted the snapshot before).
// Run with `python3 serve.py` going, then: node tests/ui-snapshot-quick.js. Exits 1 on a failure.
const { chromium } = require('playwright');

let failed = 0;
const check = (ok, name, info) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${info ? ` (${info})` : ''}`); if (!ok) failed++; };
const pngSize = (b64) => { const b = Buffer.from(b64, 'base64'); return [b.readUInt32BE(16), b.readUInt32BE(20)]; };

(async () => {
  const b = await chromium.launch();
  const p = await b.newPage({ viewport: { width: 1400, height: 900 } });
  p.on('pageerror', (e) => { console.log('page error:', e.message); failed++; });
  let drawn = 0;
  await p.route('**/__render/open**', (r) => r.fulfill({ contentType: 'application/json', body: '{"lanes":1}' }));
  await p.route('**/__render/close**', (r) => r.fulfill({ body: '' }));
  await p.route('**/__render/page**', (r) => {
    const q = new URL(r.request().url()).searchParams;
    const n = +q.get('w') * +q.get('h');
    drawn += 1;
    const px = Buffer.alloc(n * 4, 128); // (grey, opaque)
    for (let i = 3; i < px.length; i += 4) px[i] = 255;
    r.fulfill({ contentType: 'application/octet-stream', body: px });
  });
  await p.addInitScript(() => {
    localStorage.setItem('planmark.styleBar', JSON.stringify('top'));
    window.__copies = [];
    let count = 1;
    window.__otherApp = () => { count += 1; };
    window.planmarkWinHost = { postMessage: async (m) => {
      if (m.cmd === 'copyImage') { window.__copies.push({ at: performance.now(), b64: m.b64 }); return ++count; }
      if (m.cmd === 'pasteboardCount') { window.__asked = (window.__asked || 0) + 1; return count; }
      return undefined;
    } };
  });
  await p.goto('http://127.0.0.1:8765/tests/icons.html').catch(() => {});
  const made = await p.evaluate(async () => {
    const { PDFDocument, StandardFonts, PDFName } = await import('/vendor/pdf-lib.esm.min.js');
    const d = await PDFDocument.create();
    const pg = d.addPage([2448, 1584]);
    const f = await d.embedFont(StandardFonts.Helvetica);
    let ops = '0.5 w 0 G\n';
    for (let i = 0; i < 4000; i++) { const x = (i * 37) % 2448; const y = (i * 53) % 1584; ops += `${x} ${y} m ${x + 20} ${y + 9} l S\n`; }
    ops += 'BT /F1 8 Tf\n';
    for (let i = 0; i < 2000; i++) ops += `1 0 0 1 ${(i * 71) % 2400} ${(i * 29) % 1570} Tm (STA 12+34) Tj\n`;
    ops += 'ET\n';
    pg.node.setFontDictionary(PDFName.of('F1'), f.ref);
    pg.node.set(PDFName.of('Contents'), d.context.register(d.context.flateStream(ops)));
    return Array.from(await d.save());
  });
  await p.goto('http://127.0.0.1:8765/index.html');
  await p.setInputFiles('#fileInput', { name: 'sheet.pdf', mimeType: 'application/pdf', buffer: Buffer.from(made) });
  await p.waitForTimeout(4000);
  const later = p.locator('button[value=later]');
  if (await later.isVisible() || await later.waitFor({ timeout: 3000 }).then(() => true, () => false)) { await later.click(); await p.waitForTimeout(500); }
  await p.evaluate(() => document.activeElement?.blur());
  const page = await p.locator('.page').first().boundingBox();
  const zoom = page.width / 2448; // (CSS pixels a point: fitted, about 40%)
  await p.keyboard.press('g');
  // Most of the sheet, as on the Mac (2337 x 1490 of 2448 x 1584 pt).
  const x0 = page.x + page.width * 0.02; const y0 = page.y + page.height * 0.03;
  const x1 = page.x + page.width * 0.97; const y1 = page.y + page.height * 0.97;
  await p.mouse.move(x0, y0); await p.mouse.down();
  await p.mouse.move(x1, y1, { steps: 8 });
  const drawnBefore = drawn;
  // (when the "Snapshot copied" message first shows, noted in the page as it happens)
  await p.evaluate(() => { const h = document.querySelector('#hint'); new MutationObserver(() => { if (window.__ready == null && /Snapshot copied/.test(h.textContent)) window.__ready = performance.now(); }).observe(h, { childList: true, characterData: true, subtree: true }); });
  await p.mouse.up();
  await p.waitForFunction(() => window.__ready != null, null, { timeout: 60000 });
  const tReady = await p.evaluate(() => window.__ready);
  check(drawn > drawnBefore, 'its quick picture is drawn by the system engine', `${drawn - drawnBefore} drawings`);
  await p.waitForFunction(() => window.__copies.length >= 1, null, { timeout: 2000 }).catch(() => {});
  const first = await p.evaluate(() => window.__copies[0] && { at: window.__copies[0].at, b64: window.__copies[0].b64 });
  check(!!first && first.at - tReady < 300, 'other apps get it straight away', first ? `${Math.round(first.at - tReady)} ms after ready` : 'never');
  if (first) {
    const [w] = pngSize(first.b64);
    const ptW = 2448 * 0.95;
    const screenW = ptW * zoom; // (device scale 1 here)
    check(w > screenW * 1.8, 'sharper than the screen copy', `${w} px wide vs ${Math.round(screenW)} on screen`);
  }
  // Pasted in PlanMark, its picture is the sharp one too (the grey of the faked engine shows).
  const before = await p.locator('g.item').count();
  await p.keyboard.press('Control+Shift+v'); await p.waitForTimeout(50);
  if (await p.locator('g.item').count() === before) await p.keyboard.press('Meta+Shift+v');
  await p.waitForFunction((n) => document.querySelectorAll('g.item image').length > n, 0, { timeout: 5000 }).catch(() => {});
  check(await p.locator('g.item').count() === before + 1, 'it pastes');
  // Later the trimmed copy's sharp picture replaces it on the clipboard.
  await p.waitForFunction(() => window.__copies.length >= 2, null, { timeout: 30000 }).catch(() => {});
  check(await p.evaluate(() => window.__copies.length) >= 2, 'the sharp picture goes to other apps after');
  // Most of the sheet is still trimmed: what's outside its area never stays in it.
  await p.waitForFunction(() => window.__copies.length >= 2, null, { timeout: 30000 }).catch(() => {});
  const report = await p.evaluate(() => { window.planmarkHost.command('drawReport'); return document.querySelector('#drawRepText').value; });
  await p.keyboard.press('Escape');
  const line = report.split('\n').filter((l) => /snapshot=/.test(l)).pop() || '';
  check(/trimmed=\d+ms/.test(line), 'most of the sheet: trimmed too', line.replace(/^\d+ /, ''));
  // But not over something copied in another app meanwhile.
  await p.evaluate(() => { window.__copies = []; });
  await p.keyboard.press('g');
  await p.mouse.move(x0, y0); await p.mouse.down();
  await p.mouse.move(x1, y1, { steps: 8 });
  await p.mouse.up();
  await p.waitForFunction(() => window.__copies.length >= 1, null, { timeout: 10000 }).catch(() => {});
  // (copied in another app while it trims: the trimming isn't done until PlanMark asks the clipboard
  // whether it's still its picture there, before putting the sharp one in its place)
  check(await p.evaluate(() => { window.__otherApp(); const before = window.__asked || 0; window.__askedBefore = before; return window.__copies.length === 1; }), 'copied in another app before the trimming is done');
  const asked = await p.waitForFunction(() => (window.__asked || 0) > window.__askedBefore, null, { timeout: 60000 }).then(() => true, () => false);
  check(asked, 'once trimmed, it checks the clipboard before replacing its picture');
  await p.waitForTimeout(1000);
  check(await p.evaluate(() => window.__copies.length) === 1, 'a copy made in another app meanwhile is left on the clipboard', `${await p.evaluate(() => window.__copies.length)} pictures put there`);
  await b.close();
  console.log(failed ? `${failed} failed` : 'all ok');
  process.exit(failed ? 1 : 0);
})();
