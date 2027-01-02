// A live session with files of its own: one or more PDFs loaded into it, as copies. The PDFs they were loaded
// from stay as they are until the host finishes the session, and then says where the finished ones go.
//
// It's one folder in the host's OneDrive, shared by a link:
//
//   session-files.json        the session: { v, app, id, name?, ends?, host, started, finished?, files: [{ id, sid, name,
//                             pages }] }. Only the host's computer writes it
//   f-<id>/                   each file's own live session (session.js), on that copy: the same as one started in
//                             OneDrive on a single PDF, so everything about joining, catching up, changes that come
//                             late and ending is the same for each of them
//   f-<id>/drawing.pdf        the copy, as it was loaded: never changed afterwards
//   f-<id>/session.json       that session, with set: the id in session-files.json
//   f-<id>/saved.pdf          the same PDF with everyone's changes, as the host last saved it
//
// An older PlanMark doesn't find a session.json in the folder, and says the link isn't to a live session.

import { validSessionId } from './session.js';

export const FILES_NAME = 'session-files.json';
export const SAVED_NAME = 'saved.pdf';
export const MAX_FILES = 50;

const str = (v, max = 200) => (typeof v === 'string' ? v.slice(0, max) : '');
const time = (v) => (typeof v === 'string' && Number.isFinite(Date.parse(v)) ? v : undefined);
export const validFileId = (id) => typeof id === 'string' && /^f-[a-z0-9]{6,16}$/.test(id);
export const newFileId = () => `f-${Array.from(crypto.getRandomValues(new Uint8Array(8)), (b) => 'abcdefghijklmnopqrstuvwxyz0123456789'[b % 36]).join('')}`;

// session-files.json as it may be used (its ids name folders, its names are shown), or null. newer: it's from a
// later PlanMark that writes it another way.
export function readFiles(text) {
  let x;
  try { x = JSON.parse(text); } catch { return null; }
  if (!x || x.app !== 'planmark' || !validSessionId(x.id) || typeof x.host !== 'string' || !Array.isArray(x.files)) return null;
  if (x.v !== 1) return { newer: true };
  const files = [];
  for (const f of x.files.slice(0, MAX_FILES)) {
    if (!validFileId(f?.id) || !validSessionId(f.sid) || files.some((y) => y.id === f.id)) continue;
    files.push({ id: f.id, sid: f.sid, name: str(f.name) || 'Drawing.pdf', pages: Number.isInteger(f.pages) && f.pages > 0 ? f.pages : null });
  }
  const out = { v: 1, app: 'planmark', id: x.id, host: str(x.host, 120), started: time(x.started), files };
  if (str(x.name, 120).trim()) out.name = str(x.name, 120);
  if (time(x.ends)) out.ends = x.ends;
  if (time(x.finished)) out.finished = x.finished;
  return out;
}

// A name for one more file: as it is, or with a number when there's one of that name already (capitals aside).
export function freeName(name, taken) {
  const have = new Set([...taken].map((n) => n.toLowerCase()));
  const clean = String(name || 'Drawing.pdf').replace(/[\\/:*?"<>|]+/g, ' ').slice(0, 180);
  if (!have.has(clean.toLowerCase())) return clean;
  const base = clean.replace(/\.pdf$/i, '');
  for (let n = 2; ; n++) { const next = `${base} (${n}).pdf`; if (!have.has(next.toLowerCase())) return next; }
}

// Where the finished PDF goes when the one it was loaded from has changed since: next to it, the nth try.
export const besidePath = (path, n = 1) => `${path.replace(/\.pdf$/i, '')} - from session${n > 1 ? ` (${n})` : ''}.pdf`;

// Several files' records as one: each event (or row) says which file it's on.
export const joinRecords = (parts) => parts.flatMap(({ file, events }) => events.map((e) => ({ ...e, file }))).sort((a, b) => a.t - b.t);
