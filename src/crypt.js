// Password-protected PDFs (the standard security handler: RC4 40/128, AES-128 and AES-256).
//
// pdf-lib can't read encrypted files, so PlanMark decrypts a protected PDF as it opens it, works on
// the plain copy in memory, and encrypts it again with the same settings (same passwords and
// permissions, same file key) when it saves. The author's permissions are kept and honoured.
//
// decryptPdf(bytes, password) -> { bytes, crypt }   (throws PasswordError if a password is needed)
// encryptPdf(bytes, crypt)    -> bytes
// checkOwnerPassword(crypt, password) -> true if it's the permissions (owner) password
import {
  PDFDocument, PDFParser, PDFObjectStreamParser, PDFContext, PDFWriter, PDFObjectCopier,
  PDFDict, PDFArray, PDFName, PDFNumber, PDFString, PDFHexString, PDFRawStream, PDFRef,
} from '../vendor/pdf-lib.esm.min.js';
import { wholeXref } from './xref.js';

export class PasswordError extends Error {
  constructor(wrong) {
    super(wrong ? 'That password isn\'t right.' : 'This PDF needs a password to open.');
    this.name = 'PasswordError';
    this.wrong = wrong;
  }
}

// ---------- MD5, RC4, AES (synchronous: they run inside pdf-lib's parser) ----------

const MD5_S = [7, 12, 17, 22, 5, 9, 14, 20, 4, 11, 16, 23, 6, 10, 15, 21];
const MD5_K = Array.from({ length: 64 }, (_, i) => (Math.abs(Math.sin(i + 1)) * 2 ** 32) >>> 0);
export function md5(data) {
  const n = data.length;
  const len = ((n + 8) >> 6 << 6) + 64;
  const buf = new Uint8Array(len);
  buf.set(data);
  buf[n] = 0x80;
  const dv = new DataView(buf.buffer);
  dv.setUint32(len - 8, (n * 8) >>> 0, true);
  dv.setUint32(len - 4, Math.floor(n / 2 ** 29), true);
  let a0 = 0x67452301, b0 = 0xefcdab89, c0 = 0x98badcfe, d0 = 0x10325476;
  const m = new Uint32Array(16);
  for (let off = 0; off < len; off += 64) {
    for (let i = 0; i < 16; i++) m[i] = dv.getUint32(off + i * 4, true);
    let a = a0, b = b0, c = c0, d = d0;
    for (let i = 0; i < 64; i++) {
      let f, g;
      if (i < 16) { f = (b & c) | (~b & d); g = i; }
      else if (i < 32) { f = (d & b) | (~d & c); g = (5 * i + 1) & 15; }
      else if (i < 48) { f = b ^ c ^ d; g = (3 * i + 5) & 15; }
      else { f = c ^ (b | ~d); g = (7 * i) & 15; }
      const t = d;
      d = c;
      c = b;
      const x = (a + f + MD5_K[i] + m[g]) >>> 0;
      const s = MD5_S[(i >> 4) * 4 + (i & 3)];
      b = (b + ((x << s) | (x >>> (32 - s)))) >>> 0;
      a = t;
    }
    a0 = (a0 + a) >>> 0; b0 = (b0 + b) >>> 0; c0 = (c0 + c) >>> 0; d0 = (d0 + d) >>> 0;
  }
  const out = new Uint8Array(16);
  const ov = new DataView(out.buffer);
  [a0, b0, c0, d0].forEach((v, i) => ov.setUint32(i * 4, v, true));
  return out;
}

export function rc4(key, data) {
  const s = new Uint8Array(256);
  for (let i = 0; i < 256; i++) s[i] = i;
  for (let i = 0, j = 0; i < 256; i++) {
    j = (j + s[i] + key[i % key.length]) & 255;
    [s[i], s[j]] = [s[j], s[i]];
  }
  const out = new Uint8Array(data.length);
  for (let k = 0, i = 0, j = 0; k < data.length; k++) {
    i = (i + 1) & 255;
    j = (j + s[i]) & 255;
    [s[i], s[j]] = [s[j], s[i]];
    out[k] = data[k] ^ s[(s[i] + s[j]) & 255];
  }
  return out;
}

const SBOX = new Uint8Array(256);
const INV_SBOX = new Uint8Array(256);
{
  const rotl = (x, s) => ((x << s) | (x >> (8 - s))) & 255;
  let p = 1, q = 1;
  do {
    p = (p ^ (p << 1) ^ (p & 0x80 ? 0x1b : 0)) & 255;
    q ^= q << 1; q &= 255;
    q ^= q << 2; q &= 255;
    q ^= q << 4; q &= 255;
    if (q & 0x80) q ^= 0x09;
    SBOX[p] = q ^ rotl(q, 1) ^ rotl(q, 2) ^ rotl(q, 3) ^ rotl(q, 4) ^ 0x63;
  } while (p !== 1);
  SBOX[0] = 0x63;
  for (let i = 0; i < 256; i++) INV_SBOX[SBOX[i]] = i;
}
const xt = (b) => ((b << 1) ^ (b & 0x80 ? 0x1b : 0)) & 255;
const gmul = (a, b) => { let r = 0; while (b) { if (b & 1) r ^= a; a = xt(a); b >>= 1; } return r; };

function expandKey(key) {
  const nk = key.length / 4, rounds = nk + 6;
  const w = new Uint8Array(16 * (rounds + 1));
  w.set(key);
  let rcon = 1;
  for (let i = nk; i < 4 * (rounds + 1); i++) {
    let t = w.slice((i - 1) * 4, i * 4);
    if (i % nk === 0) {
      t = Uint8Array.of(SBOX[t[1]] ^ rcon, SBOX[t[2]], SBOX[t[3]], SBOX[t[0]]);
      rcon = xt(rcon);
    } else if (nk > 6 && i % nk === 4) t = t.map((b) => SBOX[b]);
    for (let j = 0; j < 4; j++) w[i * 4 + j] = w[(i - nk) * 4 + j] ^ t[j];
  }
  return { w, rounds };
}

