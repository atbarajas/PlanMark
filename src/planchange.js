// Plan changes: what a new revision does to the quantities, priced for a change order.
//
// When a new sheet goes in (Slip Sheet, or a set's Add drawings), the old sheet's quantities are kept
// as they were: "before" never moves afterwards, whatever is changed or deleted. "After" is what's
// measured on the new sheet, live until the change is approved (or a still newer sheet takes its
// place); then it's kept too. Main.js measures (planRows) and shows; this works out and makes the PDF.
//
// Saved in the PDF (/PMPlanChanges) or in the drawing set (planChanges):
//   { v: 1, limit: percent or null, list: [change] }
//   change: { id, no, at, how: 'slip' | 'set' | 'old' | 'now', title, reason, ok: 'YYYY-MM-DD' or null,
//     sheets: [{ id, name, from, to, page, old (pages; null: gone) } or { id, name, from, to, sheet, ver, oldVer }],
//     before: [row], after: null or { at, why: 'ok' | 'rev' | 'gone', rows: [row] }, prices: the pay items when approved,
//     work: { key: { desc, unit (est and price are per this), est, price, skip } } (new work measured, no bid item), extra: [{ id, desc, unit, qty, est, price }] }
//   row (a markup): { id (two PDFs of a set can have the same one: s and id together tell it), s: its sheet's id, no: pay item or '', name, k: 'len' | 'area' | 'vol' | 'count' | '',
//     v, u: measured value and unit (pay: 1: v was typed, u is its pay item's unit then), to: its copy on the new
//     sheet, rd: 1 when its name was redacted, in: month installed, x: why it isn't counted, d: 1 at a doubtful scale, g: its shape }
// Anything in it this version doesn't know is kept as it is. It's never changed in place (Undo keeps it).
import { PDFDocument, StandardFonts, rgb } from '../vendor/pdf-lib.esm.min.js';
import { sanitizeText } from './fonts.js';
import { toPayUnit, betweenPayUnits } from './units.js';
import { money, qtyText } from './estimate.js';
import { wrap } from './summary.js';

export const emptyPlan = () => ({ v: 1, limit: null, list: [] });
// What a file holds, checked: null when there's none, undefined when it isn't as this version knows it
// (damaged, or from a later version): then it's left in the file as it is, and nothing is added to it.
export function cleanPlan(p) {
  if (p == null) return null;
  const obj = (x) => !!x && typeof x === 'object' && !Array.isArray(x);
  const rows = (r) => Array.isArray(r) && r.every(obj);
  const good = (c) => obj(c) && typeof c.id === 'string' && rows(c.sheets) && rows(c.before) && (c.after == null || (obj(c.after) && rows(c.after.rows)))
    && (c.work == null || obj(c.work)) && (c.extra == null || rows(c.extra)) && (c.prices == null || rows(c.prices));
  if (!obj(p) || (p.v ?? 1) !== 1 || !Array.isArray(p.list) || !p.list.every(good)) return undefined;
  return { ...p, limit: Number.isFinite(p.limit) ? p.limit : null, list: p.list.map((c) => ({ ...c, after: c.after || null, work: c.work || {}, extra: c.extra || [] })) };
}
// As it's written in a PDF: with the page count, and a few of the markups on each sheet's pages, so that
// pages another app (or an older PlanMark) moved are found again. followPages takes them off.
export function withPages(plan, items, pageCount) {
  const on = (page) => (Number.isInteger(page) ? items.filter((it) => it.page === page).slice(0, 40).map((it) => it.id) : []);
  return { ...plan, pages: pageCount, list: plan.list.map((c) => ({ ...c, sheets: c.sheets.map((x) => ({ ...x, on: on(x.page), onOld: on(x.old) })) })) };
}
// A page that's still where it was is left there. Else the one with the markups it had is it; when none
// of them are left and pages came or went, nobody knows which it is now: null, never a guess.
export function followPages(plan, items, pageCount) {
  if (!plan) return plan;
  const at = new Map(); // a markup's id -> its pages (a page copied in another app has the same markups twice)
  for (const it of items) { if (!at.has(it.id)) at.set(it.id, new Set()); at.get(it.id).add(it.page); }
  const { pages, ...rest } = plan;
  const find = (page, on, more) => {
    if (!Number.isInteger(page)) return page;
    const places = (ids) => { const n = new Map(); for (const id of ids) for (const pg of at.get(id) || []) n.set(pg, (n.get(pg) || 0) + 1); return n; };
    const top = (n) => [...n].sort((a, b) => b[1] - a[1])[0][0];
    const was = places(on || []);
    if (was.has(page)) return page;
    if (was.size) return top(was);
    const n = places(more);
    if (n.has(page)) return page;
    if (n.size && pages !== pageCount) return top(n);
    return page < pageCount && (pages === undefined || pages === pageCount) ? page : null;
  };
  return {
    ...rest, list: plan.list.map((c) => ({
      ...c, sheets: c.sheets.map(({ on, onOld, ...x }) => {
        const mine = c.before.filter((r) => r.s === x.id);
        return { ...x, page: find(x.page, on, mine.map((r) => r.to ?? (c.how === 'now' ? r.id : null))), old: find(x.old, onOld, mine.map((r) => r.id)) };
      }),
    })),
  };
}
export const nextPlanNo = (plan) => Math.max(0, ...(plan?.list || []).map((c) => Number(c.no) || 0)) + 1;
// The plan with one change put in place of itself (or added), or taken out.
export const withChange = (plan, c) => {
  const p = plan || emptyPlan();
  return { ...p, list: p.list.some((x) => x.id === c.id) ? p.list.map((x) => (x.id === c.id ? c : x)) : [...p.list, c] };
};
export const withoutChange = (plan, id) => ({ ...plan, list: plan.list.filter((x) => x.id !== id) });

