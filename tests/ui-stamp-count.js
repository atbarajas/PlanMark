// Stamps and Tool Library symbols are counted in the Markups list (1 each, by their name) and its totals, though they
// show no number on the page; signatures aren't. Counts show just their running numbers.
// Run with `python3 serve.py` going, then: node tests/ui-stamp-count.js. Exits 1 on a failure.
const { chromium } = require('playwright');
const path = require('path');

const URL = 'http://127.0.0.1:8765/index.html';
const PDF = path.join(__dirname, '..', 'samples', 'sample-plan.pdf');
let failed = 0;
const check = (ok, name, info) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${info ? ` (${info})` : ''}`); if (!ok) failed++; };

(async () => {
  const b = await chromium.launch();
  const ctx = await b.newContext({ viewport: { width: 1400, height: 900 } });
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
    const st = (id, text, x, extra = {}) => ({ id, type: 'stamp', kind: 'text', text, page: 0, rect: [x, 100, x + 80, 130], color: '#e03131', created: now, ...extra });
    S.items.push(st('s1', 'APPROVED', 100), st('s2', 'APPROVED', 200), st('s3', 'REJECTED', 300),
      st('s4', 'Signed', 400, { sig: { by: 'Tester', at: now } }),
      { id: 'y1', type: 'symbol', sym: 'cone', subject: 'Traffic cone', page: 0, rect: [500, 100, 530, 150], color: '#e8590c', created: now },
      { id: 'y2', type: 'symbol', sym: 'cone', subject: 'Traffic cone', page: 0, rect: [550, 100, 580, 150], color: '#e8590c', created: now },
      { id: 't1', type: 'tsym', kind: 'tree', p: { dia: 20, label: 'Oak' }, page: 0, pts: [[600, 300]], angle: 0, color: '#2f9e44', created: now },
      { id: 't2', type: 'tsym', kind: 'parking', p: { n: 4 }, page: 0, pts: [[400, 400]], angle: 0, color: '#495057', created: now },
      { id: 'c1', type: 'count', name: 'Hydrant', page: 0, pts: [[100, 300]], color: '#1971c2', size: 5, created: now },
      { id: 'c2', type: 'count', name: 'Hydrant', page: 0, pts: [[150, 300]], color: '#1971c2', size: 5, created: now });
    window.planmark.markDirty();
    window.planmark.renderAll();
  });
  await p.waitForTimeout(800);
  await p.evaluate(() => window.planmarkHost.command('markupsTable'));
  await p.waitForTimeout(800);

  // The Markups list's Count column: 1 per stamp, nothing for the signature.
  const counts = await p.evaluate(() => {
    const t = document.querySelector('#mtBody')?.closest('table');
    if (!t) return null;
    const heads = [...t.querySelectorAll('thead th')].map((th) => th.textContent.trim());
    const ci = heads.findIndex((h) => /^Count/.test(h));
    return { ci, rows: [...t.querySelectorAll('#mtBody tr')].map((tr) => [...tr.children].map((td) => td.textContent.trim())) };
  });
  check(counts && counts.ci >= 0, 'Markups list has a Count column', counts && `index ${counts?.ci}`);
  if (counts && counts.ci >= 0) {
    const vals = counts.rows.filter((r) => r.length > counts.ci).map((r) => r[counts.ci]);
    const ones = vals.filter((v) => v === '1').length;
    check(ones === 8, 'three stamps, two symbols, a tree and two count markers show 1 (the signature and parking nothing)', vals.join(','));
  }
  // Grouped by Subject (click its heading): each stamp name gets its own Count subtotal.
  await p.locator('table thead th', { hasText: /^Subject/ }).first().click();
  await p.waitForTimeout(600);
  const groups = await p.evaluate(() => Object.fromEntries([...document.querySelectorAll('#mtBody tr.mlgroup')].map((tr) => [tr.querySelector('.mlgname').textContent.trim(), [...tr.querySelectorAll('.mlgtot')].map((td) => td.textContent.trim()).filter(Boolean).join(',')])));
  const info = JSON.stringify(groups);
  check(groups.APPROVED === '2', 'APPROVED stamps total 2', info);
  check(groups.REJECTED === '1', 'REJECTED stamp totals 1');
  check(groups.Hydrant === '2', 'Hydrant count totals 2');
  check(groups['Traffic cone'] === '2', 'Traffic cone symbols total 2');
  check(groups.Oak === '1', 'a tree symbol counts 1');
  check(!groups['Parking stalls'], 'parking stalls are not counted as 1 (they count as stalls)', groups['Parking stalls']);
  check(!groups.Signed, 'the signature has no count');
  // CSV: stamps carry 1 ea.
  const csv = await p.evaluate(() => window.planmark.markupsCsv());
  const line = csv.split('\r\n').find((l) => l.includes('REJECTED'));
  check(line && /,1,ea,/.test(line), 'CSV: a stamp is 1 ea', line);
  const cone = csv.split('\r\n').find((l) => l.includes('Traffic cone'));
  check(cone && /,1,ea,/.test(cone), 'CSV: a symbol is 1 ea', cone);
  const park = csv.split('\r\n').find((l) => l.includes('Parking'));
  check(park && /,4,stalls,/.test(park), 'CSV: parking stalls stay 4 stalls', park);
  // Count markers: just their running numbers on screen, no name or total.
  const texts = await p.evaluate(() => [...document.querySelectorAll('.page svg text, .page svg tspan')].map((t) => t.textContent));
  check(!texts.some((t) => /Hydrant|total/.test(t)), 'no count name or total on the page', texts.filter((t) => /Hyd|total|^\d$/.test(t)).join(','));
  check(texts.includes('1') && texts.includes('2'), 'the markers show 1 and 2');
  // Details › Show the name, ticked on the SECOND marker: the whole count gets it, and the name
  // goes by the first marker; hide that one and it moves to the next.
  await p.evaluate(() => { const S = window.planmark.state; S.sel = { id: 'c2' }; window.planmark.renderAll(); });
  await p.waitForTimeout(500);
  const hasBox = await p.evaluate(() => !!document.querySelector('#pShowName'));
  check(hasBox, 'Details has "Show the name beside the first marker"');
  if (hasBox) {
    await p.$eval('#pShowName', (b) => b.click());
    await p.waitForTimeout(500);
    const both = await p.evaluate(() => window.planmark.state.items.filter((i) => i.type === 'count').map((i) => !!i.showName));
    check(both.every(Boolean), 'ticked once, set on every Hydrant marker', both.join(','));
    const t2 = await p.evaluate(() => [...document.querySelectorAll('.page svg text, .page svg tspan')].map((t) => t.textContent));
    check(t2.includes('Hydrant') && !t2.some((t) => /total/.test(t)), 'the name shows, no total');
    // Hide the first marker: the name moves to the second.
    await p.evaluate(() => { const S = window.planmark.state; S.sel = null; S.items.find((i) => i.id === 'c1').hidden = true; window.planmark.renderAll(); });
    await p.waitForTimeout(500);
    const t3 = await p.evaluate(() => [...document.querySelectorAll('.page svg text, .page svg tspan')].map((t) => t.textContent));
    check(t3.includes('Hydrant') && t3.includes('2') && !t3.includes('1'), 'first marker hidden: the second carries the name', t3.filter((t) => /Hyd|^\d$/.test(t)).join(','));
  }
  await b.close();
  process.exit(failed ? 1 : 0);
})();
