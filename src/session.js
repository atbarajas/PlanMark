// Live sessions over a shared folder (OneDrive, Dropbox, a network drive): several people mark up
// the same PDF at once, each in their own copy of the folder.
//
// Next to the PDF, a "<file>.pdf.planmark-session" folder holds session.json (which session is on,
// who started it) and, in a subfolder per session, one journal per person and window
// ("Riley-k3j9a8b7c6.jsonl"). Each journal is written only by its owner, one line per change, so the
// sync service never sees two people writing one file (no conflict copies). Everyone reads the
// others' journals every few seconds and applies the new lines.
//
// A line: { t, c, s, u, k, ... } — t a clock (milliseconds, never behind anything seen), c the
// writer's client id (also in the journal's name: a line whose c isn't its journal's is refused), s
// its sequence number, u the person's name, k the kind:
//   put  { id, item }  a markup added or changed (the whole markup)
//   del  { id }        a markup deleted
//   here { page }      still here (every so often), on that page. From the host about to end the session:
//                      also closing, a token; the others' answer, once all their changes are written:
//                      also closed, that token, and has: { client id: the last of their lines read }
//                      and open, that token, from the host staying in the session after all
//   join / leave       came in / went
//   chat { text }      a chat message
//   saved { stamp }    the host saved the PDF (its size and time, to tell when it has synced)
//   end  { stamp, got, noPictures, upTo }  the host ended the session; got: { client id: the last of
//                      their lines in the saved PDF }; noPictures: the pictures it doesn't have; upTo:
//                      the host's own last line before this one
// The host's lines that say what happens to the session (join, closing, open, end) also carry gen: the
// how-manyth host it is. They count only from the host session.json names when they're read.
//
// session.json: { id, file, host, hostClient, hostClients, started, ended, … }. hostClients: every host's
// client id, in turn (one that carries on adds its own), so a longer list is a later host. Ending it goes
// in two steps: "ending" (about to; the host may still stay, so nobody leaves for it), then ended: true
// with committed: true (over for good) and what the end line says. ended without committed is from an
// older PlanMark, whose end line has the last word.
// It can also have a name ("60% plan review") and ends, the date people can come and go until: after it
// nobody new comes in, but it's still the host who ends it, so a change that syncs late is never dropped.
// A markup's pictures aren't in the journals: they're in files of their own (livepics.js).
// put and del can carry r: [t, c, s], the change's first place in the order, when it's sent again.
// Two changes to one markup: the later (t, then c, then s) wins, whichever arrives first.
// Anyone who can write to the shared folder can write a journal: every line is checked before use.

export const SESSION_SUFFIX = '.planmark-session';
export const sessionDir = (pdfPath) => `${pdfPath}${SESSION_SUFFIX}`;
// (no leading dots: a name like ".J. Smith" would make a hidden file the Mac app won't touch)
export const journalName = (name, client) => `${String(name || 'Someone').replace(/[^A-Za-z0-9 _.-]+/g, '').replace(/^[.\s]+/, '').trim().slice(0, 40) || 'Someone'}-${client}.jsonl`;
export const newClientId = () => Array.from(crypto.getRandomValues(new Uint8Array(5)), (b) => b.toString(16).padStart(2, '0')).join(''); // 40 random bits
// The client id a journal's name carries (its conflict copies too: "Riley-k3j9a8b7c6 (1).jsonl",
// "Riley-k3j9a8b7c6-LAPTOP.jsonl"), or null for a name that doesn't.
// (the id right before ".jsonl" first; else the last one before a copy's ending, so a name with its
// own run of digits, "Job-2026112901-k3j9a8b7c6.jsonl", still gives the id)
export function journalClient(fileName) {
  const n = String(fileName);
  const exact = /-([0-9a-f]{10})\.jsonl$/i.exec(n);
  if (exact) return exact[1].toLowerCase();
  const all = [...n.matchAll(/-([0-9a-f]{10})(?=[ -][^/]*\.jsonl$)/gi)];
  return all.length ? all[all.length - 1][1].toLowerCase() : null;
}
// A session's id (it names a folder): letters, digits, - and _ only.
export const validSessionId = (id) => typeof id === 'string' && /^[A-Za-z0-9_-]{1,80}$/.test(id);

// What a session is called, and until when it's open (ms; null: no end date).
export const sessionTitle = (info) => (typeof info?.name === 'string' && info.name.trim().slice(0, 120)) || String(info?.file || 'Live session');
export function sessionEnds(info) {
  const t = typeof info?.ends === 'string' ? Date.parse(info.ends) : NaN;
  return t >= 1577836800000 && t <= 4102444800000 ? t : null;
}
export const sessionPast = (info, now = Date.now()) => { const t = sessionEnds(info); return t != null && t <= now; };

