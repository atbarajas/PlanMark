// Drawing sets: a sheet index over many PDFs, with a revision history for every sheet.
//
// A set is a small JSON file (Name.planmarkset) saved next to the drawings. Each sheet (e.g.
// "C-101 Grading Plan") lists its versions oldest → newest; the last one is current. A version points
// at a page of a PDF by a path relative to the set file, so the folder can be moved or shared.
//
//   { planmarkSet: 1, name, titleBlock: { number, title, rev },  // regions as unrotated-page fractions (or null)
//     sheets: [{ id, number, title, versions: [{ id, file, page, rev, date, added, superseded, source?, sourcePage? }] }] }
//
// This module has the logic only (reading sheet numbers off pages, matching new drawings to sheets,
// revision numbering, carrying markups forward); main.js has the panel and dialogs.

import { uid, normRect, hasBends, bentPoints, FINE_ARC } from './geometry.js';
import { isPin, movePin } from './pins.js';
import { mul, inv, apply, renderMapped } from './compare.js';

export const SET_EXT = 'planmarkset';

export function newSet(name) {
  return { planmarkSet: 1, name, titleBlock: { number: null, title: null, rev: null }, sheets: [] };
}

export function parseSet(text) {
  const s = JSON.parse(text);
  if (!s || s.planmarkSet !== 1 || !Array.isArray(s.sheets)) throw new Error('This isn\'t a PlanMark drawing set.');
  // A sheet must have at least one version with a file to be a sheet.
  s.sheets = s.sheets.filter((sh) => sh && Array.isArray(sh.versions) && sh.versions.length && sh.versions.every((v) => v && typeof v.file === 'string'));
  s.titleBlock ||= { number: null, title: null, rev: null };
  return s;
}

export const serializeSet = (s) => JSON.stringify(s, null, 2);
export const currentVersion = (sheet) => sheet.versions[sheet.versions.length - 1];

// ---------- paths (sets store paths relative to the set file's folder) ----------

// Windows paths come with backslashes: they're read as forward slashes (which Windows takes too), so
// sets saved on either system find their sheets on both.
const fwd = (p) => String(p ?? '').replace(/\\/g, '/');
const isAbs = (p) => p.startsWith('/') || /^[A-Za-z]:\//.test(p);
const sameSeg = (a, b, win) => (win ? a.toLowerCase() === b.toLowerCase() : a === b);
export const dirOf = (p) => { const f = fwd(p); return f.slice(0, f.lastIndexOf('/')) || '/'; };
export const baseName = (p) => { const f = fwd(p); return f.slice(f.lastIndexOf('/') + 1); };

// Network paths (//server/share, \\\\server\\share) aren't followed when a set file names them: a set
// file from someone else could otherwise make this computer sign in to a server it names. They
// resolve to nothing. A set kept on a network share still finds its own sheets beside it, on that same
// share ("..": never above the share, nor above the top of a disk).
const isNetwork = (p) => /^\/\//.test(p);
export function resolvePath(setPath, rel) {
  rel = fwd(rel);
  if (isNetwork(rel)) return '';
  if (isAbs(rel)) return rel;
  const base = fwd(setPath);
  const net = isNetwork(base);
  const all = dirOf(base).split('/');
  // The folders, no empty ones in between (so nothing can turn into a network path's "//").
  const floor = net ? 4 : 1; // ['', '', server, share] or [''] / ['C:']
  const parts = net ? ['', '', ...all.slice(2).filter(Boolean)] : [all[0], ...all.slice(1).filter(Boolean)];
  if (parts.length < floor) return '';
  for (const seg of rel.split('/')) {
    if (seg === '..') { if (parts.length > floor) parts.pop(); }
    else if (seg && seg !== '.') parts.push(seg);
  }
  const out = parts.join('/') || '/';
  return isNetwork(out) && !net ? '' : out;
}

export function relativePath(setPath, abs) {
  abs = fwd(abs);
  const win = /^[A-Za-z]:\//.test(abs);
  const from = dirOf(setPath).split('/').filter(Boolean);
  const to = abs.split('/').filter(Boolean);
  let i = 0;
  while (i < from.length && i < to.length && sameSeg(from[i], to[i], win)) i++;
  if (i === 0) return abs; // different volume root: keep it absolute
  return [...from.slice(i).map(() => '..'), ...to.slice(i)].join('/');
}

// ---------- sheet numbers ----------

// Typical sheet numbers: A-101, C1.01, S201, E-2.1A, G001, M-1, FP-101 …
const SHEET_RE = /\b([A-Z]{1,3}[-.]?\d{1,4}(?:[.-]\d{1,3})?[A-Z]?)\b/g;

