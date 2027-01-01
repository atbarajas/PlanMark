// As-built closeout of a drawing set: the stamp every current sheet gets, where it goes on the sheet,
// and what each sheet still needs. (The window, and reading and saving the PDFs, are in main.js.)
//
// The contract's details are kept in the set: set.asBuilt = { contract, engineer, accepted (YYYY-MM-DD),
// corner, scale }, and each sheet's answer on its revision: version.asBuilt = 'yes' (has field changes)
// or 'no' (none), so a new revision has to be answered again. 'ask': its PDF changed after it was answered,
// so it has to be looked at again, whatever its stamp says. The stamp is an ordinary review stamp
// (formstamp.js) marked `asBuilt: true`. What it says is read from its own fields, the words that are
// printed, so a stamp someone edited is checked as it reads.
import { lineDefaults } from './formstamp.js';

export const AS_BUILT_FIELDS = { contract: 'Contract number', engineer: 'Resident engineer', accepted: 'Contract accepted', changes: 'This sheet' };
export const AS_BUILT_ANSWERS = { yes: 'Has field changes', no: 'No changes' };
export const ASK_AGAIN = 'ask';
export const AS_BUILT_CORNERS = { br: 'Bottom right', bl: 'Bottom left', tr: 'Top right', tl: 'Top left' };

const str = (v) => (typeof v === 'string' ? v.trim() : '');

// The details as kept in a set file (which may come from someone else): only what's expected.
export function asBuiltInfo(set) {
  const a = set?.asBuilt && typeof set.asBuilt === 'object' ? set.asBuilt : {};
  return {
    contract: str(a.contract), engineer: str(a.engineer),
    accepted: /^\d{4}-\d{2}-\d{2}$/.test(a.accepted) ? a.accepted : '',
    corner: Object.hasOwn(AS_BUILT_CORNERS, a.corner) ? a.corner : 'br',
    scale: a.scale >= 25 && a.scale <= 400 ? +a.scale : 100,
  };
}
export const answerOf = (ver) => (ver?.asBuilt === 'yes' || ver?.asBuilt === 'no' ? ver.asBuilt : '');

// 2026-11-20 → 11/20/2026, as the other stamps write a date.
export const stampDate = (ymd) => { const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(ymd || ''); return m ? `${m[2]}/${m[3]}/${m[1]}` : ''; };

// What the stamp's fields say for these details. Not answered yet: no "This sheet" line.
const fieldsFor = (info, answer) => [
  [AS_BUILT_FIELDS.contract, info.contract], [AS_BUILT_FIELDS.engineer, info.engineer], [AS_BUILT_FIELDS.accepted, stampDate(info.accepted)],
  ...(AS_BUILT_ANSWERS[answer] ? [[AS_BUILT_FIELDS.changes, AS_BUILT_ANSWERS[answer]]] : []),
].map(([s, v]) => ({ s, v, list: [] }));

// (noLegend: a legend counts the work on the sheet, not its stamp)
export function asBuiltItem(info, answer) {
  return {
    type: 'stamp', kind: 'form', asBuilt: true, noLegend: true, subject: 'As-built', color: '#1c62b9', width: 1.5, frame: 'rounded', font: 'helv', spacing: 1.2, sep: 'rule', opacity: 1,
    lines: [lineDefaults({ s: 'AS-BUILT', size: 20, b: true })], actions: null, fields: fieldsFor(info, answer), fieldSize: 9,
  };
}

// An as-built stamp of any kind: PlanMark's plain one, or another app's.
const WORDS = /\bas[\s-]?built\b/i;
export const isPlainAsBuilt = (it) => !it.asBuilt && it.type === 'stamp' && WORDS.test([it.text, ...(it.lines || []).map((l) => l?.s)].join(' '));

// What a stamp says differently from the details: [[label, what it says]].
export function stampDiffers(it, info, answer) {
  const says = new Map((it.fields || []).map((f) => [f.s, str(f.v)]));
  const out = [];
  for (const { s, v } of fieldsFor(info, answer)) if ((says.get(s) || '') !== v) out.push([s, says.get(s) || '']);
  if (!AS_BUILT_ANSWERS[answer] && says.has(AS_BUILT_FIELDS.changes)) out.push([AS_BUILT_FIELDS.changes, says.get(AS_BUILT_FIELDS.changes)]);
  return out;
}
// The answer a stamp already carries (a set whose own answer was lost, or stamped from another set).
export const answerOnStamp = (it) => {
  const v = it?.fields?.find((f) => f.s === AS_BUILT_FIELDS.changes)?.v;
  return Object.keys(AS_BUILT_ANSWERS).find((k) => AS_BUILT_ANSWERS[k] === str(v)) || '';
};

