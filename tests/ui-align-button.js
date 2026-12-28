// The Style bar's Alignment button: one picture of where the text sits (not two icons side by side),
// wide enough for its name, picture and arrow, and its drop-down still sets the alignment.
// Run with `python3 serve.py` going, then: node tests/ui-align-button.js. Exits 1 on a failure.
const { chromium } = require('playwright');
const path = require('path');

const URL = 'http://127.0.0.1:8765/index.html';
const PDF = path.join(__dirname, '..', 'samples', 'sample-plan.pdf');
let failed = 0;
const check = (ok, name, info) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${info ? ` (${info})` : ''}`); if (!ok) failed++; };

(async () => {
  const b = await chromium.launch();
  const p = await b.newPage({ viewport: { width: 1900, height: 900 } });
  p.on('pageerror', (e) => { console.log('page error:', e.message); failed++; });
  await p.addInitScript(() => localStorage.setItem('planmark.styleBar', JSON.stringify('top')));
  await p.goto(URL);
  await p.setInputFiles('#fileInput', PDF);
  await p.waitForTimeout(3000);
  const later = p.locator('button[value=later]');
  if (await later.isVisible()) { await later.click(); await p.waitForTimeout(500); }
  await p.evaluate(() => document.activeElement?.blur());
  await p.keyboard.press('t'); await p.waitForTimeout(400);

  const fold = p.locator('#sAlignFold');
  const info = () => p.evaluate(() => {
    const f = document.querySelector('#sAlignFold');
    const icons = [...f.querySelectorAll('svg.icon')];
    return {
      icons: icons.length, title: f.title, label: f.querySelector('span')?.textContent,
      fits: f.scrollWidth <= f.clientWidth + 1, open: f.closest('.sgroup').classList.contains('open'),
      inner: icons[0]?.innerHTML,
    };
  });
  let i = await info();
  check(i.icons === 2, 'one alignment picture plus the arrow', `${i.icons} icons`);
  check(i.label === 'Align', 'button is named Align', i.label);
  check(i.fits, 'button is wide enough for what it shows');
  check(/left, top/.test(i.title), 'tooltip names the alignment', i.title);
  const leftTop = i.inner;

  await fold.click(); await p.waitForTimeout(200);
  check((await info()).open, 'clicking it opens the drop-down');
  await p.locator('#styleBar [data-ta="center"]').click(); await p.waitForTimeout(200);
  if (!(await info()).open) { await fold.click(); await p.waitForTimeout(200); }
  await p.locator('#styleBar [data-va="middle"]').click(); await p.waitForTimeout(200);
  i = await info();
  check(/centered, middle/.test(i.title), 'picking center and middle updates the tooltip', i.title);
  check(i.icons === 2 && i.inner !== leftTop, 'and the picture changes', `${i.icons} icons`);
  check(await p.locator('#styleBar [data-ta="center"]').evaluate((e) => e.classList.contains('on'))
    && await p.locator('#styleBar [data-va="middle"]').evaluate((e) => e.classList.contains('on')), 'center and middle are ticked in the drop-down');

  await b.close();
  process.exit(failed ? 1 : 0);
})();