// Reads the sheet number and revision out of a file name, the way drawings are usually issued:
// "C-101 Grading Plan Rev B.pdf", "C101_R2.pdf", "S-201 (Rev 3).pdf". Underscores count as spaces.
const FILE_REV_RE = /(?:^|[\s.(\[-])(?:REV(?:ISION)?\.?[\s.#-]*([A-Z]?\d{1,2}|[A-Z])|R(\d{1,2}))(?=$|[\s.)\]-])/;
export function sheetFromFileName(name) {
  let s = String(name || '').replace(/\.pdf$/i, '').replace(/_/g, ' ').toUpperCase();
  let rev = '';
  const m = s.match(FILE_REV_RE);
  if (m) { rev = m[1] || m[2]; s = s.slice(0, m.index) + s.slice(m.index + m[0].length); }
  const nums = [...s.matchAll(SHEET_RE)].map((x) => x[0]).filter((n) => /\d/.test(n) && !/^\d/.test(n));
  return { number: nums[0] || '', numbers: nums, rev };
}
export const sheetKey = (n) => String(n || '').toUpperCase().replace(/[\s._-]/g, '');

// Natural sort for sheet numbers: G-001 < C-101 < C-102 < C-1001 by discipline, then number.
const DISCIPLINES = 'GTHVCLSAIQFPDMETRXZO';
export const disciplineOf = (n) => String(n || '').match(/^([A-Z]*)/i)[1].toUpperCase();
// Where a discipline ("C", "SC", "PD"…) comes: first those in the set's own order (a list of
// prefixes, e.g. ["T", "C", "L", "E"]), then the usual drawing-set order by first letter.
export function disciplineRank(prefix, order = null) {
  const i = order ? order.indexOf(prefix) : -1;
  if (i >= 0) return i;
  const d = DISCIPLINES.indexOf(prefix[0] || '~');
  return 1000 + (d < 0 ? 99 : d);
}
export function compareSheets(a, b, order = null) {
  const pa = disciplineOf(a.number);
  const pb = disciplineOf(b.number);
  if (pa !== pb) return disciplineRank(pa, order) - disciplineRank(pb, order) || pa.localeCompare(pb);
  return String(a.number).localeCompare(String(b.number), undefined, { numeric: true });
}

// Next revision after `rev`: 0 → 1, 3 → 4, A → B, Z → AA, P2 → P3; none → 1.
export function nextRev(rev) {
  const r = String(rev || '').trim();
  if (!r) return '1';
  const m = r.match(/^(.*?)(\d+)$/);
  if (m) return m[1] + String(+m[2] + 1).padStart(m[2].length, '0');
  if (/^[A-Z]+$/i.test(r)) {
    const up = r === r.toUpperCase();
    const chars = r.toUpperCase().split('');
    let i = chars.length - 1;
    while (i >= 0 && chars[i] === 'Z') { chars[i] = 'A'; i--; }
    if (i < 0) chars.unshift('A'); else chars[i] = String.fromCharCode(chars[i].charCodeAt(0) + 1);
    return up ? chars.join('') : chars.join('').toLowerCase();
  }
  return `${r}.1`;
}

// Text runs of a PDF.js page as fractions (0..1 across and down) of the unrotated page, which is how
// sheets are drawn: the title block stays in the same place even if a reissue changes /Rotate.
export async function pageRuns(pdfPage) {
  const vp = pdfPage.getViewport({ scale: 1, rotation: 0 });
  const { items } = await pdfPage.getTextContent();
  const runs = [];
  for (const it of items) {
    const s = (it.str || '').trim();
    if (!s) continue;
    const [a, b, c, d, e, f] = it.transform;
    const h = it.height || Math.hypot(c, d);
    const len = it.width || 0;
    const u = [a / (Math.hypot(a, b) || 1), b / (Math.hypot(a, b) || 1)];
    const p0 = vp.convertToViewportPoint(e, f);
    const p1 = vp.convertToViewportPoint(e + u[0] * len, f + u[1] * len);
    const cx = (p0[0] + p1[0]) / 2 / vp.width;
    const cy = (p0[1] + p1[1]) / 2 / vp.height;
    runs.push({ s, x: cx, y: cy, h: h / Math.max(vp.width, vp.height) });
  }
  return runs;
}

const inRegion = (r, run) => run.x >= r[0] && run.x <= r[2] && run.y >= r[1] && run.y <= r[3];
export const regionText = (runs, r) => runs.filter((x) => inRegion(r, x))
  .sort((a, b) => (Math.abs(a.y - b.y) > 0.004 ? a.y - b.y : a.x - b.x)).map((x) => x.s).join(' ').replace(/\s+/g, ' ').trim();

// Reads { number, title, rev } off a page. Uses the set's title-block regions when they've been drawn;
// otherwise a bookmark for the page ("C-101 Grading Plan"), then the most title-block-like sheet
// number on the page (big text, low and to the right, ideally after the word SHEET).
//
// fileName: the PDF's name. Its sheet number breaks ties on the page (a number that's in both the
// file name and the drawing wins), and fills in when the page has none, for one-page PDFs; its
// revision ("… Rev B.pdf") is used unless the set has a revision region. Pass it only for one-page PDFs.
export function detectSheet(runs, { titleBlock, bookmark, fileName } = {}) {
  const tb = titleBlock || {};
  const fromFile = fileName ? sheetFromFileName(fileName) : { number: '', numbers: [], rev: '' };
  const inFile = new Set(fromFile.numbers.map(sheetKey));
  let number = '';
  let title = '';
  let rev = '';
  if (tb.number) {
    const t = regionText(runs, tb.number);
    number = (t.toUpperCase().match(SHEET_RE) || [t])[0] || '';
  }
  if (tb.title) title = regionText(runs, tb.title);
  if (tb.rev) {
    const t = regionText(runs, tb.rev).replace(/^REV(ISION)?\.?\s*(NO\.?)?\s*[:#]?\s*/i, '');
    rev = t.split(/\s+/)[0] || '';
  }
  if (!number && bookmark) {
    const m = bookmark.toUpperCase().match(SHEET_RE);
    if (m) {
      number = m[0];
      if (!title) title = bookmark.slice(bookmark.toUpperCase().indexOf(m[0]) + m[0].length).replace(/^[\s:–—-]+/, '').trim();
    }
  }
  if (!number) {
    let best = null;
    for (const r of runs) {
      const up = r.s.toUpperCase();
      for (const m of up.matchAll(SHEET_RE)) {
        const before = up.slice(0, m.index);
        if (/SCALE|NTS|DATE|FT|IN\b/.test(before.slice(-8))) continue;
        let score = r.h * 40 + r.x + r.y;            // big text, bottom-right of the sheet
        // "SEE SHEET C-501", "REFER TO DWG C-501", "DETAIL 3/C-501": a reference to another sheet, not this one.
        if (/\b(SEE|REFER\s+TO|REF\.?|PER|ON|FROM|TO|ALSO|AND|DETAIL\s+\S+\s*\/?)\s*(SHEETS?|DWGS?\.?|DRAWINGS?)?\s*(NO\.?|#)?\s*$/.test(before) || /\/\s*$/.test(before)) score -= 5;
        else if (/(SHEET|DWG|DRAWING)\s*(NO\.?|NUMBER|#)?\s*:?\s*$/.test(before)) score += 3;
        if (up.trim() === m[0]) score += 1;           // a run that's only the number
        if (inFile.has(sheetKey(m[0]))) score += 10;  // the same number is in the file name
        if (!/\d/.test(m[0]) || /^\d/.test(m[0])) continue;
        if (!best || score > best.score) best = { score, n: m[0], run: r, at: m.index };
      }
    }
    if (best) {
      number = best.n;
      if (!title) {
        // "SAMPLE PROJECT - SHEET A-101 - PLANS AND DETAILS" → "PLANS AND DETAILS"
        const parts = best.run.s.split(/\s+[-–—|]\s+/);
        const i = parts.findIndex((p) => p.toUpperCase().includes(best.n));
        if (i >= 0 && parts[i + 1]) title = parts.slice(i + 1).join(' - ').trim();
      }
    }
  }
  if (!number) number = fromFile.number;
  // No title yet: the file name's words after the sheet number ("05 L-1 LAYOUT STA 7+26 to STA 16+00.pdf").
  if (!title && fileName && number) {
    const plain = String(fileName).replace(/\.pdf$/i, '').replace(/_/g, ' ');
    const at = plain.toUpperCase().indexOf(number.toUpperCase());
    if (at >= 0) {
      title = plain.slice(at + number.length).replace(FILE_REV_RE, ' ').replace(/^[\s:–—.-]+/, '')
        .replace(/[\s(\[]*\)?\s*$/, '').trim();
    }
  }
  if (!tb.rev && fromFile.rev) rev = fromFile.rev;  // a revision in the file name is deliberate
  if (!rev && !tb.rev) {
    // "REV 2" / "REVISION: B" (the highest one if a revision table lists several)
    const revs = [];
    for (const r of runs) for (const m of r.s.matchAll(/\bREV(?:ISION)?(?:\.\s*|\s+|\s*[:#]\s*)(?:NO\.?\s*[:#]?\s*)?([A-Z]?\d{1,2}|[A-Z])\b/gi)) revs.push(m[1].toUpperCase());
    if (revs.length) rev = revs.sort((a, b) => a.localeCompare(b, undefined, { numeric: true })).pop();
  }
  // "PLANS AND DETAILS - REV 2": the revision belongs in the Rev column, not the sheet's title.
  title = title.replace(/[\s,–—-]*\bREV(?:ISION)?(?:\.|\s)\s*(?:NO\.?\s*)?[:#]?\s*(?:[A-Z]?\d{1,2}|[A-Z])\s*$/i, '');
  return { number, title: title.replace(/\s+/g, ' ').trim().slice(0, 80), rev };
}

// Bookmark titles by page index, for PDFs whose outline lists the sheets.
export async function bookmarksByPage(pdf) {
  const out = {};
  try {
    const seen = new Set();
    const walk = async (nodes, depth = 0) => {
      if (depth > 32) return; // an outline deeper than any real one (or looping back on itself): stop
      for (const n of nodes || []) {
        if (seen.has(n)) continue;
        seen.add(n);
        try {
          const dest = typeof n.dest === 'string' ? await pdf.getDestination(n.dest) : n.dest;
          if (dest?.[0]) {
            const i = await pdf.getPageIndex(dest[0]);
            out[i] ??= n.title;
          }
        } catch { /* broken bookmark */ }
        await walk(n.items, depth + 1);
      }
    };
    await walk(await pdf.getOutline());
  } catch { /* no outline */ }
  return out;
}

// Pairs each incoming page with an existing sheet by sheet number or, failing that, by file name: a
// reissued "Grading.pdf" (page 2) replaces the sheet that was page 2 of the old "Grading.pdf". Else new.
export function matchToSheets(set, rows) {
  const byKey = new Map(set.sheets.map((s) => [sheetKey(s.number), s]));
  const byFile = new Map();
  for (const s of set.sheets) for (const v of s.versions) byFile.set(`${baseName(v.file).toLowerCase()}#${v.page}`, s);
  for (const r of rows) {
    const s = (r.number ? byKey.get(sheetKey(r.number)) : null) || (r.path ? byFile.get(`${baseName(r.path).toLowerCase()}#${r.page}`) : null) || null;
    r.sheetId = s ? s.id : 'new';
    if (s && !r.revDetected) r.rev = nextRev(currentVersion(s).rev);
  }
  return rows;
}

// Which of two revision marks is later: numbers by value (2 < 10), sub-revisions after their number
// (1 < 1.1 < 1A < 2), letters in order (A < B, Z < AA), a number after a letter (B < 0: "issued for
// construction" after the lettered issues), blank first. "Rev 2", "Rev-2" and "Rev. 2" are 2.
export function revOrder(a, b) {
  const s = (v) => String(v ?? '').trim().replace(/^rev(ision)?\.?[\s-]*/i, '');
  const x = s(a);
  const y = s(b);
  if (!x || !y) return (x ? 1 : 0) - (y ? 1 : 0);
  const nx = /^\d/.test(x); // (starts with a number: 1, 1.1, 1A)
  const ny = /^\d/.test(y);
  if (nx !== ny) return nx ? 1 : -1;
  if (/^[a-z]+$/i.test(x) && /^[a-z]+$/i.test(y) && x.length !== y.length) return x.length - y.length; // (Z, then AA)
  return x.localeCompare(y, undefined, { numeric: true, sensitivity: 'base' });
}

const revKind = (rev) => { const s = String(rev ?? '').trim().replace(/^rev(ision)?\.?[\s-]*/i, ''); return !s ? '' : /^\d/.test(s) ? 'number' : 'letter'; };

// Where a revision goes in a sheet's history (oldest first): the end, unless it's an earlier one.
// Letters against numbers can be either way round ("A" after "0"), so that alone doesn't make it
// earlier: it's compared with the nearest one of its own kind. mixed: letters come before numbers.
export function revSlot(versions, rev, mixed = false) {
  const kind = revKind(rev);
  let at = versions.length;
  if (!kind) return at;
  for (let i = versions.length - 1; i >= 0; i--) {
    const k = revKind(versions[i].rev);
    if (!k || (k !== kind && !mixed)) continue;
    if (revOrder(rev, versions[i].rev) >= 0) break;
    at = i;
  }
  return at;
}

// Pages added together that are revisions of one new sheet: the same number, each with a different
// revision read off it. They point at the first one ("row:<id>") instead of being sheets of their own.
// Without revisions to tell them apart they stay separate (a number can be misread).
export function pairIncoming(rows) {
  const roots = new Map(); // number -> { id, revs }
  const revKey = (r) => String(r.rev ?? '').trim().toUpperCase();
  for (const r of rows) if (r.sheetId?.startsWith('row:') && !r.sheetFixed) r.sheetId = 'new';
  for (const r of rows) {
    if (r.sheetId !== 'new' || r.sheetFixed || r.include === false || !r.revDetected || !r.rev || !sheetKey(r.number)) continue;
    const g = roots.get(sheetKey(r.number));
    if (!g) { roots.set(sheetKey(r.number), { id: r.id, revs: new Set([revKey(r)]) }); continue; }
    if (g.revs.has(revKey(r))) continue;
    g.revs.add(revKey(r));
    r.sheetId = `row:${g.id}`;
  }
  return rows;
}

// The order pages go into the set, and what each one does to the files. Several revisions of one sheet
// go in oldest first, so each is superseded by the next. path(v): a version's PDF. Returns, per page:
//   { r, key, sheet,   key: which sheet (its id, or the first of the new pages it goes with); sheet: null if new
//     at,              its place in the sheet's versions
//     older,           an earlier revision than the current one: it goes behind it
//     over,            the current revision it goes in front of, when one is a letter and one a number
//     next,            the PDF of the revision it replaces (or goes behind), if any
//     into }           merge: the PDF its page is put in, null when it stays a file of its own
export function planRevisions(set, rows, { merge = false, path = (v) => v.file } = {}) {
  const byId = new Map(rows.map((r) => [r.id, r]));
  const keyOf = (r) => {
    const seen = new Set();
    let q = r;
    while (q.sheetId?.startsWith('row:') && !seen.has(q.id)) {
      seen.add(q.id);
      const to = byId.get(q.sheetId.slice(4));
      if (!to) return q.sheetId; // (that page was left out: the rest still go together)
      q = to;
    }
    return !q.sheetId || q.sheetId === 'new' || q.sheetId.startsWith('row:') ? `row:${q.id}` : q.sheetId;
  };
  const groups = new Map();
  for (const r of rows) { const k = keyOf(r); if (!groups.has(k)) groups.set(k, []); groups.get(k).push(r); }
  const out = [];
  for (const [key, list] of groups) {
    const sheet = set.sheets.find((s) => s.id === key) || null;
    const vers = (sheet?.versions || []).map((v) => ({ rev: v.rev, path: path(v) }));
    const sorted = list.map((r, i) => ({ r, i })).sort((a, b) => revOrder(a.r.rev, b.r.rev) || a.i - b.i);
    // Letters and numbers added together: letters are the earlier ones, for all of them.
    const kinds = new Set(list.map((r) => revKind(r.rev)));
    const mixed = kinds.has('letter') && kinds.has('number');
    for (const { r } of sorted) {
      const at = revSlot(vers, r.rev, mixed);
      const older = at < vers.length;
      const top = vers[vers.length - 1];
      const over = !older && top && !mixed && revKind(r.rev) && revKind(top.rev) && revKind(r.rev) !== revKind(top.rev) ? top.rev : null;
      const next = (older ? vers[at] : vers[vers.length - 1])?.path || null;
      const into = merge && next && next !== r.path ? next : null;
      vers.splice(at, 0, { rev: r.rev, path: into || r.path });
      out.push({ r, key, sheet, at, older, over, next, into });
    }
  }
  return out;
}

// The pages that are some sheet's current revision. None of them may be stamped SUPERSEDED, whatever
// else in the set points at the same page.
export const pageKey = (v, path = (x) => x.file) => `${path(v)}#${v.page || 0}`;
export const currentPages = (set, path) => new Set(set.sheets.map((s) => pageKey(currentVersion(s), path)));

// Old revisions of sheets in the set, by PDF: what "Stamp old revisions" stamps. A page that's also
// some sheet's current revision (a file saved over, or used twice) is never one.
export function oldRevisionPages(set, path = (v) => v.file) {
  const current = currentPages(set, path);
  const out = new Map();
  for (const s of set.sheets) for (const v of s.versions.slice(0, -1)) {
    if (current.has(pageKey(v, path))) continue;
    if (!out.has(path(v))) out.set(path(v), new Set());
    out.get(path(v)).add(v.page || 0);
  }
  return out;
}

// ---------- carrying markups forward ----------

// Maps PDF points on one page to the same spot (as a fraction of the page) on another, so markups land
// in place even if the new sheet has a different crop box or size. Measured on the unrotated page, so a
// reissue that only changes the page's /Rotate keeps markups on the drawing they belong to.
// T: a matrix from alignSheets, for a new sheet whose drawing moved.
export function pageMapper(fromPage, toPage, T = pageMatrix(fromPage, toPage)) {
  return (p) => { const [x, y] = apply(T, p); return [+x.toFixed(3), +y.toFixed(3)]; };
}

// The same mapping as a matrix: old-page PDF points -> new-page PDF points.
export function pageMatrix(fromPage, toPage) {
  const a = fromPage.getViewport({ scale: 1, rotation: 0 });
  const b = toPage.getViewport({ scale: 1, rotation: 0 });
  return mul(inv(b.transform), mul([b.width / a.width, 0, 0, b.height / a.height, 0, 0], a.transform));
}

// The other ways a drawing may have gone onto a sheet of another size, as matrices like pageMatrix's:
// fitted evenly, and at the size it was. Only those that put some of it clearly elsewhere (so none for a sheet of
// the same size), by how far that is: on a big sheet a small share is a lot.
function otherFits(fromPage, toPage) {
  const a = fromPage.getViewport({ scale: 1, rotation: 0 });
  const b = toPage.getViewport({ scale: 1, rotation: 0 });
  const [kx, ky] = [b.width / a.width, b.height / a.height];
  const at = (k) => mul(inv(b.transform), mul([k, 0, 0, k, 0, 0], a.transform));
  const out = [];
  for (const M of [at(Math.min(kx, ky)), at(1)]) if ([pageMatrix(fromPage, toPage), ...out].every((O) => farApart(fromPage, toPage, M, O))) out.push(M);
  return out;
}

// Lines up a new revision with the old one when the drawing itself moved on the sheet (or was
// plotted a little bigger or smaller). Returns { T, how, dx, dy, scale }: T maps old-page PDF points
// to new-page ones; dx, dy (points, +x right and +y up as the sheet is drawn) and scale say how far
// the drawing moved. how: 'text' (matched the words both revisions have), 'image' (matched the
// linework, for scans), 'same' (it didn't move) or null (couldn't tell: same spot on the page).
// unsure: the sheet is another size, and neither the words nor the linework say how the drawing was put on it,
// so T is a guess. Ask before anything is placed by it.
export async function alignSheets(oldPage, newPage) {
  const base = pageMatrix(oldPage, newPage);
  const out = (T, how) => {
    const C = mul(T, inv(base)); // the correction, in new-page points
    const b = newPage.getViewport({ scale: 1, rotation: 0 });
    const s = Math.hypot(C[0], C[1]);
    // How far the middle of the sheet moved, measured on the drawing as it's laid out (y up).
    const mid = b.convertToPdfPoint(b.width / 2, b.height / 2);
    const [vx0, vy0] = b.convertToViewportPoint(...mid);
    const [vx1, vy1] = b.convertToViewportPoint(...apply(C, mid));
    const r = { T, how, dx: +(vx1 - vx0).toFixed(2), dy: +(vy0 - vy1).toFixed(2), scale: +s.toFixed(5) };
    if (how && Math.hypot(r.dx, r.dy) < 1 && Math.abs(s - 1) < 0.001 && Math.abs(Math.hypot(C[2], C[3]) - 1) < 0.001) return { ...r, T: base, how: 'same', dx: 0, dy: 0, scale: 1 };
    return r;
  };
  // On another paper size, the drawing may have been stretched to it, fitted to it evenly (24x36 on
  // 11x17), or have stayed the size it was.
  const others = otherFits(oldPage, newPage);
  let tied = null; // ways the words can't tell apart (they're all in one row, say)
  try {
    const found = [];
    for (const M of [base, ...others]) { const t = await alignByText(oldPage, newPage, M); if (t) found.push(t); }
    if (found.length) {
      // Nearly the most words, then the closest to them: words near each other fit a wrong size too, but not exactly.
      const most = Math.max(...found.map((t) => t.n));
      const near = found.filter((t) => t.n >= most * 0.9).sort((x, y) => x.off - y.off);
      const rivals = near.filter((t) => t.off <= near[0].off * 2 + 0.1 && farApart(oldPage, newPage, t.T, near[0].T));
      if (!rivals.length) return out(near[0].T, 'text');
      tied = [near[0], ...rivals].map((t) => t.T);
    }
  } catch { /* no text layer */ }
  try {
    if (!others.length) {
      const m = await alignByImage(oldPage, newPage, base);
      if (m?.moved) return out(m.T, 'image');
    } else {
      const found = [];
      const ways = tied || [base, ...others];
      for (const M of ways) { const m = await alignByImage(oldPage, newPage, M); if (m) found.push(m); }
      found.sort((x, y) => y.s - x.s);
      const [m] = found;
      // (closer together than about two dots of the picture, it can't tell them apart: the better one is near enough)
      const v = newPage.getViewport({ scale: 1, rotation: 0 });
      const far = Math.max(3, 2.5 * Math.max(v.width, v.height) / 1440);
      if (found.length === ways.length && m.s >= 0.6 && !found.some((q) => q.s > m.s * 0.85 && farApart(oldPage, newPage, q.T, m.T, far))) return out(m.T, 'image');
    }
  } catch { /* couldn't render */ }
  return { T: base, how: null, dx: 0, dy: 0, scale: 1, ...(others.length ? { unsure: true } : {}) };
}

// Whether two ways of placing a page on a new one put any part of it in clearly different spots: points on the
// paper, whatever unit the new page counts in (its /UserUnit).
function farApart(page, newPage, A, B, far = 3) {
  const v = page.getViewport({ scale: 1, rotation: 0 });
  const to = newPage.getViewport({ scale: 1, rotation: 0 });
  return [[0, 0], [v.width, 0], [0, v.height], [v.width, v.height]].some(([x, y]) => {
    const p = v.convertToPdfPoint(x, y);
    const [a, b] = [apply(mul(to.transform, A), p), apply(mul(to.transform, B), p)];
    return Math.hypot(a[0] - b[0], a[1] - b[1]) > far;
  });
}

// Words and numbers that appear once on each revision (room names, notes, dimensions…) are pinned
// to the drawing: if most of them moved the same way, so did the drawing.
async function alignByText(oldPage, newPage, base) {
  const words = async (page, M) => {
    const by = new Map();
    for (const it of (await page.getTextContent()).items) {
      const s = (it.str || '').trim();
      if (s.length < 2 || !/[A-Za-z0-9]/.test(s)) continue;
      const p = M ? apply(M, [it.transform[4], it.transform[5]]) : [it.transform[4], it.transform[5]];
      if (by.has(s)) by.get(s).push(p); else by.set(s, [p]);
    }
    return by;
  };
  const [o, n] = await Promise.all([words(oldPage, base), words(newPage, null)]);
  const pairs = [];
  for (const [s, ps] of o) if (ps.length === 1 && n.get(s)?.length === 1) pairs.push([ps[0], n.get(s)[0]]);
  if (pairs.length < 4) return null;
  const unit = newPage.userUnit || 1; // (points on the paper in one of the page's own)
  const TOL = 3 / unit; // points on the paper
  const inliers = (sc, tx, ty) => pairs.filter(([a, b]) => Math.hypot(sc * a[0] + tx - b[0], sc * a[1] + ty - b[1]) < TOL);
  let best = { n: 0 };
  const consider = (sc, tx, ty) => {
    const k = inliers(sc, tx, ty).length;
    if (k > best.n || (k === best.n && sc === 1 && best.sc !== 1)) best = { n: k, sc, tx, ty };
  };
  // Moved: every pair proposes a shift. Moved and resized: two pairs propose a scale and a shift.
  const step = Math.max(1, Math.floor(pairs.length / 300));
  for (let i = 0; i < pairs.length; i += step) consider(1, pairs[i][1][0] - pairs[i][0][0], pairs[i][1][1] - pairs[i][0][1]);
  let seed = 7;
  const rnd = (k) => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % k; };
  for (let t = 0; t < 300; t++) {
    const [a, b] = [pairs[rnd(pairs.length)], pairs[rnd(pairs.length)]];
    const d0 = Math.hypot(a[0][0] - b[0][0], a[0][1] - b[0][1]);
    if (d0 < 72 / unit) continue;
    const sc = Math.hypot(a[1][0] - b[1][0], a[1][1] - b[1][1]) / d0;
    if (sc < 0.8 || sc > 1.25) continue;
    consider(sc, a[1][0] - sc * a[0][0], a[1][1] - sc * a[0][1]);
  }
  if (best.n < 4 || best.n < pairs.length * 0.25) return null;
  // Fit it to all the words that agree.
  const ins = inliers(best.sc, best.tx, best.ty);
  const mean = (arr, f) => arr.reduce((s, x) => s + f(x), 0) / arr.length;
  const [ox, oy, nx, ny] = [mean(ins, (p) => p[0][0]), mean(ins, (p) => p[0][1]), mean(ins, (p) => p[1][0]), mean(ins, (p) => p[1][1])];
  let sc = 1;
  if (best.sc !== 1) {
    const num = ins.reduce((s, [a, b]) => s + (a[0] - ox) * (b[0] - nx) + (a[1] - oy) * (b[1] - ny), 0);
    const den = ins.reduce((s, [a]) => s + (a[0] - ox) ** 2 + (a[1] - oy) ** 2, 0);
    sc = den ? num / den : 1;
  }
  // off: how far the words still are from where this puts them, on average (points on the paper).
  const off = mean(ins, ([a, b]) => Math.hypot(sc * (a[0] - ox) + nx - b[0], sc * (a[1] - oy) + ny - b[1])) * unit;
  return { T: mul([sc, 0, 0, sc, nx - sc * ox, ny - sc * oy], base), n: best.n, off };
}

// For scans (no text): slide the old linework over the new until they overlap best. Shift only.
// Returns { T, s, moved }: s is how much of it overlaps there (0 to 1); null if there's too little to go by.
async function alignByImage(oldPage, newPage, base) {
  const b = newPage.getViewport({ scale: 1, rotation: 0 });
  const render = async (k) => {
    const w = Math.ceil(b.width * k);
    const h = Math.ceil(b.height * k);
    const dev = mul([k, 0, 0, k, 0, 0], b.transform);
    const [cn, co] = await Promise.all([renderMapped(newPage, w, h, dev), renderMapped(oldPage, w, h, mul(dev, base))]);
    const ink = (c, dark) => {
      const d = c.getContext('2d').getImageData(0, 0, w, h).data;
      const m = new Uint8Array(w * h);
      m.n = 0;
      for (let i = 0, j = 0; j < m.length; i += 4, j++) if (d[i] + d[i + 1] + d[i + 2] < dark) { m[j] = 1; m.n++; }
      return m;
    };
    let mn = ink(cn, 400);
    let mo = ink(co, 400);
    if (Math.min(mn.n, mo.n) < 400) { mn = ink(cn, 690); mo = ink(co, 690); } // (thin or faint lines, pale at this size)
    const wide = new Uint8Array(w * h); // the new linework, a pixel thicker
    for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      if (mn[i] || mn[i - 1] || mn[i + 1] || mn[i - w] || mn[i + w]) wide[i] = 1;
    }
    const pts = [];
    for (let i = 0; i < mo.length; i++) if (mo[i]) pts.push(i);
    return { w, h, wide, pts: Int32Array.from(pts), dev };
  };
  const score = (R, dx, dy) => {
    const { w, h, wide, pts } = R;
    const stride = Math.max(1, Math.floor(pts.length / 40000));
    let hit = 0;
    let n = 0;
    for (let j = 0; j < pts.length; j += stride) {
      const x = (pts[j] % w) + dx;
      const y = ((pts[j] / w) | 0) + dy;
      n++;
      if (x >= 0 && y >= 0 && x < w && y < h && wide[y * w + x]) hit++;
    }
    return n ? hit / n : 0;
  };
  const kc = 360 / Math.max(b.width, b.height);
  const C = await render(kc);
  if (C.pts.length < 200) return null;
  const R = Math.round(0.08 * Math.max(C.w, C.h));
  let best = { s: score(C, 0, 0), dx: 0, dy: 0 };
  const zero = best.s;
  for (let dy = -R; dy <= R; dy++) for (let dx = -R; dx <= R; dx++) {
    const s = score(C, dx, dy);
    if (s > best.s + 1e-9) best = { s, dx, dy };
  }
  // Closer: four times the detail, around the best spot.
  const F = await render(kc * 4);
  let fine = { s: score(F, 0, 0), dx: 0, dy: 0 };
  const zeroFine = fine.s;
  for (let dy = best.dy * 4 - 5; dy <= best.dy * 4 + 5; dy++) for (let dx = best.dx * 4 - 5; dx <= best.dx * 4 + 5; dx++) {
    const s = score(F, dx, dy);
    if (s > fine.s + 1e-9) fine = { s, dx, dy };
  }
  // Only when it clearly fits better than leaving it where it is.
  if (fine.s < 0.5 || fine.s < zeroFine * 1.25 || best.s < zero * 1.15) return { T: base, s: zeroFine, moved: false };
  const shift = [1, 0, 0, 1, fine.dx, fine.dy]; // device pixels
  return { T: mul(inv(F.dev), mul(shift, mul(F.dev, base))), s: fine.s, moved: true };
}

// The map as a matrix, and whether it stretches the drawing more one way than the other. (Read far out: a map's
// points are rounded.)
function matrixOf(map) {
  const far = 1e6;
  const [o, x, y] = [[0, 0], [far, 0], [0, far]].map(map);
  const T = [(x[0] - o[0]) / far, (x[1] - o[1]) / far, (y[0] - o[0]) / far, (y[1] - o[1]) / far, ...o];
  const [la, lb] = [Math.hypot(T[0], T[1]), Math.hypot(T[2], T[3])];
  return { T, uneven: Math.abs(la / lb - 1) >= 0.001 || Math.abs(T[0] * T[2] + T[1] * T[3]) >= 0.001 * la * lb };
}

// A curved side is part of a circle; stretched, it isn't one any more. It goes along as the short straight sides
// it's measured by (FINE_ARC), so it follows the drawing and comes to the same quantity. corners: which of the
// points were its own, as those say which scale it goes by (viewportFor).
function straightened(c, T) {
  const closed = ['polygon', 'area', 'volume', 'cloud'].includes(c.type);
  const pts = []; const at = [];
  c.pts.forEach((p, i) => {
    at.push(pts.length);
    if (i === c.pts.length - 1 && !closed) { pts.push(p); return; }
    const side = bentPoints([p, c.pts[(i + 1) % c.pts.length]], [c.bend[i] || 0], false, FINE_ARC);
    pts.push(...side.slice(0, -1));
  });
  c.corners = { of: pts.length, at };
  delete c.bend; delete c.segLabels; // (no length on each little side)
  if (c.type === 'line') c.type = 'polyline';
  return pts.map((p) => apply(T, p).map((n) => +n.toFixed(6)));
}

export function moveItem(it, map, page, extra = {}) {
  const c = JSON.parse(JSON.stringify(it));
  const curved = ['line', 'polyline', 'polylength', 'polygon', 'area', 'volume', 'cloud'].includes(c.type) && hasBends(c) && matrixOf(map);
  c.id = uid();
  c.page = page;
  if (curved?.uneven) c.pts = straightened(c, curved.T);
  else if (c.pts) c.pts = c.pts.map(map);
  if (c.rect) c.rect = normRect(map(c.rect.slice(0, 2)), map(c.rect.slice(2)));
  if (c.quads) c.quads = c.quads.map((q) => q.map(map));
  if (c.cutouts) c.cutouts = c.cutouts.map((h) => h.map(map));
  if (c.clouds) c.clouds = c.clouds.map((h) => h.map(map));
  if (c.knees) c.knees = c.knees.map((k) => k && map(k));
  if (c.leaders) {
    const ids = new Map();
    c.leaders = c.leaders.map((L) => { const id = uid(); ids.set(L.id, id); return { ...L, id, tip: map(L.tip), ...(L.knee ? { knee: map(L.knee) } : {}) }; });
    // Joined legs name each other by leader id ("knee:<id>").
    const re = (k) => String(k).replace(/[^:]+$/, (x) => ids.get(x) || x);
    if (c.joins) c.joins = Object.fromEntries(Object.entries(c.joins).map(([a, b]) => [re(a), re(b)]));
  }
  if (isPin(it)) Object.assign(c, movePin(it, map)); // (its point stays on the spot)
  Object.assign(c, extra);
  if (c.cloudNms && c.cloudNms.of !== c.id) delete c.cloudNms; // (a copy names its clouds afresh)
  // Another app's count marker shape (offsets from its point): turned as the points are (a copy onto a
  // sheet turned another way), keeping its size, which is the marker's Size.
  if (c.marker?.length > 2 && it.pts?.[0]) {
    const p = it.pts[0];
    const o = map(p);
    const unit = (v) => { const d = [v[0] - o[0], v[1] - o[1]]; const l = Math.hypot(d[0], d[1]) || 1; return [d[0] / l, d[1] / l]; };
    const ex = unit(map([p[0] + 1, p[1]]));
    const ey = unit(map([p[0], p[1] + 1]));
    c.marker = c.marker.map(([x, y]) => [Math.round((x * ex[0] + y * ey[0]) * 1000) / 1000, Math.round((x * ex[1] + y * ey[1]) * 1000) / 1000]);
  }
  return c;
}

// A red SUPERSEDED stamp across an old sheet: big outlined letters, corner to corner from the bottom
// left to the top right as the sheet is shown, see-through so the drawing still reads. Just the word
// (owner, 2026-12-11: no date or revision under it).
export function supersededStamp(pdfPage, page) {
  const vp = pdfPage.getViewport({ scale: 1 });
  const m = Math.min(vp.width, vp.height) * 0.03;
  const a = vp.convertToPdfPoint(m, m);
  const b = vp.convertToPdfPoint(vp.width - m, vp.height - m);
  return {
    id: uid(), type: 'stamp', kind: 'text', style: 'diagonal', page, text: 'SUPERSEDED', color: '#e03131', width: 2, opacity: 0.75,
    rect: normRect(a, b), superseded: true,
  };
}

// ---------- Bluebeam set files (.bex) ----------
//
// A Bluebeam set is an XML file listing the PDFs (by path, usually relative to the set file, with
// Windows backslashes), and for each page its sheet number, title, revision and category, plus the
// title-block regions it reads them from ("x y w h | pageW pageH", in points, from the page's
// bottom-left). It becomes a PlanMark set; the Bluebeam file itself isn't changed.
export const BEX_EXT = 'bex';

export function stripRevSuffix(number, rev) {
  const r = String(rev || '').trim().replace(/^0+(?=.)/, '');
  if (!r) return number;
  const esc = r.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const out = number.replace(new RegExp(`[\\s_.-]*\\(?(?:rev(?:ision)?|add(?:endum)?)[\\s_.#-]*0*${esc}\\)?$`, 'i'), '').trim();
  return out || number;
}

export function parseBex(text, name) {
  const xml = new DOMParser().parseFromString(text.replace(/^﻿/, ''), 'application/xml');
  const root = xml.documentElement;
  if (!root || root.nodeName !== 'BluebeamRevuPageSet' || xml.querySelector('parsererror')) throw new Error('This isn\'t a .bex drawing set file (or it\'s damaged).');
  const kids = (el, tag) => [...el.children].filter((c) => c.nodeName === tag);
  const textOf = (el) => (el?.textContent || '').trim();
  const pathOf = (raw) => {
    let p = raw.trim().replace(/\\/g, '/');
    // An absolute Windows path (another computer): keep the folder and file name, looked for next to the set.
    if (/^[A-Za-z]:\//.test(p) || p.startsWith('//')) p = p.split('/').slice(-2).join('/');
    return p;
  };
  const set = newSet(name);
  set.source = 'bluebeam';
  set.categories = [];
  const bySheet = new Map();
  for (const f of kids(root, 'File')) {
    // The path is the file's own text (a CDATA section, repeated at the end).
    const raw = [...f.childNodes].filter((n) => n.nodeType === 4 || (n.nodeType === 3 && n.textContent.trim())).map((n) => n.textContent.trim()).find(Boolean);
    if (!raw) continue;
    const file = pathOf(raw);
    const category = textOf(kids(f, 'Category')[0]);
    if (category && !set.categories.includes(category)) set.categories.push(category);
    for (const pg of kids(f, 'Page')) {
      const tags = {};
      const otherTags = [];
      for (const t of pg.getElementsByTagName('Tag')) {
        const id = t.getAttribute('ID');
        if (id) tags[id] = textOf(t);
        if (!['SheetNumber', 'RevisionNumber', 'SheetName', 'Discipline'].includes(id)) otherTags.push(new XMLSerializer().serializeToString(t).replace(/\sxmlns="[^"]*"/, ''));
      }
      const num = (tag) => { const v = parseFloat(textOf(kids(pg, tag)[0])); return Number.isFinite(v) ? v : null; };
      // What Bluebeam had for this page, so saving back into the .bex keeps it as it was.
      const bex = { number: tags.SheetNumber || '', label: textOf(kids(pg, 'Label')[0]), w: num('Width'), h: num('Height'), discipline: 'Discipline' in tags, tags: otherTags };
      const page = parseInt(textOf(kids(pg, 'Index')[0]), 10) || 0;
      const rev = tags.RevisionNumber || '';
      // A sheet number that ends with its own revision ("C-101_REV 02", "Sheet 29_Rev 02") is that sheet,
      // revision 02: the revisions of one sheet go together instead of being separate sheets.
      const number = stripRevSuffix(tags.SheetNumber || textOf(kids(pg, 'Label')[0]) || baseName(file).replace(/\.pdf$/i, ''), rev);
      const key = sheetKey(number) || `${file}#${page}`;
      let sheet = bySheet.get(key);
      if (!sheet) {
        sheet = { id: uid(), number, title: tags.SheetName || '', category, versions: [] };
        bySheet.set(key, sheet);
        set.sheets.push(sheet);
      }
      sheet.versions.push({ id: uid(), file, page, rev, date: '', added: new Date().toISOString().slice(0, 10), bex });
    }
  }
  for (const c of kids(root, 'Category')) { const t = textOf(c); if (t && !set.categories.includes(t)) set.categories.push(t); }
  // Several files for one sheet: oldest revision first, the newest is current.
  const revKey = (r) => (/^\d+$/.test(r) ? r.padStart(6, '0') : r);
  for (const s of set.sheets) {
    s.versions.sort((a, b) => revKey(a.rev).localeCompare(revKey(b.rev)));
    s.versions.forEach((v, i) => { if (i < s.versions.length - 1) v.superseded = true; });
    if (s.versions.length === 1 && s.versions[0].rev === '0') s.versions[0].rev = '';
  }
  // Title-block regions, as fractions of the page from its top-left.
  const region = (id) => {
    const tf = [...root.getElementsByTagName('TagField')].find((t) => textOf(t.getElementsByTagName('ID')[0]) === id);
    const r = tf && textOf(tf.getElementsByTagName('Region')[0]);
    const m = r && r.match(/^([\d.-]+)\s+([\d.-]+)\s+([\d.-]+)\s+([\d.-]+)\s*\|\s*([\d.]+)\s+([\d.]+)/);
    if (!m) return null;
    const [x, y, w, h, W, H] = m.slice(1).map(Number);
    if (!(W > 0 && H > 0)) return null;
    return [x / W, 1 - (y + h) / H, (x + w) / W, 1 - y / H];
  };
  set.titleBlock = { number: region('SheetNumber'), title: region('SheetName'), rev: region('RevisionNumber') };
  if (!set.categories.length) delete set.categories;
  applyBexExtras(set, root);
  return set;
}

// PlanMark's own set details (category rules, tags, sorting, scales…) saved inside a .bex as an XML
// comment, which Bluebeam ignores. The sheet list itself always comes from the .bex (Bluebeam may have
// changed it); the details are matched back to its sheets by file and page.
const BEX_EXTRAS = 'PlanMark set data:';
const SHEET_OWN = ['number', 'category', 'versions'];
const VER_OWN = ['file', 'page', 'rev', 'bex', 'superseded'];
const omit = (o, keys) => Object.fromEntries(Object.entries(o).filter(([k]) => !keys.includes(k)));
function bexExtras(set) {
  const sheets = [];
  for (const sh of set.sheets) for (const v of sh.versions) sheets.push({ file: v.file, page: v.page || 0, sheet: omit(sh, SHEET_OWN), ver: omit(v, VER_OWN) });
  const json = JSON.stringify({ set: omit(set, ['planmarkSet', 'sheets', 'path', 'bexRaw', 'stamp', 'name', 'source']), sheets });
  return `<!--${BEX_EXTRAS}${json.replace(/--/g, '-\\u002d')}-->`;
}
function applyBexExtras(set, root) {
  const c = [...root.childNodes].find((n) => n.nodeType === 8 && n.textContent.startsWith(BEX_EXTRAS));
  if (!c) return;
  let x;
  try { x = JSON.parse(c.textContent.slice(BEX_EXTRAS.length)); } catch { return; }
  const cats = set.categories;
  // Only details PlanMark itself writes there, and only plain ones: never a sheet's file, page or
  // versions (the sheet list comes from the .bex), nor anything that could reach object prototypes.
  // (bexRaw, stamp and name aren't written there either: the .bex's own XML and name stay its own.)
  const bad = new Set(['__proto__', 'constructor', 'prototype', 'file', 'page', 'versions', 'sheets', 'path', 'planmarkSet', 'source', 'sourcePage', 'bexRaw', 'stamp', 'name']);
  const pick = (o) => (o && typeof o === 'object' && !Array.isArray(o) ? Object.fromEntries(Object.entries(o).filter(([k]) => !bad.has(k))) : {});
  if (!x || typeof x !== 'object') return;
  Object.assign(set, pick(x.set));
  // Categories the .bex has that PlanMark's list doesn't (added in Bluebeam) still show. (A list of
  // names: anything else from the extras is dropped.)
  if (set.categories !== undefined && !(Array.isArray(set.categories) && set.categories.every((k) => typeof k === 'string'))) set.categories = cats;
  if (cats) set.categories = [...(set.categories || []), ...cats.filter((k) => !(set.categories || []).includes(k))];
  const by = new Map((Array.isArray(x.sheets) ? x.sheets : []).filter((e) => e && typeof e === 'object').map((e) => [`${e.file}#${e.page}`, e]));
  const usedIds = new Set();
  for (const sh of set.sheets) {
    for (const v of sh.versions) {
      const e = by.get(`${v.file}#${v.page || 0}`);
      if (!e) continue;
      Object.assign(v, pick(e.ver));
      if (!usedIds.has(e.sheet?.id)) { usedIds.add(e.sheet?.id); Object.assign(sh, pick(e.sheet)); }
    }
  }
}

// A PlanMark set written as a .bex set file, so the other app can open it. Paths are relative to
// the .bex file (Windows backslashes). Each PDF is one <File> with a <Page> per sheet revision in it;
// categories carry over with the discipline each holds, and the title-block regions are written
// back in points ("x y w h | pageW pageH", from the bottom-left) for the first sheet's page size.
// sizes: Map of "file#page" → [width, height] in points, where known.
const BEX_ADDENDUM_KEY = '_Add. #;_Add.#;_Add._#;_Add._?;Add#;Add. #;Add.#;Add._#;Add._?;Add_#;Add_?;Addendum #;Addendum#;Addendum_#;Addendum_?;_Bulletin #;_Bulletin#;_Bulletin_#; Bulletin #; Bulletin#; Bulletin_#;_DR#;_Rev #;_Rev#;_Rev. #;_Rev.#;_Rev._#;_Rev._?;_Rev_#;Rev #;Rev ?;#-#-#;#/#/#; Rev#-#-#;_Rev#-#-#;Rev#-#-#;Rev#;Rev. # ;Rev.#;Rev._#;Rev._?;Rev?;Rev-?;Rev-#;Rev_#;Rev_?;_Revision #;_Revision#;_Revision_#;_Revision_?;Revision #;Revision ?; Revision#-#-#;_Revision#-#-#;Revision#-#-#;Revision#;Revision # ;Revision_?;Revision?;Revision-?;Revision-#;Revision_#;Revision_?';

// A sheet page's Bluebeam tags (as Bluebeam keeps them: the revision as a number, "00" → "0").
export function bexPageTags(sh, v) {
  const b = v.bex || {};
  // Bluebeam's own sheet number for the page ("C-101_REV 02") unless it was renamed in PlanMark.
  const number = b.number && stripRevSuffix(b.number, v.rev) === sh.number ? b.number : sh.number;
  const rev = String(v.rev || '0').trim();
  const out = {};
  for (const [id, t] of [['SheetName', sh.title], ['SheetNumber', number], ['RevisionNumber', /^\d{1,9}$/.test(rev) ? String(parseInt(rev, 10)) : rev], ...(b.discipline ? [['Discipline', sh.category || '']] : [])]) {
    if (t !== undefined && t !== null && t !== '') out[id] = String(t);
  }
  return out;
}

export function serializeBex(set, { setPath, bexPath, sizes = new Map(), labels = new Map(), order = null, original = null } = {}) {
  const x = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const cdata = (s) => `<![CDATA[${String(s).replace(/]]>/g, ']]]]><![CDATA[>')}]]>`;
  const rel = (file) => {
    const abs = setPath ? resolvePath(setPath, file) : file;
    return (bexPath ? relativePath(bexPath, abs) : file).replace(/\//g, '\\');
  };
  const sheets = order || set.sheets;
  // One <File> per PDF, in the order its first sheet comes.
  const files = new Map();
  for (const sh of sheets) {
    for (const v of sh.versions) {
      if (!files.has(v.file)) files.set(v.file, { category: sh.category || '', pages: [] });
      files.get(v.file).pages.push({ sh, v });
    }
  }
  const L = [];
  L.push('<?xml version="1.0" encoding="utf-8"?>', '<BluebeamRevuPageSet Version="1">');
  const opt = [['PageSort', 1], ['PageShowSetting', 0], ['PageSortType', 3]];
  opt.forEach(([k, v]) => L.push(`  <${k}>${v}</${k}>`));
  L.push(`  <AddendumKey>${cdata(BEX_ADDENDUM_KEY)}</AddendumKey>`, `  <WildcardFilter>${cdata('')}</WildcardFilter>`);
  [['AddendumField', 2], ['CategoryType', 2], ['CategorizeBy', 1], ['PreviousRevisionAction', 0], ['AddendumAction', 0], ['RevisionFilter', 0],
    ['UseRelativePaths', 1], ['CopyMarkups', 1], ['UnflattenMarkups', 1], ['FlattenMarkups', 0], ['StampPrevious', 1], ['SortByTag', 1], ['StackMultiPageDocs', 0]]
    .forEach(([k, v]) => L.push(`  <${k}>${v}</${k}>`));
  for (const [file, f] of files) {
    const path = rel(file);
    const pages = f.pages.sort((a, b) => (a.v.page || 0) - (b.v.page || 0)).map(({ sh, v }) => {
      const b = v.bex || {};
      const tags = Object.entries(bexPageTags(sh, v)).map(([id, t]) => `<Tag ID="${id}">${x(t)}</Tag>`).join('') + (b.tags || []).join('');
      const size = sizes.get(`${file}#${v.page || 0}`) || (b.w && b.h ? [b.w, b.h] : null);
      const wh = size ? `<Width>${+size[0].toFixed(3)}</Width><Height>${+size[1].toFixed(3)}</Height>` : '';
      return `<Page><Label>${x(b.label || labels.get(`${file}#${v.page || 0}`) || (v.page || 0) + 1)}</Label><Tags>${tags}</Tags>${wh}<Index>${v.page || 0}</Index></Page>`;
    }).join('');
    L.push('  <File>', `    ${cdata(path)}`, `  ${f.category ? `<Category>${x(f.category)}</Category>` : ''}${pages}`, `    ${cdata(path)}`, '  </File>');
  }
  const cats0 = [...(set.categories || [])];
  for (const sh of sheets) if (sh.category && !cats0.includes(sh.category)) cats0.push(sh.category);
  // Saving back into a .bex that came from Bluebeam: its settings, title-block regions and tables stay
  // exactly as they were; only the list of files (and the category states) is written anew.
  if (original && /<File>[\s\S]*<\/File>/.test(original)) {
    const collapsed = new Map([...original.matchAll(/<CategoryState>\s*<Category>([\s\S]*?)<\/Category>\s*<IsCollapsed>(\d)<\/IsCollapsed>\s*<\/CategoryState>/g)].map((m) => [m[1], m[2]]));
    const states = cats0.map((c) => `  <CategoryState>\r\n    <Category>${x(c)}</Category>\r\n    <IsCollapsed>${collapsed.get(x(c)) || 0}</IsCollapsed>\r\n  </CategoryState>`);
    let out = original.replace(new RegExp(`\\s*<!--${BEX_EXTRAS}[\\s\\S]*?-->`), '').replace(/\s*<CategoryState>[\s\S]*?<\/CategoryState>/g, '');
    const a = out.indexOf('<File>');
    const z = out.lastIndexOf('</File>') + '</File>'.length;
    const f0 = L.indexOf('  <File>');
    const files0 = f0 < 0 ? '' : L.slice(f0).join('\r\n').trim();
    out = `${out.slice(0, a)}${[files0, ...states].join('\r\n')}${out.slice(z)}`;
    // A function, not a string: a $ in a title or tag ("COST $1M") must stay as it is.
    const extras = bexExtras(set);
    return out.replace(/(\s*)<\/BluebeamRevuPageSet>\s*$/, (m, ws) => `\r\n  ${extras}${ws}</BluebeamRevuPageSet>\r\n`);
  }
  // Categories, in the set's order, with the disciplines whose sheets are in each.
  const cats = [...(set.categories || [])];
  for (const sh of sheets) if (sh.category && !cats.includes(sh.category)) cats.push(sh.category);
  for (const c of cats) L.push('  <CategoryState>', `    <Category>${x(c)}</Category>`, '    <IsCollapsed>0</IsCollapsed>', '  </CategoryState>');
  const table = [];
  for (const c of cats) {
    const ds = [...new Set(sheets.filter((s) => s.category === c).map((s) => disciplineOf(s.number)).filter(Boolean))];
    for (const d of ds) if (!table.some((t) => t[1] === d)) table.push([c, d]);
  }
  if (table.length) {
    L.push('  <Table>');
    for (const [c, d] of table) L.push('    <Category>', `      <Abbrev>${x(c)}</Abbrev>`, `      <Discipline>${x(d)}</Discipline>`, '    </Category>');
    L.push('  </Table>');
  }
  // Title-block regions, for the first sheet's page size (a 36×24 sheet if it isn't known).
  const first = sheets[0] && currentVersion(sheets[0]);
  const [W, H] = (first && sizes.get(`${first.file}#${first.page || 0}`)) || [2592, 1728];
  const n = (v) => +v.toFixed(3);
  const region = (r) => (r ? `${n(r[0] * W)} ${n((1 - r[3]) * H)} ${n((r[2] - r[0]) * W)} ${n((r[3] - r[1]) * H)} | ${n(W)} ${n(H)}` : null);
  const tb = set.titleBlock || {};
  L.push('  <TagFields>');
  for (const [id, r] of [['SheetName', tb.title], ['SheetNumber', tb.number], ['RevisionNumber', tb.rev]]) {
    const reg = region(r);
    L.push('    <TagField>', `      <ID>${id}</ID>`, `      <ExtractWithAutomark>${reg ? 'True' : 'False'}</ExtractWithAutomark>`,
      reg ? `      <Regions>\r\n        <Region>${reg}</Region>\r\n      </Regions>` : '      <Regions />', '    </TagField>');
  }
  L.push('  </TagFields>', `  ${bexExtras(set)}`, '</BluebeamRevuPageSet>');
  return `﻿${L.join('\r\n')}\r\n`;
}


// ---------- set options: category rules and tags ----------

// A category rule: { name, prefix } where prefix lists the letters a sheet number starts with,
// comma-separated ("D, DP"). "L-" only takes numbers with a dash after the letters (L-1, not L1.0),
// so Layout (L-) and Landscape (L) can sit side by side. Letters must match exactly: C doesn't take
// CD-1. The most specific rule wins; returns the category name or ''.
export function ruleCategory(number, rules) {
  const m = String(number || '').trim().match(/^([A-Za-z]+)(\s*-)?/);
  if (!m || !rules?.length) return '';
  const letters = m[1].toUpperCase();
  const dash = !!m[2];
  let best = '', score = -1;
  for (const r of rules) {
    for (const raw of String(r.prefix || '').split(',')) {
      const t = raw.trim().toUpperCase();
      if (!t) continue;
      const wantDash = t.endsWith('-');
      const L = t.replace(/\s*-$/, '');
      if (L !== letters || (wantDash && !dash)) continue;
      const sc = L.length * 2 + (wantDash ? 1 : 0);
      if (sc > score) { score = sc; best = r.name; }
    }
  }
  return best;
}

// Letters listed under more than one category ("S" in Storm Drain Details and in Signing & Striping):
// [{ letters, names }] in list order. Only the first (higher) category ever gets those sheets.
export function duplicateCatLetters(rules) {
  const seen = new Map();
  for (const r of rules || []) {
    const name = String(r.name || '').trim();
    if (!name) continue;
    for (const raw of String(r.prefix || '').split(',')) {
      const t = raw.trim().toUpperCase().replace(/\s*-$/, '-');
      if (!t) continue;
      if (!seen.has(t)) seen.set(t, []);
      if (!seen.get(t).includes(name)) seen.get(t).push(name);
    }
  }
  return [...seen].filter(([, names]) => names.length > 1).map(([letters, names]) => ({ letters, names }));
}

// Ready-made rule lists (Set options › Categories › Template). Your own are kept in the app's settings.
export const CAT_TEMPLATES = [
  { name: 'Building (discipline letters)', builtin: true, rules: [
    ['General', 'G'], ['Civil', 'C'], ['Landscape', 'L'], ['Structural', 'S'], ['Architectural Demolition', 'AD'], ['Architectural', 'A'],
    ['Interiors', 'I'], ['Plumbing', 'P'], ['Mechanical', 'M'], ['Fire Protection', 'FP, F'], ['Electrical', 'E'], ['Telecommunications', 'T'],
  ].map(([name, prefix]) => ({ name, prefix })) },
  { name: 'Roadway & utilities', builtin: true, rules: [
    ['General', 'G, T'], ['Typical Sections', 'X'], ['Demolition', 'DM'], ['Layout', 'L-'], ['Grading', 'GR'], ['Drainage', 'D, DP, SD'],
    ['Utilities', 'U, W, SS'], ['Signing & Striping', 'PD, ST, S'], ['Structures', 'B'], ['Construction Details', 'CD'], ['Landscape', 'L'],
    ['Electrical', 'E, ED'], ['Traffic Control', 'TC'], ['Erosion Control', 'EC'],
  ].map(([name, prefix]) => ({ name, prefix })) },
];

// The sheet type digit after the discipline letters (US National CAD Standard / AIA): A-101 → Plans.
const SHEET_TYPES = ['General', 'Plans', 'Elevations', 'Sections', 'Large-scale views', 'Details', 'Schedules & diagrams', 'User defined', 'User defined', '3D views'];
export function sheetTypeOf(number) {
  const m = String(number || '').trim().match(/^[A-Za-z]+\s*[-.]?\s*(\d)/);
  return m ? SHEET_TYPES[+m[1]] : '';
}

// Compares two tag values: numbers as numbers (Number tags), dates and text in natural order; empty last.
export function compareTagValues(a, b, type = 'text') {
  const ea = a === undefined || a === null || a === '';
  const eb = b === undefined || b === null || b === '';
  if (ea || eb) return ea - eb;
  if (type === 'number') { const x = parseFloat(a); const y = parseFloat(b); if (Number.isFinite(x) && Number.isFinite(y) && x !== y) return x - y; }
  return String(a).localeCompare(String(b), undefined, { numeric: true, sensitivity: 'base' });
}