// What one sheet still needs. stamps: the as-built stamps on it; plain: it has one without the details;
// before: the older revision that has one ('' if it has no name, null if none has); issues: how many are
// open, and the first one's words; ask: see ASK_AGAIN.
export function sheetNeeds({ info, answer = '', stamps = [], plain = false, before = null, rev = '', issues = 0, issue = '', pins = [], error = '', ask = false }) {
  if (error) return { stamp: 'unknown', needs: [`Couldn't be read: ${error}`] };
  const needs = [];
  let stamp = 'yes';
  const q = (r) => (r ? `Rev ${r}` : 'the revision before it');
  if (!stamps.length) {
    stamp = plain ? 'plain' : 'missing';
    needs.push(before !== null ? `${rev ? `Rev ${rev}` : 'A new revision'} was added after ${q(before)} was stamped, and has no stamp`
      : plain ? 'The as-built stamp doesn\'t have the contract details' : 'No as-built stamp');
  } else {
    const off = stamps.flatMap((it) => stampDiffers(it, info, answer));
    if (stamps.length > 1) needs.push(`${stamps.length} as-built stamps`);
    if (off.length || stamps.length > 1) stamp = 'differs';
    for (const [label, says] of off) {
      if (label === AS_BUILT_FIELDS.changes) needs.push(says ? `The stamp says “${says}”` : 'The stamp doesn\'t say if the sheet has changes');
      else needs.push(`The stamp ${says ? `has a different ${label.toLowerCase()} (${says})` : `has no ${label.toLowerCase()}`}`);
    }
  }
  if (stamps.length && plain) needs.push('There\'s another as-built stamp too, without these details: keep or delete it on the sheet');
  if (ask) needs.push('Look at this sheet again and choose: its PDF changed, or its answer was taken back');
  else if (!answer) needs.push('Not marked as having changes or not');
  if (issues) needs.push(`${issues} open issue${issues === 1 ? '' : 's'}${issue ? `: ${issue}` : ''}`);
  needs.push(...pins); // (RFIs, submittals and change orders pinned here that are still open)
  return { stamp, needs };
}

// The clearest spot for a box bw × bh (pixels) near a corner of a sheet's picture. ink: one byte a pixel,
// not 0 where something is drawn. The nearest spot to the corner with nothing in it, or if there is
// none, the one that covers least. → { x, y (the box's top left), covers: the share of it that's drawn on }
export function clearSpot(ink, w, h, bw, bh, corner = 'br', { margin = 6, pad = 3, step = 3 } = {}) {
  const sum = new Uint32Array((w + 1) * (h + 1));
  for (let y = 0; y < h; y++) {
    let row = 0;
    for (let x = 0; x < w; x++) { row += ink[y * w + x] ? 1 : 0; sum[(y + 1) * (w + 1) + x + 1] = sum[y * (w + 1) + x + 1] + row; }
  }
  const inside = (x0, y0, x1, y1) => {
    [x0, y0] = [Math.max(0, x0), Math.max(0, y0)]; [x1, y1] = [Math.min(w, x1), Math.min(h, y1)];
    return sum[y1 * (w + 1) + x1] - sum[y0 * (w + 1) + x1] - sum[y1 * (w + 1) + x0] + sum[y0 * (w + 1) + x0];
  };
  [bw, bh] = [Math.ceil(bw), Math.ceil(bh)];
  const [mx, my] = [Math.max(margin, w - margin - bw), Math.max(margin, h - margin - bh)];
  let best = null;
  for (let dy = 0; dy <= my - margin; dy += step) {
    for (let dx = 0; dx <= mx - margin; dx += step) {
      const x = corner[1] === 'l' ? margin + dx : mx - dx;
      const y = corner[0] === 't' ? margin + dy : my - dy;
      const covers = inside(x - pad, y - pad, x + bw + pad, y + bh + pad) / ((bw + 2 * pad) * (bh + 2 * pad));
      const far = Math.hypot(dx, dy);
      if (!best || covers < best.covers || (covers === best.covers && far < best.far)) best = { x, y, covers, far };
    }
  }
  return best || { x: margin, y: margin, covers: 1, far: 0 };
}
