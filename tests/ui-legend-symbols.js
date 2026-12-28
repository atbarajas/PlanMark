// Legends draw stamps, symbols, true-scale symbols, count markers and notes as themselves (shrunk to
// fit the row), not as a patch of their color; lines and boxes keep their swatch.
// Run with `python3 serve.py` going, then: node tests/ui-legend-symbols.js [screenshot.png]. Exits 1 on a failure.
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
    S.items.push(
      { id: 's1', type: 'stamp', kind: 'text', text: 'APPROVED', page: 0, rect: [100, 100, 180, 130], color: '#2f9e44', width: 2, created: now },
      { id: 'y1', type: 'symbol', sym: 'cone', subject: 'Traffic cone', page: 0, rect: [500, 100, 530, 150], color: '#e8590c', created: now },
      { id: 't1', type: 'tsym', kind: 'tree', p: { dia: 20, label: 'Oak' }, page: 0, pts: [[600, 300]], angle: 0, color: '#2f9e44', created: now },
      { id: 'c1', type: 'count', name: 'Hydrant', page: 0, pts: [[100, 300], [150, 300]], color: '#1971c2', size: 5, created: now },
      { id: 'r1', type: 'rect', subject: 'Box', page: 0, rect: [300, 300, 340, 340], color: '#e03131', width: 1.5, created: now },
      { id: 'lg', type: 'legend', page: 0, rect: [150, 380, 400, 560], scope: 'page', color: '#000000', created: now });
    window.planmark.markDirty();
    window.planmark.renderAll();
  });
  await p.waitForTimeout(1000);
  // The legend's group on screen: the stamp's word, the count marker's blue, the cone's orange.
  const svg = await p.evaluate(() => [...document.querySelectorAll('[data-id="lg"]')].map((g) => g.outerHTML).join(''));
  check(svg.length > 0, 'legend drawn');
  check(/<text[^>]*fill="#2f9e44"[^>]*>APPROVED</i.test(svg), 'the APPROVED stamp shows its word in its own color (not just the row label)');
  check(/#e8590c/i.test(svg), 'the cone symbol is drawn in its own color');
  check(/<path[^>]*fill="#1971c2"[^>]*stroke="#ffffff"/i.test(svg), 'the count marker is drawn as itself (white rim)');
  check(/#2f9e44/i.test(svg), 'the tree symbol and stamp are drawn');
  if (process.argv[2]) {
    const box = await p.locator('[data-id="lg"]').first().boundingBox();
    if (box) await p.screenshot({ path: process.argv[2], clip: { x: box.x - 10, y: box.y - 10, width: box.width + 20, height: box.height + 20 } });
  }
  await b.close();
  process.exit(failed ? 1 : 0);
})();
