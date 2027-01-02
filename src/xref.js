// The list of objects at the end of a PDF (its cross-reference table), in one piece.
//
// pdf-lib leaves out the numbers of objects that are gone, and starts a new section of the table after
// each gap. A file that has had no updates may only have one section, from 0 on (ISO 32000, 7.5.4).
// Most apps don't mind, but Acrobat calls a certified PDF with such gaps invalid. Here the missing
// numbers are listed as free, as the standard says. Only the table is written again: it comes after
// every object, so nothing else in the file moves.

const FREE_MAX = 1000000; // (20 bytes each: a file with wild numbers stays as it is rather than grow out of hand)

const text = (b) => { let s = ''; for (let i = 0; i < b.length; i += 8192) s += String.fromCharCode(...b.subarray(i, i + 8192)); return s; };

export function wholeXref(bytes) {
  const end = /startxref\s+(\d+)\s+%%EOF\s*$/.exec(text(bytes.subarray(Math.max(0, bytes.length - 64))));
  const at = end ? +end[1] : bytes.length;
  if (text(bytes.subarray(at, at + 5)) !== 'xref\n') return bytes; // (one with its objects in streams, or not written by pdf-lib)
  const parts = []; // each section: its first number, how many, and where its lines are (20 bytes each)
  let pos = at + 5;
  for (;;) {
    const m = /^(\d+) (\d+)\n/.exec(text(bytes.subarray(pos, pos + 32)));
    if (!m) break;
    parts.push({ first: +m[1], count: +m[2], from: pos + m[0].length });
    pos += m[0].length + +m[2] * 20;
  }
  const trailer = bytes.subarray(pos);
  if (parts.length < 2 || parts[0].first !== 0 || !/^\s*trailer/.test(text(trailer.subarray(0, 16)))) return bytes;
  const free = [];
  for (let i = 1; i < parts.length; i++) {
    const gap = parts[i - 1].first + parts[i - 1].count;
    if (parts[i].first < gap || free.length + parts[i].first - gap > FREE_MAX) return bytes;
    for (let n = gap; n < parts[i].first; n++) free.push(n);
  }
  const last = parts[parts.length - 1];
  const head = `xref\n0 ${last.first + last.count}\n`;
  const rows = at + head.length;
  const out = new Uint8Array(rows + (last.first + last.count) * 20 + trailer.length);
  const put = (s, o) => { for (let i = 0; i < s.length; i++) out[o + i] = s.charCodeAt(i); };
  out.set(bytes.subarray(0, at));
  put(head, at);
  for (const { first, count, from } of parts) out.set(bytes.subarray(from, from + count * 20), rows + first * 20);
  // The free numbers are a chain: 0 names the first, each names the next, the last names 0.
  [0, ...free].forEach((n, i) => put(`${String(free[i] || 0).padStart(10, '0')} ${n ? '00001' : '65535'} f \n`, rows + n * 20));
  out.set(trailer, out.length - trailer.length);
  return out;
}
