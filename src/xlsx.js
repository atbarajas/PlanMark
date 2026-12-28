// A small Excel (.xlsx) writer: sheets of cells, with formulas, bold, money and number formats and
// column widths, so an export opens in Excel as a real workbook (live totals) and not a CSV.
//
// makeXlsx([{ name, widths: [chars…], rows: [[cell…]…], freeze: rowsAtTop }]) -> Uint8Array.
// A cell: null (empty), a string, a number, or { v, f (a formula without "="), s (style) }.
// Styles: 'b' bold, 'h' heading (bold, shaded), 'money', 'moneyB' (bold), 'qty', 'qtyB', 'pct', 't' title.
// The file is a zip (stored, not compressed: small enough, and nothing to load).

const STYLES = ['', 'b', 'h', 'money', 'moneyB', 'qty', 'qtyB', 'pct', 't', 'wrap'];

const escXml = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]))
  .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, ''); // characters XML can't hold

// Column letters: 0 -> A, 25 -> Z, 26 -> AA.
export function colName(i) {
  let s = '';
  for (let n = i + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
  return s;
}
export const cellRef = (r, c) => `${colName(c)}${r + 1}`;

// A sheet's name as Excel allows it: 31 characters, none of []:*?/\ , unique in the book.
function sheetName(name, used) {
  let n = String(name || 'Sheet').replace(/[[\]:*?/\\]/g, ' ').trim().slice(0, 31) || 'Sheet';
  const base = n;
  for (let k = 2; used.has(n.toLowerCase()); k++) n = `${base.slice(0, 28)} ${k}`;
  used.add(n.toLowerCase());
  return n;
}

function sheetXml(sh) {
  const rows = sh.rows || [];
  let cols = '';
  if (sh.widths?.length) cols = `<cols>${sh.widths.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join('')}</cols>`;
  const pane = sh.freeze ? `<sheetViews><sheetView workbookViewId="0"><pane ySplit="${sh.freeze}" topLeftCell="A${sh.freeze + 1}" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>` : '';
  const body = rows.map((row, r) => {
    const cells = (row || []).map((c, ci) => {
      if (c == null || c === '') return '';
      const o = typeof c === 'object' ? c : { v: c };
      const s = STYLES.indexOf(o.s || '');
      const sa = s > 0 ? ` s="${s}"` : '';
      const ref = cellRef(r, ci);
      if (o.f) return `<c r="${ref}"${sa}><f>${escXml(o.f)}</f>${typeof o.v === 'number' && Number.isFinite(o.v) ? `<v>${o.v}</v>` : ''}</c>`;
      if (typeof o.v === 'number') return Number.isFinite(o.v) ? `<c r="${ref}"${sa}><v>${o.v}</v></c>` : '';
      if (o.v == null || o.v === '') return s > 0 ? `<c r="${ref}"${sa}/>` : '';
      return `<c r="${ref}"${sa} t="inlineStr"><is><t xml:space="preserve">${escXml(o.v)}</t></is></c>`;
    }).join('');
    return `<row r="${r + 1}">${cells}</row>`;
  }).join('');
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">${pane}${cols}<sheetData>${body}</sheetData><pageMargins left="0.5" right="0.5" top="0.6" bottom="0.6" header="0.3" footer="0.3"/><pageSetup orientation="portrait" fitToWidth="1" fitToHeight="0"/></worksheet>`;
}

// numFmt 164 = money, 165 = quantity, 10 = 0.00% (built in).
const STYLES_XML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
<numFmts count="2"><numFmt numFmtId="164" formatCode="&quot;$&quot;#,##0.00"/><numFmt numFmtId="165" formatCode="#,##0.##"/></numFmts>
<fonts count="3"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="14"/><name val="Calibri"/></font></fonts>
<fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FFE8EEF6"/><bgColor indexed="64"/></patternFill></fill></fills>
<borders count="2"><border><left/><right/><top/><bottom/><diagonal/></border><border><left/><right/><top/><bottom style="thin"><color rgb="FF8A99AD"/></bottom><diagonal/></border></borders>
<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
<cellXfs count="10">
<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>
<xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/>
<xf numFmtId="0" fontId="1" fillId="2" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1"/>
<xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>
<xf numFmtId="164" fontId="1" fillId="0" borderId="0" xfId="0" applyNumberFormat="1" applyFont="1"/>
<xf numFmtId="165" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>
<xf numFmtId="165" fontId="1" fillId="0" borderId="0" xfId="0" applyNumberFormat="1" applyFont="1"/>
<xf numFmtId="10" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>
<xf numFmtId="0" fontId="2" fillId="0" borderId="0" xfId="0" applyFont="1"/>
<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0" applyAlignment="1"><alignment wrapText="1" vertical="top"/></xf>
</cellXfs>
<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>
</styleSheet>`;

export function makeXlsx(sheets) {
  const used = new Set();
  const names = sheets.map((s) => sheetName(s.name, used));
  const files = [
    ['[Content_Types].xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>${names.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('')}</Types>`],
    ['_rels/.rels', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`],
    ['xl/workbook.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>${names.map((n, i) => `<sheet name="${escXml(n)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')}</sheets><calcPr calcId="191029" fullCalcOnLoad="1"/></workbook>`],
    ['xl/_rels/workbook.xml.rels', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${names.map((_, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('')}<Relationship Id="rId${names.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`],
    ['xl/styles.xml', STYLES_XML],
    ...sheets.map((s, i) => [`xl/worksheets/sheet${i + 1}.xml`, sheetXml(s)]),
  ];
  return zipStore(files.map(([n, t]) => [n, new TextEncoder().encode(t)]));
}

// ---- zip (stored entries) ----
let CRC;
function crc32(b) {
  if (!CRC) { CRC = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; CRC[n] = c >>> 0; } }
  let c = 0xffffffff;
  for (let i = 0; i < b.length; i++) c = CRC[(c ^ b[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
export function zipStore(files) {
  const parts = [];
  const central = [];
  let off = 0;
  const d = new Date();
  const time = (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1);
  const date = ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
  for (const [name, data] of files) {
    const nb = new TextEncoder().encode(name);
    const crc = crc32(data);
    const h = new DataView(new ArrayBuffer(30));
    h.setUint32(0, 0x04034b50, true); h.setUint16(4, 20, true); h.setUint16(6, 0x0800, true); h.setUint16(8, 0, true);
    h.setUint16(10, time, true); h.setUint16(12, date, true); h.setUint32(14, crc, true);
    h.setUint32(18, data.length, true); h.setUint32(22, data.length, true); h.setUint16(26, nb.length, true); h.setUint16(28, 0, true);
    parts.push(new Uint8Array(h.buffer), nb, data);
    const c = new DataView(new ArrayBuffer(46));
    c.setUint32(0, 0x02014b50, true); c.setUint16(4, 20, true); c.setUint16(6, 20, true); c.setUint16(8, 0x0800, true); c.setUint16(10, 0, true);
    c.setUint16(12, time, true); c.setUint16(14, date, true); c.setUint32(16, crc, true); c.setUint32(20, data.length, true); c.setUint32(24, data.length, true);
    c.setUint16(28, nb.length, true); c.setUint32(42, off, true);
    central.push(new Uint8Array(c.buffer), nb);
    off += 30 + nb.length + data.length;
  }
  const csize = central.reduce((a, b) => a + b.length, 0);
  const e = new DataView(new ArrayBuffer(22));
  e.setUint32(0, 0x06054b50, true); e.setUint16(8, files.length, true); e.setUint16(10, files.length, true);
  e.setUint32(12, csize, true); e.setUint32(16, off, true);
  const all = [...parts, ...central, new Uint8Array(e.buffer)];
  const out = new Uint8Array(all.reduce((a, b) => a + b.length, 0));
  let p = 0;
  for (const a of all) { out.set(a, p); p += a.length; }
  return out;
}

// ---- reading (for responses typed into an exported sheet) ----

// Decompressed with a ceiling: a small file that unpacks to gigabytes (a "zip bomb") is refused.
export async function inflateCapped(data, format, max) {
  const reader = new Blob([data]).stream().pipeThrough(new DecompressionStream(format)).getReader();
  const parts = [];
  let size = 0;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > max) { try { await reader.cancel(); } catch { /* gone */ } throw new Error('This file unpacks to far more than it should, so it wasn\'t read.'); }
    parts.push(value);
  }
  const out = new Uint8Array(size);
  let p = 0;
  for (const a of parts) { out.set(a, p); p += a.length; }
  return out;
}

// The entries of a zip file, stored or deflated (what Excel writes): { names, get(name) }, each
// unpacked only when asked for, every offset checked against the file.
const ENTRY_MAX = 64 << 20;
export function unzip(bytes) {
  const bad = () => new Error('This isn\'t an Excel file (.xlsx) PlanMark can read.');
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const fits = (at, len) => at >= 0 && len >= 0 && at + len <= bytes.length;
  let end = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65557); i--) if (v.getUint32(i, true) === 0x06054b50) { end = i; break; }
  if (end < 0) throw bad();
  const n = Math.min(v.getUint16(end + 10, true), 10000);
  let p = v.getUint32(end + 16, true);
  const entries = new Map();
  for (let k = 0; k < n; k++) {
    if (!fits(p, 46) || v.getUint32(p, true) !== 0x02014b50) break;
    const method = v.getUint16(p + 10, true);
    const csize = v.getUint32(p + 20, true);
    const nameLen = v.getUint16(p + 28, true);
    const extraLen = v.getUint16(p + 30, true);
    const commentLen = v.getUint16(p + 32, true);
    const local = v.getUint32(p + 42, true);
    if (!fits(p + 46, nameLen)) throw bad();
    const name = new TextDecoder().decode(bytes.subarray(p + 46, p + 46 + nameLen));
    p += 46 + nameLen + extraLen + commentLen;
    if (!fits(local, 30) || v.getUint32(local, true) !== 0x04034b50) throw bad();
    const start = local + 30 + v.getUint16(local + 26, true) + v.getUint16(local + 28, true);
    if (!fits(start, csize)) throw bad();
    entries.set(name, { method, data: bytes.subarray(start, start + csize) });
  }
  return {
    names: [...entries.keys()],
    has: (name) => entries.has(name),
    async get(name) {
      const e = entries.get(name);
      if (!e) return null;
      if (e.method === 0) { if (e.data.length > ENTRY_MAX) throw new Error('That workbook is far bigger than a takeoff sheet, so it wasn\'t read.'); return e.data; }
      if (e.method === 8) return inflateCapped(e.data, 'deflate-raw', ENTRY_MAX);
      return null;
    },
  };
}

// The first sheet of an .xlsx file as rows of text: [[cell text…]…] (empty cells as '').
export async function readXlsx(bytes) {
  const files = unzip(bytes);
  const text = async (name) => { const b = await files.get(name); return b ? new TextDecoder().decode(b) : ''; };
  const parse = (str) => {
    const d = new DOMParser().parseFromString(str, 'application/xml');
    if (d.querySelector('parsererror')) throw new Error('That workbook is damaged, so it couldn\'t be read.');
    return d;
  };
  const strings = [...parse((await text('xl/sharedStrings.xml')) || '<sst/>').getElementsByTagName('si')].map((si) => [...si.getElementsByTagName('t')].map((t) => t.textContent).join(''));
  const sheetName = files.names.filter((k) => /^xl\/worksheets\/sheet\d+\.xml$/.test(k)).sort((a, b) => parseInt(a.match(/\d+/)[0], 10) - parseInt(b.match(/\d+/)[0], 10))[0];
  if (!sheetName) throw new Error('That workbook has no sheets.');
  // Rows and columns as far as a takeoff sheet goes: a cell placed far out (ZZZZ1000000) isn't
  // given a giant empty table.
  const MAX_ROWS = 100000; const MAX_COLS = 1000;
  const MAX_CELLS = 2000000; // the table as filled in (a row's empty cells up to its last one count)
  let filled = 0;
  const rows = [];
  let nextRow = 0;
  for (const row of parse(await text(sheetName)).getElementsByTagName('row')) {
    const ra = row.getAttribute('r');
    const r = ra != null && /^\d+$/.test(ra) ? +ra - 1 : nextRow; // rows may leave out their number
    nextRow = r + 1;
    if (r < 0 || r >= MAX_ROWS) continue;
    const cells = [];
    let nextCol = 0;
    for (const c of row.getElementsByTagName('c')) {
      const ref = (c.getAttribute('r') || '').toUpperCase();
      const m = /^([A-Z]{1,3})\d*$/.exec(ref);
      const col = m ? [...m[1]].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0) - 1 : nextCol;
      nextCol = col + 1;
      if (col < 0 || col >= MAX_COLS) continue;
      const t = c.getAttribute('t');
      const val = c.getElementsByTagName('v')[0]?.textContent ?? '';
      cells[col] = t === 's' ? strings[+val] ?? '' : t === 'inlineStr' ? [...c.getElementsByTagName('t')].map((x) => x.textContent).join('') : val;
    }
    filled += cells.length;
    if (filled > MAX_CELLS) throw new Error('That workbook is far bigger than a takeoff sheet, so it wasn\'t read.');
    rows[r] = Array.from(cells, (x) => x ?? '');
  }
  return Array.from(rows, (x) => x || []);
}
