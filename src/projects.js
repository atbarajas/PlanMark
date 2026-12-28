// Projects in OneDrive: a folder of drawings that a team shares, with versions, check-out / check-in,
// a record of what everyone did, and who's looking at what.
//
// A project is a folder in its creator's OneDrive (Apps › PlanMark › "<name> (PlanMark project)"),
// shared by a link or by email invites. Nothing in it is ever written by two people: every piece of
// state is its own small file with one writer, and everyone's PlanMark builds the project from a
// listing of the folder (projectModel). The files:
//
//   project.json                  { v, app, name, owner, ownerKey, created } (the creator's)
//   d-<id>-r0001.pdf              a drawing's version 1, never changed afterwards
//   d-<id>-r0001.json             what it is: { v, id, n, name, size, sha256, at, by, key, comment, baked }
//                                 (written after its PDF: a version counts only once both are there)
//   lock-<id>.json                the drawing is checked out: { by, key, at, note }. Made with
//                                 "fail if it exists", so only one person can ever hold it
//   seal-<lock>.json              what a check-out ended in: { kind: 'checkin', n, sha256 } or
//                                 { kind: 'release' }. Made with "fail if it exists": a check-out ends
//                                 once, so a check-in and a release (or two check-ins from the same
//                                 check-out) can't both happen. A version made under a check-out counts
//                                 only if that check-out's seal names it; and a version counts only
//                                 as the one after the version it was made from (one per version)
//   edit-<rand>.json              a rename or delete: { id, name?, deleted?, by, key, at }, in the
//                                 order the drive made them
//   rec-<person>.json             that person's record: { entries: [{ id, at, who, kind, text, fid? }] }
//   here-<person>-<device>.json   who's looking at what: { name, key, fid, page, at }
//   m-<id>/                       the drawing's markup changes (the live-session journals, main.js)
//
// The idea of one-writer files, sidecars per version and per-person records is redcolumn's
// (apps/web/src/studio/projects, Apache License 2.0, vendor/NOTICE-redcolumn.txt); this is PlanMark's
// own format and code. The check-out lock is a single file made with conflictBehavior=fail (OneDrive
// refuses a second one at once), where redcolumn claims, waits and compares.

import { graph, GraphError } from './msgraph.js';
import { graphAddr, parseRemote, remoteRoot, setRootLevel } from './livedrive.js';

export const PROJECT_SUFFIX = ' (PlanMark project)';
export const HERE_EVERY = 20000;   // ms between "still here" writes while a project is open
export const HERE_GONE = 60000;    // ms after the last one: not shown any more
export const LOCK_STALE = 24 * 3600 * 1000; // a check-out older than this can be released by anyone
const UPLOAD_PIECE = 16 * 327680; // 5 MB (Graph wants multiples of 320 KB)
const REC_KEEP = 1000;            // entries kept in one person's record

const RE = {
  rev: /^d-([a-z0-9]{6,16})-r(\d{4,6})\.(pdf|json)$/,
  lock: /^lock-([a-z0-9]{6,16})\.json$/,
  seal: /^seal-([A-Za-z0-9_.-]{1,200})\.json$/,
  edit: /^edit-[a-z0-9]{6,24}\.json$/,
  rec: /^rec-([a-z0-9._-]{1,80})\.json$/,
  here: /^here-([a-z0-9._-]{1,160})\.json$/,
};
// A lock's file id as a name part (its seal-…json).
export const lockKey = (id) => String(id || '').replace(/[^A-Za-z0-9_.-]/g, '_').slice(0, 200);
const won = (w) => {
  const out = {};
  if (!w || typeof w !== 'object' || Array.isArray(w)) return out;
  for (const [k, v] of Object.entries(w)) if (Array.isArray(v) && v.length === 3 && Number.isFinite(v[0]) && typeof v[1] === 'string' && Number.isInteger(v[2])) out[k] = v;
  return out;
};
// A check-in that certainly didn't go in (refused, or its check-out ended otherwise): .rejected. Any
// other error (OneDrive out of reach…) leaves it unknown.
const no = (message) => Object.assign(new Error(message), { rejected: true });
export const isProjectName = (n) => typeof n === 'string' && n.endsWith(PROJECT_SUFFIX);
export const projectTitle = (n) => (isProjectName(n) ? n.slice(0, -PROJECT_SUFFIX.length) : String(n || ''));

