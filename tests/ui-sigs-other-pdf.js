// The Signatures panel always tells about the PDF in front: after a signed one, opening an unsigned one
// (or closing the last one) leaves nothing of the first one's signatures in it, also while it's opening.
// The app host is stood in for here.
// Run with `python3 serve.py` going, then: node tests/ui-sigs-other-pdf.js
const { chromium } = require('playwright');

const URL = 'http://127.0.0.1:8765/index.html';
let failed = 0;
const check = (ok, name, info) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${!ok && info ? ` (${info})` : ''}`); if (!ok) failed++; };
const NONE = 'No signatures in this PDF. Sign… lets you draw where yours goes.';

(async () => {
  const b = await chromium.launch();
  const p = await (await b.newContext({ viewport: { width: 1400, height: 900 } })).newPage();
  p.on('pageerror', (e) => { console.log('page error:', e.message); failed++; });
  p.on('dialog', (d) => d.accept());
  await p.addInitScript(() => {
    window.planmarkWinHost = { postMessage: async (m) => {
      if (!['idList', 'idCreate', 'sign', 'verifySig', 'certTrust'].includes(m.cmd)) return undefined;
      const r = await (await fetch('/__host', { method: 'POST', body: JSON.stringify(m) })).json();
      if (r.error) throw new Error(r.error);
      return r.result;
    } };
  });
  await p.goto(URL);
  await p.waitForTimeout(800);
  const later = p.locator('button[value=later]');
  if (await later.isVisible()) { await later.click(); await p.waitForTimeout(300); }

  // A plain PDF, and one certified for form fill-in only (the panel has a note about that too).
  const { plain, signed } = await p.evaluate(async () => {
    const host = (m) => window.planmarkWinHost.postMessage(m);
    const S = await import('/src/sign.js');
    const { PDFDocument } = await import('/vendor/pdf-lib.esm.min.js');
    const d = await PDFDocument.create();
    d.addPage([612, 792]);
    const plain = await d.save({ useObjectStreams: false });
    let ids = await host({ cmd: 'idList' });
    if (!ids.length) { await host({ cmd: 'idCreate', name: 'Test Engineer' }); ids = await host({ cmd: 'idList' }); }
    const prep = await S.prepareSignature(plain, { page: 0, rect: [400, 700, 580, 760], name: ids[0].name, look: { lines: ['Signed'] }, lock: 'certify2' });
    const { cms } = await host({ cmd: 'sign', id: ids[0].id, data: btoa(Array.from(prep.toSign, (c) => String.fromCharCode(c)).join('')) });
    return { plain: [...plain], signed: [...S.fillSignature(prep, Uint8Array.from(atob(cms), (c) => c.charCodeAt(0)))] };
  });
  const open = async (name, bytes) => {
    await p.setInputFiles('#fileInput', { name, mimeType: 'application/pdf', buffer: Buffer.from(bytes) });
    await p.waitForFunction((n) => window.planmark.state.fileName === n && window.planmark.state.pdf, name);
    await p.waitForTimeout(1200);
  };
  const panel = () => p.evaluate(() => ({
    shown: !!document.querySelector('#sgList').offsetParent || !!document.querySelector('#sgSummary').offsetParent,
    says: document.querySelector('#sgSummary').textContent,
    rows: document.querySelectorAll('#sgList li').length,
    note: !document.querySelector('#sgLockNote').hidden,
  }));
  const is = async (name, want) => { const got = await panel(); check(JSON.stringify(got) === JSON.stringify({ shown: true, ...want }), name, JSON.stringify(got)); };
  const SIGNED = { says: '1 digital signature.', rows: 1, note: true };

  await open('signed.pdf', signed);
  await is('a signed PDF: its signature and its note are in the panel', SIGNED);

  // Every state the panel is in from the moment the next PDF's tab takes over.
  await p.evaluate(() => {
    window.__stale = 0;
    const look = () => { if (window.planmark.state.fileName !== 'signed.pdf' && document.querySelector('#sgList li')) window.__stale++; window.__raf = requestAnimationFrame(look); };
    look();
  });
  await open('plain.pdf', plain);
  const stale = await p.evaluate(() => { cancelAnimationFrame(window.__raf); return window.__stale; });
  await is('an unsigned PDF opened after it: no signatures', { says: NONE, rows: 0, note: false });
  check(stale === 0, 'nor while it was opening', `${stale} frames`);
  if (process.env.OUT) await p.screenshot({ path: process.env.OUT });

  const tab = (name) => p.locator('#tabbar .tab', { hasText: name }).first().click({ timeout: 5000 });
  await tab('signed.pdf'); await p.waitForTimeout(500);
  await is('back to the signed one: its signature again', SIGNED);
  await tab('plain.pdf'); await p.waitForTimeout(500);
  await is('and to the unsigned one: none', { says: NONE, rows: 0, note: false });

  // A PDF that doesn't open leaves the one in front as it was, signature and all.
  await tab('signed.pdf'); await p.waitForTimeout(500);
  await p.setInputFiles('#fileInput', { name: 'broken.pdf', mimeType: 'application/pdf', buffer: Buffer.from('not a PDF') });
  await p.waitForTimeout(1500);
  await is('one that doesn\'t open: the signed one is back in front, with its signature', SIGNED);

  for (let i = 0; i < 2; i++) { await p.locator('#tabbar .tclose').first().click({ timeout: 5000 }); await p.waitForTimeout(600); }
  await is('both closed: nothing left in the panel', { says: 'Open a PDF to see or add signatures.', rows: 0, note: false });

  await b.close();
  console.log(failed ? `${failed} failed` : 'all passed');
  process.exit(failed ? 1 : 0);
})();
