// RFI, submittal and change order pins: one list of items, each pinned on as many sheets as it touches.
//
// The list is kept in the drawing set (pinLog) or, for a PDF that isn't a set's, in the PDF (/PMPins).
// A pin on a sheet is a 'flag' markup with `pin`: which item it's for, and a copy of what it shows (its
// number, title, status, who has it and its dates), so the sheet says it by itself in other apps too.
// What's more private (notes, amount, document) is only in the list. Main.js shows all this.
//
//   { v: 1, id, list: [item], gone: [ids of items deleted, whose pins in closed PDFs come off later] }
//   item: { id, k: 'rfi' | 'sub' | 'co', n: number, t: title, st: status, who: who has it,
//     sent (an RFI or change order) or received (a submittal), due, back (answered or returned): 'YYYY-MM-DD' or '',
//     text: notes, amt: a change order's amount or null, doc: its PDF (from the set's or PDF's folder),
//     link: the change order it led to, plan: the plan change a change order is priced in,
//     set (in a PDF's own list): the set whose list this item follows, red: its words were redacted here }
// Anything in it this version doesn't know is kept as it is. It's never changed in place (Undo keeps it).
import { uid, axes, frame, frameRect } from './geometry.js';

export const PIN_KINDS = {
  rfi: { short: 'RFI', name: 'RFI', many: 'RFIs', color: '#1d4ed8', sent: 'Sent', back: 'Answered', st: [['Draft'], ['Waiting for answer'], ['Answered', 1], ['Void', 1]] },
  sub: { short: 'SUB', name: 'Submittal', many: 'Submittals', color: '#0f766e', sent: 'Received', back: 'Returned', st: [['Not received'], ['In review'], ['Revise and resubmit'], ['Rejected'], ['Approved', 1], ['Approved as noted', 1], ['Void', 1]] },
  co: { short: 'CO', name: 'Change order', many: 'Change orders', color: '#b45309', sent: 'Sent', back: 'Signed', st: [['Draft'], ['In review'], ['Waiting for signature'], ['Approved', 1], ['Denied', 1], ['Void', 1]] },
};
const DATES = ['sent', 'due', 'back'];
const str = (v) => (v == null ? '' : String(v));
const isDay = (v) => /^\d{4}-\d\d-\d\d$/.test(v);
const obj = (x) => !!x && typeof x === 'object' && !Array.isArray(x);

export const emptyPins = () => ({ v: 1, id: uid(), list: [], gone: [] });
// What a file holds, checked: null when there's none, undefined when it isn't as this version knows it
// (damaged, or from a later version): then it's left as it is, and nothing is added to it.
export function cleanPins(p) {
  if (p == null) return null;
  if (!obj(p) || (p.v ?? 1) !== 1 || !Array.isArray(p.list) || !p.list.every((e) => obj(e) && typeof e.id === 'string' && Object.hasOwn(PIN_KINDS, e.k))) return undefined;
  return { ...p, id: str(p.id) || 'pins', gone: Array.isArray(p.gone) ? p.gone.filter((x) => typeof x === 'string') : [], list: p.list.map(cleanEntry) };
}
function cleanEntry(e) {
  const c = { ...e };
  for (const k of ['n', 't', 'st', 'who', 'text', 'doc']) c[k] = str(e[k]);
  for (const k of DATES) c[k] = isDay(str(e[k])) ? e[k] : '';
  c.amt = e.amt !== '' && e.amt != null && Number.isFinite(Number(e.amt)) ? Number(e.amt) : null;
  c.link = typeof e.link === 'string' && e.link ? e.link : null;
  c.plan = typeof e.plan === 'string' && e.plan ? e.plan : null;
  if (typeof e.set !== 'string' || !e.set) delete c.set;
  return c;
}
export const newEntry = (k, more = {}) => cleanEntry({ id: uid(), k, st: PIN_KINDS[k].st[k === 'sub' ? 1 : 0][0], ...more });

// The list with one item put in place of itself (or added), or taken out. Each gives a new list.
export function withEntry(log, e) {
  const p = log || emptyPins();
  const has = p.list.some((x) => x.id === e.id);
  return { ...p, gone: p.gone.filter((x) => x !== e.id), list: has ? p.list.map((x) => (x.id === e.id ? e : x)) : [...p.list, e] };
}
export const withoutEntry = (log, id) => ({
  ...log, gone: [...log.gone.filter((x) => x !== id), id], list: log.list.filter((x) => x.id !== id).map((x) => (x.link === id ? { ...x, link: null } : x)),
});

