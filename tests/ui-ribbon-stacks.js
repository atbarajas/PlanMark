// Click-through check of the ribbon's stacked buttons, in a real browser: on Markup, Polygon, Cloud and Hatch
// patterns beside the large Rectangle and Ellipse, and Flag, Note and RFI pin; on Review, Columns,
// Issues and RFIs & submittals beside one large Markups List, and Export FDF, Merge markups and Summary.
// Then the
// one rule for every group on every tab: small buttons in full columns of three, what's left over large.
// Run: python3 serve.py (port 8765), then: node tests/ui-ribbon-stacks.js
// Needs Playwright (require('playwright')). Exits 1 if a check fails. SHOT=file.png saves a picture.
const { chromium } = require('playwright');
const path = require('path');

const URL = process.env.PLANMARK_URL || 'http://127.0.0.1:8765/index.html';
let failed = 0;
const check = (cond, what) => { console.log(`${cond ? 'ok  ' : 'FAIL'} ${what}`); if (!cond) failed++; };

(async () => {
  const b = await chromium.launch();
  const p = await b.newPage({ viewport: { width: 1700, height: 800 }, deviceScaleFactor: 2 });
  await p.addInitScript(() => { localStorage.setItem('planmark.toolbar', '"ribbon"'); localStorage.setItem('planmark.toolCat', '"markup"'); });
  await p.goto(URL);
  await p.waitForSelector('#tools', { state: 'attached' });
  await p.waitForTimeout(600);
  if (await p.$('#recoverDlg[open]')) { await p.click('#recoverDlg button[value=later]'); await p.waitForTimeout(100); }
  await p.setInputFiles('#fileInput', path.join(__dirname, '../samples/sample-plan.pdf'));
  await p.waitForTimeout(1500);

  const groupOf = (cap) => p.locator('#tools .rgrp', { has: p.locator('.rg-cap', { hasText: new RegExp(`^${cap}$`) }) });
  // A group's buttons in order: the large ones, then the small ones in one column, none cut off.
  const looks = async (cap, big, small) => {
    const g = groupOf(cap);
    await g.waitFor({ timeout: 5000 });
    const btns = await g.locator('button.rb').evaluateAll((els) => els.map((el) => {
      const r = el.getBoundingClientRect();
      return { name: el.textContent.trim(), big: el.classList.contains('big'), x: r.left, y: r.top, bottom: r.bottom, cut: el.scrollWidth > el.clientWidth + 1 };
    }));
    const body = await g.locator('.rg-body').evaluate((el) => { const r = el.getBoundingClientRect(); return { top: r.top, bottom: r.bottom }; });
    check(btns.map((x) => x.name).join(', ') === [...big, ...small].join(', '), `${cap}: the buttons, in order: ${btns.map((x) => x.name).join(', ')}`);
    check(btns.filter((x) => x.big).map((x) => x.name).join(', ') === big.join(', '), `${cap}: large buttons: ${big.join(', ') || 'none'}`);
    const s = btns.slice(big.length);
    check(s.every((x) => Math.abs(x.x - s[0].x) < 1) && s.every((x, i) => !i || x.y >= s[i - 1].bottom - 0.5), `${cap}: ${small.join(', ')} are in one column, one below the other`);
    check(s.every((x) => !x.cut && x.y >= body.top - 1 && x.bottom <= body.bottom + 1), `${cap}: none of them is cut off`);
    return g;
  };
  const group = await looks('Shapes', ['Rectangle', 'Ellipse'], ['Polygon', 'Cloud', 'Hatch patterns']);
  const review = await looks('Review', [], ['Flag', 'Note', 'RFI pin']);
  if (process.env.SHOT) {
    const a = await group.boundingBox(), z = await review.boundingBox();
    await p.screenshot({ path: process.env.SHOT, clip: { x: a.x - 90, y: a.y - 4, width: z.x + z.width - a.x + 180, height: a.height + 8 } });
  }

  for (const t of ['polygon', 'cloud']) {
    await group.locator(`[data-tool=${t}]`).click();
    check(await group.locator(`[data-tool=${t}].active`).count() === 1, `${t}: a click picks the tool, and its button lights up`);
  }
  for (const t of ['flag', 'note', 'pin']) {
    await review.locator(`[data-tool=${t}]`).click();
    check(await review.locator(`[data-tool=${t}].active`).count() === 1, `${t}: a click picks the tool, and its button lights up`);
  }
  await group.getByText('Hatch patterns').click();
  check(await p.locator('#htDlg[open]').count() === 1, 'Hatch patterns opens its window');

  await p.evaluate(() => document.querySelector('#htDlg').close());

  await p.click('#cats [data-cat=review]');
  const lists = await looks('Lists', ['Markups List'], ['Columns', 'Issues', 'RFIs & submittals']);
  const listOpen = () => p.locator('#mkTable').isVisible();
  const was = await listOpen();
  await lists.getByText('Markups List').click();
  const then = await listOpen();
  await lists.getByText('Markups List').click();
  check(then === !was && await listOpen() === was, 'Markups List opens and closes the list');
  const files = await looks('Markup files', ['Import markups', 'Export markups'], ['Export FDF', 'Merge markups', 'Summary']);
  if (process.env.SHOT) {
    const a = await lists.boundingBox(), z = await files.boundingBox();
    await p.screenshot({ path: process.env.SHOT.replace(/\.png$/, '-review.png'), clip: { x: a.x, y: a.y - 4, width: z.x + z.width - a.x, height: a.height + 8 } });
  }
  await files.getByText('Summary').click();
  await p.waitForTimeout(300);
  check(await p.locator('dialog[open]').count() === 1, 'Summary opens its window');

  // Every group on every tab follows the one rule: full columns of three, the one or two left over large.
  await p.evaluate(() => { for (const d of document.querySelectorAll('dialog[open]')) d.close(); });
  await p.click('#cats [data-cat=markup]');
  await p.click('#tools [data-tool=rect]');
  const page = await p.locator('#viewer canvas').first().boundingBox();
  await p.mouse.move(page.x + 200, page.y + 200);
  await p.mouse.down();
  await p.mouse.move(page.x + 300, page.y + 280, { steps: 4 });
  await p.mouse.up();
  await p.waitForSelector('#cats [data-cat=format]', { timeout: 5000 });
  for (const tab of ['home', 'markup', 'measure', 'modify', 'insert', 'content', 'forms', 'review', 'view', 'format']) {
    const c = p.locator(`#cats [data-cat=${tab}]`);
    if (!/active/.test(await c.getAttribute('class') || '')) await c.click(); // (a click on the open tab folds the ribbon)
    await p.waitForTimeout(150);
    const r = await p.evaluate(() => {
      const gs = [...document.querySelectorAll('#tools .rgrp')];
      const bad = [];
      for (const g of gs) {
        const all = g.querySelectorAll('button.rb').length, big = g.querySelectorAll('button.rb.big').length;
        const cols = [...g.querySelectorAll('.rcol')].map((x) => x.children.length);
        const cut = [...g.querySelectorAll('button.rb')].some((x) => x.scrollWidth > x.clientWidth + 1 || x.scrollHeight > x.clientHeight + 1);
        if (big !== all % 3 || cols.some((n) => n !== 3) || cut) bad.push(`${g.querySelector('.rg-cap').textContent} (${big} large, columns of ${cols.join(', ') || 'none'}${cut ? ', cut off' : ''})`);
      }
      return { n: gs.length, bad };
    });
    check(r.n > 2 && !r.bad.length, `${tab}: all ${r.n} groups follow the rule${r.bad.length ? `, not: ${r.bad.join('; ')}` : ''}`);
  }

  // The Markups button left the ribbon (Markups List does the same), but toolbars people put it in keep it.
  const old = 'a:review:list';
  const q = await b.newPage({ viewport: { width: 1700, height: 800 } });
  await q.addInitScript((k) => {
    const set = (n, v) => localStorage.setItem(`planmark.${n}`, JSON.stringify(v));
    set('toolbar', 'bars');
    set('barsLayout', { top: [['my.old', 'review']], bottom: [], left: [], right: [], railL: [], railR: [], panelL: [], panelR: [] });
    set('barsCustom', [{ id: 'my.old', name: 'Old list', items: [k] }]);
    set('barsItems', { 'review': ['b:copy', k] });
  }, old);
  await q.goto(URL);
  await q.waitForTimeout(600);
  if (await q.$('#recoverDlg[open]')) { await q.click('#recoverDlg button[value=later]'); await q.waitForTimeout(100); }
  check(await q.locator(`[data-tb="my.old"] [data-ref="${old}"]`).count() === 1, 'a toolbar of your own keeps its Markups button');
  check(await q.locator(`[data-tb="review"] [data-ref="${old}"]`).count() === 1, 'a built-in toolbar you changed keeps its Markups button');
  await q.evaluate((k) => document.querySelector(`[data-tb="my.old"] [data-ref="${k}"]`)?.click(), old);
  check(await q.evaluate(() => document.body.classList.contains('table-open')), 'and it still opens the Markups List');

  await b.close();
  console.log(failed ? `${failed} failed` : 'all passed');
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
