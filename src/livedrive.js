// Live sessions in OneDrive, over Microsoft Graph (no OneDrive app or synced folder needed).
//
// The same files as a session in a synced folder (session.js): session.json, and one journal per
// person and visit, each written only by its owner. Here they live in a folder in the host's OneDrive
// (Apps › PlanMark › "<file> (live session …)"), with a copy of the PDF, shared by a link; everyone's
// PlanMark reads and writes that folder through Graph.
//
// A path here is "od:<drive id>:<folder item id>/<path in the folder>", and the same four operations
// as the app's own sessionIO (list, read, write, append) work on it, so the live session code
// (main.js) uses either without knowing which.
//
// Graph can't add to the end of a file: an "append" writes the journal again, whole. So it stays
// small, each journal is written in parts of at most PART_BYTES ("Riley-k3j9a8b7c6.jsonl", then
// "Riley-k3j9a8b7c6-p1.jsonl"…; each part is still that person's, by its name, see journalClient).
// The idea of parts is redcolumn's (apps/web/src/studio/drive/DriveSession.ts, Apache License 2.0,
// vendor/NOTICE-redcolumn.txt); this is PlanMark's own journal format.

import { graph, GraphError, slowedDown, waitWords } from './msgraph.js';

export const PART_BYTES = 192 << 10;
const UPLOAD_PIECE = 16 * 327680; // 5 MB: Graph wants pieces in multiples of 320 KB

