// Search panel, Bluebeam's way: check the matches, then Highlight them or Replace, clicked through in
// the real app. Run with `python3 serve.py` going, then: node tests/ui-search-mark.js. Exits 1 on a failure.
const { chromium } = require('playwright');

const URL = 'http://127.0.0.1:8765/index.html';
let failed = 0;
const check = (ok, name, info) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${info ? ` (${info})` : ''}`); if (!ok) failed++; };

(async () => {
  const b = await chromium.launch();
  const p = await b.newPage({ viewport: { width: 1400, height: 900 } });
  p.on('pageerror', (e) => { console.log('page error:', e.message); failed++; });
  await p.addInitScript(() => localStorage.setItem('planmark.styleBar', JSON.stringify('top')));
  // A sheet with "STORM DRAIN" in its page text three times, and a text box markup that says it too.
  await p.goto('http://127.0.0.1:8765/tests/icons.html').catch(() => {});
  const made = await p.evaluate(async () => {
    const { exportPdf } = await import('/src/pdfio.js'); const { initFonts } = await import('/src/fonts.js'); await initFonts();
    const { PDFDocument, StandardFonts } = await import('/vendor/pdf-lib.esm.min.js');
    const d = await PDFDocument.create();
    const pg = d.addPage([612, 792]);
    const f = await d.embedFont(StandardFonts.Helvetica);
    pg.drawText('18" STORM DRAIN', { x: 60, y: 700, size: 14, font: f });
    pg.drawText('STORM DRAIN INLET TYPE GO', { x: 60, y: 650, size: 14, font: f });
    pg.drawText('PROTECT EXISTING STORM DRAIN', { x: 60, y: 600, size: 14, font: f });
    return Array.from(await exportPdf(await d.save(), [{ id: 'tb', type: 'text', page: 0, rect: [300, 400, 520, 430], text: 'Check storm drain size', fontSize: 12, color: '#1c7ed6', width: 1, fill: '#ffffff', fillOpacity: 1, leaders: [] }]));
  });
  await p.goto(URL);
  await p.setInputFiles('#fileInput', { name: 'search-test.pdf', mimeType: 'application/pdf', buffer: Buffer.from(made) });
  await p.waitForTimeout(3000);
  const later = p.locator('button[value=later]');
  if (await later.isVisible() || await later.waitFor({ timeout: 3000 }).then(() => true, () => false)) { await later.click(); await p.waitForTimeout(500); }

  await p.keyboard.press(process.platform === 'darwin' ? 'Meta+f' : 'Control+f');
  await p.waitForTimeout(300);
  await p.fill('#sQuery', 'storm drain');
  await p.press('#sQuery', 'Enter');
  await p.waitForTimeout(1500);
  const rows = () => p.$$eval('#sList li[data-hit]', (ls) => ls.map((l) => ({ chk: l.querySelector('.schk')?.checked, text: l.textContent })));
  let r = await rows();
  check(r.length === 4, 'four matches: three in the page text, one in the markup', JSON.stringify(r.map((x) => x.text)));
  check(r.every((x) => x.chk === false), 'every match has a check box, all unchecked to begin with (as in Bluebeam)');
  check(await p.$eval('#sActRow', (e) => !e.hidden), 'the Highlight / Replace row shows');
  check(/None checked/.test(await p.$eval('#sChk', (e) => e.textContent)), 'it says none are checked', await p.$eval('#sChk', (e) => e.textContent));
  check(await p.$eval('#sHl', (e) => e.disabled), 'nothing checked: Highlight is off');
  check(await p.$$eval('#sList li[data-hit]', (ls) => ls.every((l) => getComputedStyle(l).opacity === '1')), 'unchecked results aren\'t dimmed');
  await p.$eval('#sAll', (e) => e.click()); await p.waitForTimeout(150);
  check(/All 4 checked/.test(await p.$eval('#sChk', (e) => e.textContent)), 'the All box checks them all', await p.$eval('#sChk', (e) => e.textContent));

  // Clear the second page-text match, then Highlight.
  const second = await p.$$eval('#sList li[data-hit]', (ls) => ls.findIndex((l, i) => i > 0 && !l.querySelector('.stag2')));
  await p.$eval(`#sList li[data-hit="${second}"] .schk`, (e) => e.click());
  await p.waitForTimeout(200);
  check(/3 of 4 checked/.test(await p.$eval('#sChk', (e) => e.textContent)), 'clearing one: 3 of 4 checked');
  check(await p.$eval('#sAll', (e) => e.indeterminate), 'the All box shows some checked');
  check(await p.locator('.overlay .search-hit.on').count() >= 2 && await p.locator('.overlay .search-hit:not(.on)').count() >= 1, 'checked matches are outlined on the page, the cleared one isn\'t');
  await p.$eval('#sHl', (e) => e.click());
  await p.waitForTimeout(500);
  check(await p.locator('g.item.highlight').count() === 2, 'Highlight marks the two checked page-text matches', `${await p.locator('g.item.highlight').count()}`);
  check(/Highlighted 2 matches/.test(await p.$eval('#hint', (e) => e.textContent)), 'the hint says so', await p.$eval('#hint', (e) => e.textContent));
  await p.$eval('#sHl', (e) => e.click());
  await p.waitForTimeout(400);
  check(await p.locator('g.item.highlight').count() === 2, 'pressing Highlight again doesn\'t double them up');

  // Shift-click: checks a run of them.
  await p.$eval('#sAll', (e) => e.click()); await p.waitForTimeout(150);
  check(/None checked/.test(await p.$eval('#sChk', (e) => e.textContent)), 'All box clears them all');
  check(await p.$eval('#sHl', (e) => e.disabled), 'nothing checked: Highlight is off');
  await p.$eval('#sList li[data-hit="0"] .schk', (e) => e.click());
  await p.$eval('#sList li[data-hit="2"] .schk', (e) => e.dispatchEvent(new MouseEvent('click', { bubbles: true, shiftKey: true })));
  await p.waitForTimeout(150);
  check(/3 of 4 checked/.test(await p.$eval('#sChk', (e) => e.textContent)), 'Shift-click checks the run between', await p.$eval('#sChk', (e) => e.textContent));

  // Replace: the markup's text changes; the checked page text gets Replace Text markups.
  await p.$eval('#sAll', (e) => { e.checked = true; e.dispatchEvent(new Event('change')); }); await p.waitForTimeout(150);
  await p.fill('#sRepl', 'SD');
  await p.$eval('#sReplGo', (e) => e.click());
  await p.waitForTimeout(1500);
  const tb = await p.locator('g.item.text').first().textContent();
  check(/Check SD size/.test(tb), 'the text box now says "Check SD size"', tb);
  check(await p.locator('g.item.replace').count() === 3, 'three Replace Text markups on the page text', `${await p.locator('g.item.replace').count()}`);
  r = await rows();
  check(r.length === 3 && r.every((x) => !/Check/.test(x.text)), 'the search runs again: the markup no longer matches', JSON.stringify(r.map((x) => x.text)));

  // One undo takes the whole Replace back.
  await p.evaluate(() => document.activeElement?.blur());
  await p.keyboard.press(process.platform === 'darwin' ? 'Meta+z' : 'Control+z');
  await p.waitForTimeout(500);
  check(/storm drain/.test(await p.locator('g.item.text').first().textContent()) && await p.locator('g.item.replace').count() === 0, 'one Undo takes the Replace back');

  // Replace again with one page match unchecked: the fresh results keep it unchecked.
  await p.fill('#sQuery', 'storm drain'); await p.press('#sQuery', 'Enter'); await p.waitForTimeout(1200);
  await p.$eval('#sAll', (e) => e.click()); await p.waitForTimeout(150);
  const pageRow = await p.$$eval('#sList li[data-hit]', (ls) => ls.findIndex((l) => !l.querySelector('.stag2')));
  await p.$eval(`#sList li[data-hit="${pageRow}"] .schk`, (e) => e.click()); await p.waitForTimeout(150);
  const offText = await p.$eval(`#sList li[data-hit="${pageRow}"]`, (e) => e.textContent);
  await p.fill('#sRepl', 'SD'); await p.$eval('#sReplGo', (e) => e.click()); await p.waitForTimeout(1800);
  r = await p.$$eval('#sList li[data-hit]', (ls) => ls.map((l) => ({ chk: l.querySelector('.schk')?.checked, text: l.textContent })));
  check(r.length === 3 && r.filter((x) => !x.chk).length === 1 && r.find((x) => !x.chk).text === offText, 'after Replace, the match left unchecked is still unchecked', JSON.stringify(r));
  check(await p.locator('g.item.replace').count() === 2, 'only the two checked page matches got Replace Text markups', `${await p.locator('g.item.replace').count()}`);

  // Space in the list checks or clears the match picked there.
  await p.$eval('#sList li[data-hit="0"]', (e) => e.click()); await p.waitForTimeout(600);
  const was = await p.$eval('#sList li[data-hit="0"] .schk', (e) => e.checked);
  await p.focus('#sList'); await p.keyboard.press(' '); await p.waitForTimeout(200);
  check(await p.$eval('#sList li[data-hit="0"] .schk', (e) => e.checked) === !was, 'Space flips the picked match\'s box');

  // Space on a focused check box ticks that one, not the match picked in the list.
  const before = await p.$$eval('#sList li[data-hit] .schk', (bs) => bs.map((b) => b.checked));
  await p.focus('#sList li[data-hit="1"] .schk'); await p.keyboard.press(' '); await p.waitForTimeout(200);
  const after = await p.$$eval('#sList li[data-hit] .schk', (bs) => bs.map((b) => b.checked));
  check(after[1] === !before[1] && after[0] === before[0], 'Space on a focused box ticks that box only', JSON.stringify([before, after]));

  // A Shift-click in new results doesn't reach back to a click in the last ones.
  await p.$eval('#sList li[data-hit="2"] .schk', (e) => e.click());
  await p.fill('#sQuery', 'drain'); await p.press('#sQuery', 'Enter'); await p.waitForTimeout(1200);
  await p.$eval('#sList li[data-hit="0"] .schk', (e) => e.dispatchEvent(new MouseEvent('click', { bubbles: true, shiftKey: true })));
  await p.waitForTimeout(150);
  const n = await p.$$eval('#sList li[data-hit]', (ls) => ls.length);
  check(await p.$eval('#sChk', (e) => e.textContent) === `1 of ${n} checked`, 'new search: Shift-click checks only the one box', await p.$eval('#sChk', (e) => e.textContent));

  // Markup look: color, opacity, subject and comment for the markups made from the matches.
  await p.$eval('#sLook', (e) => { e.open = true; }); await p.waitForTimeout(150);
  await p.$eval('#sLookColor', (e) => e.click()); await p.waitForTimeout(150);
  await p.$eval('.cpop .cpgrid .cpsw[data-c]', (e) => e.click()); await p.waitForTimeout(200);
  const picked = await p.evaluate(() => JSON.parse(localStorage.getItem('planmark.searchLook') || '{}').color);
  check(/^#[0-9a-f]{6}$/i.test(picked || ''), 'a color picked for search markups is remembered', picked);
  await p.selectOption('#sLookOp', '50');
  await p.fill('#sLookSubj', 'Drainage'); await p.$eval('#sLookSubj', (e) => e.dispatchEvent(new Event('change')));
  await p.fill('#sLookCmt', 'Verify size'); await p.$eval('#sLookCmt', (e) => e.dispatchEvent(new Event('change')));
  check(/Drainage/.test(await p.$eval('#sLookSum', (e) => e.textContent)), 'the summary line shows the look', await p.$eval('#sLookSum', (e) => e.textContent));
  await p.fill('#sQuery', 'inlet'); await p.press('#sQuery', 'Enter'); await p.waitForTimeout(1200);
  await p.$eval('#sAll', (e) => e.click()); await p.waitForTimeout(150);
  await p.$eval('#sHl', (e) => e.click()); await p.waitForTimeout(600);
  const hl = p.locator('g.item.highlight').last();
  const fills = await p.$$eval('svg.hilayer [fill]', (ns) => ns.map((n) => [n.getAttribute('fill'), n.getAttribute('fill-opacity') || n.getAttribute('opacity') || n.closest('[opacity]')?.getAttribute('opacity')]));
  check(fills.some(([c, o]) => c && c.toLowerCase() === picked.toLowerCase() && +o === 0.5), 'the new highlight has the picked color at 50%', JSON.stringify(fills));
  check(/selected/.test(await p.$eval('#hint', (e) => e.textContent)), 'the new highlight is selected for the Style bar', await p.$eval('#hint', (e) => e.textContent));
  check(await p.$eval('section[data-panel="search"]', (e) => !e.hidden), 'the Search panel stays open');
  // Details shows a highlight's Opacity, and changes it.
  const op = await p.evaluate(() => document.querySelector('#apOpacity')?.value);
  check(op === '50', 'Details shows the highlight\'s opacity', op);
  await p.$eval('#apOpacity', (e) => { e.value = '80'; e.dispatchEvent(new Event('change')); }); await p.waitForTimeout(400);
  const ops = await p.$$eval('svg.hilayer [fill]', (ns) => ns.map((n) => n.getAttribute('fill-opacity') || n.getAttribute('opacity')));
  check(ops.includes('0.8'), 'changing it in Details redraws the highlight', JSON.stringify(ops));
  const sb = await p.evaluate(() => { const g = document.querySelector('#styleBar .sgroup[data-k="opacity"]'); return g && !g.hidden && document.querySelector('#sHlOpacity').value; });
  check(sb === '80', 'the Style bar shows the highlight\'s Opacity too', sb);
  await p.$eval('#sHlOpacity', (e) => { e.value = '30'; e.dispatchEvent(new Event('change')); }); await p.waitForTimeout(400);
  const ops2 = await p.$$eval('svg.hilayer [fill]', (ns) => ns.map((n) => n.getAttribute('fill-opacity') || n.getAttribute('opacity')));
  check(ops2.includes('0.3'), 'changing it in the Style bar redraws the highlight', JSON.stringify(ops2));
  await p.$eval('#sLook', (e) => { e.open = false; });
  await p.fill('#sQuery', 'drain'); await p.press('#sQuery', 'Enter'); await p.waitForTimeout(1200);
  check(/Drainage/.test(await p.$eval('#sLookSum', (e) => e.textContent)), 'folded, the summary still shows the look');
  await p.$eval('#sAll', (e) => e.click()); await p.waitForTimeout(150);
  await p.$eval('#sRedact', (e) => e.click()); await p.waitForTimeout(600);
  const rd = await p.locator('g.item.redact').count();
  check(rd > 0, 'Redact marks the checked matches', `${rd}`);

  // Squiggly, Count, Link and Clear (Bluebeam's other search actions).
  await p.keyboard.press('Control+z'); await p.waitForTimeout(300); // (the redactions go)
  await p.fill('#sQuery', 'storm drain'); await p.press('#sQuery', 'Enter'); await p.waitForTimeout(1200);
  await p.$eval('#sAll', (e) => e.click()); await p.waitForTimeout(150);
  const pageN = await p.$$eval('#sList li[data-hit]', (ls) => ls.filter((l) => !l.querySelector('.stag2')).length);
  await p.$eval('#sActRow [data-mk="squiggly"]', (e) => e.click()); await p.waitForTimeout(500);
  check(/Squiggly-underlined/.test(await p.$eval('#hint', (e) => e.textContent)), 'Squiggly marks the checked matches', await p.$eval('#hint', (e) => e.textContent));
  const wavy = await p.locator('g.item.underline path[stroke]').evaluateAll((ns) => ns.map((n) => (n.getAttribute('d').match(/L/g) || []).length));
  check(wavy.length >= pageN && wavy.every((k) => k > 4), 'their lines are wavy', JSON.stringify(wavy));
  await p.$eval('#sActRow [data-mk="count"]', (e) => e.click()); await p.waitForTimeout(500);
  check(/Counted \d+ matches as “storm drain”/.test(await p.$eval('#hint', (e) => e.textContent)), 'Count puts a marker on each checked match', await p.$eval('#hint', (e) => e.textContent));
  const cids = await p.locator('g.item.count').evaluateAll((gs) => [...new Set(gs.map((g) => g.dataset.id))]);
  check(cids.length === pageN, 'a count marker on each page match (PlanMark keeps each marker its own count, as Bluebeam does)', JSON.stringify(cids));
  await p.$eval('#sActRow [data-mk="link"]', (e) => e.click()); await p.waitForTimeout(300);
  check(await p.$eval('#linkDlg', (e) => e.open), 'Link asks where the links go');
  await p.$eval('#linkDlg', (d) => { d.querySelector('input[name=lkKind][value=url]').checked = true; d.querySelector('#lkUrl').value = 'example.com/specs'; });
  await p.$eval('#linkDlg', (d) => d.close('ok')); await p.waitForTimeout(500);
  check(/Made \d+ links to https:\/\/example.com\/specs/.test(await p.$eval('#hint', (e) => e.textContent)), 'Link makes each checked match a link', await p.$eval('#hint', (e) => e.textContent));
  check(await p.locator('g.item.link').count() === pageN, 'one link per page match', `${await p.locator('g.item.link').count()}`);
  await p.$eval('#sClear', (e) => e.click()); await p.waitForTimeout(500);
  check(await p.$$eval('#sList li[data-hit]', (ls) => ls.length) === 0 && await p.$eval('#sQuery', (e) => e.value) === '' && await p.locator('.overlay .search-hit').count() === 0, 'Clear empties the results and the page');
  await b.close();
  console.log(failed ? `${failed} failed` : 'all passed');
  process.exit(failed ? 1 : 0);
})();
