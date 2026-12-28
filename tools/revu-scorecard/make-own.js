// The other half of the scorecard's test files: PlanMark's own markups, one of each kind that another app
// may draw again its own way, on sheets with linework under them (so a fill that turns solid shows).
// Open the file in Foxit (or Revu), change the markups there, save it under another name, then compare.py.
// Run with `python3 serve.py` going (PM_URL: another PlanMark version's server):
//   node tools/revu-scorecard/make-own.js <out.pdf>
// The same markups whatever the version, so two versions' files can be compared.
const { chromium } = require('playwright');
const fs = require('fs');
const BASE = (process.env.PM_URL || 'http://127.0.0.1:8765').replace(/\/(index\.html)?$/, '');

const [W, H] = [792, 612];
const RED = '#d0021b', BLUE = '#1c62b9';
const items = [];
const sheets = []; // { title, rotate, notes: [[x, y, words]] }
let page = -1;
const sheet = (title, rotate = 0) => { page++; sheets.push({ title, rotate, notes: [] }); };
const say = (x, y, words) => sheets[page].notes.push([x, y, words]);
// (a turned sheet is laid out as it's seen; its markups are kept in the page's own coordinates)
const seen = ([x, y]) => (sheets[page].rotate ? [H - y, x] : [x, y]);
const seenBox = (r) => { const [a, b] = [seen([r[0], r[1]]), seen([r[2], r[3]])]; return [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[0], b[0]), Math.max(a[1], b[1])]; };
const add = (id, type, x) => items.push({ id, type, page, color: RED, width: 1, author: 'Tester', created: '2026-12-28T12:00:00Z', ...x,
  ...(x.rect ? { rect: seenBox(x.rect) } : {}), ...(x.pts ? { pts: x.pts.map(seen) } : {}), ...(x.clouds ? { clouds: x.clouds.map((c) => c.map(seen)) } : {}),
  ...(x.leaders ? { leaders: x.leaders.map((l) => ({ ...l, tip: seen(l.tip) })) } : {}) });
const scaled = () => add(`scale${page + 1}`, 'viewport', { pageScale: true, name: 'Page', rect: [0, 0, W, H], color: '#000000', scale: { inchesPerPt: 240 / 72, display: 'ft', label: '1" = 20\'' } });
const words = { fontSize: 12, pad: 4, fill: null, fillOpacity: 1, leaders: [] };
const box = (x, y, w, h) => [[x, y], [x + w, y], [x + w, y + h], [x, y + h]];

sheet('1  Cloud+ with and without a note border');
say(40, 520, 'Borderless note, two clouds, 3 pt line');
add('own01-bare', 'cloudplus', { ...words, width: 3, noBox: true, text: 'REVISE BOTH', rect: [60, 430, 170, 460], pts: box(230, 440, 90, 60), clouds: [box(230, 340, 90, 60)] });
say(400, 520, 'The same with its border on');
add('own01-box', 'cloudplus', { ...words, width: 3, text: 'REVISE BOTH', rect: [420, 430, 530, 460], pts: box(590, 440, 90, 60), clouds: [box(590, 340, 90, 60)] });
for (const [i, w] of [1, 3, 5].entries()) {
  say(40 + i * 245, 280, `Note without a border, ${w} pt cloud, 4 pt margin`);
  add(`own04-w${w}`, 'cloudplus', { ...words, width: w, noBox: true, text: 'THREE WORDS WRAP HERE AT THE MARGIN', rect: [50 + i * 245, 180, 150 + i * 245, 240], pts: box(185 + i * 245, 170, 70, 60) });
}

for (const rot of [0, 90]) {
  sheet(`${rot ? 3 : 2}  Borderless callouts and short Cloud+ leaders${rot ? ', on a turned sheet' : ''}`, rot);
  const k = rot ? 'r' : '';
  for (const [i, end] of ['closed', 'open'].entries()) {
    say(40 + i * 360, 520, `Borderless callout, ${end} arrow`);
    add(`own02${k}-${end}`, 'callout', { ...words, width: 1.5, noBox: true, leaderEnd: end, text: 'NOTE STAYS HERE', rect: [150 + i * 360, 420, 280 + i * 360, 446], leaders: [{ id: 'l1', tip: [70 + i * 360, 380] }] });
  }
  for (const [i, gap] of [3, 5, 8].entries()) {
    say(40 + i * 245, 300, `Cloud ${gap} pt from its note`);
    add(`own03${k}-g${gap}`, 'cloudplus', { ...words, fontSize: 24, text: 'A', rect: [50 + i * 245, 200, 130 + i * 245, 240], pts: box(136 + gap + i * 245, 185, 80, 70) });
  }
}

