// Dragging the document's scroll bar scrolls it, up and down, with the Select tool on. A press on the
// scroll bar used to start a pan (as a press on the grey around the pages does), which fought the
// scroll bar's own drag in the Mac app. Clicked through in the real app: run with `python3 serve.py`
// going, then: node tests/ui-scrollbar-drag.js (needs Playwright: NODE_PATH=$(npm root -g) if it's
// installed globally). Headless Chromium hides scroll bars unless told not to.
const { chromium } = require('playwright');
const path = require('path');

const URL = 'http://127.0.0.1:8765/index.html';
const PDF = path.join(__dirname, '..', 'samples', 'sheet-links-test.pdf');
let failed = 0;
const check = (ok, name, info) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${info ? ` (${info})` : ''}`); if (!ok) failed++; };

(async () => {
  const b = await chromium.launch({ ignoreDefaultArgs: ['--hide-scrollbars'] });
  const p = await b.newPage({ viewport: { width: 1400, height: 887 } });
  p.on('pageerror', (e) => { console.log('page error:', e.message); failed++; });
  await p.goto(URL);
  await p.setInputFiles('#fileInput', PDF);
  await p.waitForTimeout(3000);
  const later = p.locator('button[value=later]');
  if (await later.isVisible()) { await later.click(); await p.waitForTimeout(500); }
  for (let i = 0; i < 6; i++) { await p.keyboard.press('Control+='); await p.waitForTimeout(200); }
  await p.waitForTimeout(800);
  const v = () => p.evaluate(() => { const v = document.querySelector('#viewer'); const r = v.getBoundingClientRect(); return { sh: v.scrollHeight, st: v.scrollTop, ch: v.clientHeight, cw: v.clientWidth, ow: v.offsetWidth, left: r.left, top: r.top, tool: v.dataset.tool }; });
  await p.evaluate(() => { const v = document.querySelector('#viewer'); v.scrollTop = v.scrollHeight / 2; });
  await p.waitForTimeout(300);
  let s = await v();
  check(s.tool === 'select', 'the Select tool is on', s.tool);
  check(s.ow - s.cw > 0, 'the view shows a scroll bar', `${s.ow - s.cw} px`);
  // Press on the thumb, drag it by dy.
  const dragThumb = async (dy) => {
    s = await v();
    const x = s.left + s.ow - (s.ow - s.cw) / 2; // (the bar's middle, counted from the right edge)
    const y = s.top + s.ch * (s.st + s.ch / 2) / s.sh;
    await p.mouse.move(x, y);
    await p.mouse.down();
    const panning = await p.evaluate(() => document.querySelector('#viewer').classList.contains('panning'));
    for (let i = 1; i <= 10; i++) { await p.mouse.move(x, y + (dy * i) / 10); await p.waitForTimeout(30); }
    await p.mouse.up();
    await p.waitForTimeout(300);
    return { panning, from: s.st, to: (await v()).st };
  };
  let r = await dragThumb(-200);
  check(!r.panning, 'a press on the scroll bar starts no pan');
  check(r.to < r.from - 100, 'dragging the scroll bar up scrolls up', `${Math.round(r.from)} -> ${Math.round(r.to)}`);
  r = await dragThumb(150);
  check(!r.panning && r.to > r.from + 100, 'dragging the scroll bar down scrolls down', `${Math.round(r.from)} -> ${Math.round(r.to)}`);
  // The grey beside the pages still pans with the Select tool (zoomed out so there is some).
  for (let i = 0; i < 6; i++) { await p.keyboard.press('Control+-'); await p.waitForTimeout(200); }
  await p.waitForTimeout(800);
  s = await v();
  const pg = await p.locator('.page').first().boundingBox();
  const gx = Math.min(s.left + s.cw - 10, pg.x + pg.width + 20);
  const gray = await p.evaluate(([x, y]) => document.elementFromPoint(x, y)?.id, [gx, s.top + 200]);
  if (gray === 'viewer' || gray === 'pages') {
    await p.mouse.move(gx, s.top + 200);
    await p.mouse.down();
    const panning = await p.evaluate(() => document.querySelector('#viewer').classList.contains('panning'));
    await p.mouse.up();
    check(panning, 'a press on the grey beside the pages still pans');
  } else console.log('skip grey-pan check (no grey beside the page at this zoom)');
  await b.close();
  console.log(failed ? `${failed} failed` : 'all ok');
  process.exit(failed ? 1 : 0);
})();