const key = (no) => String(no ?? '').trim().toUpperCase(); // ("12a" is item 12A, as in the pay estimate)
const cents = (n) => Math.round((n + Number.EPSILON) * 100) / 100;
const r2 = (n) => { const v = Math.round(n * 100) / 100; return Object.is(v, -0) ? 0 : v; };
const isNum = (v) => v !== '' && v != null && Number.isFinite(Number(v));
const METRIC = /^(m|cm|mm|m²|cm²|mm²|m³|hectares)$/;
const workUnit = (r) => ({ len: METRIC.test(r.u) ? 'M' : 'LF', area: METRIC.test(r.u) ? 'M2' : 'SF', vol: METRIC.test(r.u) ? 'M3' : 'CY', count: 'EA' })[r.k] || '';
// Work with no bid item goes by its kind and name (on an item that isn't in the list: by that too).
const workName = (r) => (key(r.no) ? `Item ${r.no} (not in Pay Items): ${r.name}` : r.name);
// Not by its unit: a scale changed from feet to meters is still the same work, at the same price.
export const workKey = (r) => `${r.k}|${workName(r)}`;
const qtyIn = (r, unit) => (r.x ? null : r.pay ? betweenPayUnits(r.v, r.u, unit) : toPayUnit(r.v, r.u, unit)); // null: can't be counted there

// Pairs the old sheets' rows with the new ones': [[before or null, after or null]]. By the copy each was
// given on its own sheet, then one moved to another sheet, then (sheets matched later on) by the same item,
// name and quantity, then one left of a kind. Every row is in it once, whatever ids they have: a PDF copied
// with its markups has the same ids as the one it was copied from, and both can be in a set.
export function pairRows(before, after) {
  const left = new Set(after);
  const out = [];
  let open = before;
  const like = (r) => `${r.s}|${key(r.no)}|${r.k}|${r.name}`;
  const close = (a, b) => a.u === b.u && Math.abs(a.v - b.v) <= 0.005 * Math.max(Math.abs(a.v), Math.abs(b.v));
  const pass = (find) => {
    const rest = [];
    for (const b of open) {
      const a = find(b);
      if (a) { left.delete(a); out.push([b, a]); } else rest.push(b);
    }
    open = rest;
  };
  const ids = new Map();
  for (const a of after) { if (!ids.has(a.id)) ids.set(a.id, []); ids.get(a.id).push(a); }
  const copyOf = (b, ok) => (ids.get(b.to ?? b.id) || []).find((a) => left.has(a) && ok(a));
  pass((b) => copyOf(b, (a) => a.s === b.s));
  pass((b) => copyOf(b, (a) => a.k === b.k && a.name === b.name));
  const alike = (ok) => (b) => [...left].find((x) => like(x) === like(b) && ok(b, x));
  pass(alike(close));
  const n = (rows) => rows.reduce((m, r) => m.set(like(r), (m.get(like(r)) || 0) + 1), new Map());
  const nb = n(open); const na = n([...left]);
  pass(alike((b) => nb.get(like(b)) === 1 && na.get(like(b)) === 1));
  return [...out, ...open.map((b) => [b, null]), ...[...left].map((a) => [null, a])];
}
// A markup put on a pay item only after the new sheet went in: its old one counts there too (it was the
// same work, not on an item yet). One that had an item keeps it: moved to another, that's a change.
const adopted = (pairs) => pairs.map(([b, a]) => {
  if (!b || !a) return [b, a];
  if (!b.rd !== !a.rd) { if (b.rd) b = { ...b, name: a.name }; else a = { ...a, name: b.name }; } // (redacted on one of its two sheets only: still the same work)
  return !key(b.no) && key(a.no) ? [{ ...b, no: a.no, ...(b.k ? {} : { v: a.v, u: a.u, pay: a.pay, x: a.x }) }, a] : [b, a];
});

