// Trusted time stamps (RFC 3161), the kind Acrobat, Bluebeam, Foxit and PDF Studio add from a time
// stamp server.
//
// A time stamp is a small signed note from a time stamp authority (DigiCert, GlobalSign…): "these
// bytes existed at this time". Without one, a signature's time is only what the signer's computer
// clock said. Two kinds go in PDFs:
// - a signature time stamp: the server stamps the signature itself, and its note is tucked into the
//   signature (an "unsigned attribute", which doesn't change what the digital ID signed), so the
//   signature is known to have been made by then;
// - a document time stamp: a signature of its own (SubFilter ETSI.RFC3161), with no person's ID,
//   that proves the whole file was as it is at that time.
//
// This module builds the request, puts a server's answer into a signature, and reads and checks the
// time stamps in any signed PDF. The request itself is sent by the app (a web page can't reach time
// stamp servers directly), and whether the authority is trusted is asked of the app too.

// ---------- DER / BER ----------

// One element: { tag, start, cStart, end, len (-1: indefinite), kids (constructed only) }.
function node(b, at) {
  if (at + 2 > b.length) throw new Error('Truncated');
  const tag = b[at];
  let p = at + 1;
  if ((tag & 0x1f) === 0x1f) { while (b[p] & 0x80) p++; p++; } // (high tag numbers: not used here, skipped)
  let len = b[p++];
  if (len === 0x80) len = -1;
  else if (len & 0x80) {
    const n = len & 0x7f;
    if (n > 4) throw new Error('Too long');
    len = 0;
    for (let i = 0; i < n; i++) len = len * 256 + b[p++];
  }
  const out = { tag, start: at, cStart: p, len };
  const constructed = !!(tag & 0x20);
  if (len >= 0) {
    out.end = p + len;
    if (out.end > b.length) throw new Error('Truncated');
    if (constructed) {
      out.kids = [];
      for (let q = p; q < out.end;) { const k = node(b, q); out.kids.push(k); q = k.end; }
    }
  } else {
    if (!constructed) throw new Error('Bad length');
    out.kids = [];
    let q = p;
    while (!(b[q] === 0 && b[q + 1] === 0)) {
      if (q >= b.length) throw new Error('Truncated');
      const k = node(b, q); out.kids.push(k); q = k.end;
    }
    out.end = q + 2;
  }
  return out;
}
const raw = (b, n) => b.subarray(n.start, n.end);
const body = (b, n) => b.subarray(n.cStart, n.len >= 0 ? n.end : n.end - 2);

function lenBytes(n) {
  if (n < 0x80) return [n];
  const out = [];
  for (let v = n; v > 0; v = Math.floor(v / 256)) out.unshift(v & 255);
  return [0x80 | out.length, ...out];
}
function concat(parts) {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}
const enc = (tag, ...parts) => { const c = concat(parts); return concat([Uint8Array.of(tag, ...lenBytes(c.length)), c]); };

function oidText(b, n) {
  const v = body(b, n);
  const out = [Math.floor(v[0] / 40), v[0] % 40];
  let x = 0;
  for (let i = 1; i < v.length; i++) { x = x * 128 + (v[i] & 0x7f); if (!(v[i] & 0x80)) { out.push(x); x = 0; } }
  return out.join('.');
}
function oidBytes(s) {
  const p = s.split('.').map(Number);
  const out = [p[0] * 40 + p[1]];
  for (const v of p.slice(2)) {
    const g = [v & 0x7f];
    for (let x = Math.floor(v / 128); x > 0; x = Math.floor(x / 128)) g.unshift(0x80 | (x & 0x7f));
    out.push(...g);
  }
  return enc(0x06, Uint8Array.from(out));
}
// An OCTET STRING's bytes (BER allows one split into pieces).
const octets = (b, n) => (n.kids ? concat(n.kids.map((k) => octets(b, k))) : body(b, n));
const sameBytes = (a, c) => a.length === c.length && a.every((x, i) => x === c[i]);

const OID = {
  signedData: '1.2.840.113549.1.7.2', tstInfo: '1.2.840.113549.1.9.16.1.4', tsToken: '1.2.840.113549.1.9.16.2.14',
  messageDigest: '1.2.840.113549.1.9.4', cn: '2.5.4.3', org: '2.5.4.10',
};
const HASHES = {
  '1.3.14.3.2.26': 'SHA-1', '2.16.840.1.101.3.4.2.1': 'SHA-256', '2.16.840.1.101.3.4.2.2': 'SHA-384', '2.16.840.1.101.3.4.2.3': 'SHA-512',
};
const digest = async (name, data) => new Uint8Array(await crypto.subtle.digest(name, data));

