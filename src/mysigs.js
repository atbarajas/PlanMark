// My Signatures: handwritten signatures and initials kept on this computer, placed on drawings from
// the Signatures panel (as RedColumn does). Each one is made by drawing it, typing a name in a script
// font, or from a scan or photo (its white paper taken out), and kept as a see-through PNG.
//
// A placed signature is an ordinary picture stamp that also carries `sig`: who signed, when, an
// optional reason, and a fingerprint of the document's markups at that moment. If the markups change
// afterwards, the fingerprint no longer matches and the panel says so. It isn't a digital signature
// (anyone could copy the picture); it's a record of what was there when it was signed. Signatures are
// left out of the fingerprint, so a second person can countersign without upsetting the first.

export const INK_COLORS = [['#111827', 'Black'], ['#1e3a8a', 'Blue'], ['#991b1b', 'Red']];

// Handwriting fonts the Mac and Windows have (the first one found is used).
export const SIG_FONTS = [
  ['Script', '"Snell Roundhand", "Segoe Script", "Brush Script MT", "Lucida Handwriting", cursive'],
  ['Brush', '"Brush Script MT", "Segoe Script", "Snell Roundhand", cursive'],
  ['Handwriting', '"Bradley Hand", "Segoe Print", "Lucida Handwriting", "Comic Sans MS", cursive'],
  ['Formal', '"Palatino Linotype", Palatino, "Book Antiqua", Georgia, serif'],
];

// "Jane Q. Smith" -> "JQS".
export const initialsOf = (name) => String(name || '').split(/[\s.\-]+/).filter(Boolean).map((w) => w[0].toUpperCase()).join('');

// Makes a scanned or photographed signature's paper see-through, so only the ink is placed:
// light pixels go clear, mid-greys fade, dark ink stays.
export function knockOutPaper(ctx, w, h) {
  const img = ctx.getImageData(0, 0, w, h);
  const d = img.data;
  for (let i = 0; i < d.length; i += 4) {
    const lum = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
    if (lum > 200) d[i + 3] = 0;
    else if (lum > 150) d[i + 3] = Math.round(d[i + 3] * ((200 - lum) / 50));
  }
  ctx.putImageData(img, 0, 0);
}

// The part of a canvas with ink on it (plus a little room), as a new canvas; null if it's blank.
export function trimCanvas(src, pad = 8) {
  const { width, height } = src;
  const data = src.getContext('2d').getImageData(0, 0, width, height).data;
  let x0 = width; let y0 = height; let x1 = -1; let y1 = -1;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (data[(y * width + x) * 4 + 3] > 8) {
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        if (y < y0) y0 = y;
        if (y > y1) y1 = y;
      }
    }
  }
  if (x1 < 0) return null;
  x0 = Math.max(0, x0 - pad); y0 = Math.max(0, y0 - pad);
  x1 = Math.min(width - 1, x1 + pad); y1 = Math.min(height - 1, y1 + pad);
  const out = document.createElement('canvas');
  out.width = x1 - x0 + 1;
  out.height = y1 - y0 + 1;
  out.getContext('2d').drawImage(src, x0, y0, out.width, out.height, 0, 0, out.width, out.height);
  return out;
}

// A canvas as PNG bytes.
export function canvasPng(canvas) {
  const b64 = canvas.toDataURL('image/png').split(',')[1];
  return Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
}

// Keys that change without the markup itself changing (when it was last touched, working state).
const SKIP_KEYS = new Set(['modified', 'natPending', 'firstLeader']);
// The same markup always writes the same text: keys in order, numbers to a thousandth of a point
// (saving and opening again mustn't change the fingerprint).
function canon(v) {
  if (typeof v === 'number') return Number.isFinite(v) ? Math.round(v * 1000) / 1000 : null;
  if (Array.isArray(v)) return v.map(canon);
  if (v && typeof v === 'object') {
    const o = {};
    for (const k of Object.keys(v).sort()) if (!SKIP_KEYS.has(k) && !k.startsWith('_') && v[k] !== undefined) o[k] = canon(v[k]);
    return o;
  }
  return v;
}

// Fingerprint (SHA-256, hex) of the document's markups, signatures left out, and its page count.
export async function markupsDigest(items, pageCount) {
  const mine = items.filter((it) => !it.sig && it.id !== 'draft').map(canon).sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const bytes = new TextEncoder().encode(JSON.stringify({ pages: pageCount, markups: mine }));
  const h = await crypto.subtle.digest('SHA-256', bytes);
  return [...new Uint8Array(h)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

// "Signed by Jane Smith on 12/4/2026, 3:05 PM (Approved for construction)" ("Initialed by…" for initials): shown in other apps
// (the stamp's comment) and in PlanMark's lists.
export function signedText(sig) {
  if (!sig) return '';
  const when = sig.at ? new Date(sig.at).toLocaleString([], { dateStyle: 'short', timeStyle: 'short' }) : '';
  return `${sig.initials ? 'Initialed' : 'Signed'} by ${sig.by || 'Unknown'}${when ? ` on ${when}` : ''}${sig.reason ? ` (${sig.reason})` : ''}`;
}