function encryptBlock({ w, rounds }, s) {
  for (let i = 0; i < 16; i++) s[i] ^= w[i];
  for (let r = 1; r <= rounds; r++) {
    for (let i = 0; i < 16; i++) s[i] = SBOX[s[i]];
    // shift rows (state is column-major: s[col*4 + row])
    let t = s[1]; s[1] = s[5]; s[5] = s[9]; s[9] = s[13]; s[13] = t;
    t = s[2]; s[2] = s[10]; s[10] = t; t = s[6]; s[6] = s[14]; s[14] = t;
    t = s[15]; s[15] = s[11]; s[11] = s[7]; s[7] = s[3]; s[3] = t;
    if (r < rounds) {
      for (let c = 0; c < 16; c += 4) {
        const [a0, a1, a2, a3] = [s[c], s[c + 1], s[c + 2], s[c + 3]];
        s[c] = xt(a0) ^ xt(a1) ^ a1 ^ a2 ^ a3;
        s[c + 1] = a0 ^ xt(a1) ^ xt(a2) ^ a2 ^ a3;
        s[c + 2] = a0 ^ a1 ^ xt(a2) ^ xt(a3) ^ a3;
        s[c + 3] = xt(a0) ^ a0 ^ a1 ^ a2 ^ xt(a3);
      }
    }
    for (let i = 0; i < 16; i++) s[i] ^= w[r * 16 + i];
  }
  return s;
}

function decryptBlock({ w, rounds }, s) {
  for (let i = 0; i < 16; i++) s[i] ^= w[rounds * 16 + i];
  for (let r = rounds - 1; r >= 0; r--) {
    let t = s[13]; s[13] = s[9]; s[9] = s[5]; s[5] = s[1]; s[1] = t;
    t = s[2]; s[2] = s[10]; s[10] = t; t = s[6]; s[6] = s[14]; s[14] = t;
    t = s[3]; s[3] = s[7]; s[7] = s[11]; s[11] = s[15]; s[15] = t;
    for (let i = 0; i < 16; i++) s[i] = INV_SBOX[s[i]];
    for (let i = 0; i < 16; i++) s[i] ^= w[r * 16 + i];
    if (r > 0) {
      for (let c = 0; c < 16; c += 4) {
        const [a0, a1, a2, a3] = [s[c], s[c + 1], s[c + 2], s[c + 3]];
        s[c] = gmul(a0, 14) ^ gmul(a1, 11) ^ gmul(a2, 13) ^ gmul(a3, 9);
        s[c + 1] = gmul(a0, 9) ^ gmul(a1, 14) ^ gmul(a2, 11) ^ gmul(a3, 13);
        s[c + 2] = gmul(a0, 13) ^ gmul(a1, 9) ^ gmul(a2, 14) ^ gmul(a3, 11);
        s[c + 3] = gmul(a0, 11) ^ gmul(a1, 13) ^ gmul(a2, 9) ^ gmul(a3, 14);
      }
    }
  }
  return s;
}

// AES-CBC without padding (data is a whole number of blocks).
export function aesCbc(key, iv, data, decrypt) {
  const k = expandKey(key);
  const out = new Uint8Array(data.length);
  let prev = iv.slice();
  for (let off = 0; off + 16 <= data.length; off += 16) {
    const block = data.slice(off, off + 16);
    if (decrypt) {
      const p = decryptBlock(k, block.slice());
      for (let i = 0; i < 16; i++) out[off + i] = p[i] ^ prev[i];
      prev = block;
    } else {
      for (let i = 0; i < 16; i++) block[i] ^= prev[i];
      prev = encryptBlock(k, block);
      out.set(prev, off);
    }
  }
  return out;
}

// PDF AES data: a 16-byte IV, then the CBC cipher text with PKCS#5 padding.
function aesDecryptData(key, data) {
  if (data.length < 32) return new Uint8Array(0);
  const body = data.subarray(16, 16 + ((data.length - 16) & ~15));
  const plain = aesCbc(key, data.subarray(0, 16), body, true);
  const pad = plain[plain.length - 1];
  return pad >= 1 && pad <= 16 ? plain.subarray(0, plain.length - pad) : plain;
}
function aesEncryptData(key, data) {
  const iv = crypto.getRandomValues(new Uint8Array(16));
  const pad = 16 - (data.length % 16);
  const padded = new Uint8Array(data.length + pad);
  padded.set(data);
  padded.fill(pad, data.length);
  const out = new Uint8Array(16 + padded.length);
  out.set(iv);
  out.set(aesCbc(key, iv, padded, false), 16);
  return out;
}

// Big streams go through WebCrypto (much faster); padding problems fall back to the code above.
async function aesDecryptBig(key, data) {
  if (data.length < 32 || data.length % 16) return aesDecryptData(key, data);
  try {
    const k = await crypto.subtle.importKey('raw', key, 'AES-CBC', false, ['decrypt']);
    return new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-CBC', iv: data.subarray(0, 16) }, k, data.subarray(16)));
  } catch {
    return aesDecryptData(key, data);
  }
}
async function aesEncryptBig(key, data) {
  const iv = crypto.getRandomValues(new Uint8Array(16));
  const k = await crypto.subtle.importKey('raw', key, 'AES-CBC', false, ['encrypt']);
  const body = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-CBC', iv }, k, data));
  const out = new Uint8Array(16 + body.length);
  out.set(iv);
  out.set(body, 16);
  return out;
}

const sha = async (name, data) => new Uint8Array(await crypto.subtle.digest(name, data));
const concat = (...parts) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
};
const equal = (a, b, n = a.length) => a.length >= n && b.length >= n && a.subarray(0, n).every((x, i) => x === b[i]);

// ---------- keys & passwords (ISO 32000-2, 7.6.4) ----------

