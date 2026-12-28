// Estimates: the takeoff turned into a priced bid.
//
// An estimate (saved with the PDF, or with the drawing set) is
//   { project, client, number, by, date, notes, rows: [row…], adds: [add…], detail }
// row: { id, section, name, unit, rate, qty?, src? } where src ties the row to the takeoff:
//   { k: 'grp', key }  markups of one kind and subject (e.g. every "Water" length), quantity live,
//   { k: 'asm', id }   markups with that assembly, quantity live, rate from the assembly's cost,
//   none               a row you type (mobilization, permits, a lump sum).
// add: { name, pct } (a percent of everything above it: overhead, then profit on cost + overhead…)
//   or { name, amt } (a fixed amount: a bond, a permit fee).
// The app works out each row's quantity and rate; this file adds them up and writes the quote.

export const num = (x) => { const n = Number(String(x ?? '').replace(/[$,\s%]/g, '')); return String(x ?? '').trim() === '' || !Number.isFinite(n) ? NaN : n; };
const fin = (x) => (Number.isFinite(x) ? x : 0);

export const DEFAULT_ADDS = () => [{ name: 'Overhead', pct: 10 }, { name: 'Profit', pct: 10 }];
export const blankEstimate = () => ({ project: '', client: '', number: '', by: '', date: '', notes: '', rows: [], adds: DEFAULT_ADDS(), detail: 'items' });

// resolved: [{ row, qty, rate }] (numbers, NaN when unknown) in row order. Returns
// { sections: [{ name, rows: [{ row, qty, rate, amount }], total }], subtotal, adds: [{ add, amount, base }], total }.
export function estimateTotals(est, resolved) {
  const by = new Map();
  for (const r of resolved) {
    const name = String(r.row.section || '').trim();
    if (!by.has(name)) by.set(name, { name, rows: [], total: 0 });
    const amount = Math.round(fin(r.qty) * fin(r.rate) * 100) / 100; // to the cent, as shown, so lines add up to the total
    by.get(name).rows.push({ ...r, amount });
    by.get(name).total += amount;
  }
  const sections = [...by.values()];
  const subtotal = sections.reduce((a, s) => a + s.total, 0);
  let running = subtotal;
  const adds = (est.adds || []).filter((a) => a && (a.name || num(a.pct) || num(a.amt))).map((add) => {
    const base = running;
    const amount = Math.round((Number.isFinite(num(add.pct)) ? base * num(add.pct) / 100 : fin(num(add.amt))) * 100) / 100;
    running += amount;
    return { add, amount, base };
  });
  return { sections, subtotal, adds, total: running };
}

export const money = (n) => (Number.isFinite(n) ? n.toLocaleString('en-US', { style: 'currency', currency: 'USD' }) : '');
export const qtyText = (n) => (Number.isFinite(n) ? n.toLocaleString('en-US', { maximumFractionDigits: 2, minimumFractionDigits: n % 1 ? 2 : 0 }) : '');
const pctText = (p) => `${+(+p).toFixed(3)}%`;
export const addLabel = (a) => `${a.add.name || (Number.isFinite(num(a.add.pct)) ? 'Markup' : 'Add')}${Number.isFinite(num(a.add.pct)) ? ` (${pctText(num(a.add.pct))})` : ''}`;

