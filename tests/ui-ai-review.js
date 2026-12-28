// AI review queue and the new AI tools, through the real app and its AI link (planmarkMCP.handle,
// as Claude reaches it): markups an AI app adds are held (dashed, out of totals) with its name, the
// AI chip counts them, Review AI Markups approves them (who and when, saved), the AI can't approve
// its own, deleting the user's markups asks first; compare_pages, list_comments, page tools.
// Run with `python3 serve.py` going, then: node tests/ui-ai-review.js. Exits 1 on a failure.
const { chromium } = require('playwright');
const path = require('path');

const URL = 'http://127.0.0.1:8765/index.html';
const PDF = path.join(__dirname, '..', 'samples', 'sample-plan.pdf');
const PDF3 = path.join(__dirname, '..', 'samples', 'sheet-links-test.pdf');
const SHOT = process.env.SHOT || '';
let failed = 0;
const check = (ok, name, info) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${info ? ` (${info})` : ''}`); if (!ok) failed++; };

(async () => {
  const b = await chromium.launch();
  const p = await b.newPage({ viewport: { width: 1500, height: 950 } });
  p.on('pageerror', (e) => { console.log('page error:', e.message); failed++; });
  let dialogs = [];
  let answer = true;
  p.on('dialog', async (d) => { dialogs.push(d.message()); if (answer) await d.accept(); else await d.dismiss(); });
  await p.addInitScript(() => {
    localStorage.setItem('planmark.styleBar', JSON.stringify('top'));
    localStorage.setItem('planmark.authorName', JSON.stringify('Jane Smith'));
  });
  await p.goto(URL);
  await p.setInputFiles('#fileInput', PDF);
  await p.waitForTimeout(3000);
  const later = p.locator('button[value=later]');
  if (await later.isVisible()) { await later.click(); await p.waitForTimeout(500); }

  let n = 0;
  const call = (name, args = {}) => p.evaluate(async ([id, name, args]) => {
    const r = JSON.parse(await window.planmarkMCP.handle(JSON.stringify({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } }), '1'));
    const t = r.result.content.find((c) => c.type === 'text').text;
    if (r.result.isError) return { error: t };
    try { return JSON.parse(t); } catch { return t; }
  }, [++n, name, args]);
  await p.evaluate(() => window.planmarkMCP.handle(JSON.stringify({ jsonrpc: '2.0', id: 0, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'claude-ai', version: '1' } } }), '1'));

  const tools = await p.evaluate(async () => JSON.parse(await window.planmarkMCP.handle('{"jsonrpc":"2.0","id":99,"method":"tools/list"}', '1')).result.tools.map((t) => t.name));
  for (const t of ['list_ai_review', 'compare_pages', 'list_comments', 'list_sheets', 'open_sheet', 'rotate_pages', 'insert_blank_pages', 'delete_pages']) check(tools.includes(t), `tool ${t} listed`);

  // A count the AI is sure of, and a length it isn't.
  const made = await call('create_markups', { markups: [
    { type: 'count', page: 1, points: [[200, 300], [260, 300]], subject: 'Fire hydrant', confidence: 95 },
    { type: 'measure', page: 1, points: [[100, 100], [300, 100]], subject: 'Curb', confidence: 40, reason: 'line under text' },
  ] });
  check(made.created?.length === 3, 'three markups made (two count markers and a length)', JSON.stringify(made).slice(0, 200));
  check(made.created.every((m) => m.unsure?.waiting_for_review && m.added_by_ai?.app === 'Claude'), 'every one held for review, by Claude');
  check(/waiting for the user's review/.test(made.note || ''), 'the AI is told they wait');
  const ids = made.created.map((m) => m.id);
  const tot = await call('get_totals');
  check(!tot.totals.some((t) => t.subject === 'Fire hydrant'), 'held markups aren\'t in the totals');

  // The AI can't approve its own by raising its confidence.
  const up = await call('update_markups', { changes: [{ id: ids[2], confidence: 99 }] });
  check(up.updated?.[0]?.unsure?.waiting_for_review, 'still waiting after the AI says 99%');

  // The chip.
  await p.waitForTimeout(200);
  const chip = await p.locator('#aiChip').textContent();
  check(await p.locator('#aiChip').isVisible() && /3 AI markups to review/.test(chip), 'the AI chip counts them', chip);

  // Review AI Markups: approve the two count markers, reject the length.
  await p.click('#aiChip');
  await p.waitForTimeout(300);
  check(await p.locator('#aiRevDlg').isVisible(), 'the chip opens Review AI Markups');
  check(await p.locator('#arBody tr[data-i]').count() === 3, 'three rows waiting');
  const txt = await p.locator('#arBody').textContent();
  check(/line under text/.test(txt) && /Claude/.test(txt) && /99%/.test(txt), 'with the reason, the app and how sure', txt.slice(0, 200));
  if (SHOT) await p.locator('#aiRevDlg').screenshot({ path: `${SHOT}/review-window.png` });
  const rows = p.locator('#arBody tr[data-i]');
  for (let i = 0; i < 3; i++) if (/Count/.test(await rows.nth(i).textContent())) await rows.nth(i).locator('input[data-pick]').check();
  check((await p.locator('#arApprove').textContent()) === 'Approve 2', 'Approve 2');
  await p.click('#arApprove');
  await p.waitForTimeout(300);
  check(await p.locator('#arBody tr[data-i]').count() === 1, 'one left waiting');
  await p.locator('#arBody tr[data-i] input[data-pick]').check();
  dialogs = [];
  await p.click('#arReject');
  await p.waitForTimeout(300);
  check(dialogs.some((d) => /Reject this AI markup/.test(d)), 'reject asks first');
  check(await p.locator('#arBody tr[data-i]').count() === 0, 'nothing waiting');
  await p.selectOption('#arShow', 'ok');
  await p.waitForTimeout(200);
  const okTxt = await p.locator('#arBody').textContent();
  check(await p.locator('#arBody tr[data-i]').count() === 2 && /Jane Smith/.test(okTxt), 'Approved: two, by Jane Smith', okTxt.slice(0, 120));
  if (SHOT) await p.locator('#aiRevDlg').screenshot({ path: `${SHOT}/review-approved.png` });
  await p.click('#aiRevDlg button[value=cancel]');
  const rev = await call('list_ai_review', { approved: true });
  check(rev.approved === 2 && rev.markups.every((m) => m.added_by_ai.approved_by === 'Jane Smith' && m.added_by_ai.approved_at), 'approval recorded with who and when');
  const tot2 = await call('get_totals');
  check(tot2.totals.find((t) => t.subject === 'Fire hydrant')?.quantity === 2, 'approved ones count', JSON.stringify(tot2.totals));
  check(!(await call('list_markups')).markups.some((m) => m.id === ids[2]), 'the rejected one is gone');

  // Deleting a markup the user approved asks; saying no keeps it.
  answer = false; dialogs = [];
  const del = await call('delete_markups', { ids: [ids[0]] });
  check(del.error && dialogs.some((d) => /wants to delete/.test(d)), 'deleting an approved markup asks the user', del.error);
  answer = true;

  // Saved in the PDF: the approval survives a save and reopen (exportPdf through Save As isn't
  // reachable here; the module test in run.js checks the round trip).

  // A change to an approved markup takes its approval away and holds it again (approval kept in history).
  const moved = await call('update_markups', { changes: [{ id: ids[0], move: [5, 0] }] });
  const m0 = moved.updated?.[0];
  check(m0?.unsure?.waiting_for_review && !m0.added_by_ai.approved_by && m0.added_by_ai.changed_by === 'Claude', 'changing an approved markup sends it back for review', JSON.stringify(m0?.added_by_ai));
  check((await call('get_totals')).totals.find((t) => t.subject === 'Fire hydrant')?.quantity === 1, 'and out of the totals again');
  const ch = await call('update_markups', { changes: [{ id: ids[1], move: [5, 0], confidence: 97, reason: 'moved onto the symbol' }] });
  check(ch.updated?.[0]?.unsure?.confidence === 97 && ch.updated[0].unsure.reason === 'moved onto the symbol', 'a changed markup waits with its confidence and reason', JSON.stringify(ch.updated?.[0]?.unsure));
  // A sure markup's reason is kept when it's held.
  const r95 = await call('create_markups', { markups: [{ type: 'count', page: 1, points: [[400, 300]], subject: 'Valve', confidence: 95, reason: 'tag reads GV' }] });
  check(r95.created?.[0]?.unsure?.reason === 'tag reads GV', 'a held markup keeps its reason above the cutoff', JSON.stringify(r95.created?.[0]?.unsure));
  // Another AI app can't delete Claude's waiting markup without asking.
  await p.evaluate(() => window.planmarkMCP.handle(JSON.stringify({ jsonrpc: '2.0', id: 50, method: 'initialize', params: { protocolVersion: '2025-06-18', clientInfo: { name: 'cursor' } } }), '1'));
  answer = false; dialogs = [];
  const del2 = await call('delete_markups', { ids: [r95.created[0].id] });
  check(del2.error && dialogs.length === 1, 'another app deleting Claude\'s markup asks', del2.error);
  answer = true;
  await p.evaluate(() => window.planmarkMCP.handle(JSON.stringify({ jsonrpc: '2.0', id: 51, method: 'initialize', params: { protocolVersion: '2025-06-18', clientInfo: { name: 'claude-ai' } } }), '1'));
  answer = false; dialogs = [];
  const del3n = await call('delete_markups', { ids: [r95.created[0].id] });
  check(del3n.error && dialogs.length === 1 && (await call('list_markups')).markups.some((m) => m.id === r95.created[0].id), 'with two AI apps connected, even Claude\'s own markup asks, and No keeps it');
  answer = true; dialogs = [];
  const del3 = await call('delete_markups', { ids: [r95.created[0].id] });
  check(del3.deleted === 1 && dialogs.length === 1, 'and Yes deletes it');
  const two = await call('create_markups', { markups: [{ type: 'count', page: 1, points: [[480, 300]], subject: 'Valve' }] });
  check(two.created?.[0]?.added_by_ai?.app === 'AI app', 'with two AI apps connected, new markups say "AI app", not a guess', JSON.stringify(two.created?.[0]?.added_by_ai));
  // With the hold off, a sure AI markup goes in, and deleting it asks.
  await p.evaluate(() => localStorage.setItem('planmark.aiReview', 'false'));
  const live = await call('create_markups', { markups: [{ type: 'count', page: 1, points: [[450, 300]], subject: 'Valve', confidence: 95 }] });
  check(!live.created?.[0]?.unsure && live.created?.[0]?.added_by_ai?.app === 'AI app', 'hold off: a sure markup goes straight in, still marked as an AI markup', JSON.stringify(live.created?.[0]));
  answer = false; dialogs = [];
  const del4 = await call('delete_markups', { ids: [live.created[0].id] });
  check(del4.error && dialogs.length === 1, 'deleting an AI markup that counts asks');
  answer = true;
  await p.evaluate(() => localStorage.setItem('planmark.aiReview', 'true'));


  await call('create_markups', { markups: [{ type: 'text', page: 1, rect: [400, 400, 520, 440], text: 'Confirm curb ramp type at NE corner' }] });
  const cm = await call('list_comments');
  check(cm.comments?.some((c) => /curb ramp/.test(c.text || '')), 'list_comments has the note', JSON.stringify(cm).slice(0, 160));

  // Pages: add two blank pages, turn one, delete them (asked).
  const before = (await call('get_document')).pages.length;
  const ins = await call('insert_blank_pages', { count: 2 });
  check(ins.pages === before + 2, 'two pages added', JSON.stringify(ins));
  const rot = await call('rotate_pages', { pages: [before + 1], degrees: 90 });
  check(rot.rotation?.[0] === 90, 'turned 90°', JSON.stringify(rot));
  dialogs = [];
  const dp = await call('delete_pages', { pages: [before + 1, before + 2] });
  check(dp.pages === before && dialogs.some((d) => /Delete 2 pages/.test(d)), 'deleted, after asking', JSON.stringify(dp));

  // Compare two revisions: the same little sheet with one note changed (8" → 12").
  const fs = require('fs');
  const os = require('os');
  const { PDFDocument, StandardFonts } = await import(path.join(__dirname, '..', 'vendor', 'pdf-lib.esm.min.js'));
  const sheet = async (size) => {
    const d = await PDFDocument.create(); const f = await d.embedFont(StandardFonts.Helvetica);
    const pg = d.addPage([792, 612]);
    pg.drawText('C-101 UTILITY PLAN', { x: 40, y: 560, size: 18, font: f });
    pg.drawLine({ start: { x: 100, y: 300 }, end: { x: 600, y: 300 }, thickness: 2 });
    pg.drawText(`${size}" WATER MAIN`, { x: 300, y: 310, size: 12, font: f });
    return d.save();
  };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pm-ai-'));
  fs.writeFileSync(path.join(dir, 'C-101 rev A.pdf'), await sheet(8));
  fs.writeFileSync(path.join(dir, 'C-101 rev B.pdf'), await sheet(12));
  await p.setInputFiles('#fileInput', path.join(dir, 'C-101 rev A.pdf'));
  await p.waitForTimeout(2000);
  await p.setInputFiles('#fileInput', path.join(dir, 'C-101 rev B.pdf'));
  await p.waitForTimeout(2000);
  const docs = (await call('list_documents')).documents;
  const revA = docs.find((d) => /rev A/.test(d.name)); const revB = docs.find((d) => /rev B/.test(d.name));
  check(revA && revB, 'both revisions open', JSON.stringify(docs.map((d) => d.name)));
  const cmp = await call('compare_pages', { document: revB.id, page: 1, other_document: revA.id, clouds: true });
  check(!cmp.error && cmp.changes === 1, 'compare_pages finds the one change', JSON.stringify(cmp).slice(0, 300));
  const c1 = cmp.list?.[0] || {};
  check(/12" WATER MAIN/.test(c1.text_now || '') && /8" WATER MAIN/.test(c1.text_before || ''), 'with the words now and before', JSON.stringify(c1));
  check(c1.box && c1.box[1] > 290 && c1.box[3] < 340, 'in the right place', JSON.stringify(c1.box));
  check(cmp.clouds?.length === 1 && !cmp.warning, 'clouded, no misalignment warning');
  const same = await call('compare_pages', { document: revB.id, page: 1, other_document: revB.id });
  check(/same document/.test(same.error || ''), 'comparing a document with itself is refused');
  if (SHOT) await p.screenshot({ path: `${SHOT}/compare-cloud.png` });
  check((await call('list_sheets')).error, 'list_sheets says when no set is open');

  // Settings › AI apps.
  await p.evaluate(() => { document.querySelector('#prefsOpen').click(); });
  await p.waitForTimeout(400);
  await p.evaluate(() => document.querySelector('#pfNav [data-p="ai"]').click());
  await p.waitForTimeout(200);
  check(await p.locator('#aiReviewChk').isChecked(), 'Hold AI markups for my review is on');
  if (SHOT) await p.locator('#prefsDlg').screenshot({ path: `${SHOT}/settings-ai.png` });
  await b.close();
  console.log(failed ? `${failed} failed` : 'all passed');
  process.exit(failed ? 1 : 0);
})();