const PAD = Uint8Array.from([
  0x28, 0xbf, 0x4e, 0x5e, 0x4e, 0x75, 0x8a, 0x41, 0x64, 0x00, 0x4e, 0x56, 0xff, 0xfa, 0x01, 0x08,
  0x2e, 0x2e, 0x00, 0xb6, 0xd0, 0x68, 0x3e, 0x80, 0x2f, 0x0c, 0xa9, 0xfe, 0x64, 0x53, 0x69, 0x7a,
]);
const padPassword = (pw) => concat(pw.subarray(0, 32), PAD.subarray(0, 32 - Math.min(32, pw.length)));
// Older revisions use PDFDocEncoding passwords: Latin-1 covers what people type.
const latin1 = (s) => Uint8Array.from([...s].map((c) => c.charCodeAt(0) & 255));
const utf8 = (s) => new TextEncoder().encode(s.normalize('NFKC')).subarray(0, 127);

function legacyKey(c, pw) { // algorithm 2
  const p = new Uint8Array(4);
  new DataView(p.buffer).setInt32(0, c.P, true);
  let h = md5(concat(padPassword(pw), c.O.subarray(0, 32), p, c.id0, c.R >= 4 && !c.encryptMetadata ? Uint8Array.of(255, 255, 255, 255) : new Uint8Array(0)));
  const n = c.R === 2 ? 5 : c.length / 8;
  if (c.R >= 3) for (let i = 0; i < 50; i++) h = md5(h.subarray(0, n));
  return h.slice(0, n);
}

function legacyUserCheck(c, key) { // algorithms 4 and 5
  if (c.R === 2) return equal(rc4(key, PAD), c.U, 32);
  let x = rc4(key, md5(concat(PAD, c.id0)));
  for (let i = 1; i <= 19; i++) x = rc4(key.map((b) => b ^ i), x);
  return equal(x, c.U, 16);
}

// Algorithm 7: the owner password unlocks the user password stored (encrypted) in /O.
function legacyOwnerToUser(c, pw) {
  let h = md5(padPassword(pw));
  const n = c.R === 2 ? 5 : c.length / 8;
  if (c.R >= 3) for (let i = 0; i < 50; i++) h = md5(h);
  const key = h.subarray(0, n);
  let x = c.O.subarray(0, 32);
  if (c.R === 2) x = rc4(key, x);
  else for (let i = 19; i >= 0; i--) x = rc4(key.map((b) => b ^ i), x);
  return x;
}

async function hash6(c, pw, salt, udata) { // algorithm 2.B (R6); R5 uses plain SHA-256
  let k = await sha('SHA-256', concat(pw, salt, udata));
  if (c.R === 5) return k;
  for (let i = 0; ; i++) {
    const k1 = concat(pw, k, udata);
    const rep = new Uint8Array(k1.length * 64);
    for (let j = 0; j < 64; j++) rep.set(k1, j * k1.length);
    const key = await crypto.subtle.importKey('raw', k.subarray(0, 16), 'AES-CBC', false, ['encrypt']);
    const e = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-CBC', iv: k.subarray(16, 32) }, key, rep)).subarray(0, rep.length);
    let mod = 0;
    for (let j = 0; j < 16; j++) mod += e[j];
    k = await sha(['SHA-256', 'SHA-384', 'SHA-512'][mod % 3], e);
    if (i >= 63 && e[e.length - 1] <= i + 1 - 32) break; // at least 64 rounds, then until E's last byte ≤ rounds - 32
  }
  return k.subarray(0, 32);
}

const zeroIv = new Uint8Array(16);
async function aes256Key(c, pwStr) {
  const pw = utf8(pwStr);
  const U48 = c.U.subarray(0, 48);
  // The owner password first (as the PDF standard says): when both passwords are the same, it opens
  // with the owner's rights, not read-only.
  if (equal(await hash6(c, pw, c.O.subarray(32, 40), U48), c.O, 32)) {
    return { key: aesCbc(await hash6(c, pw, c.O.subarray(40, 48), U48), zeroIv, c.OE.subarray(0, 32), true), owner: true };
  }
  if (equal(await hash6(c, pw, c.U.subarray(32, 40), new Uint8Array(0)), c.U, 32)) {
    return { key: aesCbc(await hash6(c, pw, c.U.subarray(40, 48), new Uint8Array(0)), zeroIv, c.UE.subarray(0, 32), true), owner: false };
  }
  return null;
}

async function fileKey(c, pwStr) {
  if (c.R >= 5) return aes256Key(c, pwStr);
  const pw = latin1(pwStr);
  const userPw = legacyOwnerToUser(c, pw); // tried first: the owner password gives full access
  let key = legacyKey(c, userPw);
  if (legacyUserCheck(c, key)) return { key, owner: true };
  key = legacyKey(c, pw);
  if (legacyUserCheck(c, key)) return { key, owner: false };
  return null;
}

export async function checkOwnerPassword(crypt, password) {
  const r = await fileKey(crypt, password);
  return !!r?.owner;
}

// ISO 32000-2 table 22 (bit 3 = print, 4 = modify, 5 = copy, 6 = annotate, 9 = fill forms, 11 = assemble).
// Revision 2 has no bits 9 and 11 (they're always set there): forms and assembling follow 6 and 4.
function permissions(P, R = 3) {
  const bit = (n) => !!(P & (1 << (n - 1)));
  if (R < 3) return { print: bit(3), modify: bit(4), copy: bit(5), annotate: bit(6), forms: bit(6), assemble: bit(4) };
  return { print: bit(3), modify: bit(4), copy: bit(5), annotate: bit(6), forms: bit(6) || bit(9), assemble: bit(4) || bit(11) };
}
const NONE = { print: false, modify: false, copy: false, annotate: false, forms: false, assemble: false };

// ---------- reading the /Encrypt dictionary ----------

const bytesOf = (o) => (o instanceof PDFString || o instanceof PDFHexString ? o.asBytes() : new Uint8Array(0));
const num = (o, d) => (o instanceof PDFNumber ? o.asNumber() : d);
const nameOf = (o) => (o instanceof PDFName ? o.decodeText?.() ?? o.asString().slice(1) : null);
const damaged = (what) => new Error(`This PDF's security settings are damaged (${what}), so it can't be opened safely.`);

