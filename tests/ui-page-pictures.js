// UI check: pictures (PNG, JPG and PDF stamps) are in every picture PlanMark makes of a page: the one it
// gives AI apps (view_page), the print preview, and the markup summary's snapshots. PNG and JPG stamps
// were left out of all three, though they showed on screen and in the saved PDF. Also asked for at once
// after opening, before the stamps' artwork is ready.
// Run with serve.py running: node tests/ui-page-pictures.js
const { chromium } = require('playwright');

// What's red, green and blue in a picture, as shares of it.
const COUNT = () => {
  window.__countPicture = async (bytes, type) => {
    const bmp = await createImageBitmap(new Blob([bytes], { type }));
    const c = document.createElement('canvas'); c.width = bmp.width; c.height = bmp.height;
    c.getContext('2d').drawImage(bmp, 0, 0);
    return window.__count(c);
  };
  window.__count = (c) => {
    const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
    const n = { red: 0, green: 0, blue: 0 };
    for (let i = 0; i < d.length; i += 4) {
      const [r, g, b] = [d[i], d[i + 1], d[i + 2]];
      if (r > 180 && g < 80 && b < 80) n.red++;
      else if (g > 130 && r < 80 && b < 80) n.green++;
      else if (b > 180 && r < 80 && g < 80) n.blue++;
    }
    return Object.fromEntries(Object.entries(n).map(([k, v]) => [k, +(v / (c.width * c.height)).toFixed(4)]));
  };
};

(async () => {
  let failed = 0;
  const check = (ok, what, got) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}${ok ? '' : `: ${JSON.stringify(got)}`}`); if (!ok) failed++; };
  const browser = await chromium.launch();
  try {
    const open = async () => {
      const page = await (await browser.newContext({ viewport: { width: 1400, height: 900 } })).newPage();
      page.setDefaultTimeout(15000);
      page.on('pageerror', (e) => check(false, 'no page error', e.message));
      page.on('dialog', (d) => { check(false, 'no message', d.message()); return d.accept(); });
      await page.addInitScript(COUNT);
      await page.goto('http://127.0.0.1:8765/index.html');
      await page.waitForFunction(() => window.planmark && window.planmarkMCP);
      await page.waitForTimeout(700);
      if (await page.$('#recoverDlg[open]')) await page.click('#recoverDlg button[value="later"]');
      return page;
    };

    // Two blank pages, each with a red PNG, a green JPG and a blue PDF stamp (100 × 100 of 600 × 400: 0.0417 of the page).
    const first = await open();
    const file = await first.evaluate(async () => {
      const { PDFDocument, rgb } = await import('/vendor/pdf-lib.esm.min.js');
      const { addAsset } = await import('/src/stamps.js');
      const doc = await PDFDocument.create();
      doc.addPage([600, 400]); doc.addPage([600, 400]);
      await window.planmark.openBytes(await doc.save(), 'pictures.pdf');
      const flat = (color, type) => new Promise((ok) => {
        const c = document.createElement('canvas'); c.width = c.height = 80;
        const g = c.getContext('2d'); g.fillStyle = color; g.fillRect(0, 0, 80, 80);
        c.toBlob(async (b) => ok(new Uint8Array(await b.arrayBuffer())), type);
      });
      const art = await PDFDocument.create();
      art.addPage([80, 80]).drawRectangle({ x: 0, y: 0, width: 80, height: 80, color: rgb(0, 0, 1) });
      const kinds = [['png', await flat('#ff0000', 'image/png')], ['jpg', await flat('#00c800', 'image/jpeg')], ['pdf', await art.save()]];
      for (const page of [0, 1]) {
        kinds.forEach(([kind, bytes], i) => {
          const asset = `test-${kind}-${page}`;
          addAsset({ id: asset, kind, name: kind, bytes });
          const x = 50 + i * 180;
          window.planmark.addItemForTest({ id: `${kind}${page}`, type: 'stamp', kind, asset, name: kind, page, rect: [x, 150, x + 100, 250], opacity: 1, color: '#000000' });
        });
      }
      return [...await window.planmark.buildPdf()];
    });
    await first.close();

    const page = await open();
    const view = (args) => page.evaluate(async (a) => {
      const line = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'view_page', arguments: a } });
      const ans = await window.planmarkMCP.handle(line);
      const res = (typeof ans === 'string' ? JSON.parse(ans) : ans).result;
      const pic = res.content.find((c) => c.type === 'image');
      return pic ? window.__countPicture(Uint8Array.from(atob(pic.data), (c) => c.charCodeAt(0)), pic.mimeType) : res;
    }, args);
    const all = (n, share) => ['red', 'green', 'blue'].every((k) => Math.abs(n[k] - share) < share * 0.1);

    await page.evaluate((b) => window.planmark.openBytes(new Uint8Array(b), 'pictures.pdf'), file);
    let n = await view({ page: 2 });
    check(all(n, 1 / 24), 'AI apps: a page asked for right after opening has its three pictures', n);
    n = await view({ page: 1 });
    check(all(n, 1 / 24), 'AI apps: so does the page on screen', n);
    n = await view({ page: 1, turn: 90 });
    check(all(n, 1 / 24), 'AI apps: and turned', n);
    n = await view({ page: 1, region: [40, 140, 160, 260] });
    check(n.red > 0.6 && !n.green && !n.blue, 'AI apps: zoomed in on the PNG, only that one', n);
    n = await view({ page: 1, markups: false });
    check(!n.red && !n.green && !n.blue, 'AI apps: none with markups left out', n);

    await page.click('#btnPrint');
    await page.waitForSelector('#printDlg[open]');
    const preview = () => page.evaluate(() => window.__count(document.querySelector('#prCanvas')));
    for (let i = 0; i < 40 && !(n = await preview()).blue; i++) await page.waitForTimeout(100);
    check(n.blue > 0 && Math.abs(n.red - n.blue) < n.blue * 0.1 && Math.abs(n.green - n.blue) < n.blue * 0.1, 'print preview: all three pictures', n);
    await page.keyboard.press('Escape');

    await page.evaluate(() => document.querySelector('#btnSummary2').click());
    await page.waitForSelector('#summaryDlg[open]');
    await page.selectOption('#smFormat', 'pdf');
    await page.selectOption('#smWhich', 'all');
    await page.evaluate(() => { window.__exportSink = (bytes) => { window.__saved = bytes; }; document.querySelector('#smSnaps').checked = true; document.querySelector('#summaryDlg button[value="ok"]').click(); });
    await page.waitForFunction(() => window.__saved);
    n = await page.evaluate(async () => {
      const pdfjs = await import('/vendor/pdf.min.mjs');
      const d = await pdfjs.getDocument({ data: window.__saved }).promise;
      const p = await d.getPage(1);
      const vp = p.getViewport({ scale: 1 });
      const c = document.createElement('canvas'); c.width = vp.width; c.height = vp.height;
      await p.render({ canvasContext: c.getContext('2d'), viewport: vp }).promise;
      return window.__count(c);
    });
    check(n.blue > 0 && n.red > n.blue * 0.8 && n.green > n.blue * 0.8, 'markup summary: all three pictures in its snapshots', n);
  } finally { await browser.close(); }
  console.log(failed ? `${failed} failed` : 'all passed');
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