// A person's key (their file names, and who holds a check-out): their email, else their name.
export function personKey(me) {
  const k = String(me?.email || me?.name || 'someone').toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^[-.]+|[-.]+$/g, '').slice(0, 80);
  return k || 'someone';
}
const rand = (n = 10) => Array.from(crypto.getRandomValues(new Uint8Array(n)), (b) => 'abcdefghijklmnopqrstuvwxyz0123456789'[b % 36]).join('');
export const newDrawingId = () => rand(10);
export const revName = (id, n, ext) => `d-${id}-r${String(n).padStart(4, '0')}.${ext}`;
const utf8 = (s) => new TextEncoder().encode(s);
export const sha256Hex = async (bytes) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].map((b) => b.toString(16).padStart(2, '0')).join('');
const str = (v, max = 300) => (typeof v === 'string' ? v.slice(0, max) : '');
const when = (v) => (typeof v === 'string' && Number.isFinite(Date.parse(v)) ? v : '');

// ---------- the model (from a listing and the JSON files read) ----------

/**
 * The project as everyone sees it.
 * items: the folder's listing [{ id, name, size, created, modified }] (created / modified: the drive's
 * own times, ISO). json: Map name → parsed contents (of the JSON files read). now: ms (for presence).
 * Answers { name, owner, ownerKey, created, drawings: [...], record: [...], here: [...] }.
 */
export function projectModel(items, json, { now = Date.now(), me = '' } = {}) {
  const byName = new Map(items.map((x) => [x.name, x]));
  const p = json.get('project.json') || {};
  const out = {
    name: str(p.name, 200) || '',
    owner: str(p.owner, 200), ownerKey: str(p.ownerKey, 80), created: when(p.created),
    drawings: [], record: [], here: [],
  };
  const drawings = new Map();
  const drawing = (id) => {
    if (!drawings.has(id)) drawings.set(id, { id, name: '', revs: [], lock: null, deleted: false, renamedAt: '' });
    return drawings.get(id);
  };
  const seals = new Map(); // lock key → how that check-out ended
  for (const x of items) { const m = RE.seal.exec(x.name); const v = m && json.get(x.name); if (v && (v.kind === 'checkin' || v.kind === 'release')) seals.set(m[1], v); }
  for (const x of items) {
    const m = RE.rev.exec(x.name);
    if (!m || m[3] !== 'json') continue;
    const pdf = byName.get(revName(m[1], +m[2], 'pdf'));
    const s = json.get(x.name);
    if (!pdf || !s || s.id !== m[1] || +s.n !== +m[2]) continue; // (a version counts once its PDF and its sidecar are there)
    if (s.lockId) { const sl = seals.get(lockKey(s.lockId)); if (!(sl?.kind === 'checkin' && sl.n === +m[2])) continue; } // (its check-out didn't end in it)
    drawing(m[1]).revs.push({
      n: +m[2], name: str(s.name, 200) || 'Drawing', size: +pdf.size || 0, sha256: /^[0-9a-f]{64}$/.test(s.sha256 || '') ? s.sha256 : '',
      at: when(s.at) || x.created || '', by: str(s.by, 200), key: str(s.key, 80), comment: str(s.comment, 500),
      baked: s.baked && typeof s.baked === 'object' ? s.baked : {}, pdf: pdf.name, pdfId: pdf.id,
      base: Number.isInteger(s.base) ? s.base : +m[2] - 1, pages: Array.isArray(s.pages) && s.pages.every(Number.isInteger) ? s.pages : null,
      won: won(s.won), lockId: str(s.lockId, 200), attempt: str(s.attempt, 40),
      dropped: Array.isArray(s.dropped) ? s.dropped.filter((k) => typeof k === 'string' && k.length < 100) : [], held: Array.isArray(s.held) ? s.held.filter((k) => typeof k === 'string' && k.length < 100) : [],
    });
  }
  for (const [id, d] of drawings) {
    // One version after each: a version counts only when it was made from the one before it.
    d.revs.sort((a, b) => a.n - b.n);
    const kept = [];
    for (const r of d.revs) if (!kept.length || r.base === kept[kept.length - 1].n) kept.push(r);
    d.revs = kept;
    if (!kept.length) { drawings.delete(id); continue; }
    d.name = kept[kept.length - 1].name;
  }
  // Renames and deletes, in the order the drive made them (each person's own; the last one wins).
  const edits = items.filter((x) => RE.edit.test(x.name) && json.get(x.name)).sort((a, b) => (a.created < b.created ? -1 : a.created > b.created ? 1 : a.name < b.name ? -1 : 1));
  for (const x of edits) {
    const e = json.get(x.name);
    const d = drawings.get(e.id);
    if (!d) continue;
    if (e.deleted === true) d.deleted = true;
    else if (e.deleted === false) d.deleted = false;
    if (str(e.name, 200).trim()) { d.name = str(e.name, 200).trim(); d.renamedAt = x.created; }
  }
  for (const x of items) {
    const m = RE.lock.exec(x.name);
    const d = m && drawings.get(m[1]);
    if (!d) continue;
    const l = json.get(x.name) || {};
    if (seals.has(lockKey(x.id))) { d.spentLock = { id: x.id, name: x.name }; continue; } // (it ended: a check-in or a release whose lock is still there)
    const at = when(l.at) || x.created || '';
    d.lock = { by: str(l.by, 200) || 'Someone', key: str(l.key, 80), at, note: str(l.note, 200), id: x.id, name: x.name, mine: !!me && str(l.key, 80) === me };
    d.lock.stale = now - (Date.parse(x.created || at) || now) > LOCK_STALE;
  }
  out.drawings = [...drawings.values()].sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }));
  for (const d of out.drawings) d.latest = d.revs[d.revs.length - 1];
  // Everyone's record, newest first.
  for (const x of items) {
    if (!RE.rec.test(x.name)) continue;
    for (const e of json.get(x.name)?.entries || []) {
      if (!e || typeof e !== 'object' || !when(e.at)) continue;
      out.record.push({ id: str(e.id, 40), at: e.at, who: str(e.who, 200) || 'Someone', kind: str(e.kind, 20), text: str(e.text, 600), fid: str(e.fid, 16) });
    }
  }
  out.record.sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0));
  // Who's here: written within HERE_GONE (by the drive's clock, so computers' clocks don't matter).
  for (const x of items) {
    if (!RE.here.test(x.name)) continue;
    const h = json.get(x.name);
    const seen = Date.parse(x.modified || '') || 0;
    if (!h || !h.name || now - seen > HERE_GONE || h.gone) continue;
    out.here.push({ name: str(h.name, 200), key: str(h.key, 80), fid: str(h.fid, 16), page: Number.isInteger(h.page) ? h.page : 0, file: x.name });
  }
  return out;
}