// A crypt filter's method, if it fits the file's security revision and key: AES-128 needs a 128-bit
// key (revision 4 on), AES-256 revision 5 or 6, RC4 revisions 2-4. Anything else is refused.
function usable(c, m) {
  if (m.startsWith('?')) throw new Error(`This PDF uses an encryption method (${m.slice(1)}) PlanMark can't open.`);
  const ok = m === 'None' || (m === 'RC4' && c.R <= 4) || (m === 'AES' && c.R >= 4 && (c.R >= 5 || c.length === 128)) || (m === 'AES256' && c.R >= 5);
  if (!ok) throw damaged(`${m} with revision ${c.R}`);
  return m;
}

function readEncrypt(ctx) {
  const t = ctx.trailerInfo;
  const enc = t.Encrypt instanceof PDFRef ? ctx.lookup(t.Encrypt) : t.Encrypt;
  if (!(enc instanceof PDFDict)) return null;
  const get = (d, k) => ctx.lookup(d.get(PDFName.of(k))); // entries may be indirect
  if (nameOf(get(enc, 'Filter')) !== 'Standard') throw new Error('This PDF uses a security method PlanMark can\'t open (certificate or rights-management protection).');
  const V = num(get(enc, 'V'), 0);
  const R = num(get(enc, 'R'), 2);
  if (![2, 3, 4, 5, 6].includes(R)) throw new Error(`This PDF uses a security revision (R${R}) PlanMark doesn't know.`);
  const id = ctx.lookup(t.ID);
  const c = {
    V, R, P: num(get(enc, 'P'), -4) | 0,
    length: num(get(enc, 'Length'), 40),
    O: bytesOf(get(enc, 'O')), U: bytesOf(get(enc, 'U')),
    OE: bytesOf(get(enc, 'OE')), UE: bytesOf(get(enc, 'UE')), Perms: bytesOf(get(enc, 'Perms')),
    id0: id instanceof PDFArray ? bytesOf(ctx.lookup(id.get(0))) : new Uint8Array(0),
    encryptMetadata: String(get(enc, 'EncryptMetadata') ?? 'true') !== 'false',
    stm: 'RC4', str: 'RC4', eff: null, encRef: t.Encrypt instanceof PDFRef ? t.Encrypt : null,
  };
  if (V >= 4) {
    // Crypt filters, read once into a plain map (name → method and key length), so nothing of the
    // file being opened is kept: /Length is written in bytes by most apps (16), in bits by some (128).
    const cf = get(enc, 'CF');
    const filters = new Map();
    if (cf instanceof PDFDict) {
      for (const [k] of cf.entries()) {
        const f = get(cf, nameOf(k));
        if (!(f instanceof PDFDict)) continue;
        const L = num(get(f, 'Length'), 0);
        const m = nameOf(get(f, 'CFM'));
        const method = m === 'AESV2' ? 'AES' : m === 'AESV3' ? 'AES256' : m === 'V2' ? 'RC4' : !m || m === 'None' ? 'None' : `?${m}`;
        filters.set(nameOf(k), { method, bits: L ? (L <= 32 ? L * 8 : L) : 0 });
      }
    }
    const pick = (name) => {
      if (!name || name === 'Identity') return { method: 'None', bits: 0 };
      const f = filters.get(name);
      if (!f) throw damaged(`crypt filter ${name} is missing`);
      return f;
    };
    const stm = pick(nameOf(get(enc, 'StmF')) || 'Identity');
    const str = pick(nameOf(get(enc, 'StrF')) || 'Identity');
    const eff = nameOf(get(enc, 'EFF'));
    // The key length: the crypt filters' own (stream, string or embedded-file filter, whichever is
    // used), else /Encrypt's /Length; not clamped, so a length out of range is refused below.
    const effF = eff ? pick(eff) : null;
    const bits = [stm, str, effF].find((f) => f && f.method !== 'None' && f.bits)?.bits;
    c.length = bits || num(get(enc, 'Length'), 128);
    c.filters = new Map([...filters].map(([k, f]) => [k, f.method]));
    c.stm = usable(c, stm.method);
    c.str = usable(c, str.method);
    if (effF) c.eff = usable(c, effF.method); // embedded files may be encrypted their own way
  }
  if (V >= 5) c.length = 256;
  // Sizes a damaged or hostile file could get wrong (they'd break the key or the cipher).
  if (R <= 4) {
    if (R >= 3 && !(Number.isInteger(c.length) && c.length % 8 === 0 && c.length >= 40 && c.length <= 128)) throw damaged(`key length ${c.length}`);
    if (c.O.length < 32 || c.U.length < (R === 2 ? 32 : 16)) throw damaged('password entries too short');
  } else if (c.O.length < 48 || c.U.length < 48 || c.OE.length < 32 || c.UE.length < 32) throw damaged('password entries too short');
  c.enc = enc;
  return c;
}

// The AES-256 permissions check (ISO 32000-2, 7.6.4.3.3): /Perms, decrypted with the file key, must
// end its first 12 bytes "adb" and repeat /P, so /P can't be edited to unlock a file.
function permsHold(c) {
  if (c.R < 5) return true;
  if (c.Perms.length < 16) return false;
  const p = aesCbc(c.key, zeroIv, c.Perms.subarray(0, 16), true);
  if (!(p[9] === 0x61 && p[10] === 0x64 && p[11] === 0x62)) return false;
  return new DataView(p.buffer, p.byteOffset, 16).getInt32(0, true) === c.P;
}

// Per-object key: the file key for AES-256, else MD5(key + object number + generation [+ "sAlT"]).
function objectKey(c, method, ref) {
  if (method === 'AES256') return c.key;
  const n = ref.objectNumber, g = ref.generationNumber;
  const extra = Uint8Array.of(n & 255, (n >> 8) & 255, (n >> 16) & 255, g & 255, (g >> 8) & 255);
  const salt = method === 'AES' ? Uint8Array.of(0x73, 0x41, 0x6c, 0x54) : new Uint8Array(0);
  return md5(concat(c.key, extra, salt)).subarray(0, Math.min(c.key.length + 5, 16));
}