// ---------- CMS (the signature in a PDF) ----------

// The parts of a CMS SignedData: { b, ci, sd, kids of sd, certs (raw), signerInfos node }.
function signedData(b) {
  const ci = node(b, 0);
  if (ci.tag !== 0x30 || oidText(b, ci.kids[0]) !== OID.signedData) throw new Error('Not a signature');
  const sd = ci.kids[1].kids[0];
  const set = sd.kids[sd.kids.length - 1];
  const certNode = sd.kids.find((k) => k.tag === 0xa0);
  return { ci, sd, signerInfos: set, certs: certNode ? certNode.kids.filter((k) => k.tag === 0x30).map((k) => raw(b, k)) : [], encap: sd.kids[2] };
}
// The signer's signature value, and any unsigned attributes, of the first signer.
function firstSigner(b, parts) {
  const si = parts.signerInfos.kids[0];
  if (!si) throw new Error('No signer');
  const k = si.kids;
  const unsigned = k[k.length - 1].tag === 0xa1 ? k[k.length - 1] : null;
  const sigNode = unsigned ? k[k.length - 2] : k[k.length - 1];
  return { si, sigNode, unsigned };
}

// ---------- requests and answers ----------

const randomBytes = (n) => crypto.getRandomValues(new Uint8Array(n));

// A time stamp request (DER) for these bytes: SHA-256, a nonce, and the server's certificate asked for.
export async function timestampRequest(data) {
  const hash = await digest('SHA-256', data);
  const nonce = randomBytes(8);
  nonce[0] &= 0x7f; // positive
  if (!nonce[0]) nonce[0] = 1;
  const req = enc(0x30,
    enc(0x02, Uint8Array.of(1)),
    enc(0x30, enc(0x30, oidBytes('2.16.840.1.101.3.4.2.1'), Uint8Array.of(5, 0)), enc(0x04, hash)),
    enc(0x02, nonce),
    Uint8Array.of(0x01, 0x01, 0xff));
  return { req, hash, nonce };
}

const FAILS = { 0: 'an algorithm it doesn\'t accept', 2: 'a request it couldn\'t read', 5: 'a request it couldn\'t read', 14: 'its clock isn\'t available',
  15: 'a policy it doesn\'t offer', 16: 'an extension it doesn\'t accept', 25: 'a problem on the server' };

// The token from a server's answer, after checking it's for this request.
export async function tokenFromResponse(resp, { hash, nonce }) {
  let r;
  try { r = node(resp, 0); } catch { throw new Error('The time stamp server sent something that isn\'t a time stamp. Check its address.'); }
  const status = r.kids?.[0];
  const code = status?.kids?.[0] ? body(resp, status.kids[0])[0] : -1;
  if (code !== 0 && code !== 1) {
    const bits = status?.kids?.find((k) => k.tag === 0x03);
    let why = '';
    if (bits) {
      const v = body(resp, bits).subarray(1);
      for (let i = 0; i < v.length * 8; i++) if (v[i >> 3] & (0x80 >> (i & 7)) && FAILS[i]) { why = FAILS[i]; break; }
    }
    throw new Error(`The time stamp server refused the request${why ? ` (${why})` : ''}.`);
  }
  const tok = r.kids[1];
  if (!tok) throw new Error('The time stamp server sent no time stamp.');
  const token = raw(resp, tok).slice();
  const info = readTstInfo(token);
  if (!sameBytes(info.hash, hash)) throw new Error('The time stamp server stamped something else.');
  if (nonce && info.nonce && !sameBytes(stripZeros(info.nonce), stripZeros(nonce))) throw new Error('The time stamp server\'s answer was for another request.');
  return token;
}
const stripZeros = (a) => { let i = 0; while (i < a.length - 1 && a[i] === 0) i++; return a.subarray(i); };

// Asks a server for a time stamp over `data`. `send(url, req)` posts the request (the app does it)
// and returns the answer's bytes.
export async function getTimestamp(url, data, send) {
  const want = await timestampRequest(data);
  const resp = await send(url, want.req);
  return tokenFromResponse(resp, want);
}

