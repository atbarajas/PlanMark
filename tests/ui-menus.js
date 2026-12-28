// The Tools menu the page sends the Mac and Windows apps (PlanDiFy-style menus: page commands in the
// Page menu, the Document and Batch menus folded into Tools), checked in the real app with a stand-in
// app host. Run with `python3 serve.py` going, then: node tests/ui-menus.js
// (needs Playwright: NODE_PATH=$(npm root -g) if it's installed globally). Exits 1 on a failure.
const { chromium } = require('playwright');
const path = require('path');

const URL = 'http://127.0.0.1:8765/index.html';
let failed = 0;
const check = (ok, name, info) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${info ? ` (${info})` : ''}`); if (!ok) failed++; };

(async () => {
  const b = await chromium.launch();
  for (const bar of ['ribbon', 'mac']) {
    const p = await b.newPage({ viewport: { width: 1400, height: 800 } });
    p.on('pageerror', (e) => { console.log('page error:', e.message); failed++; });
    await p.addInitScript((bar) => {
      localStorage.setItem('planmark.toolbar', JSON.stringify(bar));
      window.__menus = [];
      window.planmarkWinHost = { postMessage: async (m) => { if (m.cmd === 'menuTools') window.__menus.push(m.cats); return m.cmd === 'recents' ? [] : undefined; } };
    }, bar);
    await p.goto(URL);
    await p.setInputFiles('#fileInput', path.join(__dirname, '..', 'samples', 'sample-plan.pdf'));
    await p.waitForTimeout(2500);
    const cats = await p.evaluate(() => window.__menus[window.__menus.length - 1] || []);
    const sub = (n) => (cats.find((c) => c.name === n)?.tools || []).map((t) => t.name);
    const ids = cats.flatMap((c) => c.tools.map((t) => t.id));
    check(cats.length > 5, `${bar}: Tools menu sent`, `${cats.length} groups`);
    for (const n of ['Page scale…', 'Read scales…', 'Check takeoff…', 'Estimate…', 'Pay Items…', 'Pay Estimate…']) check(sub('Measure').includes(n), `${bar}: Measure has ${n}`);
    check(sub('Measure').filter((n) => n === 'Legend…').length === 1, `${bar}: Legend once in Measure`);
    for (const n of ['Turn Selected Content Left', 'Delete Selected Content', 'Apply Redactions…', 'Recolor Drawing…']) check(sub('Content').includes(n), `${bar}: Content has ${n}`);
    for (const n of ['Unlock all fields…', 'Flatten form…', 'Sign with a Digital ID…']) check(sub('Forms').includes(n), `${bar}: Forms has ${n}`);
    for (const n of ['Markups List…', 'Summary…', 'Issues…', 'Markup Columns…']) check(sub('Review').includes(n), `${bar}: Review has ${n}`);
    check(!ids.some((id) => id.startsWith('act:insert:')), `${bar}: no page commands (they're in the Page menu)`);
    check(!ids.includes('act:review:compare'), `${bar}: Compare only in the Page menu`);
    check(sub('Forms').includes('Signatures…') && sub('Measure').includes('Excel link…'), `${bar}: Signatures in Forms, Excel link in Measure`);
    check(!ids.includes('act:stamps:batch'), `${bar}: Batch stamp only in Tools › Batch`);
    // Command search says where each command is in the menu bar, and finds it by that too
    const search = async (q) => {
      await p.evaluate(() => document.querySelector('#palette').hidden || document.querySelector('#palInput').blur());
      await p.keyboard.press('Control+k');
      await p.fill('#palInput', q);
      await p.waitForTimeout(150);
      const rows = await p.$$eval('#palList button', (bs) => bs.map((x) => [x.querySelector('.pal-label').textContent, x.querySelector('.pal-kind').textContent]));
      await p.keyboard.press('Escape');
      return rows;
    };
    const place = (rows, label) => rows.find((r) => r[0] === label)?.[1];
    let rows = await search('pay estimate');
    check(place(rows, 'Pay Estimate') === 'Tools › Measure', `${bar}: search shows Pay Estimate in Tools › Measure`, place(rows, 'Pay Estimate'));
    rows = await search('slip');
    check(place(rows, 'Slip Sheet (replace sheets with new revisions)') === 'Page', `${bar}: search shows Slip Sheet in Page`);
    rows = await search('security');
    check(rows.some((r) => r[1] === 'File'), `${bar}: search shows Security in File`);
    rows = await search('area');
    check(rows.some((r) => r[0] === 'Area' && r[1].startsWith('Tools › ')), `${bar}: search shows the Area tool's submenu`, place(rows, 'Area'));
    rows = await search('export fdf');
    check(rows.some((r) => r[1] === 'File › Export'), `${bar}: "export" finds File › Export commands`);
    rows = await search('page rotate');
    check(place(rows, 'Rotate Pages (clockwise)') === 'Page', `${bar}: menu name finds its commands ("page rotate")`);
    rows = await search('markups');
    check(rows.filter((r) => r[1] === 'View › Panels' && /^Markups( panel)?$/.test(r[0])).length === 1, `${bar}: Markups panel listed once`, rows.filter((r) => r[1] === 'View › Panels').map((r) => r[0]).join(', '));
    rows = await search('bookmark');
    check(place(rows, 'Bookmarks') === 'View › Panels' && rows.some((r) => r[1] === 'Page'), `${bar}: Bookmarks panel in View › Panels, Add Bookmark in Page`);
    if (bar === 'ribbon') await p.screenshot({ path: path.join(require('os').tmpdir(), 'menus-search.png') });
    await p.close();
  }
  await b.close();
  console.log(failed ? `${failed} failed` : 'all passed');
  process.exit(failed ? 1 : 0);
})();