function cryptData(c, method, ref, data, decrypt) {
  if (method === 'None') return data;
  const key = objectKey(c, method, ref);
  if (method === 'RC4') return rc4(key, data);
  return decrypt ? aesDecryptData(key, data) : aesEncryptData(key, data);
}
async function cryptBig(c, method, ref, data, decrypt) {
  if (method === 'RC4' || method === 'None' || data.length < 4096) return cryptData(c, method, ref, data, decrypt);
  const key = objectKey(c, method, ref);
  return decrypt ? aesDecryptBig(key, data) : aesEncryptBig(key, data);
}

// Streams that are never encrypted: XRef streams, metadata (when EncryptMetadata is false) and
// streams with their own Identity crypt filter.
function streamMethod(c, dict) {
  const ctx = dict.context;
  const look = (o) => (ctx ? ctx.lookup(o) : o);
  const type = nameOf(look(dict.get(PDFName.of('Type'))));
  if (type === 'XRef') return 'None';
  if (type === 'Metadata' && !c.encryptMetadata) return 'None';
  const f = look(dict.get(PDFName.of('Filter')));
  const filters = f instanceof PDFArray ? f.asArray().map((x) => nameOf(look(x))) : [nameOf(f)];
  const at = filters.indexOf('Crypt');
  if (at >= 0) {
    // Its own crypt filter, named in its decode parameters (none named: Identity).
    const dp = look(dict.get(PDFName.of('DecodeParms')));
    const parms = dp instanceof PDFArray ? look(dp.get(at)) : dp;
    const name = parms instanceof PDFDict ? nameOf(look(parms.get(PDFName.of('Name')))) : null;
    if (!name || name === 'Identity' || !c.filters) return 'None';
    if (!c.filters.has(name)) throw damaged(`crypt filter ${name} is missing`);
    return usable(c, c.filters.get(name));
  }
  if (type === 'EmbeddedFile' && c.eff) return c.eff;
  return c.stm;
}

// Walks a direct object, replacing every string with fn(bytes). Signature values are left alone.
// (A hostile file can nest objects very deeply: past a limit it's refused rather than overflow.)
function mapStrings(obj, fn, depth = 0) {
  if (depth > 400) throw new Error('This PDF nests its objects too deeply to open safely.');
  if (obj instanceof PDFString || obj instanceof PDFHexString) return PDFHexString.of(hex(fn(obj.asBytes())));
  if (obj instanceof PDFArray) {
    for (let i = 0; i < obj.size(); i++) obj.set(i, mapStrings(obj.get(i), fn, depth + 1));
  } else if (obj instanceof PDFDict) {
    const isSig = obj.has(PDFName.of('ByteRange'));
    for (const [k, v] of obj.entries()) {
      if (isSig && k === PDFName.of('Contents')) continue;
      const nv = mapStrings(v, fn, depth + 1);
      if (nv !== v) obj.set(k, nv);
    }
  }
  return obj;
}
// Objects never encrypted as a whole: a signature's /Contents kept as an object of its own, and
// anything the /Encrypt dictionary itself refers to.
function leftAlone(ctx, encDict) {
  const skip = new Set();
  for (const [, o] of ctx.enumerateIndirectObjects()) {
    const d = o instanceof PDFDict ? o : null;
    if (d?.has(PDFName.of('ByteRange'))) { const v = d.get(PDFName.of('Contents')); if (v instanceof PDFRef) skip.add(v.objectNumber); }
  }
  const walk = (o, n = 0) => {
    if (n > 50 || !o) return;
    if (o instanceof PDFRef) { if (skip.has(o.objectNumber)) return; skip.add(o.objectNumber); walk(ctx.lookup(o), n + 1); }
    else if (o instanceof PDFDict) for (const [, v] of o.entries()) walk(v, n + 1);
    else if (o instanceof PDFArray) for (const v of o.asArray()) walk(v, n + 1);
  };
  if (encDict) for (const [, v] of encDict.entries()) walk(v);
  return skip;
}
const HEX = Array.from({ length: 256 }, (_, i) => i.toString(16).padStart(2, '0'));
function hex(bytes) {
  let s = '';
  for (let i = 0; i < bytes.length; i++) s += HEX[bytes[i]];
  return s;
}

// ---------- decrypting ----------

// pdf-lib's parser is told, per document being parsed, how to decrypt object streams before it
// reads the objects inside them (and which objects came from them, as those aren't encrypted again).
const jobs = new WeakMap();
let patched = false;
function patchParser() {
  if (patched) return;
  patched = true;
  const header = PDFParser.prototype.parseIndirectObjectHeader;
  PDFParser.prototype.parseIndirectObjectHeader = function () {
    const ref = header.call(this);
    const j = jobs.get(this.context);
    if (j) j.lastRef = ref;
    return ref;
  };
  const forStream = PDFObjectStreamParser.forStream;
  PDFObjectStreamParser.forStream = function (raw, tick) {
    const j = jobs.get(raw.dict.context);
    if (!j) return forStream.call(this, raw, tick);
    if (!j.c?.key) return { parseIntoContext: async () => {} }; // first pass: only the trailer matters
    const plain = PDFRawStream.of(raw.dict, cryptData(j.c, streamMethod(j.c, raw.dict), j.lastRef, raw.contents, true));
    const p = forStream.call(this, plain, tick);
    const parse = p.parseIntoContext.bind(p);
    p.parseIntoContext = async () => {
      j.inObjStm = true;
      try { await parse(); } finally { j.inObjStm = false; }
    };
    return p;
  };
  const assign = PDFContext.prototype.assign;
  PDFContext.prototype.assign = function (ref, obj) {
    const j = jobs.get(this);
    if (j?.inObjStm) j.packed.add(ref.objectNumber);
    else j?.packed?.delete(ref.objectNumber); // a later plain copy of it (an update added at the end) is encrypted as usual
    return assign.call(this, ref, obj);
  };
}

async function parseWith(bytes, job) {
  patchParser();
  const parser = PDFParser.forBytesWithOptions(bytes, Infinity, false, false);
  jobs.set(parser.context, job);
  try {
    return await parser.parseDocument();
  } finally {
    jobs.delete(parser.context);
  }
}