// The signature with a time stamp of its signature value added (as Acrobat and others do it). What
// the digital ID signed is untouched, so the signature stays valid.
export async function addSignatureTimestamp(cms, url, send) {
  const b = cms;
  const parts = signedData(b);
  const { si, sigNode, unsigned } = firstSigner(b, parts);
  const token = await getTimestamp(url, octets(b, sigNode), send);
  const attr = enc(0x30, oidBytes(OID.tsToken), enc(0x31, token));
  const keep = unsigned ? unsigned.kids.map((k) => raw(b, k)) : [];
  const newSi = enc(0x30, ...si.kids.filter((k) => k !== unsigned).map((k) => raw(b, k)), enc(0xa1, ...keep, attr));
  const set = enc(0x31, newSi, ...parts.signerInfos.kids.slice(1).map((k) => raw(b, k)));
  const sd = enc(0x30, ...parts.sd.kids.slice(0, -1).map((k) => raw(b, k)), set);
  return enc(0x30, raw(b, parts.ci.kids[0]), enc(0xa0, sd));
}

// ---------- reading time stamps ----------

function genTime(b, n) {
  const m = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})?(\.\d+)?Z$/.exec(new TextDecoder('latin1').decode(body(b, n)));
  if (!m) return null;
  return Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +(m[6] || 0)) + Math.round(+(m[7] || 0) * 1000);
}

// What a token says: { time (ms), hashAlg, hash, nonce, eContent, parts }.
function readTstInfo(token) {
  const parts = signedData(token);
  const encap = parts.encap;
  if (oidText(token, encap.kids[0]) !== OID.tstInfo) throw new Error('Not a time stamp');
  const eContent = octets(token, encap.kids[1].kids[0]);
  const t = node(eContent, 0);
  const imprint = t.kids[2];
  const nonce = t.kids.slice(5).find((k) => k.tag === 0x02);
  return {
    time: genTime(eContent, t.kids[4]), hashAlg: HASHES[oidText(eContent, imprint.kids[0].kids[0])],
    hash: octets(eContent, imprint.kids[1]), nonce: nonce ? body(eContent, nonce) : null, eContent, parts,
  };
}

function certParts(c) {
  const cert = node(c, 0);
  const tbs = cert.kids[0];
  const o = tbs.kids[0].tag === 0xa0 ? 1 : 0;
  return { serial: raw(c, tbs.kids[o]), issuer: raw(c, tbs.kids[o + 2]), subject: tbs.kids[o + 4], spki: tbs.kids[o + 5], tbs };
}
// A certificate's common name (or organization).
export function certName(c) {
  try {
    const { subject } = certParts(c);
    const find = (oid) => {
      for (const rdn of subject.kids) for (const atv of rdn.kids) if (oidText(c, atv.kids[0]) === oid) return new TextDecoder().decode(body(c, atv.kids[1]));
      return '';
    };
    return find(OID.cn) || find(OID.org);
  } catch { return ''; }
}

const CURVES = { '1.2.840.10045.3.1.7': ['P-256', 32], '1.3.132.0.34': ['P-384', 48], '1.3.132.0.35': ['P-521', 66] };
// Does `cert`'s key make `sig` over `data` (with this hash and signature algorithm)?
async function keyVerifies(cert, sigAlgOid, hash, sig, data) {
  const { spki } = certParts(cert);
  const spkiBytes = raw(cert, spki);
  const keyAlg = oidText(cert, spki.kids[0].kids[0]);
  try {
    if (keyAlg === '1.2.840.10045.2.1') {
      const [curve, size] = CURVES[oidText(cert, spki.kids[0].kids[1])] || [];
      if (!curve) return false;
      const s = node(sig, 0);
      const fix = (n) => { let v = body(sig, n); while (v.length > size && v[0] === 0) v = v.subarray(1); const o = new Uint8Array(size); o.set(v, size - v.length); return o; };
      const key = await crypto.subtle.importKey('spki', spkiBytes, { name: 'ECDSA', namedCurve: curve }, false, ['verify']);
      return await crypto.subtle.verify({ name: 'ECDSA', hash }, key, concat([fix(s.kids[0]), fix(s.kids[1])]), data);
    }
    if (sigAlgOid === '1.2.840.113549.1.1.10') { // RSA-PSS
      const key = await crypto.subtle.importKey('spki', spkiBytes, { name: 'RSA-PSS', hash }, false, ['verify']);
      const salt = { 'SHA-1': 20, 'SHA-256': 32, 'SHA-384': 48, 'SHA-512': 64 }[hash];
      return await crypto.subtle.verify({ name: 'RSA-PSS', saltLength: salt }, key, sig, data);
    }
    const key = await crypto.subtle.importKey('spki', spkiBytes, { name: 'RSASSA-PKCS1-v1_5', hash }, false, ['verify']);
    return await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, sig, data);
  } catch { return false; }
}