// Markups that go to the session: everything but drafts and PlanMark's own temporary items.
const shared = (it) => it && it.id && it.id !== 'draft' && !String(it.type || '').startsWith('__');
export function itemMap(items) {
  const m = new Map();
  for (const it of items) if (shared(it)) m.set(it.id, JSON.stringify(it));
  return m;
}

// What changed between what the session last knew (a map from itemMap) and the markups now.
export function diffItems(before, items) {
  const now = itemMap(items);
  const puts = [];
  const dels = [];
  for (const [id, json] of now) if (before.get(id) !== json) puts.push(JSON.parse(json));
  for (const id of before.keys()) if (!now.has(id)) dels.push(id);
  return { puts, dels, now };
}

// A clock that never runs behind what it has seen, so a change made after seeing someone's change
// sorts after it even if the two computers' clocks disagree (a computer set fast is followed, so its
// changes can still be changed after). Times are followed only up to FOLLOW ahead, and a line more
// than FAR_AHEAD ahead is refused: following can never push this clock past where another computer
// (up to FAR_AHEAD - FOLLOW slower) would refuse it. A computer off by more is too wrong to follow.
export const FOLLOW = 12 * 60 * 60000;
export const FAR_AHEAD = 24 * 60 * 60000;
export const tooFar = (t) => !Number.isFinite(t) || t > Date.now() + FAR_AHEAD;
export class Clock {
  constructor() { this.last = 0; }
  see(t) { if (!tooFar(t) && t > this.last) this.last = Math.min(t, Date.now() + FOLLOW); }
  next() { this.last = Math.max(Date.now(), this.last + 1); return this.last; }
}

// (r: a change sent again on a later visit, under a new client id, keeps its place in the order: everyone
// must settle on the same one, also those who have it already, or one made at the same moment)
export const revOf = (o) => o.r || [o.t, o.c, o.s];
export const sameRev = (a, b) => !!a && !!b && a[0] === b[0] && a[1] === b[1] && a[2] === b[2];
export function later(a, b) { // is rev a after rev b?
  if (!b) return true;
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] > b[i];
  return false;
}
export const compareOps = (a, b) => (later(revOf(a), revOf(b)) ? 1 : later(revOf(b), revOf(a)) ? -1 : 0);

// A line that looks like one: a time between 2020 and 2100 and not far ahead, a short client id, a
// whole sequence number, a name and (for chat) text of sane length, a known kind, and a markup no
// deeper than a markup ever is. (Each field the same type on every line, so ordering always compares
// like with like.)
const KINDS = new Set(['put', 'del', 'here', 'join', 'leave', 'chat', 'saved', 'end', 'drop']); // (drop: a project drawing's held-back change sorted out, for everyone)
export const MAX_LINE = 256 << 10; // a line (a markup's JSON), at most
const depthOk = (o, d = 0) => (d > 16 ? false : o && typeof o === 'object' ? Object.values(o).every((v) => depthOk(v, d + 1)) : true);
export function validLine(o) {
  if (!o || typeof o !== 'object' || Array.isArray(o)) return false;
  if (!(Number.isFinite(o.t) && o.t >= 1577836800000 && o.t <= 4102444800000) || tooFar(o.t)) return false;
  if (typeof o.c !== 'string' || !o.c || o.c.length > 64 || !Number.isInteger(o.s) || o.s < 0) return false;
  if (typeof o.u !== 'string' || o.u.length > 80 || !KINDS.has(o.k)) return false;
  if (o.r !== undefined && !(Array.isArray(o.r) && o.r.length === 3 && o.r[0] === o.t && typeof o.r[1] === 'string' && o.r[1] && o.r[1].length <= 64 && Number.isInteger(o.r[2]) && o.r[2] >= 0)) return false;
  if (o.k === 'chat' && (typeof o.text !== 'string' || o.text.length > 4000)) return false;
  if (o.k === 'del' && (typeof o.id !== 'string' || !o.id || o.id.length > 200)) return false;
  if (o.k === 'drop' && !(Array.isArray(o.of) && o.of.length <= 5000 && o.of.every((k) => typeof k === 'string' && k.length < 100))) return false;
  if (o.page !== undefined && !(Number.isInteger(o.page) && o.page >= 0 && o.page < 100000)) return false;
  if (o.k === 'put') {
    if (!o.item || typeof o.item !== 'object' || Array.isArray(o.item) || typeof o.item.id !== 'string' || !o.item.id || o.item.id.length > 200 || typeof o.item.type !== 'string') return false;
    if (!depthOk(o.item)) return false;
  }
  return true;
}