export async function decryptPdf(bytes, password = '') {
  const first = await parseWith(bytes, { packed: new Set() });
  const c = readEncrypt(first);
  if (!c) return { bytes, crypt: null };
  let r = await fileKey(c, password);
  if (!r && password) throw new PasswordError(true);
  if (!r) throw new PasswordError(false);
  c.key = r.key;
  if (c.R >= 5 && c.key.length !== 32) throw damaged('file key');
  c.owner = r.owner;
  c.password = password;
  // Whether it needs a password to open at all (opened with one, it may still open without), and
  // the permissions password when that's what was typed (kept to reopen it with the same access).
  c.needsPassword = !!password && !(await fileKey(c, ''));
  if (r.owner) c.ownerPw = password;
  // The user password, for giving the file a fresh key each save (revisions 2-4: see encryptPdf).
  if (c.R <= 4) c.userPw = r.owner ? legacyOwnerToUser(c, latin1(password)) : latin1(password);

  const job = { c, packed: new Set() };
  const ctx = await parseWith(bytes, job);
  const encLive = c.encRef ? ctx.lookup(c.encRef) : null;
  const skip = leftAlone(ctx, encLive instanceof PDFDict ? encLive : c.enc);
  for (const [ref, obj] of ctx.enumerateIndirectObjects()) {
    if (job.packed.has(ref.objectNumber) || (c.encRef && ref.objectNumber === c.encRef.objectNumber) || skip.has(ref.objectNumber)) continue;
    if (obj instanceof PDFRawStream) {
      mapStrings(obj.dict, (b) => cryptData(c, c.str, ref, b, true));
      const plain = await cryptBig(c, streamMethod(c, obj.dict), ref, obj.contents, true);
      obj.dict.set(PDFName.of('Length'), PDFNumber.of(plain.length));
      ctx.assign(ref, PDFRawStream.of(obj.dict, plain));
    } else {
      const nv = mapStrings(obj, (b) => cryptData(c, c.str, ref, b, true));
      if (nv !== obj) ctx.assign(ref, nv);
    }
  }
  // Keep a copy of /Encrypt and /ID (in a small context of their own) to encrypt with on save.
  const keep = PDFContext.create();
  const copier = PDFObjectCopier.for(ctx, keep);
  c.encDict = copier.copy(c.enc);
  c.idArray = ctx.trailerInfo.ID ? copier.copy(ctx.lookup(ctx.trailerInfo.ID)) : null;
  c.keep = keep;
  delete c.enc;
  if (c.encRef) ctx.delete(c.encRef);
  ctx.trailerInfo.Encrypt = undefined;
  // AES-256: /P must match the encrypted /Perms, or someone edited it; then nothing beyond reading
  // is allowed without the permissions password.
  c.perms = permsHold(c) ? permissions(c.P, c.R) : { ...NONE };
  const plain = await PDFWriter.forContext(ctx, Infinity).serializeToBuffer();
  return { bytes: plain, crypt: c };
}

// ---------- encrypting (on save) ----------

// Revisions 2-4 derive the file key from the file's first ID, and RC4 has no fresh randomness of its
// own: saving changed objects under the same key would let two saved versions be compared to read
// them. So each save gets a new first ID, and with it a new key (and the /U that checks it); /O
// doesn't depend on the ID and stays. Needs the user password, known once the file is open.
function rekey(c) {
  if (c.R > 4 || c.userPw == null) return;
  const id0 = crypto.getRandomValues(new Uint8Array(16));
  const n = { ...c, id0 };
  const key = legacyKey(n, c.userPw);
  let U;
  if (c.R === 2) U = rc4(key, PAD);
  else {
    let u = rc4(key, md5(concat(PAD, id0)));
    for (let i = 1; i <= 19; i++) u = rc4(key.map((b) => b ^ i), u);
    U = concat(u, new Uint8Array(16));
  }
  c.id0 = id0;
  c.key = key;
  c.U = U;
  c.encDict.set(PDFName.of('U'), PDFHexString.of(hex(U)));
  c.idArray = c.keep.obj([PDFHexString.of(hex(id0)), PDFHexString.of(hex(crypto.getRandomValues(new Uint8Array(16))))]);
}

export async function encryptPdf(bytes, open, pace = null) { // (pace: a little at a time, gentle.js)
  // Each save works on its own copy of the security settings (and of the /Encrypt dictionary): a
  // save and an autosave can run at once, and one's new key must never reach the other's objects.
  const c = { ...open, encDict: open.encDict.clone(open.keep) };
  const doc = await PDFDocument.load(bytes, { updateMetadata: false, ...(pace ? { parseSpeed: pace.speed } : {}) });
  const ctx = doc.context;
  rekey(c);
  // Every save is a new version of the file: a new second ID (the first one stays, AES-256). A file
  // that had no ID gets one.
  const rnd = () => PDFHexString.of(hex(crypto.getRandomValues(new Uint8Array(16))));
  if (c.R > 4) c.idArray = c.idArray instanceof PDFArray && c.idArray.size() >= 1 ? c.keep.obj([c.idArray.get(0), rnd()]) : c.keep.obj([rnd(), rnd()]);
  const skip = leftAlone(ctx, null);
  for (const [ref, obj] of ctx.enumerateIndirectObjects()) {
    if (skip.has(ref.objectNumber)) continue;
    if (pace) await pace.rest();
    if (obj instanceof PDFRawStream) {
      mapStrings(obj.dict, (b) => cryptData(c, c.str, ref, b, false));
      const sealed = await cryptBig(c, streamMethod(c, obj.dict), ref, obj.contents, false);
      obj.dict.set(PDFName.of('Length'), PDFNumber.of(sealed.length));
      ctx.assign(ref, PDFRawStream.of(obj.dict, sealed));
    } else if (obj.dict instanceof PDFDict && typeof obj.getContents === 'function') {
      // Other stream kinds (not expected after a load, but kept correct): encrypt their bytes.
      const sealed = await cryptBig(c, streamMethod(c, obj.dict), ref, obj.getContents(), false);
      mapStrings(obj.dict, (b) => cryptData(c, c.str, ref, b, false));
      obj.dict.set(PDFName.of('Length'), PDFNumber.of(sealed.length));
      ctx.assign(ref, PDFRawStream.of(obj.dict, sealed));
    } else {
      const nv = mapStrings(obj, (b) => cryptData(c, c.str, ref, b, false));
      if (nv !== obj) ctx.assign(ref, nv);
    }
  }
  const copier = PDFObjectCopier.for(c.keep, ctx);
  ctx.trailerInfo.Encrypt = ctx.register(copier.copy(c.encDict));
  if (c.idArray) ctx.trailerInfo.ID = copier.copy(c.idArray);
  return wholeXref(await PDFWriter.forContext(ctx, pace ? pace.speed : Infinity).serializeToBuffer()); // classic xref, no object streams
}