// What one change does to each pay item and to work with no bid item.
function sums(change, rows, list) {
  const pairs = adopted(pairRows(change.before, rows));
  const items = new Map(list.map((p) => [key(p.no), { item: p, before: 0, after: 0, installed: 0, n: 0, off: 0 }]));
  const work = new Map();
  const skipped = { unsure: 0, noscale: 0, noqty: 0, unit: 0 };
  // Work with no bid item is added up in one unit: the one its price was typed for, else the one it was
  // measured in before the change (that never moves), else after.
  const units = new Map();
  for (const i of [0, 1]) for (const p of pairs) { const r = p[i]; if (r && !r.x && r.k && !units.has(workKey(r))) units.set(workKey(r), change.work?.[workKey(r)]?.unit || workUnit(r)); }
  const unitOf = (r) => units.get(workKey(r)) || workUnit(r);
  const add = (r, side) => {
    if (r.x) { skipped[r.x] = (skipped[r.x] || 0) + 1; return; }
    const e = key(r.no) ? items.get(key(r.no)) : null;
    if (e) {
      const q = qtyIn(r, e.item.unit);
      if (q == null) { skipped.unit++; e.off++; return; }
      e[side] += q; e.n++;
      if (side === 'before' && r.in) e.installed += q;
      return;
    }
    if (r.pay && !r.k) { skipped.noqty++; return; }
    const unit = unitOf(r);
    if (!unit) { skipped.unit++; return; }
    const q = qtyIn(r, unit);
    if (q == null) { skipped.unit++; return; }
    const k = workKey(r);
    if (!work.has(k)) work.set(k, { key: k, name: workName(r), unit, before: 0, after: 0 });
    work.get(k)[side] += q;
  };
  for (const [b, a] of pairs) { if (b) add(b, 'before'); if (a) add(a, 'after'); }
  return { pairs, items, work, skipped, unitOf };
}