// Which JSON files need reading: ones not read yet, or changed since (by the drive's time).
export function toRead(items, cache) {
  return items.filter((x) => /\.json$/.test(x.name) && (x.name === 'project.json' || RE.rev.test(x.name) || RE.lock.test(x.name) || RE.edit.test(x.name) || RE.rec.test(x.name) || RE.here.test(x.name) || RE.seal.test(x.name)))
    .filter((x) => { const c = cache.get(x.name); return !c || c.modified !== x.modified || c.id !== x.id; });
}

// ---------- reading and writing the folder ----------

export function projectIO({ graph: g = graph } = {}) {
  const level = (root) => levelOf(root);
  const call = (method, path, o = {}) => g(method, path, { level: o.level ?? 1, ...o });
  const io = {
    async list(root) {
      const out = [];
      for (let next = `${graphAddr(root)}/children?$top=999&$select=id,name,size,file,folder,createdDateTime,lastModifiedDateTime`; next;) {
        const page = await call('GET', next, { level: level(root) });
        for (const x of page.value || []) out.push({ id: x.id, name: x.name, size: x.size || 0, dir: !!x.folder, created: x.createdDateTime || '', modified: x.lastModifiedDateTime || '' });
        next = page['@odata.nextLink'] || null;
      }
      return out;
    },
    async readJson(root, name) {
      try {
        const b = await call('GET', `${graphAddr(`${root}/${name}`)}/content`, { raw: true, level: level(root) });
        return JSON.parse(new TextDecoder().decode(b));
      } catch (e) { if (e instanceof GraphError && e.status === 404) return null; if (e instanceof SyntaxError) return null; throw e; }
    },
    // fail: refuse if it's there already (OneDrive answers 409).
    async writeJson(root, name, obj, { fail = false } = {}) {
      const q = fail ? '?@microsoft.graph.conflictBehavior=fail' : '';
      return call('PUT', `${graphAddr(`${root}/${name}`)}/content${q}`, { body: utf8(JSON.stringify(obj)), headers: { 'Content-Type': 'application/json' }, level: level(root) });
    },
    async remove(root, item) {
      if (!RE.lock.test(item.name) && !RE.here.test(item.name)) throw new Error('PlanMark only removes check-outs from a project.');
      try { await call('DELETE', `/drives/${encodeURIComponent(parseRemote(root).drive)}/items/${encodeURIComponent(item.id)}`, { level: level(root) }); } catch (e) { if (!(e instanceof GraphError && e.status === 404)) throw e; }
    },
    // A new file that must not replace one (a version): in pieces when it's large. onProgress(0..1).
    async uploadNew(root, name, bytes, onProgress = () => {}) {
      const target = graphAddr(`${root}/${name}`);
      if (bytes.length <= 4 << 20) {
        const r = await call('PUT', `${target}/content?@microsoft.graph.conflictBehavior=fail`, { body: bytes, headers: { 'Content-Type': 'application/pdf' }, level: level(root) });
        onProgress(1);
        return r;
      }
      const s = await call('POST', `${target}/createUploadSession`, { body: { item: { '@microsoft.graph.conflictBehavior': 'fail' } }, level: level(root) });
      let last = null;
      for (let at = 0; at < bytes.length; at += UPLOAD_PIECE) {
        const piece = bytes.subarray(at, Math.min(bytes.length, at + UPLOAD_PIECE));
        last = await call('PUT', s.uploadUrl, { body: piece, headers: { 'Content-Range': `bytes ${at}-${at + piece.length - 1}/${bytes.length}` }, level: level(root) });
        onProgress(Math.min(1, (at + piece.length) / bytes.length));
      }
      return last;
    },
    // A folder in the project (a drawing's markup changes), there already or made now.
    async folder(root, name) {
      try { await call('POST', `${graphAddr(root)}/children`, { body: { name, folder: {}, '@microsoft.graph.conflictBehavior': 'fail' }, level: level(root) }); } catch (e) { if (!(e instanceof GraphError && e.status === 409)) throw e; }
    },
    download: (root, name) => call('GET', `${graphAddr(`${root}/${name}`)}/content`, { raw: true, level: level(root) }),
  };
  return io;
}
const levels = new Map();
export function setProjectLevel(root, lv) { levels.set(root, lv); setRootLevel(root, lv); }
const levelOf = (root) => levels.get(String(root).split('/')[0]) ?? 2;

