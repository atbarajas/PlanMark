// Other apps' markups made PlanMark's as a file opens, safely (from ChatGPT's review of PR 80), clicked
// through in the real app: subjects kept exactly (RFI / rfi), one that comes to nothing (a line with no
// ends) stays listed, a measurement whose scale would change another measurement stays as it was;
// and with two tabs, a reload held mid-way while the other tab comes in front never lands in it, and
// the first tab finishes when it's back (with nothing doubled).
// Run with `python3 serve.py` going, then: node tests/ui-foreign-safe.js
// (needs Playwright: NODE_PATH=$(npm root -g) if it's installed globally). Exits 1 on a failure.
const { chromium } = require('playwright');

const URL = 'http://127.0.0.1:8765/index.html';
let failed = 0;
const check = (ok, name, info) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${info ? ` (${info})` : ''}`); if (!ok) failed++; };

// A PDF (pages pages) with the markups `spec` names, made in the page with pdf-lib; base64.
const makePdf = (p, spec, pages = 1) => p.evaluate(async ([spec, pages]) => {
  const { PDFDocument, PDFName, PDFString } = await import('/vendor/pdf-lib.esm.min.js');
  const doc = await PDFDocument.create();
  for (let i = 0; i < pages; i++) doc.addPage([612, 792]).drawRectangle({ x: 40, y: 40, width: 532, height: 712, borderWidth: 1 });
  const c = doc.context;
  const S = (t) => PDFString.of(t);
  const ann = (o) => c.register(c.obj({ Type: 'Annot', F: 4, T: S('jreviewer'), C: [1, 0, 0], BS: { W: 1, S: 'S' }, ...o }));
  const measure = (ftPerPt) => c.obj({ Type: 'Measure', Subtype: 'RL', R: S('scale'), X: [c.obj({ U: S('ft'), C: ftPerPt })], D: [c.obj({ U: S('ft'), C: 1 })] });
  const list = [];
  for (const m of spec) {
    if (m.k === 'rect') list.push(ann({ Subtype: 'Square', Subj: S(m.subj), Rect: m.r }));
    if (m.k === 'cloud') list.push(ann({ Subtype: 'Polygon', IT: 'PolygonCloud', BE: { S: 'C', I: 2 }, Subj: S(m.subj), Vertices: m.v, Rect: m.r }));
    if (m.k === 'noends') list.push(ann({ Subtype: 'Line', Subj: S('Broken line'), Rect: m.r }));
    if (m.k === 'len') list.push(ann({ Subtype: 'Line', IT: 'LineDimension', Subj: S(m.subj), L: m.l, Rect: [m.l[0] - 5, m.l[1] - 5, m.l[2] + 5, m.l[3] + 5], Measure: measure(m.ftPerPt) }));
  }
  doc.getPage(0).node.set(PDFName.of('Annots'), c.obj(list));
  const bytes = await doc.save();
  let s = '';
  for (const x of bytes) s += String.fromCharCode(x);
  return btoa(s);
}, [spec, pages]);

const open = async (p, b64, name) => {
  await p.setInputFiles('#fileInput', { name, mimeType: 'application/pdf', buffer: Buffer.from(b64, 'base64') });
};
const rows = (p) => p.evaluate(() => [...document.querySelectorAll('#mtBody tr[data-row], #mtBody tr[data-fref]')].map((r) => ({ foreign: !!r.dataset.fref, text: r.innerText.replace(/\s+/g, ' ').trim() })));

(async () => {
  const b = await chromium.launch();
  const p = await b.newPage({ viewport: { width: 1400, height: 900 } });
  p.on('pageerror', (e) => { console.log('page error:', e.message); failed++; });
  p.on('dialog', async (d) => { await d.accept(); });
  await p.addInitScript(() => {
    localStorage.setItem('planmark.styleBar', JSON.stringify('top'));
    localStorage.setItem('planmark.mlCols', JSON.stringify(['type', 'page', 'measure', 'author']));
  });
  await p.goto(URL);

  // 1. Subjects, a line with no ends, two measurements at different scales.
  const one = await makePdf(p, [
    { k: 'rect', subj: 'RFI', r: [60, 600, 100, 640] }, { k: 'rect', subj: 'RFI', r: [120, 600, 160, 640] }, { k: 'rect', subj: 'rfi', r: [180, 600, 220, 640] },
    { k: 'noends', r: [300, 600, 360, 640] },
    // 72 pt at 10 ft per inch: 10 ft. The second (20 ft per inch) sits over it: a scale box for it would change the first.
    { k: 'len', subj: 'Water Main', l: [100, 300, 172, 300], ftPerPt: 10 / 72 },
    { k: 'len', subj: 'Sewer', l: [110, 305, 182, 305], ftPerPt: 20 / 72 },
  ]);
  await open(p, one, 'one.pdf');
  await p.waitForTimeout(3000);
  const later = p.locator('button[value=later]');
  if (await later.isVisible()) { await later.click(); await p.waitForTimeout(500); }
  await p.click('#btnMarkups');
  await p.waitForTimeout(600);
  let r = await rows(p);
  const subj = r.filter((x) => /^(RFI|rfi)\b/.test(x.text)).map((x) => x.text.split(' ')[0]).sort();
  check(JSON.stringify(subj) === JSON.stringify(['RFI', 'RFI', 'rfi']), 'subjects kept exactly as written', subj.join(','));
  check(r.some((x) => x.foreign && /Broken line/.test(x.text)), 'the line with no ends stays listed (left as it was)', r.map((x) => x.text).join(' / '));
  const water = r.find((x) => /Water Main/.test(x.text));
  const sewer = r.find((x) => /Sewer/.test(x.text));
  check(water && !water.foreign && /10(\.0+)?\s*(ft|')/.test(water.text), 'the first measurement is PlanMark\'s and still reads 10 ft', water?.text);
  check(sewer && sewer.foreign, 'the one whose scale would change it is left as it was', sewer?.text);

  // 2. Two tabs: A's reload held while B comes in front.
  await p.evaluate(() => { window.__gateHeld = 0; window.__loadDocGate = (keepView) => (keepView ? new Promise((ok) => { window.__gateHeld++; window.__releaseGate = ok; }) : null); });
  const a = await makePdf(p, [{ k: 'cloud', subj: 'CCO', v: [400, 600, 440, 600, 440, 560, 400, 560], r: [390, 550, 450, 610] }, { k: 'rect', subj: 'BC-63', r: [60, 100, 120, 160] }], 1);
  const bb = await makePdf(p, [{ k: 'rect', subj: 'BC-65', r: [200, 200, 260, 260] }], 2);
  await open(p, a, 'A.pdf');
  await p.waitForFunction(() => window.__gateHeld > 0, null, { timeout: 15000 }); // (A's markups made PlanMark's; its reload held)
  await open(p, bb, 'B.pdf');
  await p.waitForTimeout(2500);
  await p.evaluate(() => { window.__loadDocGate = null; window.__releaseGate(); });
  await p.waitForTimeout(2500);
  const pagesHere = () => p.evaluate(() => [...document.querySelectorAll('.pages:not([hidden]) .page')].length);
  check(await pagesHere() === 2, 'B still shows its own two pages after A\'s held reload ends', String(await pagesHere()));
  r = await rows(p);
  check(r.length === 1 && /BC-65/.test(r[0].text) && !r[0].foreign, 'B: its own markup, made PlanMark\'s too', r.map((x) => x.text).join(' / '));
  check(/B\.pdf/.test(await p.title()), 'B is the one in front', await p.title());
  await p.evaluate(() => window.planmarkHost.command('prevTab'));
  await p.waitForTimeout(3000);
  check(await pagesHere() === 1, 'A shows its one page', String(await pagesHere()));
  r = await rows(p);
  check(r.length === 2 && r.every((x) => !x.foreign), 'A: its two markups, PlanMark\'s, nothing doubled or left over', r.map((x) => x.text).join(' / '));
  check(await p.evaluate(() => document.querySelectorAll('.pages:not([hidden]) svg .fann').length) === 0, 'A: no originals left under them');

  await b.close();
  process.exit(failed ? 1 : 0);
})();