// change: with `rows`, what's on its new sheets (change.after.rows when that's been kept). list: the pay
// items. plan: every change, for the approved ones before this one.
export function planFigures(change, rows, list, plan) {
  const items = change.ok && change.prices ? change.prices : list;
  const S = sums(change, rows, items);
  // Approved changes that count toward the limit: for one not approved, all of them.
  const at = plan.list.findIndex((c) => c.id === change.id);
  const first = (c, i) => !change.ok || c.ok < change.ok || (c.ok === change.ok && i < at);
  const earlier = new Map();
  const mixed = new Map(); // item -> the unit an earlier change was in, when that can't be added up with the item's unit now
  const prior = plan.list.filter((c, i) => c.id !== change.id && c.ok && c.after && first(c, i));
  for (const c of prior) {
    for (const [k, e] of sums(c, c.after.rows, c.prices || list).items) {
      const now = S.items.get(k)?.item;
      const d = r2(e.after) - r2(e.before);
      if (!now || !d) continue;
      const q = betweenPayUnits(d, e.item.unit, now.unit); // (the item's unit can have been changed since)
      if (q == null) mixed.set(k, e.item.unit || 'no unit'); else earlier.set(k, (earlier.get(k) || 0) + q);
    }
  }
  const L = isNum(plan.limit) ? Number(plan.limit) : null;
  const lines = [];
  const same = [];
  for (const [k, e] of S.items) {
    const p = e.item;
    const before = r2(e.before); const after = r2(e.after); const d = r2(after - before);
    if (!d) { if (e.n) same.push({ no: p.no, desc: p.desc || '', unit: p.unit || '', qty: after }); continue; }
    const price = isNum(p.price) ? Number(p.price) : null;
    const bid = isNum(p.qty) ? Number(p.qty) : null;
    const prev = r2(earlier.get(k) || 0);
    const total = bid == null || mixed.has(k) ? null : r2(bid + prev + d);
    const hi = bid * (1 + L / 100); const lo = bid * (1 - L / 100);
    const past = bid && total != null && L != null ? (total > hi + 1e-6 ? r2(total - hi) : total < lo - 1e-6 ? r2(total - lo) : 0) : 0;
    lines.push({ no: p.no, desc: p.desc || '', unit: p.unit || '', price, before, after, change: d, amount: price == null ? null : cents(d * price),
      bid, earlier: prev, total, pct: bid && total != null ? (total / bid) * 100 : null, mixed: mixed.get(k) || '', past, limit: past > 0 ? hi : past < 0 ? lo : null, over: after + 0.005 < r2(e.installed) ? r2(e.installed) : 0 });
  }
  const work = [];
  for (const w of S.work.values()) {
    const d = r2(r2(w.after) - r2(w.before));
    if (!d) continue;
    const t = change.work?.[w.key] || {};
    const price = isNum(t.price) ? Number(t.price) : null;
    work.push({ key: w.key, desc: t.desc || w.name, unit: w.unit, qty: d, est: isNum(t.est) ? Number(t.est) : null, price, skip: !!t.skip, amount: price == null || t.skip ? null : cents(d * price) });
  }
  for (const x of change.extra || []) {
    const qty = isNum(x.qty) ? Number(x.qty) : null; const price = isNum(x.price) ? Number(x.price) : null;
    work.push({ id: x.id, desc: x.desc || '', unit: x.unit || '', qty, est: isNum(x.est) ? Number(x.est) : null, price, amount: price == null || qty == null ? null : cents(qty * price) });
  }
  const net = cents(lines.reduce((a, l) => a + (l.amount || 0), 0));
  const workNet = cents(work.reduce((a, w) => a + (w.amount || 0), 0));
  const counted = work.filter((w) => !w.skip);
  const noPrice = lines.filter((l) => l.amount == null).length;
  const open = [
    counted.some((w) => w.amount == null) && say(counted.filter((w) => w.amount == null).length, 'kind of work with no agreed price', 'kinds of work with no agreed price'),
    noPrice && say(noPrice, 'pay item with no unit price', 'pay items with no unit price'),
    lines.some((l) => l.mixed && l.bid) && `${say(lines.filter((l) => l.mixed && l.bid).length, 'item', 'items')} that can't be checked against the bid (its unit was changed)`,
    lines.some((l) => l.past) && `${say(lines.filter((l) => l.past).length, 'item', 'items')} past the contract's ${L}% limit`,
  ].filter(Boolean);
  const s = S.skipped;
  const notes = [
    s.noscale && `${say(s.noscale, 'measurement has', 'measurements have')} no scale and ${s.noscale === 1 ? 'isn\'t' : 'aren\'t'} counted.`,
    s.unit && `${say(s.unit, 'markup was', 'markups were')} measured in another unit than ${s.unit === 1 ? 'its' : 'their'} pay item and ${s.unit === 1 ? 'isn\'t' : 'aren\'t'} counted.`,
    s.noqty && `${say(s.noqty, 'markup has', 'markups have')} no quantity typed and ${s.noqty === 1 ? 'isn\'t' : 'aren\'t'} counted.`,
    s.unsure && `${say(s.unsure, 'AI markup was', 'AI markups were')} still waiting for review and ${s.unsure === 1 ? 'isn\'t' : 'aren\'t'} counted.`,
    ...lines.filter((l) => l.mixed && l.bid).map((l) => `Item ${l.no}: an earlier approved change was in ${l.mixed} and the item is in ${l.unit || 'no unit'} now, so its new total can't be worked out here.`),
    ...lines.filter((l) => l.over).map((l) => `Item ${l.no}: ${qtyText(l.over)} ${l.unit} was already installed, more than the new quantity.`),
    ...change.sheets.filter((x) => x.bad).map((x) => `${x.name}: the quantities before the change couldn't be read.`),
  ].filter(Boolean);
  const doubt = S.pairs.filter(([b, a]) => b?.d || a?.d).length;
  return { lines, same, work, net, workNet, total: cents(net + workNet), open, notes, doubt, limit: L, prior: prior.length, pairs: S.pairs, items: S.items, measured: measuredOf(change, S) };
}
const say = (n, one, many) => `${n} ${n === 1 ? one : many}`;

// Each sheet's measurements, before and after: { sheetId: [{ no, name, unit, before, after, change }] }.
// Count markers of one kind are one line. off: { before, after }: true where the measurement is there but
// isn't counted (no scale then, another unit…); the other side of it is still counted, so it's listed.
function measuredOf(change, S) {
  const out = {};
  for (const x of change.sheets) out[x.id] = [];
  const counts = new Map();
  for (const [b, a] of S.pairs) {
    const r = a || b;
    const list = out[r.s];
    if (!list) continue;
    const line = (row) => {
      const e = key(row.no) && S.items.get(key(row.no));
      const unit = e ? e.item.unit : S.unitOf(row);
      // (only what's added up above: not a typed quantity whose pay item is gone, or one with no unit)
      const inSums = e || (unit && !(row.pay && !row.k));
      return { no: row.no, unit, q: inSums ? qtyIn(row, unit) : null };
    };
    // (moved to another pay item: gone from the one, new on the other)
    const parts = b && a && key(b.no) !== key(a.no) ? [[b, null], [null, a]] : [[b, a]];
    for (const [pb, pa] of parts) {
      const ok = (row) => { const l = row && !row.x ? line(row) : null; return l?.q == null ? null : l; };
      const B = ok(pb); const A = ok(pa);
      const one = A || B;
      if (!one) continue;
      const row = { no: one.no || '', key: S.items.has(key(one.no)) ? key(one.no) : workKey(pa || pb), name: r.name, unit: one.unit, before: B ? B.q : null, after: A ? A.q : null, off: { before: !!pb && !B, after: !!pa && !A } };
      if (r.k === 'count') {
        const k = `${r.s}|${key(row.no)}|${r.name}`;
        const was = counts.get(k);
        if (was) { for (const f of ['before', 'after']) { if (row[f] != null) was[f] = (was[f] || 0) + row[f]; if (row.off[f]) was.off[f] = true; } continue; }
        counts.set(k, row);
      }
      list.push(row);
    }
  }
  for (const list of Object.values(out)) {
    for (const r of list) r.change = r2(r2(r.after || 0) - r2(r.before || 0));
    list.sort((p, q) => !p.no - !q.no || String(p.no).localeCompare(String(q.no), undefined, { numeric: true }) || p.name.localeCompare(q.name));
  }
  return out;
}

