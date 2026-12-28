// Bates numbers: one running number stamped on every page of a set of files (ABC000001,
// ABC000002…), the way Bluebeam and Acrobat do it. The number runs on from one file to the next,
// so a submittal, a claim or a production set has one unbroken range. Pure helpers: the
// Header & footer dialog and Batch › a whole folder put the text on the pages.

export const BATES_DEFAULT = { prefix: '', start: 1, digits: 6, suffix: '', slot: 'fr' };
export const BATES_MAX_DIGITS = 12;

// Settings as stored (or typed) → clean settings.
export function batesSettings(o = {}) {
  const n = { ...BATES_DEFAULT, ...o };
  // An empty box means "not set" (Number('') would be 0), so it falls back to the default.
  const num = (v) => (v === '' || v == null || (typeof v === 'string' && !v.trim()) ? NaN : Math.floor(Number(v)));
  const start = num(n.start);
  const digits = num(n.digits);
  return {
    prefix: String(n.prefix ?? '').replace(/\s+/g, ' '),
    suffix: String(n.suffix ?? '').replace(/\s+/g, ' '),
    start: Number.isFinite(start) && start >= 0 ? start : 1,
    digits: Number.isFinite(digits) ? Math.min(BATES_MAX_DIGITS, Math.max(1, digits)) : 6,
    slot: ['hl', 'hc', 'hr', 'fl', 'fc', 'fr'].includes(n.slot) ? n.slot : 'fr',
  };
}

// The number n written out: prefix, n padded with zeros to the number of digits, suffix.
// A number with more digits than asked for is written in full (never cut).
export function formatBates(n, o) {
  const s = batesSettings(o);
  return `${s.prefix}${String(Math.max(0, Math.floor(n))).padStart(s.digits, '0')}${s.suffix}`;
}

// Where each file's numbers start and end, given each file's page count, in order. The next
// number is the one after the last page (for "Continue from the last file").
export function batesPlan(pageCounts, start) {
  let n = Math.max(0, Math.floor(Number(start) || 0));
  const files = pageCounts.map((c) => {
    const pages = Math.max(0, Math.floor(c) || 0);
    const r = { first: n, last: n + pages - 1, pages };
    n += pages;
    return r;
  });
  return { files, next: n };
}

// A range for a message ("ABC000001 – ABC000012", or just one number for a one-page file).
export function batesRange(first, last, o) {
  if (last < first) return '';
  return first === last ? formatBates(first, o) : `${formatBates(first, o)} – ${formatBates(last, o)}`;
}

// Puts {bates} into one of the six header & footer spots, keeping what's already there.
// slots: { hl, hc, hr, fl, fc, fr } → a new object.
export function withBatesSlot(slots, slot) {
  const out = { ...slots };
  const cur = String(out[slot] || '');
  if (/\{bates\}/i.test(cur)) return out;
  out[slot] = cur.trim() ? (slot[1] === 'l' ? `{bates}   ${cur}` : `${cur}   {bates}`) : '{bates}';
  return out;
}

// The six spots with every {bates} taken out (and the spaces left around it).
export function withoutBates(slots) {
  const out = { ...slots };
  for (const k of ['hl', 'hc', 'hr', 'fl', 'fc', 'fr']) {
    if (out[k] == null) continue;
    out[k] = String(out[k]).replace(/\s*\{bates\}\s*/gi, '   ').trim();
  }
  return out;
}

// True when any of the six spots uses {bates}.
export function usesBates(slots) {
  return ['hl', 'hc', 'hr', 'fl', 'fc', 'fr'].some((k) => /\{bates\}/i.test(String(slots?.[k] || '')));
}

// Natural order for files (A-2 before A-10), folder by folder, as people expect a set to run.
export function batesFileOrder(paths) {
  const coll = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
  const parts = (p) => p.split(/[\\/]/);
  return [...paths].sort((a, b) => {
    const pa = parts(a);
    const pb = parts(b);
    const n = Math.min(pa.length, pb.length);
    for (let i = 0; i < n - 1; i++) {
      const c = coll.compare(pa[i], pb[i]);
      if (c) return c;
    }
    // Files in a folder come before that folder's subfolders.
    if (pa.length !== pb.length) return pa.length - pb.length;
    return coll.compare(pa[n - 1], pb[n - 1]);
  });
}
