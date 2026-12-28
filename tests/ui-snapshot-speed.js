// Snapshot (G) on a big, busy sheet, clicked through in the real app: it must be ready to paste
// quickly, and paste as a sharp drawing (a PDF stamp), not a picture. Run with `python3 serve.py`
// going, then: node tests/ui-snapshot-speed.js (needs Playwright). Exits 1 on a failure.
const { chromium } = require('playwright');

const URL = 'http://127.0.0.1:8765/index.html';
const LIMIT = +(process.env.SNAP_MS || 400); // ms; 3.3 s here before 2027.01.01, 1 s in 2026.12.06, now ~40 ms
const STALL = +(process.env.STALL_MS || 250); // ms: the longest the page may stop responding after it (trimming runs in the background)
let failed = 0;
const check = (ok, name, info) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${info ? ` (${info})` : ''}`); if (!ok) failed++; };

(async () => {
  const b = await chromium.launch();
  const p = await b.newPage({ viewport: { width: 1400, height: 900 } });
  p.on('pageerror', (e) => { console.log('page error:', e.message); failed++; });
  await p.addInitScript(() => localStorage.setItem('planmark.styleBar', JSON.stringify('top')));
  // A 36 x 24 in sheet as busy as a real plan: 120,000 lines and 25,000 labels.
  await p.goto('http://127.0.0.1:8765/tests/icons.html').catch(() => {});
  const made = await p.evaluate(async () => {
    const { PDFDocument, StandardFonts, PDFName } = await import('/vendor/pdf-lib.esm.min.js');
    const d = await PDFDocument.create();
    const pg = d.addPage([2592, 1728]);
    const f = await d.embedFont(StandardFonts.Helvetica);
    let seed = 7;
    const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
    let ops = '0.2 w 0 G\n';
    for (let i = 0; i < 120000; i++) {
      const x = rnd() * 2592; const y = rnd() * 1728;
      ops += `${x.toFixed(2)} ${y.toFixed(2)} m ${(x + rnd() * 60 - 30).toFixed(2)} ${(y + rnd() * 60 - 30).toFixed(2)} l S\n`;
    }
    ops += 'BT /F1 6 Tf\n';
    for (let i = 0; i < 25000; i++) ops += `1 0 0 1 ${(rnd() * 2550).toFixed(2)} ${(rnd() * 1720).toFixed(2)} Tm (STA 12+34.56 WATER) Tj\n`;
    ops += 'ET\n';
    pg.node.setFontDictionary(PDFName.of('F1'), f.ref);
    pg.node.set(PDFName.of('Contents'), d.context.register(d.context.flateStream(ops)));
    return Array.from(await d.save());
  });
  await p.goto(URL);
  await p.setInputFiles('#fileInput', { name: 'busy-sheet.pdf', mimeType: 'application/pdf', buffer: Buffer.from(made) });
  await p.waitForTimeout(4000);
  const later = p.locator('button[value=later]'); // (Recover unsaved work? from an earlier run)
  if (await later.isVisible() || await later.waitFor({ timeout: 3000 }).then(() => true, () => false)) { await later.click(); await p.waitForTimeout(500); }
  await p.evaluate(() => document.activeElement?.blur());
  const page = await p.locator('.page').first().boundingBox();
  await p.keyboard.press('g');
  const x0 = page.x + page.width * 0.3; const y0 = page.y + page.height * 0.3;
  await p.mouse.move(x0, y0); await p.mouse.down();
  await p.mouse.move(x0 + page.width * 0.25, y0 + page.height * 0.25, { steps: 6 });
  await p.evaluate(() => { window.__long = []; new PerformanceObserver((l) => l.getEntries().forEach((e) => window.__long.push(Math.round(e.duration)))).observe({ type: 'longtask', buffered: false }); });
  const t0 = Date.now();
  await p.mouse.up();
  await p.waitForFunction(() => /Snapshot copied/.test(document.querySelector('#hint')?.textContent || ''), null, { timeout: 60000 });
  const ms = Date.now() - t0;
  check(ms < LIMIT, `ready to paste in under ${LIMIT / 1000} s`, `${ms} ms`);
  check(await p.locator('#busy').isHidden(), 'the "Taking a snapshot" cover is gone');
  const hint = await p.locator('#hint').textContent();
  check(/stays sharp at any size/.test(hint), 'copied as the drawing (sharp), not a picture', hint.slice(0, 80));
  // Paste it in the same place straight away, while it's still being trimmed in the background.
  const before = await p.locator('g.item').count();
  const pics = await p.locator('g.item image').count();
  const tp = Date.now();
  await p.keyboard.press('Control+Shift+v'); await p.waitForTimeout(50);
  if (await p.locator('g.item').count() === before) await p.keyboard.press('Meta+Shift+v');
  // It shows at once (drawn from the first copy), not only once it's trimmed: waiting for that left
  // it blank for seconds on a big sheet on the Mac.
  const shown = await p.waitForFunction((n) => document.querySelectorAll('g.item image').length > n, pics, { timeout: 5000 }).then(() => Date.now() - tp, () => null);
  check(shown !== null && shown < 1000, 'the pasted snapshot shows straight away', shown === null ? 'never' : `${shown} ms`);
  // When the trimmed copy is drawn it takes the screen picture's place without a blank moment.
  await p.evaluate((n) => { window.__gone = 0; const t = Date.now(); const look = () => { if (document.querySelectorAll('g.item image').length <= n) window.__gone++; if (Date.now() - t < 3000) setTimeout(look, 5); }; look(); }, pics);
  await p.waitForTimeout(3000); // (the trimming, then the picture for other apps)
  check(await p.evaluate(() => window.__gone) === 0, 'it never goes blank while the trimmed copy is swapped in', `${await p.evaluate(() => window.__gone)} blank looks`);
  const href = await p.evaluate(() => [...document.querySelectorAll('g.item image')].map((i) => i.getAttribute('href') || '').pop());
  check(/^data:/.test(href), 'it shows the picture drawn from the trimmed copy by now', href.slice(0, 20));
  const long = await p.evaluate(() => window.__long);
  const worst = Math.max(0, ...long);
  check(worst < STALL, `the page never stops responding for ${STALL} ms or more meanwhile`, `longest ${worst} ms of ${JSON.stringify(long)}`);
  check(await p.locator('g.item').count() === before + 1, 'it pastes');
  await b.close();
  console.log(failed ? `${failed} failed` : 'all ok');
  process.exit(failed ? 1 : 0);
})();