// A redaction takes what's kept of the markups under it too: their names and shapes, before and after, and
// the name in what their work goes by (workKey), with anything typed over it, also where other takeoffs of
// the same work are left. Quantities and prices stay.
// byPage: page -> [{ rect }]. names: the Subjects still on markups in the PDF (their work keeps its prices
// under its own name too).
export function redactPlan(plan, byPage, names = new Set()) {
  const hit = (r, page) => r.g && (byPage.get(page) || []).some(({ rect: q }) => {
    const xs = r.g.p.map((p) => p[0]); const ys = r.g.p.map((p) => p[1]);
    return Math.min(...xs) <= q[2] && Math.max(...xs) >= q[0] && Math.min(...ys) <= q[3] && Math.max(...ys) >= q[1];
  });
  return {
    ...plan, list: plan.list.map((c) => {
      // (the old sheet's markups sit in the same place on the new one)
      const pages = new Map(c.sheets.map((x) => [x.id, [x.old, x.page].filter(Number.isInteger)]));
      const all = [...c.before, ...(c.after?.rows || [])];
      const gone = new Set(all.filter((r) => pages.get(r.s)?.some((p) => hit(r, p))));
      if (!gone.size) return c;
      // One new name for each name taken out, so that two kinds of work don't become one.
      const used = new Set(all.map((r) => r.name));
      const to = new Map();
      for (const r of gone) if (!r.rd && !to.has(r.name)) { let n = 1; let name = 'Redacted'; while (used.has(name)) name = `Redacted ${++n}`; used.add(name); to.set(r.name, name); }
      const clean = (r) => (gone.has(r) ? (({ g, ...x }) => ({ ...x, name: to.get(r.name) || r.name, rd: 1 }))(r) : r);
      const work = { ...c.work };
      const stay = new Set(all.filter((r) => !gone.has(r)).map(workKey));
      for (const r of gone) {
        const k = workKey(r); const k2 = workKey(clean(r));
        if (!Object.hasOwn(c.work, k)) continue;
        const { desc, ...rest } = c.work[k];
        work[k2] = rest;
        if (k === k2) continue;
        if (stay.has(k) || names.has(r.name)) work[k] = rest; else delete work[k];
      }
      return { ...c, work, before: c.before.map(clean), after: c.after && { ...c.after, rows: c.after.rows.map(clean) } };
    }),
  };
}

export const signedQty = (n) => (n == null ? '' : `${n < 0 ? '-' : n > 0 ? '+' : ''}${qtyText(Math.abs(n))}`);
export const signedMoney = (n) => (n == null ? '' : `${n < 0 ? '-' : n > 0 ? '+' : ''}${money(Math.abs(n))}`);
export const revText = (x) => (x.from || x.to ? `Rev ${x.from || '?'} to Rev ${x.to || '?'}` : '');
export const planName = (c) => `${c.no}${c.title ? `: ${c.title}` : ''}`;
// "Item 13: the bid had 8 EA, so 125% is 10 EA…" (said, not decided: that's the contract's).
export function limitText(l, limit) {
  const pct = l.past > 0 ? 100 + limit : 100 - limit;
  return `The bid had ${qtyText(l.bid)} ${l.unit}, so ${+pct.toFixed(2)}% is ${qtyText(r2(l.limit))} ${l.unit}. ${l.earlier ? `With the earlier approved changes, this` : 'This'} takes the item to ${qtyText(l.total)} ${l.unit}, which is ${qtyText(Math.abs(l.past))} ${l.unit} ${l.past > 0 ? 'over' : 'under'} that.${l.price == null ? '' : ` Part A prices the whole change at the bid price of ${money(l.price)}. ${l.past > 0 && l.past <= l.change ? `The ${qtyText(l.past)} ${l.unit} over (${money(cents(l.past * l.price))} of it) may` : 'The item may'} need an adjusted price under the contract.`}`;
}
export const COLORS = ['#1c7ed6', '#f08c00', '#2f9e44', '#e03131', '#7048e8', '#0c8599', '#c2255c', '#846358']; // the changed items' in the pictures

// ---- the PDF ----

