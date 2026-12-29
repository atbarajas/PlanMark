// What a drag with the Redact tool marks on a drawing with words all over it, and the Bookmarks panel
// filling in when it's already open as a PDF opens (one file, or several at once).
// Run with `python3 serve.py` going, then: node tests/ui-redact-drag.js. Exits 1 on a failure.
const { chromium } = require('playwright');
const path = require('path');

const URL = 'http://127.0.0.1:8765/index.html';
let failed = 0;
const check = (ok, name, info) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${info ? ` (${info})` : ''}`); if (!ok) failed++; };

(async () => {
  const { PDFDocument, PDFName, PDFString, StandardFonts, degrees } = await import(path.join(__dirname, '..', 'vendor', 'pdf-lib.esm.min.js'));
  const H = 600;
  // y from the top, like the mouse
  const make = async (mark = 'Sheet one', marks = 1) => {
    const d = await PDFDocument.create();
    const f = await d.embedFont(StandardFonts.Helvetica);
    const pg = d.addPage([800, H]);
    const t = (s, x, y, size = 12, more = {}) => pg.drawText(s, { x, y: H - y, size, font: f, ...more });
    t('TARGET', 300, 300, 14);
    t('ELM ST', 60, 60); t('OAK AVE', 640, 80); t('PINE', 90, 330); t('CEDAR', 600, 280); t('NOTE 7', 420, 360); t('BIRCH', 200, 470); t('MAPLE', 700, 500);
    ['First line of the note', 'second line of the note', 'third line of the note'].forEach((s, i) => t(s, 460, 420 + i * 15));
    t('A new paragraph here', 460, 482);
    t('SIDEWAYS', 40, 560, 14, { rotate: degrees(90) });
    // One word in two pieces (its first letter in another font), upright and along a slanted street.
    const f2 = await d.embedFont(StandardFonts.TimesRoman);
    const pieces = (x, y, deg, first, rest) => {
      const w = f2.widthOfTextAtSize(first, 14); const a = (deg * Math.PI) / 180;
      pg.drawText(first, { x, y: H - y, size: 14, font: f2, rotate: degrees(deg) });
      t(rest, x + w * Math.cos(a), y - w * Math.sin(a), 14, { rotate: degrees(deg) });
    };
    pieces(250, 250, 90, 'I', 'DENTIFIER'); t('OTHER', 250, 100, 14, { rotate: degrees(90) }); t('ASIDE', 275, 250, 14, { rotate: degrees(90) });
    pieces(420, 250, 30, 'S', 'TREET');
    t('LABEL', 700, 300, 14, { rotate: degrees(90) }); t('I', 700, 248, 14, { rotate: degrees(45) }); // another label, at an angle, just past its end
    t('RIVER ROAD', 60, 200, 14, { rotate: degrees(11) }); // a street name, a little off level
    // Two utility labels side by side, 13 apart, the upper one starting further left and running longer.
    const s11 = Math.sin((11 * Math.PI) / 180); const c11 = Math.cos((11 * Math.PI) / 180);
    t('WATER', 100, 400, 12, { rotate: degrees(11) });
    t('SANITARY SEWER', 100 - 13 * s11 - 6 * c11, 400 - 13 * c11 + 6 * s11, 12, { rotate: degrees(11) });
    pieces(560, 200, 11, 'H', 'ILL ROAD'); pieces(560, 150, 4, 'L', 'AKE ROAD');
    pieces(420, 540, 180, 'U', 'PSIDE'); pieces(200, 160, 270, 'D', 'OWNWARD');
    const root = d.context.nextRef();
    const refs = Array.from({ length: marks }, () => d.context.nextRef());
    d.context.assign(root, d.context.obj({ Type: 'Outlines', First: refs[0], Last: refs[marks - 1], Count: marks }));
    refs.forEach((r, i) => d.context.assign(r, d.context.obj({ Title: PDFString.of(i ? `${mark} ${i}` : mark), Parent: root, Dest: [pg.ref, 'Fit'], ...(i ? { Prev: refs[i - 1] } : {}), ...(i < marks - 1 ? { Next: refs[i + 1] } : {}) })));
    d.catalog.set(PDFName.of('Outlines'), root);
    return Buffer.from(await d.save({ useObjectStreams: false }));
  };
  const b = await chromium.launch();
  const p = await b.newPage({ viewport: { width: 1400, height: 950 } });
  p.on('pageerror', (e) => { console.log('page error:', e.message); failed++; });
  p.on('dialog', (d) => d.accept(d.type() === 'prompt' ? 'Mine' : undefined));
  const start = async () => {
    await p.goto(URL);
    await p.waitForTimeout(800);
    const later = p.locator('button[value=later]');
    if (await later.isVisible()) { await later.click(); await p.waitForTimeout(300); }
  };
  const pdf = async (name, mark, marks) => ({ name, mimeType: 'application/pdf', buffer: await make(mark, marks) });
  const rows = () => p.locator('#bmList').innerText();

  // The Bookmarks panel, open before the PDF is.
  await start();
  await p.evaluate(() => { planmarkHost.command('panel:bookmarks'); });
  await p.waitForTimeout(300);
  check(await p.locator('#bmList').isVisible(), 'the Bookmarks panel is open');
  await p.setInputFiles('#fileInput', await pdf('One.pdf', 'Sheet one'));
  await p.waitForTimeout(2000);
  check(/Sheet one/.test(await rows()), 'an open Bookmarks panel lists the bookmarks of a PDF just opened', await rows());
  // Several at once: the first one's bookmarks are still being read when the second comes forward.
  await p.setInputFiles('#fileInput', [await pdf('Two.pdf', 'Sheet two', 3000), await pdf('Three.pdf', 'Sheet three')]);
  await p.waitForTimeout(6000);
  check(/Sheet three/.test(await rows()), 'the last of several has its bookmarks');
  await p.locator('.tab, [data-tab]').filter({ hasText: 'Two' }).first().click();
  await p.waitForTimeout(800);
  check(/Sheet two/.test(await rows()), 'and so has the one opened before it', (await rows()).slice(0, 40));

  // Edits made while the bookmarks are still being read (held here) wait for them, and none are lost.
  const hold = () => p.evaluate(() => { window.__navGate = () => new Promise((r) => { window.__letGo = r; }); });
  const letGo = async () => { await p.evaluate(() => { window.__navGate = null; window.__letGo(); }); await p.waitForTimeout(500); };
  const tab = async (t) => { await p.locator('.tab, [data-tab]').filter({ hasText: t }).first().click(); await p.waitForTimeout(500); };
  const openHeld = async (name, mark) => { await start(); await hold(); await p.setInputFiles('#fileInput', await pdf(name, mark)); await p.waitForTimeout(1500); await p.evaluate(() => { planmarkHost.command('panel:bookmarks'); }); await p.waitForTimeout(200); };
  await openHeld('Slow.pdf', 'Slow one');
  await p.click('#bmAdd');
  await p.waitForTimeout(300);
  check(!/Mine/.test(await rows()) && /reading this PDF/.test(await p.locator('#hint').textContent()), 'adding a bookmark while they\'re being read waits, and says so');
  await letGo();
  check(/Slow one[\s\S]*Mine/.test(await rows()), 'then it goes in after the file\'s own', await rows());
  const box = async () => { // a rectangle: an undo step of its own
    const pg = await p.locator('#viewer .page').first().boundingBox();
    await p.evaluate(() => document.activeElement?.blur());
    await p.keyboard.press('r');
    await p.mouse.move(pg.x + 100, pg.y + 150); await p.mouse.down(); await p.mouse.move(pg.x + 200, pg.y + 220, { steps: 5 }); await p.mouse.up();
    await p.waitForTimeout(200);
  };
  await openHeld('Undo.pdf', 'Kept one');
  await box();
  await letGo();
  await p.evaluate(() => { planmarkHost.command('undo'); });
  await p.waitForTimeout(500);
  check(/Kept one/.test(await rows()), 'undoing a markup made meanwhile keeps the bookmarks', await rows());
  await openHeld('Behind.pdf', 'Behind one');
  await box();
  await p.click('#bmAdd');
  await p.evaluate(() => { const g = window.__navGate; window.__navGate = null; window.__was = g; });
  await p.setInputFiles('#fileInput', await pdf('Front.pdf', 'Front one'));
  await p.waitForTimeout(1500);
  await letGo();
  check(/Front one/.test(await rows()) && !/Mine/.test(await rows()), 'with another PDF in front by then, nothing is added to that one', await rows());
  await tab('Behind');
  check(/Behind one/.test(await rows()), 'and the one behind has its own when it\'s back', await rows());
  await p.evaluate(() => { planmarkHost.command('undo'); });
  await p.waitForTimeout(500);
  check(/Behind one/.test(await rows()), 'also after an undo there', await rows());
  // A page edit meanwhile waits too, so the bookmarks and labels move with the pages.
  await openHeld('Pages.pdf', 'Turned one');
  await p.evaluate(() => { document.querySelector('#thumbs [data-act=rotR]').click(); });
  await p.waitForTimeout(500);
  const wide = async () => { const g = await p.locator('#viewer .page').first().boundingBox(); return g.width > g.height; };
  check(await wide(), 'turning the page waits');
  await letGo();
  await p.waitForTimeout(1500);
  check(!(await wide()) && /Turned one/.test(await rows()), 'then it turns, and the bookmarks are kept', await rows());

  // Redact drags.
  await start();
  await p.setInputFiles('#fileInput', await pdf('Plan.pdf'));
  await p.waitForTimeout(2000);
  await p.evaluate(() => document.activeElement?.blur());
  const drag = async (from, to, alt) => {
    const pg = await p.locator('#viewer .page').first().boundingBox();
    const k = pg.width / 800;
    const at = ([x, y]) => [pg.x + x * k, pg.y + y * k];
    await p.keyboard.press('Shift+R');
    await p.waitForTimeout(100);
    if (alt) await p.keyboard.down('Alt');
    await p.mouse.move(...at(from)); await p.mouse.down(); await p.waitForTimeout(150);
    await p.mouse.move(...at(to), { steps: 8 }); await p.mouse.up();
    if (alt) await p.keyboard.up('Alt');
    await p.waitForTimeout(300);
    // the marks, as boxes in page points from the top left
    const out = await p.evaluate(([px, py, kk]) => [...document.querySelectorAll('#viewer .page svg [data-id] path, #viewer .page svg [data-id] polygon, #viewer .page svg [data-id] rect')].map((el) => { const r = el.getBoundingClientRect(); return [(r.left - px) / kk, (r.top - py) / kk, (r.right - px) / kk, (r.bottom - py) / kk].map(Math.round); }).filter((r) => r[2] > r[0] && r[3] > r[1]), [pg.x, pg.y, k]);
    await p.keyboard.press('Escape');
    await p.evaluate(() => { planmarkHost.command('undo'); });
    await p.waitForTimeout(300);
    return [...new Set(out.map(String))].map((s) => s.split(',').map(Number));
  };
  const near = (r, w, tol = 4) => !!r && r.every((v, i) => Math.abs(v - w[i]) <= tol);
  let m = await drag([292, 283], [372, 310]);
  check(m.length === 1 && near(m[0], [292, 283, 372, 310]), 'a box drawn around a word, starting right by it, marks that box', JSON.stringify(m));
  m = await drag([293, 295], [520, 440]);
  check(m.length === 1 && near(m[0], [293, 295, 520, 440]), 'a box that starts beside a word and ends on another marks the box', JSON.stringify(m));
  m = await drag([310, 295], [380, 380]);
  check(m.length === 1 && near(m[0], [310, 295, 380, 380]), 'from on a label into empty paper: the box', JSON.stringify(m));
  m = await drag([301, 290], [308, 330]);
  check(m.length === 1 && near(m[0], [301, 290, 308, 330], 2), 'down off a label, within one letter: the box, not nothing', JSON.stringify(m));
  m = await drag([302, 290], [303, 330]);
  check(m.length === 1 && near(m[0], [300, 288, 309, 303]), 'too thin for a box: the letter under it', JSON.stringify(m));
  m = await drag([500, 446], [740, 456]);
  check(m.length === 1 && near(m[0], [500, 446, 740, 456]), 'from a paragraph off to the side: the box', JSON.stringify(m));
  m = await drag([302, 295], [420, 297]);
  check(m.length === 1 && near(m[0], [300, 288, 357, 303]), 'level, past the end of a word: the word', JSON.stringify(m));
  m = await drag([310, 295], [620, 275]);
  check(m.length === 1 && near(m[0], [310, 275, 620, 295]), 'from one label to another elsewhere: the box', JSON.stringify(m));
  m = await drag([302, 295], [358, 296]);
  check(m.length === 1 && m[0][0] >= 296 && m[0][2] <= 366 && m[0][3] - m[0][1] > 10, 'along a word: the word', JSON.stringify(m));
  m = await drag([293, 295], [370, 297]);
  check(m.length === 1 && m[0][0] >= 296 && m[0][2] <= 366 && m[0][3] - m[0][1] > 10, 'along a word from just beside it: the word', JSON.stringify(m));
  m = await drag([284, 290], [296, 300]);
  check(m.length === 1 && near(m[0], [284, 290, 296, 300]), 'beside a word and never reaching it: the box', JSON.stringify(m));
  m = await drag([520, 416], [500, 446]);
  check(m.length === 3 && m.every((r) => r[0] >= 456 && r[2] <= 600), 'down a paragraph: its lines, as before', JSON.stringify(m));
  m = await drag([520, 446], [500, 478]);
  check(m.length === 2, 'on into the next paragraph: both', JSON.stringify(m));
  m = await drag([520, 446], [500, 416], true);
  check(m.length === 1 && near(m[0], [500, 416, 520, 446]), 'with Alt: the box, on text too', JSON.stringify(m));
  m = await drag([35, 552], [120, 500]);
  check(m.length === 1 && near(m[0], [35, 500, 120, 552]), 'from sideways text into empty paper: the box', JSON.stringify(m));
  m = await drag([35, 552], [35, 470]);
  check(m.length === 1 && m[0][0] < 34 && m[0][1] < 500 && m[0][1] > 475, 'along sideways text and past its end: that text', JSON.stringify(m));
  m = await drag([35, 552], [35, 500]);
  check(m.length === 1 && m[0][3] - m[0][1] > 40 && m[0][0] < 34, 'along sideways text: that text', JSON.stringify(m));
  m = await drag([246, 249], [246, 168]);
  check(m.length === 2 && Math.max(...m.map((r) => r[3])) >= 247 && Math.min(...m.map((r) => r[1])) < 175 && m.every((r) => r[2] < 262), 'along a sideways word stored in two pieces: all of it', JSON.stringify(m));
  m = await drag([246, 172], [246, 249]);
  check(m.length === 2, 'and from its other end', JSON.stringify(m));
  m = await drag([242, 249], [250, 80]);
  check(m.length === 1 && near(m[0], [242, 80, 250, 249]), 'on to other text further up: the box', JSON.stringify(m));
  m = await drag([248, 247], [272, 200]);
  check(m.length === 1 && near(m[0], [248, 200, 272, 247]), 'across to the text beside it: the box', JSON.stringify(m));
  m = await drag([421, 245], [465, 220]);
  check(m.length === 2, 'along a slanted street name in two pieces: both', JSON.stringify(m));
  m = await drag([416, 545], [362, 545]);
  check(m.length === 2 && Math.max(...m.map((r) => r[2])) >= 418 && Math.min(...m.map((r) => r[0])) < 372, 'along an upside-down word in two pieces: both', JSON.stringify(m));
  m = await drag([204, 163], [204, 235]);
  check(m.length === 2, 'and one that runs down the page', JSON.stringify(m));
  m = await drag([697, 298], [697, 237]);
  check(m.length === 1 && m[0][1] > 246 && m[0][3] > 296, 'past the end of a sideways label, by one at another angle: only the first', JSON.stringify(m));
  m = await drag([55, 197], [150, 178]);
  check(m.length === 1 && m[0][0] <= 60 && m[0][2] >= 145 && m[0][1] < 182 && m[0][3] >= 198, 'along a slightly slanted name from just beside it: the name', JSON.stringify(m));
  m = await drag([150, 178], [57, 197]);
  check(m.length === 1 && m[0][0] <= 60 && m[0][2] >= 145 && m[0][3] >= 198, 'and from its far end', JSON.stringify(m));
  m = await drag([52, 165], [165, 208]);
  check(m.length === 1 && near(m[0], [52, 165, 165, 208], 2), 'a box drawn around it: the box', JSON.stringify(m));
  for (const [y, what] of [[0, 'on its middle'], [-3, 'a little high'], [3, 'a little low']]) {
    m = await drag([95, 397 + y], [148, 387 + y]);
    check(m.length === 1 && m[0][2] < 150 && m[0][3] >= 398, `along the shorter of two slanted labels close together, ${what}: that one`, JSON.stringify(m));
  }
  m = await drag([88, 386], [195, 365]);
  check(m.length === 1 && m[0][2] > 185 && m[0][3] < 392, 'along the longer: that one', JSON.stringify(m));
  m = await drag([555, 197], [635, 180]);
  check(m.length === 2, 'beside a slanted name in two pieces: both', JSON.stringify(m));
  m = await drag([555, 146], [640, 140]);
  check(m.length === 2, 'and one barely off level', JSON.stringify(m));
  m = await drag([246, 254], [246, 168]);
  check(m.length === 2, 'beside a sideways word in two pieces: both', JSON.stringify(m));
  await b.close();
  console.log(failed ? `${failed} FAILED` : 'all passed');
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