// Notes two people changed from the same ones (base): theirs, then mine. One is left out only when the other has
// it whole, from the start and to the end of a line: "Checked MH-1" isn't in "Checked MH-10".
const begins = (all, part) => !part || all === part || all.startsWith(`${part}\n`);
function bothNotes(theirs, base, mine) {
  if (theirs === base || begins(mine, theirs)) return mine;
  if (begins(theirs, mine)) return theirs;
  return base && begins(mine, base) ? `${theirs}\n${mine.slice(base.length + 1)}` : `${theirs}\n\n${mine}`;
}
// An item as it is now (was) with what someone changed (patch) on the one they were looking at (base). Notes that
// were changed meanwhile as well are both kept; for the rest, what was picked last counts.
export function patched(was, base, patch) {
  const now = { ...was, ...patch };
  if ('text' in patch) now.text = bothNotes(str(was.text), str(base.text), patch.text);
  return now;
}
// One item changed (patch: only what was changed), pinned (no patch) or made, in the list as it is by now: a save
// ahead of this one may have changed it since `e` was read. e itself goes in only when the list doesn't have it
// (isNew, or known from a pin or a PDF's own list). Throws rather than bring back a deleted item, or (PinTaken)
// give two the same number.
export class PinTaken extends Error {}
export function changeEntry(log, e, patch = {}, isNew = false) {
  const was = log.list.find((x) => x.id === e.id);
  if (!was && log.gone.includes(e.id)) throw new Error(`${pinName(e)} was deleted meanwhile.`);
  const now = patched(was || { ...newEntry(e.k), ...e }, e, patch);
  const same = (isNew || 'n' in patch) && log.list.find((x) => x.id !== e.id && pinKey(x.k, x.n) === pinKey(now.k, now.n));
  if (same) throw new PinTaken(`The number ${pinLabel(now)} was taken meanwhile${same.t ? `, by “${same.t}”` : ''}.`);
  return withEntry(log, now);
}

// A PDF's own list, brought up to date with its set's: an item both have says what the set's does (so the PDF
// opened without its set doesn't go back to an old status), and one deleted from the set is gone. Notes, amounts
// and documents aren't copied into the PDF, nor words redacted from it. The same list when nothing changes.
const FOLLOWS = ['k', 'n', 't', 'st', 'who', ...DATES];
export function followSet(own, log) {
  if (!own || !log) return own;
  const by = new Map(log.list.map((e) => [e.id, e]));
  let out = own;
  for (const e of own.list) {
    const to = by.get(e.id);
    if (!to) { if (log.gone.includes(e.id)) out = withoutEntry(out, e.id); continue; }
    const now = { ...e, ...Object.fromEntries(FOLLOWS.filter((k) => !(e.red && (k === 't' || k === 'who'))).map((k) => [k, to[k]])), set: log.id };
    if (JSON.stringify(now) !== JSON.stringify(e)) out = withEntry(out, now);
  }
  return out;
}

// ---------- what an item says ----------

// Open or closed: PlanMark's own statuses, and other words as they read (a log from Excel has its own). Closed
// only when every word says so: "Approved with comments" is, "Approved, resubmit" or "Answer disputed" isn't. An
// open item taken for closed would be missed; the other way round it's only looked at again.
const SHUT = /^(closed|approved|answered|completed?|void|voided|executed|withdrawn|done|signed|resolved|cancell?ed)$/;
const PLAIN = /^(as|with|and|by|on|out|fully|final|all|noted|comments?|corrections?|exceptions?|\d+|jan\w*|feb\w*|mar\w*|apr\w*|may|june?|july?|aug\w*|sep\w*|oct\w*|nov\w*|dec\w*)$/;
export function pinClosed(e) {
  const st = str(e.st).trim().toLowerCase();
  const own = PIN_KINDS[e.k]?.st.find(([s]) => s.toLowerCase() === st);
  if (own) return !!own[1];
  if (/[?]/.test(st)) return false;
  const words = st.replace(/\bno exceptions?( taken| noted)?\b/g, 'approved').replace(/\bno (further )?(action|response|comments?)( required| needed| necessary)?\b/g, ' ').match(/[\p{L}\d]+/gu) || [];
  return words.some((w) => SHUT.test(w)) && words.every((w) => SHUT.test(w) || PLAIN.test(w));
}
export const pinLate = (e, today) => !!e.due && e.due < today && !pinClosed(e);
export const pinLabel = (e) => `${PIN_KINDS[e.k].short} ${str(e.n).trim() || '?'}`;
export const pinName = (e) => `${PIN_KINDS[e.k].name} ${str(e.n).trim() || '(no number)'}`;
const day = (v) => { const [y, m, d] = v.split('-').map(Number); return `${m}/${d}/${y}`; };
export const pinDay = (v) => (isDay(str(v)) ? day(v) : '');