// Complete lines of a journal read from some offset: the ops, how many bytes were used (a line still
// being written is left for next time), and how many lines were damaged or refused. (The app's own
// read gives the exact byte count; `used` here is for text read whole.)
export function parseJournal(text) {
  const end = text.lastIndexOf('\n');
  if (end < 0) return { ops: [], used: 0, damaged: 0 };
  const ops = [];
  let damaged = 0;
  for (const line of text.slice(0, end).split('\n')) {
    if (!line.trim()) continue;
    if (line.length > MAX_LINE) { damaged++; continue; } // far bigger than any change
    try { const o = JSON.parse(line); if (validLine(o)) ops.push(o); else damaged++; } catch { damaged++; /* a damaged line: skipped, and counted */ }
  }
  return { ops, damaged, used: new TextEncoder().encode(text.slice(0, end + 1)).length };
}

// Applies markup changes (put / del), the later change to each markup winning. revs: Map(id -> rev of
// the change it last took). ok(item): whether a markup from someone else is one this document can take
// (a known kind, on one of its pages, that draws). Returns the changes that were taken: [{ op, before }]
// (before: the markup as it was, or null).
export function applyOps(items, ops, revs, ok = () => true) {
  const taken = [];
  const at = new Map(items.map((x, i) => [x.id, i]));
  let removed = false;
  for (const op of [...ops].sort(compareOps)) {
    if (op.k !== 'put' && op.k !== 'del') continue;
    const id = op.k === 'put' ? op.item?.id : op.id;
    if (!id || typeof id !== 'string') continue;
    if (tooFar(op.t)) continue; // a time no computer could have (see Clock)
    // A markup from someone else must look like one (not a draft or PlanMark's own temporary item).
    if (op.k === 'put' && !(shared(op.item) && typeof op.item.type === 'string' && (op.item.page === undefined || (Number.isInteger(op.item.page) && op.item.page >= 0)) && ok(op.item))) continue;
    const rev = revOf(op);
    if (!later(rev, revs.get(id))) continue;
    revs.set(id, rev);
    const i = at.get(id);
    const before = i !== undefined ? items[i] : null;
    // (from an older PlanMark, which doesn't know which of the PDF's layers a markup is on: the one it was on,
    // while it's still on a layer of that name)
    if (op.k === 'put' && before?.layerKey && !('layerKey' in op.item) && (before.layer || '') === (op.item.layer || '')) op.item.layerKey = before.layerKey;
    if (op.k === 'put') {
      if (i !== undefined) items[i] = op.item; else { at.set(id, items.length); items.push(op.item); }
    } else if (i !== undefined) { items[i] = null; at.delete(id); removed = true; }
    // (a deletion of a markup already gone here is still taken: undo steps that still hold it must
    // lose it too, or undoing would bring it back for everyone)
    taken.push({ op, before });
  }
  if (removed) { let k = 0; for (const x of items) if (x) items[k++] = x; items.length = k; }
  return taken;
}

// The same changes made to a saved list of markups (an undo step, as JSON), so undoing your own
// change never undoes someone else's. (Only each markup's last change matters.)
export function rebaseSnapshot(json, taken) {
  const last = new Map();
  for (const t of taken) last.set(t.op.k === 'put' ? t.op.item.id : t.op.id, t.op);
  const items = JSON.parse(json);
  const at = new Map(items.map((x, i) => [x.id, i]));
  for (const [id, op] of last) {
    const i = at.get(id);
    if (op.k === 'put') { if (i !== undefined) items[i] = op.item; else { at.set(id, items.length); items.push(op.item); } } else if (i !== undefined) { items[i] = null; at.delete(id); }
  }
  return JSON.stringify(items.filter(Boolean));
}

