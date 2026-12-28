// Spell check, clicked through in the real app: red underlines while typing in a text box, the
// right-click fix, and Check Spelling (F7) over every markup. Run with `python3 serve.py` going, then:
// node tests/ui-spell.js (needs Playwright). Exits 1 on a failure. SHOT=1 saves screenshots in /tmp.
const { chromium } = require('playwright');

const URL = 'http://127.0.0.1:8765/index.html';
let failed = 0;
const check = (ok, name, info) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${info ? ` (${info})` : ''}`); if (!ok) failed++; };

(async () => {
  const b = await chromium.launch();
  const p = await b.newPage({ viewport: { width: 1400, height: 900 } });
  p.on('pageerror', (e) => { console.log('page error:', e.message); failed++; });
  await p.addInitScript(() => localStorage.setItem('planmark.styleBar', JSON.stringify('float')));
  await p.goto('http://127.0.0.1:8765/tests/icons.html').catch(() => {});
  const made = await p.evaluate(async () => {
    const { exportPdf } = await import('/src/pdfio.js'); const { initFonts } = await import('/src/fonts.js'); await initFonts();
    const { PDFDocument } = await import('/vendor/pdf-lib.esm.min.js');
    const d = await PDFDocument.create(); d.addPage([612, 792]); d.addPage([612, 792]);
    return Array.from(await exportPdf(await d.save(), [
      { id: 'sp1', type: 'text', page: 0, rect: [150, 560, 450, 600], text: 'VERIFY TYP CMU teh wall', fontSize: 14, color: '#e03131', width: 1, fill: '#ffffff', fillOpacity: 1, leaders: [] },
      { id: 'sp2', type: 'rect', page: 1, rect: [150, 400, 300, 500], color: '#1c7ed6', width: 2, comment: 'Pleese check the rebar' },
      { id: 'sp3', type: 'rect', page: 1, rect: [150, 200, 300, 300], color: '#1c7ed6', width: 2, comment: 'Pleeeeese and Pleeeeese wiat' },
    ]));
  });
  await p.goto(URL);
  await p.setInputFiles('#fileInput', { name: 'spell-test.pdf', mimeType: 'application/pdf', buffer: Buffer.from(made) });
  await p.waitForTimeout(3000);
  const later = p.locator('button[value=later]');
  if (await later.isVisible() || await later.waitFor({ timeout: 3000 }).then(() => true, () => false)) { await later.click(); await p.waitForTimeout(500); }
  await p.evaluate(() => document.activeElement?.blur());
  await p.keyboard.press('v');
  const box = await p.locator('g.item.text').first().boundingBox();
  await p.mouse.click(box.x + box.width / 2, box.y + box.height / 2); await p.waitForTimeout(300);
  await p.keyboard.press('Enter');
  // The typing box: wait for the dictionary and the underlines.
  await p.waitForFunction(() => CSS.highlights.get('planmark-spell')?.size > 0, null, { timeout: 8000 }).catch(() => {});
  const marked = await p.evaluate(() => [...(CSS.highlights.get('planmark-spell') || [])].map((r) => r.toString()));
  check(JSON.stringify(marked) === '["teh"]', 'only "teh" is underlined (TYP, CMU, VERIFY are fine)', JSON.stringify(marked));
  check(await p.evaluate(() => document.querySelector('[data-note-editor]')?.spellcheck === false), 'the system\'s own checker is off in the box (no double underlines)');
  if (process.env.SHOT) await p.screenshot({ path: '/tmp/spell-typing.png' });
  // Right-click on it: the fix first.
  const r = await p.evaluate(() => { const x = [...CSS.highlights.get('planmark-spell')][0].getBoundingClientRect(); return { x: x.x + x.width / 2, y: x.y + x.height / 2 }; });
  await p.mouse.click(r.x, r.y, { button: 'right' }); await p.waitForTimeout(400);
  const rows = await p.locator('#ctxMenu button').allTextContents();
  check(rows[0] === 'the' && rows.includes('Add to Dictionary') && rows.includes('Ignore'), 'right-click shows fixes, Add to Dictionary and Ignore', JSON.stringify(rows));
  if (process.env.SHOT) await p.screenshot({ path: '/tmp/spell-menu.png' });
  await p.locator('#ctxMenu button', { hasText: /^the$/ }).click(); await p.waitForTimeout(400);
  const typed = await p.evaluate(() => document.querySelector('[data-note-editor]')?.textContent);
  check(typed === 'VERIFY TYP CMU the wall', 'picking it fixes the word in the box', JSON.stringify(typed));
  await p.waitForTimeout(500);
  check(await p.evaluate(() => (CSS.highlights.get('planmark-spell')?.size || 0) === 0), 'no underlines left');
  await p.keyboard.press('Escape'); await p.waitForTimeout(400);
  check(await p.evaluate(() => !CSS.highlights.get('planmark-spell')), 'underlines go when typing ends');
  const saved = await p.evaluate(() => document.querySelector('g.item.text')?.textContent);
  check(/VERIFY TYP CMU the wall/.test(saved || ''), 'the text box keeps the fix', JSON.stringify(saved));

  // Check Spelling over the whole PDF: finds the comment's typo on page 2.
  await p.evaluate(() => document.activeElement?.blur());
  await p.keyboard.press('F7');
  await p.waitForFunction(() => !document.querySelector('#spkBody').hidden || /done|no markups/i.test(document.querySelector('#spkSum').textContent), null, { timeout: 8000 });
  const where = await p.locator('#spkWhere').textContent();
  const ctx = await p.locator('#spkCtx mark').textContent();
  check(ctx === 'Pleese' && /Page 2/.test(where) && /Comment/.test(where), 'Check Spelling stops at the comment\'s typo', `${where} / ${ctx}`);
  await p.waitForFunction(() => document.querySelector('#spkTo').value !== 'Pleese', null, { timeout: 5000 }).catch(() => {});
  check(await p.inputValue('#spkTo') === 'Please', 'and offers Please', await p.inputValue('#spkTo'));
  if (process.env.SHOT) await p.screenshot({ path: '/tmp/spell-dialog.png' });
  await p.click('#spkChange');
  // Ignore the first "Pleeeeese", Change All on the second: the word after it ("wiat") isn't skipped.
  const at = async (w) => p.waitForFunction((x) => document.querySelector('#spkCtx mark')?.textContent === x, w, { timeout: 5000 }).then(() => true, () => false);
  check(await at('Pleeeeese'), 'next: the second comment');
  await p.click('#spkIgnore');
  await p.waitForTimeout(400);
  check(/^Pleeeeese and $/.test(await p.evaluate(() => document.querySelector('#spkCtx').firstChild?.textContent)), 'Ignore moves to the same word further on', await p.locator('#spkCtx').innerHTML());
  await p.waitForTimeout(300);
  await p.fill('#spkTo', 'Please');
  await p.click('#spkChangeAll');
  check(await at('wiat'), 'after Change All, the next misspelling ("wiat") is still found', await p.locator('#spkCtx').textContent());
  check(/Please and Please wiat/.test(await p.locator('#spkCtx').textContent()), 'both were changed');
  await p.click('#spkIgnore');
  await p.waitForFunction(() => /done/i.test(document.querySelector('#spkSum').textContent), null, { timeout: 5000 }).catch(() => {});
  check(/done\. 3 words changed/.test(await p.locator('#spkSum').textContent()), 'then it\'s done', await p.locator('#spkSum').textContent());
  await p.click('#spkClose');
  check(await p.evaluate(() => !document.querySelector('#spellDlg').open), 'Close closes it');
  await b.close();
  console.log(failed ? `${failed} failed` : 'all ok');
  process.exit(failed ? 1 : 0);
})();