// What goes on the sheet with a pin: enough to read it, without the notes, amount or document.
export const pinCopy = (e, log) => ({ id: e.id, set: e.set || log?.id || '', k: e.k, n: e.n, t: e.t, st: e.st, who: e.who, sent: e.sent, due: e.due });
// Its words, as other apps show them in the pin's note.
export const pinText = (p) => [`${pinName(p)}${p.t ? `: ${p.t}` : ''}`, `Status: ${p.st || 'none'}`, p.who ? `Who has it: ${p.who}` : '', p.due ? `Due: ${pinDay(p.due)}` : ''].filter(Boolean).join('\n');

// ---------- the pin on the sheet ----------

// Its tab is `s` high and the point below it half of that; the point's tip marks the spot.
const POINT = 0.5;
export const pinLook = (p, width) => { const label = pinLabel(p).slice(0, 16); const done = pinClosed(p); return { label, done, w: width(label, 0.62, true) + 0.66 + (done ? 0.62 : 0) }; }; // (w: in tab heights)
// A size that reads the same on a full-size sheet and a half-size one.
export const pinSize = (w, h) => Math.min(42, Math.max(12, Math.max(w, h) * 0.015));
// Its box, with the tip at `tip`, upright on a page turned `rot`.
export function pinRect(tip, p, s, rot, width) {
  const { U, V } = axes(rot);
  const w = pinLook(p, width).w * s;
  const h = s * (1 + POINT);
  return frameRect([0, 1].map((i) => tip[i] - (U[i] * w) / 2 + V[i] * h), w, h, rot);
}
// Where a pin's tip is, its tab's height, and how it's turned (it.rot: as its page was when it was put there).
export function pinSpot(it) {
  const f = frame(it.rect, it.rot || 0);
  const { U, V } = axes(it.rot || 0);
  return { tip: [0, 1].map((i) => f.o[i] + (U[i] * f.w) / 2 - V[i] * f.h), s: f.h / (1 + POINT), rot: it.rot || 0 };
}
// A pin's copy on another sheet (map: old page's points to the new one's): its tip on the same spot of
// the drawing, turned as the drawing is.
export function movePin(it, map) {
  const { tip, s, rot } = pinSpot(it);
  const to = map(tip);
  const { U } = axes(rot);
  const u = map([tip[0] + U[0] * s, tip[1] + U[1] * s]).map((v, i) => v - to[i]);
  const k = Math.hypot(...u) / s || 1;
  const turn = [0, 90, 180, 270].map((r) => { const a = axes(r).U; return [a[0] * u[0] + a[1] * u[1], r]; }).sort((a, b) => b[0] - a[0])[0][1];
  const f = frame(it.rect, rot);
  const a = axes(turn);
  return { rot: turn, rect: frameRect([0, 1].map((i) => to[i] - (a.U[i] * f.w * k) / 2 + a.V[i] * f.h * k), f.w * k, f.h * k, turn) };
}
// What someone typed in a pin's note in another app: the lines PlanMark didn't write. A changed status (or title,
// date…) isn't taken into the list, where others rely on it: it's said to be someone's words.
export const TYPED = 'Typed on the pin in another app (the list wasn\'t changed):';
const flat = (s) => str(s).replace(/\s+/g, ' ').trim();
const LINE = /^\s*(status|who has it|due)\s*:/im;
const toldLine = (typed, told = LINE.test(typed)) => (typed && told ? `${TYPED}\n${typed}` : typed);
export function typedOn(it) {
  const mine = pinText(it.pin);
  if (!flat(it.text) || flat(it.text) === flat(mine)) return '';
  // (after PlanMark's own lines: a new "Status: …" line there is pointed out as well as a changed one. Where the
  // other app ran the lines together, it can be anywhere in them.)
  if (begins(it.text, mine)) return toldLine(it.text.slice(mine.length).trim());
  if (flat(it.text).startsWith(`${flat(mine)} `)) { const more = flat(it.text).slice(flat(mine).length).trim(); return toldLine(more, /(^|\s)(status|who has it|due)\s*:/i.test(more)); }
  const had = mine.split('\n').map(flat);
  const lines = it.text.split(/\r\n?|\n/).filter((l) => flat(l));
  const typed = lines.filter((l) => !had.includes(flat(l))).join('\n').trim();
  return toldLine(typed, LINE.test(typed) || !lines.some((l) => flat(l) === had[0]));
}
// Whether its words in another app say something else than the list (for the list to point it out).
export const pinTold = (it) => `${str(it.comment)}\n${typedOn(it)}`.includes(TYPED);
// Gives a pin markup what its item says now (rot: its page's turn, when known). True if that changed it.
export function refreshPin(it, e, log, width, rot = null) {
  const now = pinCopy(e, log);
  const was = JSON.stringify([it.pin, it.text, it.rect, it.rot, it.color, it.subject]);
  // (words typed in its note in another app aren't lost: they're its comment here)
  if (flat(it.text) !== flat(pinText(now))) {
    const typed = typedOn(it);
    if (typed && !`\n\n${str(it.comment)}\n\n`.includes(`\n\n${typed}\n\n`)) it.comment = [it.comment, typed].filter(Boolean).join('\n\n');
  }
  const { tip, s, rot: r0 } = pinSpot(it);
  const shape = JSON.stringify([pinLabel(it.pin), pinClosed(it.pin)]) !== JSON.stringify([pinLabel(now), pinClosed(now)]);
  const r = rot ?? r0;
  if (shape || r !== r0) { it.rect = pinRect(tip, now, s, r, width); it.rot = r; }
  it.pin = now;
  it.text = pinText(now);
  it.color = PIN_KINDS[now.k].color;
  it.subject = pinLabel(now);
  return JSON.stringify([it.pin, it.text, it.rect, it.rot, it.color, it.subject]) !== was;
}
export const newPinMarkup = (e, log, tip, s, rot, width) => ({
  type: 'flag', noLegend: true, rot, pin: pinCopy(e, log), text: pinText(e), subject: pinLabel(e), color: PIN_KINDS[e.k].color, rect: pinRect(tip, e, s, rot, width),
});
// Whether a pin in a PDF doesn't say what its item does (or its item was deleted, or its note was changed in another app).
export const pinStale = (it, log) => {
  if (log?.gone.includes(it.pin?.id)) return true;
  const e = log?.list.find((x) => x.id === it.pin?.id);
  return !!e && (JSON.stringify(pinCopy(e, log)) !== JSON.stringify(it.pin) || flat(it.text) !== flat(pinText(it.pin)));
};
// A pin whose `pin` can't be used (damaged) is an ordinary flag.
export const isPin = (it) => it?.type === 'flag' && obj(it.pin) && typeof it.pin.id === 'string' && Object.hasOwn(PIN_KINDS, it.pin.k);

