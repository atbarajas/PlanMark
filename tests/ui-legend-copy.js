// A legend's Copy as table, clicked in the real app: numbers go over as numbers with their units in
// their own column (never "3 EA, 148.59 LF" in one cell), text such as "14 Gate Valves" stays whole,
// and the Unit cost column ($4,000.00 / EA) shows on the legend and copies as a price + unit.
// Run with `python3 serve.py` going, then: node tests/ui-legend-copy.js. Exits 1 on a failure.
const { chromium } = require('playwright');
const path = require('path');

const URL = 'http://127.0.0.1:8765/index.html';
const PDF = path.join(__dirname, '..', 'samples', 'sample-plan.pdf');
let failed = 0;
const check = (ok, name, info) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${info ? ` (${info})` : ''}`); if (!ok) failed++; };

(async () => {
  const b = await chromium.launch();
  const ctx = await b.newContext({ viewport: { width: 1400, height: 900 }, permissions: ['clipboard-read', 'clipboard-write'] });
  const p = await ctx.newPage();
  p.on('pageerror', (e) => { console.log('page error:', e.message); failed++; });
  await p.goto(URL);
  await p.setInputFiles('#fileInput', PDF);
  await p.waitForTimeout(3000);
  const later = p.locator('button[value=later]');
  if (await later.isVisible()) { await later.click(); await p.waitForTimeout(500); }
  await p.evaluate(() => {
    const S = window.planmark.state;
    const now = new Date().toISOString();
    S.payItems = [{ no: '14', desc: 'Gate Valves', unit: 'EA', price: 4000 }, { no: '20', desc: 'Pipe', unit: 'LF', price: 120.5 }];
    S.items.push(
      { id: 'vp', type: 'viewport', page: 0, rect: [0, 0, 612, 792], name: 'Page 1', color: '#1c7ed6', scale: { inchesPerPt: 240 / 72, display: 'ft-in', label: '1" = 20\'' } },
      { id: 'v1', type: 'count', name: 'Gate valve', subject: 'Gate valve', payItem: '14', page: 0, pts: [[100, 200], [120, 200], [140, 200]], color: '#e03131', size: 5, created: now },
      { id: 'l1', type: 'polylength', subject: 'Water pipe', payItem: '20', page: 0, pts: [[100, 300], [400, 300]], color: '#1971c2', created: now },
      { id: 'l2', type: 'polylength', subject: 'Water pipe', payItem: '20', page: 0, pts: [[100, 320], [333, 350]], color: '#1971c2', created: now },
      { id: 'a1', type: 'area', subject: 'Paving', page: 0, pts: [[500, 300], [700, 300], [700, 450], [500, 450]], color: '#2f9e44', created: now },
      { id: 'lg', type: 'legend', page: 0, rect: [150, 400, 560, 620], scope: 'page', color: '#000000', columns: ['symbol', 'desc', 'count', 'qty', 'payitem', 'payprice', 'payquantity', 'payqty'], created: now });
    window.planmark.markDirty();
    window.planmark.renderAll();
  });
  await p.waitForTimeout(1000);
  const shown = await p.evaluate(() => [...document.querySelectorAll('[data-id="lg"] text')].map((t) => t.textContent.trim()).filter(Boolean));
  check(shown.includes('Unit cost'), 'the legend shows a Unit cost column');
  check(shown.includes('$4,000.00 / EA') && shown.includes('$120.50 / LF'), 'unit costs read $4,000.00 / EA and $120.50 / LF', shown.join(' | '));

  // Select the legend, open Details, click Copy as table.
  const box = await p.locator('[data-id="lg"]').last().boundingBox();
  await p.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await p.waitForTimeout(300);
  await p.evaluate(() => { document.querySelector('[data-tab="props"], #tabProps')?.click(); });
  await p.waitForTimeout(300);
  // (the button sits on the tab that holds the legend's settings; open whichever tab shows it)
  for (const t of await p.locator('.pmtabs [data-ptab]').all()) { if (await p.locator('#pLgCopy').isVisible()) break; await t.click(); await p.waitForTimeout(150); }
  check(await p.locator('.lg-chip[data-chip="payprice"]').count() === 1, 'Unit cost shows as one of the legend\'s column chips');
  await p.locator('#pLgCopy').click();
  await p.waitForTimeout(400);
  const clip = await p.evaluate(async () => { const it = (await navigator.clipboard.read())[0]; return { html: await (await it.getType('text/html')).text(), text: await (await it.getType('text/plain')).text() }; });
  const rows = clip.text.split('\n').map((l) => l.split('\t'));
  const head = rows[0];
  console.log(clip.text);
  const cell = (desc, col, n = 0) => { const r = rows.find((x) => x[0] === desc); const i = head.reduce((a, h, k) => (h === col ? [...a, k] : a), [])[n]; return r && i != null ? r[i] : undefined; };
  const isNum = (v) => /^-?\d+(\.\d+)?$/.test(v || '');
  check(cell('Gate valve', 'Pay item') === '14 Gate Valves', 'Pay item stays whole text ("14 Gate Valves", not 14 + a unit)');
  check(cell('Gate valve', 'Unit cost ($)') === '4000' && cell('Water pipe', 'Unit cost ($)') === '120.5', 'Unit cost goes over as plain numbers 4000 and 120.5');
  const ucUnit = head.indexOf('Unit cost ($)') + 1;
  check(head[ucUnit] === 'Unit' && rows.find((r) => r[0] === 'Water pipe')[ucUnit] === 'LF', 'Unit cost has its unit beside it (LF)');
  check(head.includes('Pay quantity (EA)') && head.includes('Pay quantity (LF)'), 'EA and LF pay quantities get their own columns');
  check(cell('Total', 'Pay quantity (EA)') === '3' && isNum(cell('Total', 'Pay quantity (LF)')), 'the Total row has a number in each pay quantity column', `${cell('Total', 'Pay quantity (EA)')} / ${cell('Total', 'Pay quantity (LF)')}`);
  check(cell('Total', 'Pay amount ($)') === '29905.07', 'Pay amount total goes over as 29905.07');
  check(cell('Total', 'Unit cost ($)') === '', 'the Total row leaves Unit cost blank (prices don\'t add up)');
  check(head.includes('Quantity (ft)') && head.includes('Quantity (sq ft)'), 'feet and square feet in their own Quantity columns');
  check(rows.slice(1).every((r) => r.every((v, i) => !/Quantity|Count|Pay amount|Unit cost/i.test(head[i]) || v === '' || isNum(v))), 'every number column holds only numbers');
  check(/mso-number-format:'\\0022\$\\0022#,##0\.00'/.test(clip.html), 'money cells carry a $ format for Excel');
  check(/mso-number-format:'#,##0\.00'/.test(clip.html), 'quantities carry the legend\'s 2 decimals for Excel');
  check(/mso-number-format:'\\@'[^>]*>14 Gate Valves/.test(clip.html), 'text cells are marked as text');

  // Review round 1: a row with two prices keeps its text; a column with no numbers stays plain;
  // a pay item with no unit beside one with a unit never gives two columns of one name.
  await p.keyboard.press('Escape');
  await p.evaluate(() => {
    const S = window.planmark.state;
    const now = new Date().toISOString();
    S.payItems.push({ no: '30', desc: 'Lump item', unit: '', price: 500 });
    S.items = S.items.filter((i) => i.id !== 'lg');
    S.items.push(
      // same subject + look, two pay items: one legend row with two unit costs
      { id: 'm1', type: 'count', name: 'Mixed', subject: 'Mixed', payItem: '14', page: 0, pts: [[100, 650]], color: '#7048e8', size: 5, created: now },
      { id: 'm2', type: 'count', name: 'Mixed', subject: 'Mixed', payItem: '30', page: 0, pts: [[130, 650]], color: '#7048e8', size: 5, created: now },
      // a pay item with no unit, its quantity typed in
      { id: 'r2', type: 'rect', subject: 'Allowance', payItem: '30', payQty: 2, page: 0, rect: [400, 720, 440, 760], color: '#0c8599', created: now },
      { id: 'c1', type: 'rect', subject: 'Note', page: 0, rect: [300, 640, 360, 680], color: '#f08c00', created: now },
      { id: 'lg2', type: 'legend', page: 0, rect: [150, 400, 560, 620], scope: 'page', color: '#000000', columns: ['desc', 'count', 'payprice', 'payquantity'], picked: undefined, created: now },
      { id: 'lg3', type: 'legend', page: 0, rect: [380, 640, 560, 700], scope: 'page', color: '#000000', columns: ['desc', 'count', 'payquantity'], created: now });
    // lg3 counts only the cloud (no pay items anywhere in it)
    S.items.find((i) => i.id === 'lg3').only = ['c1'];
    window.planmark.markDirty();
    window.planmark.renderAll();
  });
  await p.waitForTimeout(800);
  const copy = async (id) => {
    await p.locator(`[data-id="${id}"]`).last().scrollIntoViewIfNeeded().catch(() => {});
    const bx = await p.locator(`[data-id="${id}"]`).last().boundingBox();
    await p.mouse.click(bx.x + bx.width / 2, bx.y + bx.height / 2);
    await p.waitForTimeout(300);
    await p.evaluate(() => { document.querySelector('[data-tab="props"], #tabProps')?.click(); });
    await p.waitForTimeout(300);
    for (const t of await p.locator('.pmtabs [data-ptab]').all()) { if (await p.locator('#pLgCopy').isVisible()) break; await t.click(); await p.waitForTimeout(150); }
    await p.locator('#pLgCopy').click();
    await p.waitForTimeout(400);
    const txt = await p.evaluate(async () => (await (await (await navigator.clipboard.read())[0].getType('text/plain')).text()));
    await p.keyboard.press('Escape');
    return txt.split('\n').map((l) => l.split('\t'));
  };
  const t2 = await copy('lg2');
  console.log(t2.map((r) => r.join(' | ')).join('\n'));
  const h2 = t2[0];
  const mixed = t2.find((r) => r[0] === 'Mixed');
  check(mixed && /\$4,000\.00 \/ EA/.test(mixed[h2.indexOf('Unit cost ($)')] || ''), 'a row with two unit costs keeps its text instead of going blank', mixed?.[h2.indexOf('Unit cost ($)')]);
  check(h2.includes('Pay quantity') && h2.includes('Pay quantity (EA)'), 'a pay item with no unit gets plain "Pay quantity" beside "Pay quantity (EA)"', h2.join(' | '));
  check(new Set(h2).size === h2.filter((h) => h !== 'Unit').length + (h2.includes('Unit') ? 1 : 0), 'no two columns share a name (Unit aside)', h2.join(' | '));
  const t3 = await copy('lg3');
  console.log(t3.map((r) => r.join(' | ')).join('\n'));
  check(!t3[0].some((h) => /\(\$\)/.test(h)) && !t3[0].includes('Unit'), 'a Pay quantity column with no numbers stays plain (no "($)" or Unit)', t3[0].join(' | '));
  await b.close();
  process.exit(failed ? 1 : 0);
})();
