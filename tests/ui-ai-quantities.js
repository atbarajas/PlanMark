// Approval covers the quantity, not just the markup: what an AI app changes AROUND an approved
// measurement (the page scale, a viewport over it, turning a profile sheet) must not change its
// approved quantity unseen; AI removals of the user's or approved markups by other routes (count
// remove_points, combining shapes) ask first; changes to the bid schedule ask first; a lowered
// confidence can't park and restore an approved quantity; the Approved list shows what was approved.
// Each check also looks at the pay estimate's numbers.
// Run with `python3 serve.py` going, then: node tests/ui-ai-quantities.js. Exits 1 on a failure.
const { chromium } = require('playwright');
const path = require('path');
const fs = require('fs');
const os = require('os');

const URL = 'http://127.0.0.1:8765/index.html';
let failed = 0;
const check = (ok, name, info) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${info ? ` (${info})` : ''}`); if (!ok) failed++; };

(async () => {
  const { PDFDocument, PDFName, PDFString } = await import(path.join(__dirname, '..', 'vendor', 'pdf-lib.esm.min.js'));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pm-qty-'));
  // Page 1: plain. Page 2: a profile, H 1" = 20', V 1" = 40' (a whole-page viewport with X and Y).
  {
    const d = await PDFDocument.create();
    d.addPage([792, 612]);
    const pg = d.addPage([792, 612]);
    const ctx = d.context;
    const fmt = (c) => ctx.obj({ Type: 'NumberFormat', U: PDFString.of('ft'), C: c, D: 100 });
    const measure = ctx.obj({ Type: 'Measure', Subtype: 'RL', R: PDFString.of('1 in = 20 ft'), X: [fmt(20 / 72)], Y: [fmt(40 / 72)], D: [fmt(1)], A: [fmt(1)] });
    pg.node.set(PDFName.of('VP'), ctx.obj([ctx.obj({ Type: 'Viewport', BBox: [0, 0, 792, 612], Name: PDFString.of('Profile'), Measure: measure })]));
    fs.writeFileSync(path.join(dir, 'Quantities.pdf'), await d.save());
  }

  const b = await chromium.launch();
  const p = await b.newPage({ viewport: { width: 1500, height: 950 } });
  p.on('pageerror', (e) => { console.log('page error:', e.message); failed++; });
  const dialogs = []; let answer = true;
  p.on('dialog', async (d) => { dialogs.push(d.message()); if (answer) await d.accept(); else await d.dismiss(); });
  await p.addInitScript(() => {
    localStorage.setItem('planmark.styleBar', JSON.stringify('top'));
    localStorage.setItem('planmark.authorName', JSON.stringify('Jane Smith'));
  });
  await p.goto(URL);
  await p.setInputFiles('#fileInput', path.join(dir, 'Quantities.pdf'));
  await p.waitForTimeout(2500);
  const later = p.locator('button[value=later]');
  if (await later.isVisible()) { await later.click(); await p.waitForTimeout(300); }

  let n = 0;
  const call = (name, args = {}) => p.evaluate(async ([id, name, args]) => {
    const r = JSON.parse(await window.planmarkMCP.handle(JSON.stringify({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } }), '1'));
    const t = r.result.content.find((c) => c.type === 'text').text;
    if (r.result.isError) return { error: t };
    try { return JSON.parse(t); } catch { return t; }
  }, [++n, name, args]);
  await p.evaluate(() => window.planmarkMCP.handle(JSON.stringify({ jsonrpc: '2.0', id: 0, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'claude-ai', version: '1' } } }), '1'));
  const markup = async (id) => (await call('list_markups', {})).markups.find((m) => m.id === id);
  const waitingIds = async () => (await call('list_ai_review', {})).markups?.map((m) => m.id) || [];
  const estimate = async () => (await call('get_pay_estimate', { period: '2026-12' })).items.find((i) => i.no === '1') || {};
  const approveAll = async () => {
    await p.evaluate(() => document.querySelector('#aiChip').click());
    await p.waitForTimeout(300);
    if (await p.locator('#arShow').inputValue() !== 'wait') { await p.selectOption('#arShow', 'wait'); await p.waitForTimeout(200); }
    for (const c of await p.locator('#arBody input[data-pick]').all()) await c.check();
    await p.click('#arApprove');
    await p.waitForTimeout(300);
    await p.evaluate(() => document.querySelector('#aiRevDlg').close());
  };

  // A bid item (new: no question), a page scale, a 5" curb on it and two valves; approved.
  dialogs.length = 0;
  check(!(await call('set_pay_items', { items: [{ no: '1', desc: 'Curb', unit: 'LF', price: 50 }] })).error && !dialogs.length, 'a new bid item is added without asking');
  await call('set_scale', { page: 1, scale: '1" = 20\'' });
  const made = await call('create_markups', { markups: [
    { type: 'measure', page: 1, points: [[100, 300], [460, 300]], subject: 'Curb', pay_item: '1' },
    { type: 'count', page: 1, points: [[200, 200], [600, 200]], subject: 'Valve', name: 'Valve' },
  ] });
  const curb = made.created.find((m) => m.type === 'measure').id;
  const valves = made.created.filter((m) => m.type === 'count').map((m) => m.id);
  await approveAll();
  check((await waitingIds()).length === 0, 'all approved');
  let e = await estimate();
  check(e.takeoff_qty === 100 && e.takeoff_amount === 5000, 'approved: 100 LF, $5,000', JSON.stringify(e));

  // H-01: the AI doubles the page scale: the curb waits again, out of the estimate; valves stay.
  await call('set_scale', { page: 1, scale: '1" = 40\'' });
  let w = await waitingIds();
  check(w.includes(curb) && !valves.some((v) => w.includes(v)), 'a new page scale holds the curb (200 LF) for review, not the valves', JSON.stringify(w));
  e = await estimate();
  check(e.takeoff_qty === 0, 'and the estimate leaves it out', JSON.stringify(e));
  // Undo puts the scale and the approval back together.
  await p.keyboard.press('Control+z');
  await p.waitForTimeout(300);
  e = await estimate();
  check((await waitingIds()).length === 0 && e.takeoff_qty === 100, 'undo: 100 LF, approved again', JSON.stringify(e));
  await p.keyboard.press('Control+Shift+z');
  await p.waitForTimeout(300);
  await approveAll();
  e = await estimate();
  check(e.takeoff_qty === 200 && e.takeoff_amount === 10000, 'approved again at 200 LF: $10,000', JSON.stringify(e));

  // H-01: a viewport over it at another scale.
  await call('set_scale', { page: 1, scale: '1" = 10\'', rect: [80, 280, 480, 320], name: 'Detail' });
  w = await waitingIds();
  check(w.includes(curb) && w.length === 1, 'a viewport over it holds it again', JSON.stringify(w));
  check((await markup(curb)).measurement.value === 50, 'at 50 LF');
  await approveAll();

  // M-02: the Approved list shows the quantity approved.
  await p.evaluate(() => document.querySelector('#aiChip').click());
  await p.waitForTimeout(300);
  await p.selectOption('#arShow', 'ok');
  await p.waitForTimeout(200);
  const okRow = await p.locator('#arBody tr[data-i]', { hasText: 'Curb' }).textContent();
  check(/50/.test(okRow) && !/now/.test(okRow), 'Approved list: the approved quantity', okRow);
  await p.evaluate(() => document.querySelector('#aiRevDlg').close());

  // M-01: the AI lowers its confidence in an approved markup, then raises it: it stays held.
  await call('update_markups', { changes: [{ id: curb, confidence: 20 }] });
  e = await estimate();
  check((await waitingIds()).includes(curb) && e.takeoff_qty === 0, 'a lowered confidence holds it for review', JSON.stringify(e));
  const m1 = await markup(curb);
  check(!m1.added_by_ai?.approved_by, 'and it isn\'t approved and waiting at once', JSON.stringify(m1.added_by_ai));
  await call('update_markups', { changes: [{ id: curb, confidence: 99 }] });
  check((await waitingIds()).includes(curb) && (await estimate()).takeoff_qty === 0, 'raising it again doesn\'t put it back in the totals');
  await approveAll();

  // H-03: remove_points on a held marker near an approved one asks; No leaves both.
  const extra = (await call('create_markups', { markups: [{ type: 'count', page: 1, points: [[700, 500]], subject: 'Valve', name: 'Valve' }] })).created[0].id;
  answer = false; dialogs.length = 0;
  let r = await call('update_markups', { changes: [{ id: extra, remove_points: [[200, 200]] }] });
  const ids = (await call('list_markups', {})).markups.map((m) => m.id);
  check(r.error && dialogs.some((d) => /remove a markup/.test(d)) && valves.every((v) => ids.includes(v)) && ids.includes(extra), 'removing an approved count marker asks; No changes nothing', r.error || JSON.stringify(r));
  answer = true;
  r = await call('update_markups', { changes: [{ id: extra, remove_points: [[200, 200]] }] });
  check(r.removed_count_markers?.[0] === valves[0], 'Yes removes it', JSON.stringify(r).slice(0, 200));
  // and its own held marker goes without asking
  dialogs.length = 0;
  r = await call('update_markups', { changes: [{ id: extra, remove_points: [[700, 500]] }] });
  check(r.removed_count_markers?.[0] === extra && !dialogs.length, 'its own held marker goes without asking');

  // remove_points in one request goes by the earlier changes in it (a move, new points)
  const [X, Y] = (await call('create_markups', { markups: [{ type: 'count', page: 1, points: [[100, 100], [250, 100]], subject: 'Hydrant', name: 'Hydrant' }] })).created.map((m) => m.id);
  dialogs.length = 0;
  r = await call('update_markups', { changes: [{ id: X, move: [200, 0] }, { id: Y, remove_points: [[310, 100]] }] });
  check(r.removed_count_markers?.[0] === X && !dialogs.length, 'a marker moved earlier in the request is the one nearest', JSON.stringify(r.removed_count_markers));
  r = await call('update_markups', { changes: [{ id: Y, add_points: [[500, 500]] }, { id: Y, remove_points: [[505, 500]] }] });
  const yLeft = (await call('list_markups', {})).markups.filter((m) => m.name === 'Hydrant');
  check(r.removed_count_markers?.length === 1 && r.removed_count_markers[0] !== Y && yLeft.length === 1 && yLeft[0].id === Y, 'a point added earlier in the request is the one removed', JSON.stringify(r).slice(0, 300));
  await call('delete_markups', { ids: [Y] });

  // H-03: merging two approved areas asks; No keeps both.
  const areas = (await call('create_markups', { markups: [
    { type: 'area', page: 1, points: [[100, 400], [200, 400], [200, 500], [100, 500]], subject: 'Paving' },
    { type: 'area', page: 1, points: [[180, 400], [280, 400], [280, 500], [180, 500]], subject: 'Paving' },
  ] })).created.map((m) => m.id);
  await approveAll();
  answer = false; dialogs.length = 0;
  r = await call('combine_markups', { ids: areas, op: 'merge' });
  const ids2 = (await call('list_markups', {})).markups.map((m) => m.id);
  check(r.error && dialogs.some((d) => /replace/.test(d)) && areas.every((a) => ids2.includes(a)) && ids2.length === ids.length /* since ids: valve and extra removed (-2), two areas (+2), hydrants net 0 */, 'merging approved areas asks; No keeps them', r.error || JSON.stringify(r));
  answer = true;

  // H-04: changing an established price asks, showing old and new; No leaves it.
  answer = false; dialogs.length = 0;
  r = await call('set_pay_items', { items: [{ no: '1', price: 100 }] });
  check(r.error && dialogs.some((d) => /Item 1: price \$50 → \$100 \(1 markup linked\)/.test(d)), 'a new price asks, with old and new', dialogs.join(' | '));
  check((await estimate()).price === 50, 'No: still $50');
  answer = true;
  r = await call('set_pay_items', { items: [{ no: '1', price: 100 }] });
  check(!r.error && (await estimate()).price === 100, 'Yes: $100');
  dialogs.length = 0;
  await call('set_pay_items', { items: [{ no: '1', price: 100 }, { no: '2', desc: 'Gutter', unit: 'LF', price: 30 }] });
  check(!dialogs.length, 'the same price again, and a new item: no question');
  answer = false; dialogs.length = 0;
  r = await call('set_pay_items', { remove: ['1'] });
  check(r.error && dialogs.some((d) => /Item 1 removed \(1 markup linked\)/.test(d)) && (await call('list_pay_items', {})).items?.some((i) => i.no === '1'), 'removing an item asks; No keeps it', dialogs.join(' | '));
  answer = true;

  // H-02: turning the profile sheet keeps its H and V scales with the drawing.
  const prof = (await call('create_markups', { markups: [{ type: 'measure', page: 2, points: [[100, 300], [460, 300]], subject: 'Main' }] })).created[0].id;
  check((await markup(prof)).measurement.value === 100, 'on the profile: 100 LF across (H 1" = 20\')', JSON.stringify((await markup(prof)).measurement));
  await approveAll();
  await call('rotate_pages', { pages: [2], degrees: 90 });
  await p.waitForTimeout(500);
  const after = await markup(prof);
  check(after.measurement.value === 100 && !(await waitingIds()).includes(prof), 'turned a quarter: still 100 LF, still approved', JSON.stringify(after.measurement));
  await call('rotate_pages', { pages: [1], degrees: 90 });
  await p.waitForTimeout(500);
  check((await waitingIds()).length === 0, 'turning a plain page keeps every approval');

  await b.close();
  fs.rmSync(dir, { recursive: true, force: true });
  console.log(failed ? `${failed} failed` : 'all passed');
  process.exit(failed ? 1 : 0);
})();
