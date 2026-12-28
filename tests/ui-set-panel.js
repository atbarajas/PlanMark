// UI check: in the Drawing Set panel the top area (name, Add drawings, filter, Group/Sort, View) stays
// put while only the sheet list scrolls; category groups follow Set options › Categories order, after
// OK and after right-click › Move up on a heading (which also moves the rule in the list).
// Run with serve.py running: node tests/ui-set-panel.js   (add --webkit to run it in Safari's engine,
// where Playwright's WebKit is installed)
const pw = require('playwright');
const engine = process.argv.includes('--webkit') ? 'webkit' : 'chromium';
const shotArg = process.argv.slice(2).find((a) => !a.startsWith('--'));
const fs = require('fs');
const os = require('os');
const path = require('path');
(async () => {
  const root = path.resolve(__dirname, '..');
  const dir = fs.mkdtempSync(path.join(root, 'tests', '.tmp-set-'));
  const setPath = path.join(dir, 'Test set.planmarkset');
  // Sheets 1-41, in categories like the owner's road set; the categories saved out of order.
  const cat = (n) => (n === 1 ? 'General' : n <= 3 ? 'Typical Sections' : n <= 5 ? 'Storm Drain Details' : n <= 8 ? 'Construction Details' : n <= 23 ? 'Layout' : n <= 32 ? 'Storm Drain' : 'Signing & Striping');
  const pre = (n) => ({ General: 'G', 'Typical Sections': 'X', 'Storm Drain Details': 'S', 'Construction Details': 'CD', Layout: 'L', 'Storm Drain': 'SD', 'Signing & Striping': 'ST' })[cat(n)];
  const sheets = Array.from({ length: 41 }, (_, i) => ({ id: `s${i + 1}`, number: `${pre(i + 1)}-${String(i + 1).padStart(2, '0')}`, title: `SHEET ${i + 1}`, category: cat(i + 1), versions: [{ id: `v${i + 1}`, file: 'none.pdf', page: 0, rev: '0' }] }));
  const ruleOrder = ['General', 'Typical Sections', 'Storm Drain Details', 'Construction Details', 'Layout', 'Storm Drain', 'Signing & Striping'];
  const set = { planmarkSet: 1, name: 'SRTS Test', titleBlock: { number: null, title: null, rev: null }, sheets,
    categories: ['General', 'My Own', 'Typical Sections', 'Layout', 'Construction Details', 'Storm Drain Details', 'Storm Drain', 'Signing & Striping'],
    catRules: ruleOrder.map((name) => ({ name, prefix: { General: 'G, T', 'Typical Sections': 'X', 'Storm Drain Details': 'S', 'Construction Details': 'CD', Layout: 'L', 'Storm Drain': 'D, DP, SD', 'Signing & Striping': 'PD, ST, S' }[name] })),
    autoCat: true, view: { group: 'category', sort: 'number' } };
  fs.writeFileSync(setPath, JSON.stringify(set, null, 2));
  console.log(`(${engine})`);
  const browser = await pw[engine].launch();
  const page = await browser.newPage({ viewport: { width: 1400, height: 800 } });
  page.on('dialog', (d) => d.accept());
  await page.addInitScript((p) => { localStorage.setItem('planmark.recentSets', JSON.stringify([p])); }, setPath);
  await page.goto('http://127.0.0.1:8765/index.html');
  await page.waitForTimeout(800);
  // Unsaved work another check left behind (.planmark-support/Recovery): its window would cover the panel.
  if (await page.$('#recoverDlg[open]')) await page.click('#recoverDlg button[value="later"]');
  const fail = [];
  const check = (ok, what) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`); if (!ok) fail.push(what); };
  try {
    await page.click('[data-ltab="sets"]');
    await page.waitForTimeout(200);
    await page.click(`#dsRecent li[data-path] .rcn`);
    await page.waitForSelector('#dsBody:not([hidden]) #dsList li.sheet');
    await page.waitForTimeout(300);
    const groups = () => page.$$eval('#dsList li.grp', (ls) => ls.map((l) => l.dataset.grp));
    // 1. Fixed top area.
    const box = async (sel) => page.$eval(sel, (el) => { const r = el.getBoundingClientRect(); return { top: r.top, bottom: r.bottom }; });
    const before = await box('#dsFilter');
    const scrolls = await page.$eval('#dsList', (l) => l.scrollHeight > l.clientHeight + 50);
    check(scrolls, 'the sheet list has its own scroll bar');
    await page.hover('#dsList li.sheet');
    await page.mouse.wheel(0, 1500);
    await page.waitForTimeout(300);
    const listTop = await page.$eval('#dsList', (l) => l.scrollTop);
    check(listTop > 300, `the wheel scrolls the list (scrollTop ${listTop})`);
    const after = await box('#dsFilter');
    check(Math.abs(after.top - before.top) < 1, 'the filter box stays where it was');
    const panelTop = await page.$eval('[data-lpanel="sets"]', (p) => p.scrollTop);
    check(panelTop === 0, 'the panel itself does not scroll');
    const vis = await page.$eval('#dsCollapseAll', (b) => { const r = b.getBoundingClientRect(); const p = b.closest('.lpanel').getBoundingClientRect(); return r.top >= p.top && r.bottom <= p.bottom; });
    check(vis, 'Group/Sort row and its buttons still show');
    const tip = await page.$eval('#dsBody > p', (t) => { const r = t.getBoundingClientRect(); return r.bottom <= window.innerHeight + 1 && r.height > 0; });
    check(tip, 'the tip under the list stays in view');
    await page.screenshot({ path: shotArg || path.join(os.tmpdir(), 'set-panel-scrolled.png') });
    // A short window: the list keeps some room and nothing is cut off for good.
    await page.setViewportSize({ width: 1200, height: 420 });
    await page.waitForTimeout(300);
    const short = await page.$eval('#dsList', (l) => ({ h: l.clientHeight, more: l.scrollHeight > l.clientHeight }));
    check(short.h >= 100 && short.more, `short window: the list still shows and scrolls (${short.h} px)`);
    const reach = await page.$eval('[data-lpanel="sets"]', (p) => {
      const was = p.scrollTop;
      p.scrollTop = p.scrollHeight;
      const tip = p.querySelector('#dsBody > p').getBoundingClientRect();
      const ok = tip.height > 0 && tip.bottom <= p.getBoundingClientRect().bottom + 1;
      p.scrollTop = was;
      return ok;
    });
    check(reach, 'short window: scrolling the panel brings the tip at the bottom into view');
    await page.setViewportSize({ width: 1400, height: 800 });
    await page.waitForTimeout(300);
    // 2. Category order follows the list after OK.
    check((await groups()).join('|') === set.categories.join('|'), 'loaded as saved (out of order)');
    await page.click('#dsOptions');
    await page.click('#soTabs [data-t="cats"]');
    await page.waitForTimeout(100);
    const dup = await page.$eval('#soDup', (p) => (p.hidden ? '' : p.textContent));
    check(/“S” is in both “Storm Drain Details” and “Signing & Striping”/.test(dup), `warns about S in two categories: ${dup}`);
    await page.click('#setOptDlg button[value="ok"]');
    await page.waitForTimeout(300);
    const want = ['General', 'My Own', ...ruleOrder.slice(1)];
    check((await groups()).join('|') === want.join('|'), `OK puts groups in list order, your own category stays put: ${(await groups()).join(', ')}`);
    // 3. Right-click › Move up on a heading moves the rule too.
    await page.$eval('#dsList', (l) => { l.scrollTop = 0; });
    await page.click('#dsList li.grp[data-grp="Layout"]', { button: 'right' });
    await page.click('#ctxMenu [data-act="up"]');
    await page.waitForTimeout(200);
    check((await groups())[4] === 'Layout', 'Move up moves Layout above Construction Details');
    const rules = JSON.parse(fs.readFileSync(setPath, 'utf8')).catRules.map((r) => r.name);
    check(rules.indexOf('Layout') < rules.indexOf('Construction Details'), `the rules list follows: ${rules.join(', ')}`);
    // 3b. Rename a category to an unused rule's name: one rule, in the category's place.
    await page.click('#dsOptions');
    await page.click('#soTabs [data-t="cats"]');
    await page.click('#soRuleAdd');
    await page.fill('#soRules tr:last-child input[data-k="name"]', 'Future');
    await page.fill('#soRules tr:last-child input[data-k="prefix"]', 'FU');
    await page.click('#setOptDlg button[value="ok"]');
    await page.waitForTimeout(300);
    await page.click('#dsList li.grp[data-grp="Typical Sections"]', { button: 'right' });
    await page.evaluate(() => { window.prompt = () => 'Future'; });
    await page.click('#ctxMenu [data-act="rename"]');
    await page.waitForTimeout(300);
    const r3 = JSON.parse(fs.readFileSync(setPath, 'utf8')).catRules;
    const fut = r3.filter((r) => r.name === 'Future');
    check(fut.length === 1 && fut[0].prefix === 'FU, X' && r3[1].name === 'Future', `rename joins into the unused rule, in its place: ${r3.map((r) => `${r.name} (${r.prefix})`).join(', ')}`);
    // 4. Two rows of one name become one rule, letters joined; the warning says so first.
    await page.click('#dsOptions');
    await page.click('#soTabs [data-t="cats"]');
    await page.click('#soRuleAdd');
    await page.fill('#soRules tr:last-child input[data-k="name"]', ' General ');
    await page.fill('#soRules tr:last-child input[data-k="prefix"]', 'GN');
    const dup2 = await page.$eval('#soDup', (p) => p.textContent);
    check(/“General” is listed twice/.test(dup2), 'warns about a name listed twice');
    await page.click('#setOptDlg button[value="ok"]');
    await page.waitForTimeout(300);
    const r2 = JSON.parse(fs.readFileSync(setPath, 'utf8')).catRules;
    check(r2.filter((r) => r.name === 'General').length === 1 && r2[0].prefix === 'G, T, GN', `joined into one rule: ${JSON.stringify(r2[0])}`);
  } catch (err) { check(false, err.message); }
  await browser.close();
  fs.rmSync(dir, { recursive: true, force: true });
  console.log(fail.length ? `${fail.length} failed` : 'all passed');
  process.exit(fail.length ? 1 : 0);
})();
