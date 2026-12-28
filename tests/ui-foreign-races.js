// Other apps' markups made PlanMark's as a file opens (second ChatGPT review of PR 80), clicked through
// in the real app: an edit made while the tidied PDF is still being read stays an edit (title says
// edited); a tab's scan for other apps' markups that ends while another tab is in front isn't lost
// (its markups become PlanMark's once it's back); a measurement brought in never changes what a
// dimension already on the sheet reads, and keeps its own exact scale (10.015 ft is not 10 ft).
// Run with `python3 serve.py` going, then: node tests/ui-foreign-races.js
// (needs Playwright: NODE_PATH=$(npm root -g) if it's installed globally). Exits 1 on a failure.
const { chromium } = require('playwright');

const URL = 'http://127.0.0.1:8765/index.html';
let failed = 0;
const check = (ok, name, info) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${info ? ` (${info})` : ''}`); if (!ok) failed++; };

// A PDF: PlanMark items `mine` (saved by PlanMark), then other apps' markups `spec` added; base64.
const makePdf = (p, mine, spec, pages = 1) => p.evaluate(async ([mine, spec, pages]) => {
  const { PDFDocument, PDFName, PDFString, PDFArray } = await import('/vendor/pdf-lib.esm.min.js');
  const { exportPdf } = await import('/src/pdfio.js');
  const { initFonts } = await import('/src/fonts.js');
  await initFonts();
  const blank = await PDFDocument.create();
  for (let i = 0; i < pages; i++) blank.addPage([612, 792]).drawRectangle({ x: 40, y: 40, width: 532, height: 712, borderWidth: 1 });
  const base = mine.length ? await exportPdf(await blank.save(), mine) : await blank.save();
  const doc = await PDFDocument.load(base);
  const c = doc.context;
  const S = (t) => PDFString.of(t);
  const ann = (o) => c.register(c.obj({ Type: 'Annot', F: 4, T: S('jreviewer'), C: [1, 0, 0], BS: { W: 1, S: 'S' }, ...o }));
  const measure = (ftPerPt) => c.obj({ Type: 'Measure', Subtype: 'RL', R: S('scale'), X: [c.obj({ U: S('ft'), C: ftPerPt })], D: [c.obj({ U: S('ft'), C: 1 })] });
  const page = doc.getPage(0).node;
  const list = page.lookupMaybe(PDFName.of('Annots'), PDFArray) || c.obj([]);
  for (const m of spec) {
    if (m.k === 'rect') list.push(ann({ Subtype: 'Square', Subj: S(m.subj), Rect: m.r }));
    if (m.k === 'lenm') list.push(ann({ Subtype: 'Line', IT: 'LineDimension', Subj: S(m.subj), L: m.l, Rect: [m.l[0] - 5, m.l[1] - 5, m.l[2] + 5, m.l[3] + 5], Measure: c.obj({ Type: 'Measure', Subtype: 'RL', R: S('scale'), X: [c.obj({ U: S('m'), C: m.mPerPt })], D: [c.obj({ U: S('m'), C: 1 })] }) }));
    if (m.k === 'len') list.push(ann({ Subtype: 'Line', IT: 'LineDimension', Subj: S(m.subj), L: m.l, Rect: [m.l[0] - 5, m.l[1] - 5, m.l[2] + 5, m.l[3] + 5], Measure: measure(m.ftPerPt), Contents: S(m.contents || '') }));
  }
  page.set(PDFName.of('Annots'), list);
  const bytes = await doc.save();
  let s = '';
  for (const x of bytes) s += String.fromCharCode(x);
  return btoa(s);
}, [mine, spec, pages]);

const open = async (p, b64, name) => {
  await p.setInputFiles('#fileInput', { name, mimeType: 'application/pdf', buffer: Buffer.from(b64, 'base64') });
};
const rows = (p) => p.evaluate(() => [...document.querySelectorAll('#mtBody tr[data-row], #mtBody tr[data-fref]')].map((r) => ({ foreign: !!r.dataset.fref, text: r.innerText.replace(/\s+/g, ' ').trim() })));
const closeAll = (p) => p.evaluate(async () => { for (let i = 0; i < 8; i++) window.planmarkHost.command('closeTab'); });

(async () => {
  const b = await chromium.launch();
  const p = await b.newPage({ viewport: { width: 1400, height: 900 } });
  p.on('pageerror', (e) => { console.log('page error:', e.message); failed++; });
  p.on('dialog', async (d) => { await d.dismiss(); });
  await p.addInitScript(() => {
    localStorage.setItem('planmark.styleBar', JSON.stringify('top'));
    localStorage.setItem('planmark.mlCols', JSON.stringify(['type', 'page', 'measure', 'author']));
  });
  await p.goto(URL);
  const later = async () => { const l = p.locator('button[value=later]'); if (await l.isVisible()) { await l.click(); await p.waitForTimeout(400); } };

  // 1. An edit while the tidied PDF is being read stays an edit.
  await p.evaluate(() => { window.__gateHeld = 0; window.__loadDocGate = (keepView) => (keepView ? new Promise((ok) => { window.__gateHeld++; window.__releaseGate = ok; }) : null); });
  const one = await makePdf(p, [], [{ k: 'rect', subj: 'BC-63', r: [60, 600, 120, 660] }]);
  await open(p, one, 'edit.pdf');
  await p.waitForFunction(() => window.__gateHeld > 0, null, { timeout: 15000 });
  await later();
  check(!/•/.test(await p.title()), 'opened and converted: not edited yet', await p.title());
  // Draw a rectangle (r, drag) while the reload is held.
  await p.keyboard.press('r');
  const box = await p.locator('.pages:not([hidden]) .page').first().boundingBox();
  await p.mouse.move(box.x + 250, box.y + 250);
  await p.mouse.down();
  await p.mouse.move(box.x + 330, box.y + 320, { steps: 6 });
  await p.mouse.up();
  await p.waitForTimeout(400);
  check(/^•/.test(await p.title()), 'the new rectangle marks it edited', await p.title());
  await p.evaluate(() => { window.__loadDocGate = null; window.__releaseGate(); });
  await p.waitForTimeout(2500);
  check(/^•/.test(await p.title()) && /edited/.test(await p.locator('#fileName').innerText()), 'still edited once the tidied PDF is in (the edit still has to be saved)', await p.title());
  await p.keyboard.press('Escape');
  await p.click('#btnMarkups');
  await p.waitForTimeout(500);
  let r = await rows(p);
  check(r.length === 2 && r.every((x) => !x.foreign), 'both markups there: the converted one and the new one', r.map((x) => x.text).join(' / '));
  check(await p.evaluate(() => document.querySelectorAll('.pages:not([hidden]) svg .fann').length) === 0, 'no original left under it');

  // 2. A's scan held until B is in front: A's markups still become PlanMark's when it's back.
  await p.evaluate(() => { window.__scans = 0; window.__scanGate = () => (window.__scans++ === 0 ? new Promise((ok) => { window.__releaseScan = ok; }) : null); });
  const a = await makePdf(p, [], [{ k: 'rect', subj: 'CCO #8', r: [60, 100, 120, 160] }, { k: 'rect', subj: 'BC-65', r: [200, 100, 260, 160] }]);
  const bb = await makePdf(p, [], [{ k: 'rect', subj: 'Reviewer', r: [300, 300, 360, 360] }], 2);
  await open(p, a, 'A.pdf');
  await p.waitForFunction(() => window.__scans > 0, null, { timeout: 15000 });
  await p.waitForTimeout(300);
  await open(p, bb, 'B.pdf');
  await p.waitForTimeout(2500);
  await p.evaluate(() => { window.__scanGate = null; window.__releaseScan(); });
  await p.waitForTimeout(1500);
  r = await rows(p);
  check(/B\.pdf/.test(await p.title()) && r.length === 1 && /Reviewer/.test(r[0].text) && !r[0].foreign, 'B in front, with only its own markup', r.map((x) => x.text).join(' / '));
  await p.evaluate(() => window.planmarkHost.command('prevTab'));
  await p.waitForTimeout(3000);
  r = await rows(p);
  check(/A\.pdf/.test(await p.title()) && r.length === 2 && r.every((x) => !x.foreign), 'A back in front: its two markups are PlanMark\'s', r.map((x) => x.text).join(' / '));
  check(await p.evaluate(() => document.querySelectorAll('.pages:not([hidden]) svg .fann').length) === 0, 'A: no originals left under them');

  // 3. Scales: a dimension already on the sheet (no scale there) reads the same; a measurement at
  // 10.015 ft per inch on a sheet scaled 1" = 10' keeps its own value.
  const dimFar = { id: 'dfar', type: 'dim', page: 0, pts: [[400, 650], [472, 650], [436, 670]], color: '#ff0000', width: 1 };
  const dimNear = { id: 'dnear', type: 'dim', page: 0, pts: [[100, 210], [172, 210], [136, 230]], color: '#ff0000', width: 1 };
  const three = await makePdf(p, [dimFar], [{ k: 'len', subj: 'Water Main', l: [100, 300, 172, 300], ftPerPt: 10 / 72 }]);
  await open(p, three, 'dims.pdf');
  await p.waitForTimeout(3000);
  await later();
  r = await rows(p);
  const dimRow = (x) => /dim/i.test(x.text) || /1\.00"/.test(x.text);
  const water = r.find((x) => /Water Main/.test(x.text));
  check(water && !water.foreign && /10(\.0+)?\s*(ft|')/.test(water.text), 'a measurement away from the dimension comes in at its own scale (10 ft)', water?.text);
  check(r.some((x) => !x.foreign && /1\.00"/.test(x.text)), 'the dimension still reads 1.00" on paper (no scale was put over it)', r.map((x) => x.text).join(' / '));
  const four = await makePdf(p, [dimNear], [{ k: 'len', subj: 'Sewer', l: [100, 205, 172, 205], ftPerPt: 10 / 72 }]);
  await open(p, four, 'dims2.pdf');
  await p.waitForTimeout(3000);
  await later();
  r = await rows(p);
  const sewer = r.find((x) => /Sewer/.test(x.text));
  check(sewer && sewer.foreign, 'a measurement right over a dimension stays as it was (its scale would change the dimension)', sewer?.text);
  check(r.some((x) => !x.foreign && /1\.00"/.test(x.text)), 'and the dimension still reads 1.00"', r.map((x) => x.text).join(' / '));
  const vp10 = { id: 'v10', type: 'viewport', page: 0, rect: [0, 0, 612, 792], name: 'Page 1', color: '#1c7ed6', scale: { inchesPerPt: 120 / 72, display: 'ft', label: '1" = 10\'' } };
  const five = await makePdf(p, [vp10], [{ k: 'len', subj: 'Storm', l: [100, 400, 172, 400], ftPerPt: 10.015 / 72 }]);
  await open(p, five, 'exact.pdf');
  await p.waitForTimeout(3000);
  await later();
  r = await rows(p);
  const storm = r.find((x) => /Storm/.test(x.text));
  check(storm && !storm.foreign && !/10'-0"|\b10\.00\b/.test(storm.text), 'a 10.015 ft measurement doesn\'t become 10 ft', storm?.text);
  // An area on a sheet scaled 20 ft per inch across and 5 up: 72 x 72 pt reads 100 sq ft, perimeter
  // 50 ft. A 10 ft-per-inch box over it would keep 100 sq ft but make the perimeter 40 ft: the
  // measurement that would need it stays as it was.
  const vpXY = { id: 'vxy', type: 'viewport', page: 0, rect: [0, 0, 612, 792], name: 'Page 1', color: '#1c7ed6', scale: { inchesPerPt: 240 / 72, yInchesPerPt: 60 / 72, display: 'ft', label: 'custom' } };
  const area = { id: 'a1', type: 'area', page: 0, pts: [[100, 400], [172, 400], [172, 472], [100, 472]], color: '#ff0000', width: 1, subject: 'Pad' };
  const six = await makePdf(p, [vpXY, area], [{ k: 'len', subj: 'Curb', l: [100, 400, 172, 472], ftPerPt: 10 / 72 }]);
  await open(p, six, 'perimeter.pdf');
  await p.waitForTimeout(3000);
  await later();
  r = await rows(p);
  const curb = r.find((x) => /Curb/.test(x.text));
  check(curb && curb.foreign, 'a measurement whose scale would change an area\'s perimeter (50 ft to 40 ft) stays as it was', r.map((x) => x.text).join(' / '));
  // A measurement in feet (Details › Units: ft) inside a 1" = 10' box, and a metric one at the very
  // same scale running out of that box: a box for the metric one would keep "12'" on screen but give
  // the first one's assembly metres (Length 3.6576, not 12). It stays as it was.
  const vpBox = { id: 'vbox', type: 'viewport', page: 0, rect: [50, 250, 300, 350], name: 'Plan', color: '#1c7ed6', scale: { inchesPerPt: 120 / 72, display: 'ft', label: '1" = 10\'' } };
  const len12 = { id: 'l12', type: 'measure', page: 0, pts: [[100, 300], [186.4, 300]], color: '#ff0000', width: 1, subject: 'Curb LF', lenUnit: 'ft' };
  const seven = await makePdf(p, [vpBox, len12], [{ k: 'lenm', subj: 'Metric run', l: [100, 310, 400, 310], mPerPt: 0.0254 * 120 / 72 }]);
  await open(p, seven, 'assembly.pdf');
  await p.waitForTimeout(3000);
  await later();
  r = await rows(p);
  const run = r.find((x) => /Metric run/.test(x.text));
  check(run && run.foreign, 'a metric measurement whose box would switch a feet measurement\'s assembly to metres stays as it was', r.map((x) => x.text).join(' / '));
  check(r.some((x) => /Curb LF/.test(x.text) && /12(\.0+)?'/.test(x.text)), 'and that one still reads 12\'', r.map((x) => x.text).join(' / '));

  await b.close();
  process.exit(failed ? 1 : 0);
})();
