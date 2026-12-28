// "What changed", letters from comments and spec sections, through the real app: Compare's
// Copy change list says what the words were and are now; Issues › Letter… makes an RFI PDF from the
// comments shown; the AI tools get_spec_section (a section of a spec book, not its table of
// contents) and make_letter (opens the letter in a new tab); the AI link offers its prompts.
// Run with `python3 serve.py` going, then: node tests/ui-ai-letters.js. Exits 1 on a failure.
const { chromium } = require('playwright');
const path = require('path');
const fs = require('fs');
const os = require('os');

const URL = 'http://127.0.0.1:8765/index.html';
const SHOT = process.env.SHOT || '';
let failed = 0;
const check = (ok, name, info) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${info ? ` (${info})` : ''}`); if (!ok) failed++; };

(async () => {
  const { PDFDocument, StandardFonts } = await import(path.join(__dirname, '..', 'vendor', 'pdf-lib.esm.min.js'));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pm-letters-'));
  const sheet = async (size) => {
    const d = await PDFDocument.create(); const f = await d.embedFont(StandardFonts.Helvetica);
    const pg = d.addPage([792, 612]);
    pg.drawText('C-101 UTILITY PLAN', { x: 40, y: 560, size: 18, font: f });
    pg.drawLine({ start: { x: 100, y: 300 }, end: { x: 600, y: 300 }, thickness: 2 });
    pg.drawText(`${size}" WATER MAIN`, { x: 300, y: 310, size: 12, font: f });
    return d.save();
  };
  fs.writeFileSync(path.join(dir, 'C-101 rev A.pdf'), await sheet(8));
  fs.writeFileSync(path.join(dir, 'C-101 rev B.pdf'), await sheet(12));
  // A little spec book: a table of contents, sections 39 (39-2.01, 39-2.02) and 40, a two-column
  // page, and a CSI section.
  {
    const d = await PDFDocument.create(); const f = await d.embedFont(StandardFonts.Helvetica);
    const pages = [
      ['TABLE OF CONTENTS', '39-2.01 GENERAL .............. 2', '39-2.02 MATERIALS ............ 2', '40-1.01 GENERAL .............. 3'],
      ['SECTION 39 ASPHALT CONCRETE', '39-2.01 GENERAL', 'Hot mix asphalt shall be Type A.', 'Place in lifts not over', '0.25 foot thick in each lift.', '39-2.02 MATERIALS', 'Aggregate gradation shall be 1/2 inch.'],
      ['SECTION 40 CONCRETE PAVEMENT', '40-1.01 GENERAL', 'Concrete pavement shall be 0.75 foot thick.'],
    ];
    for (const lines of pages) {
      const pg = d.addPage([612, 792]);
      lines.forEach((t, i) => pg.drawText(t, { x: 72, y: 720 - i * 20, size: 11, font: f }));
    }
    // two columns at the same heights: 41-1.01 on the left, 41-1.02 on the right
    const pg = d.addPage([612, 792]);
    // (wrapped text fills each column, with a narrow gutter, as in a real spec book)
    ['41-1.01 CURBS', 'Curbs shall be Type A2-6 per the Standard Plans,', 'finished with a medium broom across the curb', 'and cured for 7 days with a curing compound.'].forEach((t, i) => pg.drawText(t, { x: 72, y: 720 - i * 14, size: 10, font: f }));
    ['41-1.02 GUTTERS', 'Gutters shall be 2 feet wide and slope toward', 'the drain inlet at no less than 8 percent at', 'the lip. Seal all joints with a hot pour seal.'].forEach((t, i) => pg.drawText(t, { x: 322, y: 720 - i * 14, size: 10, font: f }));
    pg.drawText('STANDARD SPECIFICATIONS', { x: 72, y: 760, size: 9, font: f }); pg.drawText('41-3', { x: 520, y: 760, size: 9, font: f }); // running header
    pg.drawText('•', { x: 322, y: 678, size: 10, font: f }); // a bullet hanging left of the right column
    // a heading spaced off from its title (separate pieces, a tab-like gap)
    const ph = d.addPage([612, 792]);
    ph.drawText('SECTION 44', { x: 72, y: 720, size: 11, font: f }); ph.drawText('TRAFFIC SIGNALS', { x: 160, y: 720, size: 11, font: f });
    ph.drawText('44-1.01', { x: 72, y: 700, size: 11, font: f }); ph.drawText('GENERAL', { x: 140, y: 700, size: 11, font: f });
    ph.drawText('Signals shall meet the MUTCD.', { x: 72, y: 680, size: 11, font: f });
    ph.drawText('44-1.02', { x: 72, y: 660, size: 11, font: f }); ph.drawText('POLES', { x: 140, y: 660, size: 11, font: f });
    ph.drawText('Poles shall be Type 1-A.', { x: 72, y: 640, size: 11, font: f });
    // a table: short names on the left, values on the right, read row by row
    const pt = d.addPage([612, 792]);
    pt.drawText('43-1.01 CONCRETE CLASSES', { x: 72, y: 720, size: 10, font: f });
    [['Class 1', '3600 psi at 28 days'], ['Class 2', '3000 psi at 28 days'], ['Class 3', '2500 psi at 28 days'], ['Minor', '2500 psi, no testing']].forEach(([a, v], i) => {
      pt.drawText(a, { x: 72, y: 700 - i * 14, size: 10, font: f }); pt.drawText(v, { x: 260, y: 700 - i * 14, size: 10, font: f });
    });
    const pc = d.addPage([612, 792]);
    ['32 12 16 Asphalt Paving', '1.01 SUMMARY', 'Use a Type B binder.', '2.01 MATERIALS', 'Aggregate per ASTM D692.', '32 13 13 - Concrete Paving', 'Use 4000 psi concrete.'].forEach((t, i) => pc.drawText(t, { x: 72, y: 720 - i * 20, size: 11, font: f }));
    const pf = d.addPage([612, 792]);
    ['SECTION 42 - FENCES', '42-1.01: GENERAL', 'Posts shall be steel.', '42-1.02 1/2-Inch Mesh', 'Mesh shall be galvanized.', '42-1.03. GATES', 'Gates swing out.'].forEach((t, i) => pf.drawText(t, { x: 72, y: 720 - i * 20, size: 11, font: f }));
    fs.writeFileSync(path.join(dir, 'Specs.pdf'), await d.save());
  }

  const b = await chromium.launch();
  const ctx = await b.newContext({ viewport: { width: 1500, height: 950 }, permissions: ['clipboard-read', 'clipboard-write'] });
  const p = await ctx.newPage();
  p.on('pageerror', (e) => { console.log('page error:', e.message); failed++; });
  p.on('dialog', (d) => d.accept());
  await p.addInitScript(() => {
    localStorage.setItem('planmark.styleBar', JSON.stringify('top'));
    localStorage.setItem('planmark.authorName', JSON.stringify('Jane Smith'));
    window.__exports = [];
    window.__exportSink = (bytes, name) => window.__exports.push({ name, size: bytes.length, head: String.fromCharCode(...bytes.slice(0, 5)) });
  });
  await p.goto(URL);
  const later = p.locator('button[value=later]');
  const open = async (f) => {
    await p.setInputFiles('#fileInput', path.join(dir, f));
    await p.waitForTimeout(2000);
    if (await later.isVisible()) { await later.click(); await p.waitForTimeout(300); }
  };

  let n = 0;
  const rpc = (method, params) => p.evaluate(async ([id, method, params]) => JSON.parse(await window.planmarkMCP.handle(JSON.stringify({ jsonrpc: '2.0', id, method, params }), '1')), [++n, method, params]);
  const call = async (name, args = {}) => {
    const r = await rpc('tools/call', { name, arguments: args });
    const t = r.result.content.find((c) => c.type === 'text').text;
    if (r.result.isError) return { error: t };
    try { return JSON.parse(t); } catch { return t; }
  };
  await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'claude-ai', version: '1' } });

  // The prompts the AI app offers (in Claude, the + menu).
  const prompts = (await rpc('prompts/list', {})).result?.prompts?.map((x) => x.name) || [];
  check(['what_changed', 'draft_letter', 'check_specs'].every((x) => prompts.includes(x)), 'the three prompts are offered', prompts.join(', '));

  // Compare: Copy change list.
  await open('C-101 rev B.pdf');
  await p.setInputFiles('#cmpInput', path.join(dir, 'C-101 rev A.pdf'));
  await p.waitForTimeout(1500);
  check(await p.locator('#cmpCopy').isDisabled(), 'Copy change list waits for Find changes');
  await p.click('#cmpFind');
  await p.waitForTimeout(2500);
  const item = await p.locator('#cmpList .cmp-what').first().textContent().catch(() => '');
  check(/8" WATER MAIN/.test(item) && /12" WATER MAIN/.test(item), 'the change list says what the words were and are', item);
  await p.click('#cmpCopy');
  await p.waitForTimeout(300);
  const clip = await p.evaluate(() => navigator.clipboard.readText());
  check(/changes from C-101 rev A\.pdf/.test(clip) && /^1\. .*8" WATER MAIN.*12" WATER MAIN/m.test(clip), 'Copy change list copies a numbered list', clip);
  if (SHOT) await p.screenshot({ path: `${SHOT}/compare-list.png` });

  // Issues › Letter…: an RFI from the comments shown.
  const made = await call('create_markups', { markups: [
    { type: 'text', page: 1, rect: [100, 400, 300, 440], text: 'Confirm the main size at the tie-in.', confidence: 95 },
    { type: 'cloud', page: 1, rect: [280, 290, 420, 330], text: 'Show the valve at STA 12+00.', confidence: 95 },
  ] });
  check(made.created?.length === 2, 'two comments added', JSON.stringify(made).slice(0, 200));
  await p.evaluate(() => window.planmarkHost.command('issues'));
  await p.waitForTimeout(500);
  if (!(await p.locator('#isAll').isChecked())) { await p.locator('#isAll').check(); await p.waitForTimeout(500); }
  await p.selectOption('#isStatus', 'any');
  await p.waitForTimeout(300);
  await p.click('#isLetter');
  await p.waitForTimeout(300);
  check(await p.locator('#letterDlg').isVisible(), 'Letter… opens the letter window');
  check(/2 comments/.test(await p.locator('#ltCount').textContent()), 'it counts the comments shown');
  check(await p.locator('#ltFrom').inputValue() === 'Jane Smith', 'from: my name');
  await p.selectOption('#ltKind', 'comments');
  check(/resubmit/.test(await p.locator('#ltIntro').inputValue()), 'picking Plan check comments changes the wording');
  await p.selectOption('#ltKind', 'rfi');
  await p.fill('#ltTo', 'City Engineer');
  await p.fill('#ltSubject', 'Water main');
  if (SHOT) await p.locator('#letterDlg').screenshot({ path: `${SHOT}/letter-window.png` });
  await p.click('#ltMake');
  await p.waitForTimeout(1000);
  const ex = await p.evaluate(() => window.__exports);
  check(ex.length === 1 && /Request for Information\.pdf$/.test(ex[0].name) && ex[0].head === '%PDF-', 'saves the RFI as a PDF', JSON.stringify(ex));

  // make_letter: the AI's letter, opened in a new tab.
  const ml = await call('make_letter', { kind: 'punch', project: 'Main St/Elm', items: [{ sheet: 'C-101', text: 'Patch the curb at STA 12+00.' }] });
  check(ml.opened === 'Main St-Elm - Punch List.pdf' && ml.pages === 1, 'make_letter opens the letter', JSON.stringify(ml));
  const txt = await call('get_page_text', { page: 1 });
  check(/Patch the curb/.test(JSON.stringify(txt)), 'with the item in it');
  check((await call('make_letter', { items: [] })).error, 'no items: an error');

  // get_spec_section on a spec book, called by its id while the drawing is the one showing.
  await open('Specs.pdf');
  await open('C-101 rev B.pdf');
  const specs = (await call('list_documents')).documents.find((d) => d.name === 'Specs.pdf');
  const spec = (section, more = {}) => call('get_spec_section', { document: specs.id, section, ...more });
  const s = await spec('39-2.01');
  check(s.heading === '39-2.01 GENERAL' && s.pages?.[0] === 2 && s.document === 'Specs.pdf', 'finds the section in the spec PDF, not the contents line', JSON.stringify(s).slice(0, 200));
  check(/Type A/.test(s.text || '') && /0\.25 foot thick/.test(s.text) && !/Aggregate/.test(s.text), 'reads to the next section, past a line starting with a number', s.text);
  const s2 = await spec('39-2.02');
  check(/Aggregate/.test(s2.text || '') && !/SECTION 40/.test(s2.text), 'the last part of a section stops at the next section', s2.text);
  const s39 = await spec('Section 39');
  check(/39-2\.01/.test(s39.text || '') && /Aggregate/.test(s39.text) && !/SECTION 40/.test(s39.text), '"Section 39" reads all of 39', s39.text);
  const sw = await spec('Asphalt Concrete');
  check(sw.heading === 'SECTION 39 ASPHALT CONCRETE', 'a heading by its words', JSON.stringify(sw).slice(0, 150));
  check(/Couldn't find/.test((await spec('3')).error || ''), '"3" doesn\'t match 39 or 32 12 16');
  const s40 = await spec('40-1.01');
  check(/0\.75 foot/.test(s40.text || '') && !/CURBS/.test(s40.text), 'stops at the next page\'s section', s40.text);
  const sc = await spec('41-1.01');
  check(/broom across the curb\nand cured for 7 days/.test(sc.text || '') && !/Gutters/.test(sc.text), 'two columns: the left column alone, in order', sc.text);
  const sg = await spec('41-1.02');
  check(/Gutters shall/.test(sg.text || '') && /Seal all joints/.test(sg.text) && !/Curbs shall/.test(sg.text), 'two columns: the right column', sg.text);
  const csi = await spec('32 12 16');
  check(/Type B binder/.test(csi.text || '') && /D692/.test(csi.text) && !/4000/.test(csi.text), 'a CSI section, with its 1.01 and 2.01 parts', csi.text);
  check(/4000/.test((await spec('32 13 13')).text || ''), 'a CSI heading with a dash');
  const f1 = await spec('42-1.01');
  check(/steel/.test(f1.text || '') && !/galvanized/.test(f1.text), 'a heading with a colon, ending at a title that starts with a number', f1.text);
  const f2 = await spec('42-1.02');
  check(/galvanized/.test(f2.text || '') && !/swing/.test(f2.text), 'ending at "42-1.03. GATES"', f2.text);
  check(/Gates swing/.test((await spec('42-1.03')).text || ''), 'a number with a period after it');
  check((await spec('Fences')).heading === 'SECTION 42 - FENCES', '"SECTION 42 - FENCES" by its words');
  const tb = await spec('43-1.01');
  check(/Class 1\n3600 psi at 28 days\nClass 2\n3000 psi/.test(tb.text || ''), 'a table reads row by row', tb.text);
  check(tb.searched_pages && tb.searched_pages[1] < 8, 'stops reading at the end of the section', JSON.stringify(tb.searched_pages));
  await p.evaluate(() => { window.__textReads = { n: 0 }; });
  await spec('43-1.01');
  const reads = await p.evaluate(() => window.__textReads.n);
  check(reads === 0, 'a second look reads no page again (pages kept)', `${reads} reads`);
  const ts = await spec('Traffic Signals');
  check(ts.heading === 'SECTION 44 TRAFFIC SIGNALS' && /MUTCD/.test(ts.text) && /Type 1-A/.test(ts.text), 'a heading spaced off from its title, by its words', JSON.stringify(ts).slice(0, 200));
  const tg = await spec('44-1.01');
  check(tg.heading === '44-1.01 GENERAL' && /MUTCD/.test(tg.text) && !/Poles/.test(tg.text), 'and by its number', JSON.stringify(tg).slice(0, 200));
  check(/Couldn't find/.test((await spec('99-9.99')).error || ''), 'a missing section says so');

  await b.close();
  fs.rmSync(dir, { recursive: true, force: true });
  console.log(failed ? `${failed} failed` : 'all passed');
  process.exit(failed ? 1 : 0);
})();