// Encrypts objects added to an encrypted file as an incremental update (a signature, or markups
// saved after one): [ref, obj] pairs, with the file's own key (the key can't change within a file).
// A signature's /Contents stays as it is (the standard leaves it unencrypted).
export function sealObjects(c, pairs) {
  // (the objects are the throwaway copy being appended, so they're changed in place)
  return pairs.map(([ref, obj]) => {
    if (obj instanceof PDFRawStream || (obj?.dict instanceof PDFDict && typeof obj.getContents === 'function')) {
      const contents = obj instanceof PDFRawStream ? obj.contents : obj.getContents(); // (already compressed, if it is)
      mapStrings(obj.dict, (b) => cryptData(c, c.str, ref, b, false));
      const sealed = cryptData(c, streamMethod(c, obj.dict), ref, contents, false);
      obj.dict.set(PDFName.of('Length'), PDFNumber.of(sealed.length));
      return [ref, PDFRawStream.of(obj.dict, sealed)];
    }
    return [ref, mapStrings(obj, (b) => cryptData(c, c.str, ref, b, false))];
  });
}

// ---------- setting a PDF's security (File › Security…) ----------

// The permission bits (ISO 32000-2, table 22) from the choices offered, as in Acrobat's and Bluebeam's
// security dialogs. print: 'none' | 'low' | 'high'. changes: 'none' | 'pages' (insert, delete and
// rotate pages) | 'forms' (fill in forms and sign) | 'comments' (markups, forms and signing) | 'any'
// (anything but taking pages out). copy: copying text and pictures. Screen readers can always read
// the text (bit 10), as both apps allow by default.
export function permissionBits({ print = 'high', changes = 'any', copy = true } = {}) {
  let P = 0xfffff0c0 | 0; // bits 7-8 and 13-32 set, the rest chosen below
  const set = (n) => { P |= 1 << (n - 1); };
  if (print !== 'none') set(3);
  if (print === 'high') set(12);
  if (changes === 'pages') set(11);
  if (changes === 'forms') set(9);
  if (changes === 'comments') { set(6); set(9); }
  if (changes === 'any') { set(4); set(6); set(9); set(11); }
  if (copy) set(5);
  set(10);
  return P;
}
// The other way: the choices that best describe a file's own bits (for showing its settings).
export function permissionChoices(P) {
  const bit = (n) => !!(P & (1 << (n - 1)));
  const print = !bit(3) ? 'none' : bit(12) ? 'high' : 'low';
  const changes = bit(4) && bit(6) ? 'any' : bit(6) ? 'comments' : bit(9) ? 'forms' : bit(11) ? 'pages' : bit(4) ? 'any' : 'none';
  return { print, changes, copy: bit(5) };
}

// New AES-256 security for a PDF, to save it with: an open password (none: '') and a permissions
// (owner) password with the permission bits P. With no permissions password the open password is
// also the owner's, so whoever opens the file has full access (nothing restricted to unlock). This is
// what Acrobat, Bluebeam Revu and Foxit write as "AES 256-bit" (revision 6), so all three open it.
export async function newSecurity({ openPassword = '', ownerPassword = '', P = -4 } = {}) {
  const owner = ownerPassword || openPassword;
  if (!owner) throw new Error('A password is needed: an open password, a permissions password or both.');
  const c = await buildSecurity({ userPassword: openPassword, ownerPassword: owner, method: 'AES256', P });
  return Object.assign(c, {
    owner: true, perms: permissions(c.P, c.R), password: openPassword, needsPassword: !!openPassword, ownerPw: owner,
  });
}

async function buildSecurity({ userPassword = '', ownerPassword = 'owner', method = 'AES256', P = -4 }) {
  const c = { P: P | 0, encryptMetadata: true, id0: crypto.getRandomValues(new Uint8Array(16)) };
  const enc = {};
  if (method === 'AES256') {
    Object.assign(c, { V: 5, R: 6, length: 256, stm: 'AES256', str: 'AES256', key: crypto.getRandomValues(new Uint8Array(32)) });
    const up = utf8(userPassword), op = utf8(ownerPassword);
    const [uvs, uks, ovs, oks] = [0, 1, 2, 3].map(() => crypto.getRandomValues(new Uint8Array(8)));
    c.U = concat(await hash6(c, up, uvs, new Uint8Array(0)), uvs, uks);
    c.UE = aesCbc(await hash6(c, up, uks, new Uint8Array(0)), zeroIv, c.key, false);
    c.O = concat(await hash6(c, op, ovs, c.U), ovs, oks);
    c.OE = aesCbc(await hash6(c, op, oks, c.U), zeroIv, c.key, false);
    const perms = new Uint8Array(16);
    new DataView(perms.buffer).setInt32(0, c.P, true);
    perms.set([0xff, 0xff, 0xff, 0xff, 0x54, 0x61, 0x64, 0x62], 4);
    crypto.getRandomValues(perms.subarray(12));
    enc.Perms = aesCbc(c.key, zeroIv, perms, false);
  } else {
    const aes = method === 'AES';
    Object.assign(c, { V: aes ? 4 : 2, R: aes ? 4 : 3, length: 128, stm: aes ? 'AES' : 'RC4', str: aes ? 'AES' : 'RC4' });
    const up = latin1(userPassword);
    let h = md5(padPassword(latin1(ownerPassword)));
    for (let i = 0; i < 50; i++) h = md5(h);
    let o = padPassword(up);
    for (let i = 0; i <= 19; i++) o = rc4(h.subarray(0, 16).map((b) => b ^ i), o);
    c.O = o;
    c.key = legacyKey(c, up);
    c.userPw = up;
    let u = rc4(c.key, md5(concat(PAD, c.id0)));
    for (let i = 1; i <= 19; i++) u = rc4(c.key.map((b) => b ^ i), u);
    c.U = concat(u, new Uint8Array(16));
  }
  const keep = PDFContext.create();
  const hexStr = (b) => PDFHexString.of(hex(b));
  const dict = {
    Filter: PDFName.of('Standard'), V: c.V, R: c.R, Length: c.length, P: c.P, O: hexStr(c.O), U: hexStr(c.U),
  };
  if (c.V >= 4) {
    const cfm = c.V === 5 ? 'AESV3' : 'AESV2';
    dict.CF = keep.obj({ StdCF: keep.obj({ CFM: PDFName.of(cfm), AuthEvent: PDFName.of('DocOpen'), Length: c.V === 5 ? 32 : 16 }) });
    dict.StmF = PDFName.of('StdCF');
    dict.StrF = PDFName.of('StdCF');
  }
  if (c.V === 5) Object.assign(dict, { OE: hexStr(c.OE), UE: hexStr(c.UE), Perms: hexStr(enc.Perms) });
  c.encDict = keep.obj(dict);
  c.idArray = keep.obj([hexStr(c.id0), hexStr(c.id0)]);
  c.keep = keep;
  return c;
}

