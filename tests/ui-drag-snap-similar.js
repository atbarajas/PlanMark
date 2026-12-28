// Clicked through in the real app: whole markups snapping while they're dragged, Create Similar,
// Shift+Space through stacked markups, and Fill area's Close gaps up to (also on a scanned sheet).
// Run with `python3 serve.py` going, then: node tests/ui-drag-snap-similar.js
const { chromium } = require('playwright');
const path = require('path');

const URL = process.env.PM_URL || 'http://127.0.0.1:8765/index.html';
let failed = 0;
const check = (ok, name, info) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${info !== undefined ? ` (${info})` : ''}`); if (!ok) failed++; };

// A PDF made in the page with the app's own pdf-lib.
const makePdf = (p, kind) => p.evaluate(async (k) => {
  const { PDFDocument, rgb } = await import('/vendor/pdf-lib.esm.min.js');
  const d = await PDFDocument.create();
  const pg = d.addPage([800, 600]);
  if (k === 'lines') {
    const L = (a, b) => pg.drawLine({ start: { x: a[0], y: a[1] }, end: { x: b[0], y: b[1] }, thickness: 1, color: rgb(0, 0, 0) });
    L([100, 100], [290, 100]); L([314, 100], [500, 100]); L([500, 100], [500, 300]); L([500, 300], [100, 300]); L([100, 300], [100, 100]);
    L([600, 400], [750, 400]);
  } else {
    const c = Object.assign(document.createElement('canvas'), { width: 1600, height: 1200 });
    const g = c.getContext('2d');
    g.fillStyle = '#e8e4da'; g.fillRect(0, 0, 1600, 1200);
    g.strokeStyle = '#333'; g.lineWidth = 3;
    g.beginPath(); g.moveTo(580, 1000); g.lineTo(200, 1000); g.lineTo(200, 600); g.lineTo(1000, 600); g.lineTo(1000, 1000); g.lineTo(628, 1000); g.stroke();
    g.fillStyle = '#333'; g.font = '16px sans-serif'; g.fillText('LOT 12', 560, 800);
    const im = await d.embedJpg(await (await fetch(c.toDataURL('image/jpeg', 0.8))).arrayBuffer());
    pg.drawImage(im, { x: 0, y: 0, width: 800, height: 600 });
  }
  return [...await d.save()];
}, kind);

(async () => {
  const b = await chromium.launch();
  const p = await b.newPage({ viewport: { width: 1400, height: 900 } });
  p.on('pageerror', (e) => { console.log('page error:', e.message); failed++; });
  let said = '';
  p.on('dialog', (d) => { said = d.message(); d.accept(); });
  await p.addInitScript(() => {
    for (const [k, v] of Object.entries({ styleBar: 'top', snap: true, snapMarkups: true, snapTrack: false, snapPolar: 0 })) if (localStorage.getItem(`planmark.${k}`) === null) localStorage.setItem(`planmark.${k}`, JSON.stringify(v));
  });
  await p.goto(URL);
  const open = async (kind) => {
    const bytes = await makePdf(p, kind);
    await p.setInputFiles('#fileInput', { name: `${kind}.pdf`, mimeType: 'application/pdf', buffer: Buffer.from(bytes) });
    await p.waitForTimeout(2500);
    const later = p.locator('button[value=later]');
    if (await later.isVisible()) { await later.click(); await p.waitForTimeout(400); }
    await p.evaluate(() => document.activeElement?.blur());
  };
  // The page's place on screen (the drawing's own size is known: 800 x 600 pt).
  const at = async (x, y) => {
    const r = await p.evaluate(() => { const c = [...document.querySelectorAll('#viewer .page, #viewer [data-page]')].find((el) => el.getBoundingClientRect().width > 100).getBoundingClientRect(); return [c.left, c.top, c.width, c.height]; });
    return [r[0] + (x / 800) * r[2], r[1] + ((600 - y) / 600) * r[3]];
  };
  const drag = async (a, c, key, slow) => {
    const [x0, y0] = await at(...a); const [x1, y1] = await at(...c);
    await p.mouse.move(x0, y0);
    await p.mouse.down();
    if (key) await p.keyboard.down(key);
    if (slow) for (let i = 1; i <= 4; i++) await p.mouse.move(x0 - i, y0 + i * 0.5); // (a hand starts slowly)
    await p.mouse.move((x0 + x1) / 2, (y0 + y1) / 2, { steps: 4 });
    await p.mouse.move(x1, y1, { steps: 4 });
    await p.waitForTimeout(80);
    const mark = await p.evaluate(() => document.querySelector('.snapmark text')?.textContent || '');
    await p.mouse.up();
    if (key) await p.keyboard.up(key);
    await p.waitForTimeout(250);
    return mark;
  };
  const rects = () => p.evaluate(() => [...document.querySelectorAll('#viewer g[data-id], #viewer [data-id]')].map((g) => g.dataset.id).filter((x, i, l) => l.indexOf(x) === i));
  // Corners of a markup in PDF points, from where it's drawn.
  const box = async (id) => {
    await p.keyboard.press('Escape'); // (its grips aren't part of it)
    await p.waitForTimeout(200);
    const r = await p.evaluate((i) => { const s = [...document.querySelectorAll(`[data-id="${i}"]`)].map((g) => g.getBoundingClientRect()).filter((q) => q.width > 1); const c = [...document.querySelectorAll('#viewer .page, #viewer [data-page]')].find((el) => el.getBoundingClientRect().width > 100).getBoundingClientRect(); const x0 = Math.min(...s.map((q) => q.left)); const y1 = Math.max(...s.map((q) => q.bottom)); const x1 = Math.max(...s.map((q) => q.right)); const y0 = Math.min(...s.map((q) => q.top)); return [(x0 + x1) / 2 - c.left, (y0 + y1) / 2 - c.top, c.width]; }, id);
    return [(r[0] / r[2]) * 800, 600 - (r[1] / r[2]) * 800];
  };
  await open('lines');

  // ---- snapping while dragging ----
  await p.keyboard.press('r');
  await drag([560, 200], [620, 240], 'Control'); // a 60 x 40 rectangle, placed freely
  await p.keyboard.press('v');
  await p.keyboard.press('Escape');
  const [id] = await rects();
  check(!!id, 'a rectangle to drag');
  // Taken by its bottom left corner to near the lot's top right corner (500, 300).
  let mark = await drag([561, 201], [504, 304], null, true);
  let c = await box(id);
  check(mark === 'Endpoint' || mark === 'Intersection', 'dragged near a corner of the drawing, it catches', mark);
  // (the corner itself, from the shape as drawn, its line's width left out)
  const corner = await p.evaluate((i) => {
    const el = [...document.querySelectorAll(`[data-id="${i}"] *`)].find((x) => x.getBBox && x.getBBox().width > 20);
    const b = el.getBBox(); const q = new DOMPoint(b.x, b.y + b.height).matrixTransform(el.getScreenCTM());
    const r = [...document.querySelectorAll('#viewer .page, #viewer [data-page]')].find((x) => x.getBoundingClientRect().width > 100).getBoundingClientRect();
    return [((q.x - r.left) / r.width) * 800, 600 - ((q.y - r.top) / r.height) * 600];
  }, id);
  check(Math.hypot(corner[0] - 500, corner[1] - 300) < 0.15, 'its own corner lands exactly there', corner.map((n) => n.toFixed(2)));
  check(await p.evaluate(() => !document.body.classList.contains('snaplocked') && !document.querySelector('.snapmark')), 'the marker goes when it is let go');
  const was = c;
  await p.mouse.click(...await at(510, 300)); // (selected first: its style bar moves the page a little)
  await p.waitForTimeout(600);
  mark = await drag([510, 300], [517, 306], 'Control');
  c = await box(id);
  check(!mark && Math.abs(c[0] - was[0] - 7) < 0.8 && Math.abs(c[1] - was[1] - 6) < 0.8, 'with ⌘ / Ctrl held it moves freely', c.map((n) => n.toFixed(2)));
  await p.evaluate(() => localStorage.setItem('planmark.snapMove', 'false'));

  // ---- stacked markups ----
  await p.keyboard.press('Escape');
  await p.keyboard.press('r');
  await drag([506.5, 306], [566.5, 346], 'Control'); // another right on top
  await p.keyboard.press('v');
  await p.keyboard.press('Escape');
  const ids = await rects();
  check(ids.length === 2, 'two markups stacked', ids.length);
  const edge = await at(530, 306);
  await p.mouse.move(edge[0], edge[1]);
  const sel = () => p.evaluate(() => document.querySelector('#hint').textContent);
  await p.keyboard.press('Shift+Space');
  const h1 = await sel();
  await p.keyboard.press('Shift+Space');
  const h2 = await sel();
  await p.keyboard.press('Shift+Space');
  const h3 = await sel();
  check(/^1 of 2/.test(h1) && /^2 of 2/.test(h2) && /^1 of 2/.test(h3), 'Shift+Space steps through them and round again', [h1, h2, h3].join(' / '));

  // ---- Create Similar ----
  await p.evaluate(() => { const i = document.querySelector('#sColor'); i.value = '#12b886'; i.dispatchEvent(new Event('input', { bubbles: true })); i.dispatchEvent(new Event('change', { bubbles: true })); });
  await p.waitForTimeout(300);
  const toolLook = () => p.evaluate(() => localStorage.getItem('planmark.toolStyles'));
  const styles = await toolLook();
  await p.mouse.click(edge[0], edge[1], { button: 'right' });
  await p.waitForTimeout(200);
  await p.locator('#ctxMenu button', { hasText: 'Create Similar' }).click();
  await p.waitForTimeout(200);
  check(/Drawing with the look of/.test(await sel()), 'Create Similar picks up its tool', await sel());
  await drag([200, 400], [260, 440], 'Control');
  const id3 = (await rects()).find((x) => !ids.includes(x));
  const html = await p.evaluate((i) => [...document.querySelectorAll(`[data-id="${i}"]`)].map((g) => g.outerHTML).join(''), id3);
  check(!!id3 && /#12b886/i.test(html), 'the new one has the same color');
  check(styles === await toolLook(), 'the tool itself keeps its own look');
  await p.keyboard.press('v'); await p.keyboard.press('Escape');

  // The top one in a group with another markup elsewhere: the group is one step, and it goes on to the next.
  await p.keyboard.press('r');
  await drag([640, 100], [700, 140], 'Control');
  await p.keyboard.press('v'); await p.keyboard.press('Escape');
  const far = await at(670, 100);
  const top = await at(566.5, 340);
  await p.mouse.click(top[0], top[1]);
  await p.keyboard.down('Shift'); await p.mouse.click(far[0], far[1]); await p.keyboard.up('Shift');
  await p.waitForTimeout(200);
  await p.keyboard.press('Control+g');
  await p.waitForTimeout(300);
  await p.keyboard.press('Escape');
  await p.waitForTimeout(300);
  const e2 = await at(530, 306);
  await p.mouse.move(e2[0], e2[1]);
  const steps = [];
  for (let i = 0; i < 4; i++) { await p.keyboard.press('Shift+Space'); steps.push((await sel()).slice(0, 6)); }
  check(steps.join() === '1 of 2,2 of 2,1 of 2,2 of 2', 'a group among them is one step', steps.join(' / '));
  await p.keyboard.press('Escape');

  // An arc: the Arc tool, with its look.
  await p.keyboard.press('Shift+C');
  for (const q of [[200, 500], [280, 500], [240, 530]]) { await p.keyboard.down('Control'); await p.mouse.click(...await at(...q)); await p.keyboard.up('Control'); await p.waitForTimeout(120); }
  await p.keyboard.press('v'); await p.keyboard.press('Escape');
  await p.waitForTimeout(200);
  await p.mouse.click(...await at(240, 530), { button: 'right' });
  await p.waitForTimeout(200);
  await p.locator('#ctxMenu button', { hasText: 'Create Similar' }).click();
  await p.waitForTimeout(200);
  check(/Click where the arc starts/.test(await sel()), 'for an arc it picks the Arc tool', await sel());
  await p.keyboard.press('v'); await p.keyboard.press('Escape');

  // ---- Fill area ----
  const pickFill = async () => {
    await p.keyboard.press('m'); // (the Measure tools show)
    await p.waitForTimeout(300);
    await p.evaluate(() => document.querySelector('[data-tool="fillarea"]').click());
    await p.waitForTimeout(300);
  };
  const fill = async (gap, enter = true) => {
    said = '';
    await p.fill('#fillGap', gap);
    if (enter) await p.locator('#fillGap').press('Enter');
    const before = await rects();
    const q = await at(400, 180);
    await p.mouse.click(q[0], q[1]);
    await p.waitForTimeout(2500);
    const nu = (await rects()).filter((x) => !before.includes(x));
    return nu.length ? p.evaluate((i) => [...document.querySelectorAll(`[data-id="${i}"]`)].map((g) => g.textContent).join(' '), nu[0]) : null;
  };
  await pickFill();
  check(await p.locator('#fillBar').isVisible(), 'the gap size shows while Fill area is on');
  check((await fill('')) === null && /openings/.test(said), 'an outline with an opening says how to close it', said.replace(/\n/g, ' ').slice(0, 90));
  check((await fill('abc')) === null && /isn't a length/.test(said), 'a gap size that is no length is refused');
  check((await fill('ft')) === null && /isn't a length/.test(said), 'so is a unit with no number');
  check((await fill('0 cm')) === null && /openings/.test(said), 'zero in any unit is no gap', said.replace(/\n/g, ' ').slice(0, 60));
  // (typed, then straight on to the drawing. No scale: paper inches. 400 x 200 pt = 5.556 x 2.778 in = 15.43 sq in)
  const v = await fill('0.5"', false);
  check(/15\.4/.test(v || ''), 'with a gap size it fills, at its true size', v || said);
  await p.screenshot({ path: process.env.SHOT ? `${process.env.SHOT}-lines.png` : '/tmp/fill-lines.png' });
  await open('scan');
  await pickFill();
  const s = await fill('0.5"');
  const n = +(s?.match(/(\d+\.\d+)/)?.[1] || 0);
  check(Math.abs(n - 15.43) < 0.15, 'the same on a scanned sheet, within 1%', s || said);
  await p.screenshot({ path: process.env.SHOT ? `${process.env.SHOT}-scan.png` : '/tmp/fill-scan.png' });
  await b.close();
  console.log(failed ? `${failed} failed` : 'all passed');
  process.exit(failed ? 1 : 0);
})();