sheet('4  Text');
const tight = { width: 0, fontSize: 12, pad: 1, lh: 1.15 };
const T = [
  ['underW', 'Underlined W wider than its box', { text: 'W', underline: true, w: 10.5, h: 14 }],
  ['italic', 'Italic, tight', { text: 'fjord ff', italic: true, w: 44, h: 14 }],
  ['caps', 'Accented capitals', { text: '\u00c9TAGE \u00d1 \u00c5', w: 72, h: 14 }],
  ['desc', 'Descenders', { text: 'gypsy jpq', w: 62, h: 14 }],
  ['kern', 'AV and TW on one line', { text: 'AVATAR TWO WAY', w: 112, h: 14 }],
  ['multi', 'Three lines', { text: 'ONE\nTWO\nTHREE', w: 60, h: 44 }],
  ['times', 'Times', { text: 'AV TWO words that wrap in Times', font: 'times', w: 110, h: 30 }],
  ['courier', 'Courier', { text: 'AV TWO wraps', font: 'cour', w: 110, h: 30 }],
  ['mixed', 'Mixed bold and italic', { rich: [{ t: 'Plain ', b: false, i: false, u: false }, { t: 'BOLD ', b: true, i: false, u: false }, { t: 'slanted', b: false, i: true, u: false }], text: 'Plain BOLD slanted', w: 140, h: 16 }],
  ['typewriter', 'Typewriter text', { text: 'Typed on the sheet', typewriter: true, w: 120, h: 15 }],
  ['border', 'Bordered, see-through yellow', { text: 'SEE THROUGH', width: 2, fill: '#ffff00', fillOpacity: 0.4, pad: 4, w: 110, h: 26 }],
  ['turned', 'Turned 30 degrees, 3 pt border', { text: 'TURNED', width: 3, pad: 4, angle: 30, w: 90, h: 28 }],
];
T.forEach(([id, cap, { w, h, ...x }], i) => {
  const [cx, cy] = [50 + (i % 3) * 245, 500 - Math.floor(i / 3) * 115];
  say(cx - 10, cy + 20, cap);
  add(`own05-${id}`, 'text', { ...words, ...tight, ...x, rect: [cx, cy - h, cx + w, cy] });
});

sheet('5  Leaders and see-through fills');
scaled();
const three = (x) => [{ id: 'l1', tip: [x, 400] }, { id: 'l2', tip: [x, 440] }, { id: 'l3', tip: [x, 480] }];
say(40, 520, 'Three leaders, with a border'); add('own06-box', 'callout', { ...words, width: 1.5, text: 'THREE PLACES', rect: [160, 425, 270, 451], leaders: three(60) });
say(400, 520, 'Three leaders, no border'); add('own06-bare', 'callout', { ...words, width: 1.5, noBox: true, text: 'THREE PLACES', rect: [520, 425, 630, 451], leaders: three(420) });
for (const [i, o] of [0.25, 0.5].entries()) {
  const y = 250 - i * 130;
  const f = { fill: '#ffff00', fillOpacity: o, width: 2 };
  say(40, y + 75, `${o * 100}% fill: rectangle, polygon, area, volume, Cloud+, border kept solid (from Bluebeam)`);
  add(`own07-rect${o * 100}`, 'rect', { ...f, rect: [50, y, 130, y + 60] });
  add(`own07-poly${o * 100}`, 'polygon', { ...f, pts: [[160, y], [240, y], [220, y + 60], [170, y + 50]] });
  add(`own07-area${o * 100}`, 'area', { ...f, pts: box(270, y, 90, 60) });
  add(`own07-vol${o * 100}`, 'volume', { ...f, depth: 24, pts: box(390, y, 90, 60) });
  add(`own07-plus${o * 100}`, 'cloudplus', { ...words, width: 2, cloudFill: '#ffff00', cloudFillOpacity: o, text: 'FILL', rect: [505, y + 20, 550, y + 42], pts: box(580, y, 70, 60) });
  add(`own07-apart${o * 100}`, 'rect', { ...f, fillApart: true, rect: [680, y, 750, y + 60] });
}