// Checks a time stamp token against the bytes it should stamp: { time, tsa, certs, imprintOk,
// sealOk (the authority's own signature on it is intact), ok }.
export async function checkToken(token, data) {
  const info = readTstInfo(token);
  const out = { time: info.time, tsa: '', certs: info.parts.certs, imprintOk: false, sealOk: false, ok: false };
  if (data && info.hashAlg) out.imprintOk = sameBytes(await digest(info.hashAlg, data), info.hash);
  const si = info.parts.signerInfos.kids[0];
  const k = si.kids;
  const hash = HASHES[oidText(token, k[2].kids[0])];
  const sa = k[3].tag === 0xa0 ? k[3] : null;
  const sigAlgNode = k[sa ? 4 : 3];
  const sig = octets(token, k[sa ? 5 : 4]);
  let signed = info.eContent;
  if (sa) {
    // The authority signed its attributes, one of which is the hash of what it says.
    let md = null;
    for (const a of sa.kids) if (oidText(token, a.kids[0]) === OID.messageDigest) md = octets(token, a.kids[1].kids[0]);
    if (!md || !hash || !sameBytes(md, await digest(hash, info.eContent))) return out;
    signed = enc(0x31, ...sa.kids.map((a) => raw(token, a)));
  }
  // The authority's certificate: the one its signer ID names (issuer and serial), else whichever key fits.
  const sid = k[1];
  const named = sid.tag === 0x30 ? info.parts.certs.filter((c) => { const p = certParts(c); return sameBytes(p.issuer, raw(token, sid.kids[0])) && sameBytes(p.serial, raw(token, sid.kids[1])); }) : [];
  const sigAlg = oidText(token, sigAlgNode.kids[0]);
  for (const c of named.length ? named : info.parts.certs) {
    if (hash && await keyVerifies(c, sigAlg, hash, sig, signed)) {
      out.sealOk = true;
      out.tsa = certName(c);
      out.certs = [c, ...info.parts.certs.filter((x) => x !== c)];
      break;
    }
  }
  out.ok = out.imprintOk && out.sealOk;
  return out;
}

// The time stamp inside a signature (CMS), checked: as checkToken, or null when it has none.
export async function signatureTimestamp(cms) {
  // (a signature this can't read is left to the app's own check: no time stamp found, not a bad one)
  let token, stamped;
  try {
    const parts = signedData(cms);
    const { sigNode, unsigned } = firstSigner(cms, parts);
    const a = unsigned?.kids.find((k) => k.kids?.[0]?.tag === 0x06 && oidText(cms, k.kids[0]) === OID.tsToken);
    if (!a) return null;
    token = raw(cms, a.kids[1].kids[0]).slice();
    stamped = octets(cms, sigNode);
  } catch { return null; }
  try { return await checkToken(token, stamped); } catch { return { ok: false, damaged: true }; }
}

// A document time stamp (the signature of a ETSI.RFC3161 field) over the file's signed bytes.
export async function documentTimestamp(token, signedBytes) {
  try { return await checkToken(token, signedBytes); } catch { return { ok: false, damaged: true }; }
}

// Time stamp servers offered by default (free, SHA-256, and trusted by Acrobat's list, so Acrobat,
// Bluebeam and Foxit show the time as verified).
export const TSA_SERVERS = [
  { id: 'digicert', name: 'DigiCert', url: 'http://timestamp.digicert.com' },
  { id: 'globalsign', name: 'GlobalSign', url: 'http://timestamp.globalsign.com/tsa/r6advanced1' },
  { id: 'sectigo', name: 'Sectigo', url: 'http://timestamp.sectigo.com' },
  { id: 'sslcom', name: 'SSL.com', url: 'http://ts.ssl.com' },
];

// (the DER helpers, for building signatures in src/cms.js)
export const der = { node, raw, body, enc, concat, oidBytes, oidText, certParts };
