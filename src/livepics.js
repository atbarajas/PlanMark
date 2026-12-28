// The pictures in a live session (or a project's drawing): stamps from a picture or PDF, Snapshots,
// field photos.
//
// A markup only names its picture (its "asset"), and the journals (session.js) carry markups, so a
// picture travels beside them: in files of its own in the session's folder, written once by whoever
// placed it and read by everyone who has a markup that needs it.
//
//   pic-<key>-<i>of<n>.jsonl    piece i (from 1) of n; key: from the picture's id
//
// Each file is one line of JSON: { id, i, n, kind, name, size, sha256, data } (data: that piece of the
// bytes, base64). One line, under 2 MB, in a .jsonl file is what the Mac and Windows apps already read
// and write for a session, and what OneDrive takes in one request. PlanMark versions without this
// skip the files (their names aren't a journal's).
//
// Anyone who can write to the shared folder can write one of these: a picture is used only when every
// piece is there, they agree, the bytes match their SHA-256, and they look like the kind they say.

import { toBase64Bytes, fromBase64Bytes } from './stamps.js';

export const PIC_MAX = 60 << 20;      // bytes in one picture, at most
export const PIC_PIECE = 1350 * 1000; // bytes in one file (1.8 MB as base64: a line the apps read whole)
const KINDS = new Set(['pdf', 'png', 'jpg', 'photo']);

const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
const sha256 = async (bytes) => hex(await crypto.subtle.digest('SHA-256', bytes));

/** The pictures a markup needs: its artwork, and the photos attached to it. */
export function picturesOf(item) {
  const ids = [item?.asset, ...(Array.isArray(item?.photos) ? item.photos.map((p) => p?.id) : [])];
  return [...new Set(ids.filter((id) => typeof id === 'string' && id && id.length <= 200))];
}

// (ids differ by upper and lower case too, which file names can't on a Mac or Windows)
const keyOf = async (id) => (await sha256(new TextEncoder().encode(id))).slice(0, 32);
const pieceName = (key, i, n) => `pic-${key}-${i}of${n}.jsonl`;

/** A picture's files: [{ name, text }]. */
export async function pictureFiles({ id, kind, name, bytes }) {
  const key = await keyOf(id);
  const n = Math.max(1, Math.ceil(bytes.length / PIC_PIECE));
  const head = { id, n, kind, name: String(name || '').slice(0, 200), size: bytes.length, sha256: await sha256(bytes) };
  return Array.from({ length: n }, (_, k) => ({
    name: pieceName(key, k + 1, n),
    text: `${JSON.stringify({ ...head, i: k + 1, data: toBase64Bytes(bytes.subarray(k * PIC_PIECE, (k + 1) * PIC_PIECE)) })}\n`,
  }));
}

/** Writes a picture's files, except those already there (list: the folder's files, as sessionIO lists them). */
export async function writePicture(asset, list, write) {
  const there = new Map((list || []).map((f) => [f.name, f.size]));
  for (const f of await pictureFiles(asset)) {
    if (there.get(f.name) !== new TextEncoder().encode(f.text).length) await write(f.name, f.text);
  }
}

function looksLike(kind, b) {
  const at = (...sig) => sig.every((x, i) => b[i] === x);
  if (kind === 'png') return at(0x89, 0x50, 0x4e, 0x47);
  if (kind === 'pdf') return new TextDecoder('latin1').decode(b.subarray(0, 1024)).includes('%PDF-');
  return at(0xff, 0xd8, 0xff); // jpg, photo
}

/**
 * A picture from the folder's files: { id, kind, name, bytes }, or null when it isn't all there yet.
 * read(name): that file's text. tried: a Map this keeps, so files that turned out damaged are only
 * read again once they've changed. Throws when the folder can't be read just now.
 */
export async function readPicture(id, list, read, tried = new Map()) {
  const key = await keyOf(id);
  const sets = new Map(); // n → the pieces there of a set of n
  for (const f of list || []) {
    const m = !f.dir && /^pic-([0-9a-f]{32})-(\d{1,3})of(\d{1,3})\.jsonl$/.exec(f.name);
    if (!m || m[1] !== key) continue;
    const [i, n] = [+m[2], +m[3]];
    if (i < 1 || i > n || n > Math.ceil(PIC_MAX / PIC_PIECE)) continue;
    if (!sets.has(n)) sets.set(n, []);
    sets.get(n)[i - 1] = f;
  }
  for (const [n, files] of sets) {
    if (files.filter(Boolean).length < n) continue;
    const now = files.map((f) => `${f.size}@${f.mtime}`).join(' ');
    if (tried.get(`${key} ${n}`) === now) continue;
    const texts = [];
    for (const f of files) texts.push(await read(f.name));
    const got = await joinPieces(id, n, texts);
    if (got) return got;
    tried.set(`${key} ${n}`, now);
  }
  return null;
}

async function joinPieces(id, n, texts) {
  try {
    const pieces = texts.map((t) => JSON.parse(t));
    const { kind, name, size, sha256: sum } = pieces[0];
    if (!KINDS.has(kind) || !Number.isInteger(size) || size < 1 || size > PIC_MAX) return null;
    if (!pieces.every((p, k) => p.id === id && p.i === k + 1 && p.n === n && p.kind === kind && p.size === size && p.sha256 === sum && typeof p.data === 'string')) return null;
    const parts = pieces.map((p) => fromBase64Bytes(p.data));
    if (parts.reduce((t, p) => t + p.length, 0) !== size) return null;
    const bytes = new Uint8Array(size);
    let at = 0;
    for (const p of parts) { bytes.set(p, at); at += p.length; }
    if (!looksLike(kind, bytes) || (await sha256(bytes)) !== sum) return null;
    return { id, kind, name: typeof name === 'string' ? name.slice(0, 200) : '', bytes };
  } catch { return null; } // (not all of it synced yet, or not one of ours)
}