sheet('6  Measurements, 1 inch = 20 feet');
scaled();
say(40, 530, 'Length of 80 ft: make it 100 ft long'); add('own08-length', 'measure', { color: BLUE, pts: [[60, 480], [348, 480]] });
say(420, 530, 'Diameter of 10 ft, 1 pt line'); add('own09-dia1', 'radius', { asDiameter: true, pts: [[460, 480], [478, 480]] });
say(600, 530, 'Diameter of 40 ft, 6 pt line'); add('own09-dia6', 'radius', { asDiameter: true, width: 6, pts: [[680, 450], [752, 450]] });
say(40, 420, 'Dimension reading VARIES'); add('own11-varies', 'dim', { text: 'VARIES', fontSize: 10, pts: [[60, 370], [240, 370], [240, 395]] });
say(300, 420, 'Dimension with its length'); add('own11-real', 'dim', { fontSize: 10, pts: [[320, 340], [500, 340], [500, 365]] });
say(40, 310, 'Area with a cut-out'); add('own08-area', 'area', { fill: BLUE, fillOpacity: 0.2, pts: box(60, 200, 150, 90), cutouts: [box(90, 220, 40, 40)] });
say(260, 310, 'Polylength'); add('own08-poly', 'polylength', { pts: [[280, 210], [380, 210], [380, 280], [460, 280]] });
say(500, 310, 'Radius'); add('own08-radius', 'radius', { pts: [[580, 240], [630, 240]] });
say(40, 170, 'Angle'); add('own08-angle', 'angle', { pts: [[180, 70], [70, 70], [150, 150]] });

sheet('7  Counts, arcs and line ends');
say(40, 530, 'Two counts with one name: 3 and 5');
for (const [set, color, xs] of [['a', RED, [70, 120, 170]], ['b', BLUE, [260, 310, 360, 410, 460]]]) { // (one markup a mark, as the app keeps them; countSet: two counts, as from Bluebeam)
  xs.forEach((x, i) => add(`own10-${set}${i + 1}`, 'count', { subject: 'Valve', color, countSet: `own10-${set}1`, pts: [[x, 480]] }));
}
say(520, 530, 'Arc, and an arc with an arrow');
add('own12-arc', 'line', { width: 2, pts: [[520, 440], [610, 440]], bend: [0.5] });
add('own12-arrow', 'line', { width: 2, pts: [[635, 440], [725, 440]], bend: [0.5], endEnd: 'closed' });
[['circle', 'closed'], ['dot', 'circle'], ['diamond', 'none'], ['rclosed', 'closed'], ['ropen', 'open'], ['tick', 'butt'], ['square', 'diamond']].forEach(([a, b], i) => {
  const [x, y] = [60 + (i % 3) * 245, 380 - Math.floor(i / 3) * 90];
  say(x - 20, y + 25, `${a} / ${b}`);
  add(`own13-${a}-${b}`, 'polyline', { width: 2, pts: [[x, y], [x + 150, y]], startEnd: a, endEnd: b });
});
say(285, 225, 'Hollow diamond ends'); add('own13-hollow', 'polyline', { width: 2, pts: [[305, 190], [455, 190]], startEnd: 'diamond', endEnd: 'diamond', endFill: 'none' });

sheet('8  Thick borders');
for (const [i, w] of [1, 3, 6].entries()) {
  const x = 50 + i * 245;
  say(x, 520, `${w} pt line`);
  add(`own16-rect${w}`, 'rect', { width: w, rect: [x, 420, x + 100, 490] });
  add(`own16-oval${w}`, 'ellipse', { width: w, rect: [x + 115, 420, x + 215, 490] });
  add(`own16-turned${w}`, 'rect', { width: w, angle: 30, rect: [x + 20, 290, x + 110, 340] });
  add(`own16-text${w}`, 'text', { ...words, width: w, text: 'BOX', rect: [x + 130, 300, x + 200, 330] });
  add(`own16-callout${w}`, 'callout', { ...words, width: w, text: 'LED', rect: [x + 110, 200, x + 180, 230], leaders: [{ id: 'l1', tip: [x + 20, 170] }] });
}

// Text boxes of shapes only PlanMark has, saved as groups: the outline, the words and an arrow per leader.
for (const rot of [0, 90]) {
  sheet(`${rot ? 10 : 9}  PlanMark's own text box shapes${rot ? ', on a turned sheet' : ''}: each a group`, rot);
  const k = rot ? 'r' : '';
  ['ellipse', 'triangle', 'hexagon', 'diamond', 'octagon', 'rounded', 'detail'].forEach((boxShape, i) => {
    const x = 40 + i * 104;
    const text = boxShape === 'detail' ? '5\nC-301' : 'NOTE 5';
    const look = { ...words, boxShape, text, textAlign: 'center', vAlign: 'middle', width: 2, fill: '#ffff00', fillOpacity: 0.4 };
    say(x, 520, boxShape);
    add(`own17${k}-${boxShape}`, 'text', { ...look, rect: [x, 440, x + 88, 505] });
    add(`own17${k}-${boxShape}-led`, 'callout', { ...look, fill: null, textColor: BLUE, rect: [x, 300, x + 88, 365], leaders: [{ id: 'l1', tip: [x + 10, 405] }, { id: 'l2', tip: [x + 80, 260] }] });
    add(`own17${k}-${boxShape}-turned`, 'callout', { ...look, lineStyle: 'dashed', angle: 30, rect: [x, 130, x + 80, 185], leaders: [{ id: 'l1', tip: [x + 40, 75] }] });
  });
}