// ---- the record of a session ----
// A session's journals, read back as one timeline: [{ t, who, c, k, item?, before?, text?, page? }],
// oldest first, where `before` is the markup as it was before (for changes and deletions) and
// `added` says a put brought in a new markup (not one that was on the PDF before the session).
// Also who took part: [{ name, c, host, adds, changes, deletes, messages, first, last }].
// hostClient: the session's host (only its lines can say host, saved or end). Lines are counted once
// (a sync service's conflict copy of a journal repeats them), and so is a change sent again on a later visit.
// A "leave" has stay: how long that visit was (ms). quietBefore: a visit with no "leave" whose last line is
// from before then (PlanMark was closed, or the computer went to sleep) gets a "quiet" event at that line.
export function sessionRecord(ops, hostClient = null, { quietBefore = 0 } = {}) {
  const once = new Map();
  for (const o of ops) if (validLine(o)) once.set(`${o.c}:${o.s}`, o);
  for (const [key, o] of once) {
    const first = o.r && once.get(`${o.r[1]}:${o.r[2]}`);
    if (first && first !== o && first.t === o.t && first.k === o.k && (first.id || first.item?.id) === (o.id || o.item?.id)) once.delete(key);
  }
  const sorted = [...once.values()].sort(compareOps);
  const start = sorted.length ? sorted[0].t : 0;
  const seen = new Map();
  const events = [];
  const people = new Map();
  const inSince = new Map(); // client id → when that visit started (until it's left)
  // (hostClient: one id, or a Set of them: a host that carried on wrote under a new id)
  const isHost = (o) => !hostClient || (hostClient instanceof Set ? hostClient.has(o.c) : o.c === hostClient);
  const person = (o) => {
    if (!people.has(o.c)) people.set(o.c, { name: o.u, c: o.c, host: false, adds: 0, changes: 0, deletes: 0, messages: 0, first: o.t, last: o.t });
    const p = people.get(o.c);
    p.name = o.u || p.name;
    p.last = Math.max(p.last, o.t);
    return p;
  };
  for (const o of sorted) {
    const p = person(o);
    if (o.k === 'here') continue;
    if (o.k === 'join' && o.host && isHost(o)) p.host = true;
    if ((o.k === 'saved' || o.k === 'end') && !isHost(o)) continue;
    const e = { t: o.t, who: o.u, c: o.c, k: o.k };
    if (o.k === 'join') inSince.set(o.c, o.t);
    if (o.k === 'leave' && inSince.has(o.c)) { e.stay = o.t - inSince.get(o.c); inSince.delete(o.c); }
    if (o.k === 'put' && o.item?.id) {
      const before = seen.get(o.item.id) || null;
      // A markup from before the session (made earlier) counts as changed, not added.
      const old = !before && o.item.created && Date.parse(o.item.created) < start - 1000;
      Object.assign(e, { item: o.item, before, added: !before && !old });
      seen.set(o.item.id, o.item);
      if (e.added) p.adds++; else p.changes++;
    } else if (o.k === 'del') {
      Object.assign(e, { id: o.id, before: seen.get(o.id) || null });
      seen.delete(o.id);
      p.deletes++;
    } else if (o.k === 'chat') { e.text = o.text; p.messages++; } else if (!['join', 'leave', 'saved', 'end'].includes(o.k)) continue;
    events.push(e);
  }
  let quiet = false;
  for (const [c, since] of inSince) {
    const p = people.get(c);
    if (p.last < quietBefore) { events.push({ t: p.last, who: p.name, c, k: 'quiet', stay: p.last - since }); quiet = true; }
  }
  if (quiet) events.sort((a, b) => a.t - b.t);
  return { events, people: [...people.values()], start, end: sorted.length ? sorted[sorted.length - 1].t : 0 };
}

// A line as the record needs it (the whole markup isn't kept a second time).
export function recordLine(o) {
  const { item, got, noPictures, ...rest } = o;
  if (!item) return rest;
  const { id, type, page, subject, created } = item;
  const words = String(item.comment || item.text || '').trim().slice(0, 200);
  return { ...rest, item: { id, type, ...(page === undefined ? {} : { page }), ...(subject ? { subject } : {}), ...(created ? { created } : {}), ...(words ? { comment: words } : {}) } };
}

// The record's events (oldest first) as rows to read: one person's run of the same thing is one row
// ("added 6 counts"), and so are a markup's further changes right after it was added or changed. Each row is
// its last event, with ids: the markups it's about.
export const RECORD_RUN = 10 * 60000;
export function recordRows(events) {
  const rows = [];
  for (const e of events) {
    const id = e.item?.id || e.id;
    const last = rows[rows.length - 1];
    const it = e.item || e.before;
    if (id && last?.ids && last.c === e.c && e.t - last.t < RECORD_RUN) {
      const was = last.item || last.before;
      if (e.k === 'put' && last.k === 'put' && !e.added && last.ids.size === 1 && last.ids.has(id)) { last.t = e.t; last.item = e.item; continue; }
      if (e.k === last.k && !!e.added === !!last.added && was?.type === it?.type && was?.page === it?.page) {
        last.ids.add(id);
        Object.assign(last, { t: e.t, item: e.item, before: e.before });
        continue;
      }
    }
    rows.push(id ? { ...e, ids: new Set([id]) } : { ...e });
  }
  return rows;
}
