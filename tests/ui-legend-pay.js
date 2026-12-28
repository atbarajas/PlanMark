// A legend's Pay amount column adds up: each row is every markup's amount together (never one
// markup's amount or "Varies"), and the Total row adds the rows. Pay quantity adds up the same way.
// Run with `python3 serve.py` going, then: node tests/ui-legend-pay.js [screenshot.png]. Exits 1 on a failure.
const { chromium } = require('playwright');
const path = require('path');

const URL = 'http://127.0.0.1:8765/index.html';
const PDF = path.join(__dirname, '..', 'samples', 'sample-plan.pdf');
let failed = 0;
const check = (ok, name, info) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${info ? ` (${info})` : ''}`); if (!ok) failed++; };

(async () => {
  const b = await chromium.launch();
  const ctx = await b.newContext({ viewport: { width: 1400, height: 900 }, deviceScaleFactor: process.argv[2] ? 2 : 1 });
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
    S.payItems = [{ no: '14', desc: '8" Gate Valves', unit: 'EA', price: 4000 }, { no: '16', desc: 'Install Fire Hydrant', unit: 'EA', price: 15000 }];
    const valve = (id, x, n) => ({ id, type: 'count', name: 'Gate valve', subject: 'Gate valve', payItem: '14', page: 0, pts: Array.from({ length: n }, (_, i) => [x + i * 20, 200]), color: '#e03131', size: 5, created: now });
    S.items.push(valve('v1', 100, 1), valve('v2', 200, 1), valve('v3', 300, 1), valve('v4', 400, 2), valve('v5', 500, 3),
      { id: 'h1', type: 'count', name: 'Fire hydrant', subject: 'Fire hydrant', payItem: '16', page: 0, pts: [[100, 300]], color: '#1971c2', size: 5, created: now },
      { id: 'lg', type: 'legend', page: 0, rect: [150, 380, 400, 560], scope: 'page', color: '#000000', columns: ['symbol', 'desc', 'count', 'payitem', 'payquantity', 'payqty'], created: now });
    window.planmark.markDirty();
    window.planmark.renderAll();
  });
  await p.waitForTimeout(1000);
  const texts = await p.evaluate(() => [...document.querySelectorAll('[data-id="lg"] text')].map((t) => t.textContent.trim()).filter(Boolean));
  console.log(JSON.stringify(texts));
  check(!texts.includes('Varies'), 'no "Varies" in the legend');
  check(texts.includes('$32,000.00'), 'the valves row adds up all 8 valves: $32,000.00');
  check(texts.includes('8 EA'), 'pay quantity adds up: 8 EA');
  check(texts.includes('$15,000.00'), 'the hydrant row: $15,000.00');
  check(texts.includes('$47,000.00'), 'the Total row adds the rows: $47,000.00');
  check(texts.includes('9 EA'), 'the Total row adds pay quantities: 9 EA');
  if (process.argv[2]) {
    const box = await p.locator('[data-id="lg"]').last().boundingBox();
    if (box) await p.screenshot({ path: process.argv[2], clip: { x: box.x - 10, y: box.y - 10, width: box.width + 20, height: box.height + 20 } });
  }
  await b.close();
  process.exit(failed ? 1 : 0);
})();
