// Slip Sheet (as in Bluebeam Revu's Batch › Slip Sheet): new revisions of sheets go into the open PDF
// in place of the old ones. Each new page is matched to an old one by sheet number (its page label,
// or the number read off the title block) or by page order. The old page is replaced, or kept behind
// the new one (stamped SUPERSEDED); its markups are copied onto the new sheet, lined up if the drawing
// moved. New sheets with no match can go at the end.
//
// The pure parts live here (matching, the new page order, where each markup goes) so the tests can
// check them without the app; main.js reads the files, shows the dialog and does the page edit.
import { sheetKey } from './sets.js';
import { uid } from './geometry.js';

// Which of two revision marks is later: numbers by value (2 < 10), sub-revisions after their number
// (1 < 1.1 < 1A < 2), letters in order (A < B), a number after a letter (B < 0: "issued for
// construction" after the lettered issues), blank first. "Rev 2", "Rev-2" and "Rev. 2" are 2.
export function revOrder(a, b) {
  const s = (v) => String(v ?? '').trim().replace(/^rev(ision)?\.?[\s-]*/i, '');
  const x = s(a);
  const y = s(b);
  if (!x || !y) return (x ? 1 : 0) - (y ? 1 : 0);
  const nx = /^\d/.test(x); // (starts with a number: 1, 1.1, 1A)
  const ny = /^\d/.test(y);
  if (nx !== ny) return nx ? 1 : -1;
  return x.localeCompare(y, undefined, { numeric: true, sensitivity: 'base' });
}

// current: one entry per page of the open PDF, { number, old } (old: already stamped SUPERSEDED, so a
// second slip sheet replaces the sheet in use, not the one behind it).
// incoming: the new pages, in order, { number, rev }.
// Returns each new page's target: a page index, 'add' (no match: goes at the end) or 'skip'.
// Several new pages with the same sheet number (rev 1 and rev 2 sent together) are a chain: the latest
// revision (by rev, else the last one added) takes the target; each earlier one gets
// { under: k } (k: the latest one's index), kept behind it and stamped SUPERSEDED in its turn.
export function matchSlipSheet(current, incoming, mode = 'sheet') {
  if (mode === 'order') {
    // The new pages replace pages 1, 2, 3… of this PDF, in order (old, superseded pages skipped).
    const live = current.map((c, i) => (c.old ? -1 : i)).filter((i) => i >= 0);
    return incoming.map((_, k) => (k < live.length ? live[k] : 'add'));
  }
  const byKey = new Map();
  current.forEach((c, i) => {
    const k = sheetKey(c.number);
    if (!k) return;
    // The sheet in use wins over an old copy kept behind it.
    if (!byKey.has(k) || (current[byKey.get(k)].old && !c.old)) byKey.set(k, i);
  });
  // The latest revision of each sheet number among the new pages.
  const latest = new Map();
  incoming.forEach((p, k) => {
    const key = sheetKey(p.number);
    if (!key) return;
    const was = latest.get(key);
    if (was === undefined || revOrder(p.rev, incoming[was].rev) >= 0) latest.set(key, k);
  });
  return incoming.map((p, k) => {
    const key = sheetKey(p.number);
    if (!key) return 'add';
    if (latest.get(key) !== k) return { under: latest.get(key) };
    const t = byKey.get(key);
    return t === undefined ? 'add' : t;
  });
}

// The page order after a slip sheet. n: pages in the PDF now. rows: the new pages, each { target, at }
// (at: where the page was appended for now, n, n+1…; target as matchSlipSheet gives it, { under: k }
// naming another row). keep: the old page stays, behind the new one. A chain goes newest first:
// [rev 3, rev 2, old page]. Rows under a row that isn't placed (left out) are left out too.
// Returns { order (old page index for each new position), newAt (old page -> its new revision's place),
// oldAt (old page -> its own place, when it stays) } and sets each placed row's `final`.
export function slipOrder(n, rows, keep) {
  const order = [];
  const newAt = new Map();
  const oldAt = new Map();
  const older = (r) => (keep ? olderThan(rows, r) : []);
  // (each earlier revision may have earlier ones behind it in turn: all of them go in, newest first)
  const placed = new Set();
  const place = (r) => {
    if (placed.has(r)) return;
    placed.add(r);
    r.final = order.length;
    order.push(r.at);
    for (const o of older(r)) place(o);
  };
  const by = new Map(rows.filter((r) => Number.isInteger(r.target)).map((r) => [r.target, r]));
  for (let i = 0; i < n; i++) {
    const r = by.get(i);
    if (r) {
      place(r);
      newAt.set(i, r.final);
      if (keep) { oldAt.set(i, order.length); order.push(i); }
    } else {
      oldAt.set(i, order.length);
      order.push(i);
    }
  }
  for (const r of rows) if (r.target === 'add') place(r);
  return { order, newAt, oldAt };
}

// The earlier revisions kept behind row r, newest first (latest rev, then the one added later).
// (target.under: the row itself, or its index in rows as matchSlipSheet gives it)
export function olderThan(rows, r) {
  const k = rows.indexOf(r);
  return rows.map((o, i) => ({ o, i })).filter(({ o }) => o.target && (o.target.under === r || o.target.under === k))
    .sort((a, b) => revOrder(b.o.rev, a.o.rev) || b.i - a.i).map(({ o }) => o);
}

// Which markups are copied to the new sheet: not form fields (they belong to the old page's PDF),
// not an old SUPERSEDED stamp, and not a scale (viewport) when the new sheet brings its own.
export const carriesOver = (it, newHasScale) => it.type !== 'field' && !it.superseded && !(it.type === 'viewport' && newHasScale);

// The markup remap for the page edit (see runPageOp in main.js). It's also handed stand-ins for
// bookmarks, labels and stitching (type '__…', or a '\u0000' id): those just follow their page, to
// the new revision when there is one. Real markups:
//   - on a page that isn't replaced: move with their page.
//   - on a replaced page: copied onto the new sheet (`carry`, through the row's `map`), and, with
//     `keep`, also left where they are on the old page.
// extras(): markups to add once (the new sheets' own, SUPERSEDED stamps); not added for stand-ins.
// copy(it, row): makes the copy (main.js: moveItem with a new id and carriedFrom).
export function slipRemap({ rows, newAt, oldAt, keep, carry, copy, extras = () => [] }) {
  const by = new Map(rows.filter((r) => Number.isInteger(r.target)).map((r) => [r.target, r]));
  const standIn = (it) => String(it.type || '').startsWith('__') || String(it.id || '').startsWith('\u0000');
  return (items) => {
    const out = [];
    const copies = [];
    for (const it of items) {
      const row = by.get(it.page);
      if (standIn(it)) {
        const p = newAt.has(it.page) ? newAt.get(it.page) : oldAt.get(it.page);
        if (p !== undefined) out.push(p === it.page ? it : { ...it, page: p });
        continue;
      }
      if (!row) {
        const p = oldAt.get(it.page);
        if (p !== undefined) out.push(p === it.page ? it : { ...it, page: p });
        continue;
      }
      if (keep) out.push({ ...it, page: oldAt.get(it.page) });
      if (carry && carriesOver(it, row.hasScale)) copies.push(copy(it, row));
    }
    // Copies of a group make a group of their own (the old page keeps the original group).
    const g = new Map();
    for (const c of copies) if (c.group) { if (!g.has(c.group)) g.set(c.group, uid()); c.group = g.get(c.group); }
    const real = !items.length || items.some((it) => !standIn(it));
    return real ? [...out, ...copies, ...extras()] : out;
  };
}