// ---------- the list ----------

// "RFI-014" and "14" are the same number (and "012A" is 12A).
export const pinKey = (k, n) => `${k}|${bareNo(n).replace(/^0+(?=[0-9A-Z])/, '')}`;
const bareNo = (n) => str(n).trim().toUpperCase().replace(/^(RFI|SUBMITTAL|SUB|CHANGE ORDER|CCO|PCO|CO)?[\s#.:-]*(NO\.?|NUMBER)?[\s#.:-]*(?=\d)/, '');
export const nextPinNo = (list, k) => String(Math.max(0, ...list.filter((e) => e.k === k).map((e) => parseInt(bareNo(e.n), 10) || 0)) + 1);

// The list as shown: its items, and ones only known from pins (pasted from another set, or a PDF that came
// with its own). pins: [{ it, where, ... }] → [{ e, pins, found }], in the list's order.
export function pinRows(log, pins, more = []) {
  const rows = new Map((log?.list || []).map((e) => [e.id, { e, pins: [], found: false }]));
  const gone = new Set(log?.gone || []);
  for (const e of more) if (!rows.has(e.id) && !gone.has(e.id)) rows.set(e.id, { e, pins: [], found: true });
  for (const p of pins) {
    const c = p.it.pin;
    if (gone.has(c.id)) continue;
    if (!rows.has(c.id)) rows.set(c.id, { e: cleanEntry(c), pins: [], found: true });
    rows.get(c.id).pins.push(p);
  }
  const order = Object.keys(PIN_KINDS);
  return [...rows.values()].sort((a, b) => order.indexOf(a.e.k) - order.indexOf(b.e.k) || pinKey(a.e.k, a.e.n).localeCompare(pinKey(b.e.k, b.e.n), undefined, { numeric: true }));
}
export function filterPins(rows, { kind = '', show = 'open', q = '', today }) {
  const words = q.trim().toLowerCase();
  return rows.filter(({ e, pins }) => (!kind || e.k === kind)
    && (show === 'all' || (show === 'open' ? !pinClosed(e) : show === 'closed' ? pinClosed(e) : show === 'late' ? pinLate(e, today) : !pins.length))
    && (!words || `${pinLabel(e)} ${pinName(e)} ${e.t} ${e.st} ${e.who} ${e.text} ${pins.map((p) => p.where).join(' ')}`.toLowerCase().includes(words)));
}
export function pinSummary(rows, today) {
  if (!rows.length) return '';
  const open = rows.filter((r) => !pinClosed(r.e)).length;
  const late = rows.filter((r) => pinLate(r.e, today)).map((r) => pinLabel(r.e));
  return `${open} of ${rows.length} ${open === 1 ? 'is' : 'are'} still open.${late.length ? ` ${late.slice(0, 4).join(', ')}${late.length > 4 ? ` and ${late.length - 4} more` : ''} ${late.length === 1 ? 'is' : 'are'} overdue.` : ''}`;
}
// Items that are in there more than once (one came with a PDF's own list, say): their labels.
export const pinTwice = (rows) => { const n = new Map(); for (const { e } of rows) if (str(e.n).trim()) { const k = pinKey(e.k, e.n); n.set(k, [...(n.get(k) || []), e]); } return [...n.values()].filter((l) => l.length > 1).map((l) => pinLabel(l[0])); };
export const pinPlaces = (pins) => [...new Set(pins.map((p) => p.where))];

// What a redaction leaves of the PDF's own list: an item whose pin was redacted keeps its number and
// dates, none of its typed words.
export const redactPins = (log, ids) => (log ? { ...log, list: log.list.map((e) => (ids.has(e.id) ? { ...e, t: '(redacted)', who: '', text: '', doc: '', amt: null, red: true } : e)) } : log);

// ---------- a log in Excel ----------

export const PIN_COLUMNS = ['Kind', 'No.', 'Title', 'Status', 'Who has it', 'Sent or received', 'Due', 'Answered, returned or signed', 'Amount', 'Led to', 'Sheets', 'Notes', 'Document'];
export const pinCells = ({ e, pins }, list) => [PIN_KINDS[e.k].name, e.n, e.t, e.st, e.who, e.sent, e.due, e.back, e.amt ?? '', (() => { const c = list.find((x) => x.id === e.link); return c ? pinLabel(c) : ''; })(), pinPlaces(pins).join(', '), forCell(e.text), e.doc];
// (an Excel cell holds 32,767 characters: notes cut to fit say so, and are never brought back over the whole ones)
const CUT = '… (cut here: too long for an Excel cell)';
const forCell = (s) => (s.length > 32000 ? s.slice(0, 32000) + CUT : s);

const HEADS = [ // (in this order: the first that fits a heading takes it)
  ['n', /^((rfi|submittal|sub|co|cco|pco|change order|item|log|ref|reference|tracking)[\s.-]*)?(no|nos|num|number|#|id)\.?$|^(rfi|submittal|co|cco|change order)$/],
  ['link', /^(led to|change order no\.?|co no\.?|related (co|change order))$/],
  ['k', /^(kind|type|item type|category|log type)$/],
  ['back', /(answered|returned|responded|response (date|received)|date (closed|approved|answered|returned|signed|executed)|executed|signed)/],
  ['due', /(due|required by|needed by|need by|respond by|response required|required date|reply by)/],
  ['sent', /(sent|received|submitted|issued|date (opened|created|initiated)|^date$|open date)/],
  ['st', /(status|action taken|disposition|^action$|^review action$|^state$|^result$)/],
  ['who', /(who has it|ball in court|bic|assigned|responsib|with$|owner|reviewer|^to$|holder)/],
  ['amt', /(amount|cost|value|price|\$)/],
  ['t', /(title|subject|description|^about$|^question$|summary|^item$|topic|^name$)/],
  ['text', /(description|notes?|comments?|remarks?|answer|response)/],
];
const SKIP = /^(sheets?|document|drawings?|spec.*|section.*)$/;
// Which column is what, from a row of headings: { field: column } (an extra column for a field: ignored).
function readHeads(row) {
  const at = {};
  row.forEach((cell, i) => {
    const h = str(cell).replace(/\s+/g, ' ').trim().toLowerCase();
    if (!h || h.length > 40 || SKIP.test(h)) return;
    const f = HEADS.find(([k, re]) => !(k in at) && re.test(h))?.[0];
    if (f) at[f] = i;
  });
  return at;
}
const MONTHS = 'jan feb mar apr may jun jul aug sep oct nov dec'.split(' ');
// A day as a log has it: Excel's own number, 2027-01-31, 1/31/2027, 1/31/27, Jan 31, 2027, 31-Jan-27. '' when there's none, null when it can't be read.
export function readDay(v) {
  const s = str(v).trim();
  if (!s || /^(n\/?a|tbd|none|-+)$/i.test(s)) return '';
  const make = (y, m, d) => { const t = new Date(Date.UTC(y, m - 1, d)); return t.getUTCMonth() === m - 1 && t.getUTCDate() === d && y >= 1950 && y < 2200 ? t.toISOString().slice(0, 10) : null; };
  const year = (y) => (y.length <= 2 ? 2000 + Number(y) : Number(y));
  if (/^\d{5}(\.\d+)?$/.test(s)) { const t = new Date(Date.UTC(1899, 11, 30) + Math.floor(Number(s)) * 864e5); return make(t.getUTCFullYear(), t.getUTCMonth() + 1, t.getUTCDate()); }
  let m = s.match(/^(\d{4})-(\d\d?)-(\d\d?)(?:[T ].*)?$/);
  if (m) return make(+m[1], +m[2], +m[3]);
  m = s.match(/^(\d\d?)[/.-](\d\d?)[/.-](\d{4}|\d\d)(?: .*)?$/);
  if (m) return make(year(m[3]), +m[1], +m[2]);
  const mon = (t) => MONTHS.indexOf(t.slice(0, 3).toLowerCase()) + 1;
  m = s.match(/^([A-Za-z]{3,9})\.? (\d\d?)(?:st|nd|rd|th)?,? (\d{4})$/);
  if (m && mon(m[1])) return make(+m[3], mon(m[1]), +m[2]);
  m = s.match(/^(\d\d?)[ -]([A-Za-z]{3,9})\.?[ -](\d{4}|\d\d)$/);
  if (m && mon(m[2])) return make(year(m[3]), mon(m[2]), +m[1]);
  return null;
}
const kindOf = (v) => { const s = str(v).trim().toLowerCase(); return /^(rfi|request for info)/.test(s) ? 'rfi' : /^sub/.test(s) ? 'sub' : /^(c\.?o\b|cco|pco|change)/.test(s) ? 'co' : null; };

// Reads a log: rows of cell text, as readXlsx gives them. → null when no row has headings for a number and
// something else; else { rows: [{ k (null: the log doesn't say), key, n, t…, led }], odd: dates that couldn't be read }
export function readPinLog(cells) {
  let at = null; let head = -1;
  for (let i = 0; i < Math.min(cells.length, 25) && !at; i++) {
    const h = readHeads(cells[i] || []);
    if ('n' in h && Object.keys(h).length > 1) { at = h; head = i; }
  }
  if (!at) return null;
  // (the kind: each row's own column, its number ("RFI-12"), the number's heading, else a title over the table)
  const over = kindOf(cells[head][at.n]) || cells.slice(0, head).flat().map((c) => str(c).match(/\b(RFIs?|requests? for information|submittals?|change orders?)\b/i)?.[0]).filter(Boolean).map(kindOf)[0] || null;
  const out = []; let odd = 0;
  for (const row of cells.slice(head + 1)) {
    const get = (f) => (f in at ? str(row?.[at[f]]).trim() : '');
    const n0 = get('n');
    if (!/\d/.test(n0) || n0.length > 30) continue; // (a blank row, a heading between groups, a total)
    const n = n0.replace(/^(RFI|SUBMITTAL|SUB|CHANGE ORDER|CCO|PCO|CO)[\s#.:-]*(?=\d)/i, '').replace(/^#\s*/, '').replace(/^(\d+)\.0+$/, '$1');
    const r = { k: kindOf(get('k')) || kindOf(n0) || over, n, led: get('link') };
    for (const f of ['t', 'st', 'who', 'text']) r[f] = get(f);
    if (r.text.endsWith(CUT)) r.text = '';
    r.said = []; // (dates that can't be read: added to the notes, never in place of them)
    for (const f of DATES) { const v = readDay(get(f)); if (v === null) { odd++; r[f] = ''; r.said.push(`${PIN_KINDS[r.k || 'rfi'][f] || 'Due'}: ${get(f)}`); } else r[f] = v; }
    const a = get('amt').replace(/[$,\s]/g, '').replace(/^\((.*)\)$/, '-$1');
    r.amt = a && Number.isFinite(Number(a)) ? Number(a) : null;
    out.push(r);
  }
  return { rows: out, odd };
}
// Puts a log's rows in the list: a number that's there already is brought up to date (an empty cell changes
// nothing), others are added. k: the kind of rows that don't say. known: items that are only on pins or in a
// PDF's own list so far: a row for one updates it (and takes it into this list) rather than make it again.
// A number that two different items have is left alone, unless the row's title is that of just one of them.
// → { log, added, changed, same, twice: numbers the log has more than once, unsure: ones two items here have,
//   notes, titles: items whose notes or title it replaces }
export function mergePinLog(log, rows, k = 'rfi', known = []) {
  let out = log || emptyPins();
  const by = new Map(); // number → its items (two, when a PDF came with one of its own, say)
  const have = new Set(out.list.map((e) => e.id));
  for (const e of [...out.list, ...known.filter((e) => !have.has(e.id) && !out.gone.includes(e.id)).map((e) => newEntry(e.k, e))]) { const key = pinKey(e.k, e.n); by.set(key, [...(by.get(key) || []), e]); }
  const notes = new Set(); const titles = new Set(); const unsure = new Set(); let skipped = 0;
  const seen = new Set(); const twice = new Set(); const fresh = new Set(); const edited = new Set(); const links = [];
  for (const r of rows) {
    const kind = r.k || k;
    const key = pinKey(kind, r.n);
    if (seen.has(key)) { twice.add(pinLabel({ k: kind, n: r.n })); continue; } // (the first one counts)
    seen.add(key);
    const had = by.get(key) || [];
    const named = had.filter((x) => r.t && flat(x.t).toLowerCase() === flat(r.t).toLowerCase());
    const was = had.length > 1 ? (named.length === 1 ? named[0] : null) : had[0];
    if (had.length > 1 && !was) { unsure.add(pinLabel(had[0])); skipped++; continue; }
    const e = was ? { ...was } : newEntry(kind, { n: r.n, st: r.st || undefined });
    for (const f of ['t', 'st', 'who', 'text', ...DATES]) if (r[f]) e[f] = r[f];
    for (const s of r.said || []) if (!e.text.split('\n').includes(s)) e.text = [e.text, s].filter(Boolean).join('\n');
    if (r.amt != null) e.amt = r.amt;
    if (r.led && kind !== 'co') links.push([e.id, pinKey('co', r.led)]);
    if (was && JSON.stringify(was) === JSON.stringify(e)) continue;
    if (was) edited.add(e.id); else { if (!e.st) e.st = PIN_KINDS[kind].st[0][0]; fresh.add(e.id); }
    if (was?.text && !`\n${e.text}\n`.includes(`\n${was.text}\n`)) notes.add(pinLabel(e));
    if (was?.t && flat(was.t) !== flat(e.t)) titles.add(pinLabel(e));
    by.set(key, was ? had.map((x) => (x === was ? e : x)) : [e]);
    out = withEntry(out, e);
  }
  const all = (id) => out.list.find((x) => x.id === id) || [...by.values()].flat().find((x) => x.id === id);
  for (const [id, led] of links) {
    const to = by.get(led) || [];
    if (to.length > 1) { unsure.add(pinLabel(to[0])); continue; }
    const e = all(id);
    if (!to[0] || e.link === to[0].id) continue;
    out = withEntry(withEntry(out, all(to[0].id)), { ...e, link: to[0].id });
    if (!fresh.has(id)) edited.add(id);
  }
  return { log: out, added: fresh.size, changed: edited.size, same: Math.max(0, seen.size - fresh.size - edited.size - skipped), twice: [...twice], unsure: [...unsure], notes: [...notes], titles: [...titles] };
}