// In the page: the sheets, and other apps' markups PlanMark must hand back untouched, then PlanMark's.
const MAKE = async ({ base, items, sheets, W, H }) => {
  const { PDFDocument, StandardFonts, PDFName, PDFString: S, rgb, degrees } = await import(`${base}/vendor/pdf-lib.esm.min.js`);
  const { exportPdf } = await import(`${base}/src/pdfio.js`);
  await (await import(`${base}/src/fonts.js`)).initFonts();
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (const s of sheets) {
    const p = doc.addPage(s.rotate ? [H, W] : [W, H]);
    const at = (x, y) => (s.rotate ? { x: H - y, y: x } : { x, y });
    const write = (x, y, t, size, color) => p.drawText(t, { ...at(x, y), size, font, color, rotate: degrees(s.rotate) });
    for (let y = 40; y < H - 60; y += 20) p.drawLine({ start: at(30, y), end: at(W - 30, y), thickness: 0.3, color: rgb(0.8, 0.8, 0.8) });
    write(30, H - 36, s.title, 14, rgb(0, 0, 0));
    for (const [x, y, t] of s.notes) write(x, y, t, 8, rgb(0.3, 0.3, 0.3));
    if (s.rotate) p.node.set(PDFName.of('Rotate'), doc.context.obj(s.rotate));
  }
  const p = doc.addPage([W, H]);
  p.drawText(`${sheets.length + 1}  Kept as they are: an empty note box, a flag, and a kind PlanMark doesn't edit`, { x: 30, y: H - 36, size: 14, font });
  const c = doc.context;
  const drawn = (R, ops) => c.register(c.stream(ops, { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, R[2] - R[0], R[3] - R[1]] }));
  const other = (NM, Rect, ops, more) => c.register(c.obj({ Type: 'Annot', F: 4, NM: S.of(NM), Rect, AP: { N: drawn(Rect, ops) }, ...more }));
  p.node.set(PDFName.of('Annots'), c.obj([
    other('OTHEREMPTYBOXAAA', [60, 420, 200, 480], '1 0 0 RG 2 w 1 1 138 58 re S', { Subtype: 'FreeText', Subj: S.of('Text Box'), Contents: S.of(''), DA: S.of('1 0 0 rg /Helv 12 Tf'), BS: { W: 2, S: 'S' } }),
    other('OTHERFLAGAAAAAAA', [260, 440, 420, 470], '0.5 0.1 0.15 rg 0 0 160 30 re f', { Subtype: 'FreeText', Subj: S.of('Flag'), Flag: { Type: 'Flag' }, RD: [14.5, 5.5, 5.5, 5.5], C: [0.5, 0.1, 0.15], DA: S.of('0 0 0 rg /Helv 12 Tf'), BS: { W: 0, S: 'S' } }),
    other('OTHERSCREENAAAAA', [480, 420, 620, 480], '0 0.4 0 RG 3 w 5 5 m 135 55 l S 5 55 m 135 5 l S', { Subtype: 'Watermark', Contents: S.of('kept') }),
  ]));
  const out = await exportPdf(await doc.save(), items);
  let s = ''; for (let i = 0; i < out.length; i += 32768) s += String.fromCharCode(...out.subarray(i, i + 32768));
  return btoa(s);
};
(async () => {
  const to = process.argv[2];
  if (!to) { console.error('usage: node make-own.js <out.pdf>'); process.exit(2); }
  const b = await chromium.launch();
  const p = await b.newPage();
  await p.goto(`${BASE}/tests/icons.html`); // (any light page of that server's: the code is loaded from there)
  fs.writeFileSync(to, Buffer.from(await p.evaluate(MAKE, { base: BASE, items, sheets, W, H }), 'base64'));
  await b.close();
  console.log(`${items.filter((i) => i.type !== 'viewport').length} of PlanMark's markups and 3 of others' on ${sheets.length + 1} sheets`);
})().catch((e) => { console.error(e); process.exit(1); });
