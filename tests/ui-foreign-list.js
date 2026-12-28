// Markups made in other apps (Bluebeam, RedColumn…), clicked through in the real app (main.js isn't
// covered by tests/index.html): as the file opens they become PlanMark markups, a Bluebeam callout
// with one /LE name and a Bluebeam arc too, listed like any other with every column showing; an
// Acrobat "AutoCAD SHX Text" box (draws nothing) isn't listed; a kind PlanMark can't draw (a stamp)
// is listed and picked as it is; nothing says "another app".
// Run with `python3 serve.py` going, then: node tests/ui-foreign-list.js
// (needs Playwright: NODE_PATH=$(npm root -g) if it's installed globally). Exits 1 on a failure.
const { chromium } = require('playwright');

const URL = 'http://127.0.0.1:8765/index.html';
let failed = 0;
const check = (ok, name, info) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${info ? ` (${info})` : ''}`); if (!ok) failed++; };

(async () => {
  const b = await chromium.launch();
  const p = await b.newPage({ viewport: { width: 1400, height: 900 } });
  p.on('pageerror', (e) => { console.log('page error:', e.message); failed++; });
  p.on('dialog', async (d) => { await d.accept(); });
  await p.addInitScript(() => {
    localStorage.setItem('planmark.styleBar', JSON.stringify('top'));
    // every column of the list showing (none may fail on another app's markup)
    localStorage.setItem('planmark.mlCols', JSON.stringify(['checked', 'type', 'page', 'subject', 'measure', 'layer', 'zone', 'status', 'assignee', 'payitem', 'assembly', 'payqty', 'paymonth',
      'northing', 'easting', 'station', 'offset', 'photos', 'due', 'author', 'date', 'comments', 'color', 'length', 'area', 'volume', 'count', 'lock']));
  });
  await p.goto(URL);
  // A drawing with another app's markups on it (as in the owner's striping plan).
  const b64 = await p.evaluate(async () => {
    const { PDFDocument, PDFName, PDFString } = await import('/vendor/pdf-lib.esm.min.js');
    const doc = await PDFDocument.create();
    const page = doc.addPage([612, 792]);
    page.drawRectangle({ x: 40, y: 40, width: 532, height: 712, borderWidth: 1 });
    const c = doc.context;
    const S = (t) => PDFString.of(t);
    const ann = (o) => c.register(c.obj({ Type: 'Annot', F: 4, ...o }));
    page.node.set(PDFName.of('Annots'), c.obj([
      ann({ Subtype: 'FreeText', IT: 'FreeTextCallout', LE: 'OpenArrow', T: S('jreviewer'), Subj: S('Architect'), Contents: S('SHIFTED DAYLIGHT LINE'), Rect: [100, 100, 220, 196], RD: [5, 5, 5, 51],
        CL: [117, 190, 125, 150, 125, 146], C: [1, 0, 0], BS: { W: 1, S: 'S' }, DA: S('1 0 0 rg /Helv 12 Tf') }),
      ann({ Subtype: 'Circle', IT: 'CircleArc', Angle1: 0, Angle2: 90, T: S('jreviewer'), Subj: S('Arc'), Rect: [299, 299, 401, 401], RD: [1, 1, 1, 1], C: [1, 0, 0], BS: { W: 2, S: 'S' } }),
      ann({ Subtype: 'Square', F: 64, Border: [0, 0, 0], T: S('AutoCAD SHX Text'), Contents: S('STA 10+00'), Rect: [60, 60, 100, 70] }),
      ann({ Subtype: 'Polygon', IT: 'PolygonCloud', BE: { S: 'C', I: 2 }, T: S('Sam Rivera'), Subj: S('CCO'), Contents: S('Note 8: New R81'), NBData: S('{"type":"cloud"}'),
        Vertices: [400, 600, 440, 600, 440, 560, 400, 560], Rect: [390, 550, 450, 610], C: [0.9, 0, 0.9], BS: { W: 2.5, S: 'S' } }),
      ann({ Subtype: 'Stamp', Name: 'Approved', T: S('jreviewer'), Subj: S('Released'), Rect: [450, 100, 550, 140] }),
    ]));
    const bytes = await doc.save();
    let s = '';
    for (const x of bytes) s += String.fromCharCode(x);
    return btoa(s);
  });
  await p.setInputFiles('#fileInput', { name: 'other-apps.pdf', mimeType: 'application/pdf', buffer: Buffer.from(b64, 'base64') });
  await p.waitForTimeout(2500);
  const later = p.locator('button[value=later]');
  if (await later.isVisible()) { await later.click(); await p.waitForTimeout(500); }

  await p.waitForTimeout(2000); // (converted as it opens)
  check(await p.evaluate(() => document.querySelectorAll('g.item').length) === 3, 'callout, arc and cloud are PlanMark markups as the file opens');
  check(!(await p.evaluate(() => document.querySelector('#busy')?.hidden === false && /Convert/.test(document.querySelector('#busy').textContent))), 'no "converting" message');
  await p.click('#btnMarkups');
  await p.waitForTimeout(600);
  const count = await p.textContent('#mtCount');
  check(/^4 markups$/.test(count.trim()), 'four markups in the list', count);
  const rows = await p.evaluate(() => [...document.querySelectorAll('#mtBody tr[data-row], #mtBody tr[data-fref]')].map((r) => r.innerText.replace(/\s+/g, ' ').trim()));
  check(rows.some((r) => /CCO/.test(r) && /Sam Rivera/.test(r) && /Note 8/.test(r)), 'RedColumn\'s cloud: its subject, author and comment', rows.join(' / '));
  check(rows.some((r) => /Architect/.test(r) && /SHIFTED DAYLIGHT LINE/.test(r) && /jreviewer/.test(r)), 'Bluebeam\'s callout: its subject, text and author');
  check(rows.some((r) => /^Arc\b/.test(r) && /jreviewer/.test(r)), 'Bluebeam\'s arc');
  check(rows.some((r) => /Released/.test(r)), 'the stamp, listed as it is');
  check(!rows.some((r) => /AutoCAD/.test(r)), 'no AutoCAD SHX Text box');
  check(!/other app/i.test(await p.evaluate(() => document.body.innerText)), 'nothing says "other app"');

  // Sorted by Author: grouped like any markups.
  await p.click('#mtHead th[data-sort="author"]');
  await p.waitForTimeout(600);
  const groups = await p.evaluate(() => [...document.querySelectorAll('#mtBody tr.mlgroup')].map((r) => r.innerText.replace(/\s+/g, ' ').trim()));
  check(groups.some((g) => /jreviewer\s*3/.test(g)) && groups.some((g) => /Sam Rivera\s*1/.test(g)), 'grouped by author', groups.join(' / '));

  // Search finds them.
  await p.fill('#mlSearch', 'released');
  await p.waitForTimeout(600);
  const found = await p.evaluate(() => document.querySelectorAll('#mtBody tr[data-fref], #mtBody tr[data-row]').length);
  check(found === 1, 'search finds the stamp', String(found));
  await p.fill('#mlSearch', '');
  await p.waitForTimeout(600);

  // The stamp's row picks it; its details say nothing about where it came from.
  await p.locator('#mtBody tr[data-fref]', { hasText: 'Released' }).click();
  await p.waitForTimeout(800);
  check(await p.evaluate(() => !!document.querySelector('#mtBody tr.sel[data-fref]')), 'the stamp\'s row is picked');
  const props = await p.evaluate(() => document.querySelector('#props')?.innerText || '');
  check(/released/i.test(props) && !/another app/i.test(props), 'its details name it, not where it came from', props.replace(/\s+/g, ' ').slice(0, 120));

  // A converted one: a status set straight from the list, like any markup.
  const sel = p.locator('#mtBody tr[data-row]', { hasText: 'CCO' }).locator('select[data-status]');
  check(await sel.count() === 1, 'the cloud has a status menu in the list');

  await b.close();
  process.exit(failed ? 1 : 0);
})();