// ---- the workbook (see xlsx.js): Estimate, with live formulas, and Takeoff, the markups behind it ----
// detailRows: [{ item, where, qty, unit }] for the Takeoff sheet.
export function estimateSheets(est, T, { title = 'Estimate', company = '', detailRows = [] } = {}) {
  const rows = [];
  const S = (v, s) => ({ v, s });
  rows.push([S(title, 't')]);
  if (company) rows.push([company]);
  const info = [['Project', est.project], ['Client', est.client], ['Estimate no.', est.number], ['Prepared by', est.by], ['Date', est.date]].filter(([, v]) => v);
  for (const [k, v] of info) rows.push([S(k, 'b'), v]);
  rows.push([]);
  rows.push(['Item', 'Quantity', 'Unit', 'Rate', 'Amount'].map((h) => S(h, 'h')));
  const head = rows.length;
  const secTotals = [];
  const named = T.sections.some((s) => s.name);
  for (const sec of T.sections) {
    if (named) rows.push([S(sec.name || 'Other', 'b')]);
    const first = rows.length;
    for (const r of sec.rows) {
      const n = rows.length + 1;
      // Full-precision quantity and rate, and the amount rounded to the cent in Excel too, so the
      // workbook's totals match PlanMark's.
      rows.push([`${named ? '   ' : ''}${r.row.name || ''}`, Number.isFinite(r.qty) ? { v: r.qty, s: 'qty' } : null, r.row.unit || '', Number.isFinite(r.rate) ? { v: r.rate, s: 'money' } : null, { f: `IFERROR(ROUND(B${n}*D${n},2),0)`, v: r.amount, s: 'money' }]);
    }
    if (named) {
      const n = rows.length + 1;
      rows.push([S(`${sec.name || 'Other'} total`, 'b'), null, null, null, { f: sec.rows.length ? `SUM(E${first + 1}:E${rows.length})` : '0', v: sec.total, s: 'moneyB' }]);
      secTotals.push(`E${n}`);
    }
  }
  if (!named) secTotals.push(T.sections[0]?.rows.length ? `SUM(E${head + 1}:E${rows.length})` : '0');
  rows.push([]);
  const subRow = rows.length + 1;
  rows.push([S('Subtotal', 'b'), null, null, null, { f: secTotals.join('+') || '0', v: T.subtotal, s: 'moneyB' }]);
  let prev = `E${subRow}`;
  const chain = [prev];
  for (const a of T.adds) {
    const n = rows.length + 1;
    const isPct = Number.isFinite(num(a.add.pct));
    rows.push([addLabel(a), null, null, isPct ? { v: num(a.add.pct) / 100, s: 'pct' } : null, isPct ? { f: `ROUND((${chain.join('+')})*D${n},2)`, v: a.amount, s: 'money' } : { v: a.amount, s: 'money' }]);
    chain.push(`E${n}`);
    prev = `E${n}`;
  }
  rows.push([S('Total', 'b'), null, null, null, { f: chain.join('+'), v: T.total, s: 'moneyB' }]);
  if (est.notes) { rows.push([]); rows.push([S('Notes', 'b')]); for (const line of String(est.notes).split('\n')) rows.push([{ v: line, s: 'wrap' }]); }
  const sheets = [{ name: 'Estimate', widths: [46, 12, 8, 13, 15], rows, freeze: head }];
  if (detailRows.length) {
    sheets.push({ name: 'Takeoff', widths: [36, 22, 12, 8], freeze: 1, rows: [['Item', 'Where', 'Quantity', 'Unit'].map((h) => S(h, 'h')), ...detailRows.map((d) => [d.item, d.where, Number.isFinite(d.qty) ? { v: +d.qty.toFixed(4), s: 'qty' } : null, d.unit])] });
  }
  return sheets;
}

// ---- the quote (PDF) ----
// lib: pdf-lib's module. company: { name, lines: [address, phone…], logo: { bytes, type: 'png' | 'jpg' } }.
// detail: 'items' (every row, with quantity and rate) or 'sections' (one amount per section).
const ANSI = /[^\x20-\x7e\xa0-\xff–—‘’“”•…€]/g; // what the standard fonts can show
const safe = (s) => String(s ?? '').replace(/[′″]/g, (c) => (c === '′' ? "'" : '"')).replace(/×/g, 'x').replace(ANSI, '?');

