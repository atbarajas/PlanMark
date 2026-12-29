// The recovery copy (autosave) is made a little at a time, so PlanMark can be worked in meanwhile: a PDF
// of very many objects used to hold everything still for seconds while its copy was made.
// Here: such a PDF, a markup drawn, and frames timed while the copy is made; more drawn meanwhile; a save
// meanwhile; and the copy made a little at a time is the same file as one made in one go.
// Run with `python3 serve.py` going: node tests/ui-autosave-gentle.js [frames | during | saved | same]
// (one part alone, so parts can run side by side)
const { chromium } = require('playwright');

const URL = 'http://127.0.0.1:8765/index.html';
const PART = process.argv[2] || '';
let failed = 0;
const check = (ok, name, info) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${info ? ` (${info})` : ''}`); if (!ok) failed++; };

(async () => {
  const b = await chromium.launch();
  const open = async (objects) => {
    const p = await b.newPage({ viewport: { width: 1400, height: 800 } });
    p.on('pageerror', (e) => { console.log('page error:', e.message); failed++; });
    p.on('dialog', (d) => d.accept());
    await p.addInitScript(() => { // every recovery copy handed over
      window.__copies = [];
      const of = window.fetch;
      window.fetch = function (u, o) {
        const s = String(o?.body || '');
        if (String(u).includes('__host') && s.includes('"recoverySave"')) window.__copies.push({ at: performance.now(), data: JSON.parse(s).data });
        return of.apply(this, arguments);
      };
      window.__itemsIn = async (k) => {
        const { importPdf } = await import('/src/pdfio.js');
        return (await importPdf(Uint8Array.from(atob(window.__copies[k].data), (c) => c.charCodeAt(0)), () => '#000000')).items.length;
      };
    });
    await p.goto(URL);
    await p.waitForFunction(() => window.planmark && window.planmarkHost);
    await p.waitForTimeout(700);
    const later = p.locator('button[value=later]');
    if (await later.isVisible()) await later.click();
    // A PDF of so many small objects, all in use.
    await p.evaluate(async (n) => {
      const { PDFDocument, PDFName } = await import('/vendor/pdf-lib.esm.min.js');
      const doc = await PDFDocument.create();
      doc.addPage([1224, 792]);
      const refs = [];
      for (let i = 0; i < n; i++) refs.push(doc.context.register(doc.context.obj({ A: i, B: [i, i + 1], C: 'Name' })));
      doc.catalog.set(PDFName.of('Many'), doc.context.obj(refs));
      window.__pdf = await doc.save({ objectsPerTick: Infinity });
      await window.planmark.openBytes(window.__pdf.slice(), 'Many.pdf');
    }, objects);
    await p.waitForTimeout(1200);
    const at = await p.locator('.page').first().boundingBox();
    const draw = async (dx) => {
      await p.keyboard.press('Escape');
      await p.keyboard.press('r');
      await p.mouse.move(at.x + 80 + dx, at.y + 200); await p.mouse.down();
      await p.mouse.move(at.x + 120 + dx, at.y + 260, { steps: 5 }); await p.mouse.up();
      await p.keyboard.press('Escape');
    };
    return { p, draw, copies: (n, ms = 40000) => p.waitForFunction((n) => window.__copies.length >= n, n, { timeout: ms }).then(() => true, () => false) };
  };
  const items = (p) => p.evaluate(() => window.planmark.state.items.length);

  const parts = {
    frames: async () => {
      const { p, draw, copies } = await open(250000);
      await draw(0);
      await p.evaluate(() => { window.__worst = 0; let last = performance.now(); (function t() { const n = performance.now(); window.__worst = Math.max(window.__worst, n - last); last = n; requestAnimationFrame(t); })(); });
      check(await copies(1), 'the recovery copy is made');
      const worst = Math.round(await p.evaluate(() => window.__worst));
      check(worst < 900, 'the screen keeps moving while it is', `longest stop ${worst} ms`);
      check(await p.evaluate(() => window.__itemsIn(0)) === 1, 'the copy has the markup');
      await p.close();
    },
    during: async () => {
      const { p, draw, copies } = await open(400000);
      await draw(0);
      await p.waitForTimeout(6500); // (5 s after the change the copy is started; the PDF is big enough that it takes seconds)
      check(await p.evaluate(() => window.__copies.length) === 0, 'the first copy is still being made');
      await draw(100); await draw(200);
      check(await items(p) === 3, 'markups can be drawn meanwhile');
      check(await copies(2, 60000), 'and another copy follows');
      const [one, two] = await p.evaluate(async () => [await window.__itemsIn(0), await window.__itemsIn(1)]);
      check(one === 1 && two === 3, 'the first copy is as it was when it was started, the next has everything', `${one}, ${two}`);
      await p.close();
    },
    saved: async () => {
      const { p, draw } = await open(400000);
      await draw(0);
      await p.waitForTimeout(6500);
      check(await p.evaluate(() => window.__copies.length) === 0, 'the copy is still being made');
      await p.evaluate(() => { window.planmark.state.dirty = false; }); // (as a save leaves it)
      await p.waitForTimeout(9000);
      check(await p.evaluate(() => window.__copies.length) === 0, 'saved meanwhile: the copy is given up');
      await draw(100);
      check(await p.waitForFunction(() => window.__copies.length >= 1, null, { timeout: 40000 }).then(() => true, () => false), 'and the next change gets one');
      await p.close();
    },
    same: async () => {
      const { p } = await open(3000);
      const r = await p.evaluate(async () => {
        const { exportPdf } = await import('/src/pdfio.js');
        const { gentlePace, PaceStopped } = await import('/src/gentle.js');
        const items = [0, 1, 2].map((i) => ({ id: `i${i}`, type: i === 2 ? 'text' : 'rect', page: 0, rect: [100 + i * 90, 100, 180 + i * 90, 160], color: '#ff0000', width: 1, opacity: 1, ...(i === 2 ? { text: 'Words', leaders: [], fontSize: 10, textColor: '#000000' } : {}), created: '2026-01-01T00:00:00Z', modified: '2026-01-01T00:00:00Z' }));
        const opts = { getAsset: () => null, layers: [] };
        const whole = await exportPdf(window.__pdf.slice(), structuredClone(items), opts);
        const pace = gentlePace({ slice: () => 0 }); // (stops at every chance)
        const bits = await exportPdf(window.__pdf.slice(), structuredClone(items), { ...opts, pace });
        pace.done();
        const stopped = await exportPdf(window.__pdf.slice(), items, { ...opts, pace: gentlePace({ slice: () => 0, keepGoing: () => false }) }).then(() => false, (e) => e instanceof PaceStopped);
        const { newSecurity, encryptPdf, decryptPdf } = await import('/src/crypt.js');
        const security = await newSecurity({ openPassword: 'abc' });
        const pace2 = gentlePace({ slice: () => 0 });
        const locked = await encryptPdf(bits, security, pace2);
        pace2.done();
        const reads = (await decryptPdf(locked, 'abc')).bytes.length > 1000;
        return { reads, same: whole.length === bits.length && whole.every((v, i) => v === bits[i]), size: [whole.length, bits.length], stopped };
      });
      check(r.same, 'made a little at a time, the file is the same', r.size.join(' and '));
      check(r.reads, 'a password-protected copy opens with its password');
      check(r.stopped, 'it stops once it isn\'t wanted');
      await p.close();
    },
  };
  for (const [name, run] of Object.entries(parts)) if (!PART || PART === name) await run();
  await b.close();
  console.log(failed ? `${failed} failed` : 'all ok');
  process.exit(failed ? 1 : 0);
})();