const [W, H, M] = [792, 612, 40];
const hex = (c) => rgb(...[1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16) / 255));
const [INK, SOFT, LINE, BAND, ACC, RED, GRN, AMB] = ['#21292f', '#5b6672', '#ccd3da', '#edf1f6', '#1c61b9', '#c92a2a', '#2b8a3e', '#b35c00'].map(hex);

// fig: planFigures. meta: { job, by, date }. pics: [{ sheet, before, after, overlay }], each picture
// { jpg, w, h } or null. colors: { pay item or work key: '#rrggbb' }.
export async function planChangePdf({ change, fig, meta, pics, colors }) {
  const doc = await PDFDocument.create();
  doc.setTitle(sanitizeText(`Change order backup - ${planName(change)}`));
  doc.setCreator('PlanMark');
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  let pg; let y; let head = null;
  const width = (s, z, b) => (b ? bold : font).widthOfTextAtSize(s, z);
  const fit = (s, z, w, b) => { let v = sanitizeText(String(s ?? '')); if (width(v, z, b) <= w) return v; while (v.length > 1 && width(`${v}...`, z, b) > w) v = v.slice(0, -1); return `${v}...`; };
  const t = (x, yy, s, { z = 9, b = false, col = INK, al = 'l', w = W } = {}) => {
    const v = fit(s, z, w, b);
    pg.drawText(v, { x: al === 'r' ? x - width(v, z, b) : x, y: yy, size: z, font: b ? bold : font, color: col });
  };
  const page = (title, sub) => {
    head = [title, sub];
    pg = doc.addPage([W, H]);
    t(M, H - 52, title, { z: 17, b: true, col: ACC, w: W - 2 * M });
    t(M, H - 68, sub, { col: SOFT, w: W - 2 * M });
    y = H - 96;
  };
  const room = (h) => { if (y - h < 44) { page(head[0].replace(/ \(continued\)$/, '') + ' (continued)', head[1]); return true; } return false; };
  const para = (x, s, w, { z = 9, col = INK, lead = 12.5 } = {}) => { for (const l of wrap(font, s, z, w)) { room(lead); t(x, y, l, { z, col, w: w + 4 }); y -= lead; } };
  const title = (s, col = INK, z = 11) => { room(60); t(M, y, s, { z, b: true, col }); y -= 20; };
  // cols: [name, x, align, width]; a cell is text or { s, col, b }.
  const table = (cols, rows, { rh = 17, x0 = M, x1 = W - M, z = 9 } = {}) => {
    const top = () => {
      pg.drawRectangle({ x: x0, y: y - 5, width: x1 - x0, height: rh, color: BAND });
      for (const [n, x, al, w] of cols) t(x, y, n, { z: z - 0.5, b: true, col: SOFT, al, w });
      y -= rh;
    };
    top();
    for (const r of rows) {
      if (room(rh)) top();
      cols.forEach(([, x, al, w], i) => { const c = r[i]; if (c == null || c === '') return; const o = typeof c === 'object' ? c : { s: c }; t(x, y, o.s, { z, al, w, col: o.col || INK, b: o.b }); });
      pg.drawLine({ start: { x: x0, y: y - 5 }, end: { x: x1, y: y - 5 }, thickness: 0.4, color: LINE });
      y -= rh;
    }
  };
  const sheetsText = change.sheets.map((x) => [x.name, revText(x)].filter(Boolean).join(', ')).join('; ');

  // 1. The cost.
  page('Change order backup', 'What the plan change does to the contract quantities, priced at the contract unit prices');
  for (const [k, v, k2, v2] of [['Plan change', planName(change), 'Sheets', sheetsText], ['Reason', change.reason || '', 'Status', change.ok ? `Approved ${meta.okDate}` : 'Not approved yet'], ['Project', meta.job, 'Prepared', [meta.by, meta.date].filter(Boolean).join(', ')]]) {
    t(M, y, k, { z: 8.5, col: SOFT }); t(M + 70, y, v, { w: 350 }); t(470, y, k2, { z: 8.5, col: SOFT }); t(520, y, v2, { w: W - M - 520 }); y -= 15;
  }
  y -= 12; title('A. Contract items, at bid prices');
  if (fig.lines.length) {
    table([['Item', M + 4, 'l', 32], ['Description', 78, 'l', 178], ['Unit', 262, 'l', 30], ['Before', 345, 'r', 55], ['After', 405, 'r', 55], ['Change', 468, 'r', 58], ['Bid price', 545, 'r', 70], ['Amount', 640, 'r', 90], ['', 655, 'l', 95]],
      fig.lines.map((l) => [l.no, l.desc, l.unit, qtyText(l.before), qtyText(l.after), { s: signedQty(l.change), col: l.change > 0 ? GRN : RED, b: true }, l.price == null ? '' : money(l.price), l.amount == null ? { s: 'no price', col: AMB } : signedMoney(l.amount), l.past ? { s: 'see part C', col: AMB, b: true } : '']));
    t(545, y - 1, 'Net change at bid prices', { z: 10, b: true, al: 'r' }); t(640, y - 1, signedMoney(fig.net) || money(0), { z: 10, b: true, al: 'r' }); y -= 18;
  } else { t(M + 4, y, 'No pay item\'s quantity changes.', { col: SOFT }); y -= 16; }
  if (fig.same.length) para(M + 4, `No change on ${change.sheets.length === 1 ? 'this sheet' : 'these sheets'}: ${fig.same.map((l) => `item ${l.no}${l.desc ? `, ${l.desc}` : ''} (${qtyText(l.qty)} ${l.unit})`).join('; ')}.`, W - 2 * M - 8, { z: 8.5, col: SOFT });
  const work = fig.work.filter((w) => !w.skip);
  if (work.length) {
    y -= 12; title('B. Work with no bid item (price to be agreed)');
    table([['Work', M + 4, 'l', 270], ['Unit', 330, 'l', 30], ['Quantity', 425, 'r', 70], ['Our estimate, each', 530, 'r', 95], ['Agreed price, each', 640, 'r', 95], ['Amount', W - M - 4, 'r', 95]],
      work.map((w) => [w.desc, w.unit, w.qty == null ? '' : signedQty(w.qty), w.est == null ? '' : money(w.est), w.price == null ? { s: 'not agreed yet', col: AMB, b: true } : money(w.price), signedMoney(w.amount)]));
    if (work.some((w) => w.amount == null)) { room(14); t(M + 4, y, 'Work with no agreed price isn\'t in the total.', { z: 8.5, col: SOFT }); y -= 14; }
  }
  y -= 16; room(44);
  pg.drawRectangle({ x: M, y: y - 28, width: W - 2 * M, height: 40, color: BAND });
  t(M + 10, y - 4, `${fig.open.length ? 'Total so far' : 'Total'}: ${signedMoney(fig.total) || money(0)}`, { z: 13, b: true });
  if (fig.open.length) t(M + 10, y - 19, `Still open: ${fig.open.join(', and ')}.`, { col: AMB, w: W - 2 * M - 20 });
  y -= 44;
  for (const n of fig.notes) para(M + 4, n, W - 2 * M - 8, { z: 8.5, col: AMB });
  if (fig.doubt) para(M + 4, `${say(fig.doubt, 'measurement is', 'measurements are')} at a scale that doesn't match what it's called. Check the scale before using these quantities.`, W - 2 * M - 8, { z: 8.5, col: AMB });

  // 2. Against the bid quantities.
  const bid = fig.lines.filter((l) => l.bid);
  if (bid.length) {
    page('C. Check against the bid quantities', 'Where each item would end up if everything still on the plans is built');
    table([['Item', M + 4, 'l', 32], ['Description', 78, 'l', 158], ['Unit', 242, 'l', 30], ['Bid quantity', 335, 'r', 65], ['Earlier changes', 420, 'r', 80], ['This change', 490, 'r', 65], ['New total', 555, 'r', 60], ['% of bid', 615, 'r', 55], ['', 632, 'l', W - M - 632]],
      bid.map((l) => [l.no, l.desc, l.unit, qtyText(l.bid), l.earlier ? signedQty(l.earlier) : '0', signedQty(l.change), l.total == null ? '?' : qtyText(l.total), { s: l.pct == null ? '?' : `${l.pct.toFixed(1)}%`, col: l.past ? AMB : INK, b: !!l.past },
        l.mixed ? { s: `earlier change in ${l.mixed}`, col: AMB } : fig.limit == null ? '' : l.past ? { s: `${qtyText(Math.abs(l.past))} ${l.unit} past ${+(l.past > 0 ? 100 + fig.limit : 100 - fig.limit).toFixed(2)}%`, col: AMB, b: true } : { s: `within ${fig.limit}%`, col: SOFT }]), { rh: 19 });
    y -= 12;
    for (const l of bid.filter((x) => x.past)) { room(50); t(M, y, `Item ${l.no}${l.desc ? `, ${l.desc}` : ''}`, { z: 10.5, b: true, col: AMB, w: W - 2 * M }); y -= 16; para(M, limitText(l, fig.limit), W - 2 * M); y -= 8; }
    title('How this page is worked out', INK, 10.5);
    for (const s of [fig.limit == null ? 'No limit is set for this contract, so no item is pointed out.' : `The limit (${fig.limit}% here) is the one typed for this contract. PlanMark only points out the item. It doesn't decide whether the price changes.`,
      'New total = bid quantity + every other plan change approved before this one + this one. Small changes that add up are caught too.',
      'These are plan quantities for pricing the change. Payment still follows what was measured in the field, in the pay estimate.']) { t(M + 2, y, '•'); para(M + 14, s, W - 2 * M - 14); y -= 3; }
  }

  // 3. Each sheet: before and after, then what moved and every measurement.
  const key2 = (r) => (colors[r.key] ? hex(colors[r.key]) : SOFT);
  for (const p of pics) {
    const x = p.sheet; const name = [x.name, revText(x)].filter(Boolean).join(', ');
    if (p.before || p.after) {
      page(`D. Before and after: ${x.name}`, 'The same area on both revisions, with the measured quantities. Only work that changed is shown.');
      const both = [['BEFORE', x.from, p.before, 'before'], ['AFTER', x.to, p.after, 'after']].filter((r) => r[2]);
      const lineRows = fig.measured[x.id].reduce((m, r) => { const k = r.key; const e = m.get(k) || m.set(k, { ...r, before: 0, after: 0, off: {} }).get(k); for (const f of ['before', 'after']) { e[f] += r[f] || 0; if (r.off[f]) e.off[f] = true; } return m; }, new Map());
      const shown = [...lineRows.values()].filter((r) => r2(r.after - r.before)).filter((r) => colors[r.key]).map((r) => ({ ...r, desc: fig.items.get(r.key)?.item.desc || r.name }));
      const each = (y - 44) / both.length;
      for (const [label, rev, pic, side] of both) {
        t(M, y, `${label}: ${x.name}${rev ? ` Rev ${rev}` : ''}`, { z: 10.5, b: true });
        const maxH = each - 46;
        const k = Math.min((W - 2 * M) / pic.w, maxH / pic.h);
        const img = await doc.embedJpg(pic.jpg);
        const [w, h] = [pic.w * k, pic.h * k];
        pg.drawImage(img, { x: M, y: y - 8 - h, width: w, height: h });
        pg.drawRectangle({ x: M, y: y - 8 - h, width: w, height: h, borderColor: LINE, borderWidth: 0.8 });
        y -= h + 22;
        let xx = M;
        for (const r of shown) {
          const s = fit(`${r.no ? `${r.no}  ` : ''}${r.desc}: ${r2(r[side]) ? `${qtyText(r2(r[side]))} ${r.unit}` : r.off[side] ? 'not counted' : 'none'}`, 8.5, 250);
          const sw = 12 + width(s, 8.5) + 18;
          if (xx + sw > W - M && xx > M) { xx = M; y -= 12; }
          pg.drawRectangle({ x: xx, y: y - 1, width: 8, height: 8, color: key2(r) });
          t(xx + 12, y, s, { z: 8.5 }); xx += sw;
        }
        y -= 24;
      }
    }
    page(`E. What moved, and what was measured: ${x.name}`, p.overlay ? 'Red: only on the old sheet (removed). Green: only on the new one (added). Black: on both.' : name);
    let x0 = M;
    if (p.overlay) {
      const k = Math.min(300 / p.overlay.w, (y - 60) / p.overlay.h);
      const img = await doc.embedJpg(p.overlay.jpg);
      const [w, h] = [p.overlay.w * k, p.overlay.h * k];
      pg.drawImage(img, { x: M, y: y + 10 - h, width: w, height: h });
      pg.drawRectangle({ x: M, y: y + 10 - h, width: w, height: h, borderColor: LINE, borderWidth: 0.8 });
      x0 = 356;
    }
    t(x0 + 4, y, 'Each measurement behind the numbers', { z: 10.5, b: true }); y -= 20;
    const q = (r, f) => (r[f] == null ? (r.off[f] ? 'not counted' : 'none') : `${qtyText(r2(r[f])) || '0'} ${r.unit}`);
    const nameW = W - M - 200 - (x0 + 36);
    table([['Item', x0 + 4, 'l', 30], ['Measurement', x0 + 36, 'l', nameW], ['Before', W - M - 127, 'r', 72], ['After', W - M - 58, 'r', 66], ['Change', W - M - 4, 'r', 52]],
      fig.measured[x.id].map((r) => [r.no, r.name, q(r, 'before'), q(r, 'after'), { s: signedQty(r.change) || '0', col: r.change > 0 ? GRN : r.change < 0 ? RED : SOFT }]), { x0, z: 8.5 });
    y -= 4;
    para(x0 + 4, change.how === 'now' ? 'The quantities before the change were kept when this change was started, so they stay the same whatever is changed afterwards.' : 'The quantities before the change were kept from the old sheet, so they stay the same whatever is changed afterwards.', W - M - x0 - 4, { z: 8.5, col: SOFT, lead: 11.5 });
  }
  const all = doc.getPages();
  all.forEach((q, i) => {
    pg = q;
    t(M, 24, [meta.job, `Plan change ${planName(change)}`, sheetsText].filter(Boolean).join(', '), { z: 8, col: SOFT, w: 560 });
    t(W - M, 24, `Page ${i + 1} of ${all.length}`, { z: 8, col: SOFT, al: 'r' });
  });
  return doc.save();
}