/**
 * One open project: keeps its listing and JSON files, and does what the Projects panel asks.
 * me: { name, email } (signed in). device: this computer's id. io: projectIO() (tests pass their own).
 */
export class Project {
  constructor(root, { me, device, io = projectIO(), now = () => Date.now() }) {
    parseRemote(root);
    Object.assign(this, { root, me, device, io, now, key: personKey(me), items: [], json: new Map(), cache: new Map(), model: null });
  }
  get who() { return this.me?.name || this.me?.email || 'Someone'; }

  // Reads the folder again (only the JSON files that changed). Answers the model.
  async refresh() {
    const items = (await this.io.list(this.root)).filter((x) => !x.dir);
    const need = toRead(items, this.cache);
    // (a few at a time)
    for (let i = 0; i < need.length; i += 6) {
      await Promise.all(need.slice(i, i + 6).map(async (x) => {
        const v = await this.io.readJson(this.root, x.name);
        this.cache.set(x.name, { id: x.id, modified: x.modified });
        if (v && typeof v === 'object') this.json.set(x.name, v); else this.json.delete(x.name);
      }));
    }
    const names = new Set(items.map((x) => x.name));
    for (const n of [...this.json.keys()]) if (!names.has(n)) { this.json.delete(n); this.cache.delete(n); }
    this.items = items;
    this.model = projectModel(items, this.json, { now: this.now(), me: this.key });
    if (!this.model.name) this.model.name = projectTitle(this.folderName || '') || 'Project';
    this.model.isOwner = !!this.model.ownerKey && this.model.ownerKey === this.key;
    return this.model;
  }
  drawing(id) { return this.model?.drawings.find((d) => d.id === id) || null; }