export async function quotePdf(lib, est, T, { title = 'Estimate', company = {}, detail = est.detail || 'items' } = {}) {
  const { PDFDocument, StandardFonts, rgb } = lib;
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const W = 612; const H = 792; const M = 54;
  const ink = rgb(0.13, 0.16, 0.2); const soft = rgb(0.42, 0.47, 0.54); const line = rgb(0.8, 0.83, 0.87); const band = rgb(0.93, 0.95, 0.97);
  const accent = rgb(0.11, 0.38, 0.73);
  let page; let y;
  const pages = [];
  const text = (s, x, yy, { f = font, size = 10, color = ink, align = 'left', maxW } = {}) => {
    let t = safe(s);
    if (maxW) while (t.length > 1 && f.widthOfTextAtSize(t, size) > maxW) t = `${t.slice(0, -2)}…`;
    const w = f.widthOfTextAtSize(t, size);
    page.drawText(t, { x: align === 'right' ? x - w : align === 'center' ? x - w / 2 : x, y: yy, size, font: f, color });
  };
  // Words wrapped to width w: lines.
  const wrap = (s, w, f = font, size = 10) => {
    const out = [];
    for (const para of safe(s).split('\n')) {
      let cur = '';
      for (const word of para.split(/\s+/)) {
        const t = cur ? `${cur} ${word}` : word;
        if (f.widthOfTextAtSize(t, size) > w && cur) { out.push(cur); cur = word; } else cur = t;
      }
      out.push(cur);
    }
    return out;
  };
  let logo = null;
  if (company.logo?.bytes) {
    try { logo = company.logo.type === 'png' ? await doc.embedPng(company.logo.bytes) : await doc.embedJpg(company.logo.bytes); } catch { logo = null; }
  }
  const cols = detail === 'items'
    ? [{ k: 'name', x: M, w: 250 }, { k: 'qty', x: M + 330, al: 'right' }, { k: 'unit', x: M + 338 }, { k: 'rate', x: M + 430, al: 'right' }, { k: 'amount', x: W - M, al: 'right' }]
    : [{ k: 'name', x: M, w: 380 }, { k: 'amount', x: W - M, al: 'right' }];
  const tableHead = () => {
    page.drawRectangle({ x: M - 6, y: y - 5, width: W - 2 * M + 12, height: 18, color: band });
    const names = { name: detail === 'items' ? 'Item' : 'Section', qty: 'Quantity', unit: 'Unit', rate: 'Rate', amount: 'Amount' };
    for (const c of cols) text(names[c.k], c.x, y, { f: bold, size: 9, color: soft, align: c.al });
    y -= 22;
  };
  const newPage = (first = false) => {
    page = doc.addPage([W, H]);
    pages.push(page);
    y = H - M;
    if (first) {
      let top = y;
      if (logo) {
        const k = Math.min(160 / logo.width, 56 / logo.height);
        page.drawImage(logo, { x: M, y: top - logo.height * k + 6, width: logo.width * k, height: logo.height * k });
      }
      let ry = top;
      if (company.name) { text(company.name, W - M, ry - 4, { f: bold, size: 12, align: 'right' }); ry -= 16; }
      for (const l of company.lines || []) { if (!l) continue; text(l, W - M, ry - 4, { size: 9, color: soft, align: 'right' }); ry -= 12; }
      y = logo || company.name ? Math.min(ry, logo ? top - 60 : ry) - 18 : top - 10;
      text(title.toUpperCase(), M, y, { f: bold, size: 20, color: accent });
      y -= 26;
      const info = [['Project', est.project], ['Client', est.client], ['Estimate no.', est.number], ['Date', est.date], ['Prepared by', est.by]].filter(([, v]) => v);
      for (let i = 0; i < info.length; i += 2) {
        for (let j = 0; j < 2 && i + j < info.length; j++) {
          const x = M + j * 260;
          text(info[i + j][0], x, y, { size: 8, color: soft });
          text(info[i + j][1], x + 66, y, { size: 10, maxW: 190 });
        }
        y -= 15;
      }
      y -= 12;
    } else {
      text(`${title}${est.project ? ` · ${est.project}` : ''} (continued)`, M, y, { size: 9, color: soft });
      y -= 22;
    }
    tableHead();
  };
  const room = (h) => { if (y - h < M + 20) newPage(); };
  newPage(true);
  const named = T.sections.some((s) => s.name);
  for (const sec of T.sections) {
    if (detail === 'items') {
      if (named) { room(34); text(sec.name || 'Other', M, y, { f: bold, size: 10 }); y -= 15; }
      for (const r of sec.rows) {
        const nameLines = wrap(r.row.name || '', cols[0].w, font, 9.5);
        room(nameLines.length * 12 + 4);
        nameLines.forEach((l, i) => text(l, M + (named ? 10 : 0), y - i * 12, { size: 9.5 }));
        text(qtyText(r.qty), cols[1].x, y, { size: 9.5, align: 'right' });
        text(r.row.unit || '', cols[2].x, y, { size: 9.5 });
        text(Number.isFinite(r.rate) ? money(r.rate) : '', cols[3].x, y, { size: 9.5, align: 'right' });
        text(money(r.amount), cols[4].x, y, { size: 9.5, align: 'right' });
        y -= nameLines.length * 12 + 3;
      }
      if (named) {
        room(20);
        page.drawLine({ start: { x: W - M - 110, y: y + 8 }, end: { x: W - M, y: y + 8 }, thickness: 0.5, color: line });
        text(`${sec.name || 'Other'} total`, cols[3].x, y - 2, { f: bold, size: 9.5, align: 'right' });
        text(money(sec.total), W - M, y - 2, { f: bold, size: 9.5, align: 'right' });
        y -= 22;
      }
    } else {
      room(16);
      text(sec.name || (named ? 'Other' : 'Work'), M, y, { size: 10, maxW: 380 });
      text(money(sec.total), W - M, y, { size: 10, align: 'right' });
      y -= 16;
    }
  }
  room(30 + T.adds.length * 15 + 30);
  y -= 4;
  page.drawLine({ start: { x: M, y: y + 10 }, end: { x: W - M, y: y + 10 }, thickness: 0.8, color: line });
  const sumRow = (label, amt, f = font, size = 10) => { text(label, W - M - 120, y, { f, size, align: 'right' }); text(money(amt), W - M, y, { f, size, align: 'right' }); y -= size + 6; };
  sumRow('Subtotal', T.subtotal);
  for (const a of T.adds) sumRow(addLabel(a), a.amount);
  y -= 2;
  page.drawRectangle({ x: W - M - 230, y: y - 6, width: 236, height: 22, color: band });
  sumRow('Total', T.total, bold, 12);
  if (est.notes) {
    y -= 14;
    const lines = wrap(est.notes, W - 2 * M, font, 9);
    room(20);
    text('Notes', M, y, { f: bold, size: 10 });
    y -= 14;
    for (const l of lines) { room(12); text(l, M, y, { size: 9, color: soft }); y -= 12; }
  }
  pages.forEach((p, i) => {
    page = p;
    if (pages.length > 1) text(`Page ${i + 1} of ${pages.length}`, W - M, 30, { size: 8, color: soft, align: 'right' });
  });
  doc.setTitle(`${title}${est.project ? ` - ${est.project}` : ''}`);
  doc.setProducer('PlanMark');
  return doc.save();
}
