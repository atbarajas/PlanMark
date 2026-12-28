// Side panel headers and find boxes (PlanDiFy-style), clicked through in the real app. Run with
// `python3 serve.py` going, then: node tests/ui-panel-find.js
// (needs Playwright: NODE_PATH=$(npm root -g) if it's installed globally). Exits 1 on a failure.
const { chromium } = require('playwright');
const path = require('path');

const URL = 'http://127.0.0.1:8765/index.html';
let failed = 0;
const check = (ok, name, info) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${info ? ` (${info})` : ''}`); if (!ok) failed++; };

(async () => {
  const b = await chromium.launch();
  const p = await b.newPage({ viewport: { width: 1500, height: 900 } });
  p.on('pageerror', (e) => { console.log('page error:', e.message); failed++; });
  await p.goto(URL);
  await p.waitForTimeout(800);
  if (await p.$('#recoverDlg[open]')) await p.click('#recoverDlg button[value=later]');
  await p.setInputFiles('#fileInput', path.join(__dirname, '..', 'samples', 'sheet-links-test.pdf'));
  await p.waitForTimeout(2500);
  const shown = (sel) => p.$$eval(sel, (els) => els.filter((e) => e.getClientRects().length > 0).length);
  const type = async (sel, text) => { await p.fill(sel, text); await p.dispatchEvent(sel, 'input'); await p.waitForTimeout(150); };

  // Every side panel has a title
  const titles = await p.$$eval('.lpanel > .panel-head h2, #sidebar section > .sp-head h2', (hs) => hs.map((h) => h.textContent));
  for (const t of ['Pages', 'Bookmarks', 'Layers', 'Library', 'Symbols', 'Scales', 'Compare', 'Form fields', 'Links', 'Signatures', 'Flags']) check(titles.includes(t), `panel title: ${t}`);

  // Pages: find a page
  await p.evaluate(() => planmarkHost.command('panel:pages'));
  await p.waitForTimeout(300);
  const all = await shown('#thumbs .thumb');
  await type('#pgFind', '2');
  check(all === 3 && (await shown('#thumbs .thumb')) === 1, 'Pages: "2" leaves one page', `${all} → ${await shown('#thumbs .thumb')}`);
  await type('#pgFind', '');
  check((await shown('#thumbs .thumb')) === 3, 'Pages: clearing shows them all again');

  // Library: find a stamp; sets with nothing found fold away
  await p.evaluate(() => planmarkHost.command('panel:tools'));
  await p.waitForTimeout(300);
  await type('#tlFind', 'void');
  const tiles = await p.$$eval('#chest .ttile', (els) => els.filter((e) => e.getClientRects().length > 0).map((e) => e.querySelector('.tlabel').textContent));
  check(tiles.length === 1 && tiles[0] === 'Void', 'Library: "void" finds the Void stamp', tiles.join(', '));
  check((await shown('#chest .tset')) === 1, 'Library: sets without it hide');
  await p.press('#tlFind', 'Escape');
  check((await p.inputValue('#tlFind')) === '' && (await shown('#chest .tset')) > 1, 'Library: Esc clears the find box');

  // Flags: the find box keeps working when the list is redrawn
  await p.evaluate(() => planmarkHost.command('panel:flags'));
  await type('#fpFind', 'zzz');
  check(await p.$eval('#fpList', (e) => e.classList.contains('finding')), 'Flags: list marked while finding');
  await type('#fpFind', '');

  // The right side's header stays put while the panel scrolls (a short window, so Scales scrolls)
  await p.setViewportSize({ width: 1500, height: 420 });
  await p.evaluate(() => planmarkHost.command('panel:scales'));
  await p.waitForTimeout(300);
  const at = () => p.$eval('[data-panel="scales"]', (e) => { const h = e.querySelector(':scope > .sp-head').getBoundingClientRect(); return { scroll: e.scrollTop, gap: Math.round(h.top - e.getBoundingClientRect().top) }; });
  const before = await at();
  await p.$eval('[data-panel="scales"]', (e) => { e.scrollTop = 150; });
  await p.waitForTimeout(100);
  const after = await at();
  check(after.scroll > 0, 'Scales: the panel scrolled', JSON.stringify(after));
  check(before.gap === 0 && after.gap === 0, 'Scales: header stays fully at the top while scrolling', `${before.gap} → ${after.gap}`);

  await b.close();
  console.log(failed ? `${failed} failed` : 'all passed');
  process.exit(failed ? 1 : 0);
})();