  // A line in my own record (never fails what it describes).
  async note(kind, text, fid = '') {
    const name = `rec-${this.key}.json`;
    try {
      const cur = (await this.io.readJson(this.root, name)) || {};
      const entries = Array.isArray(cur.entries) ? cur.entries : [];
      entries.push({ id: rand(8), at: new Date(this.now()).toISOString(), who: this.who, kind, text: String(text).slice(0, 600), ...(fid ? { fid } : {}) });
      await this.io.writeJson(this.root, name, { entries: entries.slice(-REC_KEEP) });
    } catch (e) { console.warn('Project record: not written', e); }
  }

  // A new drawing: its version 1. Answers its id.
  async addDrawing(fileName, bytes, { comment = '', onProgress } = {}) {
    const id = newDrawingId();
    const name = String(fileName || 'Drawing').replace(/[\\/:*?"<>|#%]+/g, ' ').trim().slice(0, 200) || 'Drawing';
    await this.writeVersion(id, 1, name, bytes, { comment: comment || 'Added', onProgress });
    await this.io.folder?.(this.root, `m-${id}`).catch(() => {}); // (its markup changes; made again on opening if this failed)
    await this.note('file', `added ${name}`, id);
    await this.refresh();
    return id;
  }
  // A version: its PDF, then its sidecar (the version counts from then on). base: the version it was
  // made from; pages: where each of base's pages went (-1: removed), null when not known (as they were).
  // before(): a last check just before the sidecar is written (throws to stop).
  // won: each markup's winning change in these bytes ({ id: [t, client, seq] }, deletions too), so a
  // late change older than it loses. lockId: the check-out it was made under.
  // held: markup changes kept back from it (couldn't be placed: "client:seq"), carried on until sorted out.
  // attempt: this check-in's own id (trying it again finds what it wrote).
  // dropped: held-back changes someone sorted out (placed or discarded): never held again.
  async writeVersion(id, n, name, bytes, { comment = '', baked = {}, won: w = {}, held = [], dropped = [], lockId = '', attempt = '', base = n - 1, pages = null, onProgress, uploaded = false, sided = false, before } = {}) {
    const sha256 = await sha256Hex(bytes);
    if (!uploaded) await this.io.uploadNew(this.root, revName(id, n, 'pdf'), bytes, onProgress);
    if (before) await before();
    if (sided) return; // (an earlier try wrote it)
    await this.io.writeJson(this.root, revName(id, n, 'json'), {
      v: 1, id, n, name, size: bytes.length, sha256, at: new Date(this.now()).toISOString(), by: this.who, key: this.key,
      comment: String(comment || `Version ${n}`).slice(0, 500), baked, won: w, base, ...(held.length ? { held } : {}), ...(dropped.length ? { dropped } : {}), ...(Array.isArray(pages) ? { pages } : {}), ...(lockId ? { lockId } : {}), ...(attempt ? { attempt } : {}), // (held and dropped never cut short: one left out would come back)
    }, { fail: true });
  }
  // A version number not used by any file of this drawing (a PDF whose sidecar never got written, an
  // earlier try that broke off, keeps its number), or that earlier try's own when it's these bytes
  // under this check-out (its PDF there: uploaded; its sidecar too: sided), so trying again finishes it.
  async nextVersion(id, d, bytes, lockId = '', attempt = '') {
    const re = new RegExp(`^d-${id}-r(\\d{4,6})\\.(pdf|json)$`);
    const files = this.items.map((x) => ({ x, m: re.exec(x.name) })).filter((f) => f.m);
    const sides = new Map(files.filter((f) => f.m[2] === 'json').map((f) => [+f.m[1], this.json.get(f.x.name)]));
    const sha = await sha256Hex(bytes);
    for (const { x, m } of files) {
      const n = +m[1];
      if (m[2] !== 'pdf' || n <= d.latest.n || x.size !== bytes.length) continue;
      const side = sides.get(n);
      if (side) { if (attempt && side.attempt === attempt && side.lockId === lockId && side.sha256 === sha) return { n, uploaded: true, sided: true }; continue; }
      if (!sides.has(n)) { try { if ((await sha256Hex(await this.io.download(this.root, x.name))) === sha) return { n, uploaded: true }; } catch { /* another's: skipped */ } }
    }
    return { n: Math.max(d.latest.n, ...files.map((f) => +f.m[1])) + 1, uploaded: false };
  }
  // Ends a check-out (once): answers how it ended, this time or before ({ kind, n }).
  async seal(lockId, body) {
    const name = `seal-${lockKey(lockId)}.json`;
    try {
      await this.io.writeJson(this.root, name, { ...body, by: this.who, at: new Date(this.now()).toISOString() }, { fail: true });
      return body;
    } catch (e) {
      if (!(e instanceof GraphError && e.status === 409)) throw e;
      const was = await this.io.readJson(this.root, name);
      if (!was?.kind) throw new Error('PlanMark couldn\'t read how the check-out ended: try again.');
      return was;
    }
  }

  // Check-out: only one person at a time (OneDrive refuses a second lock file). note: shown to others.
  async checkOut(id, note = '') {
    await this.refresh();
    const d = this.drawing(id);
    if (!d || d.deleted) throw new Error('That drawing isn\'t in the project any more.');
    if (d.lock) throw Object.assign(new Error(d.lock.mine ? 'You have it checked out already.' : `${d.lock.by} has it checked out.`), { lock: d.lock });
    if (d.spentLock) await this.io.remove(this.root, d.spentLock); // (a check-out that ended, its lock still there)
    try {
      await this.io.writeJson(this.root, `lock-${id}.json`, { by: this.who, key: this.key, at: new Date(this.now()).toISOString(), note: String(note).slice(0, 200) }, { fail: true });
    } catch (e) {
      if (e instanceof GraphError && e.status === 409) { await this.refresh(); const l = this.drawing(id)?.lock; throw Object.assign(new Error(`${l?.by || 'Someone'} checked it out just now.`), { lock: l }); }
      throw e;
    }
    await this.note('checkout', `checked out ${d.name}${note ? ` (${note})` : ''}`, id);
    await this.refresh();
  }
  // A check-out given back: sealed as released (unless it ended in a check-in first), then its lock
  // removed (if that fails, the seal already says it's over).
  async giveBack(lock) {
    await this.seal(lock.id, { kind: 'release' });
    try { await this.io.remove(this.root, { id: lock.id, name: lock.name }); } catch (e) { console.warn('Project: lock not removed (it has ended all the same)', e); }
  }
  // Undo my check-out, or release someone else's (the owner, or anyone once it's a day old). lockId:
  // the check-out that was confirmed (refused if it's another by now).
  async release(id, { force = false, lockId = null } = {}) {
    await this.refresh();
    const d = this.drawing(id);
    if (!d?.lock) return;
    if (lockId && d.lock.id !== lockId) throw new Error(`The check-out changed meanwhile (${d.lock.mine ? 'you' : d.lock.by} ${d.lock.mine ? 'have' : 'has'} it now), so nothing was released.`);
    if (!d.lock.mine) {
      if (!force) throw new Error(`${d.lock.by} has it checked out.`);
      if (!this.model.isOwner && !d.lock.stale) throw new Error('Only the project\'s owner can release someone else\'s check-out (anyone can once it\'s a day old).');
    }
    await this.giveBack(d.lock);
    await this.note('checkout', d.lock.mine ? `undid the check-out of ${d.name}` : `released ${d.lock.by}'s check-out of ${d.name}`, id);
    await this.refresh();
  }
  // Check-in: a new version from bytes. lockId and base: the check-out and the version the bytes were
  // made from: both must still be the drawing's (a check-out released and taken again, or a version
  // checked in meanwhile, refuse it). baked: the markup changes already in these bytes ({ client: last
  // seq }); won, held, pages: see writeVersion. The check-out's seal decides: the version counts only
  // if the check-out ends in it (not in a release, or another check-in from the same check-out). A
  // check-in that can't be confirmed says so; checking the same bytes in again finishes that one.
  // attempt: this check-in's id. Trying the same check-in again (the same attempt, bytes and everything
  // else: the caller keeps them) finishes it: its PDF and sidecar are found, and one that went in
  // answers its number.
  async checkIn(id, bytes, { comment = '', baked = {}, won: w = {}, held = [], dropped = [], onProgress, lockId = null, base = null, pages = null, attempt = '', onWarning = () => {} } = {}) {
    const sha = await sha256Hex(bytes);
    const check = async () => {
      await this.refresh();
      const d = this.drawing(id);
      if (!d) throw no('That drawing isn\'t in the project any more.');
      // (this check-in, tried before, went through)
      const went = attempt && d.revs.find((r) => r.attempt === attempt);
      if (went) return { d, done: went.n };
      if (!d.lock?.mine) throw no(d.lock ? `${d.lock.by} has it checked out now.` : 'Check it out first (someone may have released your check-out).');
      if (lockId && d.lock.id !== lockId) throw no('Your check-out was released and taken again since this copy was made, so it isn\'t checked in (it may be missing someone\'s version). Nothing was replaced.');
      if (base != null && d.latest.n !== base) throw no(`Version ${d.latest.n} was checked in since this copy was made (from version ${base}), so it isn't checked in over it. Nothing was replaced.`);
      return { d };
    };
    const first = await check();
    if (first.done) return first.done;
    const { d } = first;
    const lock = d.lock;
    const { n, uploaded, sided } = await this.nextVersion(id, d, bytes, lock.id, attempt);
    try {
      await this.writeVersion(id, n, d.name, bytes, {
        comment, baked, won: w, held, dropped, lockId: lock.id, attempt, base: d.latest.n, pages, onProgress, uploaded, sided,
        before: async () => { const c = await check(); if (c.done) throw Object.assign(new Error('in already'), { done: c.done }); },
      });
    } catch (e) {
      if (e.done) return e.done;
      if (e instanceof GraphError && e.status === 409) throw no(`Version ${n} is there already: someone checked in at the same moment. Nothing was replaced.`);
      throw e;
    }
    // The seal: the one thing that decides whether it went in.
    let sealed;
    try { sealed = await this.seal(lock.id, { kind: 'checkin', n, sha256: sha, ...(attempt ? { attempt } : {}) }); } catch (e) {
      // (the answer may be what was lost: the seal is read once more)
      sealed = await this.io.readJson(this.root, `seal-${lockKey(lock.id)}.json`).catch(() => null);
      if (!sealed?.kind) throw Object.assign(new Error(`PlanMark couldn't confirm the check-in just now (${e.message || e}). It may have gone in: Finish check-in (Projects panel) completes it rather than adding another (a checked-out copy stays open meanwhile).`), { unconfirmed: true });
    }
    if (!(sealed.kind === 'checkin' && sealed.n === n)) {
      throw no(sealed.kind === 'release' ? 'Your check-out was released before this was checked in, so it wasn\'t checked in (nothing was replaced).' : `Your check-out was used for another check-in first (version ${sealed.n}), so this one wasn't checked in.`);
    }
    // In. From here on nothing undoes it or says it failed.
    try { await this.io.remove(this.root, { id: lock.id, name: lock.name }); } catch (e) { onWarning(`Version ${n} is checked in. (Its check-out's lock file couldn't be removed, ${e.message || e}: it's over all the same.)`); }
    await this.note('checkin', `checked in ${d.name}, version ${n}${comment ? `: ${comment}` : ''}`, id);
    try { await this.refresh(); } catch { /* read again next time */ }
    return n;
  }
  async open(id, n) {
    const d = this.drawing(id);
    const r = d?.revs.find((x) => x.n === (n ?? d.latest.n));
    if (!r) throw new Error('That version isn\'t there.');
    const bytes = await this.io.download(this.root, r.pdf);
    if (r.sha256 && (await sha256Hex(bytes)) !== r.sha256) throw new Error('That version didn\'t arrive whole (try again).');
    return { bytes, rev: r, drawing: d };
  }
  // An older version back on top, as a new version (check-out, check-in).
  // baked: every markup change made on the drawing so far (the caller reads them), so the restored
  // version is exactly version n, with nothing made since replayed on top of it.
  // attempt: as for checkIn (trying the same restore again finishes it, never a second version).
  async restore(id, n, { baked = {}, won: w = {}, held = [], dropped = [], attempt = '', onWarning } = {}) {
    await this.refresh();
    const went = attempt && this.drawing(id)?.revs.find((r) => r.attempt === attempt);
    if (went) return went.n;
    const { bytes, drawing: d } = await this.open(id, n);
    if (!d.lock?.mine) {
      try { await this.checkOut(id, `Restoring version ${n}`); } catch (e) { if (e.lock) throw no(e.message); throw e; } // (someone else has it: certainly not restored)
    }
    const now = this.drawing(id);
    return this.checkIn(id, bytes, { comment: `Restored version ${n}`, baked, won: w, held, dropped, attempt, lockId: now.lock?.id, base: now.latest.n, onWarning });
  }
  async edit(id, change) {
    const d = this.drawing(id);
    if (!d) throw new Error('That drawing isn\'t in the project any more.');
    if (change.deleted && d.lock && !d.lock.mine) throw new Error(`${d.lock.by} has it checked out.`);
    await this.io.writeJson(this.root, `edit-${rand(12)}.json`, { id, ...change, by: this.who, key: this.key, at: new Date(this.now()).toISOString() }, { fail: true });
    await this.note('file', change.deleted ? `removed ${d.name}` : change.deleted === false ? `put back ${d.name}` : `renamed ${d.name} to ${change.name}`, id);
    await this.refresh();
  }
  rename(id, name) { const n = String(name || '').replace(/[\\/:*?"<>|#%]+/g, ' ').trim().slice(0, 200); if (!n) throw new Error('Type a name.'); return this.edit(id, { name: n }); }
  remove(id) { return this.edit(id, { deleted: true }); }
  putBack(id) { return this.edit(id, { deleted: false }); }

  // Who's looking at what: fid '' and page 0 when only the project is open; gone when closing it.
  async here(fid = '', page = 0, gone = false) {
    const name = `here-${this.key}-${String(this.device).toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 40) || 'pc'}.json`;
    await this.io.writeJson(this.root, name, { name: this.who, key: this.key, fid, page, at: new Date(this.now()).toISOString(), ...(gone ? { gone: true } : {}) });
  }
}

// ---------- creating, opening, finding ----------

export async function createProject(name, me, { graph: g = graph } = {}) {
  const title = String(name || '').replace(/[\\/:*?"<>|#%]+/g, ' ').trim().slice(0, 120);
  if (!title) throw new Error('Type a name for the project.');
  const app = await g('GET', '/me/drive/special/approot?$select=id,parentReference', { level: 0 });
  const drive = app.parentReference?.driveId;
  const f = await g('POST', `/drives/${encodeURIComponent(drive)}/items/${encodeURIComponent(app.id)}/children`, {
    body: { name: `${title}${PROJECT_SUFFIX}`, folder: {}, '@microsoft.graph.conflictBehavior': 'rename' }, level: 0,
  });
  const root = remoteRoot(drive, f.id);
  setProjectLevel(root, 1);
  const io = projectIO({ graph: g });
  await io.writeJson(root, 'project.json', { v: 1, app: 'planmark', name: title, owner: me?.name || me?.email || '', ownerKey: personKey(me), created: new Date().toISOString() });
  return { root, name: title, folder: f.name };
}

// Is this folder a project? (its project.json)
export async function isProject(root, { graph: g = graph } = {}) {
  const p = await projectIO({ graph: g }).readJson(root, 'project.json');
  return !!(p && p.app === 'planmark' && p.v === 1);
}

// A page of version `from` on version `to` (-1: it's gone, or where it went isn't known: a version in
// between that doesn't say where its pages went, a PDF from disk or a restore). revs: the drawing's
// versions ({ n, base, pages }).
export function mapPage(page, from, to, revs) {
  if (!Number.isInteger(page) || from >= to) return page;
  const byN = new Map(revs.map((r) => [r.n, r]));
  const chain = [];
  for (let n = to; n > from;) {
    const r = byN.get(n);
    if (!r) break;
    chain.unshift(r);
    if (!(r.base < n)) break;
    n = r.base;
  }
  if (!chain.length || chain[0].base !== from) return -1; // (the versions in between aren't all there)
  let p = page;
  for (const r of chain) {
    if (r.base < from) return -1; // (made from an earlier version than the change: its pages aren't the change's)
    if (!r.pages) return -1; // (not known)
    p = p >= 0 && p < r.pages.length ? r.pages[p] : -1;
    if (p < 0) return -1;
  }
  return p;
}

// Is where version `from`'s pages went in version `to` known (every version in between says)? A
// deletion made on an earlier version goes through only then.
export function pagesKnown(from, to, revs) {
  if (from >= to) return from === to;
  const byN = new Map(revs.map((r) => [r.n, r]));
  for (let n = to; n > from;) {
    const r = byN.get(n);
    if (!r || !r.pages || r.base < from || !(r.base < n)) return false;
    n = r.base;
  }
  return true;
}