export const isRemote = (p) => typeof p === 'string' && p.startsWith('od:');
const ID = /^[A-Za-z0-9!_.-]{1,200}$/;
export function remoteRoot(drive, item) {
  if (!ID.test(drive) || !ID.test(item)) throw new Error('Not a OneDrive folder PlanMark can use.');
  return `od:${drive}:${item}`;
}
export function parseRemote(p) {
  const m = /^od:([^:/]+):([^:/]+)((?:\/[^/]+)*)$/.exec(p || '');
  if (!m || !ID.test(m[1]) || !ID.test(m[2])) throw new Error('Not a live-session path.');
  const segs = m[3] ? m[3].slice(1).split('/') : [];
  if (segs.some((s) => s === '.' || s === '..' || /[\\:*?"<>|#%]/.test(s) || s.startsWith('.'))) throw new Error('Not a live-session path.');
  return { drive: m[1], item: m[2], segs };
}
// The Graph address of a path ("/drives/…/items/…" or "/drives/…/items/…:/a/b.json:").
export function graphAddr(p) {
  const { drive, item, segs } = parseRemote(p);
  const base = `/drives/${encodeURIComponent(drive)}/items/${encodeURIComponent(item)}`;
  return segs.length ? `${base}:/${segs.map(encodeURIComponent).join('/')}:` : base;
}

// How much access a session's folder needs: your own folder (you started it) or one shared with you.
const levels = new Map(); // "od:drive:item" → level
export function setRootLevel(root, level) { levels.set(root.split('/')[0], level); }
export const levelOf = (p) => levels.get(p.split('/')[0]) ?? 2;

const writers = new Map(); // journal path → { part, text } (what this visit has written to it)
const partName = (path, n) => (n ? path.replace(/\.jsonl$/, `-p${n}.jsonl`) : path);
const utf8 = (s) => new TextEncoder().encode(s);

/** The app's sessionIO, for a OneDrive path. opts.graph: the request function (tests pass their own). */
export async function driveIO(op, path, extra = {}, opts = {}) {
  // (these are small, but for pictures: one with no answer is given up on soon, and tried again, rather
  // than holding the session up for minutes)
  const timeout = /\/pic-[^/]*$/.test(path) ? 120 : 30;
  // (nor does it sit through a long wait Microsoft asks for: it's tried again too, and nothing is sent meanwhile)
  const patience = extra.patience ?? 30000;
  const g = (method, p, o = {}) => (opts.graph || graph)(method, p, { level: levelOf(path), timeout, patience, ...(extra.tries ? { tries: extra.tries } : {}), ...o });
  const addr = graphAddr(path);
  try {
    if (op === 'list') {
      const kids = [];
      for (let next = `${addr}/children?$top=999&$select=id,name,folder,size,lastModifiedDateTime`; next;) {
        const page = await g('GET', next);
        kids.push(...(page.value || []));
        next = page['@odata.nextLink'] || null;
      }
      return kids.map((x) => ({ name: x.name, dir: !!x.folder, size: x.size || 0, mtime: (Date.parse(x.lastModifiedDateTime) || 0) / 1000, id: x.id }));
    }
    if (op === 'read') {
      const bytes = await g('GET', `${addr}/content`, { raw: true });
      if (extra.from === undefined) return { text: new TextDecoder().decode(bytes), next: bytes.length, more: false };
      const from = Math.max(0, +extra.from || 0);
      if (from > bytes.length) return { reset: true };
      const rest = bytes.subarray(from);
      const end = rest.lastIndexOf(10); // only whole lines (as the app's own read)
      if (end < 0) return { text: '', next: from, more: false };
      return { text: new TextDecoder().decode(rest.subarray(0, end + 1)), next: from + end + 1, more: false };
    }
    if (op === 'write') {
      await g('PUT', `${addr}/content`, { body: utf8(extra.text || ''), headers: { 'Content-Type': 'text/plain' } });
      return true;
    }
    if (op === 'append') {
      const w = writers.get(path) || { part: 0, text: '' };
      let { part, text } = w;
      let next = text + (extra.text || '');
      if (text && utf8(next).length > PART_BYTES) { part++; next = extra.text || ''; } // a new part
      await g('PUT', `${graphAddr(partName(path, part))}/content`, { body: utf8(next), headers: { 'Content-Type': 'text/plain' } });
      writers.set(path, { part, text: next });
      return true;
    }
  } catch (err) {
    if (err instanceof GraphError && err.status === 404 && (op === 'read' || op === 'list')) return op === 'list' ? [] : null;
    throw err;
  }
  throw new Error(`Unknown session operation ${op}`);
}

/** That Microsoft has asked PlanMark to slow down, and when it tries again (null: it hasn't). after: only once it has gone on that many ms. */
export function slowText(after = 0, s = slowedDown()) {
  if (!s || Date.now() - s.since < after) return null;
  return `Microsoft asked PlanMark to slow down (too many requests to OneDrive). It tries again ${s.left > 0 ? `in ${waitWords(s.left)}` : 'now'}.`;
}

/** Why a session's files can't be written (or read) just now, in plain words. */
export function sessionTrouble(err, { remote = false, reading = false } = {}) {
  const kept = reading ? 'It\'s tried again every few seconds.' : 'Your changes are kept here and go as soon as it works.';
  if (!remote) return `Can't ${reading ? 'read' : 'write to'} the shared folder: check OneDrive is running. ${kept}`;
  const cant = reading ? 'The others\' changes can\'t come in' : 'Your changes can\'t be sent';
  const { status = 0, signIn = false } = err || {};
  const said = String(err?.message || err || '').trim().replace(/[.\s]+$/, '').slice(0, 200);
  if (signIn || status === 401) return `${cant}: sign in to Microsoft again (Preferences › Account). ${kept}`;
  if (status === 403) return `${cant}: OneDrive says you no longer have access to this session's folder. Ask the host to invite you again. ${kept}`;
  if (status === 404) return `${cant}: the session's folder isn't in OneDrive any more (moved or deleted). ${kept}`;
  if (status === 423 || status === 409) return `${cant} just now: OneDrive is busy with the session's file. ${kept}`;
  if (status === 507) return `${cant}: the host's OneDrive is full. ${kept}`;
  if (status === 429 || status >= 500) return `${cant} just now: OneDrive is busy. ${kept}`;
  return `${cant} just now${said ? ` (${said})` : ''}. Check your internet connection. ${kept}`;
}

// ---- starting and joining ----

// A file into a session folder (in pieces: a drawing set can be large). onProgress(0..1).
export async function uploadFile(root, name, bytes, { onProgress = () => {}, graph: g = graph } = {}) {
  const level = levelOf(root);
  const target = graphAddr(`${root}/${name}`);
  if (bytes.length <= 4 << 20) {
    const r = await g('PUT', `${target}/content`, { body: bytes, headers: { 'Content-Type': 'application/pdf' }, level });
    onProgress(1);
    return r;
  }
  const s = await g('POST', `${target}/createUploadSession`, { body: { item: { '@microsoft.graph.conflictBehavior': 'replace' } }, level });
  let last = null;
  for (let at = 0; at < bytes.length; at += UPLOAD_PIECE) {
    const piece = bytes.subarray(at, Math.min(bytes.length, at + UPLOAD_PIECE));
    last = await g('PUT', s.uploadUrl, { body: piece, headers: { 'Content-Range': `bytes ${at}-${at + piece.length - 1}/${bytes.length}` }, level });
    onProgress(Math.min(1, (at + piece.length) / bytes.length));
  }
  return last;
}

export const downloadFile = (root, name, { graph: g = graph } = {}) => g('GET', `${graphAddr(`${root}/${name}`)}/content`, { raw: true, level: levelOf(root) });

// A new session folder in my OneDrive's PlanMark folder: its root path and the drive.
export async function newSessionFolder(fileName, { graph: g = graph } = {}) {
  const app = await g('GET', '/me/drive/special/approot?$select=id,parentReference', { level: 0 });
  const drive = app.parentReference?.driveId;
  const stamp = new Date().toISOString().slice(0, 16).replace('T', ' ').replace(':', '.');
  const name = `${String(fileName || 'Drawing').replace(/\.pdf$/i, '').replace(/[\\/:*?"<>|#%]+/g, ' ').trim().slice(0, 80) || 'Drawing'} (live session ${stamp})`;
  const f = await g('POST', `/drives/${encodeURIComponent(drive)}/items/${encodeURIComponent(app.id)}/children`, {
    body: { name, folder: {}, '@microsoft.graph.conflictBehavior': 'rename' }, level: 0,
  });
  const root = remoteRoot(drive, f.id);
  setRootLevel(root, 1);
  return { root, name: f.name || name };
}

// Takes away a session folder that was just made here, when the session couldn't be started (it goes to the recycle bin).
export const dropFolder = (root, { graph: g = graph } = {}) => g('DELETE', graphAddr(root), { level: 1 });

// A link people in the company can open (and write with), for inviting them.
export async function shareLink(root, { graph: g = graph } = {}) {
  const r = await g('POST', `${graphAddr(root)}/createLink`, { body: { type: 'edit', scope: 'organization' }, level: 1 });
  return r.link?.webUrl || '';
}

// A link someone sent: the session folder it points to (Graph remembers the link was used, so the
// folder stays open to this person).
export async function openShared(url, { graph: g = graph, shareIdFromUrl } = {}) {
  // (the first OneDrive / SharePoint link in what was pasted: pasted twice, or with words around it)
  const u = (/https:\/\/[^\s<>"']*?(?:sharepoint\.com|1drv\.ms|onedrive\.live\.com)\/[^\s<>"']*?(?=https:\/\/|[\s<>"']|$)/i.exec(String(url || '')) || [''])[0];
  if (!u) throw new Error('That isn\'t a OneDrive or SharePoint link.');
  const item = await g('GET', `/shares/${shareIdFromUrl(u)}/driveItem?$select=id,name,folder,parentReference`, { headers: { Prefer: 'redeemSharingLink' }, level: 2 });
  if (!item.folder) throw new Error('That link is to a file, not a shared PlanMark folder (a live session or a project).');
  const root = remoteRoot(item.parentReference?.driveId, item.id);
  setRootLevel(root, 2);
  return { root, name: item.name, link: u };
}

// Live sessions this person can join: ones they started (in their OneDrive's PlanMark folder) and
// folders people invited them to (shared with them). Newest first: [{ root, name, mine, by, when }].
// (OneDrive adds " 1" to the name of a second one started on the same PDF in the same minute)
export const findSessions = ({ graph: g = graph, known = [] } = {}) => findFolders({ graph: g, known, isMatch: (n) => /\(live session [^)]*\)( \d+)?$/.test(n || ''), phrase: '"live session"', fallback: 'Live session' });

// Folders this person can open, named so isMatch says yes: theirs (in their OneDrive's PlanMark
// folder), ones shared with them (Microsoft Search: phrase), and known ones (opened before here).
export async function findFolders({ graph: g = graph, known = [], isMatch, phrase, fallback = '' }) {
  const out = [];
  const isSession = isMatch;
  try {
    const app = await g('GET', '/me/drive/special/approot?$select=id,parentReference', { level: 0 });
    const drive = app.parentReference?.driveId;
    let next = `/drives/${encodeURIComponent(drive)}/items/${encodeURIComponent(app.id)}/children?$top=200&$select=id,name,folder,lastModifiedDateTime`;
    for (let k = 0; next && k < 5; k++) {
      const page = await g('GET', next, { level: 0 });
      for (const x of page.value || []) if (x.folder && isSession(x.name)) out.push({ root: remoteRoot(drive, x.id), name: x.name, mine: true, by: '', when: x.lastModifiedDateTime || '' });
      next = page['@odata.nextLink'] || null;
    }
  } catch { /* none of mine */ }
  // Shared with me: Microsoft retired the "shared with me" list (November 2026), so its search is used
  // instead: folders named as sessions that this person can open (theirs, or shared with them). A new
  // invitation can take a few minutes to show there; the invitation email's link always works.
  try {
    // (page by page, while Microsoft says there are more: up to 200)
    // (a page that fails ends the reading, keeping the pages already read)
    const containers = [];
    let more = false;
    let q = `${phrase} IsContainer:true`; // (folders only; if the search can't filter so, without it)
    for (let from = 0; ; from += 50) {
      if (from >= 1000) { more = true; break; } // (said in the list: paste the link for one not found)
      let cs;
      try {
        const r = await g('POST', '/search/query', {
          body: { requests: [{ entityTypes: ['driveItem'], query: { queryString: q }, from, size: 50, fields: ['id', 'name', 'parentReference', 'folder', 'lastModifiedDateTime', 'createdBy'] }] },
          level: 2,
        });
        cs = r.value?.[0]?.hitsContainers || [];
      } catch {
        if (from === 0 && q.includes('IsContainer')) { q = phrase; from = -50; continue; } // (the filter refused: without it)
        break; // (a later page failing keeps the pages already read)
      }
      if (from === 0 && q.includes('IsContainer') && !cs.some((c) => c.hits?.length)) { q = phrase; from = -50; continue; }
      containers.push(...cs);
      if (!cs.some((c) => c.moreResultsAvailable)) break;
    }
    out.more = more;
    for (const c of containers) {
      for (const h of c.hits || []) {
        const x = h.resource || {};
        const drive = x.parentReference?.driveId;
        if (!isSession(x.name) || !drive || !x.id) continue;
        let root;
        try { root = remoteRoot(drive, x.id); } catch { continue; }
        if (out.some((o) => o.root === root)) continue;
        out.push({ root, name: x.name, mine: false, by: x.createdBy?.user?.displayName || '', when: x.lastModifiedDateTime || '' });
      }
    }
  } catch { /* search not allowed or not available: the link still works */ }
  // And ones joined before on this computer (from a link), so they're there next time.
  for (const k of known) {
    if (!k?.root || out.some((o) => o.root === k.root)) continue;
    try { parseRemote(k.root); } catch { continue; }
    out.push({ root: k.root, name: k.name || fallback, mine: false, by: k.by || '', when: k.when || '' });
  }
  for (const s of out) setRootLevel(s.root, s.mine ? 1 : 2);
  const sorted = out.sort((a, b) => (b.when > a.when ? 1 : b.when < a.when ? -1 : 0));
  sorted.more = !!out.more;
  return sorted;
}

// Invites people (work emails) to a session folder: Microsoft emails them, and it shows in their
// Join list. Returns the emails it couldn't invite.
export async function invitePeople(root, emails, message = '', { graph: g = graph } = {}) {
  const list = [...new Set(emails.map((e) => e.trim()).filter((e) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e)))];
  if (!list.length) throw new Error('Type at least one work email address.');
  // One request per person: each one's answer is then theirs alone (a partial failure, 207, can't be
  // matched to people reliably when Microsoft names some by user id only).
  const sent = [];
  const failed = [];
  let why = '';
  for (const email of list) {
    try {
      const r = await g('POST', `${graphAddr(root)}/invite`, {
        body: { recipients: [{ email }], requireSignIn: true, sendInvitation: true, roles: ['write'], message: String(message).slice(0, 2000) },
        level: 1,
      });
      const err = (Array.isArray(r?.value) ? r.value : []).find((p) => p?.error)?.error;
      if (err) { failed.push(email); why ||= err.message || ''; } else sent.push(email);
    } catch (e) {
      // A sign-in needed: the rest wait (reported as not invited yet, with who did get invited).
      if (e?.signIn) return { sent, failed, why: why || e.message || '', pending: list.slice(list.indexOf(email)) };
      failed.push(email);
      why ||= e?.message || '';
    }
  }
  return { sent, failed, why, pending: [] };
}