// ---------- making a new protected PDF (used by the tests, to have AES files to read) ----------

export async function protectPdf(bytes, { userPassword = '', ownerPassword = 'owner', method = 'AES256', P = -4, objectStreams = false } = {}) {
  const c = await buildSecurity({ userPassword, ownerPassword, method, P });
  const doc = await PDFDocument.load(bytes, { updateMetadata: false });
  const plain = objectStreams ? null : await doc.save({ useObjectStreams: false });
  if (plain) return encryptPdf(plain, c);
  return writeWithObjectStreams(doc, c);
}

// An encrypted file whose objects sit in an (encrypted) object stream with an XRef stream, the
// way Acrobat writes them: only the tests need this, to check that such files open.
async function writeWithObjectStreams(doc, c) {
  const ctx = doc.context;
  const enc = new TextEncoder();
  const objs = ctx.enumerateIndirectObjects().sort((a, b) => a[0].objectNumber - b[0].objectNumber);
  const packable = objs.filter(([, o]) => !(o instanceof PDFRawStream) && !('contents' in o));
  const loose = objs.filter((e) => !packable.includes(e));
  const serial = (o) => {
    const buf = new Uint8Array(o.sizeInBytes());
    o.copyBytesInto(buf, 0);
    return buf;
  };
  let next = ctx.largestObjectNumber + 1;
  const stmRef = PDFRef.of(next++), encRef = PDFRef.of(next++), xrefRef = PDFRef.of(next++);
  // object stream: header "num offset ..." then the objects (strings are *not* encrypted inside)
  let head = '', offset = 0;
  const bodies = packable.map(([ref, o]) => {
    const b = serial(o);
    head += `${ref.objectNumber} ${offset} `;
    offset += b.length + 1;
    return concat(b, enc.encode(' '));
  });
  const stmPlain = concat(enc.encode(head), ...bodies);
  const stmData = cryptData(c, c.stm, stmRef, stmPlain, false);
  const parts = [enc.encode('%PDF-1.7\n%\xe2\xe3\xcf\xd3\n')];
  let pos = parts[0].length;
  const where = new Map();
  const push = (b) => { parts.push(b); pos += b.length; };
  for (const [ref, o] of loose) {
    where.set(ref.objectNumber, pos);
    const contents = o.contents ?? o.getContents();
    mapStrings(o.dict, (b) => cryptData(c, c.str, ref, b, false));
    const sealed = cryptData(c, streamMethod(c, o.dict), ref, contents, false);
    o.dict.set(PDFName.of('Length'), PDFNumber.of(sealed.length));
    push(concat(enc.encode(`${ref.objectNumber} 0 obj\n`), serial(o.dict), enc.encode('\nstream\n'), sealed, enc.encode('\nendstream\nendobj\n')));
  }
  where.set(stmRef.objectNumber, pos);
  push(concat(enc.encode(`${stmRef.objectNumber} 0 obj\n<< /Type /ObjStm /N ${packable.length} /First ${enc.encode(head).length} /Length ${stmData.length} >>\nstream\n`), stmData, enc.encode('\nendstream\nendobj\n')));
  where.set(encRef.objectNumber, pos);
  const copier = PDFObjectCopier.for(c.keep, ctx);
  push(concat(enc.encode(`${encRef.objectNumber} 0 obj\n`), serial(copier.copy(c.encDict)), enc.encode('\nendobj\n')));
  const xrefPos = pos;
  const size = xrefRef.objectNumber + 1;
  const rows = new Uint8Array(size * 7);
  const row = (n, type, a, b) => {
    rows[n * 7] = type;
    new DataView(rows.buffer).setUint32(n * 7 + 1, a);
    new DataView(rows.buffer).setUint16(n * 7 + 5, b);
  };
  row(0, 0, 0, 65535);
  packable.forEach(([ref], i) => row(ref.objectNumber, 2, stmRef.objectNumber, i));
  for (const [n, p] of where) row(n, 1, p, 0);
  row(xrefRef.objectNumber, 1, xrefPos, 0);
  const t = ctx.trailerInfo;
  const idHex = hex(c.id0);
  push(concat(enc.encode(`${xrefRef.objectNumber} 0 obj\n<< /Type /XRef /Size ${size} /W [1 4 2] /Root ${t.Root} /Encrypt ${encRef} /ID [<${idHex}> <${idHex}>] /Length ${rows.length} >>\nstream\n`), rows, enc.encode(`\nendstream\nendobj\nstartxref\n${xrefPos}\n%%EOF\n`)));
  return concat(...parts);
}
