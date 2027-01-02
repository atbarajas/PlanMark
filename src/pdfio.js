// Reading and writing PlanMark data inside the PDF file.
//
// Viewports -> the page's standard /VP array with /Measure dictionaries (ISO 32000 §12.9),
//              the same structure Bluebeam uses, so scales round-trip between the two apps.
// Markups   -> standard annotations (FreeText, Line, PolyLine, Polygon, Square, Circle, Stamp)
//              each with a full appearance stream drawn from the same primitives as the screen,
//              so they look right in any viewer (including multi-arrow callouts).
// Every object we write also carries /PMData (our JSON) so PlanMark can re-open it fully editable.
import {
  PDFDocument, ParseSpeeds, PDFName, PDFString, PDFHexString, PDFArray, PDFDict, PDFNumber, PDFBool, PDFRef, PDFNull, PDFStream, PDFRawStream,
  StandardFonts, LineCapStyle, LineJoinStyle,
  pushGraphicsState, popGraphicsState, setLineWidth, setStrokingRgbColor, setFillingRgbColor,
  moveTo, lineTo, appendBezierCurve, closePath, stroke, fill, fillAndStroke, rectangle, beginText, endText,
  setFontAndSize, setTextMatrix, showText, concatTransformationMatrix, setLineCap, setLineJoin,
  setDashPattern, setGraphicsState, drawObject, setTextRenderingMode, TextRenderingMode, decodePDFRawStream,
  PDFTextField, PDFCheckBox, PDFRadioGroup, PDFDropdown, PDFOptionList, degrees, rgb as pdfRgb, PDFOperator, PDFOperatorNames,
  PDFObjectCopier, PDFContext,
} from '../vendor/pdf-lib.esm.min.js';
import './pdfrepair.js'; // before any PDF is read: see pdfrepair.js
import { UNIT_IN, displayBaseUnit, AREA_UNITS, VOLUME_UNITS, areaKey, SCALE_PRESETS, ratioToInchesPerPt, inchesPerPtToRatio, scaleLabel, FTIN_DENOMS } from './units.js';
import { labelSizeOf, cloudSizeOf, cloudTipsAt, markerScale, cloudNames, measureEnds, setMeasureEnds, primitives, primPoints, stampFrame, borderDash, linePatternOf, patternLines, padOf, lineHeightOf, isTextBox, textFont, textRuns, setTextRuns, textBoxLeaders, textBoxLeaderLines, turnedTextBox, setKeptLookSource, setLineTypeReader, keptAssetOf, textTurns, legendRows, legendTotals, legendAllRows, linkVisible, subjectOf, dimGeom, symbolPieces, symbolFromPieces, PART_DROP, hatchId, FILL_PATTERNS, BLUEBEAM_SHAPES, LINE_FADES, ownBoxShape, boxShapePieces } from './shapes.js';
import { BUILTIN_TILES, tilePattern, specFromTile, specId, cleanSpec, clipSpec } from './hatch.js';
import { measureInfo, polyArea, slopeFactor, TYPE_NAMES, oldSheets, setPageCount } from './measure.js';
import { withPages } from './planchange.js';
import { bbox, expand, normRect, uid, frameMatrix, applyM, bentPoints, bendArc, bendThrough, hasBends, FINE_ARC } from './geometry.js';
import { sanitizeText, textWidth, FACE_NAMES, installedFontsReady, loadFace, markUnusable, coverageRuns, fontProblem, familyOfPs, installedFamily, loadFallback } from './fonts.js';
import '../vendor/fontkit.umd.min.js'; // (installed fonts in text boxes: embedded with just the letters used)
import { formColor, formFaces, formSummary, formLayout, formStampPrims } from './formstamp.js';
import { loadStampFonts } from './stampfonts.js';
import { signedText } from './mysigs.js';

// A font's name in an appearance's resources: Helv, HelvB, HelvI, HelvBI as before; TimesB… CourBI…
const pdfFaceKey = (family, bold, italic) => `${family === 'times' ? 'Times' : family === 'cour' ? 'Cour' : 'Helv'}${bold ? 'B' : ''}${italic ? 'I' : ''}`;
// The same with installed fonts too (PMFont0, PMFont0B… in the order makeRes met them).
const faceKeyIn = (res, family, bold, italic) => (String(family || '').startsWith('fam:') && res.own?.has(family) ? `${res.own.get(family)}${bold ? 'B' : ''}${italic ? 'I' : ''}` : pdfFaceKey(family, bold, italic));
import { decryptPdf } from './crypt.js';
import { readDoc, rememberDoc } from './pdfcache.js';
import { styleNewField, refreshField } from './formedit.js';

const PM = PDFName.of('PMData');
const VP = PDFName.of('VP');
const ANNOTS = PDFName.of('Annots');
const PMSIG = PDFName.of('PMSig'); // what a markup's annotation said when PlanMark wrote it (see applyOutsideEdits)
const PMREPLY = PDFName.of('PMReply'); // reply/status annotations we write; their data lives in the parent's /PMData
const PMSHAPE = PDFName.of('PMShape'); // a text box of a shape only PlanMark has, saved as a group: which part this is (shapeParts)
const PMOF = PDFName.of('PMOf'); // the id of the markup a part (a shape's, a leader's arrow) belongs to
const pdfDate = (iso) => { const d = iso ? new Date(iso) : new Date(); return PDFString.fromDate(Number.isNaN(+d) ? new Date() : d); };

const decode = (o) => (o instanceof PDFString || o instanceof PDFHexString ? o.decodeText() : null);
// Text strings: plain PDF text when it's ordinary ASCII (what Foxit, Acrobat and most apps write and
// expect, e.g. a scale's unit "ft"), UTF-16 only when it needs other characters (², °, accents…).
const PLAIN_TEXT = /^[\x20-\x7e\n\r\t]*$/;
const hexText = (s) => {
  s = String(s);
  if (!PLAIN_TEXT.test(s)) return PDFHexString.fromText(s);
  return PDFString.of(s.replace(/[\\()]/g, '\\$&').replace(/\n/g, '\\n').replace(/\r/g, '\\r').replace(/\t/g, '\\t'));
};
// A group's list of its markups (/GroupNesting), as Bluebeam writes it: its title as text, then each
// markup's /NM as a PDF name (/ABCD), the leader's first. Listed as text strings, as PlanMark did
// before, Revu 21 reads it, but Revu 20 is known to crash on such a list from another program.
// names: each /NM as it is (one starting with a slash keeps it). (PDFName.of reads "#xx" as an escape, and takes bytes only)
const nmName = (nm) => (nm instanceof PDFName ? nm : N([...new TextEncoder().encode(String(nm))].map((b) => (b === 35 ? '#23' : String.fromCharCode(b))).join('')));
const groupNesting = (ctx, title, names) => ctx.obj([hexText(title), ...names.map(nmName)]);
// A web address for a link: plain ASCII (other characters %-encoded), with \ ( ) escaped.
const uriText = (u) => hexText(String(u).replace(/[^\x21-\x7e]/g, (c) => encodeURIComponent(c)));
// Another file for a link: forward slashes, as PDF file specifications use (Windows paths come with \).
const fileText = (f) => hexText(String(f).replace(/\\/g, '/'));
// pdf-lib writes every object it read, used or not: the looks of markups deleted here, old copies of
// stored photos and stamps, fonts embedded again. Left in, a file grows with each save and still
// holds what was deleted. Everything nothing refers to any more goes before saving.
function sweepUnused(doc) { for (const _ of sweeping(doc)) { /* in one go */ } }
// (stops now and then, for work done a little at a time: gentle.js)
function* sweeping(doc) {
  const ctx = doc.context;
  const seen = new Set();
  const stack = [];
  const t = ctx.trailerInfo;
  for (const k of ['Root', 'Info', 'Encrypt', 'ID']) { const v = t[k] || t[k.toLowerCase()]; if (v) stack.push(v); }
  let k = 0;
  while (stack.length) {
    if (++k % 200 === 0) yield;
    const o = stack.pop();
    if (!o) continue;
    if (o instanceof PDFRef) {
      const key = o.toString();
      if (seen.has(key)) continue;
      seen.add(key);
      stack.push(ctx.lookup(o));
    } else if (o instanceof PDFDict) for (const [, v] of o.entries()) stack.push(v);
    else if (o instanceof PDFArray) for (const v of o.asArray()) stack.push(v);
    else if (o instanceof PDFStream) stack.push(o.dict);
  }
  if (!seen.size) return; // no catalog found: leave everything
  for (const [ref] of ctx.enumerateIndirectObjects()) {
    if (++k % 200 === 0) yield;
    if (!seen.has(ref.toString())) ctx.delete(ref);
  }
}

// pdf-lib redraws changed form fields in Helvetica, which can't show every character (č, ł, Greek,
// ≥…): then the PDF is saved without redrawing them and viewers are asked to draw them themselves
// (/NeedAppearances), rather than the whole save failing.
// (pdf-lib stops to let the screen move every 50 objects by default, which more than doubled the
// time a save took: every 2000 is often enough.)
async function saveWithForm(doc, opts = {}) {
  opts = { objectsPerTick: 2000, ...opts };
  try { return await doc.save(opts); } catch (err) {
    if (!/encode|WinAnsi/i.test(String(err?.message || err))) throw err;
    try { doc.catalog.getOrCreateAcroForm().dict.set(N('NeedAppearances'), doc.context.obj(true)); } catch { /* no form */ }
    return doc.save({ ...opts, updateFieldAppearances: false });
  }
}

function normUnit(u) {
  const t = String(u || '').trim();
  if (/^['′]$/.test(t)) return 'ft'; // Bluebeam writes feet as ' and inches as "
  if (/^["″]$/.test(t)) return 'in';
  const k = t.toLowerCase().replace(/[^a-z]/g, '');
  return { ft: 'ft', feet: 'ft', foot: 'ft', in: 'in', inch: 'in', inches: 'in', yd: 'yd',
    m: 'm', meter: 'm', meters: 'm', mm: 'mm', cm: 'cm' }[k] || null;
}

function parsePM(dict) {
  try { return upgradeItem(JSON.parse(decode(dict.get(PM)))); } catch { return null; }
}
// Markups from older PlanMark versions, as they are now. A typed quantity (the Quantity tool, removed
// in 0.6.106) comes back as a text box saying the same thing.
export function upgradeItem(it) {
  if (it?.type !== 'qty') return it;
  const text = `${+(Number(it.qty) || 0).toFixed(2)} ${it.unit || 'ea'}  ${it.subject || 'Quantity'}${it.note ? ` (${it.note})` : ''}`;
  const t = { ...it, type: 'text', text, leaders: [], fontSize: it.fontSize || 10, textColor: it.textColor || it.color, width: it.width ?? 1, fill: it.fill ?? '#ffffff', fillOpacity: it.fillOpacity ?? 1 };
  for (const k of ['qty', 'unit', 'note', 'payItem', 'payPeriod']) delete t[k];
  return t;
}

// A viewport box that takes in (nearly) the whole visible page is really the page's own scale.
function coversPage(r, page) {
  try {
    const b = page.getCropBox();
    const w = Math.min(r[2], b.x + b.width) - Math.max(r[0], b.x);
    const h = Math.min(r[3], b.y + b.height) - Math.max(r[1], b.y);
    return w > 0 && h > 0 && w * h >= 0.97 * b.width * b.height;
  } catch { return false; }
}

// A standard scale gets PlanMark's own name for it (1/4" = 1'-0", 1" = 20'), whatever the other app wrote.
function presetLabel(ipp, display, unit = 1) {
  return SCALE_PRESETS.find((p) => Math.abs(ratioToInchesPerPt(p.ratio, unit) - ipp) <= 1e-6 * ipp && (p.display === 'ft-in') === (display === 'ft-in') && (p.display === 'm' || p.display === 'mm') === (display === 'm' || display === 'mm'))?.label || null;
}
// The fraction of an inch another app's scale rounds feet and inches to (/F /F with /D the denominator),
// or null when it shows decimals or doesn't say: in X, which is what Bluebeam rounds to, else D's inches.
function inchDenominator(m) {
  for (const [k, i] of [['X', 0], ['D', 1]]) {
    const a = m.lookupMaybe(PDFName.of(k), PDFArray);
    const f = a && a.size() > i ? a.lookupMaybe(i, PDFDict) : null;
    if (!f || (i && normUnit(decode(f.lookup(PDFName.of('U')))) !== 'in') || String(f.get(PDFName.of('F')) || '') !== '/F') continue;
    const v = f.lookupMaybe(PDFName.of('D'), PDFNumber)?.asNumber();
    if (FTIN_DENOMS.has(v)) return v;
  }
  return null;
}
// `pageU`: the points in one unit of its page.
function parseViewport(d, pageIndex, colorFor, pageU = 1) {
  if (!d) return null;
  if (d.has(PM)) {
    const it = parsePM(d);
    if (it) return { ...it, page: pageIndex };
  }
  try {
    const bb = d.lookup(PDFName.of('BBox'), PDFArray);
    const nums = [0, 1, 2, 3].map((i) => bb.lookup(i, PDFNumber).asNumber());
    const m = d.lookupMaybe(PDFName.of('Measure'), PDFDict);
    if (!m) return null;
    const X = m.lookup(PDFName.of('X'), PDFArray);
    const x0 = X.lookup(0, PDFDict);
    const unit = normUnit(decode(x0.lookup(PDFName.of('U'))));
    const C = x0.lookup(PDFName.of('C'), PDFNumber).asNumber();
    if (!unit || !(C > 0)) return null;
    let display = unit === 'cm' || unit === 'yd' ? 'in' : unit;
    // Feet and inches: a second (inch) format after the feet, in X (PlanMark, Acrobat) or D (Bluebeam).
    if (unit === 'ft') for (const k of ['X', 'D']) {
      const arr = m.lookupMaybe(PDFName.of(k), PDFArray);
      const f1 = arr && arr.size() > 1 && arr.lookupMaybe(1, PDFDict);
      if (f1 && normUnit(decode(f1.lookup(PDFName.of('U')))) === 'in') display = 'ft-in';
    }
    const inchesPerPt = C * UNIT_IN[unit];
    let yInchesPerPt = null;
    const Y = m.lookupMaybe(PDFName.of('Y'), PDFArray);
    if (Y) {
      const y0 = Y.lookupMaybe(0, PDFDict);
      const yu = normUnit(decode(y0?.lookup(PDFName.of('U'))));
      const yc = y0?.lookupMaybe(PDFName.of('C'), PDFNumber)?.asNumber();
      if (yu && yc > 0 && Math.abs(yc * UNIT_IN[yu] - inchesPerPt) > 1e-9 * inchesPerPt) yInchesPerPt = yc * UNIT_IN[yu];
    }
    const rText = decode(m.lookup(PDFName.of('R')));
    // Bluebeam words a separate vertical scale "in X 1 in = 50 ft' in", in Y 1 in = 10 ft' in"".
    const xy = /^\s*in X\s+(.*?),\s*in Y\s+(.*)$/i.exec(rText || '');
    let labels = {};
    let R;
    // (on a page with units of its own, the scale it measures at on paper: the app that wrote it may not have counted them)
    const worded = (ipp, text) => presetLabel(ipp, display, pageU) || (pageU === 1 ? bsiRatioLabel(text) : scaleLabel(ipp, display, pageU));
    if (yInchesPerPt) {
      const xl = worded(inchesPerPt, xy ? xy[1] : rText);
      const yl = presetLabel(yInchesPerPt, display, pageU) || (xy || pageU !== 1 ? worded(yInchesPerPt, xy?.[2]) : '');
      labels = { xLabel: xl, ...(yl ? { yLabel: yl } : {}) };
      R = yl ? `H ${xl} · V ${yl}` : xl;
    } else R = worded(inchesPerPt, xy ? xy[1] : rText);
    const name = decode(d.lookup(PDFName.of('Name'))) || 'Viewport';
    const nm = decode(d.lookup(PDFName.of('NM')));
    return {
      id: uid(), type: 'viewport', page: pageIndex, rect: normRect(nums.slice(0, 2), nums.slice(2)),
      name, color: colorFor(), ...(nm ? { nm } : {}), scale: { inchesPerPt, display, label: R || '', ...(display === 'ft-in' && inchDenominator(m) ? { denom: inchDenominator(m) } : {}), ...(yInchesPerPt ? { yInchesPerPt, ...labels } : {}) },
    };
  } catch {
    return null;
  }
}

// Pulls PlanMark items (and any viewports from other apps) out of the PDF and returns the
// file with our own annotations removed, so the viewer doesn't draw them twice.
//
// A password-protected PDF is decrypted first (see crypt.js); `crypt` comes back so saving can
// encrypt it again. It throws a PasswordError when a password is needed to open the file.
export async function importPdf(bytes, colorFor, { password = '' } = {}) {
  let doc;
  let crypt = null;
  try {
    doc = await PDFDocument.load(bytes, { updateMetadata: false, parseSpeed: ParseSpeeds.Fastest });
  } catch (err) {
    if (!/encrypted/i.test(String(err))) throw err;
    ({ bytes, crypt } = await decryptPdf(bytes, password));
    doc = await PDFDocument.load(bytes, { updateMetadata: false, parseSpeed: ParseSpeeds.Fastest });
  }
  // Without the permissions password, the author's settings decide whether markups can be saved.
  const readOnly = !!crypt && !crypt.owner && !crypt.perms.annotate;
  const items = [];
  const looks = newLooks(); // (this document's kept drawings: see rememberLook)
  let stripped = false;
  // Layers left out of the file's layer list come back into it, so the Layers panel (and every
  // viewer) knows them; the repaired list is saved with the next save.
  if (repairLayerList(doc)) stripped = true;
  if (keepLayerFile(doc)) stripped = true;
  const layerOn = layerReader(doc);
  const pmFieldRefs = new Set(); // form fields PlanMark made: they come back as editable items
  // Custom columns: PlanMark's, and Bluebeam's own (values typed in Bluebeam come back into markups).
  const bbCols = bluebeamColumns(doc);
  const fileCols = fileColumns(doc);
  doc.getPages().forEach((page, pi) => {
    const node = page.node;
    const annots = node.lookupMaybe(ANNOTS, PDFArray);
    if (annots) {
      const found = []; // read back to front (so removing is safe), then put back in drawing order
      const pmAt = new Map(); // a PlanMark markup's annotation (as text) → its item
      // Checkmarks: the markups PlanMark saved checked (/PMMarked), and those whose Marked note is still here.
      const markedSaved = new Set();
      const markedHere = new Set();
      const ourNotes = new Map(); // PlanMark's own reply and state notes (ref as text) → their markup's ref (/IRT)
      const roots = groupRoots(annots);
      // The reply notes PlanMark saved, as the file has them now: by their markup, each note's text
      // by its /NM (the reply's id). Replies deleted or reworded in Bluebeam or Foxit show here.
      const savedReplies = new Map();
      // A count's items as the file has them now (Bluebeam can move, add or delete them): by the ref of
      // the first item, which carries PlanMark's data, the others' markers in file order.
      const countItems = new Map();
      const arrows = []; // borderless text boxes' arrows (arrowParts) as the file has them now
      const arrowOwners = new Map(); // the text boxes saved with them (/PMArrows) → their look as saved
      const refs = new Set(annots.asArray().map(String));
      const shapeOwners = new Map(); // text boxes of PlanMark's own shapes, saved as groups (shapeParts) → their words' annotation
      const shapeBits = []; // the other parts of those groups as the file has them now
      const homeOf = partHomes(annots);
      for (let i = 0; i < annots.size(); i++) {
        const d = annots.lookupMaybe(i, PDFDict);
        if (!d || !isCountItem(d) || !isGroupLink(d) || d.has(PM)) continue; // (a count item of PlanMark's own is a count of its own)
        const k = String(d.get(N('IRT')));
        if (!countItems.has(k)) countItems.set(k, []);
        const at = countItemAt(d);
        if (at) countItems.get(k).push(at);
      }
      for (let i = annots.size() - 1; i >= 0; i--) {
        const d = annots.lookupMaybe(i, PDFDict);
        if (!d || !(d.has(PM) || d.has(PMREPLY))) continue;
        // A count item whose first item (with the count's data) was deleted elsewhere: kept, as another
        // app's count item, rather than lost with it.
        if (!d.has(PM) && isCountItem(d) && !refs.has(String(d.get(N('IRT'))))) { d.delete(PMREPLY); stripped = true; continue; }
        // A part taken out of its group there (Ungroup), or whose text box was deleted there: a markup of
        // its own now, left in the file as any other app's.
        const home = isOwnPart(d) ? homeOf(annots.get(i)) : null;
        if (isOwnPart(d) && !home) { for (const k of [PMREPLY, PMSHAPE, PMOF, PMSIG, N('PMLeader')]) d.delete(k); stripped = true; continue; }
        if (!d.has(PM)) {
          ourNotes.set(String(annots.get(i)), home || d.get(N('IRT')));
          if (isMarkedNote(d)) markedHere.add(String(d.get(N('IRT'))));
          if (subtypeOf(d) === 'Text' && !isStateNote(d) && d.has(N('NM'))) {
            const k = String(d.get(N('IRT')));
            if (!savedReplies.has(k)) savedReplies.set(k, new Map());
            savedReplies.get(k).set(text(d, 'NM'), text(d, 'Contents'));
          }
        }
        const it = d.has(PM) ? parsePM(d) : null;
        if (it && it.type !== 'field') putLayer(it, layerOn(d, annots.get(i)), doc, node);
        if (it && d.has(N('PMMarked'))) markedSaved.add(String(annots.get(i)));
        // (its look as saved, before edits made elsewhere to the text box: an arrow differing from it was edited)
        if (it && d.has(N('PMArrows'))) arrowOwners.set(String(annots.get(i)), { color: it.color, width: leaderLine(it).width, leaderEnd: it.leaderEnd, dash: borderDash(leaderLine(it)), ls: bluebeamLineStyle(leaderLine(it))?.spec ?? null });
        // Grouped (or ungrouped) in another app: the PDF's groups win over what PlanMark saved.
        if (it && it.type !== 'field') {
          const root = roots.get(String(annots.get(i)));
          if (root) it.group = groupKey(pi, root); else delete it.group;
        }
        // A PlanMark field filled in elsewhere (Acrobat, Bluebeam): the value in the PDF is the latest.
        if (it?.type === 'field') {
          try {
            const par = d.lookupMaybe(N('Parent'), PDFDict);
            const fd = par && (par.has(N('FT')) || par.has(N('V'))) ? par : d;
            const V = fd.lookup(N('V'));
            if (V !== undefined) {
              const nm = V instanceof PDFName ? V.decodeText() : null; // (#20 and the like decoded: "Option 1")
              if (it.ftype === 'checkbox') it.value = !!nm && nm !== 'Off';
              else if (it.ftype === 'radio') it.value = !!nm && nm === (it.exportValue || 'Choice');
              else if (!(V instanceof PDFName)) it.value = decode(V) ?? it.value;
            }
          } catch { /* keep what PlanMark saved */ }
        }
        // Moved, reshaped, recolored or retyped in another app since PlanMark saved it: those changes win.
        // (one saved as a group: with its other parts, once all are read: readShapes)
        const shaped = !!it && d.has(PMSHAPE) && !!ownBoxShape(it);
        if (shaped) shapeOwners.set(String(annots.get(i)), d);
        if (it && it.type !== 'field' && d.has(PMSIG) && !shaped) {
          try { applyOutsideEdits(it, d, decode(d.get(PMSIG)), page.getRotation().angle); } catch { /* keep what PlanMark saved */ }
        }
        if (it && !shaped) rememberLook(it, d, looks); // (a text box in an installed font: its drawing kept, for a computer without the font)
        // Column values changed (or filled in) in Bluebeam's Markups List win.
        if (it && it.type !== 'field' && bbCols.length) {
          const got = columnValuesOf(d, bbCols, fileCols.columns);
          if (got) {
            const cols = { ...(it.cols || {}) };
            for (const id of got.covered) { if (got.vals[id] === undefined) delete cols[id]; else cols[id] = got.vals[id]; }
            if (JSON.stringify(cols) !== JSON.stringify(it.cols || {})) { if (Object.keys(cols).length) it.cols = cols; else delete it.cols; }
            // The pay item changed (or picked) in Bluebeam's Pay Item column.
            // A blank cell never takes a pay item away: older PlanMark versions and other apps write
            // the column blank without meaning "no pay item" (owner, 2026-12-13: pay data lost twice).
            // Take a markup off its pay item in PlanMark instead.
            // (12a is item 12A; and a value an older PlanMark saved in its own Pay Item column, as it was
            // saved, isn't a change made in Bluebeam: the markup's own pay item stays)
            const k = (v) => String(v ?? '').trim().toUpperCase();
            const legacy = fileCols.adopted.map((id) => k(it.cols?.[id])).find(Boolean);
            if (got.pay && k(got.pay) !== k(it.payItem) && !(legacy && k(it.payItem) && k(got.pay) === legacy)) {
              delete it.payQty; // (typed for the other item, in its unit)
              it.payItem = got.pay;
            }
          }
        }
        // A count saved Bluebeam's way: its markers are where its items are now.
        // A Cloud+'s cloud reshaped (or moved on its own) in Bluebeam: the cloud is where its points are
        // now. (Its note comes later in the file, so it's read first here, back to front.)
        if (!it && d.has(PMREPLY) && String(d.get(N('IT')) || '') === '/PolygonCloud') {
          const owner = pmAt.get(String(d.get(N('IRT'))));
          const k = d.lookupMaybe(N('PMPart'), PDFNumber)?.asNumber() ?? +(/-c(\d+)$/.exec(text(d, 'NM'))?.[1] ?? -1); // (its place: /PMPart, else from its /NM, as older saves have it)
          const v = nums(d, 'Vertices');
          if (owner?.type === 'cloudplus' && k >= 0 && v?.length >= 6) {
            const p = pairs(v);
            const was = k === 0 ? owner.pts : owner.clouds?.[k - 1];
            if (was && (was.length !== p.length || p.some((q, j) => Math.hypot(q[0] - was[j][0], q[1] - was[j][1]) > 0.05))) {
              if (k === 0) owner.pts = p; else owner.clouds[k - 1] = p;
            }
            if (k === 0) takeCloudSize(owner, cloudSizeIn(d)); // (and its bumps the size they are there)
          }
        }
        // A borderless text box's arrow (arrowParts): read once every markup on the page is (readArrows).
        // (its leader's number in /PMLeader, else its /NM: an app that copies it may give it a new /NM)
        if (!it && d.has(PMREPLY) && subtypeOf(d) === 'PolyLine' && d.has(N('IRT'))) {
          const n = d.lookupMaybe(N('PMLeader'), PDFNumber)?.asNumber() ?? +(/-l(\d+)$/.exec(text(d, 'NM'))?.[1] ?? NaN);
          arrows.push({ irt: String(home || d.get(N('IRT'))), k: Number.isInteger(n) && n >= 0 ? n : null, d, at: i });
        }
        if (!it && d.has(PMSHAPE)) shapeBits.push({ of: String(home), part: decodeName(d.get(PMSHAPE)), d });
        if (it?.type === 'count' && isCountItem(d)) {
          const first = countItemAt(d);
          const pts = first ? [first, ...(countItems.get(String(annots.get(i))) || [])] : null;
          const moved = pts && (pts.length !== it.pts.length || pts.some((p, k) => Math.hypot(p[0] - it.pts[k][0], p[1] - it.pts[k][1]) > 0.05));
          if (moved) it.pts = pts;
        }
        if (it) found.push({ ...it, page: pi });
        if (looks.of.has(it)) looks.of.set(found[found.length - 1], looks.of.get(it));
        if (it?.type === 'field') pmFieldRefs.add(String(d.get(N('Parent')) || annots.get(i)));
        if (it) pmAt.set(String(annots.get(i)), found[found.length - 1]);
        const ref = annots.get(i);
        annots.remove(i);
        if (ref instanceof PDFRef) doc.context.delete(ref);
        stripped = true;
      }
      readShapes(pmAt, shapeOwners, shapeBits, { arrows, arrowOwners, found, looks }, page.getRotation().angle);
      readArrows(pmAt, arrowOwners, arrows, page.getRotation().angle);
      // A PlanMark reply whose note was deleted elsewhere is gone; one reworded elsewhere takes the
      // new words. (A note another app saved without PlanMark's mark comes back by its id below.)
      for (const [ref, it] of pmAt) {
        if (!it.replies?.length) continue;
        const notes = savedReplies.get(ref) || new Map();
        it.replies = it.replies.filter((r) => notes.has(r.id)).map((r) => (notes.get(r.id) && notes.get(r.id) !== r.text ? { ...r, text: notes.get(r.id) } : r));
        if (!it.replies.length) delete it.replies;
      }
      // A checkmark taken off in another app (its Marked note deleted, or turned to Unmarked): off here too.
      for (const ref of markedSaved) {
        const it = pmAt.get(ref);
        if (it && !markedHere.has(ref)) { delete it.checked; delete it.checkedBy; delete it.checkedAt; }
      }
      // Replies and status changes made in Acrobat / Bluebeam to PlanMark's markups (Text annotations
      // pointing at them with /IRT), and pop-ups other apps gave them: brought into the markup, so the
      // conversation shows here and isn't left pointing at nothing in the file.
      if (pmAt.size) {
        // Whose each reply is (up its /IRT chain), worked out before any is taken out.
        const rootOf = new Map();
        for (let i = 0; i < annots.size(); i++) {
          const r = annots.lookupMaybe(i, PDFDict);
          if (isReplyNote(r) && !r.has(PM) && !r.has(PMREPLY)) rootOf.set(String(annots.get(i)), replyRoot(doc.context, r, ourNotes));
        }
        const states = []; // put on their markups in time order, below
        const replied = [];
        for (let i = annots.size() - 1; i >= 0; i--) {
          const r = annots.lookupMaybe(i, PDFDict);
          // (an item added to a PlanMark count in Bluebeam: it's now one of the count's markers)
          const countAdd = r && !r.has(PM) && !r.has(PMREPLY) && isCountItem(r) && isGroupLink(r) && pmAt.get(String(r.get(N('IRT'))))?.type === 'count';
          if (!r || r.has(PM) || r.has(PMREPLY) || (isGroupLink(r) && !countAdd)) continue;
          if (countAdd) {
            const ref = annots.get(i);
            annots.remove(i);
            if (ref instanceof PDFRef) doc.context.delete(ref);
            stripped = true;
            continue;
          }
          const it = pmAt.get(rootOf.get(String(annots.get(i))) || String(r.get(N('IRT')))) || null;
          const popOf = String(r.lookupMaybe(N('Subtype'), PDFName)?.asString() || '') === '/Popup' && pmAt.has(String(r.get(N('Parent'))));
          if (!it && !popOf) continue;
          if (it) {
            const entry = noteEntry(r);
            if (isStateNote(r)) states.push({ it, r, entry }); else if (text(r, 'Contents')) {
              const id = text(r, 'NM') || uid();
              const had = (it.replies || []).find((x) => x.id === id);
              if (had) had.text = text(r, 'Contents'); else { (it.replies ||= []).push({ id, ...entry, text: text(r, 'Contents') }); replied.push(it); }
            }
            const pop = r.get(N('Popup'));
            if (pop) {
              for (let k = annots.size() - 1; k >= 0; k--) if (String(annots.get(k)) === String(pop)) { annots.remove(k); if (k < i) i--; }
              if (pop instanceof PDFRef) doc.context.delete(pop);
            }
          }
          const ref = annots.get(i);
          annots.remove(i);
          if (ref instanceof PDFRef) doc.context.delete(ref);
          stripped = true;
        }
        // (replies in time order too: read back to front, and a thread's answers come with it)
        for (const it of new Set(replied)) it.replies?.sort((x, y) => String(x.date).localeCompare(String(y.date)));
        states.sort(byNoteDate);
        for (const { it, r, entry } of states) takeState(it, r, entry);
        for (const it of new Set(states.map((x) => x.it))) settleStatus(it);
      }
      items.push(...found.reverse());
    }
    const vps = node.lookupMaybe(VP, PDFArray);
    if (vps) {
      for (let i = 0; i < vps.size(); i++) {
        const it = parseViewport(vps.lookupMaybe(i, PDFDict), pi, colorFor, pageUnit(page));
        if (it && !it.pageScale && coversPage(it.rect, page)) { it.pageScale = true; it.name = 'Page scale'; } // a scale for the whole sheet
        if (it) items.push(it);
      }
    }
  });
  const order = { viewport: 0, measure: 1, callout: 2 };
  items.sort((a, b) => (order[a.type] ?? 1) - (order[b.type] ?? 1)); // stable: otherwise as saved
  const assets = [];
  const stored = doc.catalog.lookupMaybe(PMASSETS, PDFDict);
  if (stored) {
    for (const [key, ref] of stored.entries()) {
      try {
        const st = doc.context.lookup(ref);
        const kind = st.dict.get(PDFName.of('PMKind'))?.decodeText?.() || String(st.dict.get(PDFName.of('PMKind'))).replace('/', '');
        assets.push({ id: key.decodeText ? key.decodeText() : String(key).slice(1), kind, name: decode(st.dict.get(PDFName.of('PMName'))) || '', bytes: decodePDFRawStream(st).decode() });
      } catch { /* damaged entry */ }
    }
  }
  if (pmFieldRefs.size) {
    const acro = doc.catalog.lookupMaybe(N('AcroForm'), PDFDict);
    const fields = acro?.lookupMaybe(N('Fields'), PDFArray);
    if (fields) for (let i = fields.size() - 1; i >= 0; i--) if (pmFieldRefs.has(String(fields.get(i)))) fields.remove(i);
  }
  let columns = null;
  try { const c = doc.catalog.get(PDFName.of('PMColumns')); if (c) columns = JSON.parse(decode(c)); } catch { /* damaged */ }
  if (columns && !Array.isArray(columns)) columns = null;
  if (columns) columns = columns.filter((c) => c && typeof c === 'object');
  if (fileCols.fromBluebeam) columns = fileCols.columns; // (with the file's Bluebeam columns, without an adopted Pay Item one)
  // Versions before 2026.12.09 took Bluebeam's Pay Item column in as a markup column of their own
  // (id bb…) and saved it that way: it's the pay item again (read from Bluebeam's column above, as
  // got.pay), and a value saved only in the markup's own data comes back as its pay item.
  if (fileCols.adopted.length) {
    for (const it of items) {
      if (!it.cols) continue;
      for (const id of fileCols.adopted) {
        const v = String(it.cols[id] ?? '').trim();
        if (v && (it.payItem == null || it.payItem === '')) it.payItem = v;
        delete it.cols[id];
      }
      if (!Object.keys(it.cols).length) delete it.cols;
    }
  }
  // How the Markups List was sorted and grouped when the PDF was saved.
  let listView = null;
  try { const c = doc.catalog.get(PDFName.of('PMListView')); if (c) listView = JSON.parse(decode(c)); } catch { /* damaged */ }
  let payItems = null;
  try { const c = doc.catalog.get(PDFName.of('PMPayItems')); if (c) payItems = JSON.parse(decode(c)); } catch { /* damaged */ }
  let estimate = null; // its priced estimate (see estimate.js)
  try { const c = doc.catalog.get(PDFName.of('PMEstimate')); if (c) estimate = JSON.parse(decode(c)); } catch { /* damaged */ }
  let assemblies = null; // the takeoff assemblies its markups use (see assemblies.js)
  try { const c = doc.catalog.get(PDFName.of('PMAssemblies')); if (c) assemblies = JSON.parse(decode(c)); } catch { /* damaged */ }
  let stitch = null; // its stitching: regions and match lines (see stitchplan.js)
  try { const c = doc.catalog.get(PDFName.of('PMStitch')); if (c) stitch = JSON.parse(decode(c)); } catch { /* damaged */ }
  let planChanges = null; // its plan changes, priced for change orders (see planchange.js); undefined: there, but can't be read (left as it is)
  try { const c = doc.catalog.get(PDFName.of('PMPlanChanges')); if (c) planChanges = JSON.parse(decode(c)); } catch { planChanges = undefined; }
  let pinLog = null; // (its RFI, submittal and change order list: pins.js; undefined when it can't be read)
  try { const c = doc.catalog.get(PDFName.of('PMPins')); if (c) pinLog = JSON.parse(decode(c)); } catch { pinLog = undefined; }
  { // symbols of your own, saved as their parts, back as one each
    const pageList = doc.getPages();
    const one = collapseSymbols(items, (pi) => pageList[pi]?.getRotation().angle || 0, true);
    if (one !== items) items.splice(0, items.length, ...one);
  }
  const renamed = ownIds(items); // new id → the id it has in the file
  if (renamed.size) rekeyLooks(looks, items, renamed);
  if (stripped) sweepUnused(doc); // the looks, pop-ups and replies of the markups taken out
  const out = stripped ? await doc.save({ objectsPerTick: 2000 }) : bytes;
  rememberDoc(out, doc); // the readers that run next (layers, other apps' markups…) reuse it
  // Markups made by other apps (left in the PDF as they are), for merging's summary.
  let foreignCount = 0;
  for (const page of doc.getPages()) {
    const a = page.node.lookupMaybe(ANNOTS, PDFArray);
    if (a) for (let i = 0; i < a.size(); i++) {
      const sub = a.lookupMaybe(i, PDFDict)?.get(N('Subtype'))?.toString();
      if (sub && !['/Link', '/Widget', '/Popup'].includes(sub)) foreignCount++;
    }
  }
  assets.push(...await keptAssets(looks));
  return { bytes: out, items, readOnly, crypt, assets, columns, listView, payItems, estimate, assemblies, stitch, planChanges, pinLog, idsGiven: renamed.size > 0 || doc.catalog.has(PMIDS), pageCount: doc.getPageCount(), foreignCount, looks, renamed };
}

// Pages copied or combined in another app bring the markups' names along, so one PDF can have two markups
// of the same id. Everything here finds a markup by its id (the Excel link gives each id one row), so each
// gets its own: the first in the file keeps it, the others are named from it (ab12 → ab12~copy2), the same
// on every computer that opens the file, and saved that way from then on. A legend of picked markups goes on
// counting every copy of one it picked. Returns { new id → the id it had }.
export function ownIds(items) {
  const taken = new Set(items.map((it) => it.id));
  const seen = new Map(); // id → how many so far
  const renamed = new Map();
  const copies = new Map(); // id → its copies' new ids
  for (const it of items) {
    if (it.id == null) continue;
    const was = it.id;
    const n = (seen.get(was) || 0) + 1;
    seen.set(was, n);
    if (n === 1) continue;
    let id = `${was}~copy${n}`;
    while (taken.has(id)) id += '~';
    taken.add(id);
    it.id = id;
    if (it.cloudNms?.of === was) delete it.cloudNms; // (a copy names its clouds afresh)
    renamed.set(id, was);
    if (!copies.has(was)) copies.set(was, []);
    copies.get(was).push(id);
  }
  if (renamed.size) {
    for (const it of items) for (const k of ['only', 'onlyOut', 'exclude']) {
      if (it.type === 'legend' && Array.isArray(it[k])) it[k] = it[k].flatMap((id) => [id, ...(copies.get(id) || [])]);
    }
  }
  return renamed;
}

// Said in the PDF once it's saved with ids from ownIds, and for good: the markups may go, but someone can still have
// it open, or a session started, from before. (Every save of a file that was read says so with
// idsGiven, a drawing set's too. Never worked out from the ids: a PDF certified for its form only may not get it.)
const PMIDS = PDFName.of('PMIdsGiven');

// The markups as the file had them, under the ids they came with (renamed: from ownIds), for a save that may not
// change any markup. Only where PlanMark writes an id, in annotations of its own: what people wrote is never looked
// at, nor the names of their replies (any app's, so one can be just like a new id), and other apps' annotations
// aren't touched. (Viewports: see viewportDict's caller.)
function putBackIds(doc, renamed) {
  const own = (s) => (renamed.has(s) ? renamed.get(s) : s);
  const back = (s) => {
    if (renamed.has(s)) return renamed.get(s);
    for (const [id, was] of renamed) if (String(s).startsWith(id) && /^(-|~\d)/.test(s.slice(id.length))) return was + s.slice(id.length); // (a part's: ab12~copy2-l0, ab12~copy2~0)
    return s;
  };
  for (const page of doc.getPages()) {
    const annots = page.node.lookupMaybe(ANNOTS, PDFArray);
    if (annots) for (let i = 0; i < annots.size(); i++) {
      const d = annots.lookupMaybe(i, PDFDict);
      if (!d || !(d.has(PM) || d.has(PMREPLY)) || (!d.has(PM) && isReplyNote(d))) continue;
      let data = null; // (a markup's; a part of a symbol has its symbol's id with a number)
      if (d.has(PM)) try { data = JSON.parse(decode(d.get(PM))); } catch { continue; /* not read: as it is */ }
      const put = data && !data.symPart?.of ? own : back;
      for (const k of [N('NM'), PMOF]) {
        const v = d.lookup(k);
        if (!(v instanceof PDFString || v instanceof PDFHexString)) continue;
        const was = v.decodeText();
        if (put(was) !== was) d.set(k, hexText(put(was)));
      }
      const group = d.lookupMaybe(N('GroupNesting'), PDFArray); // (its title, then its members' names)
      if (group) for (let n = 1; n < group.size(); n++) { const v = group.get(n); if (v instanceof PDFName) { const was = v.decodeText(); if (back(was) !== was) group.set(n, N(back(was))); } }
      if (!data) continue;
      const it = data;
      const was = JSON.stringify(it);
      if (it.id != null) it.id = put(it.id);
      if (it.symPart?.of) { // (a part of a symbol of your own: symbolAnnotItems)
        if (it.group === `sym-${it.symPart.of}`) it.group = `sym-${back(it.symPart.of)}`;
        it.symPart.of = back(it.symPart.of);
        if (it.symbol?.id) it.symbol.id = back(it.symbol.id);
      }
      if (it.type === 'legend') for (const l of ['only', 'onlyOut', 'exclude']) if (Array.isArray(it[l])) it[l] = it[l].filter((id) => !renamed.has(id)); // (the copies weren't on its lists)
      if (JSON.stringify(it) !== was) d.set(PM, hexText(JSON.stringify(it)));
    }
  }
}

// '#rrggbb' (or '#rgb') to PDF color numbers; anything else is black, never NaN in the file.
const rgb = (hex) => {
  let h = String(hex ?? '').trim().replace(/^#/, '');
  if (/^[0-9a-f]{3}$/i.test(h)) h = [...h].map((c) => c + c).join('');
  if (!/^[0-9a-f]{6}/i.test(h)) return [0, 0, 0];
  const n = parseInt(h.slice(0, 6), 16);
  return [(n >> 16) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255].map((v) => +v.toFixed(3));
};

// Its author: none written for a markup that came in from another app with none (it stays blank there).
const authorEntry = (it) => (it.author === '' ? {} : { T: hexText(it.author || 'PlanMark') });
// (layerKey: which of the PDF's layers it's on, said by the annotation's /OC: see layerFinder)
const pmJson = (it) => { const { page, layerKey, ...rest } = it; return hexText(JSON.stringify(rest)); };

function numberFormat(ctx, U, C, extra = {}) {
  return ctx.obj({ Type: 'NumberFormat', U: hexText(U), C, D: 100, ...extra });
}

// A scale's /Measure dictionary, stored once per file and shared (by reference) by every viewport
// and measurement at that scale and in those units, so a big takeoff doesn't repeat it thousands of
// times. `units` is a measurement's own choice: { len: 'in' | 'm' | …, area: 'sy' | 'si' | 'm2' | … }.
// The fraction of an inch feet and inches round to: the scale's own (from Bluebeam), else sixteenths.
const inchParts = (scale) => (FTIN_DENOMS.has(scale.denom) ? scale.denom : 16);
const measureCache = new WeakMap(); // ctx -> Map(key -> ref)
function measureDict(ctx, scale, units = {}) {
  const key = JSON.stringify([scale.inchesPerPt, scale.yInchesPerPt || 0, scale.display, scale.label, units.len || '', units.area || '', units.vol || '', scale.denom || 0]);
  let cache = measureCache.get(ctx);
  if (!cache) measureCache.set(ctx, (cache = new Map()));
  if (!cache.has(key)) cache.set(key, ctx.register(measureDictObj(ctx, scale, units)));
  return cache.get(key);
}
function measureDictObj(ctx, scale, units) {
  const display = units.len || scale.display;
  const base = displayBaseUnit(display);
  // Feet and inches as Bluebeam writes its own lengths (X in feet, D feet then inches, in sixteenths;
  // the feet cut off (/F /T) so the rest carries to the inches, as the PDF standard has it),
  // so Bluebeam shows 27'-3" rather than 27.28 ft when it measures one again.
  // (Bluebeam rounds to what X says, not D: hundredths there made it show 23'-9 17/25")
  const parts = inchParts(scale);
  const fmt = (ipp) => [numberFormat(ctx, base, ipp / UNIT_IN[base], display === 'ft-in' ? { F: 'F', D: parts, FD: true } : {})];
  const extra = {};
  if (scale.yInchesPerPt) { // separate vertical scale (ISO 32000 /Y with /CYX)
    extra.Y = fmt(scale.yInchesPerPt);
    extra.CYX = 1; // X and Y both give the same unit (Y already holds the vertical scale): ISO 32000 table 262
  }
  // areas: square base units times C (e.g. sq ft -> sq yd is 1/9)
  const ak = areaKey(display, units.area);
  return ctx.obj({
    Type: 'Measure', Subtype: 'RL', R: hexText(scale.label),
    // (points to X's unit, as Bluebeam writes on every measurement of its own: its legend needs it to turn
    // a volume's depth into feet, and without it adds up 864 times the volume)
    TargetUnitConversion: 1 / (72 * UNIT_IN[base]),
    X: fmt(scale.inchesPerPt), ...extra,
    D: display === 'ft-in'
      ? [numberFormat(ctx, "'", 1, { F: 'T', D: parts, FD: true, SS: PDFString.of('-'), PS: PDFString.of('') }), numberFormat(ctx, '"', 12, { F: 'F', D: parts, FD: true, PS: PDFString.of('') })]
      : [numberFormat(ctx, base, 1)],
    A: [numberFormat(ctx, AREA_UNITS[ak][0].replace(/^(\w+)²$/, 'sq $1').replace(/^sq ft$/, 'sf'), UNIT_IN[base] ** 2 / AREA_UNITS[ak][1])], // sq m, not m², as Acrobat writes; sf as Bluebeam
    // a volume's own unit (cu ft, cu yd, cu m): cubic base units times C
    ...(units.vol ? { V: [numberFormat(ctx, units.vol.replace(/^m³$/, 'cu m'), UNIT_IN[base] ** 3 / (VOLUME_UNITS[{ 'cu yd': 'cy', 'cu ft': 'cf', 'm³': 'm3' }[units.vol]] || VOLUME_UNITS.cf)[1])] } : {}),
  });
}

// Bluebeam's wording of a scale, "1 in = 20 ft" (then its display units, e.g. ' in"), as PlanMark
// shows it: 1" = 20'. Other wording stays as it is.
function bsiRatioLabel(r) {
  const m = /^\s*([\d.\/ ]+?)\s*in\s*=\s*([\d.\/ ]+?)\s*(ft|in|yd|m|mm|cm)\b/i.exec(r || '');
  if (!m) return r;
  const u = { ft: "'", in: '"' }[m[3].toLowerCase()];
  return u ? `${m[1]}" = ${m[2]}${u}` : `${m[1]}" = ${m[2]} ${m[3]}`;
}
const trimNum = (n) => String(+n.toFixed(4));

// A page scale or viewport's /Measure, written the way Bluebeam writes its own (Bluebeam and
// Project Blueprint read page scales in this form): the ratio worded "1 in = 20 ft", feet and inches
// as ' and ", angle and volume formats, and the size of a PDF point in the real unit.
// `unit`: the points in one unit of its page.
function viewportMeasure(ctx, scale, unit) {
  const display = scale.display;
  const base = displayBaseUnit(display);
  const sym = (u) => ({ ft: "'", in: '"' }[u] || u);
  const nf = (U, C, extra = {}) => ctx.obj({ Type: 'NumberFormat', U: PDFString.of(sym(U)), C, D: 100, FD: true, SS: PDFString.of(''), ...extra });
  const real = (ipp) => inchesPerPtToRatio(ipp, unit) / UNIT_IN[base]; // real units per paper inch
  const word = (ipp) => `1 in = ${trimNum(real(ipp))} ${base}${display === 'ft-in' ? `' in"` : ''}`;
  // A separate vertical scale is worded with both, as Bluebeam words it (Project Blueprint reads the wording).
  const ratio = scale.yInchesPerPt ? `in X ${word(scale.inchesPerPt)}, in Y ${word(scale.yInchesPerPt)}` : word(scale.inchesPerPt);
  // (feet and inches to the scale's fraction of an inch, in X as in D: Bluebeam rounds to what X says)
  const parts = display === 'ft-in' ? { F: 'F', D: inchParts(scale) } : {};
  const X = [nf(base, scale.inchesPerPt / UNIT_IN[base], parts)];
  const D = display === 'ft-in'
    ? [nf('ft', 1, { ...parts, PS: PDFString.of(''), SS: PDFString.of('-') }), nf('in', 12, { ...parts, PS: PDFString.of('') })]
    : [nf(base, 1)];
  const extra = {};
  if (scale.yInchesPerPt) {
    extra.Y = [nf(base, scale.yInchesPerPt / UNIT_IN[base], parts)]; // no /CYX: Bluebeam doesn't write one
  }
  const ak = areaKey(display);
  const vol = { ft: 'cu ft', 'ft-in': 'cu ft', in: 'cu in', yd: 'cu yd', m: 'cu m', cm: 'cu cm', mm: 'cu mm' }[display] || `cu ${base}`;
  return ctx.obj({
    Type: 'Measure', Subtype: 'RL', R: PDFString.of(ratio.replace(/[\\()]/g, (c) => `\\${c}`)),
    X, ...extra, D,
    A: [nf(AREA_UNITS[ak][0].replace(/^(\w+)²$/, 'sq $1').replace(/^sq ft$/, 'sf'), UNIT_IN[base] ** 2 / AREA_UNITS[ak][1])],
    T: [nf('\u00b0', 1, { PS: PDFString.of('') })], // (45°, not 45 °)
    V: [nf(vol, 1)],
    TargetUnitConversion: 1 / (72 * UNIT_IN[base]),
  });
}

// Bluebeam names each scale with 16 capital letters; the same viewport keeps the same name.
const nmLetters = (id) => {
  let h = 2166136261;
  return Array.from({ length: 16 }, (_, i) => {
    for (const c of `${id}:${i}`) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
    return String.fromCharCode(65 + ((h >>> 0) % 26));
  }).join('');
};
function viewportDict(ctx, v, unit) {
  const d = { Type: 'Viewport', BBox: v.rect, PMData: pmJson(v) };
  if (!v.pageScale) d.Name = hexText(v.name); // Bluebeam's page scale has no name, a viewport does
  if (v.scale) d.Measure = viewportMeasure(ctx, v.scale, unit);
  d.NM = PDFString.of(/^[A-Z]{16}$/.test(v.nm || '') ? v.nm : nmLetters(v.id || v.name || ''));
  return ctx.obj(d);
}

// Whether a page's scale and viewports say the same in `page` as in `old` (the same page of the file it was made
// from). PlanMark writes them all again in its own way, another app's page scale too, so what the file has is
// written that way here as well, and compared.
export function sameViewports(old, page) {
  const [was, now] = [old, page].map((p) => p.node.lookupMaybe(VP, PDFArray));
  if (!was || !now || was.size() !== now.size()) return false;
  const ours = [], rest = []; // (as in exportPdf: what PlanMark can't read comes first, as it is)
  for (let i = 0; i < was.size(); i++) {
    const d = was.lookupMaybe(i, PDFDict);
    const it = parseViewport(d, 0, () => '', pageUnit(old));
    if (!it) { rest.push({ d, own: true }); continue; }
    if (!it.pageScale && coversPage(it.rect, old)) { it.pageScale = true; it.name = 'Page scale'; }
    ours.push({ d: viewportDict(old.node.context, it, pageUnit(old)), own: d.has(PM) });
  }
  // (the id, letters and color of another app's are made up on opening)
  const text = (d, own) => JSON.stringify(d.entries().map(([k, v]) => {
    if (k === PM) { const { id, nm, color, ...more } = JSON.parse(decode(v)); return [String(k), own ? { id, nm, color, ...more } : more]; }
    return [String(k), !own && k === N('NM') ? '' : v instanceof PDFString || v instanceof PDFHexString ? v.decodeText() : String(v)];
  }).sort(([a], [b]) => (a < b ? -1 : 1)));
  try { return [...rest, ...ours].every(({ d, own }, i) => text(d, own) === text(now.lookup(i, PDFDict), own)); } catch { return false; }
}

// Appearance-stream operators for a primitive list.
function primOps(prims, res, gstates) {
  const ops = [];
  const gsFor = (ca, bm = null, CA = 1) => {
    const key = `GS${Math.round(ca * 100)}${bm ? bm[0] : ''}${CA < 1 ? `S${Math.round(CA * 100)}` : ''}`;
    gstates[key] = { ca, bm, CA };
    return key;
  };
  for (const p of prims) {
    if (p.k === 'path' && ((!p.stroke && !p.fill) || p.hitOnly)) continue; // e.g. a borderless, unfilled text box (or a shape only there to be clicked)
    if (p.k === 'xobj') {
      // Stamp artwork: upright frame at o, w x h, bottom-left origin.
      const x = res.xobjs.get(p.asset);
      if (!x) continue;
      // A stamp PDF with /Rotate is shown turned; turn its artwork the same way.
      const r = x.rot || 0;
      const dw = r % 180 ? x.h : x.w; // size as displayed
      const dh = r % 180 ? x.w : x.h;
      if (!(dw > 0 && dh > 0)) continue; // artwork with no size: nothing to draw (and no Infinity in the file)
      ops.push(pushGraphicsState());
      if ((p.opacity ?? 1) < 1) ops.push(setGraphicsState(gsFor(p.opacity)));
      const turn = r === 90 ? [0, -1, 1, 0, 0, x.w] : r === 180 ? [-1, 0, 0, -1, x.w, x.h] : r === 270 ? [0, 1, -1, 0, x.h, 0] : null;
      ops.push(concatTransformationMatrix(...(p.M || frameMatrix(p.o, p.rot))), concatTransformationMatrix(1, 0, 0, 1, 0, -p.h),
        concatTransformationMatrix(p.w / dw, 0, 0, p.h / dh, 0, 0), ...(turn ? [concatTransformationMatrix(...turn)] : []),
        drawObject(x.name), popGraphicsState());
      continue;
    }
    ops.push(pushGraphicsState());
    if (p.k === 'path') {
      // The fill's opacity and the line's, each its own (a translucent line on a filled shape too).
      const so = p.stroke ? p.strokeOpacity ?? 1 : 1;
      if (p.blend) ops.push(setGraphicsState(gsFor(p.fill ? p.fillOpacity ?? 1 : 1, 'Multiply', so)));
      else if ((p.fill && (p.fillOpacity ?? 1) < 1) || so < 1) ops.push(setGraphicsState(gsFor(p.fill ? p.fillOpacity ?? 1 : 1, null, so)));
      ops.push(setLineJoin(LineJoinStyle.Round), setLineCap(p.cap === 'round' ? LineCapStyle.Round : LineCapStyle.Butt));
      if (p.stroke) ops.push(setLineWidth(p.width || 1), setStrokingRgbColor(...rgb(p.stroke)));
      if (p.dash) ops.push(setDashPattern(p.dash, 0));
      if (p.fill) ops.push(setFillingRgbColor(...rgb(p.fill)));
      for (const [op, ...pts] of p.cmds) {
        if (op === 'M') ops.push(moveTo(...pts[0]));
        else if (op === 'L') ops.push(lineTo(...pts[0]));
        else if (op === 'C') ops.push(appendBezierCurve(...pts[0], ...pts[1], ...pts[2]));
        else if (op === 'Z') ops.push(closePath());
      }
      if (p.fill && p.stroke) {
        // Stroke at full opacity even when the fill is translucent.
        if ((p.fillOpacity ?? 1) < 1) {
          ops.push(fill(), popGraphicsState(), pushGraphicsState(), ...(p.blend || so < 1 ? [setGraphicsState(gsFor(1, p.blend ? 'Multiply' : null, so))] : []), setLineJoin(LineJoinStyle.Round),
            setLineCap(p.cap === 'round' ? LineCapStyle.Round : LineCapStyle.Butt),
            setLineWidth(p.width || 1), setStrokingRgbColor(...rgb(p.stroke)));
          if (p.dash) ops.push(setDashPattern(p.dash, 0));
          for (const [op, ...pts] of p.cmds) {
            if (op === 'M') ops.push(moveTo(...pts[0]));
            else if (op === 'L') ops.push(lineTo(...pts[0]));
            else if (op === 'C') ops.push(appendBezierCurve(...pts[0], ...pts[1], ...pts[2]));
            else if (op === 'Z') ops.push(closePath());
          }
          ops.push(stroke());
        } else ops.push(fillAndStroke());
      } else if (p.fill) ops.push(fill());
      else ops.push(stroke());
    } else if (p.k === 'text') {
      ops.push(concatTransformationMatrix(...p.M));
      if (p.bg?.opacity > 0) {
        if (p.bg.opacity < 1) ops.push(setGraphicsState(gsFor(p.bg.opacity)));
        const [u1, v1, u2, v2] = p.bg.r;
        ops.push(setFillingRgbColor(...rgb(p.bg.color)), rectangle(u1, v1, u2 - u1, v2 - v1), fill());
        if (p.bg.opacity < 1) ops.push(setGraphicsState(gsFor(1)));
      }
      let fk = p.font === 'fallback' ? `PMFb${p.bold ? 'B' : ''}${p.italic ? 'I' : ''}` : faceKeyIn(res, p.font, p.bold, p.italic);
      if (!res.byKey[fk]) fk = faceKeyIn(res, p.font, p.bold, false); // (never a missing font: upright rather than fail)
      if (!res.byKey[fk]) fk = faceKeyIn(res, p.font, false, false);
      if (!res.byKey[fk]) fk = p.bold ? 'HelvB' : 'Helv';
      const f = res.byKey[fk];
      const face = res.faces?.[fk]; // (an installed font: every letter it has, not just Helvetica's)
      if ((p.opacity ?? 1) < 1) ops.push(setGraphicsState(gsFor(p.opacity, null, p.opacity)));
      if (p.outline) ops.push(setStrokingRgbColor(...rgb(p.color)), setLineWidth(p.outline), setLineJoin(LineJoinStyle.Round));
      ops.push(setFillingRgbColor(...rgb(p.color)), beginText(), setFontAndSize(fk, p.fs));
      if (p.outline) ops.push(setTextRenderingMode(TextRenderingMode.Outline));
      // A bold or italic the installed family has no face for, made as on screen (render-svg.js):
      // the letters outlined a little in their own color, slanted by 0.2.
      if (face && p.fakeBold && !p.outline) ops.push(setStrokingRgbColor(...rgb(p.color)), setLineWidth(+(p.fs * 0.03).toFixed(3)), setLineJoin(LineJoinStyle.Round), setTextRenderingMode(TextRenderingMode.FillAndOutline));
      const sk = face && p.fakeItalic ? 0.2 : 0;
      // (an installed font's pieces, and Arimo's for letters it lacks, come split and placed by
      // shapes.js: drawn as they are, "?" already in where neither font has the letter)
      const str = (t) => (face || res.faces?.[fk]?.fallback ? f.encodeText(t) : f.encodeText(sanitizeText(t)));
      for (const l of p.lines) ops.push(setTextMatrix(1, 0, sk, 1, l.u, l.v), showText(str(l.s)));
      ops.push(endText());
    }
    ops.push(popGraphicsState());
  }
  return ops;
}

const flat = (pts) => pts.flat();

// A revision cloud's border effect. Intensity 2 (Bluebeam's own clouds use it): apps that draw the
// cloud themselves (Foxit, for markups it brings in from an FDF file; Bluebeam and Foxit after an edit)
// size the bumps from it, and at 1 they come out much smaller than PlanMark's.
// A measurement's label, in Bluebeam's words: its size and color (/DS). And read back: { size, color }.
const labelStyleOf = (it) => {
  const fs = labelSizeOf(it);
  return PDFString.of(`font: Helvetica ${fs}pt; text-align:center; line-height:${+(fs * 1.15).toFixed(2)}pt; color:${(it.textColor || it.color || '#000000').toUpperCase()}`);
};
function labelStyleIn(d) {
  const ds = text(d, 'DS');
  const size = +(/font(?:-size)?:[^;]*?([\d.]+)\s*pt/i.exec(ds)?.[1]);
  return { size: size >= 1 && size <= 200 ? size : null, color: cssColor(ds) || null };
}
const labelShownIn = (d) => String(d.lookup(N('Cap')) || '') === 'true';
// (each part's length shown on a polylength: Bluebeam shows them on one with a /RiseDrop, along each
// part, or level where /AlignOnSegment is false)
const partLengthsIn = (d) => (d.has(N('RiseDrop')) ? (String(d.lookup(N('AlignOnSegment')) || '') === 'false' ? 'level' : 'along') : '');
const takePartLengths = (it, how) => {
  if (how) it.segLabels = true; else delete it.segLabels;
  if (how === 'level') it.segLevel = true; else delete it.segLevel;
  return it;
};
const cloudyOf = (it) => ({ S: 'C', I: cloudSizeOf(it) });
// The size of a cloud's bumps in the file (its /BE /I), or null where it isn't a cloud.
const cloudSizeIn = (d) => {
  const be = d.lookupMaybe(N('BE'), PDFDict);
  if (String(be?.get(N('S')) || '') !== '/C') return null;
  const i = be.lookupMaybe(N('I'), PDFNumber)?.asNumber();
  return i > 0 ? i : 2;
};
const takeCloudSize = (it, size) => { if (size && size !== 2) it.cloudSize = size; else delete it.cloudSize; };

// Line ends PlanMark draws solid (closed arrow, dot, square). The PDF standard fills them with the
// markup's /IC: without one, apps that redraw the line (Foxit, for markups from an FDF file) draw
// them hollow.
const SOLID_ENDS = new Set(['ClosedArrow', 'RClosedArrow', 'Circle', 'Square', 'Diamond']);
// (A /Circle end is PlanMark's Dot, filled, or its Circle, an open ring: a ring is written with no /IC,
// so apps that redraw it draw it hollow, as the PDF standard has a circle end with no interior color.)
const solidEnds = (fields, it) => {
  if (fields.Subtype !== 'Line' && fields.Subtype !== 'PolyLine') return false;
  const le = fields.LE || [];
  // (a length: filled unless the other app drew its closed marks open, or its only such mark is a ring)
  if (it?.type === 'measure') return !it.endsOpen && measureEnds(it).some((e) => ['arrow', 'rarrow', 'dot', 'square', 'diamond'].includes(e));
  if (it?.endFill === 'none') return false; // (hollow ones)
  if (le.some((e) => SOLID_ENDS.has(e) && e !== 'Circle')) return true;
  if (!le.includes('Circle')) return false;
  const own = [it?.startEnd, it?.endEnd];
  return !(own.includes('circle') && !own.includes('dot'));
};

// A length's end marks (shapes.js measureEnds) as the PDF standard's line endings, and back.
const MEASURE_END_PDF = { tick: 'Butt', slash: 'Slash', arrow: 'ClosedArrow', open: 'OpenArrow', rarrow: 'RClosedArrow', ropen: 'ROpenArrow', dot: 'Circle', circle: 'Circle', square: 'Square', diamond: 'Diamond', none: 'None' };
const MEASURE_END_OF = { Butt: 'tick', Slash: 'slash', ClosedArrow: 'arrow', OpenArrow: 'open', RClosedArrow: 'rarrow', ROpenArrow: 'ropen', Circle: 'dot', Square: 'square', Diamond: 'diamond', None: 'none' };
// A length annotation's two end marks and whether its closed marks are unfilled (no /IC). A /Circle
// with no interior color is the open ring. No /LE (or only part of one): the PDF standard's, no mark
// at that end (leNames), which is what the other app drew; never PlanMark's own default tick.
function measureEndsIn(d) {
  const le = leNames(d);
  const filled = !!nums(d, 'IC')?.length;
  const at = (i) => { const n = String(le[i] || 'None').replace(/^\//, ''); return n === 'Circle' && !filled ? 'circle' : MEASURE_END_OF[n] || 'none'; };
  const pair = [at(0), at(1)];
  return { pair, open: !filled && pair.some((e) => ['arrow', 'rarrow', 'square', 'diamond'].includes(e)) };
}
// Puts them on a length (and takes off what no longer applies).
function takeMeasureEnds(it, d) {
  const e = measureEndsIn(d);
  setMeasureEnds(it, e.pair[0], e.pair[1]);
  if (e.open) it.endsOpen = true; else delete it.endsOpen;
  return true;
}
// Its leader lines (/LL, with /LLE and /LLO) as the length's offset, overshoot and gap.
// One the other app left out is the PDF standard's 0 there (Revu draws its leader lines from the
// points when it writes no /LLO), not PlanMark's own look for a length drawn here (a 2 pt gap, 3 pt
// past the line), and is left out again on saving (it.offBare: 'E' for /LLE, 'O' for /LLO). A 0 the
// other app wrote is kept as a 0. which: the entries to take (0 /LL, 1 /LLE, 2 /LLO); all when the
// markup comes from the other app, only those changed there for one PlanMark saved.
const sigNum = (d, k) => { const v = d.lookupMaybe(N(k), PDFNumber)?.asNumber(); return Number.isFinite(v) ? v : null; };
function takeMeasureOffset(it, d, which = [0, 1, 2]) {
  if (which.includes(0)) { const ll = sigNum(d, 'LL'); if (ll) it.off = ll; else delete it.off; }
  for (const [i, k, key, flag] of [[1, 'LLE', 'offExt', 'E'], [2, 'LLO', 'offGap', 'O']]) {
    if (!which.includes(i)) continue;
    const v = sigNum(d, k);
    const bare = String(it.offBare || '').replace(flag, '');
    if (v != null && v >= 0) { it[key] = v; it.offBare = bare; } else { it[key] = 0; it.offBare = bare + flag; }
    if (!it.offBare) delete it.offBare;
  }
}
// PlanMark line ends -> standard PDF line-ending names (so other apps show the same ends).
const pdfEnd = (e) => ({ closed: 'ClosedArrow', open: 'OpenArrow', rclosed: 'RClosedArrow', ropen: 'ROpenArrow', dot: 'Circle', circle: 'Circle', tick: 'Slash', butt: 'Butt', square: 'Square', diamond: 'Diamond' }[e] || 'None');
// PlanMark's Dot and Circle are both the PDF's /Circle, told apart by the fill (/IC), which the PDF
// standard has one of for both ends of a line, and which on a text box apps take as its background.
// So which one each end is goes in /PMEnds too (PlanMark's own names, one per /LE end), for PlanMark
// to read back where /IC can't say (see endFromPdf). Other apps that redraw the markup follow /IC:
// a line with a ring at one end and a solid arrowhead (dot, square) at the other keeps /IC for the
// solid end, so they draw the ring filled; a callout's Dot is drawn as their open ring. PlanMark's
// own drawing (the appearance) shows both right.
const ownEnds = (ends) => (ends.some((e) => e === 'circle' || e === 'dot') ? { PMEnds: ends.map((e) => e || 'none') } : {});

// Bold, italic and underline for other apps: the default style string (/DS) and rich text (/RC),
// which is where they look for them (the appearance already draws them).
// The words typed on a dimension, as Bluebeam keeps a label's: drawn again there, they stay.
const typedWords = (it) => {
  const esc = (t) => t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  return hexText(`<?xml version="1.0"?><body xmlns:xfa="http://www.xfa.org/schema/xfa-data/1.0/" xfa:contentType="text/html" xfa:APIVersion="BluebeamPDFRevu:2018" xfa:spec="2.0.2" style="font:Helvetica ${labelSizeOf(it)}pt; text-align:center; color:${it.textColor || it.color}" xmlns="http://www.w3.org/1999/xhtml">${it.text.split('\n').map((t) => `<p style="margin-top:0pt; margin-bottom:0pt">${esc(t)}</p>`).join('')}</body>`);
};
const revuMargin = (it) => Math.round(Math.max(0, padOf(it) - 1 - (it.bareBox ? 0 : borderOf(it).W || 0) / 2) * 100) / 100; // (bareBox: a Cloud Callout's note, its border off)
function richText(it) {
  // Its font by the name other apps know it by (Bluebeam and Foxit redraw the box in it).
  const fam = cssFontOf(textFont(it));
  const hex = (c) => `#${(c || '#000000').replace('#', '').toUpperCase()}`;
  // Its margin and line spacing too: Bluebeam lays the text out from these when it redraws the box
  // (drawing it a point inside the margin), so the words wrap where PlanMark wraps them.
  // (from the inside of its border, where Bluebeam measures the margin)
  const fit = `margin:${revuMargin(it)}pt; line-height:${Math.round(it.fontSize * lineHeightOf(it) * 100) / 100}pt`;
  // Words in the middle or at the bottom: Bluebeam goes by the default style (/DS). Foxit moves the
  // whole box down the page when it finds middle or bottom there, unless the paragraphs say otherwise,
  // so each says top: Foxit then leaves the box and draws the words at its top. Bluebeam doesn't look at
  // the paragraphs for this (it does look at the rich text's body, when there's one paragraph).
  const valign = it.vAlign === 'middle' || it.vAlign === 'bottom' ? `text-valign:${it.vAlign}; ` : '';
  const css = [`font-size:${it.fontSize}pt`, `text-align:${it.textAlign || 'left'}`, `color:${hex(it.textColor || it.color)}`, ...fit.split('; '),
    `font-weight:${it.bold ? 'bold' : 'normal'}`, `font-style:${it.italic ? 'italic' : 'normal'}`, `font-family:${fam}`,
    `text-decoration:${it.underline ? 'underline' : 'none'}`].join(';');
  const esc = (t) => t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  // A paragraph per line; a span per piece, with its own style where it differs from the box.
  const lines = [[]];
  for (const r of textRuns(it)) {
    r.t.split('\n').forEach((t, k) => { if (k) lines.push([]); if (t) lines[lines.length - 1].push({ ...r, t }); });
  }
  const spanCss = (r) => [r.b !== !!it.bold ? `font-weight:${r.b ? 'bold' : 'normal'}` : '', r.i !== !!it.italic ? `font-style:${r.i ? 'italic' : 'normal'}` : '',
    r.u !== !!it.underline ? `text-decoration:${r.u ? 'underline' : 'none'}` : '', r.c ? `color:${hex(r.c)}` : ''].filter(Boolean).join(';');
  // (each line but the last ends in a carriage return, &#13;, as Foxit writes its own: without one,
  // Foxit runs the lines together when the text is edited there)
  const paras = lines.map((ps, i) => {
    const cr = i < lines.length - 1 ? '&#13;' : '';
    const spans = ps.map((r, k) => { const c = spanCss(r); return `<span${c ? ` style="${c}"` : ''}>${esc(r.t)}${k === ps.length - 1 ? cr : ''}</span>`; }).join('');
    return `<p dir="ltr"${valign ? ' style="text-valign:top"' : ''}>${ps.length ? spans : cr ? `<span>${cr}</span>` : '<br/>'}</p>`;
  }).join('');
  // (APIVersion: Bluebeam drops the margin of a box whose rich text says another app wrote it)
  return {
    DS: hexText(`font: ${it.bold ? 'bold ' : ''}${it.italic ? 'italic ' : ''}${it.fontSize}pt ${fam}; text-align:${it.textAlign || 'left'}; ${valign}${fit}; color:${hex(it.textColor || it.color)}${it.underline ? '; text-decoration:underline' : ''}`),
    RC: hexText(`<?xml version="1.0"?><body xmlns="http://www.w3.org/1999/xhtml" xmlns:xfa="http://www.xfa.org/schema/xfa-data/1.0/" xfa:APIVersion="BluebeamPDFRevu:2018" xfa:spec="2.0.2" style="${css}">${paras}</body>`),
  };
}

// A callout's /CL: its leader from the tip to the box, as two or three points (all the PDF standard
// allows). A leader into a shaped box has one more corner, on the straight run from the box's edge in
// to the shape: that corner is left out, which leaves the line as drawn.
// w: the box's border, /CL ending at its outer edge, as Bluebeam's does (rect, drawn along the middle
// of it, is half of that inside).
function calloutLine(L, rect = null, w = 0) {
  const pts = [L.tip, ...[...(L.whole || L.path)].reverse()];
  if (rect && w > 0 && pts.length > 1) {
    const [x, y] = pts[pts.length - 1];
    const [px, py] = pts[pts.length - 2];
    const side = [[x - rect[0], px - x, -1], [rect[2] - x, px - x, 1], [y - rect[1], py - y, -1], [rect[3] - y, py - y, 1]].findIndex(([off, go, s]) => Math.abs(off) < 1e-6 && go * s > w / 2);
    if (side >= 0) { const go = side < 2 ? px - x : py - y; const t = w / 2 / Math.abs(go); pts[pts.length - 1] = [x + (px - x) * t, y + (py - y) * t]; }
  }
  return (pts.length > 3 ? [pts[0], pts[1], pts[pts.length - 1]] : pts).flat();
}

// A count marker's outline (a circle of 24 points), as Bluebeam's own count items give it in /Vertices.
const countMarker = (it, i) => {
  const [cx, cy] = it.pts[i] || [0, 0];
  if (it.marker?.length > 2) { const k = markerScale(it); return it.marker.map(([dx, dy]) => [cx + dx * k, cy + dy * k]).flat().map((v) => Math.round(v * 1000) / 1000); }
  const r = it.size || 5;
  return Array.from({ length: 24 }, (_, k) => [cx + r * Math.cos((k / 24) * 2 * Math.PI), cy + r * Math.sin((k / 24) * 2 * Math.PI)]).flat().map((v) => Math.round(v * 1000) / 1000);
};
// A count's text as Bluebeam writes it: its name, then the total ("Light fixture\r12"), or just the total.
// A measurement's /Vertices: its points, with curved sides as many points along the arc (as RedColumn
// writes them), so apps that only know straight sides (Bluebeam, Foxit) still measure along the curve.
const savedVertices = (it) => (Array.isArray(it.bend) && it.bend.some(Boolean) ? bentPoints(it.pts, it.bend, ['area', 'volume', 'polygon'].includes(it.type), FINE_ARC * 4) : it.pts);
// An arc as Bluebeam's Arc tool keeps one: { rect, a1, a2, angle }, the box of its whole ellipse and where
// it starts and ends on it (see arcFromBluebeam). Null for anything else, and for an arc with an arrow or
// another end (saved as a polyline along the curve, which every app draws with its ends), or for one so
// nearly straight that its circle is bigger than a PDF page can be (14,400 points).
function arcOf(it) {
  const ends = [it.startEnd || 'none', it.endEnd || (it.type === 'arrow' ? 'closed' : 'none')];
  if (ends.some((e) => e !== 'none')) return null;
  const r5 = (n) => Math.round(n * 1e5) / 1e5; // (within a hundredth of a point on the largest circle)
  const turn = (a) => { const x = r5(((a % 360) + 360) % 360); return x === 360 ? 0 : x; };
  if ((it.type === 'line' || it.type === 'arrow') && it.pts?.length === 2 && it.bend?.[0]) {
    const a = bendArc(it.pts[0], it.pts[1], it.bend[0]);
    if (!a || a.R > 7000) return null;
    const from = turn(((a.sweep > 0 ? a.a0 : a.a0 + a.sweep) * 180) / Math.PI);
    return { rect: [a.c[0] - a.R, a.c[1] - a.R, a.c[0] + a.R, a.c[1] + a.R], a1: from, a2: turn(from + (Math.abs(a.sweep) * 180) / Math.PI) || 360, angle: 0 };
  }
  // (an arc of an ellipse, from Bluebeam: while its points are still that arc's, wherever it's moved to)
  if (it.type === 'polyline' && it.arc?.rect?.length === 4 && !it.arc.angle && !hasBends(it)) {
    const mv = sameShift(arcPoints(it.arc), it.pts);
    if (mv) return { ...it.arc, a1: turn(it.arc.a1), a2: turn(it.arc.a2) || 360, rect: it.arc.rect.map((v, i) => v + mv[i % 2]) };
  }
  return null;
}
const arcFields = (it) => { const a = arcOf(it); return a && { Subtype: 'Circle', IT: 'CircleArc', Angle1: a.a1, Angle2: a.a2, C: rgb(it.color) }; };
// An area drawn with Bluebeam's Sketch to Scale stays that tool's (its rectangle while it's still one).
const isRectangle = (p) => p?.length === 4 && [[0, 2], [1, 3]].map(([i, j]) => p[i].map((v, k) => (v + p[j][k]) / 2)).every((m, _, a) => Math.hypot(m[0] - a[0][0], m[1] - a[0][1]) < 0.02)
  && Math.abs(Math.hypot(p[0][0] - p[2][0], p[0][1] - p[2][1]) - Math.hypot(p[1][0] - p[3][0], p[1][1] - p[3][1])) < 0.02;
const sketchName = (it) => (!it.sketch ? null : it.sketch === 'rect' && isRectangle(it.pts) && !hasBends(it) ? 'RectangleSketchToScale' : 'PolygonSketchToScale');
// Cut-outs as Bluebeam keeps them, so it takes them off the area too: one list of points per hole.
const cutoutsOf = (it) => {
  const h = (it.cutouts || []).filter((c) => c.length >= 3);
  return h.length ? { Cutouts: h.map((c) => flat(c)) } : {};
};
// (Bluebeam's own generic subject isn't a name: its unnamed counts say just the total)
const countName = (it) => it.name || (/^count( measurement)?$/i.test(String(it.subject || '').trim()) ? '' : it.subject);
const countContents = (it) => (countName(it) ? `${countName(it)}\r${it.pts.length}` : String(it.pts.length));

// The third point of a Bluebeam radius: where its circle ends, going round counter-clockwise from the
// first. As it was there (arcTo, degrees round), else a tenth of a degree short of all the way: at the very same
// point Bluebeam draws no circle at all.
function radiusArcEnd(it) {
  const [[cx, cy], [x, y]] = it.pts;
  const t = ((it.arcTo > 0 && it.arcTo < 360 ? it.arcTo : 359.9) * Math.PI) / 180;
  return [cx + (x - cx) * Math.cos(t) - (y - cy) * Math.sin(t), cy + (x - cx) * Math.sin(t) + (y - cy) * Math.cos(t)];
}
// (from a Bluebeam radius's three points; nothing when the third says nothing: { arcTo } or {})
function radiusArcTo(v) {
  if (!(v?.length >= 6)) return {};
  const at = (i) => Math.atan2(v[i + 1] - v[3], v[i] - v[2]);
  if (Math.hypot(v[4] - v[2], v[5] - v[3]) < 0.01) return {};
  const t = ((((at(4) - at(0)) * 180) / Math.PI) % 360 + 360) % 360;
  return t > 0.05 && t < 359.95 ? { arcTo: Math.round(t * 1000) / 1000 } : {};
}

function annotFields(it, info, items = [], rot = 0) {
  const col = rgb(it.color);
  const ic = it.fill ? { IC: rgb(it.fill) } : {};
  const le = (a, b) => ({ LE: [a, b] });
  switch (it.type) {
    case 'callout':
    case 'text': {
      // Its colors where Bluebeam keeps them (and redraws the box from): the border's in /DA (rg), the
      // background's in /C (empty: none), the text's in /DS and /RC (richText). With no border, /DA
      // carries the text's color, as apps that only read /DA expect.
      // (A box with its border off but a leader keeps the line's color there: Bluebeam's one Color is
      // the box's and the leader's, so a redraw there keeps the leader right.)
      const border = it.lineStyle !== 'none' && (it.width || 0) > 0 && !lineless(it);
      const d = {
        // (lines apart with a carriage return, as Bluebeam and Acrobat write them: Foxit runs \n lines together)
        Subtype: 'FreeText', Contents: hexText(String(it.text ?? '').replace(/\r?\n/g, '\r')),
        DA: PDFString.of(`${rgb(border ? it.color : it.textColor || it.color).join(' ')} rg /${daFontOf(textFont(it))} ${it.fontSize} Tf`),
        C: it.fill && (it.fillOpacity ?? 1) > 0 ? rgb(it.fill) : [],
      };
      if (it.textAlign === 'center' || it.textAlign === 'right') d.Q = it.textAlign === 'center' ? 1 : 2; // other apps' text alignment
      Object.assign(d, richText(it)); // (its look, margin and spacing, for apps that redraw it)
      const first = lineless(it) ? null : it.leaders?.[0]; // (a borderless box's leaders are arrows of their own)
      if (BLUEBEAM_SHAPES[it.boxShape] && !it.typewriter) d.Shape = BLUEBEAM_SHAPES[it.boxShape];
      if (it.typewriter && !first) d.IT = 'FreeTextTypewriter'; // other apps' typewriter text (as Bluebeam and Acrobat spell it)
      if (first) {
        // The first leader as drawn (textBoxLeaderLines, as the extra leaders are saved): /CL runs
        // from the tip to where it meets the box, /LE is the end drawn at the tip.
        const L = it.firstLeader || textBoxLeaderLines(it, rot)[0];
        const boxLine = border && !it.bareBox ? it.width : 0; // (a Cloud Callout's note without a border: bareBox)
        Object.assign(d, { IT: 'FreeTextCallout', CL: calloutLine(L, it.rect, boxLine), LE: pdfEnd(L.end), ...ownEnds([L.end]),
          ...(SOLID_ENDS.has(pdfEnd(L.end)) ? { LEIC: it.endFill === 'none' || L.end === 'circle' ? [] : rgb(it.endFill || it.color) } : {}) }); // (what Bluebeam fills its end with; left out, it takes the box's fill)
        // More than one leader: as Bluebeam keeps its own multi-leader callouts, every leader's line
        // (tip, bend, box) in /BsiCLAux and the extra tips in /CLEx, on the one callout.
        const more = extraLeaders(it, rot);
        if (more.length) Object.assign(d, { CLEx: more.flatMap((m) => m.tip), BsiCLAux: [L, ...more].map((m) => calloutLine(m, it.rect, boxLine)) });
      }
      return d;
    }
    case 'line':
    case 'arrow':
      // (curved: as Bluebeam's own arc, or with ends as a polyline along the curve. As a /Line, whose
      // two points say nothing of a curve, Bluebeam straightened it once it was edited there.)
      if (hasBends(it)) return arcFields(it) || { Subtype: 'PolyLine', Vertices: flat(savedVertices(it)), C: col, ...le(pdfEnd(it.startEnd || 'none'), pdfEnd(it.endEnd || (it.type === 'arrow' ? 'closed' : 'none'))), ...ownEnds([it.startEnd || 'none', it.endEnd || (it.type === 'arrow' ? 'closed' : 'none')]) };
      // (an arrow as Bluebeam's Arrow tool saves one: a line marked /IT /LineArrow)
      return { Subtype: 'Line', ...(it.type === 'arrow' ? { IT: 'LineArrow' } : {}), L: flat(it.pts), C: col, ...le(pdfEnd(it.startEnd || 'none'), pdfEnd(it.endEnd || (it.type === 'arrow' ? 'closed' : 'none'))), ...ownEnds([it.startEnd || 'none', it.endEnd || (it.type === 'arrow' ? 'closed' : 'none')]) };
    case 'measure': { // its end marks, and its offset as the line's leader lines (as a dimension's)
      // (each end's own mark; the leader lines' overshoot and gap, /LLE and /LLO, as the other app had
      // them, else PlanMark's own 3 points past the line)
      const [e0, e1] = measureEnds(it).map((e) => MEASURE_END_PDF[e] || 'Butt');
      const bare = (f, v) => String(it.offBare || '').includes(f) && !v; // (left out by the other app, and still its 0: left out again)
      const ll = !it.off && it.offExt > 0 ? { LLE: +it.offExt } : it.off ? { LL: +it.off, ...(bare('E', it.offExt) ? {} : { LLE: Number.isFinite(it.offExt) && it.offExt >= 0 ? +it.offExt : 3 }), ...(Number.isFinite(it.offGap) && it.offGap >= 0 && !bare('O', it.offGap) ? { LLO: +it.offGap } : {}) } : {};
      return { Subtype: 'Line', IT: 'LineDimension', L: flat(it.pts), C: col, ...le(e0, e1), ...ll, Contents: hexText(info.label) };
    }
    case 'grade': return { Subtype: 'Line', L: flat(it.pts), C: col, ...le('None', 'None'), Contents: hexText([info.label, info.detail, ...(info.ends || []).map((e) => e.text)].filter(Boolean).join(', ')) };
    case 'polyline': if (it.freehand) return { Subtype: 'Ink', InkList: [flat(it.pts)], C: col };
      return arcFields(it) || { Subtype: 'PolyLine', Vertices: flat(savedVertices(it)), C: col, ...le(pdfEnd(it.startEnd || 'none'), pdfEnd(it.endEnd || 'none')), ...ownEnds([it.startEnd || 'none', it.endEnd || 'none']) };
    // Measurements as Bluebeam's own tools write them (and RedColumn copies), so Bluebeam measures
    // them again the same way: their kind in /IT, curved sides as points along the arc, cut-outs in
    // /Cutouts, a radius as Bluebeam's three points (on the circle, the centre, the arc's end).
    case 'angle': return { Subtype: 'PolyLine', IT: 'PolyLineAngle', Vertices: flat(it.pts), C: col, Cap: !it.hideLabel, DS: labelStyleOf(it), Contents: hexText(info.label) };
    case 'polylength': return { Subtype: 'PolyLine', IT: 'PolyLineDimension', Vertices: flat(savedVertices(it)), C: col, Contents: hexText(info.label) };
    case 'radius': return it.asDiameter
      ? { Subtype: 'Circle', IT: 'CircleDimension', ...(it.around ? { MeasurementTypes: 130 } : {}), C: col, Contents: hexText(info.label) }
      : { Subtype: 'Polygon', IT: 'PolygonRadius', Vertices: flat([it.pts[1], it.pts[0], radiusArcEnd(it)]), C: col, Contents: hexText(info.label) };
    case 'volume': return { Subtype: 'Polygon', IT: 'PolygonVolume', ...(it.shows === 'depth' ? { MeasurementTypes: 136 } : {}), Vertices: flat(savedVertices(it)), ...cutoutsOf(it), C: col, ...ic, Contents: hexText(info.label) };
    case 'area': return { Subtype: 'Polygon', IT: sketchName(it) || 'PolygonDimension', Vertices: flat(savedVertices(it)), ...cutoutsOf(it), C: col, ...ic, Contents: hexText(info.label) };
    case 'cloud': return { Subtype: 'Polygon', IT: 'PolygonCloud', Vertices: flat(it.pts), C: col, ...ic, BE: cloudyOf(it) }; // (/IT as Bluebeam's Cloud tool writes it)
    case 'polygon': return { Subtype: 'Polygon', Vertices: flat(savedVertices(it)), C: col, ...ic };
    case 'cloudplus': {
      // With its note: saved as a callout (text box and leader to the first cloud), the clouds as
      // their own markups grouped with it (cloudParts), the way Bluebeam keeps a cloud and its callout.
      const L = it.rect && it.pts?.length > 2 ? textBoxLeaders(it).find((l) => l.id === 'cloud') : null;
      if (L) {
        const f = annotFields({ ...it, type: 'callout', noBox: false, bareBox: it.noBox, leaders: [{ tip: L.tip, knee: L.bend }], firstLeader: textBoxLeaderLines(it, rot)[0] }, info, items, rot);
        const more = extraLeaders(it, rot); // (its other clouds' leaders, and its own leaders)
        if (more.length) Object.assign(f, { CLEx: more.flatMap((m) => m.tip), BsiCLAux: [f.CL, ...more.map((m) => calloutLine(m, it.rect, it.noBox ? 0 : it.width))] });
        return { ...f, ITEx: 'PolyText' }; // (Bluebeam's Cloud+ text)
      }
      return { Subtype: 'Polygon', Vertices: flat(it.pts), C: col, BE: cloudyOf(it), Contents: hexText(it.text || '') };
    }
    case 'rect': return { Subtype: 'Square', C: col, ...ic };
    case 'ellipse': return { Subtype: 'Circle', C: col, ...ic };
    // A count as Bluebeam writes its own: one Polygon /IT /PolygonCount per marker, drawn as the
    // marker's outline, each saying the total; the others are grouped under this first one (countParts).
    case 'count': return { Subtype: 'Polygon', IT: 'PolygonCount', Vertices: countMarker(it, 0), C: col, IC: col, CountStyle: it.countStyle || 'Circle', MeasurementTypes: 128, NumCounts: it.pts.length, Contents: hexText(countContents(it)) };
    case 'highlight': // QuadPoints per quad: top-left, top-right, bottom-left, bottom-right
      return { Subtype: 'Highlight', C: col, Contents: hexText(it.text || ''), QuadPoints: (it.quads || []).flatMap(([bl, br, tr, tl]) => [...tl, ...tr, ...bl, ...br]) };
    case 'underline': case 'strikeout': case 'replace': { // QuadPoints: top-left, top-right, bottom-left, bottom-right
      const qp = (it.quads || []).flatMap(([bl, br, tr, tl]) => [...tl, ...tr, ...bl, ...br]);
      if (it.type === 'underline') return { ...(it.squiggly ? { Subtype: 'Squiggly', IT: 'Underline' } : { Subtype: 'Underline' }), C: col, Contents: hexText(it.text || ''), QuadPoints: qp };
      if (it.type === 'strikeout') return { Subtype: 'StrikeOut', C: col, Contents: hexText(it.text || ''), QuadPoints: qp };
      // Replace text: a struck-out passage carrying the new wording (Acrobat's and Bluebeam's
      // "replace text" comment), so other viewers show the replacement in its pop-up note.
      return { Subtype: 'StrikeOut', IT: 'StrikeOutTextEdit', C: col, Contents: hexText(it.replacement || ''), QuadPoints: qp };
    }
    case 'redact':
      return { Subtype: 'Redact', IC: col, C: [0.88, 0.19, 0.19], QuadPoints: (it.quads || []).flatMap(([bl, br, tr, tl]) => [...tl, ...tr, ...bl, ...br]), Contents: hexText(it.text || '') };
    case 'legend': { // other viewers show the table as drawn; the note lists it as text
      const rows = legendRows(it, items);
      const tot = legendTotals(it, rows);
      return { Subtype: 'Stamp', Name: 'PMLegend', C: col, Contents: hexText([...rows, ...(tot ? [tot] : [])].map((r) => `${r.desc}: ${r.count}${r.qtyText ? ` (${r.qtyText})` : ''}`).join('\n')) };
    }
    // A sticky note: what Acrobat and Bluebeam call a Note (a Text annotation), so they show it too.
    case 'note': return { Subtype: 'Text', Name: it.icon || 'Comment', C: col, Open: false, Contents: hexText(it.text || '') };
    // A flag: drawn by its own appearance, so other apps show it; its note is the pop-up text.
    case 'flag': return { Subtype: 'Stamp', Name: 'PMFlag', C: col, Contents: hexText(it.text || 'Flag') };
    case 'symbol': return { Subtype: 'Stamp', Name: 'PMSymbol', C: it.color || !it.parts ? col : rgb(it.parts.find((p) => p.color)?.color), Contents: hexText(it.subject || 'Symbol') };
    case 'tsym': return { Subtype: 'Stamp', Name: 'PMTrueScale', C: col, Contents: hexText(it.subject || subjectOf(it)) };
    case 'dim': { // a PDF dimension line: the measured points, and leader lines out to where it's drawn
      const [A, B] = it.pts;
      const g = dimGeom(A, B, it.pts[2] || B);
      return { Subtype: 'Line', IT: 'LineDimension', L: [...A, ...B], LL: g.d, LLE: it.offExt ?? 4, LE: ['ClosedArrow', 'ClosedArrow'], Cap: true, C: col, Contents: hexText(it.text || info?.label || ''),
        ...(it.text ? { DS: labelStyleOf(it), RC: typedWords(it) } : {}) };
    }
    // A signature from My Signatures: a Signature stamp, its comment saying who signed and when,
    // so other apps (Bluebeam, Acrobat, RedColumn) show it as one.
    case 'stamp': if (it.sig) return { Subtype: 'Stamp', Name: 'Signature', C: col, Contents: hexText(signedText(it.sig)) };
      return { Subtype: 'Stamp', Name: 'PMStamp', C: it.kind === 'form' ? rgb(formColor(it)) : col, Contents: hexText((it.kind === 'form' ? formSummary(it) : [it.text, it.sub].filter(Boolean).join(' — ')) || it.name || 'Stamp') };
    default: return null;
  }
}

// The markup drawn as a form XObject in page coordinates (identity matrix), plus its bounds.
// oc: the markup's layer, if it has one: its drawing is marked as on that layer too (/OC /PMOC BDC …
// EMC), the way page content is, for viewers that only hide layered content that's marked so.
// (exportShown: the document being saved's own idea of which markups show, by its layers)
const exportShown = new WeakMap(); // context → (it) => shown
// A count's page label goes on its first marker that shows, by this document's own layers (saving
// or flattening a PDF that isn't the one in front included).
// layers given: the app's for this document; a layer they don't list, as the PDF has it by default
// (/OCProperties /D: /BaseState, then /ON and /OFF).
function fileHiddenLayers(doc) {
  const out = new Set();
  try {
    const props = doc.catalog.lookupMaybe(PDFName.of('OCProperties'), PDFDict);
    const d = props?.lookupMaybe(PDFName.of('D'), PDFDict);
    if (!d) return out;
    const names = (arr) => { const r = []; for (let i = 0; i < (arr?.size() || 0); i++) { const g = arr.lookupMaybe(i, PDFDict); const nm = g && decode(g.get(PDFName.of('Name'))); if (nm) r.push(nm); } return r; };
    if (String(d.get(PDFName.of('BaseState')) || '/ON') === '/OFF') {
      const on = new Set(names(d.lookupMaybe(PDFName.of('ON'), PDFArray)));
      for (const nm of names(props.lookupMaybe(PDFName.of('OCGs'), PDFArray))) if (!on.has(nm)) out.add(nm);
    } else for (const nm of names(d.lookupMaybe(PDFName.of('OFF'), PDFArray))) out.add(nm);
  } catch { /* a damaged layer list: every layer taken as shown */ }
  return out;
}
function setExportShown(ctx, layers, doc, { rename = [], leaveOut = null } = {}) {
  const given = new Map((layers || []).map((l) => [l.name, l.visible !== false]));
  const inFile = fileHiddenLayers(doc);
  const own = ownLayerShows(doc, { layers, rename, leaveOut });
  const hiddenLayer = (nm) => (given.has(nm) ? !given.get(nm) : inFile.has(nm));
  exportShown.set(ctx, (it) => !it.hidden && (own(it) ?? !(it.layer && hiddenLayer(it.layer))));
}
// Review stamps are mostly their letters' outlines (about 27 KB each), and a set stamped page after
// page repeats the same stamp. So a review stamp's drawing is made once, in the stamp's own
// coordinates, as a form XObject every identical stamp shares (the key is the drawing itself, so a
// stamp changed in any way, its action, a field, a color, gets its own); each stamp's appearance
// only places it (q cm /PMFn Do Q) and keeps its own layer. Editing one stamp never changes another:
// PlanMark redraws its stamps on every save, and an app that redraws a stamp replaces its /AP.
const MAT_ID = [1, 0, 0, 1, 0, 0];
const mulMat = (a, b) => [a[0] * b[0] + a[2] * b[1], a[1] * b[0] + a[3] * b[1], a[0] * b[2] + a[2] * b[3], a[1] * b[2] + a[3] * b[3], a[0] * b[4] + a[2] * b[5] + a[4], a[1] * b[4] + a[3] * b[5] + a[5]];
function sharedStampAppearance(ctx, res, it, rot, oc) {
  // (a highlighter-blended or unsure stamp is drawn as before: its dash and blend follow its scale)
  if (it.type !== 'stamp' || it.kind !== 'form' || it.blend || it.unsure) return null;
  const { M, w, h } = stampFrame(it, rot);
  const L = formLayout(it);
  if (!(L.W > 0 && L.H > 0 && w > 0 && h > 0)) return null;
  const k = Math.min(w / L.W, h / L.H) || 1;
  // Where the layout's own coordinates go on the page (as formStampPrims places them).
  const place = mulMat(M, [k, 0, 0, k, (w - L.W * k) / 2, -(h - L.H * k) / 2]);
  if (!place.every(Number.isFinite)) return null;
  const local = formStampPrims(it, MAT_ID, L.W, L.H);
  const gstates = {};
  const ops = primOps(local, res, gstates);
  const pts = primPoints(local);
  if (!pts.length) return null;
  const key = `${ops.map(String).join('\n')}|${JSON.stringify(gstates)}`;
  res.shared ??= new Map();
  let x = res.shared.get(key);
  if (!x) {
    const ExtGState = Object.fromEntries(Object.entries(gstates).map(([n, g]) => [n, { Type: 'ExtGState', ca: g.ca, CA: g.CA ?? 1, ...(g.bm ? { BM: g.bm } : {}) }]));
    const ref = ctx.register(ctx.formXObject(ops, {
      BBox: expand(bbox(pts), 2 / k),
      Resources: {
        Font: Object.fromEntries(Object.entries(res.byKey).map(([n, f]) => [n, f.ref])),
        ...(Object.keys(ExtGState).length ? { ExtGState } : {}),
      },
    }));
    x = { ref, name: `PMF${res.shared.size}` };
    res.shared.set(key, x);
  }
  const r6 = (n) => Math.round(n * 1e6) / 1e6; // (0.9999999999999992 is 1)
  let apOps = [pushGraphicsState(), concatTransformationMatrix(...place.map(r6)), drawObject(x.name), popGraphicsState()];
  if (oc) apOps = [PDFOperator.of(PDFOperatorNames.BeginMarkedContentSequence, [PDFName.of('OC'), PDFName.of('PMOC')]), ...apOps, PDFOperator.of(PDFOperatorNames.EndMarkedContent)];
  // The box on the page: each point of a line with all four corners of its width around it, since
  // turned, the two corners primPoints keeps (fine for an upright box) no longer reach the edge.
  const corners = local.flatMap((p) => {
    if (p.k !== 'path') return primPoints([p]);
    const r = (p.width || 0) / 2;
    return p.cmds.flatMap((c) => c.slice(1)).flatMap(([u, v]) => [[u - r, v - r], [u + r, v - r], [u + r, v + r], [u - r, v + r]]);
  });
  const onPage = corners.map((q) => applyM(place, q));
  if (it.rect) onPage.push([it.rect[0], it.rect[1]], [it.rect[2], it.rect[3]]);
  const R = expand(bbox(onPage), 2);
  const ap = ctx.register(ctx.formXObject(apOps, {
    BBox: R,
    Resources: { XObject: { [x.name]: x.ref }, ...(oc ? { Properties: { PMOC: oc } } : {}) },
  }));
  return { ap, R };
}


// ---------- line styles, as Bluebeam keeps them ----------
//
// A border's dash (/BS /S /D, /D the exact pattern PlanMark draws), and a line type with letters or
// symbols as Bluebeam's own custom line style: /LineStyle [scaleWithWidth, [offset, piece, …], …] with
// /LineStyleName. A piece is a dash (a positive length), a gap (a negative one), letters
// ([text, font, size, bold, italic, upright]) or a small drawing ([left, right, scale, fill, type, x, y, …],
// type 0 starts a path, 1 draws a line to, 2 is one of a curve's three points; x along the line, y to
// its right, as a line's offset is: PlanMark's own are to its left). Bluebeam draws those itself once the markup is edited there, so it stays the same line.
// A text box with its border off (Box border unticked; not a Cloud Callout's note, which Bluebeam
// only takes as Cloud+ as one callout): its text box is saved with no line (/BS /W 0), so an app that
// redraws it draws no border, and each of its leaders is an arrow of its own grouped with it
// (arrowParts), as Bluebeam's own users make one: no app keeps a callout's box borderless otherwise.
const lineless = (it) => !!it.noBox && isTextBox(it) && it.type !== 'cloudplus';
const hasArrowParts = (it) => lineless(it) && !!it.rect && it.leaders?.length > 0;
function borderOf(it) {
  if (it.type === 'count') return { W: 0, S: 'S' }; // (a filled marker with no line, as Bluebeam's own)
  const dash = borderDash(it);
  // (a Cloud Callout's note with its border off too, as Bluebeam's own is: its clouds have the line's width)
  const none = it.lineStyle === 'none' || lineless(it) || (it.noBox && hasCloudParts(it));
  return { W: none ? 0 : it.width || 0, ...(dash ? { S: 'D', D: dash } : {}) };
}
const LT_PAD_PDF = 2; // (shapes.js: the space either side of a line type's letters)
function bluebeamLineStyle(it) {
  const pat = linePatternOf(it);
  if (!pat?.els?.length) return null;
  if (Array.isArray(pat.bb)) { // Bluebeam's own: as it was, at the size PlanMark draws it
    // (a spec that grows with the line's width was read at one width (bbK); drawn now at its scale,
    // whatever the width: so for Bluebeam the spec at this width, which draws the same)
    const kNow = pat.bb[0] === false ? 1 : Math.max(it.width || 1, 0.25);
    const kWas = pat.bb[0] === false ? 1 : Number.isFinite(pat.bbK) ? pat.bbK : kNow; // (older files: as it was)
    const f = ((it.lineScale || 1) * kWas) / kNow;
    return { spec: Math.abs(f - 1) < 1e-9 ? pat.bb : scaleSpec(pat.bb, f), name: pat.name || 'Line style' };
  }
  const sc = it.lineScale || 1;
  const r3 = (n) => Math.round(n * 1000) / 1000;
  // Every line side by side, each [offset, pieces…].
  const lines = patternLines(pat).map((l) => { const parts = specParts(l.els, sc, r3); return parts.length ? [r3(-l.offset * sc) || 0, ...parts] : null; }).filter(Boolean);
  return lines.length ? { spec: [false, ...lines], name: pat.name || 'Line style' } : null;
}
// A /LineStyle spec f times the size: its offsets, dashes and gaps, letters' size and drawings' scale.
function scaleSpec(spec, f) {
  const r = (n) => Math.round(n * f * 1e4) / 1e4;
  return [spec[0], ...spec.slice(1).map((l) => (Array.isArray(l) ? l.map((c) => (typeof c === 'number' ? r(c) : Array.isArray(c) && typeof c[2] === 'number' ? [c[0], c[1], r(c[2]), ...c.slice(3)] : c)) : l))];
}
function specParts(els, sc, r3) {
  const parts = [];
  for (const e of els) {
    switch (e?.k) {
      case 'dash': parts.push(r3((+e.len || 0) * sc)); break;
      case 'gap': parts.push(-r3((+e.len || 0) * sc)); break;
      case 'text': { const gap = e.pad === 0 ? [] : [-r3((e.pad ?? LT_PAD_PDF) * sc)]; parts.push(...gap, [String(e.s || ''), 'Helvetica', r3((e.size || 6) * sc), false, false, true], ...gap); break; }
      case 'cross': { const h = r3(((e.size || 5) * sc) / 2); parts.push([h, h, 1, false, 0, -h, 0, 1, h, 0, 0, -h, -h, 1, h, h, 0, -h, h, 1, h, -h]); break; }
      case 'tick': { const h = r3((e.size || 4) * sc); parts.push([0, 0, 1, false, 0, 0, e.side === 'right' ? 0 : -h, 1, 0, e.side === 'left' ? 0 : h]); break; }
      case 'dot': {
        const r = r3(((e.size || 1.5) * sc) / 2);
        const ring = Array.from({ length: 9 }, (_, k) => [k ? 1 : 0, r3(r * Math.cos((k / 8) * 2 * Math.PI)), r3(r * Math.sin((k / 8) * 2 * Math.PI))]).flat();
        parts.push(-r3(sc), [r, r, 1, true, ...ring], -r3(sc));
        break;
      }
      case 'zigzag': { const L = r3((+e.len || 6) * sc); const a = r3((e.size || 2.5) * sc); parts.push([0, L, 1, false, 0, 0, 0, 1, r3(L * 0.25), -a, 1, r3(L * 0.75), a, 1, L, 0]); break; }
      case 'vector': {
        const pts = [];
        for (const [op, ...xy] of e.path || []) {
          const t = op === 'M' ? 0 : op === 'L' ? 1 : op === 'C' ? 2 : null;
          if (t === null) continue;
          for (let j = 0; j + 1 < xy.length; j += 2) pts.push(t, xy[j], -xy[j + 1] || 0);
        }
        parts.push([+e.left || 0, +e.right || 0, (+e.scale || 1) * sc, !!e.fill, ...pts]);
        break;
      }
      default:
    }
  }
  return parts;
}
// The spec as PDF objects (strings as text, not names).
function specObj(ctx, v) {
  if (Array.isArray(v)) return ctx.obj(v.map((x) => specObj(ctx, x)));
  if (typeof v === 'string') return hexText(v);
  return ctx.obj(v);
}
function lineStyleEntries(ctx, it) {
  const ls = bluebeamLineStyle(it);
  return ls ? { LineStyle: specObj(ctx, ls.spec), LineStyleName: hexText(ls.name) } : {};
}
// A PDF value as plain numbers, booleans, strings and arrays.
function plainSpec(v, depth = 0) {
  if (v instanceof PDFRef) return null;
  if (v instanceof PDFArray) return depth > 8 ? [] : v.asArray().map((x) => plainSpec(x instanceof PDFRef ? v.context?.lookup?.(x) ?? null : x, depth + 1));
  if (v instanceof PDFNumber) return v.asNumber();
  if (v instanceof PDFBool) return v.asBoolean();
  if (v instanceof PDFString || v instanceof PDFHexString) return v.decodeText();
  if (v instanceof PDFName) return v.decodeText();
  return null;
}
// Bluebeam's custom line style on an annotation as a PlanMark line type ({ lineStyle, linePattern }),
// drawn from its first line; the whole of it is kept (linePattern.bb) to be written back unchanged.
function lineTypeFromBluebeam(d, width = 1) {
  const raw = d.lookupMaybe(N('LineStyle'), PDFArray);
  if (!raw) return null;
  const name = text(d, 'LineStyleName') || decode(d.lookup(N('LineStyleName'))) || String(d.get(N('LineStyleName')) || '').replace(/^\//, '') || 'Bluebeam line style';
  return lineTypeFromSpec(plainSpec(raw), name, width);
}
// The same from the plain form of a /LineStyle array (also what a Bluebeam line style set, .blx, holds):
// [scales with the line width?, [offset, piece, piece…], …]. null if nothing in it can be drawn.
export function lineTypeFromSpec(spec, name, width = 1) {
  if (!Array.isArray(spec) || spec.length < 2) return null;
  const k = spec[0] === false ? 1 : Math.max(width, 0.25);
  const lines = spec.slice(1).filter((l) => Array.isArray(l) && l.length);
  // (one plain solid line, not moved aside: that's no line type at all)
  if (!lines.length || (lines.length === 1 && lines[0].length === 1 && !lines[0][0])) return null;
  // Each line side by side (Revu's double lines: walls, roads, ducts…). A line with no pieces is solid;
  // one whose pieces PlanMark can't draw is left out.
  const all = lines.map((l) => ({ offset: (typeof l[0] === 'number' ? -l[0] || 0 : 0) * k, els: l.length === 1 ? [{ k: 'dash', len: 1 }] : lineEls(l.slice(1), k) }))
    .filter((l) => l.els.length);
  if (!all.length) return null;
  const [first, ...more] = all;
  const id = `bb-${fnv(JSON.stringify(spec))}`;
  return { lineStyle: `lt:${id}`, linePattern: { id, name, els: first.els, ...(first.offset ? { offset: first.offset } : {}), ...(more.length ? { more } : {}), bb: spec, bbV: 2, ...(spec[0] === false ? {} : { bbK: k }) } };
}
// One read from Bluebeam by an older PlanMark (no bbV), whose drawings and side lines were on the wrong
// side of the line: read again from what Bluebeam wrote. PlanMark's own are as they were drawn.
const readAgain = new WeakMap(); // a line type -> { at a width: the same, read again }
function currentLineType(p, width = 1) {
  if (!Array.isArray(p.bb) || p.bbV >= 2 || !p.els?.length) return p;
  const k = Number.isFinite(p.bbK) ? p.bbK : width;
  let got = readAgain.get(p);
  if (!got) readAgain.set(p, got = {});
  if (!got[k]) { const t = lineTypeFromSpec(p.bb, p.name, k)?.linePattern; got[k] = t ? { ...t, id: p.id } : p; }
  return got[k];
}
setLineTypeReader(currentLineType);
// One line's pieces, from its part of a /LineStyle array.
function lineEls(parts, k) {
  const els = [];
  const up = (y) => (typeof y === 'number' ? -y || 0 : y); // (Bluebeam's y is to the line's right)
  for (const c of parts) {
    if (typeof c === 'number') { if (c > 0) els.push({ k: 'dash', len: c * k }); else if (c < 0) els.push({ k: 'gap', len: -c * k }); continue; }
    if (!Array.isArray(c)) continue;
    if (typeof c[0] === 'string') { els.push({ k: 'text', s: c[0], size: (typeof c[2] === 'number' ? c[2] : 6) * k, pad: 0 }); continue; } // (the gaps round it are its own)
    if (c.length < 4 || ![0, 1, 2].every((i) => typeof c[i] === 'number')) continue;
    const path = [];
    for (let i = 4; i + 2 < c.length;) {
      if (c[i] === 2 && i + 8 < c.length) { path.push(['C', c[i + 1], up(c[i + 2]), c[i + 4], up(c[i + 5]), c[i + 7], up(c[i + 8])]); i += 9; continue; }
      if (c[i] !== 0 && c[i] !== 1) break;
      path.push([c[i] === 0 ? 'M' : 'L', c[i + 1], up(c[i + 2])]);
      i += 3;
    }
    if (path.length) els.push({ k: 'vector', left: c[0], right: c[1], scale: c[2] * k, fill: c[3] === true, path, ...(c[0] === 0 ? { past: true } : {}) }); // (past: the last one runs past the line's end, as Bluebeam draws it)
  }
  return els;
}


// ---------- custom columns, as Bluebeam keeps them ----------
//
// Bluebeam lists custom columns in the catalog's /BSIAnnotColumns (an array it only reads when it's
// an indirect object, with each column written right in it: it skips one that's an object of its own),
// each << /Name /Subtype /Text|/Number|/Date|/Checkmark|/Choice
// |/Formula /DisplayOrder … >>; a column deleted there stays, with /Deleted true, so values keep their
// place. Each markup's values are its /BSIColumnData: strings in that order. PlanMark writes its
// columns there too (after the file's own), so they show in Bluebeam's Markups List, and reads
// Bluebeam's: its columns join PlanMark's, and values typed in Bluebeam win.
const BB_COL_TYPE = { text: 'Text', number: 'Number', date: 'Date', yesno: 'Checkmark', choice: 'Choice', formula: 'Number' };
const PM_COL_TYPE = { Text: 'text', Number: 'number', Date: 'date', Checkmark: 'yesno', Choice: 'choice', Formula: 'number' };
// The file's Bluebeam columns in their stored order: [{ name, type, decimals?, choices?, deleted }].
function bluebeamColumns(doc) {
  const arr = doc.catalog.lookupMaybe(N('BSIAnnotColumns'), PDFArray);
  if (!arr) return [];
  const out = [];
  for (let i = 0; i < arr.size(); i++) {
    const c = arr.lookupMaybe(i, PDFDict);
    const name = (c && decode(c.lookup(N('Name')))?.trim()) || '';
    const sub = String(c?.get(N('Subtype')) || '').replace(/^\//, '');
    const items = c?.lookupMaybe(N('Items'), PDFArray);
    out.push({
      name, type: PM_COL_TYPE[sub] || 'text', deleted: !c || !name || c.lookupMaybe(N('Deleted'), PDFBool)?.asBoolean() === true,
      ...(c?.lookupMaybe(N('Precision'), PDFNumber) ? { decimals: c.lookupMaybe(N('Precision'), PDFNumber).asNumber() } : {}),
      ...(items ? { choices: items.asArray().map((x) => decode(doc.context.lookup(x)) ?? '').filter(Boolean) } : {}),
    });
  }
  return out;
}
// A markup's pay item shows in Bluebeam as a "Pay Item" column (a pick list of the item numbers), so
// it can be seen, sorted and changed there; a Bluebeam column of that name (or "Bid Item", "Pay Item
// No." …) is read back as the pay item, not as a column of its own.
export const PAY_COLUMN = 'Pay Item';
export const isPayColumn = (name) => /^(pay|bid|contract) ?item( ?(no\.?|number|#))?$/i.test(String(name || '').trim());
// PlanMark's columns for the file (/PMColumns), with Bluebeam's own added by name.
const colName = (c) => String(c?.name || '').trim().toLowerCase(); // (a column without a name: '')
function fileColumns(doc) {
  let pm = [];
  try { const c = doc.catalog.get(PDFName.of('PMColumns')); if (c) pm = JSON.parse(decode(c)) || []; } catch { pm = []; }
  if (!Array.isArray(pm)) pm = [];
  pm = pm.filter((c) => c && typeof c === 'object'); // (a damaged entry is left out)
  // Bluebeam's Pay Item column, taken in as a markup column of their own (id bb…) by versions before
  // 2026.12.09: the pay item, not a column (its ids, for moving markups' values back: see importPdf).
  const adopted = pm.filter((c) => /^bb/.test(String(c.id || '')) && isPayColumn(c.name)).map((c) => c.id);
  if (adopted.length) pm = pm.filter((c) => !adopted.includes(c.id));
  const out = [...pm];
  for (const b of bluebeamColumns(doc)) {
    if (b.deleted || out.some((c) => colName(c) === b.name.toLowerCase())) continue;
    if (isPayColumn(b.name)) continue; // (the pay item, not a column)
    const { deleted, ...rest } = b;
    out.push({ id: `bb${fnv(b.name)}`, ...rest });
  }
  return { columns: out, fromBluebeam: out.length > pm.length || adopted.length > 0, adopted };
}
// A column value as Bluebeam keeps it (text), and back.
function bbColumnText(c, v) {
  if (v === undefined || v === null || v === '' || v === false) return '';
  if (c.type === 'yesno') return 'True';
  if (c.type === 'date') { const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(v)); return m ? `D:${m[1]}${m[2]}${m[3]}000000` : String(v); }
  return String(v);
}
function pmColumnValue(c, t) {
  t = String(t ?? '').trim();
  if (!t) return undefined;
  if (c.type === 'yesno') return /^(true|yes|1)$/i.test(t) ? true : undefined;
  if (c.type === 'date') { const m = /^D:(\d{4})(\d{2})(\d{2})/.exec(t) || /^(\d{4})-(\d{2})-(\d{2})/.exec(t); if (m) return `${m[1]}-${m[2]}-${m[3]}`; const u = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(t); return u ? `${u[3]}-${u[1].padStart(2, '0')}-${u[2].padStart(2, '0')}` : t; }
  if (c.type === 'number') { const n = parseFloat(t.replace(/[,$\s]/g, '')); return Number.isFinite(n) ? String(n) : t; }
  return t;
}
// The values in an annotation's /BSIColumnData, by PlanMark column id (only columns it has a place for),
// and its pay item (pay: the text, '' for none; undefined when the file has no pay item column).
function columnValuesOf(d, bbCols, columns) {
  const data = d.lookupMaybe(N('BSIColumnData'), PDFArray);
  if (!data) return null;
  const vals = {};
  const covered = new Set();
  let pay;
  // (a markup column of yours named like one is yours: then no column is the pay item, as when saving)
  const ownPay = columns.some((x) => isPayColumn(x?.name));
  bbCols.forEach((b, i) => {
    if (b.deleted || i >= data.size()) return;
    const c = columns.find((x) => colName(x) === b.name.toLowerCase());
    if (!c && !ownPay && isPayColumn(b.name) && pay === undefined) { pay = String(decode(data.lookup(i)) ?? '').trim(); return; }
    if (!c || c.type === 'formula') return;
    covered.add(c.id);
    const v = pmColumnValue(c, decode(data.lookup(i)));
    if (v !== undefined) vals[c.id] = v;
  });
  return { vals, covered, pay };
}
// Writes /BSIAnnotColumns: the file's own columns as they were (deleted ones too), then PlanMark's
// that it doesn't have. Returns the columns in that order (null where PlanMark has none), or null.
// payCol (the pay item, { id: '__pay', name, type: 'choice', choices }) goes in the file's own pay item
// column when it has one, else is added.
function writeBluebeamColumns(doc, columns, payCol = null) {
  const old = doc.catalog.lookupMaybe(N('BSIAnnotColumns'), PDFArray);
  const have = bluebeamColumns(doc);
  // (a markup column of yours with that name is yours: the pay item isn't added over it)
  if (payCol && (columns || []).some((c) => isPayColumn(c?.name))) payCol = null;
  if (!columns?.length && !old && !payCol) return null;
  let payAt = -1;
  const order = have.map((b, i) => {
    if (b.deleted) return null;
    const c = (columns || []).find((x) => colName(x) === b.name.toLowerCase());
    if (c) return c;
    if (payCol && payAt < 0 && isPayColumn(b.name)) { payAt = i; return payCol; }
    return null;
  });
  // (each column right in the array: Bluebeam shows none that's an object of its own, as PlanMark up to
  // 2026.12.22 wrote them, so those are put right here too)
  const entries = old ? old.asArray().map((x) => { const d = doc.context.lookup(x); return d instanceof PDFDict ? d.clone(doc.context) : x; }) : [];
  // The file's pay item pick list kept up with the pay items (a text column stays text).
  if (payAt >= 0 && payCol?.choices) {
    const d = doc.context.lookup(entries[payAt]);
    if (d instanceof PDFDict && String(d.get(N('Subtype'))) === '/Choice') {
      const had = have[payAt].choices || [];
      const next = payCol.addOnly ? [...had, ...payCol.choices.filter((o) => !had.includes(o))] : payCol.choices;
      if (!payCol.addOnly || next.length > had.length) d.set(N('Items'), doc.context.obj(next.map((o) => hexText(o))));
    }
  }
  const all = [...(columns || []), ...(payCol?.choices?.length && payAt < 0 ? [payCol] : [])];
  for (const c of all) {
    if (!c || typeof c !== 'object' || !colName(c)) continue; // (a damaged or unnamed column isn't written)
    if (have.some((b) => !b.deleted && b.name.toLowerCase() === colName(c))) continue;
    const d = { Name: hexText(c.name), Subtype: BB_COL_TYPE[c.type] || 'Text', DisplayOrder: entries.length };
    if (c.type === 'number' || c.type === 'formula') Object.assign(d, { Format: 'Normal', Precision: c.decimals ?? 2 });
    if (c.type === 'date') d.Format = PDFString.of('MM/dd/yyyy');
    if (c.type === 'choice') d.Items = (c.choices || []).map((o) => hexText(o));
    entries.push(doc.context.obj(d));
    order.push(c);
  }
  if (!order.length) return null;
  // (an indirect array: Bluebeam ignores one held in the catalog itself)
  doc.catalog.set(N('BSIAnnotColumns'), doc.context.register(doc.context.obj(entries)));
  return order;
}


// ---------- legends, as Bluebeam keeps its own ----------
//
// Bluebeam's legend is a snapshot stamp whose /BSILegend lists its keys and their totals; Bluebeam keeps
// those totals current as markups change, as it does for its own. A key is a kind of markup (Bluebeam's
// type number), its subject and its EXACT look: a markup whose look is any different isn't in that row,
// and when none match Bluebeam rebuilds the legend without the row as soon as the PDF opens. So each key
// is read from the markup as it's saved here, and only for looks a real Bluebeam (Revu 21) was seen to
// write a key for. A legend with anything else, or that counts by something Bluebeam can't (status, author,
// layer, a tool set), is saved as a plain picture of the table instead, which keeps its numbers.
const BB_LEGEND_END = { Square: 0, Circle: 1, Diamond: 2, OpenArrow: 3, ClosedArrow: 4, None: 5, Butt: 6, ROpenArrow: 7, RClosedArrow: 8, Slash: 9 };
const BB_LEGEND_MARK = { Square: 0, Circle: 1, Triangle: 2, Diamond: 3, Checkmark: 4 };
const BB_LEGEND_TYPE = { // by /Subtype and /IT
  Text: 0, FreeText: 2, FreeTextTypewriter: 3, FreeTextCallout: 4, Line: 6, LineArrow: 8, LineDimension: 45, Square: 9, Circle: 10,
  Polygon: 11, PolyLine: 12, PolygonCloud: 17, Underline: 19, SquigglyUnderline: 20, StrikeOut: 21, StrikeOutTextEdit: 21, Stamp: 22, Ink: 24,
  PolygonDimension: 36, PolygonCount: 38, PolyLineDimension: 39, PolyLineAngle: 40, CircleArc: 43, PolygonVolume: 46, Highlight: 48,
};
const argbOf = (c) => (c?.length === 3 ? (0xff000000 | (Math.round(c[0] * 255) << 16) | (Math.round(c[1] * 255) << 8) | Math.round(c[2] * 255)) | 0 : null);
const argbHex = (hex) => (0xff000000 | parseInt(hex, 16)) | 0;
// A saved markup's key (d: its annotation, cloud: a Cloud+'s one cloud), or null for a look no key is known for.
function bbLegendKey(d, unit, cloud = null) {
  const nm = (k) => { const v = d.lookup(N(k)); return v instanceof PDFName ? v.decodeText() : ''; };
  const num = (k) => d.lookupMaybe(N(k), PDFNumber)?.asNumber();
  const sub = nm('Subtype');
  const it = nm('IT');
  const type = cloud ? 52 : d.has(N('ITEx')) && it === 'PolygonCloud' ? 53 : BB_LEGEND_TYPE[sub === 'Squiggly' ? sub + it : it || sub];
  if (type === undefined || d.has(N('LineStyle')) || (d.has(N('BM')) && type !== 48) || d.has(N('PatternScale')) || (d.has(N('CountScale')) && num('CountScale') !== 1)) return null;
  const bs = d.lookupMaybe(N('BS'), PDFDict);
  const w = bs?.lookupMaybe(N('W'), PDFNumber)?.asNumber() ?? 1;
  const dash = bs && String(bs.get(N('S')) || '') === '/D' ? nums(bs, 'D') || [] : null;
  const ca = num('CA') ?? 1;
  const color = argbOf(nums(d, 'C'));
  const fill = argbOf(nums(d, 'IC'));
  const out = { Type: type, AdditionalData: [text(d, 'Subj'), '', unit] };
  const border = { ...(w ? { BorderWidth: w } : {}), ...(dash ? { BorderStyle: 1, BorderPattern: dash } : {}) };
  const ends = (always) => {
    const le = d.has(N('LE')) ? leNames(d).map((e) => BB_LEGEND_END[String(e).replace(/^\//, '')]) : always ? [5, 5] : [];
    return le.length === 2 && le.every((e) => e !== undefined) ? { StartLine: le[0], EndLine: le[1], StartLineScale: 0, EndLineScale: 0 } : null;
  };
  if (sub === 'FreeText') {
    // (the plain Helvetica PlanMark's own text has; a Bluebeam key says more about other fonts)
    const ds = text(d, 'DS');
    const size = /^font: ([\d.]+)pt Helvetica;/.exec(ds);
    const ink = /(?:^|;)\s*color:#([0-9a-f]{6})\b/i.exec(ds);
    const line = /^([\d.]+) ([\d.]+) ([\d.]+) rg /.exec(text(d, 'DA'));
    if (!size || !ink || !line || ca !== 1 || dash || d.has(N('Shape')) || d.has(N('CLEx')) || d.has(N('Pattern'))) return null;
    Object.assign(out, color === null ? {} : { Color: color, FillColor: color }, border, { OpacityFill: num('FillOpacity') ?? 1 });
    const look = { LineColor: argbOf(line.slice(1).map(Number)), TextColor: argbHex(ink[1]) };
    if (type === 2 || type === 3) {
      const words = text(d, 'Contents');
      if (/[\r\n]/.test(words)) return null; // (a text box's words are part of its key)
      return { ...out, ...look, FreeTextType: type === 3 ? 2 : 0, FreeTextShape: 0, FontSize: +size[1], Contents: words };
    }
    const end = BB_LEGEND_END[nm('LE')];
    if (end === undefined) return null;
    // (what its end is filled with: /LEIC, none when that's empty, else the box's own fill)
    const tip = d.has(N('LEIC')) ? argbOf(nums(d, 'LEIC')) ?? 16777215 : color;
    if (tip === null) return null;
    Object.assign(out, { EndLine: end, EndLineScale: 0, LineColor: look.LineColor, LineEndColor: tip, TextColor: look.TextColor, FreeTextType: cloud ? 4 : 1, FontSize: +size[1] });
    if (!cloud) return out;
    const part = bbLegendKey(cloud, 'Count');
    return part && { ...out, Subkeys: [part] };
  }
  if (color === null) return null;
  out.Color = color;
  if (type === 38) { const mark = BB_LEGEND_MARK[nm('CountStyle')]; return mark === undefined || ca !== 1 ? null : { ...out, CountStyle: mark, CountScale: 1 }; }
  if ([0, 19, 20, 21, 22, 48].includes(type)) return ca !== 1 || dash || fill !== null ? null : { ...out, ...border };
  if (ca !== 1) out.Opacity = ca;
  if (fill !== null) out.FillColor = fill;
  Object.assign(out, border);
  if (type === 24) return { ...out, BlendMode: 0 };
  const be = d.lookupMaybe(N('BE'), PDFDict);
  if (type === 17 || type === 53) Object.assign(out, { BorderEffect: 1, BorderEffectIntensity: be?.lookupMaybe(N('I'), PDFNumber)?.asNumber() ?? 1 });
  else if (be) return null;
  out.BlendMode = 0;
  if ([6, 8, 45].includes(type)) { const e = ends(false); return e && { ...out, LineType: type === 45 ? 2 : type === 8 ? 1 : 0, ...e }; }
  const hatch = d.has(N('Pattern'));
  const tint = hatch ? argbOf(nums(d, 'PatternColor')) : argbHex('ff0000'); // (Bluebeam's own for no hatch)
  if (tint === null) return null;
  Object.assign(out, { OpacityFill: num('FillOpacity') ?? ca, HatchColor: tint, HatchScale: 1, ...(hatch ? { HatchName: text(d, 'PatternName') } : {}) });
  if ([12, 39, 40].includes(type)) { const e = ends(true); return e && { ...out, ...e }; }
  return out;
}
// The subjects of markups already on the pages (had: each page's annotations), not replies or status notes: page -> [subject].
function otherSubjects(pages, had) {
  const out = new Map();
  had.forEach((refs, i) => {
    const list = refs.map((x) => pages[i].node.context.lookup(x)).filter((d) => d instanceof PDFDict && !['/Link', '/Widget', '/Popup'].includes(String(d.get(N('Subtype'))))
      && !(d.has(N('IRT')) && String(d.get(N('RT'))) !== '/Group')).map((d) => { const s = d.lookup(N('Subj')); return s?.decodeText ? s.decodeText() : ''; });
    if (list.length) out.set(i, list);
  });
  return out;
}
// A unit by one name, however it's worded ("sf", "sq ft"; "sq m", "m²").
const unitName = (u) => { const t = String(u || '').trim().toLowerCase().replace(/^(\w+)²$/, 'sq $1'); return { "'": 'ft', '"': 'in', sf: 'sq ft', sy: 'sq yd', si: 'sq in' }[t] || t; };
// What Bluebeam adds up for a length, area or volume (kind: 'length', 'area', 'volume') as it's saved, from its points and its own /Measure: { value, unit }.
// null when that isn't known: no scale, a separate vertical scale, a length in two units at once (feet and
// inches), or a volume not measured in feet (only those were seen to add up right in Bluebeam's legend).
function savedAmount(d, kind) {
  const area = kind !== 'length';
  const m = d.lookupMaybe(N('Measure'), PDFDict);
  const f = (k) => { const a = m?.lookupMaybe(N(k), PDFArray); const x = a?.size() === 1 ? a.lookup(0, PDFDict) : null; return x && { unit: text(x, 'U'), c: x.lookupMaybe(N('C'), PDFNumber)?.asNumber() }; };
  const x = f('X');
  const u = f({ length: 'D', area: 'A', volume: 'V' }[kind]);
  const pts = pairs(nums(d, area ? 'Vertices' : d.has(N('L')) ? 'L' : 'Vertices') || []);
  if (!x || !u?.unit || m.has(N('Y')) || pts.length < 2) return null;
  let paper = area ? polyArea(pts) : pts.slice(1).reduce((n, q, i) => n + Math.hypot(q[0] - pts[i][0], q[1] - pts[i][1]), 0);
  if (area) for (let i = 0, holes = d.lookupMaybe(N('Cutouts'), PDFArray); i < (holes?.size() || 0); i++) paper -= polyArea(pairs(holes.lookup(i, PDFArray).asArray().map((n) => d.context.lookup(n).asNumber())));
  let deep = 1;
  if (kind === 'volume') { // (its depth in points, then in X's unit)
    const du = d.lookupMaybe(N('DepthUnit'), PDFArray)?.lookup(0, PDFDict).lookupMaybe(N('C'), PDFNumber)?.asNumber();
    deep = ((d.lookupMaybe(N('Depth'), PDFNumber)?.asNumber() || 0) / du) * m.lookupMaybe(N('TargetUnitConversion'), PDFNumber)?.asNumber();
    if (unitName(x.unit) !== 'ft' || !(deep > 0)) return null;
  }
  const value = paper * x.c ** (area ? 2 : 1) * deep * u.c;
  return Number.isFinite(value) ? { value, unit: u.unit } : null;
}
// The legend's /BSILegend (as a plain object), or null when Bluebeam couldn't keep it current.
// saved: each markup's annotation as written, by id ({ d, clouds }; absent: not written here).
function bsiLegend(it, items, pageCount, saved, others = new Map()) {
  if (it.groupBy || it.source === 'toolset' || it.countLayer) return null; // (it.layer is only where the legend sits)
  // Markups picked by hand (a legend of chosen markups, or some left out): Bluebeam counts every
  // markup of a kind, so it would put them back. A picture keeps the legend as chosen.
  if (it.only || it.exclude?.length) return null;
  const all = legendAllRows(it, items);
  // (A row with all its markups left out isn't listed: an RFI pin's or an as-built stamp's, which no legend
  // counts. Nor is a row unticked in this legend.)
  const shown = (x) => !x.hidden && !(x.out?.length && !x.members.length);
  // The row Bluebeam would put a markup in, whatever it adds up for it: null when that isn't known (a group
  // is a row of its own there: a symbol of your own, a shape only PlanMark has, markups grouped by hand).
  const keyOf = (m, unit = '') => {
    const s = saved.get(m.id);
    if (!s || m.group || s.grouped || (m.type === 'symbol' && m.parts?.length) || ownBoxShape(m)) return null;
    return bbLegendKey(s.d, unit, s.cloud);
  };
  // What a counted markup adds to its row, { unit, quantity }: null when Bluebeam would add up anything else.
  const amountOf = (m) => {
    // (Bluebeam adds up a radius's length and a grade's, where PlanMark counts them)
    if (m.type === 'radius' || m.type === 'grade') return null;
    if (m.type === 'count') return { unit: 'Count', quantity: m.pts.length };
    if (m.type === 'angle') return { unit: '°', quantity: 1 };
    const info = measureInfo(items, m);
    if (!info || !Number.isFinite(info.value)) return { unit: 'Count', quantity: 1 };
    // A length, area or volume: Bluebeam has to get PlanMark's own amount from it, in the same unit. So not with other
    // units in Preferences, not along a slope, and not with words of its own (Bluebeam only counts those).
    if (info.plan || slopeFactor(m.slope) !== 1 || (m.type === 'dim' && m.text)) return null;
    const own = savedAmount(saved.get(m.id).d, ['area', 'volume'].includes(m.type) ? m.type : 'length');
    if (!own || unitName(own.unit) !== unitName(info.unit) || Math.abs(own.value - info.value) > Math.max(0.005, Math.abs(info.value) * 1e-4)) return null;
    return { unit: own.unit, quantity: info.value };
  };
  const keys = new Map(); // the row, whatever its unit -> { key, unit, quantity }
  const counted = new Set();
  for (const r of all.filter(shown)) {
    const words = new Set();
    for (const m of r.members) {
      const name = keyOf(m);
      const a = name && amountOf(m);
      if (!a) return null;
      counted.add(m.id);
      if (name.Contents !== undefined) words.add(name.Contents);
      if (words.size > 1) return null; // (one row here, a row for each wording there)
      const k = JSON.stringify(name);
      const row = keys.get(k);
      if (!row) keys.set(k, { key: keyOf(m, a.unit), ...a });
      else if (row.unit !== a.unit) return null; // (one look in two units: not known to be two rows there)
      else row.quantity += a.quantity;
    }
  }
  if (!keys.size) return null;
  // (every page but old sheets kept behind their new revision, which PlanMark leaves out too)
  const old = it.scope === 'all' ? oldSheets(items, pageCount) : null;
  const pages = it.scope === 'all' ? Array.from({ length: pageCount }, (_, i) => i).filter((i) => !old.has(i)) : it.scope === 'pages' ? [...(it.pages || [])].sort((a, b) => a - b) : [it.page];
  // Bluebeam counts every markup on those pages that belongs in a listed row, so any this legend doesn't count
  // (left out by hand, unticked, not kept yet…) stands in the way, whatever its own amount. One whose row
  // isn't known does too when it has a listed row's subject.
  const subjects = new Set([...keys.values()].map((x) => x.key.AdditionalData[0]));
  const on = new Set(pages);
  for (const m of items) {
    if (counted.has(m.id) || !on.has(m.page) || m.id === it.id || m.type === 'viewport' || m.type === 'field' || m.type === 'link') continue;
    const name = keyOf(m);
    if (name ? keys.has(JSON.stringify(name)) : subjects.has(annotSubject(m))) return null;
  }
  // (nor another app's markup, left in the PDF as it is: PlanMark's legends count only its own)
  if (pages.some((i) => others.get(i)?.some((s) => subjects.has(s)))) return null;
  return {
    MajorVersion: 1, MinorVersion: 0, NameID: nmLetters(it.id), Title: 'Legend', DescriptionColumn: 'Subject',
    AdditionalColumns: ['DescriptionColumn', 'QuantityColumn', 'Units'], PageRangeType: 2, PageRange: pages,
    Keys: [...keys.values()].map((x) => x.key), Sums: { QuantityColumn: [...keys.values()].map((x) => Math.round(x.quantity * 100) / 100) },
  };
}
// A plain object as PDF objects: keys as names, strings as text.
function pdfValue(ctx, v) {
  if (Array.isArray(v)) return ctx.obj(v.map((x) => pdfValue(ctx, x)));
  if (typeof v === 'string') return hexText(v);
  if (v && typeof v === 'object') { const d = ctx.obj({}); for (const [k, x] of Object.entries(v)) d.set(N(k), pdfValue(ctx, x)); return d; }
  return ctx.obj(v);
}

// A turned rectangle or ellipse is saved the way Bluebeam saves its own: drawn upright, its appearance's
// /Matrix turning it about its middle, /Rotation the turn (clockwise degrees) and /RD the margin
// round the box. Bluebeam (and RedColumn) read the box before the turn from that, so the shape keeps
// its turn and size there when it's selected or edited, rather than becoming the upright box around it.
//
// Where a box's edge is: Bluebeam draws a rectangle's or an ellipse's line half its width inside
// /Rect less /RD, with /RD half the width too (so a whole width from /Rect), and a text box's half its
// width inside /Rect (a callout's, inside /Rect less /RD). Written at those distances, the box keeps
// its size when Bluebeam draws it again; at any other, it grew or shrank.
const boxMargin = (it) => { const w = borderOf(it).W || 0; return isTextBox(it) ? w / 2 : w; };
const rdOf = (R, box, it) => { const h = (borderOf(it).W || 0) / 2; return [box[0] - R[0] - h, box[1] - R[1] - h, R[2] - box[2] - h, R[3] - box[3] - h].map((v) => Math.max(0, Math.round(v * 1e6) / 1e6)); };
// The box to write for one: exactly the given one where all that's drawn fits in it, else round both.
// Bluebeam puts a text box's words from its /Rect whatever its /RD says, so a larger /Rect moves them:
// a text box's (snug) is by what's really drawn of its letters, not the height a line is given, and
// grows only on the sides something is drawn past, as its drawing is cut off there (/BBox). (Not one
// saved with a leader of its own; a borderless callout's are arrows apart from it: arrowParts.)
const isSnug = (it) => isTextBox(it) && !hasCloudParts(it) && (!it.leaders?.length || hasArrowParts(it));
const around = (drawn, box, snug = false) => {
  const past = [0, 1, 2, 3].map((i) => (i < 2 ? drawn[i] < box[i] - 1e-6 : drawn[i] > box[i] + 1e-6));
  return box.map((b, i) => (!past.some(Boolean) || (snug && !past[i]) ? b : i < 2 ? Math.min(drawn[i] - 2, b) : Math.max(drawn[i] + 2, b)));
};
// The box whose edge matters so, of a markup drawn as one (a diameter: its circle's, whose line is just
// inside what it measures, as Bluebeam has it), or null.
const circleBox = (it, less = 0) => { const [c, e] = it.pts; const r = Math.hypot(e[0] - c[0], e[1] - c[1]) - less; return [c[0] - r, c[1] - r, c[0] + r, c[1] + r]; };
const edgeBoxOf = (it) => ((it.type === 'rect' || it.type === 'ellipse' || isTextBox(it)) && it.rect ? it.rect
  : it.type === 'radius' && it.asDiameter ? circleBox(it, Math.min(Math.hypot(it.pts[1][0] - it.pts[0][0], it.pts[1][1] - it.pts[0][1]) / 2, (it.width ?? 1) / 2)) : null);
const turnsInFile = (it) => (it.type === 'rect' || it.type === 'ellipse') && !!it.rect && !!(((it.angle || 0) % 360 + 360) % 360);
// A turned text box is saved the same way, as Bluebeam keeps its own turned text. A turned callout too,
// all of it, its leaders with its box: /CL is where the leader runs before the turn, and the whole
// turns about the middle of /Rect (not of its box). Saved as shown, Bluebeam turned the leader again.
function turnedAppearance(ctx, res, it, rot, items, oc, part) {
  const tt = turnedTextBox(it);
  let flat = tt?.up || { ...it, angle: 0 };
  const led = !!tt && (part === 'note' || (part === undefined && it.leaders?.length > 0)); // ('note': a Cloud Callout's, with a leader to each cloud)
  // (what's drawn before the turn, and as far out as Bluebeam puts its own: see boxMargin)
  const reach = () => around(bbox([...primPoints(primitives(flat, { rot, items, part, countShown: exportShown.get(ctx), looks: res.primLooks }), isSnug(it)), [flat.rect[0], flat.rect[1]], [flat.rect[2], flat.rect[3]]]), expand(flat.rect, boxMargin(it)), isSnug(it));
  if (led) {
    const B = reach();
    const m = [(B[0] + B[2]) / 2, (B[1] + B[3]) / 2];
    const c = tt.turn(m);
    flat = structuredClone(flat);
    mapItem(flat, (p) => [p[0] + c[0] - m[0], p[1] + c[1] - m[1]]);
    if (it.firstLeader) flat.firstLeader = { ...tt.up.firstLeader, tip: [tt.up.firstLeader.tip[0] + c[0] - m[0], tt.up.firstLeader.tip[1] + c[1] - m[1]], path: tt.up.firstLeader.path.map((p) => [p[0] + c[0] - m[0], p[1] + c[1] - m[1]]) };
  }
  const box = flat.rect;
  const prims = primitives(flat, { rot, items, part, countShown: exportShown.get(ctx), looks: res.primLooks });
  const gstates = {};
  let ops = primOps(prims, res, gstates);
  if (oc) ops = [PDFOperator.of(PDFOperatorNames.BeginMarkedContentSequence, [PDFName.of('OC'), PDFName.of('PMOC')]), ...ops, PDFOperator.of(PDFOperatorNames.EndMarkedContent)];
  const B0 = reach();
  // (its /BBox centred on the box, so /Rect's middle is the middle it turns about, as readers take it;
  // a callout's is already round the middle it turns about)
  const mid = led ? B0 : box;
  const [cx, cy] = [(mid[0] + mid[2]) / 2, (mid[1] + mid[3]) / 2];
  const [hw, hh] = [Math.max(cx - B0[0], B0[2] - cx), Math.max(cy - B0[1], B0[3] - cy)];
  const B = [cx - hw, cy - hh, cx + hw, cy + hh];
  const a = ((it.angle || 0) * Math.PI) / 180;
  const [cs, sn] = [Math.cos(a), Math.sin(a)];
  const r6 = (n) => Math.round(n * 1e6) / 1e6;
  const M = [cs, sn, -sn, cs, cx - cs * cx + sn * cy, cy - sn * cx - cs * cy].map(r6);
  const R = bbox([[B[0], B[1]], [B[2], B[1]], [B[2], B[3]], [B[0], B[3]]].map((p) => applyM(M, p)));
  const ExtGState = Object.fromEntries(Object.entries(gstates).map(([k, g]) => [k, { Type: 'ExtGState', ca: g.ca, CA: g.CA ?? 1, ...(g.bm ? { BM: g.bm } : {}) }]));
  const ap = ctx.register(ctx.formXObject(ops, {
    BBox: B, Matrix: M,
    Resources: {
      Font: Object.fromEntries(Object.entries(res.byKey).map(([k, f]) => [k, f.ref])),
      ...(Object.keys(ExtGState).length ? { ExtGState } : {}),
      ...(oc ? { Properties: { PMOC: oc } } : {}),
    },
  }));
  const turn = r6((((-(it.angle || 0)) % 360) + 360) % 360);
  const { CL, CLEx, BsiCLAux } = led ? annotFields(flat, null, items, rot) : {};
  return { ap, R, extra: { Rotation: turn, RD: rdOf(B, box, it).map(r6), ...(CL ? { CL } : {}), ...(CLEx ? { CLEx, BsiCLAux } : {}) } };
}

// The box and turn of a text box as PlanMark keeps them ({ rect, angle }, the box upright on the
// sheet as shown, turned counter-clockwise about its middle), or null when its text reads upright
// there. Its text runs along the sheet turned by its own /Rotate (Bluebeam and Acrobat set that to the
// sheet's turn, so the words read upright as shown), then /Rotation (clockwise) turns the whole box.
function textTurnOf(d, sheet = 0) {
  const norm = (a) => { let x = (((a % 360) + 360) % 360); if (x > 180) x -= 360; return Math.round(x * 1000) / 1000; };
  // (no /Rotate: taken as set upright on the sheet, as PlanMark has always shown such text)
  const own = d.has(N('Rotate')) ? d.lookupMaybe(N('Rotate'), PDFNumber)?.asNumber() || 0 : sheet || 0;
  const turn = d.lookupMaybe(N('Rotation'), PDFNumber)?.asNumber() || 0;
  const angle = norm(own - turn - (sheet || 0));
  if (!angle) return null;
  // (its appearance's /BBox less /RD; a callout saved as shown, not turned whole: /Rect less /RD)
  const callout = String(d.get(N('IT')) || '') === '/FreeTextCallout';
  let rect = callout && !turnedWhole(d) ? null : turnedBoxOf(d)?.rect;
  if (!rect) {
    const r = nums(d, 'Rect');
    if (r?.length !== 4) return null;
    const rd = nums(d, 'RD')?.length === 4 ? nums(d, 'RD') : [0, 0, 0, 0];
    rect = revuEdges(d) ? edgeBoxIn(d) : normRect([r[0] + rd[0], r[1] + rd[1]], [r[2] - rd[2], r[3] - rd[3]]);
  }
  // That box, turned by the sheet's turn less its own (a quarter turn swaps its width and height).
  if (Math.abs(norm((sheet || 0) - own)) % 180 === 90) {
    const [cx, cy, hw, hh] = [(rect[0] + rect[2]) / 2, (rect[1] + rect[3]) / 2, (rect[2] - rect[0]) / 2, (rect[3] - rect[1]) / 2];
    rect = [cx - hh, cy - hw, cx + hh, cy + hw];
  }
  return { rect, angle };
}

// A point turned clockwise by `deg` about c.
const turnedBy = (deg, c, p) => { const a = (-deg * Math.PI) / 180; const [cs, sn] = [Math.cos(a), Math.sin(a)]; const [x, y] = [p[0] - c[0], p[1] - c[1]]; return [c[0] + x * cs - y * sn, c[1] + x * sn + y * cs]; };
// Whether a turned callout is kept as Bluebeam keeps one: drawn before the turn, its leader's /CL too, and
// all of it turned about the middle of /Rect (its appearance's /Matrix turns it; or PlanMark saved it so,
// /PMSig BX). Files PlanMark saved before that have its leader as shown.
function turnedWhole(d) {
  if (subtypeOf(d) !== 'FreeText' || !((((d.lookupMaybe(N('Rotation'), PDFNumber)?.asNumber() || 0) % 360) + 360) % 360) || nums(d, 'Rect')?.length !== 4) return false;
  const st = formOf(d);
  if (!st) return false;
  const M = arrNums(st.dict.lookup(N('Matrix')));
  return (M?.length === 6 && (Math.abs(M[1]) > 0.001 || M[0] < 0)) || (d.has(PMSIG) && /"BX":1\b/.test(text(d, PMSIG.decodeText())));
}
// Points of a callout's leader as they're shown on the page, from where its keys have them.
function asShown(d, pts) {
  if (!pts.length || !turnedWhole(d)) return pts;
  const r = nums(d, 'Rect');
  const c = [(r[0] + r[2]) / 2, (r[1] + r[3]) / 2];
  return pts.map((p) => turnedBy(d.lookupMaybe(N('Rotation'), PDFNumber).asNumber(), c, p));
}
// A callout's /CL as shown: its tip, bend and box.
const calloutPts = (d) => asShown(d, pairs(nums(d, 'CL') || []));
// The box before turning and the turn of another app's turned rectangle or ellipse (Bluebeam's
// /Rotation, clockwise degrees, the box before the turn being its appearance's /BBox less /RD, about
// the middle of /Rect), as PlanMark keeps them: { rect, angle } (counter-clockwise), or null.
function turnedBoxOf(d) {
  const turn = d.lookupMaybe(N('Rotation'), PDFNumber)?.asNumber() || 0;
  if (!(((turn % 360) + 360) % 360) || foxitUpright(d)) return null;
  const r = nums(d, 'Rect');
  const st = d.lookupMaybe(N('AP'), PDFDict)?.lookupMaybe(N('N'), PDFStream);
  const bb = st?.dict.lookupMaybe(N('BBox'), PDFArray);
  const B = bb && [0, 1, 2, 3].map((i) => bb.lookupMaybe(i, PDFNumber)?.asNumber());
  if (r?.length !== 4 || !B?.every(Number.isFinite)) return null;
  const bs = d.lookupMaybe(N('BS'), PDFDict);
  const w = bs?.lookupMaybe(N('W'), PDFNumber)?.asNumber() ?? 1;
  const rd = nums(d, 'RD')?.length === 4 ? nums(d, 'RD') : [w / 2, w / 2, w / 2, w / 2];
  // (the box as drawn, where its drawing says; else by where the app that wrote it puts its line)
  const near = [Math.min(B[0], B[2]) + rd[0], Math.min(B[1], B[3]) + rd[1], Math.max(B[0], B[2]) - rd[2], Math.max(B[1], B[3]) - rd[3]];
  const plain = subtypeOf(d) === 'FreeText' && String(d.get(N('IT')) || '') !== '/FreeTextCallout'; // (its /RD is no part of it in Bluebeam)
  const drawn = drawnBoxIn(d, near, w) || (plain && revuEdges(d) ? drawnBoxIn(d, normRect(B.slice(0, 2), B.slice(2)), w) : null);
  const by = !revuEdges(d) ? near : plain ? expand(normRect(B.slice(0, 2), B.slice(2)), -w / 2) : expand(near, -w / 2);
  const bw = drawn ? drawn[2] - drawn[0] : by[2] - by[0];
  const bh = drawn ? drawn[3] - drawn[1] : by[3] - by[1];
  if (!(bw > 0 && bh > 0)) return null;
  let [cx, cy] = [(r[0] + r[2]) / 2, (r[1] + r[3]) / 2];
  // (a box off the middle of its drawing, a callout's beside its leader: the turn takes it round)
  const at = drawn || by;
  const off = [(at[0] + at[2] - B[0] - B[2]) / 2, (at[1] + at[3] - B[1] - B[3]) / 2];
  if (Math.hypot(...off) > 0.02) { const v = turnedBy(turn, [0, 0], off); cx += v[0]; cy += v[1]; }
  let angle = -turn % 360;
  if (angle > 180) angle -= 360;
  if (angle <= -180) angle += 360;
  return { rect: [cx - bw / 2, cy - bh / 2, cx + bw / 2, cy + bh / 2], angle: Math.round(angle * 1000) / 1000 };
}

// box: the annotation's box, where its drawing alone doesn't give it (an arc's: its whole ellipse).
function appearance(ctx, res, it, rot, items, part, oc = null, box = null) {
  const shared = part === undefined ? sharedStampAppearance(ctx, res, it, rot, oc) : null;
  if (shared) return shared;
  if ((part === undefined || part === 'box' || part === 'note') && (turnsInFile(it) || textTurns(it))) return turnedAppearance(ctx, res, it, rot, items, oc, part);
  const prims = primitives(it, { rot, items, part, countShown: exportShown.get(ctx), looks: res.primLooks });
  const gstates = {};
  let ops = primOps(prims, res, gstates);
  if (oc) ops = [PDFOperator.of(PDFOperatorNames.BeginMarkedContentSequence, [PDFName.of('OC'), PDFName.of('PMOC')]), ...ops, PDFOperator.of(PDFOperatorNames.EndMarkedContent)];
  const XObject = Object.fromEntries(prims.filter((p) => p.k === 'xobj' && res.xobjs.has(p.asset))
    .map((p) => [res.xobjs.get(p.asset).name, res.xobjs.get(p.asset).ref]));
  const pts = primPoints(prims, isSnug(it) && (!part || part === 'box'));
  if (it.rect && !/^leader:/.test(part || '') && !textTurns(it)) pts.push([it.rect[0], it.rect[1]], [it.rect[2], it.rect[3]]);
  const edge = !part || part === 'note' || part === 'box' ? edgeBoxOf(it) : null;
  // (a note with Bluebeam's icon: just the icon's box, whose corner Bluebeam puts it at)
  const R = box || (it.type === 'note' && it.art && it.rect ? [...it.rect] : edge && !textTurns(it) ? around(bbox(pts), expand(edge, boxMargin(it)), isSnug(it)) : expand(bbox(pts), 2));
  let extra;
  // A count marker in the middle of its box, whatever is drawn beside it (its number): Bluebeam, when
  // the count is edited there, puts the marker in the middle of its box.
  const mk = it.type === 'count' && /^marker:(\d+)$/.exec(part || (it.pts?.length === 1 ? 'marker:0' : ''));
  if (mk) {
    const m = bbox(pairs(countMarker(it, +mk[1])));
    for (const i of [0, 1]) {
      const c = (m[i] + m[i + 2]) / 2;
      const h = Math.max(c - R[i], R[i + 2] - c);
      R[i] = c - h; R[i + 2] = c + h;
    }
  }
  const ExtGState = Object.fromEntries(Object.entries(gstates).map(([k, g]) => [k, { Type: 'ExtGState', ca: g.ca, CA: g.CA ?? 1, ...(g.bm ? { BM: g.bm } : {}) }]));
  const ap = ctx.register(ctx.formXObject(ops, {
    BBox: R,
    Resources: {
      Font: Object.fromEntries(Object.entries(res.byKey).map(([k, f]) => [k, f.ref])),
      ...(Object.keys(ExtGState).length ? { ExtGState } : {}),
      ...(Object.keys(XObject).length ? { XObject } : {}),
      ...(oc ? { Properties: { PMOC: oc } } : {}),
    },
  }));
  return { ap, R, extra };
}

// A markup's layer goes on the annotation (/OC, as the standard says) and on its drawing too (the
// appearance's /OC): some viewers only hide what's drawn on a layer, not markups put on one, and would
// show a hidden layer's markups anyway. Viewers that honour either agree.
function onLayer(ctx, d, ap, it, layerRefs) {
  const oc = layerOf(layerRefs, it);
  if (!oc) return;
  d.OC = oc;
  const x = ap instanceof PDFRef ? ctx.lookup(ap) : ap;
  if (x?.dict instanceof PDFDict) x.dict.set(PDFName.of('OC'), oc);
}

// A markup's subject in other apps: its own, else PlanMark's name for its kind. A Cloud Callout saved
// with its clouds is "Cloud+", as Bluebeam names its own (text and clouds alike, and their group).
// (subjectAs: the subject another app gave a measurement, written back while its name is as it came in)
const annotSubject = (it) => (Array.isArray(it.subjectAs) && (it.subject || '') === (it.subjectAs[1] || '') && it.subjectAs[0]) || it.subject || (it.type === 'legend' ? 'Legend' : hasCloudParts(it) ? 'Cloud+' : subjectOf(it));
function daFontName(res, it) {
  const fam = textFont(it);
  if (fam?.startsWith('fam:')) {
    const k = [faceKeyIn(res, fam, it.bold, it.italic), faceKeyIn(res, fam, false, false), ...Object.keys(res.faces || {}).filter((n) => n.startsWith(res.own?.get(fam) ?? '\0'))].find((n) => res.faces?.[n]);
    if (k) return drName(res, k, null, () => res.byKey[k].ref);
  }
  const std = { TiRo: 'Times-Roman', Cour: 'Courier' }[DA_FONT[fam]] ? { name: DA_FONT[fam], base: { TiRo: 'Times-Roman', Cour: 'Courier' }[DA_FONT[fam]] } : { name: 'Helv', base: 'Helvetica' };
  return drName(res, std.name, std);
}
// ---------- the fonts text boxes' /DA name, in the form's default resources ----------
//
// A /DA's font is looked up in /AcroForm /DR (ISO 32000 12.7.3.3). The names PlanMark puts there
// (PMDA0, PMDA1…) are given out afresh on each save, never one the file uses for something else: a
// name of the file's own (a form field's font, another app's) is left as it is, and so are names
// anything else in the file still uses in its /DA: markups and widgets on the pages, the form's own
// /DA, and every field of the form's /Fields tree (a parent field's /DA is what its kids inherit).
// Which names are PlanMark's is written down, in /AcroForm /PMDR (never guessed from the name):
// those of an earlier save that nothing uses any more are taken out (so their fonts go too).
// Helvetica, Times and Courier keep Acrobat's names (Helv, TiRo, Cour) where the file has them for
// that font, or doesn't have them.
const PMDR = PDFName.of('PMDR');
function drPlan(doc) {
  const af = doc.catalog.lookupMaybe(N('AcroForm'), PDFDict);
  const fonts = af?.lookupMaybe(N('DR'), PDFDict)?.lookupMaybe(N('Font'), PDFDict);
  const named = new Set(); // names other markups and fields in the file use in their /DA
  const daOf = (d) => /\/([^\s/]+)\s+[\d.]+\s+Tf/.exec(text(d, 'DA') || String(d.get(N('DA')) || ''))?.[1];
  const use = (d) => { const n = d && daOf(d); if (n) named.add(n); };
  for (const page of doc.getPages()) {
    const a = page.node.lookupMaybe(ANNOTS, PDFArray);
    for (let i = 0; i < (a?.size() || 0); i++) use(a.lookupMaybe(i, PDFDict));
    // (and those kept in flattened drawings, which come back when unflattened: see meltedOn)
    for (const m of meltedOn(page.node)) for (let i = 0; i < m.annots.size(); i++) use(m.annots.lookupMaybe(i, PDFDict));
  }
  if (af) {
    use(af);
    // (the whole field tree: fields, their kids and widgets, each looked at once)
    const seen = new Set();
    const walk = (arr) => {
      for (let i = 0; i < (arr?.size() || 0); i++) {
        const ref = arr.get(i);
        const d = arr.lookupMaybe(i, PDFDict);
        if (!d || seen.has(ref instanceof PDFRef ? ref.toString() : d)) continue;
        seen.add(ref instanceof PDFRef ? ref.toString() : d);
        use(d);
        walk(d.lookupMaybe(N('Kids'), PDFArray));
      }
    };
    walk(af.lookupMaybe(N('Fields'), PDFArray));
  }
  const existing = new Map(); // name -> its BaseFont
  for (const k of fonts?.keys() || []) {
    const n = k.decodeText ? k.decodeText() : String(k).slice(1);
    existing.set(n, String(fonts.lookupMaybe(k, PDFDict)?.get(N('BaseFont')) || '').replace(/^\//, ''));
  }
  const ours = new Set();
  const list = af?.lookupMaybe(PMDR, PDFArray);
  for (let i = 0; i < (list?.size() || 0); i++) { const v = list.get(i); const n = v instanceof PDFName ? v.decodeText() : null; if (n && existing.has(n)) ours.add(n); }
  const stale = new Set([...ours].filter((n) => !named.has(n)));
  return { existing, ours, stale, taken: new Set([...existing.keys()].filter((n) => !stale.has(n))), names: new Map(), n: 0 };
}
// The /DR name for a font (key: what it is), given once per save.
function drName(res, key, std, ref = null) {
  const plan = res.dr;
  if (!plan) return std?.name || key; // (no plan: an appearance alone, not a saved file)
  if (plan.names.has(key)) return plan.names.get(key).name;
  let name = null;
  if (std) {
    const was = plan.existing.get(std.name);
    // (the file's own font of that name, or ours from before: used as it is, so not cleared)
    if (was === undefined || was === std.base) { name = std.name; plan.stale.delete(name); }
  }
  if (!name) { do name = `PMDA${plan.n++}`; while (plan.taken.has(name)); }
  plan.taken.add(name);
  plan.names.set(key, { name, std, ref });
  return name;
}
function writeTextFonts(doc, res) {
  const plan = res.dr;
  if (!plan) return;
  const wanted = [...plan.names.values()];
  const needed = wanted.some((w) => w.name !== 'Helv'); // (Helvetica alone: as before, no /DR of ours)
  if (!needed && !plan.stale.size) return;
  const ctx = doc.context;
  let af = doc.catalog.lookupMaybe(N('AcroForm'), PDFDict);
  if (!af && !needed) return;
  if (!af) { af = ctx.obj({ Fields: [] }); doc.catalog.set(N('AcroForm'), ctx.register(af)); }
  let dr = af.lookupMaybe(N('DR'), PDFDict);
  if (!dr) { dr = ctx.obj({}); af.set(N('DR'), dr); }
  let fonts = dr.lookupMaybe(N('Font'), PDFDict);
  if (!fonts) { fonts = ctx.obj({}); dr.set(N('Font'), fonts); }
  for (const n of plan.stale) fonts.delete(N(n));
  const ours = new Set([...plan.ours].filter((n) => !plan.stale.has(n)));
  if (needed) {
    for (const w of wanted) {
      if (fonts.has(N(w.name))) continue; // (the file's own Helvetica, Times or Courier under that name)
      if (w.std) fonts.set(N(w.name), ctx.register(ctx.obj({ Type: 'Font', Subtype: 'Type1', BaseFont: w.std.base, Encoding: 'WinAnsiEncoding' })));
      else { const r = typeof w.ref === 'function' ? w.ref() : w.ref; if (!r) continue; fonts.set(N(w.name), r); }
      ours.add(w.name);
    }
  }
  if (ours.size) af.set(PMDR, ctx.obj([...ours].map((n) => N(n)))); else af.delete(PMDR);
}

// ---------- installed fonts not on this computer: the file's own drawing kept ----------
//
// A text box in a font that isn't installed here would be redrawn in a standard font. So when a file
// is opened, such a box's drawing as saved (its /AP, with the font inside it), its /DA, /DS, /RC and
// /Rect, and the font its /DA names, are kept by that document (newLooks: importPdf hands it back,
// the app keeps it with the document and lets it go when the document closes: releaseLooks). While
// the box isn't changed (its words, box, look and layer: lookPrint), the screen shows that drawing
// (keptLookShown, as a picture made from it) and saving writes it again as it was. Changed here, it is
// redrawn in the nearest standard font, on screen and in the file alike.
const LOOK_KEYS = ['type', 'text', 'rich', 'rect', 'angle', 'font', 'fontSize', 'bold', 'italic', 'underline', 'textColor', 'color', 'width', 'fill', 'fillOpacity',
  'textAlign', 'vAlign', 'pad', 'lh', 'boxShape', 'noBox', 'leaders', 'leaderEnd', 'endSize', 'endFill', 'lineStyle', 'linePattern', 'lineDash', 'lineOpacity', 'blend', 'opacity', 'layer', 'boxH', 'typewriter', 'clouds', 'cloudFill', 'cloudSize', 'cloudTips'];
const lookPrint = (it) => JSON.stringify(LOOK_KEYS.map((k) => it[k] ?? null));
let looksMade = 0;
export const newLooks = () => ({ id: `k${++looksMade}`, byId: new Map(), of: new WeakMap(), ctx: null, copiers: new WeakMap() });
export function releaseLooks(looks) { if (looks) { looks.byId.clear(); looks.ctx = null; looks.copiers = new WeakMap(); } }
function rememberLook(it, d, looks, owner = it) {
  if (!looks || !String(it?.font || '').startsWith('fam:') || !isTextBox(it)) return;
  const ap = d.lookupMaybe(N('AP'), PDFDict)?.lookupMaybe(N('N'), PDFStream);
  if (!ap) return;
  try {
    // Copied out now, with its fonts: opening clears the file's own copy away (sweepUnused). One
    // copy per document, so a font several boxes share is kept once.
    looks.ctx ??= PDFContext.create();
    let copier = looks.copiers.get(d.context);
    if (!copier) { copier = PDFObjectCopier.for(d.context, looks.ctx); looks.copiers.set(d.context, copier); }
    const cp = (v) => (v === undefined ? undefined : copier.copy(v));
    const daFont = daFontDict(d);
    const look = { ap: cp(ap), da: cp(d.get(N('DA'))), ds: cp(d.get(N('DS'))), rc: cp(d.get(N('RC'))), rect: cp(d.get(N('Rect'))), rd: cp(d.get(N('RD'))),
      daFont: daFont ? cp(daFont) : null, print: lookPrint(it), asset: null };
    looks.byId.set(it.id, look);
    looks.of.set(owner, [...(looks.of.get(owner) || []), [it.id, look]]); // (whose: two markups can have one id, see rekeyLooks)
  } catch (err) { console.warn('Drawing not kept', it.id, err); }
}
// Markups that came with one id (see ownIds): each gets its own kept drawing, under the id it has now.
function rekeyLooks(looks, items, renamed) {
  const twice = new Set(renamed.values());
  const mine = items.filter((it) => twice.has(renamed.get(it.id) ?? it.id)).flatMap((it) => {
    const was = renamed.get(it.id) ?? it.id;
    return (looks.of.get(it) || []).map(([key, look]) => [key, it.id + String(key).slice(String(was).length), look]); // (a part's id starts with its text box's)
  });
  for (const [key] of mine) looks.byId.delete(key);
  for (const [, key, look] of mine) looks.byId.set(key, look);
}
// The pictures the screen shows of the kept drawings (a one-page PDF each, as stamp artwork is), made
// once the file is read. The app takes them in with the document's other pictures.
async function keptAssets(looks) {
  const out = [];
  for (const [id, k] of looks?.byId || []) {
    if (k.asset) continue;
    try {
      const R = arrNums(k.rect);
      const bb = arrNums(k.ap.dict.lookup(N('BBox')));
      const m = arrNums(k.ap.dict.lookupMaybe(N('Matrix'), PDFArray)) || [1, 0, 0, 1, 0, 0];
      if (R?.length !== 4 || bb?.length !== 4) continue;
      const corners = [[bb[0], bb[1]], [bb[2], bb[1]], [bb[2], bb[3]], [bb[0], bb[3]]].map(([x, y]) => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]]);
      const tb = [Math.min(...corners.map((c) => c[0])), Math.min(...corners.map((c) => c[1])), Math.max(...corners.map((c) => c[0])), Math.max(...corners.map((c) => c[1]))];
      const [rw, rh] = [Math.abs(R[2] - R[0]), Math.abs(R[3] - R[1])];
      if (!(rw > 0 && rh > 0 && tb[2] > tb[0] && tb[3] > tb[1])) continue;
      // (as a viewer places an appearance: its box, through its matrix, fitted to /Rect; ISO 32000 12.5.5)
      const a = rw / (tb[2] - tb[0]);
      const dd = rh / (tb[3] - tb[1]);
      const doc = await PDFDocument.create();
      const page = doc.addPage([rw, rh]);
      const x = PDFObjectCopier.for(looks.ctx, doc.context).copy(k.ap.clone(looks.ctx));
      x.dict.delete(N('OC'));
      page.node.set(N('Resources'), doc.context.obj({ XObject: { PMK: doc.context.register(x) } }));
      const cs = doc.context.stream(`q ${a} 0 0 ${dd} ${-tb[0] * a} ${-tb[1] * dd} cm /PMK Do Q`);
      page.node.set(N('Contents'), doc.context.register(cs));
      k.asset = `${looks.id}-${id}`;
      out.push({ id: k.asset, kind: 'pdf', name: 'Text in a font not on this computer', bytes: await doc.save(), kept: true });
    } catch (err) { console.warn('Kept drawing not shown', id, err); }
  }
  return out;
}
const arrNums = (a) => { if (!(a instanceof PDFArray)) return null; const o = []; for (let i = 0; i < a.size(); i++) o.push(a.lookup(i)?.asNumber?.() ?? NaN); return o.every(Number.isFinite) ? o : null; };
// The kept drawing to show and save for this box of this document, or null (its font is here, it was
// changed, or there's none).
export function keptLookShown(looks, it) {
  const k = looks?.byId?.get(it?.id);
  if (!k || k.print !== lookPrint(it)) return null;
  if (String(it.font || '').startsWith('fam:') && textFont(it)?.startsWith('fam:')) return null;
  const rect = arrNums(k.rect);
  return k.asset && rect ? { asset: k.asset, rect: [Math.min(rect[0], rect[2]), Math.min(rect[1], rect[3]), Math.max(rect[0], rect[2]), Math.max(rect[1], rect[3])] } : null;
}
setKeptLookSource(keptLookShown);
// The font a /DA names, as a dictionary: in the markup's drawing, else the form's /DR.
function daFontDict(d) {
  const nm = /\/([^\s/]+)\s+[\d.]+\s+Tf/.exec(text(d, 'DA') || String(d.get(N('DA')) || ''))?.[1];
  if (!nm) return null;
  try {
    const inAp = d.lookupMaybe(N('AP'), PDFDict)?.lookupMaybe(N('N'), PDFStream)?.dict.lookupMaybe(N('Resources'), PDFDict)?.lookupMaybe(N('Font'), PDFDict)?.lookupMaybe(N(nm), PDFDict);
    if (inAp) return inAp;
    const ctx = d.context;
    return ctx?.lookup(ctx.trailerInfo.Root)?.lookupMaybe(N('AcroForm'), PDFDict)?.lookupMaybe(N('DR'), PDFDict)?.lookupMaybe(N('Font'), PDFDict)?.lookupMaybe(N(nm), PDFDict) || null;
  } catch { return null; }
}
// For the PDF being written: the kept drawing, when the box's font isn't here and it's unchanged.
function keepLook(ctx, res, it, dict, oc) {
  const k = res.looks?.byId.get(it.id);
  if (!k || k.print !== lookPrint(it) || !String(it.font || '').startsWith('fam:') || textFont(it)?.startsWith('fam:')) return;
  try {
    // Its layer marks are this file's layer now, not a copy of the old one (see appearance's PMOC).
    const kc = res.looks.ctx;
    const ap = k.ap.clone(kc);
    ap.dict.delete(N('OC'));
    const r = ap.dict.lookupMaybe(N('Resources'), PDFDict)?.clone(kc);
    const pmoc = r?.lookupMaybe(N('Properties'), PDFDict)?.has(N('PMOC'));
    if (r) { r.delete(N('Properties')); ap.dict.set(N('Resources'), r); }
    const copier = res.keptCopier ??= PDFObjectCopier.for(kc, ctx); // (one per save: a shared font goes in once)
    const copied = copier.copy(ap);
    if (pmoc) {
      // (no layer now: an empty membership, which every viewer shows)
      copied.dict.lookupMaybe(N('Resources'), PDFDict).set(N('Properties'), ctx.obj({ PMOC: oc || ctx.obj({ Type: 'OCMD', OCGs: [] }) }));
    }
    if (oc) copied.dict.set(N('OC'), oc);
    dict.AP = { N: ctx.register(copied) };
    for (const [key, v] of [['DA', k.da], ['DS', k.ds], ['RC', k.rc], ['Rect', k.rect], ['RD', k.rd]]) {
      if (v === undefined) delete dict[key]; else dict[key] = copier.copy(v);
    }
    // Its /DA's font, under a name of its own in the form's resources (writeTextFonts), so the /DA
    // still finds it and no other font of the same name.
    const da = k.da ? decode(k.da) : '';
    if (k.daFont && /\/[^\s/]+\s+[\d.]+\s+Tf/.test(da)) {
      const fdict = copier.copy(k.daFont);
      const nm = drName(res, `kept:${it.id}`, null, () => ctx.register(fdict));
      dict.DA = PDFString.of(da.replace(/\/[^\s/]+(\s+[\d.]+\s+Tf)/, `/${nm}$1`));
    }
  } catch (err) { console.warn('Kept drawing not used', it.id, err); }
}

function markupAnnot(ctx, res, it, rot, items, layerRefs) {
  const info = measureInfo(items, it);
  const fields = annotFields(it, info, items, rot);
  if (!fields) return null;
  // A text box's /DA names its font as a resource other apps can find (the form's /DR, written by
  // writeTextFonts): the standard ones by Acrobat's names, an installed one by the name it has in
  // the markup's drawing.
  if (fields.Subtype === 'FreeText' && fields.DA) {
    const nm = daFontName(res, it);
    fields.DA = PDFString.of(decode(fields.DA).replace(/\/[^\s/]+(\s+[\d.]+\s+Tf)/, `/${nm}$1`));
  }
  const part = it.type === 'count' && it.pts?.length > 1 ? 'marker:0' : hasCloudParts(it) ? 'note' : hasArrowParts(it) ? 'box' : undefined;
  // (an arc: the box is its whole ellipse's and the line round it, as Bluebeam keeps its own)
  const arc = fields.IT === 'CircleArc' ? arcOf(it) : null;
  const m = arc && (it.width || 0) / 2; // (Bluebeam draws the ellipse half its line's width inside /Rect less /RD)
  const { ap, R, extra } = appearance(ctx, res, it, rot, items, part, layerOf(layerRefs, it), arc && expand(arc.rect, 2 * m));
  const dict = {
    // Print, plus Hidden and Locked as set in PlanMark, so other apps honour them too.
    Type: 'Annot', Rect: R, F: 4 | (it.hidden ? 2 : 0) | (it.locked ? 128 : 0) | (it.type === 'note' && it.pinned ? NOTE_PINNED : 0), NM: hexText(it.id),
    BS: borderOf(it), ...lineStyleEntries(ctx, it),
    AP: { N: ap }, M: pdfDate(it.modified || it.created), ...authorEntry(it), Subj: hexText(annotSubject(it)), // Bluebeam groups and lists by Subject
    PMData: pmJson(it), ...fields, ...(extra || {}), ...(arc ? { RD: [m, m, m, m] } : {}),
  };
  if (it.created) dict.CreationDate = pdfDate(it.created);
  // A see-through fill, so it stays see-through when Bluebeam or Foxit redraws the markup (moved,
  // recolored, resized): Bluebeam's Fill Opacity (/FillOpacity; Bluebeam draws the fill at it alone),
  // and for Foxit, which has one Opacity (/CA), that too. Bluebeam takes /CA as the border's (and the
  // label's) opacity, so areas and volumes, measured mostly in Bluebeam, leave /CA at 100%: their border
  // and label stay full strength there (Foxit then redraws their fill solid). An invisible fill is
  // written as none. A shape that came from Bluebeam with only its fill see-through (fillApart) stays
  // that way too.
  const fo = it.fillOpacity ?? 1;
  // A hatched shape: its hatch as Bluebeam keeps one (the tile, its name and color) in place of a fill.
  const bh = fields.IC && fo > 0 && HATCH_SUBTYPES.has(fields.Subtype) && it.type !== 'count' ? bluebeamHatch(ctx, it.fillPattern, it.hatchSpec, it.fill, rot + (turnsInFile(it) ? it.angle : 0)) : null; // (turned back in a turned shape: level on the page)
  if (bh) { delete dict.IC; Object.assign(dict, bh); }
  if (fields.IC && fo <= 0) delete dict.IC;
  else if (fields.IC && fo < 1 && !bh) {
    dict.FillOpacity = +fo.toFixed(3);
    if (!BLUEBEAM_FIRST.has(it.type) && !it.fillApart && !(it.lineOpacity >= 1)) dict.CA = +fo.toFixed(3);
  }
  // A see-through line (lineOpacity): the markup's Opacity, and the fill's its own. (One set to 100%
  // is meant so: no /CA above, or Bluebeam would fade it to the fill's.)
  if (it.lineOpacity < 1 && LINE_FADES.has(it.type)) {
    dict.CA = +Math.max(0, it.lineOpacity).toFixed(3);
    if (dict.IC) dict.FillOpacity = +fo.toFixed(3);
  }
  // A text box's see-through background: Bluebeam's Fill Opacity alone (/CA is the whole box's, words too).
  if (fields.Subtype === 'FreeText' && fields.C?.length && (fo < 1 || dict.CA < 1)) dict.FillOpacity = +fo.toFixed(3);
  // A see-through highlight: its Opacity (/CA), where Bluebeam's and Foxit's own highlights keep it,
  // so they show it and keep it when they redraw the highlight.
  if (it.type === 'highlight' && (it.opacity ?? 1) < 1) dict.CA = +Math.max(0, it.opacity).toFixed(3);
  if (!dict.IC && (solidEnds(fields, it) || (it.fillKept && (fields.Subtype === 'PolyLine' || fields.IT === 'LineDimension') && ![fields.LE].flat().some((n) => SOLID_ENDS.has(n))))) dict.IC = /^#/.test(it.endFill || '') ? rgb(it.endFill) : fields.C; // (its solid ends filled in its own color, or one of theirs)
  // A shape set to Highlight (multiply): its blend mode on the markup too, where Bluebeam's Highlight
  // checkbox and other apps look, so it still multiplies when they redraw it.
  if ((it.blend || it.type === 'highlight') && fields.Subtype !== 'FreeText' && fields.Subtype !== 'Stamp') dict.BM = 'Multiply';
  onLayer(ctx, dict, ap, it, layerRefs);
  if (it.comment) dict.Contents = hexText([decode(fields.Contents), it.comment].filter(Boolean).join('\n\n'));
  if (isTextBox(it) && (it.type !== 'cloudplus' || hasCloudParts(it)) && !extra?.RD) dict.RD = rdOf(R, it.rect, it);
  else if (!dict.RD && !isTextBox(it) && ['Square', 'Circle'].includes(fields.Subtype) && edgeBoxOf(it)) dict.RD = rdOf(R, edgeBoxOf(it), it);
  // A text box on a turned sheet: its own /Rotate is the sheet's turn, as Bluebeam and Acrobat keep
  // text set upright there (so an app that redraws it keeps it reading the way it's shown).
  const sheet = (((rot || 0) % 360) + 360) % 360;
  if (isTextBox(it) && sheet) dict.Rotate = sheet;
  if (it.type === 'count') {
    // (Bluebeam's count carries its scale as /BBMeasure; its text stays the name and total)
    dict.BBMeasure = measureDict(ctx, info?.viewport?.scale || { inchesPerPt: 1 / 72, display: 'in', label: '1 in = 1 in' });
    if (it.comment) dict.Contents = hexText(`${countContents(it)}\n\n${it.comment}`);
  } else if (info?.viewport?.scale && !(it.type === 'dim' && it.text)) { // (typed words: with a scale, Bluebeam puts the length in their place)
    dict.Measure = measureDict(ctx, info.viewport.scale, { len: it.lenUnit, area: it.type === 'area' ? it.areaUnit : null, vol: it.type === 'volume' ? info.unit : null });
    // Its value shown on it (Bluebeam's "show caption"): without it, Bluebeam drops the label when it redraws.
    if (['Line', 'PolyLine', 'Polygon'].includes(fields.Subtype) || fields.IT === 'CircleDimension') dict.Cap = !it.hideLabel;
    // Its label's look, so Bluebeam redraws it as PlanMark does (left out, Bluebeam uses red 12 pt).
    if (!dict.DS) dict.DS = labelStyleOf(it);
    // (each part's length shown beside it, as well as the total: Bluebeam's own key for it)
    if (it.type === 'polylength' && it.segLabels && !it.alignment) Object.assign(dict, { RiseDrop: 0, AlignOnSegment: !it.segLevel });
    if (['area', 'volume'].includes(it.type)) dict.AlignOnSegment = true; // (as Bluebeam writes it on every one)
    if (it.type === 'volume') {
      // Its depth as Bluebeam keeps a volume's: /Depth in the scale's unit, with /DepthUnit saying which.
      const base = displayBaseUnit(it.lenUnit || info.viewport.scale.display);
      dict.Depth = +((it.depth || 0) / UNIT_IN[base]).toFixed(6);
      dict.DepthUnit = [numberFormat(ctx, ({ ft: "'", in: '"' })[base] || base, 1 / 72 / UNIT_IN[base], { FD: true })];
    }
    // Its text (/Contents) starts with its value as a plain number and unit ("40.00 ft", "1600.00 sq ft"):
    // Foxit works out a measurement's new value, when it's changed there, from the number its text
    // starts with (scaled by how much the markup changed); a name or 40'-0" there comes out 0.00.
    // Its label follows (lines apart with a carriage return, as Bluebeam writes them), and is
    // Bluebeam's /Label too, the name Bluebeam shows over the value. Its subject is /Subj alone:
    // Bluebeam doesn't draw it.
    const plain = Number.isFinite(info.value) && info.unit ? `${info.value.toFixed(2)} ${info.unit}` : '';
    const lbl = String(it.label || '').trim();
    if (plain && fields.Contents) dict.Contents = hexText([plain, lbl, it.comment].filter(Boolean).join('\r'));
    else if (lbl && fields.Contents) dict.Contents = hexText(`${lbl}\r${decode(fields.Contents)}${it.comment ? `\r\r${it.comment}` : ''}`);
    if (lbl) dict.Label = hexText(lbl);
  }
  keepLook(ctx, res, it, dict, layerOf(layerRefs, it));
  const o = ctx.obj(dict);
  o.set(PMSIG, hexText(JSON.stringify(editSig(o)))); // what it says now, to tell later what another app changed
  return o;
}

// Saved as a callout plus its clouds only when the note has its leader to the cloud (otherwise, e.g. a
// note sitting on the cloud, it stays one cloud with the text as its note, as annotFields writes it).
// Markups whose look follows Bluebeam over Foxit where the two can't both be right (see markupAnnot).
const BLUEBEAM_FIRST = new Set(['area', 'volume']);

// A hatched markup's hatch as Bluebeam keeps its own (Revu's Hatch setting): /Pattern, the tile as a
// coloured tiling pattern; /PatternName, the hatch's name; /PatternColor. The markup then has no fill
// (/IC) there, as PlanMark draws a hatch with no fill behind it. Its appearance draws the hatch as
// lines anyway (shapes.js), for every viewer; these keep it when the markup is changed in Revu.
// Null for no hatch.
const HATCH_SUBTYPES = new Set(['Square', 'Circle', 'Polygon']);
const REVU_STANDARD_HATCHES = new Set(['brick', 'diagonal brick', 'horizontal', 'vertical', 'diagonal down', 'diagonal up', 'grid', 'weave', '10% dots', '20% dots', '30% dots']);
// Revu 21's own tiles for some of them (read from files it saved): kept under their names.
const revuTile = (lines) => specId({ size: 18, scaleX: 1, scaleY: 1, lineWidth: 1, elements: lines.map(([x1, y1, x2, y2]) => ({ type: 'line', x1, y1, x2, y2 })) });
// (n dots across the tile and as many between them)
const revuDots = (n) => specId({ size: 18, scaleX: 1, scaleY: 1, lineWidth: 1, elements: Array.from({ length: n * n }, (_, i) => [i % n, Math.floor(i / n)]).flatMap(([x, y]) => [0, 0.5].map((h) => ({ type: 'dot', x: (x + h) / n, y: (y + h) / n, size: 'small' }))) });
const REVU_TILES = {
  horizontal: revuTile([[0, 0.25, 1, 0.25], [0, 0.75, 1, 0.75]]),
  vertical: revuTile([[0.25, 0, 0.25, 1], [0.75, 0, 0.75, 1]]),
  grid: revuTile([[0, 0.25, 1, 0.25], [0, 0.75, 1, 0.75], [0.25, 0, 0.25, 1], [0.75, 0, 0.75, 1]]),
  brick: revuTile([[0, 1, 1, 1], [0.5, 1, 0.5, 0.5], [0, 0.5, 1, 0.5], [0, 0.5, 0, 0], [0, 0, 1, 0], [1, 0, 1, 0.5]]),
  'diagonal up': revuTile([[0, 0, 1, 1]]),
  'diagonal down': revuTile([[0, 1, 1, 0]]),
  'diagonal brick': revuTile([[0, 0, 1, 1], [0.5, 0.5, 0, 1]]),
  '10% dots': revuDots(4), '20% dots': revuDots(6), '30% dots': revuDots(7),
  weave: revuTile([[0, 1, 0.25, 0.75], [0, 0.5, 0.5, 1], [0.5, 1, 1, 0.5], [0, 0, 0.75, 0.75], [0.25, 0.25, 0.5, 0], [0.5, 0.5, 1, 0], [1, 0.5, 0.75, 0.25]]),
};
function bluebeamHatch(ctx, pat, spec, color, rot = 0) {
  const id = hatchId(pat, spec);
  if (!id) return null;
  const s = BUILTIN_TILES[id] || cleanSpec(spec);
  const c = rgb(color);
  const t = s && tilePattern(s, c, rot);
  if (!t) return null;
  // (a built-in named as one of Revu's Standard hatches gets Revu's own tile, wider apart, once
  // Revu redraws the markup: checked in Revu 21; so ours are named apart)
  // A hatch of your own by such a name too, unless it's Revu's own tile (one from Bluebeam keeps its name).
  const label = BUILTIN_TILES[id] ? FILL_PATTERNS.find(([v]) => v === id)?.[1] || s.name : s.name;
  const std = String(label).trim().toLowerCase();
  const name = REVU_STANDARD_HATCHES.has(std) && !(!BUILTIN_TILES[id] && REVU_TILES[std] === specId(s)) ? `${label} (PlanMark)` : label;
  return { Pattern: ctx.register(ctx.flateStream(new TextEncoder().encode(t.content), t.dict)), PatternName: plainString(name), PatternColor: c };
}
// A name Bluebeam looks up by its text: plain when it can be, as Revu writes its own.
const plainString = (s) => (/^[\x20-\x7e]*$/.test(s) ? PDFString.of(s.replace(/[\\()]/g, '\\$&')) : PDFHexString.fromText(s));
const hasCloudParts = (it) => it.type === 'cloudplus' && !!it.rect && it.pts?.length > 2 && !!textBoxLeaders(it).find((l) => l.id === 'cloud');

// A text box's leaders after its first: the callout's /CL holds only one leader; the others go in
// Bluebeam's /BsiCLAux and /CLEx (annotFields). (A Cloud Callout without its clouds saved apart is one
// cloud, with no leader.)
function extraLeaders(it, rot = 0) {
  if (!isTextBox(it) || !it.rect || (it.type === 'cloudplus' && !hasCloudParts(it)) || lineless(it)) return [];
  return textBoxLeaderLines(it, rot).slice(1);
}

// A borderless text box's arrows (arrowParts) as another app left them, back into its leaders: an
// arrow deleted there takes its leader with it; one re-pointed, bent or straightened there moves the
// leader's tip or bend; a new color, width or arrowhead on them is the leaders' (they share one look).
// Read after every markup on the page, wherever the arrows sit in the file. Only for text boxes saved
// with them (/PMArrows): elsewhere a missing arrow says nothing.
function readArrows(pmAt, owners, arrows, rot) {
  const pairs2 = (v) => Array.from({ length: v.length >> 1 }, (_, j) => [v[2 * j], v[2 * j + 1]]);
  const moved = (a, b) => !!a !== !!b || (!!a && Math.hypot(a[0] - b[0], a[1] - b[1]) > 0.05);
  for (const [ref, saved] of owners) {
    const owner = pmAt.get(ref);
    if (!owner?.leaders?.length || !owner.rect) continue;
    // Each leader's arrow: by its number, then any without one (copied elsewhere) in file order.
    const list = arrows.filter((a) => a.irt === ref).sort((x, y) => x.at - y.at);
    const mine = new Map();
    const extra = []; // (arrows that are no leader's: copies made there, each a new leader)
    for (const a of list) { if (a.k != null && a.k < owner.leaders.length && !mine.has(a.k)) mine.set(a.k, a.d); else if (a.k != null) extra.push(a); }
    const loose = list.filter((a) => a.k == null); // (a copy keeping a number takes no other leader's place)
    for (let k = 0; k < owner.leaders.length && loose.length; k++) if (!mine.has(k)) mine.set(k, loose.shift().d);
    const fresh = [...extra, ...loose].sort((x, y) => x.at - y.at)
      .map((a) => ({ d: a.d, v: nums(a.d, 'Vertices') })).filter((a) => a.v?.length >= 4)
      // (a copy pasted in place, right on top of another arrow, is that arrow twice: no new leader)
      .filter((a, i, all) => ![...mine.values(), ...all.slice(0, i).map((b) => b.d)].some((d) => {
        const v = d === a.d ? null : nums(d, 'Vertices');
        return v?.length === a.v.length && v.every((n, j) => Math.abs(n - a.v[j]) <= 0.5);
      }))
      .map((a) => ({ L: { id: uid() }, p: pairs2(a.v) }));
    const read = [...owner.leaders.map((L, k) => {
      const d = mine.get(k);
      if (!d) return null; // (deleted there)
      const v = nums(d, 'Vertices');
      if (!(v?.length >= 4)) return { L, p: null };
      return { L, p: pairs2(v) };
    }), ...fresh];
    // Where each leader would bend, with its tip as the file has it now (the box may have moved there
    // with it): a bend at a different place was set there.
    const tips = read.filter(Boolean).map(({ L, p }) => (p ? { ...L, tip: p[p.length - 1] } : L));
    const drawn = textBoxLeaderLines({ ...owner, leaders: tips.map(({ knee, ...L }) => L), firstLeader: undefined }, rot);
    let changed = read.some((r) => !r) || fresh.length > 0;
    const kept = read.filter(Boolean).map(({ L, p }, j) => {
      if (!p) return L;
      const tip = p[p.length - 1];
      const bend = p.length >= 3 ? p[p.length - 2] : null;
      const auto = drawn[j]?.path?.[drawn[j].path.length - 1];
      // (a straight arrow, or one bent where it would bend anyway: no bend of its own. Within 2 pt:
      // Bluebeam, saving a callout's edited text, lays its box out again a point or so off.)
      const knee = bend && auto && Math.hypot(bend[0] - auto[0], bend[1] - auto[1]) > 2 ? bend : null;
      if (!moved(tip, L.tip) && !moved(knee, L.knee || null)) return L;
      changed = true;
      const out = { ...L, tip };
      if (knee) out.knee = knee; else delete out.knee;
      return out;
    });
    if (changed) { owner.leaders = kept; delete owner.firstLeader; }
    // Their look (as saved, all alike): each of color, width, end and line style changed on any arrow
    // there (against the look saved, not the text box's as edited there) is the callout's; the first
    // arrow so changed, in leader order, where they differ.
    const ds = [...mine.keys()].sort((x, y) => x - y).map((k) => mine.get(k));
    if (!ds.length) continue;
    const first = (f) => { for (const d of ds) { const v = f(d); if (v !== undefined) return v; } return undefined; };
    const c = first((d) => { const h = hexColor(nums(d, 'C')); return h && rgb(h).some((x, j) => Math.abs(x - rgb(saved.color)[j]) > 0.004) ? h : undefined; });
    if (c) {
      if (!owner.textColor) owner.textColor = saved.color; // (its words keep their color)
      owner.color = c;
    }
    const w = first((d) => { const v = d.lookupMaybe(N('BS'), PDFDict)?.lookupMaybe(N('W'), PDFNumber)?.asNumber(); return Number.isFinite(v) && v > 0 && Math.abs(v - (saved.width || 0)) > 0.01 ? v : undefined; });
    if (w !== undefined) owner.width = w;
    // (compared as PlanMark ends: a Circle filled or not is a Dot or a Circle)
    const end = first((d) => { const n = leNames(d); if (n.length !== 2) return undefined; // (no /LE: no end marks, the PDF standard's)
      const e = endFromPdf(n[1], d, 1); return e !== (saved.leaderEnd || 'closed') ? e : undefined; });
    if (end !== undefined) owner.leaderEnd = end;
    // Line style: Bluebeam's own (/LineStyle) put on, changed or taken off, or dashed there or made
    // solid (/BS /S /D and its /D, against the dashes saved).
    const look = first((d) => {
      // (a /LineStyle PlanMark can draw; a solid one ([flag, [0]]), /LineStyle null or none at all: the
      // arrow's /BS says whether it's dashed or solid)
      const raw = d.lookup(N('LineStyle'));
      const lt = raw instanceof PDFArray ? lineTypeFromBluebeam(d, owner.width || 1) : null;
      if (lt) return sameSpec(plainSpec(raw), saved.ls) ? undefined : { lt };
      const bs = d.lookupMaybe(N('BS'), PDFDict);
      const D = String(bs?.get(N('S')) || '') === '/D' ? nums(bs, 'D') || [3] : null;
      const was = saved.dash || null;
      const same = !saved.ls && !D === !was && (!D || (D.length === was.length && D.every((n, j) => Math.abs(n - was[j]) < 0.01)));
      return same ? undefined : { D };
    });
    if (look?.lt) {
      Object.assign(owner, look.lt); delete owner.lineDash; delete owner.lineScale;
    } else if (look) {
      const { D } = look;
      delete owner.linePattern; delete owner.lineScale;
      if (D && D.some((n) => n > 0) && D.every((n) => n >= 0)) { owner.lineStyle = 'dashed'; owner.lineDash = D; } else { owner.lineStyle = 'solid'; delete owner.lineDash; }
    }
  }
}
// Two plain /LineStyle specs the same (numbers within 0.001).
function sameSpec(a, b) {
  if (Array.isArray(a) || Array.isArray(b)) return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((x, i) => sameSpec(x, b[i]));
  if (typeof a === 'number' && typeof b === 'number') return Math.abs(a - b) < 0.001;
  return (a ?? null) === (b ?? null);
}

// A count's markers after the first, each its own Bluebeam count item (Polygon /IT /PolygonCount)
// grouped under the first, which carries PlanMark's data. Marked /PMReply, so PlanMark takes them off
// again when the file opens.
function countParts(ctx, it, rot, items, leadRef, layerRefs, res, lead) {
  if (it.type !== 'count' || !(it.pts?.length > 1)) return [];
  return it.pts.slice(1).map((_, k) => {
    const i = k + 1;
    const { ap, R } = appearance(ctx, res, it, rot, items, `marker:${i}`, layerOf(layerRefs, it));
    const d = {
      Type: 'Annot', Subtype: 'Polygon', IT: 'PolygonCount', Rect: R, F: 4 | (it.hidden ? 2 : 0) | (it.locked ? 128 : 0), NM: hexText(`${it.id}-n${i}`),
      Vertices: countMarker(it, i), C: rgb(it.color), IC: rgb(it.color), CountStyle: it.countStyle || 'Circle', MeasurementTypes: 128, NumCounts: it.pts.length,
      BS: borderOf(it),
      AP: { N: ap }, M: pdfDate(it.modified || it.created), ...authorEntry(it), Subj: lead.get(N('Subj')),
      Contents: lead.get(N('Contents')), BBMeasure: lead.get(N('BBMeasure')),
      IRT: leadRef, RT: 'Group', PMReply: true,
    };
    onLayer(ctx, d, ap, it, layerRefs);
    return { ref: ctx.register(ctx.obj(d)), name: `${it.id}-n${i}` };
  });
}

// A Cloud Callout's clouds, each its own cloud markup grouped under the note's callout (lead).
// Marked /PMReply: their data is in the lead's /PMData, so PlanMark takes them off again when the
// file opens (and doesn't list them as other apps' markups).
// A Cloud+ cloud's /NM: the one Bluebeam gave it, if it came from Bluebeam (kept for that markup only:
// a copy has an id of its own and names its clouds after it), else the markup's id and the cloud's place.
function cloudParts(ctx, it, rot, items, leadRef, layerRefs, res) {
  if (!hasCloudParts(it)) return [];
  const names = cloudNames(it); // (each cloud's own name: its /NM, and its entry in the group's list)
  return [it.pts, ...(it.clouds || [])].filter((c) => c?.length > 2).map((c, i) => {
    const one = { ...it, pts: c, clouds: [], rect: null };
    const { ap, R } = appearance(ctx, res, one, rot, items, 'clouds', layerOf(layerRefs, it));
    const d = {
      Type: 'Annot', Subtype: 'Polygon', Rect: R, F: 4 | (it.hidden ? 2 : 0) | (it.locked ? 128 : 0), NM: hexText(names[i]), PMPart: i,
      Vertices: c.flat(), C: rgb(it.color), BE: cloudyOf(it), IT: 'PolygonCloud', ITEx: 'PolyText', // (Bluebeam's Cloud+ cloud)
      ...(it.cloudFill && (it.cloudFillOpacity ?? 1) > 0 ? (bluebeamHatch(ctx, it.cloudFillPattern, it.cloudHatchSpec, it.cloudFill, rot)
        || { IC: rgb(it.cloudFill), ...((it.cloudFillOpacity ?? 1) < 1 ? { ...(it.fillApart ? {} : { CA: +it.cloudFillOpacity.toFixed(3) }), FillOpacity: +it.cloudFillOpacity.toFixed(3) } : {}) }) : {}), // (as markupAnnot)
      BS: borderOf(one), ...lineStyleEntries(ctx, it),
      AP: { N: ap }, M: pdfDate(it.modified || it.created), ...authorEntry(it), Subj: hexText(annotSubject(it)),
      IRT: leadRef, RT: 'Group', PMReply: true,
    };
    onLayer(ctx, d, ap, it, layerRefs);
    return { ref: ctx.register(ctx.obj(d)), name: names[i] };
  });
}

// A borderless text box's leaders, each an arrow of its own (a PolyLine from the box to its tip, its end
// there) grouped under the text box (lead), as Bluebeam's own users draw a callout with no box border:
// each keeps its line when another app redraws it. Marked /PMReply: their data is in the lead's
// /PMData, so PlanMark takes them off again when the file opens (a tip moved there is read back).
function arrowParts(ctx, it, rot, items, leadRef, layerRefs, res) {
  if (!hasArrowParts(it) && !(ownBoxShape(it) && it.leaders?.length)) return [];
  const line = leaderLine(it);
  return textBoxLeaderLines(it, rot).map((L, i) => {
    const { ap, R } = appearance(ctx, res, it, rot, items, `leader:${i}`, layerOf(layerRefs, it));
    const end = pdfEnd(L.end);
    const d = {
      Type: 'Annot', Subtype: 'PolyLine', Rect: R, F: 4 | (it.hidden ? 2 : 0) | (it.locked ? 128 : 0), NM: hexText(`${it.id}-l${i}`),
      Vertices: [...L.path, L.tip].flat().map((n) => Math.round(n * 1e6) / 1e6), C: rgb(it.color), LE: ['None', end], ...(SOLID_ENDS.has(end) && L.end !== 'circle' && it.endFill !== 'none' ? { IC: rgb(it.endFill || it.color) } : {}), ...ownEnds(['none', L.end]),
      BS: borderOf(line), ...lineStyleEntries(ctx, line), ...(it.lineOpacity < 1 ? { CA: +Math.max(0, it.lineOpacity).toFixed(3) } : {}),
      AP: { N: ap }, M: pdfDate(it.modified || it.created), ...authorEntry(it), Subj: hexText(annotSubject(it)),
      IRT: leadRef, RT: 'Group', PMReply: true, PMLeader: i, PMOf: hexText(it.id),
    };
    onLayer(ctx, d, ap, it, layerRefs);
    const o = ctx.obj(d);
    o.set(PMSIG, hexText(JSON.stringify(editSig(o))));
    return { ref: ctx.register(o), name: `${it.id}-l${i}` };
  });
}
// A text box's leaders' line, as it is with the box's border on (a box without one has 1 point leaders).
const leaderLine = (it) => ({ ...it, noBox: false, ...(it.width > 0 ? {} : { width: 1 }) });
// A leader as a line of its own, as its arrow in the file is.
const arrowItem = (it, L) => {
  const { width, lineStyle, linePattern, lineDash, lineScale } = leaderLine(it);
  return JSON.parse(JSON.stringify({ type: 'polyline', pts: [...L.path, L.tip], startEnd: 'none', endEnd: L.end, color: it.color, width, lineStyle, linePattern, lineDash, lineScale,
    lineOpacity: it.lineOpacity, endSize: it.endSize, endFill: it.endFill, layer: it.layer, layerKey: it.layerKey, author: it.author, created: it.created, modified: it.modified, hidden: it.hidden, locked: it.locked }));
};

// ---------- text boxes of shapes only PlanMark has ----------
//
// A circle, diamond, triangle, hexagon, octagon, rounded box or detail bubble drawn inside a text box is
// PlanMark's own (shapes.js ownBoxShape): saved as one text box, Bluebeam and Foxit show its drawing but
// draw a plain rectangle once it's moved or edited there. So it's saved as markups each of them knows,
// grouped (shapes.js boxShapePieces): the outline, a detail bubble's line across, the words (text boxes
// with no border) and an arrow per leader (arrowParts). The first words lead the group and carry the
// markup's data (/PMData, its replies, columns and pay item: once, so nothing counts twice); the others
// are marked /PMReply, and /PMShape says which part each is. readShapes makes them one text box again.
// (One whose words are kept as another computer drew them, in a font not here, stays as it was: keepLook.)
function savedPieces(res, it, rot) {
  if (!ownBoxShape(it)) return null;
  const k = res.looks?.byId.get(it.id);
  if (k && k.print === lookPrint(it) && !textFont(it)?.startsWith('fam:')) return null;
  return boxShapePieces(it, rot);
}
function shapeParts(ctx, res, it, pieces, rot, items, leadRef, layerRefs) {
  return [['outline', pieces.outline], ['divider', pieces.divider], ['words2', pieces.words[1]]].filter(([, x]) => x).map(([part, x]) => {
    const name = `${it.id}-${part}`;
    const d = markupAnnot(ctx, res, { ...x, id: name }, rot, items, layerRefs);
    d.delete(PM);
    for (const [k, v] of Object.entries({ IRT: leadRef, RT: 'Group', PMReply: true, PMShape: part, PMOf: hexText(it.id) })) d.set(N(k), ctx.obj(v));
    return { ref: ctx.register(d), name };
  });
}
const isOwnPart = (d) => !d.has(PM) && d.has(PMREPLY) && (d.has(PMSHAPE) || d.has(N('PMLeader')));
// Finds the markup each part belongs to now (its ref, or null when it's in none any more): the one its
// /IRT names; or, where another app put the whole group in a larger one and named that one's first
// markup instead, the one in the same group it was saved with (/PMOf).
function partHomes(annots) {
  const at = new Map();
  for (let i = 0; i < annots.size(); i++) { const d = annots.lookupMaybe(i, PDFDict); if (d) at.set(String(annots.get(i)), { ref: annots.get(i), d }); }
  const rootOf = (d) => { let r = null; for (let n = 0; n < 32 && isGroupLink(d); n++) { r = String(d.get(N('IRT'))); d = at.get(r)?.d; } return r; };
  const leads = [...at.values()].filter(({ d }) => d.has(PM) && (d.has(PMSHAPE) || d.has(N('PMArrows'))));
  return (ref) => {
    const { d } = at.get(String(ref));
    if (!isGroupLink(d)) return null;
    const up = String(d.get(N('IRT')));
    const lead = leads.find((l) => String(l.ref) === up);
    const of = text(d, 'PMOf');
    if (!of) return at.has(up) ? at.get(up).ref : null; // (saved before parts said whose they are)
    if (lead && parsePM(lead.d)?.id === of) return lead.ref; // (not another one it was grouped with there)
    const root = rootOf(d);
    const mine = leads.filter((l) => (String(l.ref) === root || rootOf(l.d) === root) && parsePM(l.d)?.id === of);
    return mine.length === 1 ? mine[0].ref : null;
  };
}

// The affine map (a 2 x 2 and a shift) nearest to taking points a to b, and how far off it leaves the
// worst of them; null for points in a line.
function affineOf(a, b) {
  const mid = (p) => [0, 1].map((k) => p.reduce((t, q) => t + q[k], 0) / p.length);
  const [ma, mb] = [mid(a), mid(b)];
  let [xx, xy, yy, ux, uy, vx, vy] = [0, 0, 0, 0, 0, 0, 0];
  a.forEach((p, i) => {
    const [x, y, u, v] = [p[0] - ma[0], p[1] - ma[1], b[i][0] - mb[0], b[i][1] - mb[1]];
    xx += x * x; xy += x * y; yy += y * y; ux += u * x; uy += u * y; vx += v * x; vy += v * y;
  });
  const det = xx * yy - xy * xy;
  if (!(det > 1e-9)) return null;
  const m = [(ux * yy - uy * xy) / det, (uy * xx - ux * xy) / det, (vx * yy - vy * xy) / det, (vy * xx - vx * xy) / det];
  const off = Math.max(...a.map((p, i) => Math.hypot(m[0] * (p[0] - ma[0]) + m[1] * (p[1] - ma[1]) + mb[0] - b[i][0], m[2] * (p[0] - ma[0]) + m[3] * (p[1] - ma[1]) + mb[1] - b[i][1])));
  return { m, from: ma, to: mb, off };
}
// Where a shape's box is, from its outline moved, stretched or turned elsewhere: { rect, angle }, or null
// when it's no longer that shape (a corner moved, skewed).
function boxFromOutline(it, was, now) {
  if (was.type === 'ellipse') return now.type === 'ellipse' ? { rect: now.rect, angle: now.angle || 0 } : null;
  if (now.pts?.length !== was.pts.length || now.bend) return null;
  const f = affineOf(was.pts, now.pts);
  if (!f || f.off > 0.25) return null;
  const a = ((it.angle || 0) * Math.PI) / 180;
  const [c, s] = [Math.cos(a), Math.sin(a)];
  // (the map as seen along the box's own sides: a stretch each way, then a turn)
  const [p, q, r, t] = f.m;
  const along = [p * c + q * s, r * c + t * s]; // where a step along the box's width goes
  const up = [-p * s + q * c, -r * s + t * c];
  const [sx, sy] = [Math.hypot(...along), Math.hypot(...up)];
  if (!(sx > 0.01 && sy > 0.01) || Math.abs(along[0] * up[0] + along[1] * up[1]) > 0.01 * sx * sy || along[0] * up[1] - along[1] * up[0] <= 0) return null;
  const angle = (Math.atan2(along[1], along[0]) * 180) / Math.PI;
  const m = [(it.rect[0] + it.rect[2]) / 2 - f.from[0], (it.rect[1] + it.rect[3]) / 2 - f.from[1]];
  const mid = [p * m[0] + q * m[1] + f.to[0], r * m[0] + t * m[1] + f.to[1]];
  const [w, h] = [((it.rect[2] - it.rect[0]) * sx) / 2, ((it.rect[3] - it.rect[1]) * sy) / 2];
  return { rect: [mid[0] - w, mid[1] - h, mid[0] + w, mid[1] + h], angle: Math.abs(angle - (it.angle || 0)) < 0.05 ? it.angle || 0 : Math.round(angle * 1000) / 1000 };
}

const WORD_KEYS = ['text', 'rich', 'fontSize', 'font', 'bold', 'italic', 'underline', 'textColor', 'textAlign', 'vAlign', 'pad', 'lh'];
const LINE_KEYS = ['lineStyle', 'linePattern', 'lineDash', 'lineScale'];
const sameValue = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
// The text box with what another app changed on its parts (was: as saved, now: as the file has them, by
// part), or null when they no longer make one of its kind: a part deleted, moved off by itself, given a
// look of its own.
function shapeWith(it, was, now, rot) {
  const next = structuredClone(it);
  const put = (k, v) => { if (v === undefined || v === null) delete next[k]; else next[k] = v; };
  const [lead0, lead] = [was.words[0], now.words[0]];
  if ((was.outline && !now.outline) || (was.divider && !now.divider) || was.words.some((_, i) => !now.words[i])) return null;
  if (now.words.some((w) => w.fill || !w.noBox || w.boxShape || w.leaders?.length)) return null; // (the words' box given a look of its own)
  const mid = (r) => [(r[0] + r[2]) / 2, (r[1] + r[3]) / 2];
  const apart = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
  // Where it is: by its outline (with none, by its words).
  const o0 = was.outline;
  const o = now.outline;
  if (o0) {
    if (!sameValue(o0.type === 'ellipse' ? [o0.rect, o0.angle] : o0.pts, o.type === 'ellipse' ? [o.rect, o.angle] : o.pts)) {
      const b = boxFromOutline(it, o0, o);
      if (!b) return null;
      next.rect = b.rect;
      put('angle', b.angle || null);
      delete next.firstLeader;
      if (next.boxH && Math.abs(b.rect[3] - b.rect[1] - (it.rect[3] - it.rect[1])) > 0.05) next.boxH = b.rect[3] - b.rect[1];
    }
    // Its line and fill.
    if (o.color !== o0.color) {
      if (!next.textColor) next.textColor = lead.textColor || it.color; // (its words keep their color)
      next.color = o.color;
    }
    if (o0.lineStyle === 'none' ? o.lineStyle !== 'none' : o.width !== o0.width) { next.width = o.width; if (o0.lineStyle === 'none') delete next.noBox; }
    if (o.lineStyle === 'none' && o0.lineStyle !== 'none') next.noBox = true;
    else if (LINE_KEYS.some((k) => !sameValue(o[k], o0[k]))) for (const k of LINE_KEYS) put(k, o[k]);
    for (const k of ['fill', 'fillOpacity', 'fillPattern', 'hatchSpec', 'lineOpacity', 'blend']) if (!sameValue(o[k], o0[k])) put(k, o[k]);
    if (o.comment) next.comment = [it.comment, o.comment].filter(Boolean).join('\n\n');
  } else {
    const [a, b] = [mid(lead0.rect), mid(lead.rect)];
    if (apart(a, b) > 0.05) next.rect = it.rect.map((v, i) => v + b[i % 2] - a[i % 2]);
  }
  // Its words.
  const edited = was.words.some((w, i) => w.text !== now.words[i].text);
  if (!was.divider) { for (const k of WORD_KEYS) if (!sameValue(lead[k], lead0[k])) put(k, lead[k]); } else {
    // (a detail bubble's two lines have one look, centred)
    for (const k of ['fontSize', 'font', 'bold', 'italic', 'textColor']) {
      if (now.words.every((w, i) => sameValue(w[k], was.words[i][k]))) continue;
      if (now.words.some((w) => !sameValue(w[k], lead[k]))) return null;
      put(k, lead[k]);
    }
    if (now.words.some((w) => w.rich || w.underline || w.textAlign !== 'center')) return null;
    if (edited) {
      const of = (part) => now.words.find((_, i) => was.words[i].part === part)?.text ?? '';
      if (of('top').includes('\n')) return null;
      next.text = `${of('top')}\n${of('bottom')}`.replace(/\n$/, '');
      delete next.rich;
    }
  }
  for (const k of ['hidden', 'locked', 'subject']) if (!sameValue(lead[k], lead0[k])) put(k, lead[k]);
  if (o && o.subject !== o0.subject && lead.subject === lead0.subject) next.subject = o.subject;
  // Those parts still where, and drawn as, this text box has them.
  // (words by the middle of their box, 2.5 points: an app lays a text box out again a point or two off;
  // retyped there, the box may have grown with them. Its height is the words' own, a line more or less
  // where they wrap differently, which moves its middle by half of that)
  const want = boxShapePieces(next, rot);
  const turned = (a, b) => Math.abs((((a || 0) - (b || 0) + 540) % 360) - 180);
  const tall = (r) => r[3] - r[1] + r[2] - r[0];
  const inside = (p) => p[0] > next.rect[0] && p[0] < next.rect[2] && p[1] > next.rect[1] && p[1] < next.rect[3];
  for (const [i, w] of now.words.entries()) {
    const x = want.words.find((y) => y.part === was.words[i].part);
    if (!x) continue; // (its words all deleted there)
    if (turned(w.angle, x.angle) > 1 || (apart(mid(w.rect), mid(x.rect)) > 2.5 + Math.abs(tall(w.rect) - tall(x.rect)) / 2 && !(edited && inside(mid(w.rect))))) return null;
  }
  if (now.divider) {
    const [a, b] = [now.divider, want.divider];
    const near = (p, q) => a.pts?.length === 2 && apart(a.pts[0], p) < 3 && apart(a.pts[1], q) < 3;
    if (!(near(...b.pts) || near(b.pts[1], b.pts[0])) || a.color !== b.color || Math.abs(a.width - b.width) > 0.01 || (a.lineStyle || 'solid') !== 'solid') return null;
  }
  const dates = [[o0, o], [was.divider, now.divider], ...was.words.map((w, i) => [w, now.words[i]])].filter(([a, b]) => a && b.modified !== a.modified).map(([, b]) => b.modified).sort();
  if (dates.length) next.modified = dates[dates.length - 1];
  return next;
}
// Those text boxes read back from their parts as the file has them now. Changed there into something
// that isn't one of them any more, they stay the markups they are there (grouped, if they still are),
// the words with everything the text box had (its id, replies, columns, pay item).
function readShapes(pmAt, owners, bits, { arrows, arrowOwners, found, looks }, rot) {
  const asNow = (x, d) => { const c = structuredClone(x); try { applyOutsideEdits(c, d, decode(d.get(PMSIG)), rot); } catch { /* as saved */ } return c; };
  for (const [ref, d] of owners) {
    const it = pmAt.get(ref);
    const was = boxShapePieces(it, rot);
    const mine = bits.filter((b) => b.of === ref);
    const bit = (part) => mine.find((b) => b.part === part)?.d;
    const now = { outline: null, divider: null, words: [asNow(was.words[0], d)] };
    for (const k of ['outline', 'divider']) if (was[k] && bit(k)) now[k] = asNow(was[k], bit(k));
    if (was.words[1] && bit('words2')) now.words.push(asNow(was.words[1], bit('words2')));
    const next = shapeWith(it, was, now, rot);
    const replace = (x) => { for (const k of Object.keys(it)) delete it[k]; Object.assign(it, x); };
    // (a part copied inside its group there: a markup of its own beside the text box)
    const spare = mine.filter((b, i) => mine.findIndex((x) => x.part === b.part) !== i && (b.part === 'words2' ? was.words[1] : was[b.part])).map((b) => asNow(b.part === 'words2' ? was.words[1] : was[b.part], b.d));
    const { page, group } = it;
    const extra = [...spare];
    if (next) {
      const name = it.subject;
      replace(next);
      if (it.subject === was.words[0].subject && name === undefined) delete it.subject;
      // (each from its own annotation: a detail bubble's bottom line is the only one once its top is cleared)
      for (const w of boxShapePieces(it, rot).words) { const at = was.words[1] && w.part === was.words[1].part ? bit('words2') : d; if (at) rememberLook(w, at, looks, it); }
    } else {
      const lines = textBoxLeaderLines(it, rot);
      const own = arrows.filter((a) => a.irt === ref && (lines[a.k] || nums(a.d, 'Vertices')?.length >= 4)).map((a) => asNow(arrowItem(it, lines[a.k] || lines[0]), a.d));
      const name = it.subject;
      const words = { ...now.words[0], page, id: it.id };
      if (name === undefined && words.subject === was.words[0].subject) delete words.subject;
      delete words.part;
      extra.unshift(...[now.words[1], now.divider, now.outline].filter(Boolean));
      extra.push(...own);
      replace(words);
      arrowOwners.delete(ref);
      rememberLook(it, d, looks);
    }
    if (!extra.length) continue;
    const g = group || `shape-${uid()}`;
    it.group = g;
    const { layer, layerKey, author } = it;
    const parts = extra.map((x) => {
      const y = { ...x };
      for (const k of [...PART_DROP, 'part']) delete y[k];
      if (x.comment && x.type !== 'text') y.comment = x.comment;
      return { ...y, id: uid(), page, group: g, ...(layer ? { layer } : {}), ...(layerKey ? { layerKey } : {}), ...(author !== undefined ? { author } : {}), ...(x.hidden ? { hidden: true } : {}), ...(x.locked ? { locked: true } : {}) };
    });
    found.splice(found.indexOf(it) + 1, 0, ...parts); // (read back to front: under the words)
  }
}

// Fonts and stamp artwork shared by every appearance in a document.
// primLooks: the kept drawings markups are drawn with (see textBoxPrims): none when saving (keepLook
// puts the kept drawing itself in), the document's when flattening or printing (undefined: the app's
// document in front).
async function makeRes(doc, items, getAsset, primLooks) {
  const res = {
    font: await doc.embedFont(StandardFonts.Helvetica),
    bold: await doc.embedFont(StandardFonts.HelveticaBold),
    xobjs: new Map(),
    primLooks,
  };
  // Italic faces only when a markup uses them (a pdf-lib font is written even if unused).
  res.byKey = { Helv: res.font, HelvB: res.bold };
  // (a word made italic inside a text box counts: each run of the text, not just the box)
  const looks = items.flatMap((i) => (i.text != null ? textRuns(i) : [{ b: !!i.bold, i: !!i.italic }]));
  if (looks.some((r) => r.i && !r.b)) res.byKey.HelvI = await doc.embedFont(StandardFonts.HelveticaOblique);
  if (looks.some((r) => r.i && r.b)) res.byKey.HelvBI = await doc.embedFont(StandardFonts.HelveticaBoldOblique);
  // Text boxes in Times or Courier: the faces they use, as standard PDF fonts (every viewer has them,
  // Bluebeam and Foxit included, so the text looks the same there without a font file).
  // An installed font is put in the file (only the letters used, or whole where its licence asks),
  // so the text looks the same on a computer without it. These come first: a family that can't be
  // read or put in drops to a standard font (shapes.js textFont) before anything is laid out, so the
  // saved text is laid out in the font it's drawn in.
  res.own = new Map(); // 'fam:<family>' -> its resource names' start (PMFont0, PMFont1…)
  res.faces = {}; // resource name -> the installed face in it (fonts.js loadFace)
  const ownItems = items.filter((i) => i.text != null && String(i.font || '').startsWith('fam:'));
  if (ownItems.length) await installedFontsReady();
  for (const i of ownItems) {
    for (const r of textRuns(i)) {
      const fam = textFont(i);
      if (!fam?.startsWith('fam:')) break;
      if (!res.own.has(fam)) res.own.set(fam, `PMFont${res.own.size}`);
      const k = faceKeyIn(res, fam, r.b, r.i);
      if (k in res.byKey) continue;
      res.byKey[k] = null; // (tried once)
      const face = await loadFace(fam.slice(4), r.b, r.i);
      if (!face) break; // (told, and drawn in a standard font)
      try {
        doc.registerFontkit(self.fontkit);
        res.byKey[k] = await doc.embedFont(face.bytes, { subset: !face.noSubset });
        res.faces[k] = face;
      } catch (err) { console.warn('Font not embedded', fam, err); markUnusable(fam.slice(4), 'couldn\'t be put in the PDF'); break; }
    }
  }
  // Letters an installed font lacks: from Arimo (bundled, free to embed), "?" where it lacks them
  // too; the app is told which. Read before layout, so the pieces are measured as they're drawn.
  for (const i of ownItems) {
    const fam = textFont(i);
    if (!fam?.startsWith('fam:')) continue;
    for (const r of textRuns(i)) {
      await loadFallback(r.b, r.i);
      const runs = coverageRuns(String(r.t).replace(/\r/g, '').replace(/\t/g, '    '), fam.slice(4), r.b, r.i);
      const fbRuns = runs.filter((x) => x.src === 'fb');
      if (!fbRuns.length) continue;
      const k = `PMFb${r.b ? 'B' : ''}${r.i ? 'I' : ''}`;
      if (!res.byKey[k]) {
        const fb = await loadFallback(r.b, r.i);
        if (fb) { doc.registerFontkit(self.fontkit); res.byKey[k] = await doc.embedFont(fb.bytes, { subset: true }); res.faces[k] = { ...fb, fallback: true }; }
      }
      const lost = [...new Set(fbRuns.flatMap((x) => x.lost))];
      const moved = [...new Set(fbRuns.flatMap((x) => [...x.s]).filter((ch) => ch !== '?' || !lost.length))].filter((ch) => ch.trim());
      const name = fam.slice(4);
      if (moved.length) fontProblem(`Some characters (${moved.join(' ')}) aren't in ${name}: they're drawn in Arimo, PlanMark's Helvetica look-alike.`);
      if (lost.length) fontProblem(`Some characters (${lost.join(' ')}) aren't in ${name} or in Arimo, so they're shown and saved as "?".`);
    }
  }
  // Standard faces (Times, Courier) for every text box in them, installed fonts that dropped out too.
  for (const i of items) {
    const fam = i.text != null && textFont(i);
    if (!fam || fam.startsWith('fam:')) continue;
    for (const r of textRuns(i)) {
      const k = pdfFaceKey(fam, r.b, r.i);
      if (!res.byKey[k]) res.byKey[k] = await doc.embedFont(StandardFonts[FACE_NAMES[fam][(r.b ? 1 : 0) + (r.i ? 2 : 0)]]);
    }
  }
  for (const k of Object.keys(res.byKey)) if (!res.byKey[k]) delete res.byKey[k];
  // Review stamps: their letters are outlines from the stamp fonts (stampfonts.js), loaded first.
  // If one can't be read, no PDF is written: another font standing in would make the stamp look
  // different in other apps than on screen (and characters it lacks differ too).
  const forms = items.filter((i) => i.type === 'stamp' && i.kind === 'form');
  if (forms.length && !(await loadStampFonts(forms.flatMap(formFaces)))) {
    const err = new Error('The fonts review stamps are drawn in couldn\'t be loaded (PlanMark\'s vendor/fonts folder), so the PDF wasn\'t written: its review stamps would look different elsewhere. Try again; if it keeps happening, reinstall PlanMark.');
    err.stampFonts = true;
    throw err;
  }
  const ids = [...new Set([...items.filter((i) => i.type === 'stamp' && i.kind !== 'text' && i.asset).map((i) => i.asset),
    ...(primLooks === null ? [] : items.map((i) => keptAssetOf(i, primLooks)?.asset).filter(Boolean))])];
  for (const id of ids) {
    const a = getAsset?.(id);
    // A Snapshot still being trimmed: saved once it is, so what's outside its area never goes into
    // the file (the quick copy only hides it), and its drawing and stored copy come from the same bytes.
    if (a?.pending) await a.pending;
    const bytes = a?.bytes;
    if (!bytes) continue;
    try {
      let x;
      if (a.kind === 'pdf') {
        // Embed only the page's visible area (its crop box), as it's shown on screen: a signature
        // saved as a PDF is often a small crop of a whole Letter page.
        const src = await PDFDocument.load(bytes, { ignoreEncryption: true, updateMetadata: false });
        const page = src.getPage(0);
        const cb = page.getCropBox();
        x = { ref: await embedArtwork(doc, page, cb, a, bytes), w: cb.width, h: cb.height, rot: (((page.getRotation().angle % 360) + 360) % 360) };
      } else {
        const img = a.kind === 'png' ? await doc.embedPng(bytes) : await doc.embedJpg(bytes);
        x = { ref: img.ref, w: 1, h: 1 };
      }
      res.xobjs.set(id, { ...x, name: `PMS${res.xobjs.size}`, asset: a, bytes, stored: await squeezed(a, 'storedZ', bytes, () => bytes) });
    } catch (err) { console.warn('Stamp artwork could not be embedded', a.name, err); }
  }
  return res;
}

// A PDF stamp's artwork as a form (what pdf-lib's embedPage makes: the page's drawing, cut to `cb`).
// Its drawing is compressed once per artwork and kept (squeezed), and by the browser, off the page:
// pdf-lib compressed it again at every save, and a Snapshot of a busy sheet is a lot of drawing, so
// each autosave stopped PlanMark for a moment per snapshot on the file.
// bytes: the artwork's PDF as read for this save.
async function embedArtwork(doc, page, cb, a, bytes) {
  // (only its resources are copied over: the page itself, its drawing and the rest of its file aren't needed)
  const { Contents, Resources } = page.node.normalizedEntries();
  const res = Resources ? PDFObjectCopier.for(page.doc.context, doc.context).copy(Resources) : doc.context.obj({});
  const z = await squeezed(a, 'formZ', bytes, () => {
    const parts = [];
    for (let i = 0; i < (Contents?.size() || 0); i++) {
      const st = Contents.lookup(i);
      if (!st) continue;
      parts.push(st instanceof PDFRawStream ? decodePDFRawStream(st).decode() : st.getUnencodedContents(), Uint8Array.of(10));
    }
    const all = new Uint8Array(parts.reduce((n, c) => n + c.length, 0));
    let o = 0;
    for (const c of parts) { all.set(c, o); o += c.length; }
    return all;
  });
  const dict = { Type: 'XObject', Subtype: 'Form', FormType: 1, BBox: [cb.x, cb.y, cb.x + cb.width, cb.y + cb.height], Matrix: [1, 0, 0, 1, -cb.x, -cb.y], Resources: res };
  return doc.context.register(z.zipped ? doc.context.stream(z.bytes, { ...dict, Filter: 'FlateDecode' }) : doc.context.flateStream(z.bytes, dict));
}

// Bytes made from an artwork's `src` bytes (make()), compressed, kept on it under `key` for as long
// as those are its bytes. { bytes, zipped }: zipped false where the browser can't compress (then
// pdf-lib does, as before).
async function squeezed(a, key, src, make) {
  if (a[key]?.of === src) return a[key];
  const raw = make();
  let out = { bytes: raw, zipped: false, of: src };
  if (typeof CompressionStream === 'function') {
    try {
      const z = new Uint8Array(await new Response(new Blob([raw]).stream().pipeThrough(new CompressionStream('deflate'))).arrayBuffer());
      out = { bytes: z, zipped: true, of: src };
    } catch { /* (pdf-lib compresses it) */ }
  }
  Object.defineProperty(a, key, { value: out, writable: true, configurable: true, enumerable: false }); // (not saved with the asset)
  return out;
}

// Keeps a copy of each stamp's artwork in the PDF (catalog /PMAssets) so PlanMark can show and edit
// the stamps when the file is opened on another computer.
const PMASSETS = PDFName.of('PMAssets');
function storeAssets(doc, res, items = [], getAsset = null, { prunePhotos = false } = {}) {
  // Stamp artwork, and the photos attached to markups (JPEG, stored as they are).
  const photos = getAsset ? [...new Set(items.flatMap((it) => (it.photos || []).map((p) => p.id)))].map((id) => getAsset(id)).filter(Boolean) : [];
  const ctx = doc.context;
  if (prunePhotos) {
    // Photos and stamp artwork (seals and signatures too) no markup uses any more go: deleted ones
    // aren't kept in the file. Kept: what the markups use, and what flattened markups that can still
    // be unflattened use (their data is on their page).
    const old = doc.catalog.lookupMaybe(PMASSETS, PDFDict);
    const keep = new Set([...items.flatMap((it) => (it.photos || []).map((ph) => ph.id)), ...items.filter((it) => it.asset).map((it) => it.asset)]);
    for (const page of old ? doc.getPages() : []) {
      const flat = page.node.lookupMaybe(PMFLAT, PDFArray);
      for (let i = 0; i < (flat?.size() || 0); i++) {
        const text = decode(flat.lookupMaybe(i, PDFDict)?.lookup(PDFName.of('Items'))) || '';
        for (const m of text.matchAll(/"(?:asset|id)":"([^"]+)"/g)) keep.add(m[1]);
      }
    }
    for (const [key, ref] of old ? [...old.entries()] : []) {
      const id = key.decodeText ? key.decodeText() : String(key).slice(1);
      if (!keep.has(id) && !res.xobjs.has(id)) old.delete(key);
    }
  }
  if (!res.xobjs.size && !photos.length) return;
  let dict = doc.catalog.lookupMaybe(PMASSETS, PDFDict);
  if (!dict) { dict = ctx.obj({}); doc.catalog.set(PMASSETS, dict); }
  for (const [id, x] of res.xobjs) {
    const meta = { PMKind: x.asset.kind, PMName: hexText(x.asset.name || '') };
    const stream = x.stored?.zipped ? ctx.stream(x.stored.bytes, { ...meta, Filter: 'FlateDecode' }) : ctx.flateStream(x.bytes || x.asset.bytes, meta);
    dict.set(PDFName.of(id), ctx.register(stream));
  }
  for (const a of photos) {
    const stream = ctx.stream(a.bytes, { PMKind: 'photo', PMName: hexText(a.name || '') });
    dict.set(PDFName.of(a.id), ctx.register(stream));
  }
}

export async function exportPdf(baseBytes, items, { getAsset, layers, layerStates, removeLayers, renameLayers, outline, pageLabels, columns, columnValue, listView, payItems, payColumn, estimate, assemblies, stitch, idsAsWere = null, idsGiven = false, planChanges, pinLog, formValues, getFont, looks = null, pace = null } = {}) {
  // (pace: made a little at a time, so the screen keeps moving: gentle.js)
  const doc = await PDFDocument.load(baseBytes, { updateMetadata: false, parseSpeed: pace ? pace.speed : ParseSpeeds.Fastest });
  const ctx = doc.context;
  setExportShown(ctx, layers, doc, { rename: renameLayers }); // (read before the layers are changed below)
  const res = await makeRes(doc, items, getAsset, null);
  res.looks = looks; // (this document's kept drawings: keepLook)
  res.dr = drPlan(doc); // (the /DA font names: drName)
  repairLayerList(doc);
  const layerRefs = applyLayers(doc, { layers, items, remove: removeLayers, rename: renameLayers, states: layerStates });
  const pages = doc.getPages();
  setPageCount(items, pages.length); // (what a legend for every page goes by: oldSheets)
  pages.forEach((page, pi) => {
    const vps = items.filter((it) => it.type === 'viewport' && it.page === pi);
    // Viewports PlanMark can't read (geospatial ones, other units, other programs' own kinds) weren't
    // brought in as items: they stay in the file as they were.
    const theirs = [];
    const old = page.node.lookupMaybe(VP, PDFArray);
    if (old) for (let i = 0; i < old.size(); i++) {
      const d = old.lookupMaybe(i, PDFDict);
      if (d && !d.has(PM) && !parseViewport(d, pi, () => '#000000')) theirs.push(old.get(i));
    }
    const all = [...theirs, ...vps.map((v) => viewportDict(ctx, idsAsWere?.has(v.id) ? { ...v, id: idsAsWere.get(v.id) } : v, pageUnit(page)))];
    if (all.length) page.node.set(VP, ctx.obj(all));
    else page.node.delete(VP);
  });
  writeOutline(doc, outline);
  writePageLabels(doc, pageLabels);
  // Custom markup columns (definitions; each markup's values are in its /PMData).
  if (columns?.length) doc.catalog.set(PDFName.of('PMColumns'), hexText(JSON.stringify(columns)));
  else if (columns) doc.catalog.delete(PDFName.of('PMColumns'));
  // The same columns as Bluebeam's (with the file's own Bluebeam columns kept), for its Markups List.
  // (no list given, as from Export or Print: the item numbers on the markups, so a pay item column the
  // file has keeps each markup's pay item rather than going blank)
  // file has keeps each markup's pay item rather than going blank; its pick list keeps its items, with
  // any missing number added)
  const payListGiven = payColumn !== undefined;
  if (!payListGiven) {
    const used = [...new Set(items.filter((it) => it.payItem != null && it.payItem !== '').map((it) => String(it.payItem)))];
    payColumn = used;
  }
  // (none at all: a pay item column the file has is kept up, its pick list emptied if that was asked for,
  // but no empty one is added)
  const payCol = { id: '__pay', name: PAY_COLUMN, type: 'choice', choices: payColumn || [], addOnly: !payListGiven };
  const bbOrder = writeBluebeamColumns(doc, columns ?? fileColumns(doc).columns.filter((c) => !/^bb/.test(c.id)), payCol);
  const columnData = (it) => ctx.obj(bbOrder.map((c) => hexText(!c ? '' : c.id === '__pay' ? String(it.payItem ?? '') : bbColumnText(c, c.type === 'formula' ? columnValue?.(c, it) : it.cols?.[c.id]))));
  if (listView) doc.catalog.set(PDFName.of('PMListView'), hexText(JSON.stringify(listView)));
  // The contract's pay items (bid schedule), when this PDF keeps its own (not a set's).
  if (payItems?.length) doc.catalog.set(PDFName.of('PMPayItems'), hexText(JSON.stringify(payItems)));
  else if (payItems) doc.catalog.delete(PDFName.of('PMPayItems'));
  if (estimate) doc.catalog.set(PDFName.of('PMEstimate'), hexText(JSON.stringify(estimate)));
  else if (estimate === null) doc.catalog.delete(PDFName.of('PMEstimate'));
  if (assemblies?.length) doc.catalog.set(PDFName.of('PMAssemblies'), hexText(JSON.stringify(assemblies)));
  else if (assemblies) doc.catalog.delete(PDFName.of('PMAssemblies'));
  // Stitching (regions and match lines on the sheets): kept while there is any.
  if (stitch?.regions?.length || stitch?.lines?.length) doc.catalog.set(PDFName.of('PMStitch'), hexText(JSON.stringify(stitch)));
  else if (stitch) doc.catalog.delete(PDFName.of('PMStitch'));
  if (planChanges?.list?.length || planChanges?.limit != null) doc.catalog.set(PDFName.of('PMPlanChanges'), hexText(JSON.stringify(withPages(planChanges, items, pages.length))));
  else if (planChanges !== undefined) doc.catalog.delete(PDFName.of('PMPlanChanges'));
  if (pinLog?.list?.length || pinLog?.gone?.length) doc.catalog.set(PDFName.of('PMPins'), hexText(JSON.stringify(pinLog)));
  else if (pinLog !== undefined) doc.catalog.delete(PDFName.of('PMPins'));
  const toWrite = writeMarkupAnnots(doc, res, items, layerRefs, { bbOrder, columnData, add: (page, ref) => page.node.addAnnot(ref) });
  await applyForm(doc, items.filter((it) => it.type === 'field'), formValues, getFont);
  storeAssets(doc, res, items, getAsset, { prunePhotos: true });
  const pictures = [...(doc.catalog.lookupMaybe(PMASSETS, PDFDict)?.keys() || [])].map((key) => (key.decodeText ? key.decodeText() : String(key).slice(1)));
  if (idsAsWere?.size) putBackIds(doc, idsAsWere);
  else if (idsGiven && !doc.catalog.has(PMIDS)) doc.catalog.set(PMIDS, doc.context.obj(true));
  forgetLayerKeys(doc); // (each annotation says its own layer now)
  // Form fields' looks are redrawn while saving (as new objects): the old ones go on the next save.
  // The stamps' PDF artwork (Snapshot, Snapshot Content, a signature saved as a PDF) is put in first:
  // pdf-lib copies an embedded page's objects in at once but only points at them when it writes the
  // page out, so the sweep would otherwise take them for unused and the save would fail.
  await doc.flush();
  if (pace) { for (const _ of sweeping(doc)) await pace.rest(); } else sweepUnused(doc);
  // (what pay data went in, for the check before it's written: see payBuiltOk in main.js)
  const paid = { list: !!doc.catalog.get(PDFName.of('PMPayItems')), tags: toWrite.filter((it) => it.payItem != null && it.payItem !== '').length };
  const saved = await saveWithForm(doc, pace ? { objectsPerTick: pace.speed } : {});
  saved.payWritten = paid;
  saved.idsAsWere = !!idsAsWere?.size;
  // (which pictures went in: see filePictures in main.js)
  saved.pictures = pictures;
  return saved;
}

// Writes the markups as annotations (the way Bluebeam and others read them) and hands each one, with its
// page, to add(page, ref) in the order they go on the page: exportPdf puts them on their pages; a
// flatten keeps them inside the flattened drawing (Bluebeam's way, so Bluebeam can unflatten it).
// items: every markup (measurements and legends read the others). Returns the markups as written (a
// symbol of your own as its parts).
function writeMarkupAnnots(doc, res, list, layerRefs, { items = list, bbOrder = null, columnData = null, add }) {
  const ctx = doc.context;
  const pages = doc.getPages();
  const had = pages.map((p) => p.node.lookupMaybe(ANNOTS, PDFArray)?.asArray().slice() || []); // (other apps' markups)
  const made = []; // grouped markups as written, for writeGroups
  const counts = new Map(); // a page's counts of one name, as written, for writeCounts
  const legends = []; // written last, from the markups they count as saved
  const saved = new Map(); // markup's id -> { d: its annotation, cloud: a Cloud+'s one cloud, grouped: with other parts }
  // (a symbol of your own goes in as its parts, grouped: see symbolAnnotItems)
  const toWrite = list.flatMap((it) => (it.type === 'symbol' && it.parts?.length && pages[it.page] ? symbolAnnotItems(it, pages[it.page].getRotation().angle) : [it]));
  for (const it of toWrite) {
    const page = pages[it.page];
    if (!page || it.type === 'viewport' || it.type === 'field') continue;
    if (it.type === 'link') {
      const link = linkAnnot(ctx, it, pages, layerRefs, res, page.getRotation().angle, items);
      if (link) add(page, ctx.register(link));
      continue;
    }
    // (a text box of a shape only PlanMark has: its words lead, its other parts are grouped with them)
    const pieces = savedPieces(res, it, page.getRotation().angle);
    const annot = markupAnnot(ctx, res, pieces ? pieces.words[0] : it, page.getRotation().angle, items, layerRefs);
    if (!annot) continue;
    if (pieces) { annot.set(PM, pmJson(it)); annot.set(PMSHAPE, N('words')); }
    if (bbOrder && columnData) annot.set(N('BSIColumnData'), columnData(it));
    if (it.type === 'legend') legends.push({ it, annot });
    annot.set(N('P'), page.ref); // (its page, as Bluebeam and Acrobat write it)
    const ref = ctx.register(annot);
    const clouds = cloudParts(ctx, it, page.getRotation().angle, items, ref, layerRefs, res);
    // A Cloud+'s clouds come before its text, in the order Bluebeam keeps its own (and a borderless
    // text box's arrows likewise: PlanMark reads its text box first, back to front).
    const arrowsOf = pieces || hasArrowParts(it) ? arrowParts(ctx, it, page.getRotation().angle, items, ref, layerRefs, res) : [];
    if (arrowsOf.length) annot.set(N('PMArrows'), PDFBool.True); // (its leaders are arrows of their own: see readArrows)
    clouds.push(...arrowsOf);
    if (pieces) clouds.push(...shapeParts(ctx, res, it, pieces, page.getRotation().angle, items, ref, layerRefs));
    for (const p of clouds) { ctx.lookup(p.ref).set(N('P'), page.ref); add(page, p.ref); }
    add(page, ref);
    const counted = countParts(ctx, it, page.getRotation().angle, items, ref, layerRefs, res, annot);
    for (const p of counted) add(page, p.ref);
    const parts = [...clouds, ...counted];
    const plus = hasCloudParts(it) && clouds.length === 1;
    saved.set(it.id, { d: annot, cloud: plus ? ctx.lookup(clouds[0].ref) : null, grouped: clouds.length > 0 && !plus });
    if (it.type === 'count' && !it.group) { // grouped with the page's other counts of its name, below
      const key = `${it.page}|${it.name || 'Count'}`;
      if (!counts.has(key)) counts.set(key, []);
      counts.get(key).push({ it, annot, ref, parts: parts.map((p) => ({ ...p, d: ctx.lookup(p.ref) })) });
    } else if (parts.length) annot.set(N('GroupNesting'), groupNesting(ctx, hasCloudParts(it) ? annotSubject(it) : 'Group', [it.id, ...parts.map((p) => p.name)]));
    if (it.group) made.push({ it, annot, ref });
    if (it.checked) annot.set(N('PMMarked'), PDFBool.True); // (its Marked note gone later = unchecked elsewhere)
    // Replies and status notes go with their markup's layer (hidden with it in other viewers).
    const oc = annot.get(PDFName.of('OC'));
    for (const r of reviewAnnots(ctx, it, ref, annot.lookup(PDFName.of('Rect'), PDFArray))) { if (oc) r.set(PDFName.of('OC'), oc); add(page, ctx.register(r)); }
  }
  writeGroups(ctx, made);
  writeTextFonts(doc, res);
  writeCounts(ctx, counts);
  const others = legends.length ? otherSubjects(pages, had) : null;
  for (const { it, annot } of legends) { // a live legend in Bluebeam, where it can be one
    const bsi = bsiLegend(it, items, pages.length, saved, others);
    if (bsi) { annot.set(N('BSILegend'), pdfValue(ctx, bsi)); annot.set(N('IT'), N('StampSnapshot')); annot.delete(N('Name')); }
  }
  return toWrite;
}

// The pay data in a PDF, read quickly (no markups taken out): how many pay items its list has and how
// many markups saved by PlanMark are on a pay item. null when it can't be read (a password).
export async function payDataIn(bytes) {
  try {
    const doc = await PDFDocument.load(bytes, { updateMetadata: false, ignoreEncryption: true });
    if (doc.isEncrypted) return null;
    let items = 0;
    try { const c = doc.catalog.get(PDFName.of('PMPayItems')); if (c) items = (JSON.parse(decode(c)) || []).length; } catch { /* damaged */ }
    let tags = 0;
    for (const page of doc.getPages()) {
      const annots = page.node.lookupMaybe(ANNOTS, PDFArray);
      if (annots) for (let i = 0; i < annots.size(); i++) {
        const d = annots.lookupMaybe(i, PDFDict);
        if (!d?.has(PM)) continue;
        try { const it = JSON.parse(decode(d.get(PM))); if (it?.payItem != null && it.payItem !== '') tags++; } catch { /* damaged */ }
      }
    }
    return { items, tags };
  } catch { return null; }
}

// A symbol of your own is saved the way Bluebeam saves a group, so it's a group there too (it moves as
// one, Alt picks a part, Ungroup takes it apart): one markup per part, in place, each under the symbol's
// name, the first leading (writeGroups). The first also carries the symbol itself (with its replies,
// status and so on), so PlanMark reads them back as one symbol (collapseSymbols).
const SYMBOL_KEEP = ['author', 'created', 'modified', 'hidden', 'locked', 'layer', 'layerKey'];
const SYMBOL_LEAD = ['comment', 'replies', 'status', 'statusLog', 'assignee', 'due', 'photos', 'checked', 'checkedBy', 'checkedAt', 'cols', 'payItem', 'payQty'];
function symbolAnnotItems(it, rot) {
  let pieces;
  try { pieces = symbolPieces(it, rot); } catch { return [it]; }
  if (!pieces.length) return [it];
  const keep = Object.fromEntries(SYMBOL_KEEP.filter((k) => it[k] !== undefined).map((k) => [k, it[k]]));
  const lead = Object.fromEntries(SYMBOL_LEAD.filter((k) => it[k] !== undefined).map((k) => [k, it[k]]));
  const { page: _p, layerKey: _k, ...symbol } = it;
  return pieces.map((p, i) => ({ ...p, ...keep, id: `${it.id}~${i}`, page: it.page, subject: it.subject || 'Symbol',
    group: it.group || `sym-${it.id}`, symPart: { of: it.id, i, n: pieces.length }, ...(i ? {} : { ...lead, symbol }) }));
}

// Back to one symbol: the parts of each symbol of your own, as saved by symbolAnnotItems. Parts left as
// they were saved bring back the symbol as it was (its size, angle and color); parts moved, resized,
// recolored or deleted in Bluebeam or Foxit make the symbol of the parts as they are now; parts taken
// out of their group there (Ungroup) stay separate markups.
const roundDeep = (v) => (typeof v === 'number' ? Math.round(v * 100) / 100 : Array.isArray(v) ? v.map(roundDeep)
  : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, roundDeep(v[k])])) : v);
const partSig = (p) => { const o = { ...p }; for (const k of [...PART_DROP, 'symPart', 'symbol']) delete o[k]; return JSON.stringify(roundDeep(o)); };
// idsLater: a copy keeps the id it came with, for ownIds to name (the same on every computer).
export function collapseSymbols(items, rotOf, idsLater = false) {
  // (by copy: a symbol copied in Bluebeam keeps its parts' data, but the copy is a group of its own)
  const sets = new Map();
  items.forEach((it, n) => {
    if (!it.symPart?.of) return;
    const key = it.group ? `${it.page}|${it.group}|${it.symPart.of}` : `${it.page}||${it.symPart.of}|${it.symPart.n === 1 ? n : ''}`;
    if (!sets.has(key)) sets.set(key, []);
    sets.get(key).push(it);
  });
  if (!sets.size) return items;
  const ids = new Set(items.filter((it) => !it.symPart).map((it) => it.id));
  const swap = new Map(); // a part -> its symbol (the lead's place), or null (the others)
  for (const list of sets.values()) {
    const lead = list.find((x) => x.symbol?.parts?.length);
    const one = list[0];
    const together = list.every((x) => x.page === one.page) && (list.length === 1 ? one.symPart.n === 1 || !!one.group : list.every((x) => x.group && x.group === one.group));
    if (!lead || !together) { for (const x of list) { delete x.symPart; delete x.symbol; if (String(x.group || '').startsWith('sym-')) delete x.group; } continue; }
    const base = lead.symbol;
    const rot = rotOf(lead.page);
    const parts = [...list].sort((a, b) => (a.symPart.i || 0) - (b.symPart.i || 0));
    let made = null;
    try {
      const want = symbolPieces(base, rot);
      if (want.length === parts.length && want.every((w, i) => partSig(w) === partSig(parts[i]))) made = { ...base };
    } catch { /* made again from the parts below */ }
    if (!made) made = symbolFromPieces(parts, rot, { ...base }) || { ...base };
    made.id = base.id || one.symPart.of;
    if (!idsLater && ids.has(made.id)) made.id = uid(); // (a copy: an id of its own)
    ids.add(made.id);
    made.page = lead.page;
    made.subject = lead.subject || base.subject;
    for (const k of [...SYMBOL_KEEP, ...SYMBOL_LEAD]) { if (lead[k] !== undefined) made[k] = lead[k]; else delete made[k]; }
    if (base.group) made.group = one.group; else delete made.group; // (it was in a group of its own with others)
    for (const x of list) swap.set(x, null);
    swap.set(lead, made);
  }
  return items.flatMap((it) => (swap.has(it) ? (swap.get(it) ? [swap.get(it)] : []) : [it]));
}

// A page's counts of one name as one Bluebeam count: every marker's item grouped under the first
// (/IRT, /RT /Group; the first lists them all in /GroupNesting), each saying the total (/NumCounts,
// and the name and total in /Contents), so Bluebeam lists one count with its total.
// Counts that came from Bluebeam stay the counts they were there (countSet); PlanMark's own of the same
// name join the one from Bluebeam when there's just one, else are a count of their own.
function writeCounts(ctx, counts) {
  const lists = [...counts.values()].flatMap((all) => {
    const sets = new Set(all.map((c) => c.it.countSet).filter(Boolean));
    if (sets.size < 2) return [all];
    // (one counted on in Bluebeam: its new marks are named for a mark of PlanMark's)
    const mine = all.find((c) => !c.it.countSet && sets.has(c.it.id))?.it.id || '';
    const by = new Map();
    for (const c of all) { const k = c.it.countSet || mine; if (!by.has(k)) by.set(k, []); by.get(k).push(c); }
    return [...by.values()];
  });
  for (const list of lists) {
    // (a count's own further markers stay grouped under it, as written; the counts go under the first)
    const members = list.flatMap((c) => [{ d: c.annot, ref: c.ref, name: c.it.id, item: true }, ...c.parts.map((p) => ({ d: p.d, ref: p.ref, name: p.name }))]);
    const total = members.length;
    const lead = members[0];
    const text = countContents({ ...list[0].it, pts: { length: total } });
    for (const m of members) {
      m.d.set(N('NumCounts'), ctx.obj(total));
      const own = m.d.lookupMaybe(N('Contents'), PDFHexString, PDFString)?.decodeText() || '';
      const comment = own.split('\n\n').slice(1).join('\n\n');
      m.d.set(N('Contents'), hexText(comment ? `${text}\n\n${comment}` : text));
      if (m !== lead && m.item) { m.d.set(N('IRT'), lead.ref); m.d.set(N('RT'), N('Group')); }
      if (m !== lead) m.d.delete(N('GroupNesting'));
    }
    if (total > 1) lead.d.set(N('GroupNesting'), groupNesting(ctx, 'Count Measurement', members.map((m) => m.name)));
    else lead.d.delete(N('GroupNesting'));
  }
}

// Groups, written as Bluebeam writes them so they stay grouped there (and in Acrobat): the first
// markup leads and lists every member's name in /GroupNesting; the others point at it with /IRT and
// /RT /Group.
function writeGroups(ctx, made) {
  const groups = new Map();
  for (const m of made) {
    const key = `${m.it.page}:${m.it.group}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(m);
  }
  for (const members of groups.values()) {
    if (members.length < 2) continue;
    const [lead, ...rest] = members;
    // (a name given to it in Bluebeam, while all of it still has it)
    const name = (members.every((m) => m.it.groupName === lead.it.groupName) && lead.it.groupName) || 'Group';
    // (a Cloud Callout leading the group already lists its clouds: they stay listed)
    const had = lead.annot.lookupMaybe(N('GroupNesting'), PDFArray);
    const own = had ? had.asArray().slice(2) : [];
    lead.annot.set(N('GroupNesting'), groupNesting(ctx, name, [lead.it.id, ...own, ...rest.map((m) => m.it.id)]));
    for (const m of rest) {
      m.annot.set(N('IRT'), lead.ref);
      m.annot.set(N('RT'), N('Group'));
    }
  }
}

// Replies and status changes, written the way Acrobat and Bluebeam do: Text annotations that point
// at the markup with /IRT. A status is a /State in a /StateModel: Accepted, Rejected, Cancelled and
// Completed are in the "Review" model both apps know; PlanMark's own Open and In progress go in a
// "PlanMark" model (Bluebeam lists other models' states the way it lists its custom statuses); a
// custom status from Bluebeam ("Model::State") goes back in its own model. A checkmark is the
// "Marked" model's Marked state (Acrobat's and Bluebeam's checkmark).
// Status and checkmark entries are hidden on the page, as Acrobat writes them; viewers list them in
// their comment panes.
const STATE_NAMES = { '': 'None', accepted: 'Accepted', rejected: 'Rejected', cancelled: 'Cancelled', completed: 'Completed' };
// Each note has an empty look, as RedColumn writes them: apps that know replies (Acrobat, Bluebeam,
// Foxit) list them under the markup, and apps that don't (Chrome, Edge, Preview) draw no stray note
// icon on the sheet. Replies aren't marked hidden, so every comment list still shows them.
const emptyLooks = new WeakMap();
function emptyLook(ctx) {
  if (!emptyLooks.has(ctx)) emptyLooks.set(ctx, ctx.register(ctx.stream('', { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 0, 0] })));
  return emptyLooks.get(ctx);
}
const PM_STATES = { open: 'Open', inprogress: 'In progress' };
// A PlanMark status as [state model, state].
export function statusState(status) {
  const s = status || '';
  if (s in STATE_NAMES) return ['Review', STATE_NAMES[s]];
  if (s in PM_STATES) return ['PlanMark', PM_STATES[s]];
  const k = s.indexOf('::');
  return k > 0 ? [s.slice(0, k), s.slice(k + 2)] : ['Review', 'None'];
}
// What a /StateModel + /State says about a markup: { check: true|false } (a checkmark set or taken
// off), { status } ('' = none; a custom one as "Model::State"), or null (nothing PlanMark can use).
export function readState(model, st) {
  const m = String(model || '').trim();
  const s = String(st || '').trim();
  if (!s) return null;
  const ml = m.toLowerCase();
  const sl = s.toLowerCase();
  if (ml === 'marked' || (!m && (sl === 'marked' || sl === 'unmarked'))) return sl === 'marked' || sl === 'unmarked' ? { check: sl === 'marked' } : null;
  if (sl === 'none') return { status: '' };
  if (!m || ml === 'review') {
    const k = Object.keys(STATE_NAMES).find((x) => x && x === sl);
    if (k) return { status: k };
  }
  if (ml === 'planmark') {
    const k = Object.keys(PM_STATES).find((x) => PM_STATES[x].toLowerCase() === sl);
    if (k) return { status: k };
  }
  return { status: `${m || 'Review'}::${s}` };
}
// A reply annotation's state, if it has one, put on the markup: a checkmark sets it.checked, a
// status goes in its status and history. Returns true when it was a state (not a written reply).
// /State or /StateModel, written as text or as a name.
// (a name is read as its text, #20 escapes decoded, even kept as its own object; null or anything else: none)
const stateKey = (d, k) => { const v = d.lookup(N(k)); return v instanceof PDFName ? v.decodeText() : text(d, k); };
const isStateNote = (d) => !!stateKey(d, 'State');
const isMarkedNote = (d) => /^marked$/i.test(stateKey(d, 'StateModel')) && /^marked$/i.test(stateKey(d, 'State'));
// A reply's or state note's time, for putting them in order.
const noteEntry = (r) => ({ author: text(r, 'T') || 'Unknown', date: isoDate(text(r, 'M')) || isoDate(text(r, 'CreationDate')) || new Date().toISOString() });
// A state note put on the markup: a checkmark sets it.checked (unless the markup's own check is
// newer), a status goes in its history. Call settleStatus(it) once all of a markup's notes are in.
function takeState(it, r, entry) {
  const got = readState(stateKey(r, 'StateModel'), stateKey(r, 'State'));
  if (got && 'check' in got) {
    if (it.checkedAt && entry.date < it.checkedAt) return;
    if (got.check) Object.assign(it, { checked: true, checkedBy: entry.author, checkedAt: entry.date });
    else { delete it.checked; delete it.checkedBy; delete it.checkedAt; }
  } else if (got) (it.statusLog ||= []).push({ status: got.status, ...entry });
}
// Status history in time order (notes come in any order), and the status is the newest one.
function settleStatus(it) {
  if (!it.statusLog?.length) return;
  it.statusLog.sort((x, y) => String(x.date).localeCompare(String(y.date)));
  const last = it.statusLog[it.statusLog.length - 1].status;
  if (last) it.status = last; else delete it.status;
}
// State notes in time order (oldest first), so the newest change wins.
const byNoteDate = (a, b) => String(a.entry.date).localeCompare(String(b.entry.date));
// A reply or state note: a Text annotation answering another with /IRT (not one grouped with it).
const isReplyNote = (d) => d instanceof PDFDict && subtypeOf(d) === 'Text' && !!d.get(N('IRT')) && !isGroupLink(d);
// The markup a reply belongs to, up its /IRT chain (Bluebeam answers a status note with the next
// status note, not the markup): its ref as text. via: refs (as text) of notes already taken out → their /IRT.
function replyRoot(ctx, d, via = new Map()) {
  let at = d.get(N('IRT'));
  for (let n = 0; at && n < 50; n++) {
    const k = String(at);
    if (via.has(k)) { at = via.get(k); continue; }
    const up = at instanceof PDFRef ? ctx.lookup(at) : null;
    if (!isReplyNote(up)) return k;
    at = up.get(N('IRT'));
  }
  return at ? String(at) : '';
}
function reviewAnnots(ctx, it, parentRef, rect) {
  const base = (author, date, extra) => ctx.obj({
    Type: 'Annot', Subtype: 'Text', Rect: rect, F: extra.State ? 30 : 28, IRT: parentRef, RT: 'R', Name: 'Comment', Open: false, AP: { N: emptyLook(ctx) },
    T: hexText(author || 'PlanMark'), M: pdfDate(date), CreationDate: pdfDate(date), PMReply: true, ...extra,
  });
  return [
    ...(it.statusLog || []).map((l) => {
      const [model, st] = statusState(l.status);
      // (as Bluebeam writes them: a subject, no text; Bluebeam shows a note's text in its Status column)
      return base(l.author, l.date, { State: hexText(st), StateModel: hexText(model), Subj: hexText(`Set to ${st}`) });
    }),
    ...(it.checked ? [base(it.checkedBy || it.author, it.checkedAt || it.modified || it.created || new Date().toISOString(), {
      State: hexText('Marked'), StateModel: hexText('Marked'), Contents: hexText(`Marked set by ${it.checkedBy || it.author || 'PlanMark'}`),
    })] : []),
    ...(it.replies || []).map((r) => base(r.author, r.date, { NM: hexText(r.id), Contents: hexText(r.text) })),
  ];
}

// ---------- forms ----------
//
// Filling: `values` ({ field name: value }) are written into the PDF's existing form fields.
// Creating: PlanMark's own fields (items of type 'field') become real AcroForm fields (text, check
// box, radio button, dropdown), each widget tagged with /PMData so PlanMark can reopen them editable.

const FIELD_BORDER = pdfRgb(0.42, 0.45, 0.5);

const hexRgb = (h) => (h ? rgb(h) : null);

// The style of a field made in PlanMark, for formedit: font 'std:Name' or 'ps:PostScriptName',
// fontSize (0 = auto), color/border/fill '#rrggbb' ('' = none), align.
const fieldStyle = (it) => ({
  ...(it.font ? { font: it.font.startsWith('ps:') ? { ps: it.font.slice(3) } : { std: it.font.slice(4) } } : {}),
  ...(it.fontSize !== undefined ? { size: it.fontSize } : {}),
  ...(it.textColor ? { color: hexRgb(it.textColor) } : {}),
  ...(it.align ? { align: it.align } : {}),
  ...(it.border !== undefined ? { border: hexRgb(it.border) } : {}),
  ...(it.fill !== undefined ? { fill: hexRgb(it.fill) } : {}),
});

async function applyForm(doc, fields, values, getFont) {
  const created = [];
  if (!fields.length && !values) return created;
  const form = doc.getForm();
  for (const [name, v] of Object.entries(values || {})) {
    let f;
    try { f = form.getField(name); } catch { continue; }
    try {
      if (f instanceof PDFTextField) { f.setText(String(v ?? '')); await refreshField(doc, f); }
      else if (f instanceof PDFCheckBox) { if (v && v !== 'Off') f.check(); else f.uncheck(); }
      else if (f instanceof PDFRadioGroup) {
        // Viewers report a radio button by its on-state name, which may be its index in /Opt ("0", "1"…).
        const opts = f.getOptions();
        const pick = opts.includes(v) ? v : /^\d+$/.test(String(v)) ? opts[+v] : null;
        if (v && v !== 'Off' && pick) f.select(pick); else f.clear();
      }
      else if (f instanceof PDFDropdown) { if (v) { if (!f.getOptions().includes(v)) f.addOptions([v]); f.select(v); } else f.clear(); await refreshField(doc, f); }
      else if (f instanceof PDFOptionList) { if (v) f.select(v); else f.clear(); }
    } catch (err) { console.warn('Form field not filled', name, err); }
  }
  const pages = doc.getPages();
  const radios = new Map();
  const taken = (n) => { try { form.getField(n); return true; } catch { return false; } };
  for (const it of fields) {
    const page = pages[it.page];
    if (!page) continue;
    const [x0, y0, x1, y1] = normRect(it.rect.slice(0, 2), it.rect.slice(2));
    const box = { x: x0, y: y0, width: x1 - x0, height: y1 - y0, rotate: degrees(page.getRotation().angle), borderColor: FIELD_BORDER, borderWidth: 1 };
    const name = (it.name || 'Field').trim();
    try {
      let before = 0;
      let field;
      if (it.ftype === 'radio') {
        field = radios.get(name) || (taken(name) ? null : form.createRadioGroup(name));
        if (!field) continue;
        radios.set(name, field);
        before = field.acroField.getWidgets().length;
        field.addOptionToPage(it.exportValue || 'Choice', page, box);
        if (it.value) field.select(it.exportValue || 'Choice');
      } else {
        let n = name;
        for (let k = 2; taken(n); k++) n = `${name} ${k}`;
        if (it.ftype === 'checkbox') {
          field = form.createCheckBox(n);
          field.addToPage(page, box);
          if (it.value) field.check();
        } else if (it.ftype === 'dropdown') {
          field = form.createDropdown(n);
          field.addOptions(it.options?.length ? it.options : [' ']);
          field.addToPage(page, box);
          if (it.value && (it.options || []).includes(it.value)) field.select(it.value);
        } else {
          field = form.createTextField(n);
          if (it.multiline) field.enableMultiline();
          field.setText(String(it.value ?? ''));
          field.addToPage(page, box);
          if (it.fontSize !== 0) field.setFontSize(it.fontSize || Math.max(6, Math.min(10, (y1 - y0) * 0.6)));
          if (it.maxLen) field.setMaxLength(it.maxLen);
        }
      }
      if (it.readOnly) field.enableReadOnly();
      if (it.tooltip) field.acroField.dict.set(PDFName.of('TU'), PDFHexString.fromText(it.tooltip));
      const style = fieldStyle(it);
      if (Object.keys(style).length && !(field instanceof PDFRadioGroup && before)) {
        const ps = style.font?.ps;
        const fontBytes = ps && getFont ? await getFont(ps).catch(() => null) : null;
        if (ps && !fontBytes) delete style.font; // that font isn't available here
        await styleNewField(doc, field, style, fontBytes);
      }
      if (it.required) field.enableRequired();
      const widgets = field.acroField.getWidgets();
      (widgets[before] || widgets[widgets.length - 1]).dict.set(PM, pmJson(it));
      if (!created.includes(field)) created.push(field);
    } catch (err) { console.warn('Form field not created', name, err); }
  }
  return created;
}

// Burns the form into the pages: values (and PlanMark's fields) become plain page content.
export async function flattenForm(bytes, fields, values, { getFont } = {}) {
  const doc = await PDFDocument.load(bytes, { updateMetadata: false });
  await applyForm(doc, fields, values, getFont);
  await flattenFields(doc);
  return doc.save();
}

// The form's values drawn into the pages. A value the standard font can't write (≥, Δ, ✓…) is drawn
// the nearest way it can (">=", as markups' text is), rather than the whole form failing or, in
// print, every value being left out.
// An error making the looks stops it (nothing is flattened half-drawn); see burnWidgets for the rest.
// A field whose value changed but whose look couldn't be made again (its old look would show the old
// value) counts as one that can't be drawn: stale.
// view: as the fields show on screen (a Snapshot): boxes hidden or set not to be seen (NoView) left
// out, whether they print or not.
async function flattenFields(doc, { print = false, view = false, skipped = null, pages = null } = {}) {
  const form = doc.getForm();
  const stale = new Set(); // its boxes (dictionaries)
  {
    try { form.updateFieldAppearances(); } catch (err) {
      if (!/encode|WinAnsi|character/i.test(String(err?.message || err))) throw err;
      // Each value (and each choice of a list) in letters the standard font has: the nearest way
      // (sanitizeText: ≥ as >=…), and anything still missing (CJK, emoji…) as "?".
      const helv = await doc.embedFont(StandardFonts.Helvetica);
      const ok = new Map();
      const writable = (t) => [...sanitizeText(String(t))].map((ch) => {
        if (!ok.has(ch)) { try { helv.encodeText(ch); ok.set(ch, true); } catch { ok.set(ch, false); } }
        return ok.get(ch) ? ch : '?';
      }).join('');
      for (const f of form.getFields()) {
        try {
          // (only values that change: setting one marks its field for a new look, in Helvetica)
          if (f instanceof PDFTextField) { const t = f.getText(); if (t && writable(t) !== t) f.setText(writable(t)); }
          else if (f instanceof PDFDropdown || f instanceof PDFOptionList) {
            const opts = f.getOptions();
            if (opts.some((o) => writable(o) !== o)) {
              const sel = f.getSelected();
              f.setOptions(opts.map(writable));
              if (sel?.length) f.select(f instanceof PDFDropdown ? writable(sel[0]) : sel.map(writable));
            }
          }
        } catch { /* left as it is */ }
      }
      try { form.updateFieldAppearances(helv); } catch {
        // Still one that can't be drawn: each field on its own, so one doesn't stop the rest.
        for (const f of form.getFields()) {
          // Only a field whose look is out of date (its value changed, no look yet): one drawn
          // already (in its own font, by refreshField, or before the error) keeps its look.
          let needed = false;
          try { needed = !!f.needsAppearancesUpdate?.(); } catch { needed = true; }
          if (!needed) continue;
          try { f.defaultUpdateAppearances?.(helv); } catch {
            for (const w of f.acroField.getWidgets()) stale.add(w.dict);
          }
        }
      }
    }
  }
  burnWidgets(doc, { print, view, skipped, stale, pages });
}
// Each field box drawn into its page as a viewer draws it (drawAnnotIntoPage: its look's box fitted
// to the field's rectangle, the state it's in, on its layer if it has one), in the page's own order
// (the one listed last on top), then taken off. Boxes a viewer doesn't draw (Hidden) aren't drawn;
// nor, for a print, are boxes it doesn't print (no Print flag). One with nothing to draw and no value
// (a signature box not signed) is only taken off. One that has a value but can't be drawn: Flatten
// Form stops (an error naming it; the caller's copy of the file is unchanged), a print leaves it out
// and says so (skipped gets 'Widget'). The form itself goes, so nothing draws the boxes again; what
// pointed at the boxes from the document's tags goes too, and objects nothing uses any more after.
// stale: boxes whose look is out of date (see flattenFields), handled as ones that can't be drawn.
// pages: the only ones wanted (the rest are dropped after): boxes on the others are just taken off.
function burnWidgets(doc, { print = false, view = false, skipped = null, stale = null, pages = null } = {}) {
  const ctx = doc.context;
  const only = pages ? new Set(pages) : null;
  const boxes = new Set(); // the boxes taken off (references)
  const parents = new Set(); // their /StructParent keys in the tags' ParentTree
  const failed = new Set(); // field names
  let detached = false;
  try {
    const plan = [];
    for (const [pi, page] of doc.getPages().entries()) {
      const annots = page.node.lookupMaybe(ANNOTS, PDFArray);
      const off = [];
      for (let i = 0; i < (annots?.size() || 0); i++) {
        const d = annots.lookupMaybe(i, PDFDict);
        if (!d || subtypeOf(d) !== 'Widget') continue;
        off.push(i);
        const r = annots.get(i);
        if (r instanceof PDFRef) boxes.add(String(r));
        const sp = d.get(N('StructParent'));
        if (sp instanceof PDFNumber) parents.add(sp.asNumber());
        if (only && !only.has(pi)) continue;
        const flags = d.lookup(N('F'))?.asNumber?.() || 0;
        if (flags & 2 || (print && !(flags & 4)) || (view && (flags & 32))) continue; // (view: nor NoView ones)
        if ((print || view) && unseenSignature(ctx, d)) continue;
        if (stale?.has(d)) { failed.add(fieldNameOf(ctx, d)); continue; }
        let drawn = false;
        try { drawn = drawAnnotIntoPage(doc, page, d, { oc: ocOf(ctx, d.get(N('OC'))) }); } catch (err) { console.warn('Form field box not drawn:', err); }
        if (!drawn && widgetHasValue(ctx, d)) failed.add(fieldNameOf(ctx, d));
      }
      plan.push([annots, off]);
    }
    if (failed.size && !print) {
      throw new Error(`The form wasn't flattened: ${failed.size === 1 ? 'the value of' : 'the values of'} ${[...failed].map((n) => `“${n}”`).join(', ')} couldn't be drawn into the page as ${failed.size === 1 ? 'it is' : 'they are'}. Nothing was changed.`);
    }
    for (const name of failed) { console.warn('Form field left out of the print:', name); skipped?.push('Widget'); }
    for (const [annots, off] of plan) for (const i of off.reverse()) annots.remove(i);
    detached = true;
  } finally {
    if (detached || print) {
      // (pdf-lib's own copy of the form, which saving updates, emptied too: its fields are gone)
      try { doc.getForm().acroForm.dict.set(N('Fields'), ctx.obj([])); } catch { /* no form */ }
      doc.catalog.delete(N('AcroForm'));
      try { untagBoxes(doc, boxes, parents); } catch (err) { console.warn('Tags for the form fields not cleaned up:', err); }
      dropDeadAnnots(doc);
      sweepUnused(doc); // (the boxes and fields, unless something else still uses one; their looks stay: the page draws them)
    }
  }
}
// A signature or time stamp made to be invisible: signed, with nothing to show for it. Nothing is missing
// from a print or a picture of the page without it.
const unseenSignature = (ctx, d) => String(inheritedOf(ctx, d, 'FT') || '') === '/Sig' && !d.lookupMaybe(N('AP'), PDFDict)?.get(N('N'));
// A layer for drawing on (/OC in a page's Properties): an optional content group, which is always
// its own object, or a membership dictionary (OCMD), its own object or not. Anything else: none
// (a viewer ignores a layer it can't read, so the box is drawn as always shown).
function ocOf(ctx, v) {
  if (!v) return null;
  const d = v instanceof PDFRef ? ctx.lookup(v) : v;
  if (!(d instanceof PDFDict)) return null;
  const t = String(d.get(N('Type')) || '');
  if (t === '/OCMD') return v;
  if (t === '/OCG' && v instanceof PDFRef) return v;
  return null;
}
// A form value inherited down the field tree (/V, /FT, /T…).
function inheritedOf(ctx, d, key) {
  for (let x = d, k = 0; x instanceof PDFDict && k < 30; x = x.lookup(N('Parent')), k++) {
    const v = x.get(N(key));
    if (v !== undefined) return ctx.lookup(v) ?? v;
  }
  return undefined;
}
// Whether a box shows a value: text or a choice, a box ticked (not Off), a signature.
// A check box or radio button by its own state (/AS): a radio group's value is on the group, and its
// other buttons rightly draw nothing. A button without a usable state: by the field's value, and for
// a radio button whether that value is one of this button's own states; when that can't be told
// (no states to read), it counts as showing the value. A push button has no value.
function widgetHasValue(ctx, d) {
  const v = inheritedOf(ctx, d, 'V');
  if (String(inheritedOf(ctx, d, 'FT') || '') === '/Btn') {
    const ff = inheritedOf(ctx, d, 'Ff')?.asNumber?.() || 0;
    if (ff & (1 << 16)) return false; // push button
    const as = d.get(N('AS'));
    if (as instanceof PDFName) return as.toString() !== '/Off';
    if (v instanceof PDFString || v instanceof PDFHexString) { const t = v.decodeText(); return t !== '' && t !== 'Off'; } // (not as written, but a value)
    if (!(v instanceof PDFName) || v.toString() === '/Off') return false;
    const n = d.lookupMaybe(N('AP'), PDFDict)?.lookup(N('N'));
    const states = n instanceof PDFDict ? n.keys().map(String).filter((k) => k !== '/Off') : [];
    if (ff & (1 << 15) && states.length) return states.includes(v.toString()); // radio: is it this one?
    return true;
  }
  const has = (x) => {
    if (x === undefined || x === null) return false;
    if (x instanceof PDFName) return x.toString() !== '/Off' && x.toString() !== '/';
    if (x instanceof PDFArray) return x.size() > 0;
    if (x instanceof PDFString || x instanceof PDFHexString) return x.decodeText() !== '';
    if (x instanceof PDFStream) return true;
    return true; // (a signature's dictionary…)
  };
  // (rich text: /RV, should /V be missing or empty)
  return has(v) || has(inheritedOf(ctx, d, 'RV'));
}
function fieldNameOf(ctx, d) {
  const parts = [];
  for (let x = d, k = 0; x instanceof PDFDict && k < 30; x = x.lookup(N('Parent')), k++) {
    const t = x.lookup(N('T'));
    if (t instanceof PDFString || t instanceof PDFHexString) parts.unshift(t.decodeText());
  }
  return parts.join('.') || 'a form field';
}
// A tagged (accessible) PDF lists each field box in its tags (an object reference, /OBJR, in a Form
// element): those references go with the boxes, and a Form element left with nothing in it goes too.
// (how much work the last ParentTree clean-up took: its nodes, and the kid references looked at; for tests)
export const parentTreeWork = { nodes: 0, edges: 0 };
// The tags' reverse list (/ParentTree: a box's /StructParent number to its element) loses the
// boxes' entries too; the rest of it (the pages' marked content, other annotations) stays.
function untagBoxes(doc, boxes, parents = new Set()) {
  const ctx = doc.context;
  const root = doc.catalog.lookupMaybe(N('StructTreeRoot'), PDFDict);
  if (!root || !boxes.size) return;
  if (parents.size) {
    // Each node: whether it's left empty, and the keys it holds (lo…hi), worked out from what's in
    // it (not its old /Limits). Done without recursion, each node once, however many times or ways
    // it's listed, and its result kept (so a tree shaped to be walked over and over costs no more
    // than its size). A loop back to a node still being worked out makes the range unknown
    // (partial): a node whose range is unknown keeps its /Limits and isn't removed.
    const results = new Map();
    const active = new Set();
    const begin = (node, isRoot) => {
      active.add(node);
      parentTreeWork.nodes++;
      let lo = Infinity, hi = -Infinity;
      const nums = node.lookupMaybe(N('Nums'), PDFArray);
      if (nums) {
        for (let i = nums.size() - 2; i >= 0; i -= 2) {
          const k = ctx.lookup(nums.get(i))?.asNumber?.();
          if (parents.has(k)) { nums.remove(i + 1); nums.remove(i); }
        }
        for (let i = 0; i + 1 < nums.size(); i += 2) { const k = ctx.lookup(nums.get(i))?.asNumber?.(); if (Number.isFinite(k)) { lo = Math.min(lo, k); hi = Math.max(hi, k); } }
      }
      const kids = node.lookupMaybe(N('Kids'), PDFArray);
      return { node, isRoot, nums, kids, i: (kids?.size() || 0) - 1, lo, hi, partial: false };
    };
    // (a kid's result into its parent: an empty kid is taken off the list)
    const take = (f, r) => {
      if (r.empty) f.kids.remove(f.i);
      else { f.partial ||= r.partial; f.lo = Math.min(f.lo, r.lo); f.hi = Math.max(f.hi, r.hi); }
      f.i--;
    };
    const finish = (f) => {
      const empty = !f.partial && !(f.nums?.size()) && !(f.kids?.size());
      if (f.isRoot) f.node.delete(N('Limits')); // (the root has none)
      else if (!f.partial) {
        if (Number.isFinite(f.lo)) f.node.set(N('Limits'), ctx.obj([f.lo, f.hi]));
        else f.node.delete(N('Limits'));
      }
      const res = { empty, lo: f.lo, hi: f.hi, partial: f.partial };
      active.delete(f.node);
      results.set(f.node, res);
      return res;
    };
    const prune = (top) => {
      if (!(top instanceof PDFDict)) return;
      const stack = [begin(top, true)];
      while (stack.length) {
        const f = stack[stack.length - 1];
        if (f.i < 0) { const r = finish(f); stack.pop(); if (stack.length) take(stack[stack.length - 1], r); continue; }
        parentTreeWork.edges++;
        const kid = ctx.lookup(f.kids.get(f.i));
        if (!(kid instanceof PDFDict)) { f.i--; continue; }
        if (results.has(kid)) { take(f, results.get(kid)); continue; }
        if (active.has(kid)) { f.partial = true; f.i--; continue; } // (a loop)
        stack.push(begin(kid, false));
      }
    };
    parentTreeWork.nodes = 0;
    parentTreeWork.edges = 0;
    try { prune(root.lookupMaybe(N('ParentTree'), PDFDict)); } catch (err) { console.warn('Tags\' reverse list not cleaned up:', err); }
  }
  // The tags themselves, the same way (no recursion, each element once, its decision kept): a kid
  // goes when it's a reference to a box (OBJR), or a Form element left with nothing in it, wherever
  // and however often it's listed. A loop back to an element still being worked out: kept.
  const decided = new Map(); // element → whether it goes
  const active = new Set();
  const K = N('K');
  const resolve = (x) => (x instanceof PDFRef ? ctx.lookup(x) : x);
  const open = (o) => {
    active.add(o);
    const k = o.get(K);
    const ko = resolve(k);
    if (ko instanceof PDFArray) return { o, arr: ko, i: ko.size() - 1 };
    if (ko instanceof PDFDict) return { o, single: k, i: 0 };
    return { o, i: -1 };
  };
  const take = (f, goes) => {
    if (goes) { if (f.arr) f.arr.remove(f.i); else { f.o.delete(K); f.emptied = true; } }
    f.i--;
  };
  const close = (f) => {
    const empty = f.arr ? f.arr.size() === 0 : !!f.emptied;
    const goes = empty && String(f.o.get(N('S')) || '') === '/Form';
    active.delete(f.o);
    decided.set(f.o, goes);
    return goes;
  };
  const stack = [open(root)];
  while (stack.length) {
    const f = stack[stack.length - 1];
    if (f.i < 0) { const goes = close(f); stack.pop(); if (stack.length) take(stack[stack.length - 1], goes); continue; }
    const o = resolve(f.arr ? f.arr.get(f.i) : f.single);
    if (!(o instanceof PDFDict)) { take(f, false); continue; } // (marked content by number: stays)
    if (String(o.get(N('Type')) || '') === '/OBJR') { take(f, boxes.has(String(o.get(N('Obj'))))); continue; }
    if (decided.has(o)) { take(f, decided.get(o)); continue; }
    if (active.has(o)) { take(f, false); continue; } // (a loop)
    stack.push(open(o));
  }
}
// A page listing an annotation that isn't in the file (which viewers warn about): that entry goes.
function dropDeadAnnots(doc) {
  for (const pg of doc.getPages()) {
    const annots = pg.node.lookupMaybe(ANNOTS, PDFArray);
    for (let i = (annots?.size() || 0) - 1; i >= 0; i--) {
      const r = annots.get(i);
      if (r instanceof PDFRef && !doc.context.lookup(r)) annots.remove(i);
    }
  }
}

// Whether a markup that's printed lies over one of the PDF's own field boxes that's printed: those
// are drawn over the page by the printer, so the form is drawn into the page first and the markups
// over it. Only the pages printed (pages: their indexes, or all), and only boxes a printer draws
// (Print flag, not Hidden). Boxes are found from each page's own list, so a box that doesn't name
// its page (/P) is still found.
function markupOverField(doc, list, all, pages = null, layers = null, leaveOut = null) {
  const pgs = doc.getPages();
  const printed = pages ? new Set(pages) : null;
  const ctx = doc.context;
  // A box on a layer that's off in the print doesn't cover anything: the layers given (by name), and
  // for one not given, the file's own default (off when listed in /D /OFF). A box on a membership
  // dictionary (OCMD) counts as shown: its rule isn't worked out here.
  const named = new Map((layers || []).filter((l) => !l.mixed?.visible).map((l) => [l.name, l.visible]));
  // (the file's default: everything on but /OFF, or with /BaseState /OFF, everything off but /ON)
  const fileOff = (() => {
    try {
      const D = doc.catalog.lookupMaybe(OCPROPS, PDFDict)?.lookupMaybe(N('D'), PDFDict);
      const list = (k) => new Set((D?.lookupMaybe(N(k), PDFArray)?.asArray() || []).map(String));
      if (String(D?.get(N('BaseState')) || '') === '/OFF') { const on = list('ON'); return (r) => !on.has(r); }
      const off = list('OFF');
      return (r) => off.has(r);
    } catch { return () => false; }
  })();
  const layerOff = (d) => {
    const v = ocOf(ctx, d.get(N('OC')));
    if (!(v instanceof PDFRef)) return false;
    const g = ctx.lookup(v);
    if (String(g?.get?.(N('Type')) || '') !== '/OCG') return false;
    const name = decode(g.get(N('Name'))) || '';
    // (one of several with its name, and the one left out of printing or exporting)
    if (leaveOut && leftOutOf(g, leaveOut) && (layers || []).some((l) => l.name === name && l.mixed?.[leaveOut.toLowerCase()])) return true;
    return named.has(name) ? !named.get(name) : fileOff(String(v));
  };
  const boxes = new Map();
  pgs.forEach((page, pi) => {
    if (printed && !printed.has(pi)) return;
    const annots = page.node.lookupMaybe(ANNOTS, PDFArray);
    for (let i = 0; i < (annots?.size() || 0); i++) {
      const d = annots.lookupMaybe(i, PDFDict);
      if (!d || subtypeOf(d) !== 'Widget') continue;
      const flags = d.lookup(N('F'))?.asNumber?.() || 0;
      if (flags & 2 || !(flags & 4) || layerOff(d)) continue;
      const r = d.lookupMaybe(N('Rect'), PDFArray)?.asArray().map((x) => doc.context.lookup(x)?.asNumber?.());
      if (!r || r.length < 4 || !r.slice(0, 4).every(Number.isFinite)) continue;
      const [x1, y1, x2, y2] = [Math.min(r[0], r[2]), Math.min(r[1], r[3]), Math.max(r[0], r[2]), Math.max(r[1], r[3])];
      if (!(x2 > x1 && y2 > y1)) continue;
      if (!boxes.has(pi)) boxes.set(pi, []);
      boxes.get(pi).push([x1, y1, x2, y2]);
    }
  });
  if (!boxes.size) return false;
  return list.some((it) => {
    const bs = boxes.get(it.page);
    if (!bs) return false;
    const pts = primPoints(primitives(it, { rot: pgs[it.page]?.getRotation().angle || 0, items: all }));
    if (!pts.length) return false;
    const [x1, y1, x2, y2] = bbox(pts);
    return bs.some(([a, b, c, d]) => x1 < c && x2 > a && y1 < d && y2 > b);
  });
}

// For the Mac and Windows apps' fast drawing: a copy of the PDF where some of the form fields the page
// shows (PlanMark lays its own boxes over the ones people fill in) are drawn into the page, each with its
// own look (its appearance stream, exactly as saved), and taken off as fields:
// - read-only text: some macOS versions don't draw a read-only field's text (Exhibit 15-B on a MacBook:
//   its answers missing), but every version draws page content.
// - signatures, push buttons and read-only fields that have to do with layers, on one themselves or with
//   parts of their look on one: PDFium draws fields without looking at layers, but page content with them.
// One on a layer that has no look saved (PDFium makes one up) can't be drawn in: it's marked hidden while
// its layer is off, by `oc`, PDF.js's record of what's on.
// Answers the bytes unchanged when there's nothing to do. Only for drawing: never saved.
export async function fieldsIntoPages(bytes, oc = null) {
  const doc = await PDFDocument.load(bytes, { updateMetadata: false, parseSpeed: ParseSpeeds.Fastest });
  const inherit = (d, key) => { for (let x = d, k = 0; x instanceof PDFDict && k < 20; x = x.lookup(PDFName.of('Parent')), k++) { const v = x.lookup(PDFName.of(key)); if (v !== undefined) return v; } return undefined; };
  const num = (v) => (v instanceof PDFNumber ? v.asNumber() : 0);
  // Whether anything a look draws with is on a layer, however deeply it's nested.
  const layered = (dict, seen = new Set()) => {
    if (!(dict instanceof PDFDict) || seen.has(dict) || seen.size > 500) return false;
    seen.add(dict);
    if (dict.has(PDFName.of('OC'))) return true;
    const res = dict.lookup(PDFName.of('Resources'));
    if (!(res instanceof PDFDict)) return false;
    if (res.lookup(PDFName.of('Properties')) instanceof PDFDict) return true;
    return ['XObject', 'Pattern'].some((k) => {
      const all = res.lookup(PDFName.of(k));
      return all instanceof PDFDict && all.keys().some((n) => { const o = all.lookup(n); return layered(o instanceof PDFStream ? o.dict : o, seen); });
    });
  };
  // Whether a field's layer (or a set of layers it depends on) is off.
  const isOff = (ref) => {
    const g = oc && layerGroup(doc.context, ref);
    return !!g && !oc.isVisible(g);
  };
  let made = 0;
  let hid = 0;
  for (const page of doc.getPages()) {
    const annots = page.node.Annots();
    if (!annots) continue;
    const keep = [];
    let ops = '';
    for (let i = 0; i < annots.size(); i++) {
      const raw = annots.get(i);
      const a = annots.lookup(i);
      const take = (() => {
        if (!(a instanceof PDFDict) || a.lookup(PDFName.of('Subtype'))?.toString() !== '/Widget') return null;
        const ft = inherit(a, 'FT')?.toString();
        const ff = num(inherit(a, 'Ff'));
        if (!(ff & 1) && ft !== '/Sig' && !(ft === '/Btn' && ff & 0x10000)) return null; // (one to fill in)
        const flags = num(a.lookup(PDFName.of('F')));
        if (flags & (2 | 32)) return null; // (hidden: not drawn anyway)
        const ap = a.lookup(PDFName.of('AP'));
        let nRef = ap instanceof PDFDict ? ap.get(PDFName.of('N')) : null;
        let n = nRef instanceof PDFRef ? doc.context.lookup(nRef) : nRef;
        if (n instanceof PDFDict) { // (a look per state: the one it's in)
          const as = a.lookup(PDFName.of('AS'));
          nRef = as instanceof PDFName ? n.get(as) : null;
          n = nRef instanceof PDFRef ? doc.context.lookup(nRef) : nRef;
        }
        const layer = a.get(PDFName.of('OC'));
        if (!(n instanceof PDFStream)) { // (no look of its own)
          if (layer && isOff(layer)) { a.set(PDFName.of('F'), PDFNumber.of(flags | 2)); hid++; }
          return null;
        }
        if (!(ft === '/Tx' && ff & 1) && !layer && !layered(n.dict)) return null; // (drawn well enough as a field)
        const rect = a.lookup(PDFName.of('Rect'));
        const bb = n.dict.lookup(PDFName.of('BBox'));
        if (!(rect instanceof PDFArray) || !(bb instanceof PDFArray)) return null;
        const r = rect.asArray().map(num);
        const b = bb.asArray().map(num);
        const m = n.dict.lookup(PDFName.of('Matrix')) instanceof PDFArray ? n.dict.lookup(PDFName.of('Matrix')).asArray().map(num) : [1, 0, 0, 1, 0, 0];
        // (the box as the form's own matrix turns it, then fitted to the field's rectangle: PDF 12.5.5)
        const pts = [[b[0], b[1]], [b[2], b[1]], [b[0], b[3]], [b[2], b[3]]].map(([x, y]) => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]]);
        const tx0 = Math.min(...pts.map((p) => p[0])), tx1 = Math.max(...pts.map((p) => p[0]));
        const ty0 = Math.min(...pts.map((p) => p[1])), ty1 = Math.max(...pts.map((p) => p[1]));
        const rx0 = Math.min(r[0], r[2]), rx1 = Math.max(r[0], r[2]), ry0 = Math.min(r[1], r[3]), ry1 = Math.max(r[1], r[3]);
        if (!(tx1 > tx0 && ty1 > ty0)) return null;
        // (a field's look often doesn't say it's a form XObject, which drawing it from the page needs)
        n.dict.set(PDFName.of('Type'), PDFName.of('XObject'));
        n.dict.set(PDFName.of('Subtype'), PDFName.of('Form'));
        const sx = (rx1 - rx0) / (tx1 - tx0), sy = (ry1 - ry0) / (ty1 - ty0);
        // One that stays upright on a turned page (NoRotate) turns about its top left corner (PDF 12.5.3).
        const turn = flags & 16 ? (((page.getRotation().angle % 360) + 360) % 360) : 0;
        const [cos, sin] = [[1, 0], [0, 1], [-1, 0], [0, -1]][Math.round(turn / 90) % 4];
        const upright = turn ? [cos, sin, -sin, cos, rx0 - rx0 * cos + ry1 * sin, ry1 - rx0 * sin - ry1 * cos] : null;
        return { ref: nRef instanceof PDFRef ? nRef : doc.context.register(n), layer, upright, cm: [sx, 0, 0, sy, rx0 - tx0 * sx, ry0 - ty0 * sy] };
      })();
      if (!take) { keep.push(raw); continue; }
      const { XObject, Resources } = page.node.normalizedEntries();
      let props = Resources.lookup(PDFName.of('Properties'));
      if (take.layer && !(props instanceof PDFDict)) { props = doc.context.obj({}); Resources.set(PDFName.of('Properties'), props); }
      let name; // (one the page doesn't use yet)
      do name = `PMro${made++}`; while (XObject.has(PDFName.of(name)) || (props instanceof PDFDict && props.has(PDFName.of(name))));
      XObject.set(PDFName.of(name), take.ref);
      const cm = (m) => `${m.map((v) => +v.toFixed(6)).join(' ')} cm`;
      const draw = `q ${take.upright ? `${cm(take.upright)} ` : ''}${cm(take.cm)} /${name} Do Q\n`;
      if (take.layer) props.set(PDFName.of(name), take.layer); // the field's own layer
      ops += take.layer ? `/OC /${name} BDC\n${draw}EMC\n` : draw;
    }
    if (!ops) continue;
    page.node.set(PDFName.of('Annots'), doc.context.obj(keep));
    // (the page's own drawing kept in q…Q, so whatever it leaves set doesn't move the fields)
    const old = page.node.Contents();
    const parts = old instanceof PDFArray ? old.asArray() : old ? [page.node.get(PDFName.of('Contents'))] : [];
    const pre = doc.context.register(doc.context.stream('q\n'));
    const post = doc.context.register(doc.context.stream(`Q\n${ops}`));
    page.node.set(PDFName.of('Contents'), doc.context.obj([pre, ...parts, post]));
  }
  return made || hid ? doc.save({ useObjectStreams: false }) : bytes;
}

// ---------- printing ----------

// The PDF that's handed to the printer: markups (and filled-in form values) drawn into the pages,
// layers on/off as they are on screen, and only the chosen pages.
// all: every markup, when `items` are only some of them (count numbers, legends and measurements
// are worked out from all of them). annotView: other apps' markups baked in as they show on screen
// (not hidden, not set not to be seen) rather than as they print.
// pageOf: as in flattenItems. fieldsView: form fields drawn in as they show on screen (fields set not
// to print kept, ones set not to be seen left out), always, before the markups go over them.
export async function printPdf(baseBytes, items, { pages, markups = true, drawing = true, getAsset, layers, formValues, getFont, bakeAnnots = false, keepLinks = false, skipped = null, all = items, annotView = false, pageOf = null, fieldsView = false, looks, leaveOut = null, renameLayers = [] } = {}) {
  let bytes = baseBytes;
  if (!drawing) { // markups only: the same pages (size, turn), blank
    const blank = await PDFDocument.load(bytes, { updateMetadata: false });
    for (const pg of blank.getPages()) {
      pg.node.set(PDFName.of('Contents'), blank.context.register(blank.context.stream('')));
      // Other apps' markups stay (they're markups too); form fields are part of the drawing.
      const annots = pg.node.lookupMaybe(ANNOTS, PDFArray);
      for (let i = (annots?.size() || 0) - 1; i >= 0; i--) if (subtypeOf(annots.lookupMaybe(i, PDFDict) || blank.context.obj({})) === 'Widget') annots.remove(i);
    }
    blank.catalog.delete(PDFName.of('AcroForm')); // (and the form itself, so nothing draws its boxes back)
    bytes = await blank.save();
  }
  const hidden = new Set((layers || []).filter((l) => !l.visible).map((l) => l.name));
  // (a markup on a layer of its own among several with one name, or on a rule about several: by that)
  let own = () => null;
  if (renameLayers?.length || items.some((it) => it.layerKey)) {
    const ldoc = await PDFDocument.load(bytes, { updateMetadata: false, parseSpeed: ParseSpeeds.Fastest });
    if (renameLayers?.length) { applyLayers(ldoc, { rename: renameLayers }); bytes = await ldoc.save({ updateFieldAppearances: false }); }
    own = ownLayerShows(ldoc, { layers, leaveOut });
  }
  const show = (it) => it.type !== 'viewport' && !it.hidden && (it.type !== 'link' || linkVisible(it)) && it.type !== 'field' && (own(it) ?? !(it.layer && hidden.has(it.layer)));
  // The form's values first, then the markups over them: a highlight (or any markup) drawn over a
  // field's value stays on top of it, as on screen, rather than the field's box covering it.
  // (a form no one has typed in is otherwise left as it is: the printer draws its boxes)
  // (Fields made here too. On paper also when the markups are left out: they're part of the drawing.)
  const fields = markups || (bakeAnnots && drawing) ? items.filter((it) => it.type === 'field') : [];
  const list = markups ? items.filter(show) : [];
  const typed = fields.length || (formValues && Object.keys(formValues).length);
  let formOk = true; // false: the form couldn't be drawn in, and no save of this copy makes its looks again
  if (drawing && (typed || list.length || fieldsView)) { // form fields are part of the drawing
    const fdoc = await PDFDocument.load(bytes, { updateMetadata: false });
    let over = false;
    try { over = !typed && markupOverField(fdoc, list, items, pages, layers, leaveOut); } catch (err) { console.warn('Form fields not checked for markups over them:', err); }
    if (typed || over || fieldsView) {
      await applyForm(fdoc, fields, formValues, getFont);
      try { await flattenFields(fdoc, { print: !fieldsView, view: fieldsView, skipped, pages }); } catch (err) {
        // Left as a form for the printer to draw: saved without making the looks again (which is what
        // failed), and the user told the values may not print, nor markups over them on top.
        console.warn('Form not drawn into the print:', err);
        formOk = false;
        skipped?.push('FormNotFlat');
      }
      bytes = await fdoc.save({ updateFieldAppearances: formOk });
    }
  }
  if (markups) {
    if (list.length) bytes = await flattenItems(bytes, list, all, { keepData: false, getAsset, layers, updateFieldAppearances: formOk, pageOf, skipped, reportPages: pages, looks, leaveOut });
  }
  const doc = await PDFDocument.load(bytes, { updateMetadata: false });
  // A value that comes without a look (made by an app that leaves drawing it to the viewer) is given one first.
  // (Not when drawing the form in has failed already, and been said.)
  if (bakeAnnots && drawing && formOk && valueWithoutLook(doc, pages, annotView)) {
    try { await flattenFields(doc, { print: !annotView, view: annotView, skipped, pages }); } catch (err) {
      console.warn('Form not drawn into the print:', err);
      formOk = false;
      skipped?.push('FormNotFlat');
    }
  }
  if (bakeAnnots) await printAnnots(doc, { markups, skipped, pages, view: annotView, keepLinks }); // for the print window's sheets (see imposePdf)
  applyLayers(doc, { layers, leaveOut, forDrawing: true });
  if (pages) {
    const keep = new Set(pages);
    const dropping = doc.getPageCount() > keep.size;
    for (let i = doc.getPageCount() - 1; i >= 0; i--) if (!keep.has(i)) doc.removePage(i);
    pruneFields(doc);
    if (pruneResources(doc) && dropping) skipped?.push('Unpruned'); // (to tell the user: see pruneResources)
    dropUnreachable(doc); // a saved copy of some pages mustn't carry the others inside it
  }
  forgetLayerKeys(doc);
  leaveOutWorkingData(doc);
  return doc.save({ updateFieldAppearances: formOk });
}

// A printed, flattened or markup-free copy holds what its pages show. What PlanMark and Bluebeam keep in the
// PDF for working on it is left out: the lists about the whole PDF (pay items, RFIs, columns…), the photos and
// copies of stamp artwork (a stamp drawn on a page has its own), and the markups kept inside flattened drawings
// for bringing them back. Those drawings stay.
function leaveOutWorkingData(doc) {
  for (const k of doc.catalog.keys()) if (/^(PM|BSI)/.test(k.decodeText())) doc.catalog.delete(k); // (as in toPdfA)
  for (const { node } of doc.getPages()) {
    for (const { stream } of meltedOn(node)) { stream.dict.delete(BBTYPE); stream.dict.delete(ANNOTS); }
    node.delete(PMFLAT);
    // (values of the custom columns in other apps' markups left on the page)
    for (const r of node.lookupMaybe(ANNOTS, PDFArray)?.asArray() || []) {
      const d = doc.context.lookup(r);
      if (d instanceof PDFDict) d.delete(N('BSIColumnData'));
    }
  }
  dropUnreachable(doc); // (taken off the list isn't enough: nothing of them stays inside the file)
}

// Whether a form field on these pages has a value but nothing drawn for it (one that prints, or with view
// one that shows: as printAnnots goes by). Signatures aren't given a look: one without is invisible.
function valueWithoutLook(doc, pages, view = false) {
  const only = pages ? new Set(pages) : null;
  return doc.getPages().some((page, i) => (!only || only.has(i)) && (page.node.lookupMaybe(ANNOTS, PDFArray)?.asArray() || []).some((r) => {
    const d = doc.context.lookup(r);
    if (!(d instanceof PDFDict) || subtypeOf(d) !== 'Widget' || unseenSignature(doc.context, d)) return false;
    const flags = d.lookup(N('F'))?.asNumber?.() || 0;
    if (view ? (flags & 2) || (flags & 32) : !(flags & 4) || (flags & 2)) return false;
    return !d.lookupMaybe(N('AP'), PDFDict)?.get(N('N')) && widgetHasValue(doc.context, d);
  }));
}

// ---------- markups made by other apps (Bluebeam, Acrobat, Preview…) ----------
//
// They stay exactly as they are in the PDF until you change one. The common kinds (shapes, lines,
// text boxes and callouts, ink, text highlights) are converted into PlanMark markups the moment you
// pick one, so everything about them is editable. The rest (stamps, measurements, notes, signatures…)
// keep their own appearance and data and can be moved, have their comment edited, or be deleted.

// A line of a measurement's text that is just its value ("40.00 ft", "40'-6 1/2\"", "R 5.00 ft",
// "1,234.5 sq ft", "90.00 °"), the whole line: "12 inch clearance required" is a note, not a value.
const VALUE_NUM = String.raw`[-+]?(?:\d[\d,]*(?:\.\d*)?|\.\d+)`;
const VALUE_UNIT = String.raw`(?:ft|feet|foot|in|inch|inches|yd|yds|yards?|mi|miles?|m|mm|cm|km|sq\.?\s*(?:ft|in|yd|m|mi|km)|ft²|m²|yd²|in²|km²|sf|sy|ac|acres?|°|deg|degrees?|cu\.?\s*(?:ft|in|yd|m)|cf|cy|m³|ft³|yd³)\.?`;
const VALUE_LINE = new RegExp(String.raw`^(?:[RØ⌀]\s*|[CD]\s=\s)?(?:${VALUE_NUM}\s*'(?:\s*-?\s*${VALUE_NUM}(?:\s+\d+\/\d+)?\s*")?|${VALUE_NUM}(?:\s+\d+\/\d+)?\s*"|${VALUE_NUM}\s*${VALUE_UNIT})$`, 'i');
export const isValueLine = (x) => VALUE_LINE.test(String(x).trim());
const CONVERTIBLE = new Set(['Square', 'Circle', 'Line', 'PolyLine', 'Polygon', 'Ink', 'FreeText', 'Highlight', 'Underline', 'StrikeOut', 'Squiggly']);
const SKIP_TYPES = new Set(['Link', 'Widget', 'Popup']);
const KIND_NAMES = {
  Square: 'Rectangle', Circle: 'Ellipse', Line: 'Line', PolyLine: 'Polyline', Polygon: 'Polygon', Ink: 'Pen', FreeText: 'Text box',
  Highlight: 'Highlight', Underline: 'Underline', StrikeOut: 'Strikethrough', Squiggly: 'Squiggly underline', Stamp: 'Stamp',
  Text: 'Note', FileAttachment: 'Attachment', Caret: 'Insert text', Sound: 'Sound', Redact: 'Redaction',
};

const subtypeOf = (d) => String(d.get(N('Subtype')) || '').replace(/^\//, '');
const nums = (d, k) => {
  const a = d.lookupMaybe(N(k), PDFArray);
  if (!a) return null;
  const out = [];
  for (let i = 0; i < a.size(); i++) { const v = a.lookup(i); if (v instanceof PDFNumber) out.push(v.asNumber()); }
  return out;
};
const text = (d, k) => decode(d.lookup(N(k))) || '';
const hexColor = (a) => {
  if (!a?.length) return null;
  let [r, g, b] = a;
  if (a.length === 1) [r, g, b] = [a[0], a[0], a[0]];
  if (a.length === 4) { const k = a[3]; [r, g, b] = [(1 - a[0]) * (1 - k), (1 - a[1]) * (1 - k), (1 - a[2]) * (1 - k)]; }
  return `#${[r, g, b].map((v) => Math.round(Math.max(0, Math.min(1, v)) * 255).toString(16).padStart(2, '0')).join('')}`;
};
// "D:20261008143000-05'00'" -> ISO
export function isoDate(s) {
  const m = /D:(\d{4})(\d{2})?(\d{2})?(\d{2})?(\d{2})?(\d{2})?(?:([+-])(\d{2})'?(\d{2})?'?)?/.exec(s || '');
  if (!m) return null;
  // (a time with an offset, as Bluebeam and Acrobat write it, -08'00': read as the moment it was)
  const off = m[7] ? (m[7] === '-' ? -1 : 1) * ((+m[8] || 0) * 60 + (+m[9] || 0)) : 0;
  const d = new Date(Date.UTC(+m[1], (+m[2] || 1) - 1, +m[3] || 1, +m[4] || 0, +m[5] || 0, +m[6] || 0) - off * 60000);
  return Number.isNaN(+d) ? null : d.toISOString();
}
const isMeasurement = (d) => d.has(N('Measure')) || /Dimension|Angle|Radius|Volume/.test(String(d.get(N('IT')) || ''));
// The scale of a measurement made in another app (Foxit, Acrobat, Bluebeam), from its /Measure
// dictionary: { inchesPerPt (real inches per PDF point), unit ('ft', 'yd', 'm'…), ratio (its own
// wording, e.g. "1 in = 20 ft") }, or null. Real units per point = X[0].C, then × D[0].C into D[0].U
// (Foxit writes the ratio text as X's unit and the real unit in D).
const UNIT_INCHES = { in: 1, inch: 1, inches: 1, '"': 1, ft: 12, "'": 12, feet: 12, yd: 36, mi: 63360, mm: 1 / 25.4, cm: 1 / 2.54, m: 1 / 0.0254, km: 1000 / 0.0254 };
export function measureScaleOf(d) {
  const m = d.lookupMaybe(N('Measure'), PDFDict);
  if (!m) return null;
  const first = (k) => m.lookupMaybe(N(k), PDFArray)?.lookupMaybe(0, PDFDict);
  const X = first('X');
  const c = X?.lookupMaybe(N('C'), PDFNumber)?.asNumber();
  if (!(c > 0)) return null;
  const D = first('D');
  const du = D && text(D, 'U').trim().toLowerCase();
  let inchesPerPt;
  let unit;
  if (du && UNIT_INCHES[du]) {
    unit = du;
    inchesPerPt = c * (D.lookupMaybe(N('C'), PDFNumber)?.asNumber() ?? 1) * UNIT_INCHES[du];
  } else {
    unit = text(X, 'U').trim().toLowerCase();
    if (!UNIT_INCHES[unit]) return null;
    inchesPerPt = c * UNIT_INCHES[unit];
  }
  // (feet, then inches: shown so, to the fraction of an inch it rounds to)
  const D2 = m.lookupMaybe(N('D'), PDFArray);
  const second = D2 && D2.size() > 1 ? D2.lookupMaybe(1, PDFDict) : null;
  const ftin = UNIT_INCHES[unit] === 12 && !!second && UNIT_INCHES[text(second, 'U').trim().toLowerCase()] === 1;
  return inchesPerPt > 0 ? { inchesPerPt, unit, ratio: text(m, 'R'), ...(ftin ? { ftin, ...(inchDenominator(m) ? { denom: inchDenominator(m) } : {}) } : {}) } : null;
}
// Which PlanMark measurement another app's is: by Bluebeam's intent (/IT) where it names one.
const MEASURE_INTENTS = { PolyLineAngle: 'angle', PolygonRadius: 'radius', PolygonVolume: 'volume', CircleDimension: 'radius' };
const measureKind = (kind, d) => MEASURE_INTENTS[String(d?.get(N('IT')) || '').slice(1)] || ({ Line: 'measure', PolyLine: 'polylength', Polygon: 'area' })[kind];


// Groups as Bluebeam (and Acrobat) store them: members point at one annotation with /IRT and
// /RT /Group (chains allowed); Bluebeam's lead also lists the members' names in /GroupNesting.
// Returns Map(annotation ref string -> the ref string of its group's root), for grouped ones only.
const isGroupLink = (d) => String(d?.get(N('RT')) || '') === '/Group' && !!d.get(N('IRT'));
const isCountItem = (d) => String(d?.get(N('IT')) || '') === '/PolygonCount';
// The middle of a count item's marker (its /Vertices' box), or null.
// A count item's marker style (/CountStyle, a name looked up: a ref, null or anything else is no style,
// so nothing odd is saved back).
const countStyleIn = (d) => { const cs = d.lookup(N('CountStyle')); return cs instanceof PDFName ? cs.decodeText().replace(/^\//, '') : ''; };
// A count item's marker around its point (at): its Size, and its shape when not a circle (Bluebeam's
// check mark, square…): its outline around the point, kept to be drawn and saved back as it was.
// (markerSize: the size it came in at, so the shape grows and shrinks with the marker's Size)
function countMarkerIn(d, at) {
  const v = pairs(nums(d, 'Vertices') || []);
  const b = bbox(v);
  const style = countStyleIn(d);
  const size = Math.max(2, Math.round(Math.max(b[2] - b[0], b[3] - b[1]) / 2 * 10) / 10);
  const shape = style && style !== 'Circle' && v.length > 2 ? { countStyle: style, markerSize: size, marker: v.map(([x, y]) => [Math.round((x - at[0]) * 1000) / 1000, Math.round((y - at[1]) * 1000) / 1000]) } : {};
  return { size, shape };
}
const countItemAt = (d) => {
  const v = nums(d, 'Vertices');
  if (!(v?.length >= 4)) return null;
  const b = bbox(pairs(v));
  return [(b[0] + b[2]) / 2, (b[1] + b[3]) / 2];
};
// The name given to a group in Bluebeam (its lead's /GroupNesting starts with it): { groupName }, or
// nothing for a plain "Group".
function groupNameOf(annots, root) {
  for (let i = 0; i < (annots?.size() || 0); i++) {
    if (String(annots.get(i)) !== root) continue;
    const a = annots.lookupMaybe(i, PDFDict)?.lookupMaybe(N('GroupNesting'), PDFArray);
    const name = a?.size() ? (decode(a.lookup(0)) || '').trim() : '';
    return name && name !== 'Group' && !name.startsWith('/') ? { groupName: name } : {};
  }
  return {};
}
function groupRoots(annots) {
  const byRef = new Map();
  for (let i = 0; i < (annots?.size() || 0); i++) byRef.set(String(annots.get(i)), annots.lookupMaybe(i, PDFDict));
  const out = new Map();
  for (const [ref, d] of byRef) {
    if (!isGroupLink(d) || d.has(PMREPLY) || isCountItem(d)) continue; // a Cloud Callout's clouds, a count's items: not groups
    let root = String(d.get(N('IRT')));
    for (let n = 0; n < 32 && isGroupLink(byRef.get(root)); n++) root = String(byRef.get(root).get(N('IRT')));
    if (!byRef.has(root)) continue;
    out.set(ref, root);
    out.set(root, root);
  }
  return out;
}
const groupKey = (pi, root) => `pdfg${pi}-${root.replace(/\D+/g, '-')}`;

const flagsOf = (d) => d.lookupMaybe(N('F'), PDFNumber)?.asNumber() || 0;
// Hidden, or NoView (32: not shown on screen, maybe printed): not listed or picked, left as it is.
const isHidden = (d) => (flagsOf(d) & (2 | 32)) !== 0;

// A shape that draws nothing: no appearance of its own and a border 0 wide, with no fill. Acrobat
// leaves hundreds of these on CAD drawings ("AutoCAD SHX Text": rectangles over the drawing's text,
// holding that text so it can be searched). They aren't anyone's markups: not listed or picked, and
// left in the file as they are.
const DRAWN_SHAPES = new Set(['Square', 'Circle', 'Polygon', 'PolyLine', 'Line', 'Ink']);
function drawsNothing(d, kind) {
  if (!DRAWN_SHAPES.has(kind) || d.has(N('IC'))) return false;
  const ap = d.lookupMaybe(N('AP'), PDFDict);
  if (ap?.get(N('N'))) return false;
  const bw = d.lookupMaybe(N('BS'), PDFDict)?.lookupMaybe(N('W'), PDFNumber)?.asNumber() ?? nums(d, 'Border')?.[2];
  return bw === 0;
}

// Markups whose look or behaviour PlanMark's version of them couldn't keep, so they're left exactly as
// they are (listed and picked, not converted) rather than changed when the file is next saved:
// - set not to print (flags without Print): a PlanMark markup always prints;
// - a measurement calibrated differently up and across (/Measure /Y, or /CYX not 1): PlanMark's
//   measurements from other apps take one scale;
// - an appearance drawing more than the shape itself (a picture, shading or words in a shape's
//   appearance, or a rectangle or ellipse whose appearance draws extra lines): only the shape would
//   come across.
// - Bluebeam's Flag, and a text box with no words that still shows something (only a border or a
//   background): PlanMark leaves its own empty text boxes out when it saves, so it would be lost.
function wordlessBox(d) {
  if (isPlusText(d)) return false; // (a Cloud+'s, with or without words, is kept with its clouds)
  if (d.has(N('Flag'))) return true; // (a flag's words are its comment, not shown on it)
  if (text(d, 'Contents').trim() || text(d, 'RC').replace(/<[^>]+>/g, ' ').replace(/&nbsp;|&#160;/g, ' ').trim() || nums(d, 'CL')?.length >= 4) return false;
  const w = d.lookupMaybe(N('BS'), PDFDict)?.lookupMaybe(N('W'), PDFNumber)?.asNumber() ?? nums(d, 'Border')?.[2] ?? 1; // (the PDF standard's 1 when it doesn't say)
  return w > 0 || !!nums(d, 'C')?.length || !!nums(d, 'IC')?.length;
}
// Bluebeam's diameter: a circle with a line across it. (Only one whose words are its diameter, 384 or
// none, or its circumference, 130: one showing its area or both stays Bluebeam's own.)
const plainDiameter = (d) => String(d.get(N('IT')) || '') === '/CircleDimension' && d.has(N('Measure'))
  && [384, 130].includes(shownIn(d) ?? 384);
// What a measurement's words show there: Bluebeam's /MeasurementTypes (128, plus 2 a length or a
// circumference, 8 a volume's depth, 256 a diameter…).
const shownIn = (d) => d.lookupMaybe(N('MeasurementTypes'), PDFNumber)?.asNumber() ?? null;
function keptAsIs(d, kind) {
  if (kind === 'FreeText' && wordlessBox(d)) return true;
  if (!(flagsOf(d) & 4)) return true; // (no /F at all means 0: not printed, as the PDF standard says)
  if (isMeasurement(d)) {
    const m = d.lookupMaybe(N('Measure'), PDFDict);
    const cyx = m?.lookupMaybe(N('CYX'), PDFNumber)?.asNumber();
    if (Number.isFinite(cyx) && Math.abs(cyx - 1) > 1e-6) return true;
    const cOf = (k) => m?.lookupMaybe(N(k), PDFArray)?.lookupMaybe(0, PDFDict)?.lookupMaybe(N('C'), PDFNumber)?.asNumber();
    const y = cOf('Y');
    if (Number.isFinite(y) && Math.abs(y - (cOf('X') ?? y)) > 1e-9 * Math.max(1, Math.abs(y))) return true;
  }
  const ap = appearanceOf(d);
  if (ap === false) return true; // (an appearance it can't read, or a state it can't find: it can't say what shows)
  if (!ap) return false;
  const drawn = highlightInside(d, ap) ?? ap.src;
  if (drawsArtwork(drawn)) return true; // a picture, a shading or a form of artwork drawn in it, a text box's too
  if (kind === 'FreeText') return false; // (its appearance draws its words, as PlanMark's does)
  const body = stripStrings(drawn);
  // (words drawn in a shape; a line type's letters are the line type's, drawn again from its /LineStyle)
  if (!isMeasurement(d) && !(kind !== 'Ink' && letteredLine(d, drawn)) && /(^|[\s\]>)])BT(?=[\s\[</(]|$)/.test(body)) return true;
  const cloudy = String(d.lookupMaybe(N('BE'), PDFDict)?.get(N('S')) || '') === '/C';
  // (a hatch it carries as Bluebeam's, drawn as lines, is the hatch: not extra lines)
  if ((kind === 'Square' || kind === 'Circle') && !cloudy && String(d.get(N('IT')) || '') !== '/CircleArc' && !plainDiameter(d) && !(d.has(N('Pattern')) && hatchOfAnnot(d))) {
    const bw = d.lookupMaybe(N('BS'), PDFDict)?.lookupMaybe(N('W'), PDFNumber)?.asNumber() ?? nums(d, 'Border')?.[2] ?? 1;
    if (drawsExtraLines(body, bw)) return true;
  }
  return false;
}
// A line drawn with a line type's letters and no other words (its strings, each one of the letters).
function letteredLine(d, src) {
  const p = lineTypeFromBluebeam(d)?.linePattern;
  const letters = new Set((p ? [p, ...(p.more || [])] : []).flatMap((l) => l.els.filter((e) => e.k === 'text').map((e) => String(e.s).trim())));
  if (!letters.size) return false;
  const strings = [];
  stripStrings(src, strings);
  return strings.every((t) => !t.trim() || letters.has(t.trim()));
}
// Strings and comments out of a content stream (so words in them aren't read as operators).
// (literal strings may hold balanced brackets and escapes; NUL is white space in PDF, as \s is in JS)
// found: a list the strings are put in, as text.
function stripStrings(src, found = null) {
  let out = '';
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (ch === '(') {
      let depth = 1;
      const from = i;
      for (i++; i < src.length && depth; i++) {
        if (src[i] === '\\') i++;
        else if (src[i] === '(') depth++;
        else if (src[i] === ')') depth--;
      }
      i--;
      found?.push(PDFString.of(src.slice(from + 1, i)).decodeText());
      out += ' ';
    } else if (ch === '%') {
      while (i + 1 < src.length && src[i + 1] !== '\r' && src[i + 1] !== '\n') i++;
      out += ' ';
    } else out += ch === '\0' ? ' ' : ch;
  }
  return out;
}
// A rectangle or ellipse's appearance that draws more than its outline (and its fill, maybe drawn
// on its own): a line across it, a second shape. Each piece of path must be a closed shape (a
// rectangle, or 3 or more sides or curves), at most two of them, lying over each other (an
// outline and its fill: the same box, give or take the border).
function drawsExtraLines(body, bw) {
  const toks = body.match(/[-+]?(?:\d+\.?\d*|\.\d+)|[A-Za-z'"*]+/g) || [];
  const nums = [];
  const drawn = []; // { segs, box } of the pieces of path painted (not ones only used to clip: "W n")
  let pending = [];
  let cur = null;
  const at = (x, y) => { const b = cur.box; b[0] = Math.min(b[0], x); b[1] = Math.min(b[1], y); b[2] = Math.max(b[2], x); b[3] = Math.max(b[3], y); };
  for (const t of toks) {
    if (/^[-+.\d]/.test(t)) { nums.push(+t); continue; }
    const a = nums.splice(0);
    if (t === 'm' && a.length >= 2) { cur = { segs: 0, box: [Infinity, Infinity, -Infinity, -Infinity] }; pending.push(cur); at(a[a.length - 2], a[a.length - 1]); }
    else if (t === 're' && a.length >= 4) { const [x, y, w, h] = a.slice(-4); cur = null; pending.push({ segs: 4, box: [Math.min(x, x + w), Math.min(y, y + h), Math.max(x, x + w), Math.max(y, y + h)] }); }
    else if (cur && (t === 'l' || t === 'c' || t === 'v' || t === 'y') && a.length >= 2) { cur.segs++; for (let i = 0; i + 1 < a.length; i += 2) at(a[i], a[i + 1]); }
    else if (/^(S|s|f|F|f\*|B|B\*|b|b\*)$/.test(t)) { drawn.push(...pending.filter((p) => p.segs > 0)); pending = []; cur = null; }
    else if (t === 'n') { pending = []; cur = null; }
  }
  if (drawn.some((p) => p.segs < 3)) return true; // (a line on its own)
  if (drawn.length > 2) return true;
  if (drawn.length === 2) {
    const tol = Math.max(2, (bw || 1) * 1.5);
    const [p, q] = drawn;
    if (p.box.some((v, i) => Math.abs(v - q.box[i]) > tol)) return true;
  }
  return false;
}
// A markup's normal appearance as shown (/AP /N, or with several states the one /AS names) and its
// text: { stream, src }; null when it has none; false when it has one that can't be read (or its
// /AS state isn't there).
function appearanceOf(d) {
  const ap = d.lookupMaybe(N('AP'), PDFDict);
  if (!ap || !ap.get(N('N'))) return null;
  let n = d.context.lookup(ap.get(N('N')));
  if (n instanceof PDFDict && !(n instanceof PDFStream)) {
    const as = d.get(N('AS'));
    n = as instanceof PDFName ? d.context.lookup(n.get(as)) : null;
  }
  if (!(n instanceof PDFStream)) return false;
  const src = streamText(n);
  return src == null ? false : { stream: n, src };
}
function streamText(n) {
  try { return new TextDecoder('latin1').decode(n instanceof PDFRawStream ? decodePDFRawStream(n).decode() : n.getContents()); } catch { return null; }
}
// Bluebeam draws a markup with its Highlight setting on (/BM /Multiply; its highlighters too) as one form
// inside its appearance, multiplied with the page: that form's own drawing. Null for any other.
function highlightInside(d, ap) {
  if (String(d.lookup(N('BM')) || '') !== '/Multiply') return null;
  const name = /^\s*(?:q\s+)?(?:\/\S+\s+gs\s+)?\/(\S+)\s+Do\s*(?:Q\s*)?$/.exec(stripStrings(ap.src))?.[1];
  const x = name && ap.stream.dict.lookupMaybe(N('Resources'), PDFDict)?.lookupMaybe(N('XObject'), PDFDict)?.lookup(N(name));
  if (!(x instanceof PDFStream) || String(x.dict.get(N('Subtype')) || '') !== '/Form') return null;
  const m = arrNums(x.dict.lookup(N('Matrix')));
  return !m || m.every((v, i) => Math.abs(v - [1, 0, 0, 1, 0, 0][i]) < 1e-6) ? streamText(x) : null;
}
// A note's icon as its appearance draws it (Bluebeam's: a few filled and stroked shapes), for shapes.js
// noteArt; null when it draws anything else (words, a picture, see-through paint, a turned form).
function noteArtIn(d) {
  const ap = appearanceOf(d);
  const box = ap && arrNums(ap.stream.dict.lookup(N('BBox')));
  const m = ap && arrNums(ap.stream.dict.lookup(N('Matrix')));
  if (box?.length !== 4 || !(box[2] > box[0] && box[3] > box[1]) || (m && [m[0] - 1, m[1], m[2], m[3] - 1].some((v) => Math.abs(v) > 1e-6))) return null;
  const own = hexColor(nums(d, 'C')) || '';
  const parts = [];
  let a = [];
  let cmds = [];
  let look = { fill: '#000000', stroke: '#000000', width: 1 };
  const kept = [];
  const r3 = (n) => Math.round(n * 1000) / 1000;
  const at = (i) => [r3(a[i] - box[0]), r3(a[i + 1] - box[1])];
  const last = () => cmds[cmds.length - 1]?.at(-1);
  const paint = (fill, stroke) => {
    if (cmds.length) parts.push({ cmds, ...(fill ? { fill: look.fill === own ? '' : look.fill } : {}), ...(stroke ? { stroke: look.stroke === own ? '' : look.stroke, width: look.width } : {}) });
    cmds = [];
  };
  for (const t of stripStrings(ap.src).match(/[-+]?(?:\d+\.?\d*|\.\d+)|\[|\]|[A-Za-z'"*]+|\S/g) || []) {
    if (/^[-+.\d]/.test(t)) { a.push(+t); continue; }
    switch (t) {
      case '[': case ']': continue;
      case 'm': cmds.push(['M', at(0)]); break;
      case 'l': cmds.push(['L', at(0)]); break;
      case 'c': cmds.push(['C', at(0), at(2), at(4)]); break;
      case 'v': if (!Array.isArray(last())) return null; cmds.push(['C', last(), at(0), at(2)]); break;
      case 'y': cmds.push(['C', at(0), at(2), at(2)]); break;
      case 'h': cmds.push(['Z']); break;
      case 're': { const [x, y, w, h] = [...at(0), a[2], a[3]]; cmds.push(['M', [x, y]], ['L', [x + w, y]], ['L', [x + w, y + h]], ['L', [x, y + h]], ['Z']); break; }
      case 'g': case 'rg': look.fill = hexColor(a); break;
      case 'G': case 'RG': look.stroke = hexColor(a); break;
      case 'w': look.width = a[0]; break;
      case 'd': if (a.length > 1) return null; break; // (dashes)
      case 'i': case 'M': case 'j': case 'J': case 'ri': break;
      case 'q': kept.push({ ...look }); break;
      case 'Q': look = kept.pop() || look; break;
      case 'f': case 'F': paint(true, false); break;
      case 'S': paint(false, true); break;
      case 's': cmds.push(['Z']); paint(false, true); break;
      case 'B': paint(true, true); break;
      case 'b': cmds.push(['Z']); paint(true, true); break;
      default: return null;
    }
    a = [];
  }
  if (!parts.length || parts.some((p) => p.cmds[0][0] !== 'M' || p.cmds.some((c) => c.flat().some((v) => typeof v === 'number' && !Number.isFinite(v))) || p.fill === null || p.stroke === null)) return null;
  return { w: r3(box[2] - box[0]), h: r3(box[3] - box[1]), parts };
}
// (28 less Print: the icon stays one size and upright however the page is zoomed or turned)
const NOTE_PINNED = 8 | 16;
const noteLook = (d) => { const art = noteArtIn(d); return { ...(art ? { art } : {}), ...(d.get(N('Name')) instanceof PDFName ? { icon: d.get(N('Name')).decodeText() } : {}) }; };

// Whether a content stream paints anything PlanMark wouldn't draw again from the markup's own keys:
// a picture (an image, inline or not), a shading, or a form (/Do: artwork of its own, whatever it
// holds). Such a markup is kept as it was made.
function drawsArtwork(src) {
  return /(^|[\s\]>)])(sh|BI|Do)(?=[\s\[</(]|$)/.test(stripStrings(src));
}

// A Bluebeam hatch (/Pattern, Revu's Hatch setting) PlanMark can't draw as it is (a tile of more than
// lines and dots, or turned at an angle), or one over a fill (PlanMark's hatches have none behind
// them): not converted either, so the hatch stays.
const hatched = (d) => !!d.get(N('Pattern')) && (!hatchOfAnnot(d) || (!!hexColor(nums(d, 'IC')) && fillAlpha(d) > 0));

// A Bluebeam markup's hatch (its /Pattern tile, /PatternName and /PatternColor) as PlanMark's:
// { fill, fillPattern, hatchSpec? }, or null when there's none PlanMark can draw. One that's the
// same as a built-in hatch (PlanMark's own, saved) is that one. sheet: the page's turn.
function hatchOfAnnot(d, sheet = 0) {
  const st = d.lookup(N('Pattern'));
  if (!(st instanceof PDFStream)) return null;
  const n = (k) => { const v = st.dict.lookup(N(k)); return v instanceof PDFNumber ? [v.asNumber()] : nums(st.dict, k) || []; };
  // (a turned shape's hatch is turned back in it, so it stays level: as the shape's drawing places it)
  const turn = d.get(N('Rotation')) && arrNums(formOf(d)?.dict.lookup(N('Matrix')));
  const seen = (k) => {
    if (k !== 'Matrix' || turn?.length !== 6) return n(k);
    const [a, b, c, e] = turn;
    const m = n(k).length === 6 ? n(k) : [1, 0, 0, 1, 0, 0];
    return [m[0] * a + m[1] * c, m[0] * b + m[1] * e, m[2] * a + m[3] * c, m[2] * b + m[3] * e, 0, 0].map((v) => (Math.abs(v) < 1e-5 ? 0 : v));
  };
  const src = streamText(st);
  if (src == null) return null;
  const name = text(d, 'PatternName').trim() || decodeName(d.lookup(N('PatternName'))) || 'Bluebeam hatch';
  const spec = specFromTile(seen, src, sheet, name);
  if (!spec) return null;
  const fill = hexColor(nums(d, 'PatternColor')) || hexColor(nums(d, 'C')) || '#000000';
  const key = specId(spec);
  const own = Object.entries(BUILTIN_TILES).find(([, t]) => specId(clipSpec(cleanSpec(t))) === key)?.[0];
  return own ? { fill, fillPattern: own } : { fill, fillPattern: `h:${key}`, hatchSpec: { ...spec, id: key } };
}
const decodeName = (o) => (o instanceof PDFName ? o.decodeText() : '');
// A text box or callout drawn in a shape PlanMark doesn't know the drawing of: not converted, so it keeps
// its shape (Bluebeam's own circle, triangle and hexagon come in: shapes.js BLUEBEAM_SHAPES).
const shapedTextBox = (d, kind) => kind === 'FreeText' && !!d.get(N('Shape')) && !/^\/(Rectangle|Square|None)?$/i.test(String(d.get(N('Shape')))) && !(shapeIn(d) && byRevu(d));
// Bluebeam's Shape setting as PlanMark's (a circle, triangle or hexagon round the text), or ''.
const shapeIn = (d) => Object.keys(BLUEBEAM_SHAPES).find((k) => String(d.get(N('Shape')) || '') === `/${BLUEBEAM_SHAPES[k]}`) || '';

// Bluebeam's Dimension: a length with an arrow at each end and words typed on it, with no scale.
const typedDim = (d) => subtypeOf(d) === 'Line' && String(d.get(N('IT')) || '') === '/LineDimension' && !d.has(N('Measure')) && labelShownIn(d)
  && !!text(d, 'Contents').trim() && nums(d, 'L')?.length >= 4 && !sigNum(d, 'LLO') && measureEndsIn(d).pair.every((e) => e === 'arrow') && !measureEndsIn(d).open;

// Whether PlanMark can make this markup its own without changing how it looks or behaves.
function canTake(d, kind, turned = false) {
  // (a note; not one kept upright on a turned page, which is drawn there about its corner)
  if (kind === 'Text') return !d.has(N('IRT')) && !isStateNote(d) && !!(flagsOf(d) & 4) && !(flagsOf(d) & ~(4 | 128 | NOTE_PINNED)) && [0, turned ? 0 : NOTE_PINNED].includes(flagsOf(d) & NOTE_PINNED) && !!noteArtIn(d);
  return CONVERTIBLE.has(kind) && !shapedTextBox(d, kind) && !hatched(d) && !keptAsIs(d, kind)
    && (!isMeasurement(d) || !!(measureKind(kind, d) && (measureScaleOf(d) || measureKind(kind, d) === 'angle' || typedDim(d))));
}
// A Bluebeam Cloud+ (its text, /ITEx /PolyText, and the clouds pointing at it) is taken whole: the
// refs of every part of one with any part PlanMark can't take, so none of it is (Set of ref strings).
const isPlusText = (x) => String(x?.get(N('ITEx')) || '') === '/PolyText' && subtypeOf(x) === 'FreeText';
function cloudPlusBlocked(annots) {
  const parts = new Map(); // text ref -> [[ref, d]…]
  for (let i = 0; i < (annots?.size() || 0); i++) {
    const d = annots.lookupMaybe(i, PDFDict);
    if (!d || d.has(PM) || d.has(PMREPLY)) continue;
    const ref = String(annots.get(i));
    if (isPlusText(d)) (parts.get(ref) || parts.set(ref, []).get(ref)).push([ref, d]);
    else if (String(d.get(N('IT')) || '') === '/PolygonCloud' && isPlusText(d.lookupMaybe(N('IRT'), PDFDict))) {
      const to = String(d.get(N('IRT')));
      (parts.get(to) || parts.set(to, []).get(to)).push([ref, d]);
    }
  }
  const out = new Set();
  for (const list of parts.values()) {
    if (list.every(([, d]) => !isHidden(d) && canTake(d, subtypeOf(d)))) continue;
    for (const [ref] of list) out.add(ref);
  }
  return out;
}

// Every page's markups from other apps: [{ ref, kind, label, rect, convertible, author, contents }].
export async function listForeign(bytes) {
  const doc = await readDoc(bytes);
  return doc.getPages().map((page) => {
    const out = [];
    const annots = page.node.lookupMaybe(ANNOTS, PDFArray);
    const plusBlocked = cloudPlusBlocked(annots); // (a Cloud+ comes over whole or not at all)
    for (let i = 0; i < (annots?.size() || 0); i++) {
      const d = annots.lookupMaybe(i, PDFDict);
      if (!d || d.has(PM) || d.has(PMREPLY) || (d.has(N('IRT')) && !isGroupLink(d)) || isHidden(d)) continue;
      const kind = subtypeOf(d);
      if (SKIP_TYPES.has(kind) || drawsNothing(d, kind)) continue;
      const r = nums(d, 'Rect');
      if (!r || r.length < 4) continue;
      out.push({
        ref: String(annots.get(i)), kind, rect: normRect(r.slice(0, 2), r.slice(2, 4)),
        label: isMeasurement(d) ? `${KIND_NAMES[kind] || kind} measurement` : KIND_NAMES[kind] || kind,
        // Another app's signature stamp (RedColumn's, for one): listed as a signature.
        ...(kind === 'Stamp' && String(d.get(N('Name')) || '') === '/Signature' ? { label: 'Signature', signature: true } : {}),
        convertible: canTake(d, kind, page.getRotation().angle % 360 !== 0) && !plusBlocked.has(String(annots.get(i))),
        measurement: isMeasurement(d),
        author: text(d, 'T'), contents: text(d, 'Contents'),
        // (for the Markups List: its subject, color and when it was made)
        subject: text(d, 'Subj').trim(), callout: String(d.get(N('IT')) || '') === '/FreeTextCallout', cloudy: String(d.get(N('IT')) || '') === '/PolygonCloud' || String(d.lookupMaybe(N('BE'), PDFDict)?.get(N('S')) || '') === '/C', color: hexColor(nums(d, 'C')) || hexColor(nums(d, 'IC')) || null, created: isoDate(text(d, 'CreationDate')) || isoDate(text(d, 'M')) || null,
      });
    }
    return out;
  });
}

// A PDF line end as PlanMark's, on annotation d: a line's /Circle with no interior color is an open
// ring (the PDF standard draws it so), PlanMark's Circle; with one, a Dot. An empty /IC [] is no color.
// A callout's (FreeText) /Circle is always the ring: Bluebeam draws it open, and its /IC, where an app
// writes one, may be the box's background.
// /PMEnds (see ownEnds) tells a Dot from a Circle where /IC can't: on a text box, and on a line whose
// other end needs the /IC.
// (names looked up, as an app may keep /LE, /PMEnds or any entry of them as a reference)
const namesIn = (d, key, none) => {
  const v = d.lookup(N(key));
  if (v instanceof PDFName) return [v.decodeText()];
  if (!(v instanceof PDFArray)) return null;
  return Array.from({ length: v.size() }, (_, i) => { const x = v.lookup(i); return x instanceof PDFName ? x.decodeText() : none; });
};
const pmEndsOf = (d) => namesIn(d, 'PMEnds', '') || [];
// Its /LE as names; none there: the PDF standard's (no end: a line's two, a callout's one).
const leNames = (d) => {
  const got = namesIn(d, 'LE', 'None');
  if (got) return got;
  const sub = subtypeOf(d);
  if (sub === 'Line' || sub === 'PolyLine') return ['None', 'None'];
  if (sub === 'FreeText' && (String(d.get(N('IT')) || '') === '/FreeTextCallout' || nums(d, 'CL')?.length >= 4)) return ['None'];
  return [];
};
// A text box typed in Foxit (its rich text has a style of its own), or null: { align }. Foxit draws the
// words right at the box's edge, and as their style says: its /Q can say right where they're on the left.
function foxitText(d) {
  const align = /<span style="text-indent:[^";]*;;text-align:(left|center|right)/.exec(text(d, 'RC'))?.[1];
  return align && !d.has(PM) ? { align } : null;
}
// What a callout's closed end is filled with in Bluebeam: its /LEIC, or with none said its box's fill;
// '' for nothing, null for another app's callout, which doesn't say.
function tipFillIn(d) {
  const own = d.lookupMaybe(N('LEIC'), PDFArray);
  if (!own && !byRevu(d)) return null;
  return hexColor(own ? nums(d, 'LEIC') : nums(d, 'C')) || '';
}
function endFromPdf(e, d, slot = 0) {
  if (e !== 'Circle') return END_FROM_PDF[e] || 'none';
  const own = pmEndsOf(d)[slot];
  const said = own === 'dot' || own === 'circle' ? own : null;
  if (subtypeOf(d) === 'FreeText') return (d.has(N('LEIC')) ? null : said) || (tipFillIn(d) ? 'dot' : 'circle'); // (its /LEIC, where it has one: filled or emptied there)
  if (!nums(d, 'IC')?.length) return 'circle'; // (no fill: a ring, whatever was saved)
  if (said !== 'circle') return 'dot';
  // Filled, and saved as a ring: still one where its other end is a solid one (which needs the /IC);
  // alone, filled there.
  const le = leNames(d);
  return le.some((n, i) => i !== slot && SOLID_ENDS.has(n) && (n !== 'Circle' || pmEndsOf(d)[i] === 'dot')) ? 'circle' : 'dot';
}
const END_FROM_PDF = { ClosedArrow: 'closed', RClosedArrow: 'rclosed', OpenArrow: 'open', ROpenArrow: 'ropen', Circle: 'dot', Slash: 'tick', Butt: 'butt', Square: 'square', Diamond: 'diamond' };

// What a line's closed ends are filled with (it.endFill): a color of their own (its /IC, where that isn't
// the line's), or nothing ('none', no /IC: Bluebeam's Fill off). Neither: the line's own color.
function takeEndFill(it, d) {
  delete it.endFill;
  if (isTextBox(it)) {
    const f = tipFillIn(d);
    if (f != null && ['closed', 'rclosed', 'square', 'diamond', 'dot'].includes(it.leaderEnd || 'closed') && f !== it.color) it.endFill = f || 'none';
    return it;
  }
  const ends = [it.startEnd, it.endEnd ?? (it.type === 'arrow' ? 'closed' : 'none')]; // (an arrow's own head, when none is picked)
  if (!ends.some((e) => ['closed', 'rclosed', 'square', 'diamond', 'dot'].includes(e))) return it;
  const ic = hexColor(nums(d, 'IC'));
  if (!ic) it.endFill = 'none'; else if (ic !== hexColor(nums(d, 'C'))) it.endFill = ic;
  return it;
}

// A text box's background when it has no /IC. The PDF standard keeps a text box's background in /C
// (PyMuPDF and Acrobat do), but some apps use /C for the border only, so the box's own appearance
// (/AP /N) decides: a fill whose shape covers most of the box → that fill's color; drawn with no
// such fill → none. Whatever it can't be sure of (no appearance, a color it can't read, a form
// drawn inside it) goes by /C, as the standard says (and as PlanMark draws such a box).
const BLEND_MODES = new Set(['/Normal', '/Compatible', '/Multiply', '/Screen', '/Overlay', '/Darken', '/Lighten', '/ColorDodge', '/ColorBurn',
  '/HardLight', '/SoftLight', '/Difference', '/Exclusion', '/Hue', '/Saturation', '/Color', '/Luminosity']);
function freeTextBackground(d) {
  const cColor = hexColor(nums(d, 'C'));
  if (shapeIn(d)) return cColor || null; // (Bluebeam's shapes: /C, which it empties for no fill)
  const ap = d.lookupMaybe(N('AP'), PDFDict);
  const n = ap && d.context.lookup(ap.get(N('N')));
  if (!(n instanceof PDFStream)) return cColor || null;
  let src;
  try { src = new TextDecoder('latin1').decode(n instanceof PDFRawStream ? decodePDFRawStream(n).decode() : n.getContents()); } catch { return cColor || null; }
  // Its graphics states (gs), for their fill opacity (/ca) and soft mask (/SMask).
  const egs = n.dict.lookupMaybe(N('Resources'), PDFDict)?.lookupMaybe(N('ExtGState'), PDFDict);
  const gsOf = (name) => {
    const g = egs?.lookupMaybe(N(name.replace(/^\//, '')), PDFDict);
    if (!g) return null;
    const ca = g.lookupMaybe(N('ca'), PDFNumber)?.asNumber();
    const sm = g.get(N('SMask'));
    // Its blend mode: a name, or a list to take the first one known from (none known: Normal), as the
    // PDF standard says.
    const bmo = g.lookup(N('BM'));
    const names = bmo instanceof PDFArray ? bmo.asArray().map((x) => String(d.context.lookup(x) ?? x)) : bmo ? [String(bmo)] : [];
    const bm = bmo ? names.find((x) => BLEND_MODES.has(x)) || '/Normal' : undefined; // (an empty list too: Normal; left out: unchanged)
    return { ...(ca !== undefined ? { ca } : {}), ...(sm && String(sm) !== '/None' ? { smask: true } : sm ? { smask: false } : {}), ...(bm ? { bm } : {}) };
  };
  const bb = n.dict.lookupMaybe(N('BBox'), PDFArray)?.asArray().map((x) => x.asNumber?.() ?? 0);
  return backgroundFromAppearance(src, calloutBoxIn(d, n, bb) || bb, cColor, gsOf);
}
// A callout's appearance also draws its leader, so its box covers far more than the text box: the
// background is looked for in the text box only (its /Rect less /RD, in the appearance's own
// coordinates). Only for an appearance that isn't turned or slanted (a /Matrix that only moves or
// sizes it, as Bluebeam and Acrobat write them): its box then maps straight onto /Rect.
function calloutBoxIn(d, n, bb) {
  if (String(d.get(N('IT')) || '') !== '/FreeTextCallout' || bb?.length !== 4) return null;
  const m = n.dict.lookupMaybe(N('Matrix'), PDFArray)?.asArray().map((x) => x.asNumber?.());
  if (m && (m.length !== 6 || Math.abs(m[1] || 0) > 1e-9 || Math.abs(m[2] || 0) > 1e-9)) return null;
  const r = nums(d, 'Rect');
  const rd = nums(d, 'RD');
  if (r?.length !== 4 || rd?.length !== 4) return null;
  const R = normRect(r.slice(0, 2), r.slice(2, 4));
  const B = normRect(bb.slice(0, 2), bb.slice(2, 4));
  if (!(R[2] > R[0] && R[3] > R[1] && B[2] > B[0] && B[3] > B[1])) return null;
  const sx = (B[2] - B[0]) / (R[2] - R[0]);
  const sy = (B[3] - B[1]) / (R[3] - R[1]);
  const box = [R[0] + rd[0], R[1] + rd[1], R[2] - rd[2], R[3] - rd[3]];
  if (!(box[2] > box[0] && box[3] > box[1])) return null;
  return [B[0] + (box[0] - R[0]) * sx, B[1] + (box[1] - R[1]) * sy, B[0] + (box[2] - R[0]) * sx, B[1] + (box[3] - R[1]) * sy];
}

// The color a form's content paints over most of its box (bbox), else null; `fallback` when it
// can't tell. Follows q/Q (saved and restored color, color space, cm, clips and fill opacity), gs
// (a fill at opacity 0 paints nothing; part see-through: blended, by Normal or Multiply; soft-masked
// or another blend mode, it can't say), any path shape (re,
// m/l/c/v/y, h), and measures what a fill really paints, by its rule (f* even-odd, f nonzero): a
// border filled as the ring between two rectangles paints only the ring. A color in a space it
// can't read (a spot color, a pattern, ICC…) goes by the fallback.
// gsOf(name): a graphics state's { ca, smask, bm } (fill opacity, a soft mask, blend mode such as
// '/Multiply'), or null if unknown.
export function backgroundFromAppearance(src, bb, fallback = null, gsOf = () => null) {
  if (bb?.length !== 4) return fallback || null;
  const [bx0, by0, bx1, by1] = [Math.min(bb[0], bb[2]), Math.min(bb[1], bb[3]), Math.max(bb[0], bb[2]), Math.max(bb[1], bb[3])];
  if (!(bx1 > bx0 && by1 > by0)) return fallback || null;
  // (strings, comments and inline images out of the way; names kept as tokens)
  const body = src.replace(/\((?:\\.|[^\\)])*\)/g, ' ').replace(/<[0-9A-Fa-f\s]*>/g, ' ').replace(/%[^\r\n]*/g, ' ').replace(/\bBI\b[\s\S]*?\bEI\b/g, ' ');
  const toks = body.match(/\/[^\s/[\]()<>{}%]+|[A-Za-z_'"][A-Za-z0-9_*'"]*|[-+]?(?:\d+\.?\d*|\.\d+)/g) || [];
  // The color spaces it can read, by their number of components: only the device ones by their full
  // names (a short name such as /G or /RGB can be a spot color in the form's own resources).
  const SPACES = { '/DeviceGray': 1, '/DeviceRGB': 3, '/DeviceCMYK': 4 };
  // clips: the clipping paths in force (W / W*), each { subs, evenOdd }, saved and restored by q/Q.
  let st = { fill: '#000000', space: 1, ctm: [1, 0, 0, 1, 0, 0], clips: [], ca: 1, smask: false, bm: '/Normal' };
  let pendingClip = null; // W or W*: becomes a clip once the path is painted (or ended with n)
  const saved = [];
  let ops = [];
  let subs = []; let cur = null; let start = null; // the path being built: its subpaths, as points
  let nested = false;
  const at = ([a, b, c, dd, e, f], x, y) => [a * x + c * y + e, b * x + dd * y + f];
  const color = (a) => ([1, 3, 4].includes(a.length) ? hexColor(a) : null);
  const moveTo = (p) => { cur = [p]; subs.push(cur); start = p; };
  const lineTo = (p) => { if (!cur) moveTo(p); else cur.push(p); };
  const last = () => cur?.[cur.length - 1];
  const curve = (p0, p1, p2, p3) => { for (let k = 1; k <= 8; k++) { const t = k / 8, u = 1 - t; lineTo([0, 1].map((i) => u * u * u * p0[i] + 3 * u * u * t * p1[i] + 3 * u * t * t * p2[i] + t * t * t * p3[i])); } };
  // How much of the box the path paints, by sampling a grid of points inside it.
  const inside = (paths, evenOdd, x, y) => {
    let wind = 0;
    for (const sp of paths) for (let k = 0; k < sp.length; k++) {
      const [x1, y1] = sp[k], [x2, y2] = sp[(k + 1) % sp.length]; // (each subpath closed, as a fill closes it)
      if ((y1 <= y) !== (y2 <= y)) { const xc = x1 + ((y - y1) / (y2 - y1)) * (x2 - x1); if (xc > x) wind += y2 > y1 ? 1 : -1; }
    }
    return evenOdd ? wind % 2 !== 0 : wind !== 0;
  };
  // The box as a grid of points, each holding the color last painted there (later fills paint over
  // earlier ones, as on the page; '?' a color it can't read), so a background painted in several
  // pieces (clipped strips, tiles) adds up. Painted: inside the path and inside every clip in force.
  const N0 = 24;
  const grid = new Array(N0 * N0).fill(null);
  // A part see-through fill (0 < ca < 1, no soft mask) over a known opaque color blends with it (the
  // same color stays as it is); over nothing, or with a color it can't read, it's a mix it can't name.
  // Blend modes: Normal (and Compatible) and Multiply worked out; any other mode: a mix it can't name.
  const v = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16) / 255);
  const mix = (under, over, ca, bm) => {
    const normal = bm === '/Normal' || bm === '/Compatible';
    if (!normal && bm !== '/Multiply') return '?';
    if (over === '?') return '?';
    if (!under) return ca >= 1 ? over : '?'; // (over nothing, a blend mode leaves the color as it is)
    if (under === '?') return '?';
    const u = v(under), o = v(over);
    const b = normal ? o : u.map((x, i) => x * o[i]); // the blended color, then laid over at its opacity
    const out = hexColor(u.map((x, i) => x * (1 - ca) + b[i] * ca));
    return out === under ? under : out;
  };
  const paint = (evenOdd, colr, ca = 1, bm = '/Normal') => {
    for (let iy = 0; iy < N0; iy++) for (let ix = 0; ix < N0; ix++) {
      const x = bx0 + ((ix + 0.5) / N0) * (bx1 - bx0), y = by0 + ((iy + 0.5) / N0) * (by1 - by0);
      const k = iy * N0 + ix;
      if (inside(subs, evenOdd, x, y) && st.clips.every((c) => inside(c.subs, c.evenOdd, x, y))) grid[k] = ca >= 1 && (bm === '/Normal' || bm === '/Compatible') ? colr : mix(grid[k], colr, ca, bm);
    }
  };
  const endPath = () => {
    if (pendingClip !== null && subs.length) st.clips = [...st.clips, { subs: subs.map((sp) => [...sp]), evenOdd: pendingClip }];
    pendingClip = null;
    subs = []; cur = start = null;
  };
  for (const t of toks) {
    if (/^[-+]?(?:\d|\.\d)/.test(t)) { ops.push(+t); continue; }
    if (t.startsWith('/')) { ops.push(t); continue; }
    const a = ops; ops = [];
    const num = a.filter((x) => typeof x === 'number');
    const P = (k) => at(st.ctm, num.at(k), num.at(k + 1));
    switch (t) {
      case 'q': saved.push({ ...st, ctm: [...st.ctm] }); break; // (clips: replaced, never changed in place)
      case 'Q': if (saved.length) st = saved.pop(); break;
      case 'cm': if (num.length >= 6) { const [a1, b1, c1, d1, e1, f1] = num.slice(-6); const [A, B, C, D, E, F] = st.ctm; st.ctm = [a1 * A + b1 * C, a1 * B + b1 * D, c1 * A + d1 * C, c1 * B + d1 * D, e1 * A + f1 * C + E, e1 * B + f1 * D + F]; } break;
      case 'g': st.space = 1; st.fill = color(num.slice(-1)); break;
      case 'rg': st.space = 3; st.fill = color(num.slice(-3)); break;
      case 'k': st.space = 4; st.fill = color(num.slice(-4)); break;
      case 'cs': { // a color space by name: only the device ones can be read here
        const name = a.find((x) => typeof x === 'string');
        st.space = SPACES[name] || 0;
        st.fill = st.space ? '#000000' : null; // (each device space starts at black)
        break;
      }
      case 'sc': case 'scn': st.fill = st.space && !a.some((x) => typeof x === 'string') && num.length === st.space ? color(num) : null; break;
      case 're': if (num.length >= 4) { const [x, y, w, h] = num.slice(-4); moveTo(at(st.ctm, x, y)); lineTo(at(st.ctm, x + w, y)); lineTo(at(st.ctm, x + w, y + h)); lineTo(at(st.ctm, x, y + h)); cur = null; } break;
      case 'm': if (num.length >= 2) moveTo(P(-2)); break;
      case 'l': if (num.length >= 2) lineTo(P(-2)); break;
      case 'c': if (num.length >= 6 && last()) curve(last(), P(-6), P(-4), P(-2)); break;
      case 'v': if (num.length >= 4 && last()) curve(last(), last(), P(-4), P(-2)); break;
      case 'y': if (num.length >= 4 && last()) curve(last(), P(-4), P(-2), P(-2)); break;
      case 'h': if (start && cur) { cur.push(start); } break;
      case 'gs': { const g = gsOf(String(a.find((x) => typeof x === 'string') || '')); if (g?.ca !== undefined) st.ca = g.ca; if (g?.smask !== undefined) st.smask = g.smask; if (g?.bm) st.bm = g.bm; break; }
      case 'W': pendingClip = false; break;
      case 'W*': pendingClip = true; break;
      case 'f': case 'F': case 'f*': case 'B': case 'B*': case 'b': case 'b*':
        // (opacity 0: nothing painted; part see-through: blended with what's under it; masked: a mix it can't name)
        if (subs.length && st.ca > 0) paint(t.endsWith('*'), st.smask ? '?' : st.fill || '?', st.smask ? 1 : Math.min(1, st.ca), st.bm);
        endPath();
        break;
      case 'S': case 's': case 'n': endPath(); break;
      case 'Do': nested = true; break;
      default: break;
    }
  }
  // The color over half the box or more is its background; else none, unless what it can't see
  // (a color it can't read, a form drawn inside it) could make up that half: then /C.
  const counts = {};
  for (const c of grid) if (c) counts[c] = (counts[c] || 0) + 1;
  const half = (N0 * N0) / 2;
  const top = Object.entries(counts).filter(([c]) => c !== '?').sort((a, b) => b[1] - a[1])[0];
  if (top && top[1] >= half) return top[0];
  if ((counts['?'] || 0) + (top?.[1] || 0) >= half || nested) return fallback || null;
  return null;
}

// A color as /DA sets it: for filling (rg, g, k) or stroking (RG, G, K). '#rrggbb' or null.
function daColor(da, stroke = false) {
  const [rg, g, k] = stroke ? ['RG', 'G', 'K'] : ['rg', 'g', 'k'];
  const n = '(-?[\\d.]+)';
  const c = new RegExp(`${n}\\s+${n}\\s+${n}\\s+${rg}(?![\\w])`).exec(da);
  if (c) return hexColor([+c[1], +c[2], +c[3]]);
  const cm = new RegExp(`${n}\\s+${n}\\s+${n}\\s+${n}\\s+${k}(?![\\w])`).exec(da);
  if (cm) return hexColor([1, 2, 3].map((i) => (1 - +cm[i]) * (1 - +cm[4])));
  const gr = new RegExp(`(?:^|\\s)${n}\\s+${g}(?![\\w])`).exec(da);
  return gr ? hexColor([+gr[1], +gr[1], +gr[1]]) : null;
}
// A CSS color (color:#rrggbb, #rgb or rgb(r, g, b)) in a style string, or null.
function cssColor(style) {
  const m = /(?:^|[;\s"'])color\s*:\s*(?:#([0-9a-f]{6}|[0-9a-f]{3})\b|rgb\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)\s*\))/i.exec(style || '');
  if (!m) return null;
  if (!m[1]) return hexColor([m[2], m[3], m[4]].map((v) => +v / 255));
  const h = m[1].length === 3 ? [...m[1]].map((c) => c + c).join('') : m[1];
  return `#${h.toLowerCase()}`;
}
// A text box's text and border colors. Bluebeam (and PlanMark) keep the text's in /DS (and /RC) and the
// border's in /DA (rg); an app with no style there keeps the text's in /DA (rg), the border's, if
// anywhere, as a stroke color (RG). styled: the text's color came from /DS or /RC.
function freeTextColors(d) {
  const da = text(d, 'DA') || String(d.get(N('DA')) || '');
  const rc = text(d, 'RC');
  // (/DS, else the rich text's body, else its first paragraph or span with a color)
  const styled = cssColor(text(d, 'DS')) || cssColor(/<body[^>]*\sstyle="([^"]*)"/i.exec(rc)?.[1])
    || [...rc.matchAll(/<(?:p|span)\b[^>]*\sstyle="([^"]*)"/gi)].map((m) => cssColor(m[1])).find(Boolean) || null;
  if (styled) return { text: styled, border: daColor(da, true) || daColor(da), styled: true };
  return { text: daColor(da), border: daColor(da, true), styled: false };
}
// A markup's fill opacity as Bluebeam draws it: its Opacity (/CA, Foxit's only one) × its Fill Opacity
// (/FillOpacity); undefined when that's 100% only by leaving them out or at 1 (/CA 1, which apps often
// write, says nothing about the fill: an area then keeps its usual see-through fill).
const opacityKey = (d, k) => { const v = d.lookupMaybe(N(k), PDFNumber)?.asNumber(); return Number.isFinite(v) ? Math.max(0, Math.min(1, v)) : 1; };
// A fill's opacity: Bluebeam's Fill Opacity where there is one (Bluebeam fills at it alone, its /CA
// being the line's), else the markup's Opacity (Foxit's, and Bluebeam's when it has no Fill Opacity).
const fillAlpha = (d) => (Number.isFinite(d.lookupMaybe(N('FillOpacity'), PDFNumber)?.asNumber()) ? opacityKey(d, 'FillOpacity') : opacityKey(d, 'CA'));
// A text box's background opacity: Bluebeam's /FillOpacity (else its /CA, the whole box's, text too).
function boxFillOpacity(d) {
  return +fillAlpha(d).toFixed(3);
}
// How see-through its first line and its first fill are drawn: { line, fill }, each a number or null.
function drawnAlphas(d) {
  const ap = appearanceOf(d);
  const states = ap && ap.stream.dict.lookupMaybe(N('Resources'), PDFDict)?.lookupMaybe(N('ExtGState'), PDFDict);
  const got = { line: null, fill: null };
  if (!ap) return got;
  let now = { line: 1, fill: 1 };
  const kept = [];
  let name = null;
  for (const t of stripStrings(ap.src).split(/[\s\[\]]+/)) {
    if (t[0] === '/') { name = t.slice(1); continue; }
    if (t === 'q') kept.push({ ...now });
    else if (t === 'Q') now = kept.pop() || now;
    else if (t === 'gs') {
      const g = name && states?.lookupMaybe(N(name), PDFDict);
      const [ca, CA] = ['ca', 'CA'].map((k) => g?.lookupMaybe(N(k), PDFNumber)?.asNumber());
      if (Number.isFinite(ca)) now.fill = ca;
      if (Number.isFinite(CA)) now.line = CA;
    }
    if (/^(?:[bB]\*?|[fF]\*?)$/.test(t)) got.fill ??= now.fill;
    if (/^(?:[bB]\*?|[sS])$/.test(t)) got.line ??= now.line;
  }
  return got;
}
function fillOpacityOf(d) {
  const a = fillAlpha(d);
  return a < 1 ? +a.toFixed(3) : undefined;
}

// ---------- where a box's edge is, in another app's file ----------
//
// (see boxMargin: Bluebeam's line runs inside /Rect less /RD by half its width, other apps' often on it.)
const revuEdges = (d) => (d.has(PMSIG) ? /"BX":1\b/.test(text(d, PMSIG.decodeText()))
  : byRevu(d) || revuShape(d) || (nums(d, 'RD')?.length === 4 && ['/CircleArc', '/CircleDimension'].includes(String(d.get(N('IT')) || ''))));
// (a rectangle or an ellipse says nothing of who wrote it: Bluebeam's have a name of 16 capitals, and /RD
// half the line's width)
const revuShape = (d) => ['Square', 'Circle'].includes(subtypeOf(d)) && /^[A-Z]{16}$/.test(text(d, 'NM'))
  && nums(d, 'RD')?.length === 4 && nums(d, 'RD').every((v) => Math.abs(v - borderWidthOf(d) / 2) < 0.01);
// (PlanMark's own rich text names Bluebeam too, for its margin: richText; Bluebeam's says spec 2.2.0)
const byRevu = (d) => { const rc = text(d, 'RC'); if (!rc && !d.has(PM) && String(d.get(N('ITEx')) || '') === '/PolyText' && subtypeOf(d) === 'FreeText') return true; return /BluebeamPDFRevu/.test(rc) && !/xfa:spec="2\.0/.test(rc); };
const borderWidthOf = (d) => d.lookupMaybe(N('BS'), PDFDict)?.lookupMaybe(N('W'), PDFNumber)?.asNumber() ?? nums(d, 'Border')?.[2] ?? 1;
// Its drawing (its /AP /N, not one of several states), or null.
const formOf = (d) => { const ap = d.lookup(N('AP')); const n = ap instanceof PDFDict ? ap.lookup(N('N')) : null; return n instanceof PDFStream ? n : null; };
// The box a rectangle, ellipse or text box's line is drawn along, in its drawing's own coordinates (its
// /AP /N), if it's within a line's width inside `near`; null when the drawing can't say (no line, or
// one placed by a matrix of its own).
function drawnBoxIn(d, near, w) {
  const st = formOf(d);
  const src = st && w > 0 ? streamText(st) : null;
  if (!src || src.length > 200000) return null;
  const fits = (b) => b.every(Number.isFinite) && [b[0] - near[0], b[1] - near[1], near[2] - b[2], near[3] - b[3]].every((v) => v > -0.1 && v < w + 0.1) && b[2] > b[0] && b[3] > b[1];
  const { rects, at } = paintedPaths(src) || {};
  if (!rects) return null;
  const rect = rects.find((x) => x.stroke && fits(x.box)) || rects.find((x) => fits(x.box));
  if (rect) return rect.box;
  if (subtypeOf(d) === 'FreeText' || at.length < 3) return null; // (a text box's leaders are lines too)
  const box = bbox(at);
  return fits(box) ? box : null;
}
// The rectangles and the points of what a content stream draws, its text and its clips left out (a clip
// is as big as the whole drawing); null where a matrix of its own places any of it.
function paintedPaths(src) {
  const out = { rects: [], at: [] };
  let nums = [];
  let path = { rects: [], at: [], clip: false };
  for (const t of src.replace(/\bBT\b[\s\S]*?\bET\b/g, ' ').split(/\s+/)) {
    if (/^[-+.\d]+$/.test(t)) { nums.push(+t); continue; }
    if (!/^[A-Za-z]+\*?$/.test(t)) continue;
    if (t === 'cm' && nums.slice(-6).some((v, k) => v !== [1, 0, 0, 1, 0, 0][k])) return null;
    if (t === 're' && nums.length >= 4) { const [x, y, a, b] = nums.slice(-4); path.rects.push(normRect([x, y], [x + a, y + b])); }
    else if (/^[mlcvy]$/.test(t) && nums.length >= 2) path.at.push(nums.slice(-2));
    else if (/^W\*?$/.test(t)) path.clip = true;
    else if (/^([SsFfn]|[fBb]\*?)$/.test(t)) {
      if (t !== 'n' && !path.clip) {
        out.rects.push(...path.rects.map((box) => ({ box, stroke: /^[SsBb]/.test(t) })));
        out.at.push(...path.at);
      }
      path = { rects: [], at: [], clip: false };
    }
    nums = [];
  }
  return out;
}
// The box a diameter (a /Circle) measures: /Rect less /RD, to the outside of its line.
function diameterBox(d) {
  const r = nums(d, 'Rect');
  const rd = nums(d, 'RD')?.length === 4 ? nums(d, 'RD') : [0, 0, 0, 0];
  const R = normRect(r.slice(0, 2), r.slice(2, 4));
  return [R[0] + rd[0], R[1] + rd[1], R[2] - rd[2], R[3] - rd[3]];
}
// A rectangle or an ellipse of PlanMark's or Bluebeam's that Foxit moved or resized: Foxit takes /RD off
// /Rect and writes /RD 0, so /Rect is where the line's outside edge is. (Its drawing doesn't say: it
// draws the line about two thirds of its width inside, which would make the box smaller at each trip.)
const foxitBox = (d) => ['Square', 'Circle'].includes(subtypeOf(d)) && nums(d, 'RD')?.length === 4 && nums(d, 'RD').every((v) => v === 0) && borderWidthOf(d) > 0
  && (/^[A-Z]{16}$/.test(text(d, 'NM')) || (d.has(PMSIG) && /"BX":1\b/.test(text(d, PMSIG.decodeText()))));
// Whether Foxit drew a turned rectangle or ellipse upright, filling its /Rect: it keeps /Rotation but
// knows nothing of it, and its drawing isn't turned.
function foxitUpright(d) {
  if (!['Square', 'Circle'].includes(subtypeOf(d)) || nums(d, 'RD')?.length !== 4 || nums(d, 'RD').some((v) => v !== 0)) return false;
  const st = formOf(d);
  const M = st && (arrNums(st.dict.lookup(N('Matrix'))) || [1, 0, 0, 1, 0, 0]);
  return M?.length === 6 && !M[1] && !M[2] && M[0] > 0 && M[3] > 0;
}
// The box itself on the page: along the middle of its line, as PlanMark keeps it. (revuEdges: written by
// Bluebeam, or by PlanMark at Bluebeam's distances, /PMSig BX)
function edgeBoxIn(d) {
  const r = nums(d, 'Rect');
  const rd = nums(d, 'RD')?.length === 4 ? nums(d, 'RD') : [0, 0, 0, 0];
  const w = borderWidthOf(d);
  const R = normRect(r.slice(0, 2), r.slice(2, 4));
  const less = (m) => normRect([R[0] + rd[0] * m, R[1] + rd[1] * m], [R[2] - rd[2] * m, R[3] - rd[3] * m]);
  if (foxitBox(d)) { const b = expand(R, -w / 2); if (b[2] > b[0] && b[3] > b[1]) return b; }
  const revu = revuEdges(d);
  // (a plain text box's /RD is Bluebeam's to ignore: it writes 1 there whatever the line)
  const plain = revu && subtypeOf(d) === 'FreeText' && !shapeIn(d) && String(d.get(N('IT')) || '') !== '/FreeTextCallout' && rd.every((v) => Math.abs(v - rd[0]) < 0.01 && v <= Math.max(1, w) + 0.01);
  const base = less(plain ? 0 : 1);
  const st = formOf(d);
  const bb = st && arrNums(st.dict.lookup(N('BBox')));
  const M = st && (arrNums(st.dict.lookup(N('Matrix'))) || [1, 0, 0, 1, 0, 0]);
  if (bb?.length === 4 && M.length === 6 && !M[1] && !M[2] && M[0] > 0 && M[3] > 0) {
    // (as a viewer places it: its /BBox, by its /Matrix, fitted to /Rect)
    const B = normRect(bb.slice(0, 2), bb.slice(2));
    const [sx, sy] = [(R[2] - R[0]) / (B[2] - B[0]), (R[3] - R[1]) / (B[3] - B[1])];
    if (Math.abs(sx - 1) < 0.001 && Math.abs(sy - 1) < 0.001) {
      const [dx, dy] = [R[0] - B[0], R[1] - B[1]];
      const b = drawnBoxIn(d, [base[0] - dx, base[1] - dy, base[2] - dx, base[3] - dy], w);
      if (b) return [b[0] + dx, b[1] + dy, b[2] + dx, b[3] + dy];
    }
  }
  const out = expand(base, revu ? -w / 2 : 0);
  return out[2] > out[0] && out[3] > out[1] ? out : base;
}

// Whether a highlight is drawn with its ends bowed out, as Bluebeam (and Acrobat) draw one.
const roundEnds = (d) => { const ap = appearanceOf(d); return !!ap && /\d\s+c(?=\s)/.test(stripStrings(highlightInside(d, ap) ?? ap.src)); };

// The kinds of markup a Highlight (multiply) setting is read from: shapes and lines.
const BLEND_KINDS = new Set(['Square', 'Circle', 'Line', 'PolyLine', 'Polygon', 'Ink']);
// One annotation as PlanMark markup(s) (Ink with several strokes becomes several polylines).
function itemsFromAnnot(d, page, sheet = 0) {
  const kind = subtypeOf(d);
  const color = hexColor(nums(d, 'C')) || '#d0021b';
  const fill = hexColor(nums(d, 'IC'));
  const bs = d.lookupMaybe(N('BS'), PDFDict);
  const width = bs?.lookupMaybe(N('W'), PDFNumber)?.asNumber() ?? nums(d, 'Border')?.[2] ?? 1;
  const dashed = String(bs?.get(N('S')) || '') === '/D';
  const cloudy = String(d.lookupMaybe(N('BE'), PDFDict)?.get(N('S')) || '') === '/C';
  const bumps = {};
  if (cloudy) takeCloudSize(bumps, cloudSizeIn(d));
  const r = nums(d, 'Rect');
  const rd = nums(d, 'RD') || [0, 0, 0, 0];
  const inner = kind === 'Square' || kind === 'Circle' || kind === 'FreeText' ? edgeBoxIn(d) : normRect([r[0] + rd[0], r[1] + rd[1]], [r[2] - rd[2], r[3] - rd[3]]);
  const contents = text(d, 'Contents');
  // Its layer (by the layer's name, as PlanMark's markups have it) and its subject, kept as the other
  // app wrote it, even a plain one ("Arrow", "Text Box", "Pen"), so it isn't renamed when saved.
  const ocg = d.lookupMaybe(N('OC'), PDFDict);
  const layer = ocg && String(ocg.get(N('Type')) || '') === '/OCG' ? decode(ocg.get(N('Name'))) : '';
  const ownSubject = text(d, 'Subj').trim();
  const dashArr = dashed ? nums(bs, 'D') : null;
  const lt = lineTypeFromBluebeam(d, width);
  const multiply = String(d.lookup(N('BM')) || '') === '/Multiply' && BLEND_KINDS.has(kind);
  const base = {
    ...(multiply ? { blend: true } : {}),
    ...((BLEND_KINDS.has(kind) || (kind === 'FreeText' && !isPlusText(d))) && opacityKey(d, 'CA') < 1 && !isMeasurement(d) && !isCountItem(d) ? { lineOpacity: +opacityKey(d, 'CA').toFixed(3) } : {}), // (Bluebeam and Foxit draw the line at it too)
    page, color, width, ...(lt || (dashed ? { lineStyle: 'dashed', ...(dashArr?.length && dashArr.some((n) => n > 0) && dashArr.every((n) => n >= 0) ? { lineDash: dashArr } : {}) } : {})),
    ...(layer ? { layer } : {}), ...(ownSubject ? { subject: ownSubject } : {}),
    ...(flagsOf(d) & 128 ? { locked: true } : {}), // (Locked in the other app: locked here too)
    author: text(d, 'T').trim(), created: isoDate(text(d, 'CreationDate')) || isoDate(text(d, 'M')) || null,
    ...(text(d, 'M') ? { modified: isoDate(text(d, 'M')) } : {}),
  };
  const comment = contents ? { comment: contents } : {};
  // (a hatch from Revu, where there's no fill under it: PlanMark's hatched shape, the hatch in its color)
  const hatch = !fill && d.has(N('Pattern')) ? hatchOfAnnot(d, sheet) : null;
  // (fillApart: Bluebeam's Fill Opacity with its Opacity at 100%, the border at full strength)
  const fillOf = fill ? { fill, fillOpacity: fillOpacityOf(d) ?? 1, ...(boxFillOpacity(d) < 1 && opacityKey(d, 'CA') === 1 ? { fillApart: true } : {}) } : hatch ? { ...hatch, fillOpacity: 1 } : {};
  // Line ends: a line's /LE is an array (start, end); a callout's is one name, the end at its tip
  // (Bluebeam and Acrobat write it that way). Read as an array only, a callout's name stopped the
  // whole batch of markups from converting.
  const leRaw = d.lookup(N('LE'));
  // (a /Circle end with no interior color is an open ring, as the PDF standard draws it: PlanMark's Circle)
  const endOf = (v, i) => endFromPdf(v || '', d, i);
  const leIn = namesIn(d, 'LE', 'None') || [];
  const le = leRaw instanceof PDFArray ? [0, 1].map((i) => endOf(leIn[i], i)) : ['none', 'none'];
  const tipEnd = leRaw instanceof PDFName || (leRaw instanceof PDFArray && leIn.length) ? endOf(leIn[0], 0) : null; // (Foxit's callouts have two, the tip's first)
  const pts = (a) => { const o = []; for (let i = 0; i + 1 < a.length; i += 2) o.push([a[i], a[i + 1]]); return o; };
  const quads = (a) => { const o = []; for (let i = 0; i + 7 < a.length; i += 8) { const q = pts(a.slice(i, i + 8)); o.push([q[2], q[3], q[1], q[0]]); } return o; }; // tl,tr,bl,br -> bl,br,tr,tl
  if (kind === 'Polygon' && isCountItem(d)) { // a Bluebeam count item: a PlanMark count marker, named as the count is
    const at = countItemAt(d);
    if (!at) return [];
    const v = pts(nums(d, 'Vertices'));
    const b = bbox(v);
    const name = contents.split(/\r\n|\r|\n/)[0].trim();
    const { size, shape } = countMarkerIn(d, at);
    // Which of Bluebeam's counts it's part of (the first item's name), so two counts of one name stay two.
    const lead = isGroupLink(d) ? d.lookupMaybe(N('IRT'), PDFDict) : d;
    const set = text(lead || d, 'NM');
    return [{ ...base, type: 'count', ...(set ? { countSet: set } : {}), pts: [at], size, color: fill || color,
      ...(name && !/^\d+$/.test(name) ? { name } : {}), ...shape }];
  }
  if (isMeasurement(d)) {
    // A measurement: a PlanMark Length, Polylength or Area at the other app's scale. Foxit writes the
    // item's name on the first line of its text and the value under it ("HMA / 18.51 sq yd").
    const type = measureKind(kind, d);
    const scale = measureScaleOf(d);
    if (!scale && typedDim(d)) { // (typed words: PlanMark's Dimension)
      const [x1, y1, x2, y2] = nums(d, 'L');
      const L = Math.hypot(x2 - x1, y2 - y1) || 1;
      const ll = sigNum(d, 'LL') || 0;
      const look = labelStyleIn(d);
      return [{ ...base, type: 'dim', pts: [[x1, y1], [x2, y2], [x2 - ((y2 - y1) / L) * ll, y2 + ((x2 - x1) / L) * ll]], text: contents.replace(/\r\n?/g, '\n').trim(),
        offExt: Math.max(0, sigNum(d, 'LLE') ?? 0), ...(look.size ? { lblSize: look.size } : {}), ...(look.color && look.color !== color ? { textColor: look.color } : {}) }];
    }
    if (!type || (!scale && type !== 'angle')) return []; // (an angle needs no scale: it's in degrees)
    let p = type === 'measure' ? (nums(d, 'L') || []).slice(0, 4) : nums(d, 'Vertices') || [];
    let diameter = false;
    if (type === 'radius' && kind === 'Circle') { // Bluebeam's diameter: the box it measures
      const m = diameterBox(d);
      const c = [(m[0] + m[2]) / 2, (m[1] + m[3]) / 2];
      p = [...c, m[2], c[1]];
      diameter = true;
    } else if (type === 'radius') p = [...p.slice(2, 4), ...p.slice(0, 2)]; // (on the circle, then the centre)
    else if (type === 'angle') p = p.slice(0, 6);
    const lines = contents.split(/\r\n|\r|\n/).map((x) => x.trim()).filter(Boolean);
    const isValue = isValueLine;
    // A name of its own: the first of two or more lines, or a single line that isn't the value.
    // The app's generic subjects (Length Measurement, Area…) aren't names.
    const subj = text(d, 'Subj').trim();
    const generic = /^(length|distance|perimeter|area|polylength|polygon|angle|radius|diameter|volume|measurement|.* measurement)$/i;
    // Its label, drawn over the value: Bluebeam's /Label; with none, a name line before the value in
    // its text ("HMA\r18.51 sq yd"; a line after the value is more likely a comment)
    const hasLabel = d.has(N('Label'));
    const label = hasLabel ? text(d, 'Label').trim() : lines.length === 2 && !isValue(lines[0]) && isValue(lines[1]) ? lines[0] : '';
    // (else a line before the value: one after it is a comment, "10.00 ft / 12 inch clearance required",
    // unless /Label says it's the name, as PlanMark's own and Bluebeam's do)
    const vi = lines.findIndex(isValue);
    const subject = subj && !generic.test(subj) ? subj : label || (vi < 0 ? lines : lines.slice(0, vi)).find((x) => !isValue(x)) || '';
    const area = type === 'area' || type === 'volume';
    // Its comment: whatever its text says besides the value and its name (a note on the quantity).
    // Only the value itself (its first line) and the name line come out: another line that is just a
    // quantity ("12 in") is part of the comment.
    const drop = new Set(vi < 0 ? [] : [vi]);
    for (const w of new Set([subject, label])) { const at = w ? lines.findIndex((x, i) => x === w && !drop.has(i)) : -1; if (at >= 0) drop.add(at); }
    const note = lines.filter((_, i) => !drop.has(i)).join('\n');
    const { subject: _own, ...mbase } = base; // (a measurement's name is worked out just above)
    // The other app's own subject ("Length Measurement") goes back on save while the name is unchanged.
    const keepSubj = subj && subj !== subject ? { subjectAs: [subj, subject] } : {};
    const holes = area ? cutoutsIn(d) : [];
    // A length's end marks (each end its own) and its offset (its leader lines: /LL, /LLE, /LLO), as
    // the other app drew them.
    const lined = {};
    if (type === 'measure') {
      takeMeasureEnds(lined, d); takeMeasureOffset(lined, d);
      if (!lined.off && !(byRevu(d) && lined.offExt)) { delete lined.offExt; delete lined.offGap; delete lined.offBare; } // (no leader lines: nothing of theirs to keep)
    }
    // Its label as Bluebeam draws one (shapes.js revuWords), in the size and color it
    // has there, a polylength with each part's own length. (fillKept: a length's, polylength's or
    // angle's fill color for its ends, which Bluebeam writes even with no ends to fill)
    const look = labelStyleIn(d);
    const words = byRevu(d) ? {
      ...((kind === 'PolyLine' || type === 'measure') && nums(d, 'IC')?.length ? { fillKept: true } : {}), ...(look.size ? { lblSize: look.size } : {}), ...(look.color && look.color !== base.color ? { textColor: look.color } : {}),
      ...(!labelShownIn(d) ? { hideLabel: true } : {}), // (Show Caption off: Bluebeam takes /Cap out)
      ...(type === 'polylength' ? takePartLengths({}, partLengthsIn(d)) : {}),
    } : {};
    return [{
      ...mbase, type, pts: pts(p),
      ...lined, ...words,
      ...(diameter ? { asDiameter: true, ...(shownIn(d) === 130 ? { around: true } : {}) } : type === 'radius' ? radiusArcTo(nums(d, 'Vertices')) : {}),
      ...(type === 'volume' && depthInches(d) != null ? { depth: depthInches(d) } : {}),
      ...(type === 'volume' && shownIn(d) === 136 ? { shows: 'depth' } : {}),
      ...(holes.length ? { cutouts: holes } : {}),
      ...(type === 'area' && /^\/(Rectangle|Polygon)SketchToScale$/.test(String(d.get(N('IT')))) ? { sketch: String(d.get(N('IT'))) === '/RectangleSketchToScale' ? 'rect' : 'poly' } : {}),
      ...(subject ? { subject } : {}), ...keepSubj,
      ...(label ? { label } : {}),
      ...(note ? { comment: note } : {}),
      ...(area && fill ? { fill, fillOpacity: fillOpacityOf(d) ?? 0.25 } : area && hatch ? { ...hatch, fillOpacity: 1 } : {}),
      ...(area && scale.unit === 'yd' ? { areaUnit: 'sy' } : {}),
      ...(scale ? { measureScale: scale } : {}),
    }].filter((it) => it.pts.length >= (area || type === 'angle' ? 3 : 2));
  }
  switch (kind) {
    case 'Square': {
      const t = !cloudy && turnedBoxOf(d); // turned in Bluebeam: the box before the turn, and the turn
      if (t) return [{ ...base, ...comment, ...fillOf, type: 'rect', rect: t.rect, ...(t.angle ? { angle: t.angle } : {}) }];
      return [cloudy ? { ...base, ...comment, ...fillOf, type: 'cloud', ...bumps, pts: [[inner[0], inner[1]], [inner[2], inner[1]], [inner[2], inner[3]], [inner[0], inner[3]]] }
        : { ...base, ...comment, ...fillOf, type: 'rect', rect: inner }];
    }
    case 'Circle': {
      const t = turnedBoxOf(d);
      const arc = String(d.get(N('IT')) || '') === '/CircleArc' && arcFromBluebeam(d, t ? t.rect : inner, t?.angle || 0);
      if (arc) return [takeEndFill({ ...base, ...comment, type: 'line', startEnd: le[0], endEnd: le[1], ...arc }, d)];
      return [{ ...base, ...comment, ...fillOf, type: 'ellipse', rect: t ? t.rect : inner, ...(t?.angle ? { angle: t.angle } : {}) }];
    }
    case 'Line': {
      const l = nums(d, 'L');
      const arrow = String(d.lookup(N('IT')) || '') === '/LineArrow'; // (Bluebeam's Arrow tool)
      return l?.length >= 4 ? [takeEndFill({ ...base, ...comment, type: arrow ? 'arrow' : 'line', pts: [[l[0], l[1]], [l[2], l[3]]], startEnd: le[0], endEnd: le[1] }, d)] : [];
    }
    case 'PolyLine': return [takeEndFill({ ...base, ...comment, type: 'polyline', pts: pts(nums(d, 'Vertices') || []), startEnd: le[0], endEnd: le[1] }, d)];
    case 'Polygon': return [{ ...base, ...comment, ...fillOf, type: cloudy ? 'cloud' : 'polygon', ...bumps, pts: pts(nums(d, 'Vertices') || []) }];
    case 'Ink': {
      const ink = d.lookupMaybe(N('InkList'), PDFArray);
      const out = [];
      for (let i = 0; i < (ink?.size() || 0); i++) {
        const a = ink.lookupMaybe(i, PDFArray);
        if (!a) continue;
        const p = [];
        for (let j = 0; j + 1 < a.size(); j += 2) {
          const x = a.lookupMaybe(j, PDFNumber)?.asNumber(); const y = a.lookupMaybe(j + 1, PDFNumber)?.asNumber();
          if (Number.isFinite(x) && Number.isFinite(y)) p.push([x, y]); // (a damaged point is skipped)
        }
        if (p.length > 1) out.push({ ...base, ...(i === 0 ? comment : {}), type: 'polyline', pts: p, lineStyle: 'solid', freehand: true });
      }
      return out;
    }
    case 'FreeText': {
      const da = text(d, 'DA') || String(d.get(N('DA')) || '');
      const fs = +(/([\d.]+)\s+Tf/.exec(da)?.[1] || 10) || 10;
      const tcols = freeTextColors(d);
      const textColor = tcols.text || color;
      const body = contents || text(d, 'RC').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
      const cl = calloutPts(d).flat();
      const callout = String(d.get(N('IT')) || '') === '/FreeTextCallout' && cl?.length >= 4;
      const bg = fill || freeTextBackground(d); // its background: /IC, else what the box draws (or /C)
      const turned = textTurnOf(d, sheet); // turned in Bluebeam (or set along a turned sheet)
      return [{
        ...base, type: callout ? 'callout' : 'text', rect: turned ? turned.rect : inner, ...(turned ? { angle: turned.angle } : {}), text: body, fontSize: fs, textColor,
        color: tcols.border || ((callout || bs) && hexColor(nums(d, 'C')) && !tcols.styled ? color : textColor), width: bs ? width : callout ? 1 : 0, ...(bg ? { fill: bg, fillOpacity: boxFillOpacity(d) } : { fill: null }),
        // (a Bluebeam callout with more than one leader: auxLeaders)
        // (the end at its tip: an arrow unless the file says otherwise)
        ...(callout && tipEnd && tipEnd !== 'closed' ? { leaderEnd: tipEnd } : {}),
        leaders: callout ? (auxLeaders(d).length > 1 ? auxLeaders(d).map((l) => ({ id: uid(), tip: l[0] })) : [{ id: uid(), tip: [cl[0], cl[1]] }]) : [],
        ...(foxitText(d) ? (foxitText(d).align === 'left' ? {} : { textAlign: foxitText(d).align })
          : [1, 2].includes(+String(d.get(N('Q')) ?? 0)) ? { textAlign: +String(d.get(N('Q'))) === 1 ? 'center' : 'right' }
          // (no /Q: the alignment its style gives, as in a Revu tool set's text boxes, which have only that)
          : !d.has(N('Q')) && /text-align:\s*(center|right)/i.test(`${text(d, 'DS')}`) ? { textAlign: /text-align:\s*center/i.test(text(d, 'DS')) ? 'center' : 'right' } : {}),
        ...(shapeIn(d) ? { boxShape: shapeIn(d) } : {}),
        ...(!callout && /^\/FreeTextTypewriter$/i.test(String(d.get(N('IT')) || '')) ? { typewriter: true } : {}), // (its box as wide as its words)
        ...textLook(text(d, 'DS'), text(d, 'RC'), da, daBaseFont(d)),
        ...(foxitText(d) ? { pad: 0 } : textMargin(text(d, 'DS'), text(d, 'RC'), byRevu(d) && bs ? width : 0)),
        ...revuLines(d, fs),
      }].map((it) => (callout ? takeEndFill(it, d) : it)).map((it) => withRichRuns(it, text(d, 'RC'))).map((it) => bendsFromFile(it, auxLeaders(d).length ? auxLeaders(d) : [pairs(cl || [])], sheet));
    }
    case 'Text': return [{ ...base, type: 'note', rect: normRect([r[0], r[1]], [r[2], r[3]]), text: contents.replace(/\r\n?/g, '\n'), ...noteLook(d), ...((flagsOf(d) & NOTE_PINNED) === NOTE_PINNED ? { pinned: true } : {}) }];
    case 'Highlight': return [{ ...base, ...comment, type: 'highlight', quads: quads(nums(d, 'QuadPoints') || []), text: '', opacity: opacityKey(d, 'CA'), ...(roundEnds(d) ? { roundEnds: true } : {}) }]; // (its Opacity, as Bluebeam and Foxit set it)
    case 'Underline': case 'Squiggly': return [{ ...base, ...comment, type: 'underline', ...(kind === 'Squiggly' ? { squiggly: true } : {}), quads: quads(nums(d, 'QuadPoints') || []), text: '' }];
    case 'StrikeOut': return [{ ...base, ...comment, type: 'strikeout', quads: quads(nums(d, 'QuadPoints') || []), text: '' }];
    default: return [];
  }
}

// Bluebeam's Arc tool: a Circle annotation (/IT /CircleArc) drawing only the part of its ellipse
// from /Angle1 to /Angle2 (degrees, counter-clockwise from east, on the ellipse before any /Rotation).
// PlanMark's arc is a line bent through its middle; an arc of an ellipse that isn't round is kept as
// a polyline along it. box: the ellipse's box before turning; angle: the turn (counter-clockwise).
function arcFromBluebeam(d, box, angle = 0) {
  const a1 = d.lookupMaybe(N('Angle1'), PDFNumber)?.asNumber();
  const a2raw = d.lookupMaybe(N('Angle2'), PDFNumber)?.asNumber();
  if (!Number.isFinite(a1) || !Number.isFinite(a2raw)) return null;
  let a2 = a2raw;
  while (a2 <= a1) a2 += 360;
  if (a2 - a1 >= 359.9) return null; // the whole ellipse
  const [cx, cy] = [(box[0] + box[2]) / 2, (box[1] + box[3]) / 2];
  const [rx, ry] = [Math.abs(box[2] - box[0]) / 2, Math.abs(box[3] - box[1]) / 2];
  if (!(rx > 0 && ry > 0)) return null;
  const tr = (angle * Math.PI) / 180;
  const at = (deg) => {
    const t = (deg * Math.PI) / 180;
    const x = rx * Math.cos(t);
    const y = ry * Math.sin(t);
    return [cx + x * Math.cos(tr) - y * Math.sin(tr), cy + x * Math.sin(tr) + y * Math.cos(tr)];
  };
  const p0 = at(a1);
  const p1 = at(a2);
  const r4 = (n) => Math.round(n * 1e4) / 1e4;
  const arc = { rect: box.map(r4), a1: r4(a1), a2: r4(a2), angle }; // (kept, to save it as the arc it is: arcOf)
  // Round (as drawn with the Arc tool, most are), and less than a whole circle: one bent line.
  if (Math.abs(rx - ry) <= 0.01 * Math.max(rx, ry) && a2 - a1 <= 300) return { pts: [p0, p1], bend: [bendThrough(p0, p1, at((a1 + a2) / 2))] };
  return { type: 'polyline', pts: arcPoints(arc), arc };
}
// The points along an arc of an ellipse: { rect, a1, a2, angle } as arcFromBluebeam reads it.
function arcPoints({ rect: box, a1, a2, angle = 0 }) {
  const [cx, cy] = [(box[0] + box[2]) / 2, (box[1] + box[3]) / 2];
  const [rx, ry] = [Math.abs(box[2] - box[0]) / 2, Math.abs(box[3] - box[1]) / 2];
  const tr = (angle * Math.PI) / 180;
  const n = Math.max(4, Math.ceil((a2 - a1) / 5));
  return Array.from({ length: n + 1 }, (_, i) => {
    const t = ((a1 + ((a2 - a1) * i) / n) * Math.PI) / 180;
    const [x, y] = [rx * Math.cos(t), ry * Math.sin(t)];
    return [cx + x * Math.cos(tr) - y * Math.sin(tr), cy + x * Math.sin(tr) + y * Math.cos(tr)];
  });
}

// Font names other apps write for a text box in Times or Courier (Helvetica is the usual one).
const DA_FONT = { times: 'TiRo', cour: 'Cour' }; // (Acrobat's names for them in /DA)
const CSS_FONT = { times: "'Times New Roman'", cour: "'Courier New'" };
// A text box's font as other apps name it: in /DS and /RC, and in /DA (a name with no spaces).
const cssFontOf = (fam) => (fam?.startsWith('fam:') ? `'${fam.slice(4).replace(/['"<>&;\\]/g, '')}'` : CSS_FONT[fam] || 'Helvetica');
const daFontOf = (fam) => (fam?.startsWith('fam:') ? fam.slice(4).replace(/[^A-Za-z0-9_-]/g, '') || 'Helv' : DA_FONT[fam] || 'Helv');
// The family another app's text box is in, as PlanMark draws it: 'times' for a serif font, 'cour' for
// a typewriter (fixed-width) one, null for Helvetica, Arial and other plain fonts.
export function fontFamilyIn(ds = '', rc = '', da = '', baseFont = '') {
  // (/DS first, as Bluebeam redraws from it, then the rich text's own style; with neither, the font
  // /DA names: its PostScript name (baseFont) where the file has it, else the name itself)
  const css = /font-family:\s*([^;]+)/i.exec(ds)?.[1] || /font:\s*([^;]+)/i.exec(ds)?.[1]
    || /<body[^>]*\sstyle="[^"]*font-family:\s*([^;"]+)/i.exec(String(rc).replace(/&quot;|&#34;|&apos;|&#39;/g, "'"))?.[1] || '';
  // The first name in a list, without its size, weight or slant (the font: shorthand has them too).
  let first = css.split(',')[0].replace(/['"]/g, '').split(/\s+/)
    .filter((w) => w && !/^(bold|bolder|lighter|italic|oblique|normal|[1-9]00|[\d.]+(pt|px|em|%)?|\/[\d.]+\w*)$/i.test(w)).join(' ').trim();
  if (!css) first = familyOfFontName(baseFont);
  // (a /DA name alone, like /F1, says nothing of the font: only Acrobat's standard names count)
  const name = (css || first || /\/([^\s/]+)\s+[\d.]+\s+Tf/.exec(da)?.[1] || '').replace(/['"]/g, '').toLowerCase();
  if (/courier|cour\b|^coco$|^cobo$/.test(name)) return 'cour';
  if (/times|^tiro$|^tibo$/.test(name)) return 'times';
  // Any other named font (Calibri, Arial Narrow…): that font, where it's installed (else the nearest
  // standard font, shapes.js textFont).
  if (!first || /^(helvetica|helv|hebo|arial|sans-serif|serif|monospace|system-ui|-apple-system)$/i.test(first)) {
    if (/mono/.test(name)) return 'cour';
    if (/(^|[\s,])serif\b/.test(name)) return 'times';
    return null;
  }
  return `fam:${installedFamily(first) || first}`;
}
// A family from a font's PDF name: 'ABCDEF+Calibri-Bold' → Calibri, 'ArialMT' → Arial, 'TimesNewRomanPSMT'
// → TimesNewRoman; an installed face's PostScript name gives its own family.
function familyOfFontName(n) {
  n = String(n || '').replace(/^[A-Z]{6}\+/, '').replace(/^\//, '');
  if (!n) return '';
  const fam = familyOfPs(n) || familyOfPs(n.replace(/,/g, '-'));
  if (fam) return fam;
  return n.split(/[-,]/)[0].replace(/(PSMT|MT|PS)$/, '').replace(/_/g, ' ');
}
// The PostScript name of the font a /DA names: in the markup's own drawing, else the form's /DR.
function daBaseFont(d) {
  const nm = /\/([^\s/]+)\s+[\d.]+\s+Tf/.exec(text(d, 'DA') || String(d.get(N('DA')) || ''))?.[1];
  if (!nm) return '';
  try {
    const inAp = d.lookupMaybe(N('AP'), PDFDict)?.lookupMaybe(N('N'), PDFStream)?.dict.lookupMaybe(N('Resources'), PDFDict)?.lookupMaybe(N('Font'), PDFDict)?.lookupMaybe(N(nm), PDFDict);
    const ctx = d.context;
    const dr = !inAp && ctx?.lookup(ctx.trailerInfo.Root)?.lookupMaybe(N('AcroForm'), PDFDict)?.lookupMaybe(N('DR'), PDFDict)?.lookupMaybe(N('Font'), PDFDict)?.lookupMaybe(N(nm), PDFDict);
    const f = inAp || dr;
    return f ? String(f.get(N('BaseFont')) || '').replace(/^\//, '') : '';
  } catch { return ''; }
}

// Bold, italic and underline from another app's text box: its default style (/DS) or the style on
// its rich text's body (/RC). The whole note; single words come in withRichRuns.
function textLook(ds, rc, da = '', baseFont = '') {
  const all = `${ds};${/<body[^>]*\sstyle="([^"]*)"/i.exec(rc)?.[1] || ''}`; // the note's own style; words come in withRichRuns
  const out = {};
  if (/font-weight:\s*(bold|[6-9]00)/i.test(all) || /font:[^;]*\bbold\b/i.test(ds)) out.bold = true;
  if (/font-style:\s*(italic|oblique)/i.test(all) || /font:[^;]*\bitalic\b/i.test(ds)) out.italic = true;
  if (/text-decoration:[^;"]*underline/i.test(all)) out.underline = true;
  const fam = fontFamilyIn(ds, rc, da, baseFont);
  if (fam) out.font = fam;
  return out;
}

// ---------- edits made in Bluebeam, Foxit or Acrobat to PlanMark's own markups ----------
//
// Each markup PlanMark saves carries /PMSig: a short record of what the annotation said when it was
// written (its box, points, colors, line width, text, subject, flags). Another app that changes the
// markup changes the annotation but leaves /PMData (our copy) as it was. When the file is opened again,
// whatever no longer matches /PMSig was changed elsewhere, and that change wins over our copy;
// everything else (scales, columns, replies, PlanMark-only settings) comes from /PMData as before.
// Files saved before /PMSig existed have nothing to compare against and open as they always did.
const fnv = (s) => { let h = 0x811c9dc5; for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193) >>> 0; return h.toString(36); };
const r2 = (n) => Math.round(n * 100) / 100;
const numsHash = (a) => (a?.length ? fnv(a.map((n) => Math.round(n * 10)).join(',')) : '');
const plainText = (s) => String(s || '').replace(/\r\n?/g, '\n').replace(/[\s ]+$/g, '');
const inkPoints = (d) => {
  const ink = d.lookupMaybe(N('InkList'), PDFArray);
  const out = [];
  for (let i = 0; i < (ink?.size() || 0); i++) {
    const a = ink.lookupMaybe(i, PDFArray);
    for (let j = 0; j < (a?.size() || 0); j++) { const v = a.lookupMaybe(j, PDFNumber)?.asNumber(); if (Number.isFinite(v)) out.push(v); }
    out.push(NaN); // (strokes kept apart)
  }
  return out;
};
const isArc = (d) => String(d.get(N('IT')) || '') === '/CircleArc';
function editSig(d) {
  const R = nums(d, 'Rect') || [];
  const bs = d.lookupMaybe(N('BS'), PDFDict);
  const f = d.lookupMaybe(N('F'), PDFNumber)?.asNumber() || 0;
  return {
    BX: 1, // (its box's edge at Bluebeam's distances from /Rect: see boxMargin; older files' weren't)
    R: R.map(r2), C: hexColor(nums(d, 'C')) || '', IC: hexColor(nums(d, 'IC')) || '',
    W: bs?.lookupMaybe(N('W'), PDFNumber)?.asNumber() ?? nums(d, 'Border')?.[2] ?? null,
    F: f & (2 | 128), T: fnv(plainText(text(d, 'Contents'))), S: fnv(text(d, 'Subj')),
    DA: (text(d, 'DA') || String(d.get(N('DA')) || '')).trim(), Q: +String(d.get(N('Q')) ?? 0) || 0,
    CL: (nums(d, 'CL') || []).map(r2), L: numsHash(nums(d, 'L')), V: numsHash(nums(d, 'Vertices')),
    I: numsHash(inkPoints(d).map((n) => (Number.isNaN(n) ? 1e9 : n))), QP: numsHash(nums(d, 'QuadPoints')),
    Rot: r2(d.lookupMaybe(N('Rotation'), PDFNumber)?.asNumber() || 0),
    D: String(bs?.get(N('S')) || '') === '/D' ? numsHash(nums(bs, 'D') || [3]) : '',
    LS: d.has(N('LineStyle')) ? fnv(JSON.stringify(plainSpec(d.lookup(N('LineStyle'))))) : '',
    FO: r2(fillAlpha(d)), CA: r2(opacityKey(d, 'CA')), DS: fnv(text(d, 'DS')), ...(subtypeOf(d) === 'FreeText' ? { RC: fnv(text(d, 'RC')) } : {}),
    BM: String(d.lookup(N('BM')) || '') === '/Multiply' ? 'M' : '', // (/Normal is the same as none)
    CO: numsHash(cutoutsIn(d).flatMap((h) => [...h.flat(), 1e9])),
    DP: depthInches(d) != null ? +depthInches(d).toFixed(4) : null, // (in inches: a change to /Depth or its /DepthUnit)
    AX: numsHash(auxLeaders(d).flatMap((l) => [...l.flat(), 1e9])),
    LB: fnv(text(d, 'Label')), // (Bluebeam's Label: a measurement's label)
    // (that label's size and color, and whether a polylength shows each part's length)
    ...(isMeasurement(d) ? { LF: labelStyleIn(d), AS: partLengthsIn(d), CP: labelShownIn(d), MT: shownIn(d) } : {}),
    // A length's end marks and leader lines, and a count item's marker style (other kinds: not compared).
    // (ME: a length's two marks by its own names, which keep an arrow turned round and an unfilled mark
    // apart; LE below is every markup's ends as a line's or a callout's, where those read the same)
    ...(String(d.get(N('IT')) || '') === '/LineDimension' ? { ME: measureEndsIn(d).pair.join(',') + (measureEndsIn(d).open ? ',open' : ''), LL: ['LL', 'LLE', 'LLO'].map((k) => { const v = sigNum(d, k); return v == null ? null : r2(v); }) } : {}),
    ...(String(d.get(N('IT')) || '') === '/CircleDimension' ? { DE: diameterBox(d).map(r2) } : {}),
    ...(isCountItem(d) ? { CS: countStyleIn(d) } : {}),
    ...(isArc(d) ? { A: ['Angle1', 'Angle2'].map((k) => r2(sigNum(d, k) ?? 0)) } : {}), // (an arc's start and end)
    ...(cloudSizeIn(d) ? { BI: cloudSizeIn(d) } : {}), // (a cloud's bump size)
    ...(subtypeOf(d) === 'FreeText' ? { SH: shapeIn(d) } : {}), // (a text box's shape)
    ...(subtypeOf(d) === 'FreeText' ? { LI: tipFillIn(d) } : {}), // (what a callout's end is filled with)
    ...(subtypeOf(d) === 'Text' ? { IK: String(d.get(N('Name')) || '') } : {}), // (a note's icon)
    HP: hatchSig(d), // (Bluebeam's hatch: its tile, name and color)
    LE: leNames(d).map((n, i) => endFromPdf(n, d, i)), // (its ends as PlanMark's: a fill added or taken off a Circle there too)
  };
}
function hatchSig(d) {
  const st = d.lookup(N('Pattern'));
  if (!st) return '';
  // (Revu's hatch Scale changes only the tile's /Matrix, and /PatternScale)
  // (only the Matrix's size and turn, none being [1 0 0 1]: where Revu puts the tile's start says
  // nothing of the hatch)
  const num = (k) => { const v = st.dict.lookup(N(k)); return v instanceof PDFNumber ? [v.asNumber()] : v instanceof PDFArray ? nums(st.dict, k) || [] : []; };
  const box = st instanceof PDFStream ? ['Matrix', 'XStep', 'YStep', 'BBox'].map((k) => (k === 'Matrix' ? (num(k).length >= 4 ? num(k).slice(0, 4) : [1, 0, 0, 1]) : num(k)).map(r2)).join(';') : '';
  return fnv(`${text(d, 'PatternName') || decodeName(d.lookup(N('PatternName')))}|${(nums(d, 'PatternColor') || []).map(r2)}|${box}|${st instanceof PDFStream ? streamText(st) || '' : ''}`);
}
// An area's cut-outs as Bluebeam keeps them (/Cutouts: one list of x y numbers per hole).
function cutoutsIn(d) {
  const a = d.lookupMaybe(N('Cutouts'), PDFArray);
  const out = [];
  for (let i = 0; i < (a?.size() || 0); i++) {
    const h = a.lookupMaybe(i, PDFArray);
    const v = [];
    for (let j = 0; j < (h?.size() || 0); j++) { const n = h.lookupMaybe(j, PDFNumber)?.asNumber(); if (Number.isFinite(n)) v.push(n); }
    if (v.length >= 6) out.push(pairs(v));
  }
  return out;
}
// A Bluebeam callout's leaders, each [tip, (bend,) box] (its /BsiCLAux, else /CL and /CLEx; the first is also its /CL).
function auxLeaders(d) {
  const a = d.lookupMaybe(N('BsiCLAux'), PDFArray);
  const out = [];
  for (let i = 0; i < (a?.size() || 0); i++) {
    const l = a.lookupMaybe(i, PDFArray);
    const v = [];
    for (let j = 0; j < (l?.size() || 0); j++) { const n = l.lookupMaybe(j, PDFNumber)?.asNumber(); if (Number.isFinite(n)) v.push(n); }
    if (v.length >= 4) out.push(asShown(d, pairs(v)));
  }
  // No such list (Revu 21 leaves it out, and takes it off when it redraws the callout): the first leader
  // is /CL and the others' tips are /CLEx, each running to the first one's bend and box.
  if (!out.length) {
    const cl = calloutPts(d);
    const tips = asShown(d, pairs(nums(d, 'CLEx') || []));
    if (cl.length >= 2 && tips.length) return [cl, ...tips.map((t) => [t, ...cl.slice(1)])];
  }
  return out;
}
// A volume's depth in inches from Bluebeam's /Depth and /DepthUnit (feet when it doesn't say), or null.
function depthInches(d) {
  const v = d.lookupMaybe(N('Depth'), PDFNumber)?.asNumber();
  if (!Number.isFinite(v) || v < 0) return null;
  const f = d.lookupMaybe(N('DepthUnit'), PDFArray)?.lookupMaybe(0, PDFDict);
  const u = f ? text(f, 'U').trim().toLowerCase() : '';
  return v * (UNIT_INCHES[u] || measureScaleOf(d)?.unit && UNIT_INCHES[measureScaleOf(d).unit] || 12);
}
const TEXT_IS_CONTENTS = new Set(['text', 'callout', 'note', 'flag', 'highlight', 'underline', 'strikeout']);
const COMMENT_IS_CONTENTS = new Set(['line', 'arrow', 'polyline', 'polygon', 'cloud', 'rect', 'ellipse']);
const pairs = (a) => { const o = []; for (let i = 0; i + 1 < a.length; i += 2) o.push([a[i], a[i + 1]]); return o; };
// Every point of a markup moved by fn (its points, box, leaders, cut-outs, clouds, quads).
function mapItem(it, fn) {
  if (it.pts) it.pts = it.pts.map(fn);
  if (it.rect) it.rect = normRect(fn(it.rect.slice(0, 2)), fn(it.rect.slice(2)));
  if (it.quads) it.quads = it.quads.map((q) => q.map(fn));
  if (it.cutouts) it.cutouts = it.cutouts.map((h) => h.map(fn));
  if (it.clouds) it.clouds = it.clouds.map((h) => h.map(fn));
  if (it.knees) it.knees = it.knees.map((k) => k && fn(k));
  if (it.leaders) it.leaders = it.leaders.map((L) => ({ ...L, tip: fn(L.tip), ...(L.knee ? { knee: fn(L.knee) } : {}) }));
  if (it.firstLeader) delete it.firstLeader;
}
// The same move for every point (within tol, a hundredth of a point), or null.
function sameShift(a, b, tol = 0.01) {
  if (!a.length || a.length !== b.length) return null;
  const dx = b[0][0] - a[0][0];
  const dy = b[0][1] - a[0][1];
  return a.every((p, i) => Math.abs(b[i][0] - p[0] - dx) < tol && Math.abs(b[i][1] - p[1] - dy) < tol) ? [dx, dy] : null;
}
// Where each leader bends, from its line in the file (tip, bend, box): on the straight run out of the
// box, how long that run is (it then follows the box), else a bend of its own.
function bendsFromFile(it, lines, rot = 0) {
  (it.leaders || []).forEach((L, k) => {
    const l = lines[k];
    if (l?.length >= 3) setBend(it, L, l[1], rot);
  });
  return it;
}
function setBend(it, L, at, rot = 0) {
  const path = (x) => textBoxLeaderLines({ ...it, leaders: [x], firstLeader: undefined }, rot)[0]?.path || [];
  const { knee, run, ...bare } = L;
  const p = path(bare);
  if (p.length < 2) { L.knee = at; return; }
  const out = p[p.length - 2]; // (where it leaves the box)
  const far = Math.round(Math.hypot(at[0] - out[0], at[1] - out[1]) * 100) / 100;
  const q = path({ ...bare, run: far });
  const b = q[q.length - 1];
  if (far > 0.5 && q.length > 1 && Math.hypot(b[0] - at[0], b[1] - at[1]) < 0.75) { delete L.knee; L.run = far; } else { delete L.run; L.knee = at; }
}
const OWN_ENDS = new Set(['line', 'arrow', 'polyline']); // (markups saved with their own start and end: startEnd, endEnd)
// A callout's leaders from the file as it is now (/BsiCLAux, else /CL): each one there matched to one
// of its leaders (in order, the nearest tips: every one of them when as many; one deleted or added
// there leaves the rest theirs), moved to where it is; one deleted there goes, one added there comes
// in as a new leader. A leader with a bend keeps the bend as it is there; a new one has one where it
// isn't where PlanMark would bend it (2 pt: Bluebeam lays a box out again a point or so off).
// Returns true if anything changed.
function leadersFromFile(it, d, rot = 0, clChanged = true, axChanged = true) {
  if (lineless(it)) return false; // (a borderless box's leaders are its arrows: readArrows)
  const cl = calloutPts(d);
  const aux = auxLeaders(d);
  // Bluebeam's list of every leader (/BsiCLAux), with the first as the standard /CL says where only
  // that changed (an app that knows only /CL moved it, or took it off, and left Bluebeam's list as it
  // was); no list: /CL alone, the one leader.
  let list;
  if (aux.length) {
    list = [...aux];
    if (clChanged) { if (cl.length >= 2) list[0] = cl; else if (!axChanged) list.shift(); }
  } else list = cl.length >= 2 ? [cl] : [];
  const old = it.leaders || [];
  if (!list.length && !old.length) return false;
  const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
  // Order-keeping match with as many pairs as can be, then the nearest (an edit adds or deletes leaders
  // but keeps their order, as Bluebeam does).
  const n = list.length;
  const m = old.length;
  const GAP = 1e6;
  const dp = Array.from({ length: n + 1 }, (_, i) => Array.from({ length: m + 1 }, (_, j) => (i + j) * GAP));
  for (let i = 1; i <= n; i++) for (let j = 1; j <= m; j++) {
    dp[i][j] = Math.min(dp[i - 1][j - 1] + dist(list[i - 1][0], old[j - 1].tip), dp[i - 1][j] + GAP, dp[i][j - 1] + GAP);
  }
  const match = new Array(n).fill(-1);
  for (let i = n, j = m; i > 0 && j > 0;) {
    if (dp[i][j] === dp[i - 1][j - 1] + dist(list[i - 1][0], old[j - 1].tip)) { match[i - 1] = j - 1; i--; j--; } else if (dp[i][j] === dp[i - 1][j] + GAP) i--; else j--;
  }
  const out = list.map((l, k) => ({ ...(match[k] >= 0 ? old[match[k]] : { id: uid() }), tip: l[0] }));
  // Bends: one of its own stays its own, where the file has it; an automatic one (or a new leader's)
  // becomes its own only where the file bends it away from where PlanMark would (2 pt: Bluebeam lays
  // a box out again a point or so off).
  const drawn = textBoxLeaderLines({ ...it, leaders: out.map(({ knee, ...L }) => L), firstLeader: undefined }, rot);
  out.forEach((L, k) => {
    const l = list[k];
    if (l.length < 3) { delete L.knee; delete L.run; return; }
    const auto = drawn[k]?.path?.[drawn[k].path.length - 1];
    if (L.knee || (auto && dist(l[1], auto) > 2)) { if (L.knee && dist(L.knee, l[1]) <= 0.05) return; setBend(it, L, l[1], rot); }
  });
  const same = out.length === old.length && out.every((L, k) => L.id === old[k].id && dist(L.tip, old[k].tip) <= 0.05
    && !!L.knee === !!old[k].knee && (!L.knee || dist(L.knee, old[k].knee) <= 0.05) && Math.abs((L.run || 0) - (old[k].run || 0)) < 0.05);
  if (same) return false;
  it.leaders = out;
  if (out.length && it.type === 'text') it.type = 'callout'; // (a leader given to a plain text box there)
  delete it.firstLeader;
  return true;
}
// A Cloud Callout's own leaders moved there (a Cloud+ lists its leaders to its clouds first, then its own,
// each of which can move). Returns true if any changed.
function cloudLeadersFromFile(it, d, axChanged) {
  if (it.type !== 'cloudplus' || !axChanged) return false;
  const aux = auxLeaders(d);
  const nClouds = [it.pts, ...(it.clouds || [])].filter((c) => c?.length > 2).length;
  if (!(it.leaders?.length > (nClouds ? 0 : 1)) || aux.length !== nClouds + it.leaders.length) return false;
  it.leaders = it.leaders.map((L, k) => {
    if (!k && !nClouds) return L;
    const l = aux[nClouds + k];
    return { ...L, tip: l[0], ...(L.knee && l.length === 3 ? { knee: l[1] } : {}) };
  });
  return true;
}
const LABEL_TYPES = new Set(['measure', 'polylength', 'area', 'volume', 'radius', 'angle']); // (the measurements that show a label)
// Brings changes made in another app into the item (in place). Returns true if anything changed.
export function applyOutsideEdits(it, d, sigText, sheet = 0) {
  let was;
  try { was = JSON.parse(sigText); } catch { return false; }
  if (!was || typeof was !== 'object') return false;
  const now = editSig(d);
  // (places a hundredth apart are the same: Foxit writes six digits, which can round the other way)
  const near = (a, b) => Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.length > 0
    && a.every((v, i) => typeof v === 'number' && typeof b[i] === 'number' && Math.abs(v - b[i]) < 0.011);
  const changed = (k) => k in was && JSON.stringify(now[k]) !== JSON.stringify(was[k]) && !near(now[k], was[k]);
  let any = false;
  const textBox = isTextBox(it) && !!it.rect && subtypeOf(d) === 'FreeText';
  // --- where it is and its shape ---
  if (it.type === 'count') {
    // (where its markers are comes from its count items, in importPdf)
    // Its marker made bigger or smaller, reshaped or given another style there: taken as it is now.
    // Only moved (the same outline around its new middle), nothing changes here.
    const at = isCountItem(d) && (changed('V') || changed('CS')) ? countItemAt(d) : null;
    if (at && it.pts?.[0]) {
      const now = pairs(nums(d, 'Vertices') || []).map((p) => [p[0] - at[0], p[1] - at[1]]);
      const mine = pairs(countMarker(it, 0)).map((p) => [p[0] - it.pts[0][0], p[1] - it.pts[0][1]]);
      const same = !changed('CS') && now.length === mine.length && now.every((p, i) => Math.abs(p[0] - mine[i][0]) < 0.06 && Math.abs(p[1] - mine[i][1]) < 0.06);
      if (!same && now.length > 2) {
        const { size, shape } = countMarkerIn(d, at);
        it.size = size;
        delete it.countStyle; delete it.markerSize; delete it.marker;
        Object.assign(it, shape);
        any = true;
      }
    }
  } else if (textBox && (was.Rot || now.Rot) && (changed('R') || changed('Rot') || changed('CL'))) {
    // Turned (now or when saved): the box before the turn and the turn, as Bluebeam keeps them. Moved
    // whole (same box and turn, its leader moved as far): every leader moves with it.
    const r = nums(d, 'Rect');
    const rd = nums(d, 'RD')?.length === 4 ? nums(d, 'RD') : [0, 0, 0, 0];
    const t = textTurnOf(d, sheet) || (r?.length === 4 ? { rect: was.BX ? edgeBoxIn(d) : normRect([r[0] + rd[0], r[1] + rd[1]], [r[2] - rd[2], r[3] - rd[3]]), angle: 0 } : null);
    const cl = calloutPts(d);
    if (t) {
      const mid = (b) => [(b[0] + b[2]) / 2, (b[1] + b[3]) / 2];
      const shift = [mid(t.rect)[0] - mid(it.rect)[0], mid(t.rect)[1] - mid(it.rect)[1]];
      const same = Math.abs((t.angle || 0) - (it.angle || 0)) < 0.01 && Math.abs(t.rect[2] - t.rect[0] - (it.rect[2] - it.rect[0])) < 0.05 && Math.abs(t.rect[3] - t.rect[1] - (it.rect[3] - it.rect[1])) < 0.05;
      const tip = it.leaders?.[0]?.tip;
      const follows = !changed('CL') || (tip && cl.length >= 2 && Math.abs(cl[0][0] - tip[0] - shift[0]) < 0.05 && Math.abs(cl[0][1] - tip[1] - shift[1]) < 0.05);
      if (same && follows) mapItem(it, (p) => [p[0] + shift[0], p[1] + shift[1]]);
      else {
        it.rect = t.rect;
        if (t.angle) it.angle = t.angle; else delete it.angle;
        delete it.firstLeader;
      }
      if (it.type === 'cloudplus' && !(same && follows)) {
        if (changed('CL') && cl.length === 3) it.knees = [cl[1], ...(it.knees || []).slice(1)]; // (its leader to the first cloud: only its bend is its own)
        cloudLeadersFromFile(it, d, changed('AX'));
      }
      // Its leaders as the file has them now (moved, added, deleted there: every one of them).
      // (moved whole: only Bluebeam's list can say more; an app that moved only /CL left it behind)
      if ((same && follows ? changed('AX') : changed('CL') || changed('AX')) && it.type !== 'cloudplus') leadersFromFile(it, d, sheet, changed('CL'), changed('AX'));
      any = true;
    }
  } else if (textBox) {
    // The box itself is /Rect less /RD; the first leader is /CL (tip, then knee, then the box).
    const r = nums(d, 'Rect');
    const rd = nums(d, 'RD') || [0, 0, 0, 0];
    const cl = calloutPts(d);
    let inner = null;
    let shift = null;
    if (changed('R') && r?.length === 4) {
      inner = was.BX ? edgeBoxIn(d) : normRect([r[0] + rd[0], r[1] + rd[1]], [r[2] - rd[2], r[3] - rd[3]]);
      const sameSize = Math.abs(inner[2] - inner[0] - (it.rect[2] - it.rect[0])) < 0.05 && Math.abs(inner[3] - inner[1] - (it.rect[3] - it.rect[1])) < 0.05;
      if (sameSize) shift = [inner[0] - it.rect[0], inner[1] - it.rect[1]];
      if (sameSize && Math.hypot(...shift) < 0.01) inner = null; // (only its margin or leader changed)
    }
    // Moved whole (the box, and its leader by the same amount, as Bluebeam moves a callout): every
    // leader moves with it. Otherwise the box and the first leader take what the file says.
    const tip = it.leaders?.[0]?.tip;
    const leaderFollows = !changed('CL') || (shift && tip && cl.length >= 2 && Math.abs(cl[0][0] - tip[0] - shift[0]) < 0.05 && Math.abs(cl[0][1] - tip[1] - shift[1]) < 0.05);
    if (inner && shift && leaderFollows) {
      mapItem(it, (p) => [p[0] + shift[0], p[1] + shift[1]]);
      // (and any leader moved, added or deleted besides)
      if (changed('AX') && it.type !== 'cloudplus') leadersFromFile(it, d, sheet, changed('CL'), true);
      any = true;
    } else {
      if (inner) { it.rect = inner; any = true; }
      if (changed('CL') && it.type === 'cloudplus' && cl.length === 3) { // (its leader to the first cloud: only its bend is its own)
        it.knees = [cl[1], ...(it.knees || []).slice(1)];
        any = true;
      } else if ((changed('CL') || changed('AX')) && it.type !== 'cloudplus') {
        // Its leaders as the file has them now: each moved, added or deleted there.
        if (leadersFromFile(it, d, sheet, changed('CL'), changed('AX'))) any = true;
      } else if (changed('CL') && it.leaders?.length && cl.length >= 2) {
        const L = { ...it.leaders[0], tip: cl[0] };
        if (L.knee && cl.length === 3) L.knee = cl[1];
        it.leaders = [L, ...it.leaders.slice(1)];
        delete it.firstLeader;
        any = true;
      }
      if (cloudLeadersFromFile(it, d, changed('AX'))) any = true;
    }
  } else if (it.type === 'radius' && it.asDiameter && subtypeOf(d) === 'Circle' && it.pts?.length >= 2) {
    // A diameter: moved, or made larger or smaller there. (Bluebeam gives it a larger /Rect each time it
    // draws it, with more /RD. Before DE its circle's line was on what it measured, not inside it.)
    const box = diameterBox(d);
    // (a file from before BX has no /RD, but room for its label: the /Rect it was saved with is what to
    // compare, also where Foxit put an /RD of 0)
    const was0 = was.DE || (!was.BX && !nums(d, 'RD')?.some(Boolean) && was.R?.length === 4 && was.R) || circleBox(it, -(was.W ?? it.width ?? 1) / 2); // (at the width it was saved with)
    const [c, e] = it.pts;
    const by = [0, 1].map((k) => (box[k] + box[k + 2] - was0[k] - was0[k + 2]) / 2);
    const grown = was.DE || was.BX ? (box[2] - box[0] - (was0[2] - was0[0])) / 2 : 0; // (an older file's /Rect has room round it, not said)
    if (Math.abs(grown) < 0.03) { if (Math.hypot(...by) > 0.02) { mapItem(it, (p) => [p[0] + by[0], p[1] + by[1]]); any = true; } } else {
      const r = Math.hypot(e[0] - c[0], e[1] - c[1]) || 1;
      const k = (box[2] - box[0]) / 2 / r;
      const m = [c[0] + by[0], c[1] + by[1]];
      it.pts = [m, [m[0] + (e[0] - c[0]) * k, m[1] + (e[1] - c[1]) * k], ...it.pts.slice(2)];
      any = true;
    }
  } else if (isArc(d) && it.pts) {
    // An arc: moved, or its box, start or end changed there.
    if (changed('R') || changed('A') || changed('Rot')) {
      const r = nums(d, 'Rect');
      const t = turnedBoxOf(d);
      const box = t ? t.rect : r?.length === 4 ? edgeBoxIn(d) : null;
      const mine = arcOf(it);
      const mv = box && mine && !t && !changed('A') ? sameShift(pairs(mine.rect), pairs(box), 0.05) : null;
      if (mv) { if (Math.hypot(...mv) > 0.01) { mapItem(it, (p) => [p[0] + mv[0], p[1] + mv[1]]); any = true; } }
      else {
        const now = box && arcFromBluebeam(d, box, t?.angle || 0);
        if (now) { delete it.bend; delete it.arc; Object.assign(it, { type: 'line' }, now); any = true; }
      }
    }
  } else if (changed('L') && (nums(d, 'L') || []).length >= 4 && it.pts?.length >= 2) {
    const [a, b] = pairs(nums(d, 'L').slice(0, 4));
    const mv = sameShift(it.pts.slice(0, 2), [a, b]);
    if (mv) mapItem(it, (p) => [p[0] + mv[0], p[1] + mv[1]]);
    else {
      if (it.type === 'dim' && it.pts[2]) { // the dimension line keeps its offset from the points
        const s = [(a[0] - it.pts[0][0] + b[0] - it.pts[1][0]) / 2, (a[1] - it.pts[0][1] + b[1] - it.pts[1][1]) / 2];
        it.pts[2] = [it.pts[2][0] + s[0], it.pts[2][1] + s[1]];
      }
      it.pts = [a, b, ...it.pts.slice(2)];
    }
    any = true;
  } else if (it.type === 'radius' && subtypeOf(d) === 'Polygon' && changed('V') && nums(d, 'Vertices')?.length >= 4 && it.pts?.length >= 2) {
    // Bluebeam's radius: a point on the circle, then the centre (PlanMark keeps the centre first).
    const [edge, centre] = pairs(nums(d, 'Vertices'));
    it.pts = [centre, edge, ...it.pts.slice(2)];
    delete it.arcTo;
    Object.assign(it, radiusArcTo(nums(d, 'Vertices')));
    any = true;
  } else if ((changed('V') && nums(d, 'Vertices')?.length >= 4) || (changed('I') && it.freehand)) {
    const p = changed('V') ? pairs(nums(d, 'Vertices')) : (() => { const all = inkPoints(d); const end = all.indexOf(NaN); return pairs(all.slice(0, end < 0 ? all.length : end)); })();
    if (p.length >= 2 && it.pts) {
      // (a curved side was saved as points along its arc: only moved, it keeps its curve)
      const mv = sameShift(it.pts, p) || (changed('V') && it.bend ? sameShift(savedVertices(it), p) : null);
      if (mv) mapItem(it, (q) => [q[0] + mv[0], q[1] + mv[1]]);
      else {
        delete it.bend; // (reshaped there, where a curved side is only the points along it: those points now)
        // (a curved line with ends, reshaped there: now the line along those points)
        if ((it.type === 'line' || it.type === 'arrow') && p.length > 2) { it.endEnd ||= it.type === 'arrow' ? 'closed' : 'none'; it.type = 'polyline'; }
        it.pts = p;
      }
      any = true;
    }
  } else if (changed('QP') && it.quads) {
    const q = pairs(nums(d, 'QuadPoints') || []);
    const quads = [];
    for (let i = 0; i + 3 < q.length; i += 4) quads.push([q[i + 2], q[i + 3], q[i + 1], q[i]]); // tl,tr,bl,br -> bl,br,tr,tl
    if (quads.length) { it.quads = quads; any = true; }
  } else if ((it.type === 'rect' || it.type === 'ellipse') && it.rect && (changed('R') || changed('Rot')) && (turnedBoxOf(d) || was.Rot)) {
    // Turned (now or when saved): the box before the turn and the turn, as Bluebeam keeps them.
    const t = turnedBoxOf(d);
    if (t) { it.rect = t.rect; if (t.angle) it.angle = t.angle; else delete it.angle; any = true; }
    else if (!changed('Rot') && foxitUpright(d)) {
      // Moved in Foxit, which shows it upright and takes the line's margin off /Rect: it keeps its own
      // box and turn, moved as far. Made larger or smaller there: the upright box, as set there.
      const o = was.R;
      const n = normRect(nums(d, 'Rect').slice(0, 2), nums(d, 'Rect').slice(2));
      const less = [o[2] - o[0] - (n[2] - n[0]), o[3] - o[1] - (n[3] - n[1])];
      // (the /RD it was saved with, from how far /Rect reached past its turned box: more where its line
      // has letters or symbols; older files' was to the middle of the line, not to its outside edge)
      const a = ((it.angle || 0) * Math.PI) / 180;
      const cs = Math.abs(Math.cos(a)) + Math.abs(Math.sin(a));
      const past = (o[2] - o[0] + o[3] - o[1] - (it.rect[2] - it.rect[0] + it.rect[3] - it.rect[1]) * cs) / (4 * cs);
      const margin = 2 * (past - (was.BX ? (was.W ?? 1) / 2 : 0));
      // (a drag there can stretch it a tenth of a point; letters or symbols can reach further out on two of
      // its sides than on the others: then only what both ways lose together is known)
      const least = (was.W ?? 1) - 0.3;
      if (it.linePattern ? less.every((v) => v > least) && Math.abs(less[0] + less[1] - 2 * margin) < 0.6 : less.every((v) => Math.abs(v - margin) < 0.3)) {
        const v = [(n[0] + n[2] - o[0] - o[2]) / 2, (n[1] + n[3] - o[1] - o[3]) / 2];
        if (Math.hypot(...v) > 0.02) { mapItem(it, (p) => [p[0] + v[0], p[1] + v[1]]); any = true; }
      } else { it.rect = was.BX ? edgeBoxIn(d) : n; delete it.angle; any = true; }
    }
    else if (changed('Rot')) { // turned back upright there: its box is now the upright one
      const r = nums(d, 'Rect');
      const rd = nums(d, 'RD')?.length === 4 ? nums(d, 'RD') : [0, 0, 0, 0];
      if (r?.length === 4) { it.rect = was.BX ? edgeBoxIn(d) : normRect([r[0] + rd[0], r[1] + rd[1]], [r[2] - rd[2], r[3] - rd[3]]); delete it.angle; any = true; }
    }
  } else if (changed('R') && was.R?.length === 4 && !['L', 'V', 'I', 'QP'].some((k) => was[k] && now[k] === was[k])) {
    // Only its box changed: moved, or stretched by its corners.
    // (Not a markup whose own points are in the file and still the same, a line's /L, a shape's
    // /Vertices: its box is only how far its drawing reaches, and another app that draws it again,
    // with other end marks or a wider line, changes the box without moving a point. Bluebeam does.)
    const r = nums(d, 'Rect');
    const edge = was.BX && it.rect && (it.type === 'rect' || it.type === 'ellipse') ? edgeBoxIn(d) : null;
    if (edge) {
      // (its line's own box: moved, if it's the same size)
      const same = Math.abs(edge[2] - edge[0] - (it.rect[2] - it.rect[0])) < 0.05 && Math.abs(edge[3] - edge[1] - (it.rect[3] - it.rect[1])) < 0.05;
      if (same) { const v = [edge[0] - it.rect[0], edge[1] - it.rect[1]]; if (Math.hypot(...v) > 0.01) { mapItem(it, (p) => [p[0] + v[0], p[1] + v[1]]); any = true; } } else { it.rect = edge; any = true; }
    } else if (r?.length === 4) {
      const o = was.R;
      const n = normRect(r.slice(0, 2), r.slice(2));
      const sx = (n[2] - n[0]) / ((o[2] - o[0]) || 1);
      const sy = (n[3] - n[1]) / ((o[3] - o[1]) || 1);
      if (Math.abs(sx - 1) < 0.002 && Math.abs(sy - 1) < 0.002) mapItem(it, (p) => [p[0] + n[0] - o[0], p[1] + n[1] - o[1]]);
      else if (it.rect && !it.pts) {
        // A box: its edges keep their distance inside the annotation's box (the line and margin round it).
        const b = it.rect;
        it.rect = [n[0] + (b[0] - o[0]), n[1] + (b[1] - o[1]), n[2] - (o[2] - b[2]), n[3] - (o[3] - b[3])];
        if (!(it.rect[2] > it.rect[0] && it.rect[3] > it.rect[1])) it.rect = normRect([n[0], n[1]], [n[2], n[3]]);
      } else mapItem(it, (p) => [n[0] + (p[0] - o[0]) * sx, n[1] + (p[1] - o[1]) * sy]);
      any = true;
    }
  }
  // A length's end marks, or its leader lines (how far its line sits off the points, their overshoot
  // and gap), changed there.
  if (it.type === 'measure' && subtypeOf(d) === 'Line') {
    // (the first commits of this work recorded a length's marks as that same string under LE, before
    // LE became every markup's ends as a list: read as ME where there is no ME)
    const meWas = 'ME' in was ? was.ME : typeof was.LE === 'string' ? was.LE : undefined;
    if (meWas !== undefined && now.ME !== meWas && takeMeasureEnds(it, d)) any = true;
    if (changed('LL')) {
      // Only the entries changed there: the others keep what the length had. Leader lines put on
      // there, where it had none: all three are the PDF's (an overshoot and gap it leaves out are none).
      const put = !was.LL?.[0] && !!now.LL?.[0];
      const which = put ? [0, 1, 2] : [0, 1, 2].filter((i) => (now.LL?.[i] ?? null) !== (was.LL?.[i] ?? null));
      if (which.length) { takeMeasureOffset(it, d, which); any = true; }
    }
  }
  // A dimension's line moved nearer or farther, or its witness lines made longer or shorter, there.
  if (it.type === 'dim' && it.pts?.[2] && changed('LL')) {
    const [A, B] = it.pts;
    const g = dimGeom(A, B, it.pts[2]);
    if ((now.LL?.[0] ?? 0) !== (was.LL?.[0] ?? 0)) { const by = sigNum(d, 'LL') - g.d || 0; it.pts[2] = [it.pts[2][0] + g.n[0] * by, it.pts[2][1] + g.n[1] * by]; }
    if ((now.LL?.[1] ?? 0) !== (was.LL?.[1] ?? 0)) it.offExt = Math.max(0, sigNum(d, 'LLE') ?? 0);
    any = true;
  }
  // --- its look ---
  if (textBox && changed('C')) { // a text box's /C is its background (empty: none)
    if (now.C) { if (!it.fill) it.fillOpacity = 1; it.fill = now.C; } else it.fill = null; // (recolored: its opacity stays)
    any = true;
  } else if (!textBox && changed('C') && was.C && now.C) { it.color = now.C; any = true; }
  if (changed('IK') && it.type === 'note') { delete it.art; delete it.icon; Object.assign(it, noteLook(d)); any = true; } // (another icon picked there; one whose drawing can't be read is a plain note here, under its name there)
  if (changed('BI') && ['cloud', 'cloudplus'].includes(it.type) && now.BI) { takeCloudSize(it, now.BI); any = true; } // (its bumps made smaller or larger)
  // A volume's depth changed there (Bluebeam's /Depth, in its /DepthUnit).
  if (changed('DP') && it.type === 'volume' && Number.isFinite(now.DP)) {
    const inches = depthInches(d);
    if (inches != null) { it.depth = inches; any = true; }
  }
  // Cut-outs changed there (added, removed, reshaped; moving the area moves them too).
  if (changed('CO') && (it.type === 'area' || it.type === 'volume')) {
    const h = cutoutsIn(d);
    if (h.length) it.cutouts = h; else delete it.cutouts;
    any = true;
  }
  if (changed('BM') && BLEND_KINDS.has(subtypeOf(d))) { if (now.BM) it.blend = true; else delete it.blend; any = true; } // (Highlight ticked or cleared)
  // (a line's /IC only fills its ends: not a fill)
  const lineKind = subtypeOf(d) === 'Line' || subtypeOf(d) === 'PolyLine' || isArc(d);
  // Its hatch changed there (another hatch, its color, or none): a hatch with a fill under it there
  // shows as the fill (PlanMark's hatches have none).
  if (changed('HP') && !lineKind && !textBox) {
    const h = !now.IC && d.has(N('Pattern')) ? hatchOfAnnot(d, sheet) : null;
    const same = h && (h.fillPattern === it.fillPattern || (h.hatchSpec && cleanSpec(it.hatchSpec) && specId(h.hatchSpec) === specId(clipSpec(cleanSpec(it.hatchSpec)))));
    if (same) { if (h.fill !== it.fill) it.fill = h.fill; } // (the same hatch written again, maybe recolored: it stays yours)
    else if (h) { Object.assign(it, h, { fillOpacity: 1 }); if (!h.hatchSpec) delete it.hatchSpec; }
    else if (it.fillPattern) { delete it.fillPattern; delete it.hatchSpec; if (!now.IC) it.fill = null; }
    any = true;
  }
  if (!lineKind && changed('IC') && was.IC) {
    if (now.IC) it.fill = now.IC; else it.fill = null;
    any = true;
  } else if (!lineKind && changed('IC') && now.IC && !isTextBox(it)) { it.fill = now.IC; it.fillOpacity = now.FO; any = true; } // (a fill added there, at its opacity there)
  // Its fill's opacity changed there: only for a fill it has there (a 0% fill was saved as none, and
  // an opacity on a markup with no fill there says nothing about the one it had).
  // (Foxit changes only /CA, leaving Bluebeam's /FillOpacity as it was: its Opacity is the fill's.)
  // (Bluebeam's Opacity is the line's alone: known by a line and a fill already apart, or by how it was
  // drawn there.)
  if (changed('CA') || changed('FO')) {
    const both = d.has(N('FillOpacity')) && !!now.IC;
    const shown = both && changed('CA') ? drawnAlphas(d) : null;
    const like = (x, y) => x != null && Math.abs(x - y) < 0.011;
    const one = !!shown && like(shown.line, now.CA) && like(shown.fill, now.CA) && Math.abs(now.CA - now.FO) > 0.011; // (all of it at its one Opacity: Foxit's)
    const apart = !one && (it.lineOpacity != null || !!it.fillApart || (!!shown && like(shown.line, now.CA) && like(shown.fill, now.FO) && Math.abs(now.CA - now.FO) > 0.011));
    const fo = changed('FO') ? now.FO : both && !apart ? now.CA : null;
    if (fo != null && now.IC && it.fill && !textBox && !(changed('IC') && !was.IC)) { it.fillOpacity = fo; any = true; }
    if (changed('CA') && LINE_FADES.has(it.type) && (it.lineOpacity != null || !now.IC || lineKind || apart)) { // (its line's; a line's /IC only fills its ends)
      if (now.CA < 1 || (now.IC && !lineKind && now.FO < 1)) it.lineOpacity = now.CA; else delete it.lineOpacity;
      any = true;
    }
  }
  if (textBox && changed('FO') && now.C && it.fill) { it.fillOpacity = boxFillOpacity(d); any = true; } // (a text box's own Fill Opacity)
  if (changed('W') && Number.isFinite(now.W) && now.W >= 0) {
    if (now.W === 0 && !isTextBox(it)) it.lineStyle = 'none';
    else {
      it.width = now.W; if (it.lineStyle === 'none') delete it.lineStyle;
      if (now.W > 0 && (lineless(it) || (it.type === 'cloudplus' && it.noBox))) delete it.noBox; // (a border given to it there shows)
    }
    any = true;
  }
  // Its ends changed there (another arrowhead, a Circle filled or emptied): /LE, read as PlanMark's.
  if (changed('LE')) {
    if (textBox && now.LE.length && it.leaders?.length) { it.leaderEnd = now.LE[0]; any = true; }
    else if (OWN_ENDS.has(it.type) && now.LE.length === 2) { it.startEnd = now.LE[0]; it.endEnd = now.LE[1]; any = true; }
  }
  // (what they are filled with: another color, or none)
  if (OWN_ENDS.has(it.type) && (changed('IC') || changed('LE') || (changed('C') && now.IC))) {
    const had = it.endFill;
    takeEndFill(it, d);
    if (it.endFill !== had) any = true;
  }
  if (textBox && it.leaders?.length && !hasArrowParts(it) && (changed('LI') || changed('LE'))) { // (a borderless callout's ends are its arrows')
    const had = it.endFill;
    takeEndFill(it, d);
    if (it.endFill !== had) any = true;
  }
  if (changed('LS') || changed('D')) { // its line style changed there
    const bs = d.lookupMaybe(N('BS'), PDFDict);
    const lt = lineTypeFromBluebeam(d, it.width || 1);
    if (lt) { Object.assign(it, lt); delete it.lineDash; delete it.lineScale; }
    else if (now.D) {
      const D = nums(bs, 'D');
      it.lineStyle = 'dashed';
      delete it.linePattern;
      if (D?.length && D.some((n) => n > 0) && D.every((n) => n >= 0)) it.lineDash = D; else delete it.lineDash;
    } else if (it.lineStyle !== 'none') { it.lineStyle = 'solid'; delete it.linePattern; delete it.lineDash; }
    any = true;
  }
  if (changed('F')) {
    if (now.F & 2) it.hidden = true; else delete it.hidden;
    if (now.F & 128) it.locked = true; else delete it.locked;
    any = true;
  }
  if (isTextBox(it) && ((changed('DA') && now.DA) || changed('DS'))) {
    const fs = +(/([\d.]+)\s+Tf/.exec(now.DA)?.[1] || 0);
    if (fs > 0) it.fontSize = fs;
    // (its font changed there too: Times, Courier, or back to Helvetica)
    const fam = fontFamilyIn(text(d, 'DS'), text(d, 'RC'), now.DA, daBaseFont(d));
    if (fam) it.font = fam; else delete it.font;
    const cols = freeTextColors(d);
    if (cols.text) it.textColor = cols.text;
    if (byRevu(d)) { // (drawn again in Bluebeam: its line height, margin and top, middle or bottom)
      const v = revuLines(d, it.fontSize);
      if (v.lh) it.lh = v.lh;
      if ((v.vAlign || 'top') !== (it.vAlign || 'top') && was.BX) { if (v.vAlign) it.vAlign = v.vAlign; else delete it.vAlign; }
      // (a margin of 0 where it had one isn't an edit: Bluebeam dropped it from files saved before 'BX')
      const pad = textMargin(text(d, 'DS'), text(d, 'RC'), now.W || 0).pad;
      const want = revuMargin({ ...it, width: was.W ?? it.width });
      if (Number.isFinite(pad) && (was.BX || pad - 1 - (now.W || 0) / 2 > 0) && (Math.abs(pad - 1 - (now.W || 0) / 2 - want) > 0.02
        || (was.BX && Math.abs((now.W || 0) - (was.W || 0)) > 0.01))) it.pad = pad; // (a wider border there: the same margin inside it)
    }
    // (the border's color counts only where there is a border)
    if (cols.border && (now.W ?? it.width ?? 0) > 0 && it.lineStyle !== 'none') it.color = cols.border;
    any = true;
  }
  if (isTextBox(it) && 'SH' in was && changed('SH')) { // another shape there, or none
    if (now.SH) it.boxShape = now.SH; else if (BLUEBEAM_SHAPES[it.boxShape]) delete it.boxShape;
    any = true;
  }
  if (isTextBox(it) && changed('Q')) {
    if (now.Q === 1) it.textAlign = 'center'; else if (now.Q === 2) it.textAlign = 'right'; else delete it.textAlign;
    any = true;
  }
  // --- its words ---
  if (changed('T')) {
    let t = plainText(text(d, 'Contents'));
    // (its comment, if it has one, was saved under its text)
    // (a dimension's typed words; one showing its length has no words of its own)
    const own = TEXT_IS_CONTENTS.has(it.type) || (it.type === 'dim' && !!it.text);
    const tail = it.comment && own ? `\n\n${plainText(it.comment)}` : '';
    if (tail && t.endsWith(tail)) t = t.slice(0, -tail.length);
    if (own || it.type === 'cloudplus') {
      if (t !== plainText(it.text) && (t || it.type !== 'dim')) { it.text = t; delete it.rich; any = true; }
    } else if (COMMENT_IS_CONTENTS.has(it.type)) {
      if (t !== plainText(it.comment)) { if (t) it.comment = t; else delete it.comment; any = true; }
    }
  }
  // (words in a color, bold… of their own there: its rich text, where that has the same words)
  // (the color said for all of them only there, on its body: the box's /DS and /DA left as they were)
  if (isTextBox(it) && changed('RC') && !changed('DS') && !changed('DA')) {
    const all = cssColor(/<body[^>]*\sstyle="([^"]*)"/i.exec(text(d, 'RC'))?.[1]);
    if (all && all !== String(it.textColor || it.color || '').toLowerCase()) { it.textColor = all; any = true; }
  }
  if (isTextBox(it) && (changed('RC') || changed('T')) && it.text) {
    const { rich, ...plain } = it;
    const got = withRichRuns(plain, text(d, 'RC'));
    if (got !== plain) for (const k of ['rich', 'bold', 'italic', 'underline', 'textColor']) {
      if (JSON.stringify(got[k]) === JSON.stringify(it[k])) continue;
      if (got[k] === undefined) delete it[k]; else it[k] = got[k];
      any = true;
    }
  }
  const prevSubject = it.subject || ''; // (as saved: an older file's /Label was this)
  if (changed('S')) {
    const s = text(d, 'Subj').trim();
    if (it.subjectAs) { delete it.subjectAs; any = true; } // (renamed there: the subject it came in with is spent)
    if (s && s !== (it.subject || subjectOf(it))) { it.subject = s; any = true; }
  }
  // Its label changed (or cleared) in Bluebeam: measurements only, the only markups that show one.
  // Saved before PlanMark kept labels (no LB): it wrote the subject as /Label then, so a /Label
  // that isn't the subject was changed elsewhere.
  if (it.type === 'dim' && it.text && changed('LF') && now.LF) {
    if (now.LF.size && now.LF.size !== was.LF?.size) { it.lblSize = now.LF.size; any = true; }
    if (now.LF.color && now.LF.color !== was.LF?.color) { it.textColor = now.LF.color; any = true; }
  }
  if (LABEL_TYPES.has(it.type) && !it.cal && !it.alignment) {
    const lb = text(d, 'Label').trim();
    const edited = 'LB' in was ? changed('LB') : !!lb && lb !== prevSubject;
    if (edited && lb !== (it.label || '')) { if (lb) it.label = lb; else delete it.label; any = true; }
    // Its words made larger or smaller, or another color.
    if (changed('LF') && now.LF) {
      if (now.LF.size && now.LF.size !== was.LF?.size) { it.lblSize = now.LF.size; any = true; }
      if (now.LF.color && now.LF.color !== was.LF?.color) { it.textColor = now.LF.color; any = true; }
    }
    if (changed('CP')) { if (now.CP) delete it.hideLabel; else it.hideLabel = true; any = true; } // (Show Caption)
    if (changed('MT')) { // (what its words show: a volume's depth, a circle's circumference)
      if (it.type === 'volume' && (now.MT === 136) !== (it.shows === 'depth')) { if (now.MT === 136) it.shows = 'depth'; else delete it.shows; any = true; }
      if (it.type === 'radius' && it.asDiameter && (now.MT === 130) !== !!it.around) { it.around = now.MT === 130; any = true; }
    }
    if (changed('AS') && it.type === 'polylength') { takePartLengths(it, now.AS); any = true; }
  }
  if (any) {
    const m = isoDate(text(d, 'M'));
    if (m) it.modified = m;
  }
  return any;
}

// The space between a text box's edge and its words, from Bluebeam's /DS (or the rich text's style):
// its margin, and the point Bluebeam leaves inside it, from the inside of its border (half its width in). { pad } or nothing (PlanMark's own then).
// How Bluebeam stands its text up in a box: top, middle or bottom, and its line height (kept so the
// words sit where they do there). Nothing for a text box Bluebeam didn't write.
function revuLines(d, fs) {
  if (!byRevu(d)) return {};
  const ds = text(d, 'DS');
  const v = /text-valign:\s*(middle|bottom)/i.exec(ds)?.[1]?.toLowerCase();
  const lh = parseFloat(/line-height:\s*([\d.]+)\s*pt/i.exec(ds)?.[1]) / fs;
  return { ...(v ? { vAlign: v } : {}), ...(lh > 0.7 && lh < 4 ? { lh: Math.round(lh * 1e4) / 1e4 } : {}) };
}
function textMargin(ds, rc, border = 0) {
  const all = `${ds};${/<body[^>]*\sstyle="([^"]*)"/i.exec(rc)?.[1] || ''}`;
  const m = /(?:^|[;\s])margin:\s*([\d.]+)\s*(pt|px)?/i.exec(all);
  const v = m ? parseFloat(m[1]) : NaN;
  return Number.isFinite(v) && v >= 0 && v < 72 ? { pad: Math.round((v + 1 + border / 2) * 100) / 100 } : {};
}

// The file written out again by pdf-lib, with the repairs made as it's read (pdfrepair.js).
export async function rewritePdf(bytes) {
  // (not a password-protected file: written out as is, its encrypted parts would no longer match)
  const doc = await PDFDocument.load(bytes, { updateMetadata: false });
  return doc.save();
}

// Words in bold, italic or underline, from another app's rich text (/RC): kept when its text is the
// note's text (otherwise the note keeps the whole-box look from textLook).
function withRichRuns(it, rc) {
  if (!rc || typeof DOMParser === 'undefined') return it;
  let body;
  try { body = new DOMParser().parseFromString(rc, 'text/html').body; } catch { return it; }
  if (!body) return it;
  const runs = [];
  const css = (el, prop) => new RegExp(`${prop}\\s*:\\s*([^;]+)`, 'i').exec(el.getAttribute?.('style') || '')?.[1]?.trim().toLowerCase();
  const walk = (el, look) => {
    const n = { ...look };
    const tag = el.nodeName;
    if (tag === 'B' || tag === 'STRONG') n.b = true;
    if (tag === 'I' || tag === 'EM') n.i = true;
    if (tag === 'U') n.u = true;
    const fw = css(el, 'font-weight'); if (fw) n.b = /bold|[6-9]00/.test(fw);
    const fst = css(el, 'font-style'); if (fst) n.i = /italic|oblique/.test(fst);
    const td = css(el, 'text-decoration'); if (td) n.u = /underline/.test(td);
    const font = css(el, 'font'); if (font) { n.b = /\bbold\b/.test(font) || n.b; n.i = /\bitalic\b/.test(font) || n.i; }
    const color = el !== body && cssColor(el.getAttribute?.('style')); if (color) n.c = color; // (the body's is the box's: freeTextColors)
    for (const k of el.childNodes) {
      if (k.nodeType === 3) runs.push({ ...n, t: k.data.replace(/\r\n?/g, '\n') });
      else if (k.nodeName === 'BR') runs.push({ ...n, t: '\n' });
      else if (k.nodeType === 1) {
        if (k.nodeName === 'P' && runs.length && !/\n$/.test(runs[runs.length - 1].t)) runs.push({ ...n, t: '\n' });
        walk(k, n);
      }
    }
  };
  walk(body, { b: !!it.bold, i: !!it.italic, u: !!it.underline });
  const norm = (t) => t.replace(/\r\n?/g, '\n').replace(/\s+$/, '');
  const joined = runs.map((r) => r.t).join('');
  if (norm(joined) !== norm(it.text || '') || !runs.length) return it;
  // Trailing blank lines (an empty last paragraph) go.
  const keep = norm(joined).length;
  let at = 0;
  const cut = [];
  for (const r of runs) { if (at >= keep) break; cut.push({ ...r, t: r.t.slice(0, keep - at) }); at += r.t.length; }
  const out = { ...it };
  setTextRuns(out, cut);
  return out;
}

// Every id the document's markups stand under in a saved PDF: their own, and the names of the parts
// saved as annotations of their own (a Cloud Callout's clouds, a count's further markers, a borderless
// text box's arrows). What a markup brought in from another app mustn't be named (see takeForeign).
export function idsInUse(items) {
  const out = new Set();
  for (const it of items || []) {
    if (!it?.id) continue;
    out.add(it.id);
    if (it.type === 'cloudplus') for (const n of cloudNames(it)) out.add(n);
    if (it.type === 'count') (it.pts || []).forEach((_, i) => { if (i) out.add(`${it.id}-n${i}`); });
    if (it.leaders?.length) it.leaders.forEach((_, i) => out.add(`${it.id}-l${i}`));
    for (const r of it.replies || []) if (r?.id) out.add(r.id); // (a reply is saved as a note named by its id)
  }
  return out;
}

// Takes annotations out of the PDF and returns them as PlanMark markups, with their replies and
// review status (and their pop-up notes removed with them).
// Other apps' markups as PlanMark items, and the PDF without them. With { keep: true } the PDF isn't
// changed (and no new copy is made): the items come back at once, from the copy already read.
// { exact: true }: only the annotations named are taken out, each as it converts by itself, and nothing
// is brought along with them (takeQueued: what a click already made PlanMark's, and no more).
export async function takeForeign(bytes, refs, { keep = false, looks = null, taken = null, exact = false } = {}) {
  const doc = await readDoc(bytes);
  const want = new Set(refs);
  const items = [];
  const from = []; // [ref, ids of the items made from it]
  const layerOn = layerReader(doc);
  const bbCols = bluebeamColumns(doc); // (their Bluebeam column values come along)
  const cols = bbCols.length ? fileColumns(doc).columns : [];
  // A markup keeps the other app's own id (/NM) as its id, so it's saved back under it: Bluebeam (and
  // Studio sessions) know a markup by its /NM, and a new one would look like a markup taken away and
  // another added. Only a plain one (letters and digits, as Bluebeam's are), not used in the document
  // or by another markup here, is kept; otherwise a new id.
  // A Cloud+'s text and clouds come in together, whichever of them was picked and wherever each is in
  // the page's list (or none of them, when a part of it can't come in: see cloudPlusBlocked). Settled
  // first, before any name is given out: what comes in and what stays is known from here on.
  if (!exact) for (const page of doc.getPages()) {
    const annots = page.node.lookupMaybe(ANNOTS, PDFArray);
    if (!annots) continue;
    const clouds = [];
    for (let i = 0; i < annots.size(); i++) {
      const d = annots.lookupMaybe(i, PDFDict);
      if (!d || d.has(PM) || d.has(PMREPLY) || String(d.get(N('IT')) || '') !== '/PolygonCloud' || !isPlusText(d.lookupMaybe(N('IRT'), PDFDict))) continue;
      clouds.push([String(annots.get(i)), String(d.get(N('IRT')) || '')]);
    }
    const texts = new Set(clouds.filter(([ref, to]) => want.has(ref) || want.has(to)).map(([, to]) => to));
    for (const [ref, to] of clouds) if (texts.has(to)) { want.add(ref); want.add(to); }
    for (const ref of cloudPlusBlocked(annots)) want.delete(ref);
  }
  // Not free: the ids the caller names (the document's markups, their parts and replies: idsInUse), every
  // name an annotation in the PDF has (one that doesn't convert, or is turned down afterwards, stays in
  // the PDF under its name), and every id given out here (new ones too). An annotation keeps its own
  // name only when no other annotation has it.
  const used = new Set(taken || []);
  const named = new Map(); // name -> how many annotations in the PDF have it
  for (const page of doc.getPages()) {
    const annots = page.node.lookupMaybe(ANNOTS, PDFArray);
    for (let i = 0; i < (annots?.size() || 0); i++) {
      const nm = text(annots.lookupMaybe(i, PDFDict), 'NM');
      if (nm) named.set(nm, (named.get(nm) || 0) + 1);
    }
  }
  const fresh = () => { let id = uid(); while (used.has(id) || named.has(id)) id = uid(); used.add(id); return id; };
  const ownId = (d) => {
    const nm = text(d, 'NM');
    if (!/^[A-Za-z0-9]{4,40}$/.test(nm) || used.has(nm) || named.get(nm) !== 1) return fresh();
    used.add(nm);
    return nm;
  };
  doc.getPages().forEach((page, pi) => {
    const annots = page.node.lookupMaybe(ANNOTS, PDFArray);
    if (!annots) return;
    const drop = new Set();
    const roots = groupRoots(annots);
    const madeAt = new Map(); // ref -> { d, made } (for Bluebeam's Cloud+, put back together below)
    for (let i = 0; i < annots.size(); i++) {
      const ref = String(annots.get(i));
      if (!want.has(ref)) continue;
      const d = annots.lookupMaybe(i, PDFDict);
      const g = roots.get(ref);
      const got = bbCols.length ? columnValuesOf(d, bbCols, cols) : null;
      const vals = got?.vals;
      const made = itemsFromAnnot(d, pi, page.getRotation().angle).map((it, k) => ({ id: k ? fresh() : ownId(d), ...it, ...(g ? { group: groupKey(pi, g), ...groupNameOf(annots, g) } : {}), ...(vals && Object.keys(vals).length ? { cols: { ...vals } } : {}), ...(got?.pay ? { payItem: got.pay } : {}) }));
      if (!made.length) continue;
      const on = layerOn(d, annots.get(i));
      for (const m of made) putLayer(m, on, keep ? null : doc, page.node);
      for (const m of made) rememberLook(m, d, looks); // (in a font not installed here: its own drawing kept while unchanged)
      from.push([ref, made.map((m) => m.id)]);
      drop.add(ref);
      const popup = d.get(N('Popup'));
      if (popup) drop.add(String(popup));
      // Replies and status changes made in Acrobat / Bluebeam (Text annotations pointing here with /IRT).
      // (replies to its replies, and Bluebeam's status notes answering the last one, too)
      const states = [];
      for (let j = 0; j < annots.size(); j++) {
        const r = annots.lookupMaybe(j, PDFDict);
        if (!isReplyNote(r) || replyRoot(doc.context, r) !== ref) continue;
        drop.add(String(annots.get(j)));
        const entry = noteEntry(r);
        if (isStateNote(r)) states.push({ r, entry }); else if (text(r, 'Contents')) (made[0].replies ||= []).push({ id: fresh(), ...entry, text: text(r, 'Contents') });
      }
      for (const { r, entry } of states.sort(byNoteDate)) takeState(made[0], r, entry);
      settleStatus(made[0]);
      made[0].replies?.sort((x, y) => String(x.date).localeCompare(String(y.date)));
      items.push(...made);
      madeAt.set(ref, { d, made, on: on ? layerSays(doc.context, on.v) : '' });
    }
    cloudPlusFromBluebeam(madeAt, items, from);
    if (!keep) for (let i = annots.size() - 1; i >= 0; i--) if (drop.has(String(annots.get(i)))) annots.remove(i);
  });
  if (keep) return { bytes, items, from, assets: await keptAssets(looks) };
  // The shared copy has just been changed, so it now stands for the new bytes (and nothing reads
  // the old ones any more: the caller replaces them).
  const out = await doc.save({ objectsPerTick: 2000 });
  rememberDoc(out, doc);
  return { bytes: out, items, from, assets: await keptAssets(looks) };
}

// A Cloud+ drawn in Bluebeam (its text, a FreeText callout marked /ITEx /PolyText, and its clouds,
// Polygons /IT /PolygonCloud pointing at the text with /IRT, /RT /Group) as one PlanMark Cloud Callout:
// the note's box, text and look, the clouds' points, outline and fill, a leader to each cloud.
// Both parts must be among the markups brought in. madeAt: ref -> { d, made }.
function cloudPlusFromBluebeam(madeAt, items, from) {
  for (const [ref, { d, made }] of madeAt) {
    const note = made[0];
    if (made.length !== 1 || note?.type !== 'callout' || String(d.get(N('ITEx')) || '') !== '/PolyText') continue;
    const parts = [...madeAt].filter(([, o]) => String(o.d.get(N('IT')) || '') === '/PolygonCloud' && String(o.d.get(N('IRT')) || '') === ref
      && o.made.length === 1 && ['cloud', 'polygon'].includes(o.made[0].type) && o.made[0].pts?.length > 2);
    if (!parts.length) continue;
    // (one markup has one layer: with a part on another one, they stay a group of markups, each on its own)
    if (parts.some(([, o]) => o.on !== madeAt.get(ref).on)) continue;
    const c0 = parts[0][1].made[0];
    // (the note's leader to the first cloud: its bend, when Bluebeam's /CL has one)
    const cl = calloutPts(d).flat();
    const knee = cl?.length >= 6 ? [cl[2], cl[3]] : null;
    const { leaders: _l, ...rest } = note;
    const plus = {
      ...rest, type: 'cloudplus', pts: c0.pts, clouds: parts.slice(1).map(([, o]) => o.made[0].pts),
      color: c0.color || note.color, width: c0.width || note.width || 1,
      ...(c0.cloudSize ? { cloudSize: c0.cloudSize } : {}),
      ...(c0.fill ? { cloudFill: c0.fill, cloudFillOpacity: c0.fillOpacity ?? 1, ...(c0.fillApart ? { fillApart: true } : {}) } : {}),
      ...(c0.fill && c0.fillPattern ? { cloudFillPattern: c0.fillPattern, ...(c0.hatchSpec ? { cloudHatchSpec: c0.hatchSpec } : {}) } : {}),
      ...(knee ? { knees: [knee] } : {}),
      ...(c0.lineStyle && c0.lineStyle !== 'solid' ? { lineStyle: c0.lineStyle } : {}),
      // (Bluebeam's own Cloud+ note has no border, /BS /W 0: it comes in with Box border off, so no
      // empty box is drawn at its leader's end; its /BS still carries the leader's width when saved)
      ...(d.lookupMaybe(N('BS'), PDFDict)?.lookup(N('W'))?.asNumber?.() === 0 ? { noBox: true } : {}),
    };
    // (any further leaders of the note's own, past those to its clouds: Bluebeam's /BsiCLAux lists those first)
    if ((note.leaders || []).length > parts.length) plus.leaders = note.leaders.slice(parts.length); // (after one to each cloud)
    // (each leader ends where Bluebeam has it, until the note or a cloud is moved or changed)
    const lines = auxLeaders(d);
    const tips = (lines.length ? lines : [calloutPts(d)]).slice(0, parts.length).map((l) => l[0]);
    if (tips.length === parts.length && tips.every((t) => t?.length === 2)) plus.cloudTips = { tips: tips.map((t) => [t[0] - plus.pts[0][0], t[1] - plus.pts[0][1]]), at: cloudTipsAt(plus) };
    delete plus.group; // (the group was just the Cloud+ itself)
    plus.cloudNms = { of: plus.id, list: parts.map(([, o]) => o.made[0].id) }; // (the clouds' own /NM, saved back: see cloudNames)
    const cloudIds = new Set(parts.map(([, o]) => o.made[0].id));
    for (let i = items.length - 1; i >= 0; i--) {
      if (items[i] === note) items[i] = plus;
      else if (cloudIds.has(items[i].id)) items.splice(i, 1);
    }
    for (const f of from) if (f[0] === ref || parts.some(([r]) => r === f[0])) f[1] = [plus.id];
    made[0] = plus;
    for (const [, o] of parts) o.made = [];
  }
}

// Changes an annotation that stays as the other app made it: { move: [dx, dy] }, { contents }, or { remove }.
// Draws an annotation's look (/AP /N, the current state for ones with several) into the page.
const wrappedPages = new WeakSet(); // pages whose content is already isolated (this load)
// oc: a layer (an OCG or OCMD) to draw it on, as marked content in the page (/OC /name BDC … EMC),
// so the appearance stream itself is left alone (another annotation may share it). Returns true
// if it was drawn.
function drawAnnotIntoPage(doc, page, d, { oc = null } = {}) {
  const ctx = doc.context;
  if ((d.lookup(N('F'))?.asNumber?.() || 0) & 2) return false; // hidden
  let n = d.lookupMaybe(N('AP'), PDFDict)?.get(N('N'));
  if (n && !(ctx.lookup(n) instanceof PDFStream)) {
    const as = d.lookup(N('AS'));
    n = as instanceof PDFName ? ctx.lookup(n).get(as) : null;
  }
  const st = n && ctx.lookup(n);
  if (!(st instanceof PDFStream)) return false;
  const ref = n instanceof PDFRef ? n : ctx.register(st);
  // (numbers only: a damaged box or matrix is left out rather than stop the flatten)
  const num = (a, dflt, len) => {
    const v = a?.asArray?.().map((x) => ctx.lookup(x)?.asNumber?.());
    return v && v.length >= len && v.slice(0, len).every(Number.isFinite) ? v.slice(0, len) : dflt;
  };
  const bb = num(st.dict.lookup(N('BBox')), [0, 0, 1, 1], 4);
  const m = num(st.dict.lookup(N('Matrix')), [1, 0, 0, 1, 0, 0], 6);
  const r = num(d.lookup(N('Rect')), null, 4);
  if (!r) return false;
  // The box (BBox through the form's Matrix) is fitted to the Rect, as viewers draw annotations.
  const pts = [[bb[0], bb[1]], [bb[2], bb[1]], [bb[2], bb[3]], [bb[0], bb[3]]].map(([x, y]) => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]]);
  const x0 = Math.min(...pts.map((p) => p[0]));
  const y0 = Math.min(...pts.map((p) => p[1]));
  const sx = (Math.abs(r[2] - r[0]) || 1) / ((Math.max(...pts.map((p) => p[0])) - x0) || 1);
  const sy = (Math.abs(r[3] - r[1]) || 1) / ((Math.max(...pts.map((p) => p[1])) - y0) || 1);
  const name = page.node.newXObject('PMFlat', ref);
  // The page's own content isolated first (once), so graphics state it leaves set can't move this.
  if (!wrappedPages.has(page.node)) {
    page.node.wrapContentStreams(ctx.register(ctx.contentStream([pushGraphicsState()])), ctx.register(ctx.contentStream([popGraphicsState()])));
    wrappedPages.add(page.node);
  }
  const ops = [pushGraphicsState(), concatTransformationMatrix(sx, 0, 0, sy, Math.min(r[0], r[2]) - x0 * sx, Math.min(r[1], r[3]) - y0 * sy), drawObject(name), popGraphicsState()];
  if (oc) {
    const res = page.node.normalizedEntries().Resources;
    let props = res.lookupMaybe(N('Properties'), PDFDict);
    if (!props) { props = ctx.obj({}); res.set(N('Properties'), props); }
    let k = 1;
    while (props.has(N(`PMoc${k}`))) k++;
    props.set(N(`PMoc${k}`), oc);
    ops.unshift(PDFOperator.of(PDFOperatorNames.BeginMarkedContentSequence, [N('OC'), N(`PMoc${k}`)]));
    ops.push(PDFOperator.of(PDFOperatorNames.EndMarkedContent));
  }
  page.pushOperators(...ops);
  return true;
}

// An annotation that has no appearance of its own (a viewer draws it from its data: a highlight's
// /QuadPoints and /C, a box's /Rect…): an appearance made from that data, as most viewers draw
// them, so it can be printed. null for kinds that aren't drawn this way.
function madeAppearance(doc, d, helv = null, lost = null) {
  const ctx = doc.context;
  const nums = (k) => { const a = d.lookupMaybe(N(k), PDFArray); return a ? a.asArray().map((x) => ctx.lookup(x)?.asNumber?.()).filter(Number.isFinite) : null; };
  const sub = subtypeOf(d);
  const c = nums('C');
  const col = (a) => (a?.length === 1 ? [a[0], a[0], a[0]] : a?.length === 4 ? [0, 1, 2].map((i) => (1 - a[i]) * (1 - a[3])) : a?.length === 3 ? a : null);
  const stroke = col(c) || (/Highlight/.test(sub) ? [1, 1, 0] : [0, 0, 0]);
  const fillC = col(nums('IC'));
  const bs = d.lookupMaybe(N('BS'), PDFDict);
  const w = bs?.lookup(N('W'))?.asNumber?.() ?? nums('Border')?.[2] ?? 1;
  const f = (v) => +v.toFixed(3);
  const rg = (a, op) => `${a.map(f).join(' ')} ${op}`;
  const ops = [];
  const quads = () => { const q = nums('QuadPoints') || []; const out = []; for (let i = 0; i + 7 < q.length; i += 8) out.push([[q[i], q[i + 1]], [q[i + 2], q[i + 3]], [q[i + 4], q[i + 5]], [q[i + 6], q[i + 7]]]); return out; };
  const path = (pts, close) => pts.map(([x, y], i) => `${f(x)} ${f(y)} ${i ? 'l' : 'm'}`).join(' ') + (close ? ' h' : '');
  let gs = null;
  let font = null;
  let reach = 0; // how far line endings reach past the points
  const ca = d.lookup(N('CA'))?.asNumber?.();
  // A line ending (/LE) at `tip`, the line coming from `from`.
  const lineEnd = (tip, from, le) => {
    const L = Math.hypot(tip[0] - from[0], tip[1] - from[1]);
    if (!le || le === 'None' || !L) return;
    const sz = Math.max(4.5, w * 4.5);
    reach = Math.max(reach, sz);
    const u = [(tip[0] - from[0]) / L, (tip[1] - from[1]) / L];
    const nrm = [-u[1], u[0]];
    const at = (a, b) => [tip[0] + u[0] * a + nrm[0] * b, tip[1] + u[1] * a + nrm[1] * b];
    const closed = (pts) => `${path(pts, true)} ${fillC ? 'B' : 'S'}`;
    switch (le) {
      case 'OpenArrow': ops.push(`${path([at(-sz, sz / 2), tip, at(-sz, -sz / 2)])} S`); break;
      case 'ClosedArrow': ops.push(closed([at(-sz, sz / 2), tip, at(-sz, -sz / 2)])); break;
      case 'ROpenArrow': ops.push(`${path([at(0, sz / 2), at(sz, 0), at(0, -sz / 2)])} S`); break;
      case 'RClosedArrow': ops.push(closed([at(0, sz / 2), at(sz, 0), at(0, -sz / 2)])); break;
      case 'Butt': ops.push(`${path([at(0, sz / 2), at(0, -sz / 2)])} S`); break;
      case 'Slash': ops.push(`${path([at(-sz / 4, -sz / 2), at(sz / 4, sz / 2)])} S`); break;
      case 'Square': ops.push(closed([at(-sz / 2, -sz / 2), at(sz / 2, -sz / 2), at(sz / 2, sz / 2), at(-sz / 2, sz / 2)])); break;
      case 'Diamond': ops.push(closed([at(-sz / 2, 0), at(0, -sz / 2), at(sz / 2, 0), at(0, sz / 2)])); break;
      case 'Circle': {
        const r0 = sz / 2; const k = 0.5523 * r0; const [cx, cy] = tip;
        ops.push(`${f(cx + r0)} ${f(cy)} m ${f(cx + r0)} ${f(cy + k)} ${f(cx + k)} ${f(cy + r0)} ${f(cx)} ${f(cy + r0)} c ${f(cx - k)} ${f(cy + r0)} ${f(cx - r0)} ${f(cy + k)} ${f(cx - r0)} ${f(cy)} c ${f(cx - r0)} ${f(cy - k)} ${f(cx - k)} ${f(cy - r0)} ${f(cx)} ${f(cy - r0)} c ${f(cx + k)} ${f(cy - r0)} ${f(cx + r0)} ${f(cy - k)} ${f(cx + r0)} ${f(cy)} c h ${fillC ? 'B' : 'S'}`);
        break;
      }
      default: break;
    }
  };
  const leNames = () => namesIn(d, 'LE', 'None') || [];
  if (sub === 'Highlight') {
    gs = { BM: 'Multiply', ca: ca ?? 1 };
    ops.push(rg(stroke, 'rg'), ...quads().map(([p1, p2, p3, p4]) => `${path([p1, p2, p4, p3], true)} f`));
  } else if (sub === 'Underline' || sub === 'StrikeOut' || sub === 'Squiggly') {
    ops.push(rg(stroke, 'RG'));
    for (const [p1, p2, p3, p4] of quads()) {
      const h = Math.hypot(p1[0] - p3[0], p1[1] - p3[1]);
      ops.push(`${f(Math.max(0.5, h / 14))} w`);
      const t = sub === 'StrikeOut' ? 0.5 : 0.08; // from the bottom edge up
      const a = [p3[0] + (p1[0] - p3[0]) * t, p3[1] + (p1[1] - p3[1]) * t];
      const b = [p4[0] + (p2[0] - p4[0]) * t, p4[1] + (p2[1] - p4[1]) * t];
      ops.push(`${path([a, b])} S`);
    }
  } else if (['Square', 'Circle', 'Line', 'PolyLine', 'Polygon', 'Ink'].includes(sub)) {
    if (ca !== undefined && ca < 1) gs = { ca, CA: ca };
    ops.push(`${f(w)} w`, rg(stroke, 'RG'), ...(fillC ? [rg(fillC, 'rg')] : []));
    const paint = (closed) => (w > 0 ? (closed && fillC ? 'B' : 'S') : closed && fillC ? 'f' : 'n');
    const r = nums('Rect');
    if ((sub === 'Square' || sub === 'Circle') && r?.length === 4) {
      const i = w / 2;
      const [x0, y0, x1, y1] = [Math.min(r[0], r[2]) + i, Math.min(r[1], r[3]) + i, Math.max(r[0], r[2]) - i, Math.max(r[1], r[3]) - i];
      if (sub === 'Square') ops.push(`${f(x0)} ${f(y0)} ${f(x1 - x0)} ${f(y1 - y0)} re ${paint(true)}`);
      else {
        const cx = (x0 + x1) / 2; const cy = (y0 + y1) / 2; const rx = (x1 - x0) / 2; const ry = (y1 - y0) / 2; const k = 0.5523;
        ops.push(`${f(cx + rx)} ${f(cy)} m ${f(cx + rx)} ${f(cy + k * ry)} ${f(cx + k * rx)} ${f(cy + ry)} ${f(cx)} ${f(cy + ry)} c ${f(cx - k * rx)} ${f(cy + ry)} ${f(cx - rx)} ${f(cy + k * ry)} ${f(cx - rx)} ${f(cy)} c ${f(cx - rx)} ${f(cy - k * ry)} ${f(cx - k * rx)} ${f(cy - ry)} ${f(cx)} ${f(cy - ry)} c ${f(cx + k * rx)} ${f(cy - ry)} ${f(cx + rx)} ${f(cy - k * ry)} ${f(cx + rx)} ${f(cy)} c h ${paint(true)}`);
      }
    } else if (sub === 'Line') {
      const l = nums('L');
      if (l?.length === 4) {
        ops.push(`${path([[l[0], l[1]], [l[2], l[3]]])} S`);
        const [le0, le1] = leNames();
        lineEnd([l[0], l[1]], [l[2], l[3]], le0);
        lineEnd([l[2], l[3]], [l[0], l[1]], le1);
      }
    } else if (sub === 'PolyLine' || sub === 'Polygon') {
      const v = nums('Vertices') || [];
      const pts = []; for (let i = 0; i + 1 < v.length; i += 2) pts.push([v[i], v[i + 1]]);
      if (pts.length > 1) {
        ops.push(`${path(pts, sub === 'Polygon')} ${paint(sub === 'Polygon')}`);
        if (sub === 'PolyLine') {
          const [le0, le1] = leNames();
          lineEnd(pts[0], pts[1], le0);
          lineEnd(pts.at(-1), pts.at(-2), le1);
        }
      }
    } else {
      const ink = d.lookupMaybe(N('InkList'), PDFArray);
      for (let j = 0; j < (ink?.size() || 0); j++) {
        const v = ink.lookupMaybe(j, PDFArray)?.asArray().map((x) => ctx.lookup(x)?.asNumber?.()).filter(Number.isFinite) || [];
        const pts = []; for (let i = 0; i + 1 < v.length; i += 2) pts.push([v[i], v[i + 1]]);
        if (pts.length > 1) ops.push(`1 J 1 j ${path(pts)} S`);
      }
    }
  } else if (sub === 'Text') {
    // A note: its icon (a speech bubble in its color) at the top-left of its box, as viewers show it.
    const r = nums('Rect');
    if (r?.length !== 4) return null;
    const x = Math.min(r[0], r[2]); const top = Math.max(r[1], r[3]);
    const bub = [[x + 1, top - 1], [x + 19, top - 1], [x + 19, top - 14], [x + 9, top - 14], [x + 4, top - 19], [x + 5, top - 14], [x + 1, top - 14]];
    ops.push('0.75 w 0 0 0 RG', rg(col(c) || [1, 0.85, 0.2], 'rg'), `${path(bub, true)} B`);
    for (const k of [4.5, 7.5, 10.5]) ops.push(`${path([[x + 4, top - k], [x + 16, top - k]])} S`);
    d.set(N('Rect'), ctx.obj([x, top - 20, x + 20, top])); // the icon's own size
  } else if (sub === 'FreeText' && helv) {
    // A text box: its words (/Contents, else the rich text's plain words) in the size and color
    // its /DA asks for, wrapped to its box (inside /RD), with its border and callout leader.
    const r = nums('Rect');
    if (r?.length !== 4) return null;
    const da = String(decode(d.lookup(N('DA'))) || '');
    const size = +(/([\d.]+)\s+Tf/.exec(da)?.[1]) || 12;
    // (the text's color, and the border's: from /DS and /DA as Bluebeam keeps them, see freeTextColors)
    const cols = freeTextColors(d);
    const tc = cols.text ? rgb(cols.text) : [0, 0, 0];
    const bc = cols.border ? rgb(cols.border) : tc;
    let words = text(d, 'Contents');
    if (!words) words = String(decode(d.lookup(N('RC'))) || '').replace(/<br\s*\/?>|<\/p>/gi, '\n').replace(/<[^>]*>/g, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&').trim();
    const rd = nums('RD') || [0, 0, 0, 0];
    const bx = [Math.min(r[0], r[2]) + (rd[0] || 0), Math.min(r[1], r[3]) + (rd[3] || 0), Math.max(r[0], r[2]) - (rd[2] || 0), Math.max(r[1], r[3]) - (rd[1] || 0)];
    const bw = bs || d.has(N('Border')) ? w : 1;
    const fillBg = col(c);
    if (fillBg) ops.push(rg(fillBg, 'rg'), `${f(bx[0])} ${f(bx[1])} ${f(bx[2] - bx[0])} ${f(bx[3] - bx[1])} re f`);
    if (bw > 0) ops.push(`${f(bw)} w`, rg(bc, 'RG'), `${f(bx[0] + bw / 2)} ${f(bx[1] + bw / 2)} ${f(bx[2] - bx[0] - bw)} ${f(bx[3] - bx[1] - bw)} re S`);
    const cl = nums('CL');
    if (cl?.length >= 4) {
      const pts = []; for (let i = 0; i + 1 < cl.length; i += 2) pts.push([cl[i], cl[i + 1]]);
      ops.push(`${f(Math.max(bw, 0.5))} w`, rg(bc, 'RG'), `${path(pts)} S`);
      lineEnd(pts[0], pts[1], namesIn(d, 'LE', 'None')?.[0] ?? null);
    }
    if (words) {
      const room = Math.max(1, bx[2] - bx[0] - 2 * (bw + 2));
      const width = (t) => { try { return helv.widthOfTextAtSize(t, size); } catch { return textWidth(t, size); } };
      const lines = [];
      const plain = sanitizeText(words);
      if (plain.split('?').length !== words.replace(/\r/g, '').split('?').length) lost?.(); // letters the print font lacks
      for (const para of plain.split('\n')) {
        let line = '';
        for (const word of para.split(/ +/)) {
          const tryLine = line ? `${line} ${word}` : word;
          if (line && width(tryLine) > room) { lines.push(line); line = word; } else line = tryLine;
        }
        lines.push(line);
      }
      const q = d.lookup(N('Q'))?.asNumber?.() || 0;
      ops.push('BT', `/Helv ${f(size)} Tf`, rg(tc, 'rg'));
      let y = bx[3] - bw - 2 - size * 0.9;
      for (const ln of lines) {
        if (y < bx[1] - size) break;
        const lw = width(ln);
        const x = q === 1 ? (bx[0] + bx[2] - lw) / 2 : q === 2 ? bx[2] - bw - 2 - lw : bx[0] + bw + 2;
        let enc;
        try { enc = helv.encodeText(ln).toString(); } catch { enc = helv.encodeText(ln.replace(/[^\x20-\x7e]/g, '?')).toString(); }
        ops.push(`1 0 0 1 ${f(x)} ${f(y)} Tm ${enc} Tj`);
        y -= size * 1.15;
      }
      ops.push('ET');
    }
    font = helv;
  } else return null;
  if (ops.length < 2) return null;
  const r = nums('Rect');
  if (r?.length !== 4) return null;
  const pad = Math.max(2, w * 2, reach + w);
  const bbox = [Math.min(r[0], r[2]) - pad, Math.min(r[1], r[3]) - pad, Math.max(r[0], r[2]) + pad, Math.max(r[1], r[3]) + pad];
  // The rect grows with it so the appearance (in page coordinates) lands where it was drawn.
  d.set(N('Rect'), ctx.obj(bbox));
  return ctx.register(ctx.flateStream(new TextEncoder().encode((gs ? '/PMgs gs ' : '') + ops.join('\n')), {
    Type: 'XObject', Subtype: 'Form', BBox: bbox,
    Resources: { ...(gs ? { ExtGState: { PMgs: { Type: 'ExtGState', ...gs } } } : {}), ...(font ? { Font: { Helv: font.ref } } : {}) },
  }));
}

// Each page's resources cut down to what its own content names (/Im3 Do, /F1 Tf, /GS2 gs…), as a
// copy for that page, and none left on the page tree to inherit: pages that shared one resource
// list (two scans in one /XObject dictionary) then carry only their own, so dropUnreachable can
// leave out what only a page that's gone used.
const RES_KINDS = new Set(['XObject', 'Font', 'ExtGState', 'ColorSpace', 'Pattern', 'Shading', 'Properties']);
const nameText = (n) => String(n).replace(/^\//, '').replace(/#([0-9a-fA-F]{2})/g, (_, h) => String.fromCharCode(parseInt(h, 16)));
// What a content stream uses from its resources, by kind ({ XObject: Set['Im1'], Font: Set['F1'] …}),
// read as PDF does: the name each operator takes (/Im1 Do, /F1 12 Tf, /GS1 gs, /CS0 cs, /P1 scn,
// /Sh1 sh, /MC0 BDC), so a name in a comment or a string, or a font and a picture both called /R1,
// count only for what's really drawn. Inline pictures' data is skipped by its size (or the end mark
// of a text filter); if that can't be worked out for sure, it throws, and the caller leaves the
// resources as they are rather than risk losing part of the drawing.
const PDF_WS = new Set(['\0', '\t', '\n', '\f', '\r', ' ']);
const PDF_DELIM = new Set(['(', ')', '<', '>', '[', ']', '{', '}', '/', '%']);
export function contentUses(src) {
  const uses = {};
  const add = (kind, nm) => (uses[kind] ||= new Set()).add(nm);
  const L = src.length;
  const ws = (c) => PDF_WS.has(c);
  const regular = (c) => c !== undefined && !PDF_WS.has(c) && !PDF_DELIM.has(c);
  let ops = []; // the operands since the last operator ({ n: name } or other values)
  let inDict = null; // the inline picture's dictionary entries, between BI and ID
  const skipString = (i) => { // from '(' to after its closing ')'
    let depth = 0;
    for (; i < L; i++) {
      const d = src[i];
      if (d === '\\') { i++; continue; }
      if (d === '(') depth++;
      else if (d === ')' && --depth === 0) return i + 1;
    }
    throw new Error('Unclosed string in content');
  };
  // Where an inline picture's data ends (the index after it), from its dictionary.
  const imageEnd = (start, d) => {
    const get = (...keys) => { for (const k of keys) if (d.has(k)) return d.get(k); return undefined; };
    let f = get('F', 'Filter');
    if (Array.isArray(f)) f = f[0];
    if (f !== undefined) {
      const end = { AHx: '>', ASCIIHexDecode: '>', A85: '~>', ASCII85Decode: '~>' }[f];
      if (!end) throw new Error('Inline picture with a filter whose length is unknown');
      const e = src.indexOf(end, start);
      if (e < 0) throw new Error('Inline picture without its end');
      return e + end.length;
    }
    const w = +get('W', 'Width'), h = +get('H', 'Height');
    const mask = get('IM', 'ImageMask') === 'true';
    const bpc = mask ? 1 : +get('BPC', 'BitsPerComponent');
    let cs = get('CS', 'ColorSpace');
    if (Array.isArray(cs)) cs = cs[0];
    const comps = mask ? 1 : { G: 1, DeviceGray: 1, RGB: 3, DeviceRGB: 3, CMYK: 4, DeviceCMYK: 4, I: 1, Indexed: 1 }[cs];
    if (!(w > 0 && h > 0 && bpc > 0 && comps)) throw new Error('Inline picture whose size is unknown');
    return start + Math.ceil((w * comps * bpc) / 8) * h;
  };
  const operator = (op) => {
    const names = ops.filter((o) => o?.n !== undefined).map((o) => o.n);
    const last = names[names.length - 1];
    if (op === 'Do' && last) add('XObject', last);
    else if (op === 'Tf' && ops[0]?.n) add('Font', ops[0].n);
    else if (op === 'gs' && last) add('ExtGState', last);
    else if ((op === 'cs' || op === 'CS') && last) add('ColorSpace', last);
    else if ((op === 'scn' || op === 'SCN') && last) add('Pattern', last);
    else if (op === 'sh' && last) add('Shading', last);
    else if (op === 'BDC' || op === 'DP') for (const n of names.slice(1)) add('Properties', n);
    ops = [];
  };
  for (let i = 0; i < L;) {
    const c = src[i];
    if (ws(c)) { i++; continue; }
    if (c === '%') { while (i < L && src[i] !== '\n' && src[i] !== '\r') i++; continue; }
    if (c === '(') { i = skipString(i); ops.push({}); continue; }
    if (c === '<' && src[i + 1] === '<') { i += 2; continue; } // a dictionary (in BDC): its names go in as operands
    if (c === '>' && src[i + 1] === '>') { i += 2; continue; }
    if (c === '<') { const e = src.indexOf('>', i); if (e < 0) throw new Error('Unclosed hex string'); i = e + 1; ops.push({}); continue; }
    if (c === '[' || c === ']' || c === '{' || c === '}') { ops.push(c); i++; continue; }
    if (c === '/') {
      let j = i + 1;
      while (regular(src[j])) j++;
      ops.push({ n: nameText(src.slice(i + 1, j)) });
      i = j;
      continue;
    }
    if (c === ')' || c === '>') throw new Error('Unbalanced content');
    let j = i;
    while (regular(src[j])) j++;
    const tok = src.slice(i, j);
    i = j;
    if (/^[+-]?(\d+\.?\d*|\.\d+)$/.test(tok) || tok === 'true' || tok === 'false' || tok === 'null') { ops.push(tok); continue; }
    if (tok === 'BI') { ops = []; continue; }
    if (tok === 'ID') { // the inline picture's dictionary is the operands since BI
      const d = new Map();
      for (let k = 0; k < ops.length; k++) {
        const key = ops[k]?.n;
        if (key === undefined) continue;
        let v = ops[k + 1];
        if (v === '[') { const arr = []; for (k += 2; k < ops.length && ops[k] !== ']'; k++) arr.push(ops[k]?.n ?? ops[k]); v = arr; }
        else { k++; v = v?.n ?? v; }
        d.set(key, v);
      }
      // Its color space may be one of the page's (by name).
      const cs = d.get('CS') ?? d.get('ColorSpace');
      for (const n of Array.isArray(cs) ? cs : [cs]) if (typeof n === 'string' && !/^(G|RGB|CMYK|I|Indexed|Device(Gray|RGB|CMYK))$/.test(n) && isNaN(+n)) add('ColorSpace', n);
      ops = [];
      if (!ws(src[i])) throw new Error('Inline picture without a space after ID');
      i = imageEnd(i + 1, d);
      while (ws(src[i])) i++;
      if (src.slice(i, i + 2) !== 'EI' || regular(src[i + 2])) throw new Error('Inline picture not ended where its size says');
      i += 2;
      continue;
    }
    operator(tok);
  }
  return uses;
}

const byteText = (u8) => { let t = ''; for (let i = 0; i < u8.length; i += 0x8000) t += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000)); return t; };
// Returns how many pages (or forms…) couldn't be cut down for sure and kept all their resources:
// a copy of some pages may then still hold other pages' content (not shown, but in the file).
export function pruneResources(doc) {
  let unsure = 0;
  const ctx = doc.context;
  const bytesOf = (st) => {
    if (st instanceof PDFRawStream) return decodePDFRawStream(st).decode();
    return st?.getUnencodedContents?.() ?? st?.getContents?.() ?? new Uint8Array();
  };
  const namesIn = (streams) => { // throws if a stream can't be read
    let src = '';
    for (const st of streams) src += byteText(bytesOf(st)) + '\n'; // one character per byte (TextDecoder's latin1 is really Windows-1252)
    return contentUses(src);
  };
  const isForm = (o) => o instanceof PDFStream && String(o.dict.get(N('Subtype'))) === '/Form';
  const done = new Set(); // dictionaries already given their own resources (shared ones, loops)
  const formNames = new Map(); // a form's dictionary → what its content uses (read once; null if unsure)
  const namesOfForm = (f) => {
    if (!formNames.has(f.dict)) { let n = null; try { n = namesIn([f]); } catch { /* unreadable */ } formNames.set(f.dict, n); }
    const n = formNames.get(f.dict);
    if (!n) throw new Error('A form that can\'t be read'); // so the resources it shares are left as they are
    return n;
  };
  const has = (used, kind, nm) => !!used[kind]?.has(nm);
  // A copy of res with only what `used` names (and the default color spaces, which the plain
  // color operators use without naming them); then the same for what's kept that has resources
  // of its own (forms, tiling patterns, soft masks, Type 3 fonts).
  const cut = (res, used) => {
    const own = ctx.obj({});
    if (!(res instanceof PDFDict)) return own;
    // A form with no resources of its own uses these: what it names counts as named here.
    // (Counted for every page that uses it, not only the first.)
    const xo = res.lookupMaybe(N('XObject'), PDFDict);
    const counted = new Set();
    for (let grew = true; grew && xo;) {
      grew = false;
      for (const [n, v] of xo.entries()) {
        const f = ctx.lookup(v);
        if (!has(used, 'XObject', nameText(n)) || !isForm(f) || f.dict.has(N('Resources')) || counted.has(f.dict)) continue;
        counted.add(f.dict);
        for (const [kind, set] of Object.entries(namesOfForm(f))) for (const nm of set) if (!has(used, kind, nm)) { (used[kind] ||= new Set()).add(nm); grew = true; }
      }
    }
    for (const [k, v] of res.entries()) {
      const kind = nameText(k);
      const sub = RES_KINDS.has(kind) ? res.lookupMaybe(k, PDFDict) : null;
      if (!sub) { own.set(k, v); continue; }
      const keep = ctx.obj({});
      for (const [n, val] of sub.entries()) {
        const nm = nameText(n);
        if (!has(used, kind, nm) && !(kind === 'ColorSpace' && /^Default(RGB|CMYK|Gray)$/.test(nm))) continue;
        keep.set(n, val);
        inner(kind, ctx.lookup(val));
      }
      if (keep.entries().length) own.set(k, keep);
    }
    return own;
  };
  const withOwn = (holder, streams) => {
    if (done.has(holder) || !holder.has(N('Resources'))) return;
    done.add(holder);
    let own;
    try { own = cut(holder.lookup(N('Resources')), namesIn(streams)); } catch { unsure++; return; } // unsure: left as it is
    holder.set(N('Resources'), own);
  };
  const formLike = (st) => { if (st instanceof PDFStream) withOwn(st.dict, [st]); };
  const inner = (kind, o) => {
    if (kind === 'XObject' && isForm(o)) formLike(o);
    else if (kind === 'Pattern') formLike(o); // a tiling pattern (shading patterns aren't streams)
    else if (kind === 'ExtGState' && o instanceof PDFDict) formLike(o.lookupMaybe(N('SMask'), PDFDict)?.lookup(N('G')));
    else if (kind === 'Font' && o instanceof PDFDict && String(o.get(N('Subtype'))) === '/Type3') {
      const cp = o.lookupMaybe(N('CharProcs'), PDFDict);
      withOwn(o, cp ? cp.entries().map(([, v]) => ctx.lookup(v)).filter((x) => x instanceof PDFStream) : []);
    }
  };
  for (const page of doc.getPages()) {
    const { Resources: res, Contents: contents } = page.node.normalizedEntries();
    const streams = contents instanceof PDFArray ? contents.asArray().map((x) => ctx.lookup(x)) : contents ? [contents] : [];
    let own;
    try { own = cut(res, namesIn(streams)); } catch { unsure++; own = res instanceof PDFDict ? res : ctx.obj({}); } // unsure: all of them (its own, as the page tree's are taken off below)
    for (const kind of ['Font', 'XObject', 'ExtGState']) if (!own.has(N(kind))) own.set(N(kind), ctx.obj({})); // (pdf-lib expects these)
    page.node.set(N('Resources'), own);
    // Its annotations' looks (normal, rollover, down; each state)
    const annots = page.node.lookupMaybe(ANNOTS, PDFArray);
    for (let i = 0; i < (annots?.size() || 0); i++) {
      const ap = annots.lookupMaybe(i, PDFDict)?.lookupMaybe(N('AP'), PDFDict);
      for (const [, v] of ap?.entries() || []) {
        const o = ctx.lookup(v);
        if (o instanceof PDFStream) formLike(o);
        else if (o instanceof PDFDict) for (const [, w] of o.entries()) formLike(ctx.lookup(w));
      }
    }
  }
  const tree = (node) => {
    const dn = ctx.lookup(node);
    if (!(dn instanceof PDFDict) || String(dn.get(N('Type'))) !== '/Pages') return;
    dn.delete(N('Resources'));
    const kids = dn.lookupMaybe(N('Kids'), PDFArray);
    for (let i = 0; i < (kids?.size() || 0); i++) tree(kids.get(i));
  };
  tree(doc.catalog.get(N('Pages')));
  return unsure;
}

// What's no longer used once pages are taken out of a document (their content, fonts, pictures,
// form values…) dropped from it, so a saved copy holds only the pages it shows. Objects are kept if
// they can be reached from the document's catalog (and info), not through a page that's gone.
export function dropUnreachable(doc) {
  const ctx = doc.context;
  const pages = new Set(doc.getPages().map((p) => String(p.ref)));
  const seen = new Set();
  const stack = [ctx.trailerInfo.Root, ctx.trailerInfo.Info, ctx.trailerInfo.Encrypt].filter(Boolean);
  const walk = (o) => {
    if (o instanceof PDFRef) stack.push(o);
    else if (o instanceof PDFStream) walk(o.dict);
    else if (o instanceof PDFDict) for (const [, v] of o.entries()) walk(v);
    else if (o instanceof PDFArray) for (const v of o.asArray()) walk(v);
  };
  while (stack.length) {
    const ref = stack.pop();
    if (!(ref instanceof PDFRef)) { walk(ref); continue; }
    const key = String(ref);
    if (seen.has(key)) continue;
    const o = ctx.lookup(ref);
    if (o instanceof PDFDict && String(o.get(N('Type'))) === '/Page' && !pages.has(key)) continue; // a page taken out
    seen.add(key);
    walk(o);
  }
  for (const [ref] of ctx.enumerateIndirectObjects()) if (!seen.has(String(ref))) ctx.delete(ref);
}

// Form fields whose boxes were all on pages taken out: off the form (their values with them).
function pruneFields(doc) {
  const ctx = doc.context;
  const acro = doc.catalog.lookupMaybe(N('AcroForm'), PDFDict);
  const fields = acro?.lookupMaybe(N('Fields'), PDFArray);
  if (!fields) return;
  const onPages = new Set();
  for (const pg of doc.getPages()) { const a = pg.node.lookupMaybe(ANNOTS, PDFArray); for (let i = 0; i < (a?.size() || 0); i++) onPages.add(String(a.get(i))); }
  const keep = (ref) => {
    const d = ctx.lookup(ref);
    if (!(d instanceof PDFDict)) return false;
    const kids = d.lookupMaybe(N('Kids'), PDFArray);
    if (kids) { for (let i = kids.size() - 1; i >= 0; i--) if (!keep(kids.get(i))) kids.remove(i); return kids.size() > 0; }
    return onPages.has(String(ref));
  };
  for (let i = fields.size() - 1; i >= 0; i--) if (!keep(fields.get(i))) fields.remove(i);
}

// For printing: annotations still in the PDF (other apps' markups PlanMark leaves as they are, form
// fields, visible links) drawn into their pages as they look, then taken off (the sheets are made
// from the pages' content, which wouldn't carry them). Only those marked to print and not hidden,
// on their own layer if they have one; without markups, only form fields.
// skipped: an array that gets the kind of each one marked to print that can't be (to tell the user).
// view: as they show on screen instead (a Snapshot): all but those hidden or set not to be seen.
async function printAnnots(doc, { markups = true, skipped = null, pages = null, view = false, keepLinks = false } = {}) {
  const ctx = doc.context;
  let helv = null; // for text boxes that come without a look of their own
  const only = pages ? new Set(pages) : null; // the pages being printed (the rest go after)
  for (const [pi, page] of doc.getPages().entries()) {
    if (only && !only.has(pi)) continue;
    const annots = page.node.lookupMaybe(ANNOTS, PDFArray);
    if (!annots) continue;
    for (let i = 0; i < annots.size(); i++) {
      const d = annots.lookupMaybe(i, PDFDict);
      if (!d) continue;
      const sub = subtypeOf(d);
      if (sub === 'Popup' || (!markups && sub !== 'Widget')) continue;
      const flags = d.lookup(N('F'))?.asNumber?.() || 0;
      if (view ? (flags & 2) || (flags & 32) : !(flags & 4) || (flags & 2)) continue; // hidden, or not to be seen (view) / not marked to print
      try {
        if (!d.lookupMaybe(N('AP'), PDFDict)?.get(N('N'))) { // no look of its own: one made from its data
          if (sub === 'FreeText' && !helv) helv = await doc.embedFont(StandardFonts.Helvetica);
          const made = madeAppearance(doc, d, helv, () => skipped?.push('FreeText-letters'));
          if (made) d.set(N('AP'), ctx.obj({ N: made }));
        }
        if (!drawAnnotIntoPage(doc, page, d, { oc: ocOf(doc.context, d.get(N('OC'))) }) && !['Link', 'Widget'].includes(sub)) skipped?.push(sub || 'Unknown');
      } catch (err) { console.warn('An annotation was left out of the print:', err); skipped?.push(sub || 'Unknown'); }
    }
    // keepLinks: links stay links (an archive copy keeps its sheet links working); the rest are drawn in.
    const links = keepLinks ? annots.asArray().filter((r) => { const d = doc.context.lookupMaybe(r, PDFDict); return d && subtypeOf(d) === 'Link'; }) : [];
    if (links.length) page.node.set(ANNOTS, doc.context.obj(links)); else page.node.delete(ANNOTS);
  }
}

export async function editForeign(bytes, ref, op) {
  const doc = await PDFDocument.load(bytes, { updateMetadata: false, ignoreEncryption: true });
  const ctx = doc.context;
  for (const page of doc.getPages()) {
    const annots = page.node.lookupMaybe(ANNOTS, PDFArray);
    if (!annots) continue;
    for (let i = 0; i < annots.size(); i++) {
      if (String(annots.get(i)) !== ref) continue;
      const d = annots.lookupMaybe(i, PDFDict);
      if (op.flatten) {
        // Draw it into the page as it looks, then remove it (with its pop-up and replies).
        drawAnnotIntoPage(doc, page, d, { oc: ocOf(ctx, d.get(N('OC'))) }); // (still on its layer)
        op = { remove: true };
      }
      if (op.remove) {
        const kill = new Set([ref, String(d.get(N('Popup')) || '')]);
        for (let j = 0; j < annots.size(); j++) {
          const r = annots.lookupMaybe(j, PDFDict);
          if (String(r?.get(N('IRT'))) !== ref) continue;
          if (isGroupLink(r)) { r.delete(N('IRT')); r.delete(N('RT')); } else kill.add(String(annots.get(j))); // a group's members stay
        }
        for (let j = annots.size() - 1; j >= 0; j--) if (kill.has(String(annots.get(j)))) annots.remove(j);
      } else if (op.move) {
        const [dx, dy] = op.move;
        const shift = (dict, key, nested = false) => {
          const a = dict?.lookupMaybe(N(key), PDFArray);
          if (!a) return;
          const vals = [];
          for (let k = 0; k < a.size(); k++) {
            const v = a.lookup(k);
            if (nested && v instanceof PDFArray) { shiftArr(v); vals.push(v); } else vals.push(v instanceof PDFNumber ? v.asNumber() + (k % 2 ? dy : dx) : v);
          }
          if (!nested) dict.set(N(key), ctx.obj(vals));
        };
        const shiftArr = (a) => { for (let k = 0; k < a.size(); k++) { const v = a.lookup(k); if (v instanceof PDFNumber) a.set(k, ctx.obj(v.asNumber() + (k % 2 ? dy : dx))); } };
        for (const k of ['Rect', 'QuadPoints', 'Vertices', 'L', 'CL']) shift(d, k);
        shift(d, 'InkList', true);
        shift(d.lookupMaybe(N('Popup'), PDFDict), 'Rect');
        d.set(N('M'), PDFString.fromDate(new Date()));
      } else if (op.contents !== undefined) {
        d.set(N('Contents'), hexText(op.contents));
        d.set(N('M'), PDFString.fromDate(new Date()));
      }
      return doc.save();
    }
  }
  return bytes;
}

// ---------- links, bookmarks, page labels ----------

// A link: an invisible Link annotation (Border 0) that goes to a page of this PDF (/Dest), a page of
// another PDF next to it (/GoToR, path relative to this file), or a web address (/URI).
// A visible link also carries its look: as an appearance stream (what Bluebeam and Acrobat draw) and,
// for boxes and underlines, the standard link border too.
function linkAnnot(ctx, it, pages, layerRefs, res, rot, items) {
  const t = it.target || {};
  const d = {
    Type: 'Annot', Subtype: 'Link', Rect: normRect(it.rect.slice(0, 2), it.rect.slice(2)), Border: [0, 0, 0], F: 4,
    NM: hexText(it.id), PMData: pmJson(it), H: 'I',
  };
  if (linkVisible(it) && res) {
    const { ap, R } = appearance(ctx, res, it, rot, items, undefined, layerOf(layerRefs, it));
    Object.assign(d, { AP: { N: ap }, Rect: R });
    const w = it.width ?? 1;
    if (it.linkStyle === 'box' || it.linkStyle === 'underline') {
      Object.assign(d, {
        Border: [0, 0, w], C: rgb(it.color || '#1c62b9'),
        BS: { W: w, S: it.linkStyle === 'underline' ? 'U' : it.lineStyle === 'dashed' ? 'D' : 'S', ...(it.lineStyle === 'dashed' ? { D: [3 * Math.max(w, 1), 2 * Math.max(w, 1)] } : {}) },
      });
    }
  }
  if (t.url) d.A = { S: 'URI', URI: uriText(t.url) };
  else if (t.file) {
    // A plain path as a string; one with accents or other letters outside ASCII as a file
    // specification with its Unicode name (/UF), which is how other readers take those.
    const f = String(t.file).replace(/\\/g, '/');
    // (hexText escapes ( ) and \ in a plain path; accents are dropped from the plain-letter name)
    const F = /^[\x20-\x7e]*$/.test(f) ? hexText(f) : { Type: 'Filespec', F: hexText(f.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^\x20-\x7e]/g, '_')), UF: hexText(f) };
    d.A = { S: 'GoToR', F, D: [t.page || 0, N('Fit')], NewWindow: false };
  }
  else if (pages[t.page]) d.Dest = [pages[t.page].ref, N('Fit')];
  else return null;
  onLayer(ctx, d, d.AP?.N, it, layerRefs);
  return ctx.obj(d);
}

// Bookmarks: [{ title, page, top?, url?, open, children }] -> the catalog's /Outlines tree.
// undefined leaves the file's own outline alone; [] removes it.
function writeOutline(doc, tree) {
  if (tree === undefined) return;
  const ctx = doc.context;
  const pages = doc.getPages();
  doc.catalog.delete(N('Outlines'));
  if (!tree?.length) return;
  const rootRef = ctx.nextRef();
  const root = ctx.obj({ Type: 'Outlines' });
  // Writes one level; returns how many entries show when its parent is open.
  const level = (nodes, parentRef, parentDict) => {
    const refs = nodes.map(() => ctx.nextRef());
    let visible = 0;
    nodes.forEach((n, i) => {
      const d = ctx.obj({ Title: hexText(n.title || 'Untitled'), Parent: parentRef });
      if (n.url) d.set(N('A'), ctx.obj({ S: 'URI', URI: uriText(n.url) }));
      else {
        const pg = pages[Math.max(0, Math.min(pages.length - 1, n.page || 0))];
        d.set(N('Dest'), n.top != null ? ctx.obj([pg.ref, N('XYZ'), PDFNull, n.top, PDFNull]) : ctx.obj([pg.ref, N('Fit')]));
      }
      if (i > 0) d.set(N('Prev'), refs[i - 1]);
      if (i < nodes.length - 1) d.set(N('Next'), refs[i + 1]);
      if (n.children?.length) {
        const sub = level(n.children, refs[i], d);
        d.set(N('Count'), ctx.obj(n.open ? sub : -sub));
        visible += 1 + (n.open ? sub : 0);
      } else visible += 1;
      ctx.assign(refs[i], d);
    });
    parentDict.set(N('First'), refs[0]);
    parentDict.set(N('Last'), refs[refs.length - 1]);
    return visible;
  };
  root.set(N('Count'), ctx.obj(level(tree, rootRef, root)));
  ctx.assign(rootRef, root);
  doc.catalog.set(N('Outlines'), rootRef);
}

// How many points one unit of a page's drawing is: 1, unless its /UserUnit says otherwise (very big sheets,
// mostly: a PDF's numbers used to stop at 200 inches). Read as PDF.js does. It isn't inherited.
export function pageUnit(page) {
  const u = page.node.lookup(N('UserUnit'));
  return u instanceof PDFNumber && u.asNumber() > 0 ? u.asNumber() : 1;
}

// The part of a page that shows, in its own units, as PDF.js and PDFium have it: its crop box as far as
// that's on the sheet (its media box), or the whole sheet if none of it is.
export function shownBox(page) {
  const norm = (b) => ({ x0: Math.min(b.x, b.x + b.width), y0: Math.min(b.y, b.y + b.height), x1: Math.max(b.x, b.x + b.width), y1: Math.max(b.y, b.y + b.height) });
  const m = norm(page.getMediaBox());
  const c = norm(page.getCropBox());
  const b = { x0: Math.max(m.x0, c.x0), y0: Math.max(m.y0, c.y0), x1: Math.min(m.x1, c.x1), y1: Math.min(m.y1, c.y1) };
  const { x0, y0, x1, y1 } = b.x1 > b.x0 && b.y1 > b.y0 ? b : m;
  return { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
}

// For paper: a page with units of its own (see pageUnit) made the same page in plain points. What prints it
// can leave the unit out (PDFium does), and "actual size" would then be the wrong size. The drawing goes
// in one form, made bigger or smaller as a whole: patterns and shadings only follow a form's size, not a
// "cm" in the page's own drawing. Only for pages whose annotations are drawn in already (see printAnnots).
async function pageInPoints(doc, page) {
  const u = pageUnit(page);
  if (u === 1) return;
  const boxes = ['MediaBox', 'CropBox', 'BleedBox', 'TrimBox', 'ArtBox'].filter((k) => page.node.lookup(N(k)) instanceof PDFArray);
  if (page.node.Contents()) {
    const m = page.getMediaBox();
    const f = await doc.embedPage(page, { left: m.x, bottom: m.y, right: m.x + m.width, top: m.y + m.height }, [u, 0, 0, u, 0, 0]);
    await f.embed(); // now, while the page still has its own drawing
    page.node.set(N('Resources'), doc.context.obj({ XObject: { Pg: f.ref } }));
    page.node.set(N('Contents'), doc.context.register(doc.context.stream('q /Pg Do Q')));
  }
  for (const k of boxes) page.node.set(N(k), doc.context.obj(page.node.lookup(N(k), PDFArray).asArray().map((v) => doc.context.lookup(v, PDFNumber).asNumber() * u)));
  page.node.delete(N('UserUnit'));
}

// One PDF made of pages from several: parts [{ bytes, page }] in the order wanted (the same bytes
// object for pages of the same file, so its shared fonts and images are copied once), with an
// outline and page labels as exportPdf writes them.
// forPrint: the set is only for paper, so a layer its file leaves out of printing is off in it, and every
// sheet is in plain points (see pageInPoints).
export async function combinePdfs(parts, { outline, pageLabels, forPrint = false } = {}) {
  const out = await PDFDocument.create();
  const srcs = new Map(); // bytes -> { doc, pages: [page indexes] }
  for (const p of parts) {
    if (!srcs.has(p.bytes)) {
      const doc = await PDFDocument.load(p.bytes, { updateMetadata: false });
      srcs.set(p.bytes, { doc, pages: [], layers: markLayers(doc, { forPrint }) });
    }
    const s = srcs.get(p.bytes);
    if (!s.pages.includes(p.page)) s.pages.push(p.page);
  }
  for (const s of srcs.values()) {
    const copied = await out.copyPages(s.doc, s.pages);
    s.copied = new Map(s.pages.map((pg, i) => [pg, copied[i]]));
  }
  const used = new Set();
  for (const p of parts) {
    const s = srcs.get(p.bytes);
    let pg = s.copied.get(p.page);
    if (used.has(pg)) pg = (await out.copyPages(s.doc, [p.page]))[0]; // the same page twice
    used.add(pg);
    out.addPage(pg);
    if (forPrint) await pageInPoints(out, pg);
  }
  writeOutline(out, outline);
  writePageLabels(out, pageLabels);
  settleLayers(out, [...srcs.values()].map((x) => x.layers)); // each sheet's layers, on or off as in its own file
  return out.save({ useObjectStreams: true });
}

// Page labels (e.g. sheet numbers "C-101"): array of strings, one per page, as a /PageLabels number
// tree. undefined leaves the file's own; null (or plain 1, 2, 3…) removes them.
function writePageLabels(doc, labels) {
  if (labels === undefined) return;
  const ctx = doc.context;
  const n = doc.getPageCount();
  if (!labels || labels.slice(0, n).every((l, i) => !l || l === String(i + 1))) { doc.catalog.delete(N('PageLabels')); return; }
  const nums = [];
  for (let i = 0; i < n; i++) nums.push(i, ctx.obj({ P: hexText(labels[i] || String(i + 1)) }));
  doc.catalog.set(N('PageLabels'), ctx.obj({ Nums: nums }));
}

// ---------- layers (optional content groups) ----------
//
// Layers are the PDF's optional content groups: the same thing CAD programs export drawing layers
// as, and what Bluebeam's Layers panel shows and puts markups on. A markup on a layer gets /OC
// pointing at the group, so every viewer hides it with the layer. Visibility is saved in the
// catalog's default configuration (/OCProperties /D /OFF), which is what viewers start from.

const OCPROPS = PDFName.of('OCProperties');
const N = (k) => PDFName.of(k);

// layers: [{ name, visible }] in panel order; items: markups (their layer names are added too);
// remove: names of layers deleted in PlanMark; rename: [[old, new]] layers renamed in PlanMark.
// Returns Map name -> OCG ref.
// Layers the drawing uses that the file's layer list (/OCProperties /OCGs) leaves out: another program
// rewrote the list, or pages were copied in from another PDF. Viewers then disagree about them (shown
// in one, hidden or missing from the Layers panel in another). They're put back in the list, and in the
// panel's order grouped under each sheet's name (as CAD exports do). Returns how many were added.
// Some files use one list for several jobs (the layers, which are on, and their order in the
// panel all the same array). Changing one would change the others, so each gets its own copy first.
// (dictAt, listAt: null for a part that isn't there or isn't what it should be, as in a damaged list)
const kindAt = (o, k, kind) => { const v = o instanceof PDFDict ? o.lookup(PDFName.of(k)) : null; return v instanceof kind ? v : null; };
const dictAt = (o, k) => kindAt(o, k, PDFDict);
const listAt = (o, k) => kindAt(o, k, PDFArray);
function unshareLayerLists(ctx, props) {
  const ocgs = listAt(props, 'OCGs');
  const d = dictAt(props, 'D');
  if (!d) return;
  const seen = ocgs ? [ocgs] : [];
  const own = (o, k) => {
    const a = listAt(o, k);
    if (!a) return;
    if (seen.includes(a)) o.set(N(k), ctx.obj([...a.asArray()])); // shared with another list: its own copy
    else seen.push(a);
  };
  for (const k of ['Order', 'ON', 'OFF']) own(d, k);
  for (const rule of listAt(d, 'AS')?.asArray() || []) own(ctx.lookup(rule), 'OCGs'); // (its rules for printing and exporting)
}

// What a layer, or a document's layer settings, are for: ['/View'] unless said.
function layerIntents(o) {
  const v = o?.lookup(N('Intent'));
  if (v instanceof PDFName) return [String(v)];
  if (v instanceof PDFArray) return v.asArray().map((x) => o.context.lookup(x)).filter((x) => x instanceof PDFName).map(String);
  return ['/View'];
}

// Makes a layer (or a document's settings) for viewing too, if it's only for something else, so that on
// and off count for it.
function forViewingToo(ctx, o) {
  const x = layerIntents(o);
  if (!x.includes('/View') && !x.includes('/All')) o.set(N('Intent'), ctx.obj(['View', ...x.map((k) => k.slice(1))].map(N)));
}
// Whether a layer says it's left out of printing ('Print') or exporting ('Export').
const leftOutOf = (o, what) => String(kindAt(dictAt(dictAt(o, 'Usage'), what), `${what}State`, PDFName)) === '/OFF';
// Whether each layer shows as the document has it: a function of the layer's reference. Read now: later
// changes to the lists don't count.
export function shownByFile(doc) {
  const ctx = doc.context;
  const props = dictAt(doc.catalog, 'OCProperties');
  const d = dictAt(props, 'D');
  const refs = (o, k) => new Set((listAt(o, k)?.asArray() || []).map(String));
  const base = String(kindAt(d, 'BaseState', PDFName)) !== '/OFF';
  const on = refs(d, 'ON');
  const off = refs(d, 'OFF');
  // The document's starting state is only for layers in its list, and meant for the same use (their Intent:
  // viewing, unless it says designing). Others show, unless they're listed as off all the same.
  const uses = layerIntents(d);
  const ruled = (o) => uses.includes('/All') || layerIntents(o).some((x) => uses.includes(x));
  const shows = (key, o) => !off.has(key) && (base || on.has(key) || !ruled(o)); // (in both lists: off)
  // Some sets draw with copies of layers their list leaves out: such a copy goes by the listed layers with
  // its name, if all of those are off.
  const nameOf = (o) => decode(o.lookup(N('Name'))) || '';
  const listed = refs(props, 'OCGs');
  const named = new Map(); // name → whether any listed layer called that shows
  for (const r of listAt(props, 'OCGs')?.asArray() || []) {
    const o = ctx.lookup(r);
    if (o instanceof PDFDict) named.set(nameOf(o), named.get(nameOf(o)) || shows(String(r), o));
  }
  return (ref) => {
    const o = ctx.lookup(ref);
    const key = String(ref);
    if (!(o instanceof PDFDict)) return true;
    return listed.has(key) ? shows(key, o) : !off.has(key) && named.get(nameOf(o)) !== false;
  };
}

// ---- which layer a markup is on ----
// A markup says its layer by name (`layer`), as the Layers panel does. But several layers in a PDF can
// have one name, one of them hidden or left out of printing, and a markup can be on a rule about several
// layers instead (a membership, /OCMD). So a markup that comes from a PDF also has a `layerKey`: which
// layer, or rule, it's really on. In the PDF as it's open here (never in a saved one, where each
// annotation's /OC says it) /PMLayerKeys leads from the keys to the layers: on each page, so that it goes
// along when pages are copied and what's in the PDF is numbered anew, and for the whole document, for
// markups that have gone to another page since.
// A key counts only while the markup's layer has the name it says (an older PlanMark in a live session
// changes only the name), so putting it on another layer is enough to be on that one.
const PMLAYERKEYS = PDFName.of('PMLayerKeys');

// A layer or a rule as PDF.js has them: { type: 'OCG', id } or { type: 'OCMD', ids, policy, expression }.
// null for anything else, which a viewer ignores.
const layerId = (v) => (v instanceof PDFRef ? `${v.objectNumber}R${v.generationNumber || ''}` : null);
function layerGroup(ctx, v) {
  const d = ctx.lookup(ocOf(ctx, v) || undefined);
  if (!(d instanceof PDFDict)) return null;
  if (String(d.get(N('Type'))) === '/OCG') return { type: 'OCG', id: layerId(v) };
  const expr = (arr, depth = 0) => arr.asArray().map((x, i) => { // a /VE: [/And | /Or | /Not, layer or another one, …]
    const o = ctx.lookup(x);
    return i === 0 && o instanceof PDFName ? o.decodeText() : o instanceof PDFArray ? (depth < 10 ? expr(o, depth + 1) : null) : layerId(x);
  }).filter(Boolean);
  const [ve, list, p] = ['VE', 'OCGs', 'P'].map((k) => d.lookup(N(k)));
  const ids = (list instanceof PDFArray ? list.asArray() : [d.get(N('OCGs'))]).map(layerId).filter(Boolean);
  return { type: 'OCMD', ids, policy: p instanceof PDFName ? p.decodeText() : null, expression: ve instanceof PDFArray ? expr(ve) : null };
}
// In words, to compare: a layer, or what a rule asks for of which layers.
function layerSays(ctx, v) {
  const g = layerGroup(ctx, v);
  if (!g) return '';
  return g.type === 'OCG' ? g.id : g.expression?.length ? JSON.stringify(g.expression) : `${g.policy || 'AnyOn'} ${[...new Set(g.ids)].sort().join()}`;
}
// Whether what's on a layer or rule shows. on(id): whether that layer does.
export function layerGroupShows(g, on) {
  if (g.type === 'OCG') return on(g.id);
  const rule = (e) => {
    if (!Array.isArray(e)) return on(e);
    const [op, ...of] = e;
    if (op === 'Not') return of.length ? !rule(of[0]) : true;
    return op === 'And' ? of.every(rule) : op === 'Or' ? of.some(rule) : true;
  };
  if (g.expression?.length) return rule(g.expression);
  if (!g.ids.length) return true;
  return g.policy === 'AllOn' ? g.ids.every(on) : g.policy === 'AnyOff' ? !g.ids.every(on) : g.policy === 'AllOff' ? !g.ids.some(on) : g.ids.some(on);
}

// Which file a key is from, so that two files put together don't have the same ones: the file's own id, or
// (it needn't have one) its layers and pages.
const PMLAYERFILE = PDFName.of('PMLayerFile');
function layerFileId(doc) {
  const ctx = doc.context;
  try {
    const id = ctx.lookup(ctx.trailerInfo.ID);
    if (id instanceof PDFArray && id.size()) return fnv(String(ctx.lookup(id.get(0))));
    const layers = (listAt(dictAt(doc.catalog, 'OCProperties'), 'OCGs')?.asArray() || []).map((r) => `${r} ${decode(ctx.lookup(r)?.get?.(N('Name'))) || ''}`);
    const pages = doc.getPages().map((p) => {
      const c = ctx.lookup(p.node.get(N('Contents')));
      const parts = c instanceof PDFArray ? c.asArray().map((x) => ctx.lookup(x)) : [c];
      return `${p.ref} ${p.getWidth()} ${p.getHeight()} ${parts.map((x) => x?.contents?.length ?? '').join()}`;
    });
    return fnv([...layers, ...pages].join('\n'));
  } catch { return ''; }
}
// Kept with the PDF while it's open here, as its pages come and go.
function keepLayerFile(doc) {
  if (doc.catalog.has(PMLAYERFILE)) return false;
  const on = doc.getPages().some((p) => (listAt(p.node, 'Annots')?.asArray() || []).some((r) => { const d = doc.context.lookup(r); return d instanceof PDFDict && d.has(N('OC')); }));
  if (on) doc.catalog.set(PMLAYERFILE, N(layerFileId(doc) || '0'));
  return on;
}

// Reads the layer an annotation is on: (annotation, its reference) → { key, v, name }, or null for none.
// name: '' for a rule. The key is made of the document's own id and the layer's place in it, so everyone
// who opens the same file has the same ones.
function layerReader(doc) {
  const ctx = doc.context;
  let of = null;
  const fileId = () => kindAt(doc.catalog, 'PMLayerFile', PDFName)?.decodeText() || layerFileId(doc);
  const read = (d, ref) => {
    const v = ocOf(ctx, d.get(N('OC')));
    if (!v || !(v instanceof PDFRef || ref instanceof PDFRef)) return null;
    of ??= fileId();
    const o = ctx.lookup(v);
    const at = v instanceof PDFRef ? `${v.objectNumber}.${v.generationNumber}` : `a${ref.objectNumber}.${ref.generationNumber}`;
    return { key: `L${of}-${at}`, v, name: String(o.get(N('Type'))) === '/OCG' ? decode(o.get(N('Name'))) || '' : '' };
  };
  read.keyOf = (v) => `L${of ??= fileId()}-${v.objectNumber}.${v.generationNumber}`; // (a layer's or rule's own)
  return read;
}
const listedLayers = (doc) => (listAt(dictAt(doc.catalog, 'OCProperties'), 'OCGs')?.asArray() || []).filter((r) => r instanceof PDFRef && doc.context.lookup(r) instanceof PDFDict);
// Puts a markup on the layer read (none: by its name alone, as it says). doc, node: the document and page
// to note the key in, when they may be changed.
function putLayer(it, on, doc, node) {
  delete it.layerKey;
  if (!on) return;
  if (on.name) it.layer = on.name; else delete it.layer;
  it.layerKey = on.key;
  if (!doc) return;
  if (!(on.v instanceof PDFRef)) on.v = doc.context.register(on.v);
  noteLayerKey(doc.context, node, on.key, on.v);
  noteLayerKey(doc.context, doc.catalog, on.key, on.v);
}
function noteLayerKey(ctx, dict, key, ref) {
  let m = dictAt(dict, 'PMLayerKeys');
  if (!m) { m = ctx.obj({}); dict.set(PMLAYERKEYS, m); }
  if (!m.has(N(key))) m.set(N(key), ref);
}
// The keys on pages just copied in, for the whole document too.
function shareLayerKeys(doc) {
  for (const page of doc.getPages()) for (const [k, ref] of dictAt(page.node, 'PMLayerKeys')?.entries() || []) noteLayerKey(doc.context, doc.catalog, k.decodeText(), ref);
}
// Before pages are copied out of a PDF open here: the layers of other apps' markups still in it are noted on
// their pages, as the copies are numbered anew.
function noteLayersInPages(doc) {
  if (!doc.catalog.has(PMLAYERFILE)) return;
  const read = layerReader(doc);
  for (const page of doc.getPages()) for (const r of listAt(page.node, 'Annots')?.asArray() || []) {
    const d = doc.context.lookup(r);
    const on = d instanceof PDFDict && d.has(N('OC')) ? read(d, r) : null;
    if (!on) continue;
    if (!(on.v instanceof PDFRef)) { on.v = doc.context.register(on.v); d.set(N('OC'), on.v); }
    noteLayerKey(doc.context, page.node, on.key, on.v);
  }
}
function forgetLayerKeys(doc) {
  doc.catalog.delete(PMLAYERKEYS);
  doc.catalog.delete(PMLAYERFILE);
  for (const page of doc.getPages()) page.node.delete(PMLAYERKEYS);
}
// All the keys a document knows: { pages: [Map(key → ref)], all: Map }. Also those of annotations still in it
// (another app's markups, on screen as PlanMark's before they're taken out of the PDF).
function layerKeysIn(doc) {
  const ctx = doc.context;
  const read = layerReader(doc);
  const all = new Map();
  const add = (m, k, ref) => { if (!m.has(k)) m.set(k, ref); if (!all.has(k)) all.set(k, ref); };
  const from = (m, dict) => { for (const [k, ref] of dictAt(dict, 'PMLayerKeys')?.entries() || []) add(m, k.decodeText(), ref); };
  from(new Map(), doc.catalog);
  for (const ref of listedLayers(doc)) if (!all.has(read.keyOf(ref))) all.set(read.keyOf(ref), ref); // (also those no markup is on yet)
  const pages = doc.getPages().map((page) => {
    const m = new Map();
    try {
      from(m, page.node);
      for (const r of listAt(page.node, 'Annots')?.asArray() || []) {
        const d = ctx.lookup(r);
        const on = d instanceof PDFDict && d.has(N('OC')) ? read(d, r) : null;
        if (on) add(m, on.key, on.v);
      }
    } catch { /* a damaged part: skipped */ }
    return m;
  });
  return { pages, all };
}
const layerNameNow = (o, rename) => (rename || []).reduce((nm, [from, to]) => (nm === from ? to : nm), decode(o.get(N('Name'))) || '');
// Finds the layer or rule a markup is on: (markup) → { ref, rule }, or null when only its name says.
// rename: layers renamed here that the document still has under their old names.
function layerFinder(doc, rename = []) {
  let keys = null;
  return (it) => {
    if (!it?.layerKey) return null;
    keys ||= layerKeysIn(doc);
    const ref = keys.pages[it.page]?.get(it.layerKey) || keys.all.get(it.layerKey);
    const o = doc.context.lookup(ref);
    if (!(o instanceof PDFDict)) return null;
    const rule = String(o.get(N('Type'))) === '/OCMD';
    return (rule ? '' : layerNameNow(o, rename)) === (it.layer || '') ? { ref, rule } : null;
  };
}
// Whether the layer or rule a markup is on shows, with the layers as given (see applyLayers) and any other
// as the document has it: (markup) → true or false, or null when only its name says. Read now: later
// changes to the lists don't count.
function ownLayerShows(doc, { layers = [], leaveOut = null, rename = [] } = {}) {
  const ctx = doc.context;
  const find = layerFinder(doc, rename);
  const asInFile = shownByFile(doc);
  const given = new Map((layers || []).map((l) => [l.name, l]));
  const on = (id) => {
    const [, n, g] = /^(\d+)R(\d*)$/.exec(id);
    const ref = PDFRef.of(+n, +g || 0);
    const o = ctx.lookup(ref);
    if (!(o instanceof PDFDict)) return true;
    const L = given.get(layerNameNow(o, rename));
    if (leaveOut && L?.mixed?.[leaveOut.toLowerCase()] && leftOutOf(o, leaveOut)) return false;
    return !L || L.mixed?.visible ? asInFile(ref) : L.visible !== false;
  };
  return (it) => {
    const L = find(it);
    const g = L && layerGroup(ctx, L.ref);
    return g ? layerGroupShows(g, on) : null;
  };
}
// The layers and rules markups are on, for the screen: { pages: [Map(key → { name, group })], all,
// leftOut: Map(PDF.js's id of a layer → { print, export }: left out of them) }. name: '' for a rule.
export async function readLayerKeys(bytes) {
  const doc = await readDoc(bytes);
  const ctx = doc.context;
  const { pages, all } = layerKeysIn(doc);
  const leftOut = new Map();
  if (all.size) for (const r of listAt(dictAt(doc.catalog, 'OCProperties'), 'OCGs')?.asArray() || []) {
    const o = ctx.lookup(r);
    if (o instanceof PDFDict) leftOut.set(layerId(r), { print: leftOutOf(o, 'Print'), export: leftOutOf(o, 'Export') });
  }
  const of = (m) => new Map([...m].flatMap(([k, v]) => { const group = layerGroup(ctx, v); return group ? [[k, { name: group.type === 'OCG' ? decode(ctx.lookup(v).get(N('Name'))) || '' : '', group }]] : []; }));
  return { pages: pages.map(of), all: of(all), leftOut };
}
// Markups brought in from another copy of a PDF, or another PDF: finds the layer or rule in this one that each
// is on in that one, and gives it that one's layerKey. By what the layer is, never only by its name where
// several have it. A layer or rule this PDF doesn't have is copied into it, on or off as in the other.
// bytes, from: this PDF and the other, as open here; items: the other's markups (changed in place).
// rename: as in layerFinder. layers: this PDF's, as in the Layers panel. add: false when this PDF can't be changed now (in a live session).
// Returns { bytes, added: whether a layer or rule was added, left: Set of the markups whose layer would have to be added but
// can't, same(mine, theirs): whether a markup here and one of those are on the same layer or rule }.
export async function matchLayers(bytes, from, items, { rename = [], layers = [], add = true } = {}) {
  const [doc, src] = await Promise.all([bytes, from].map((b) => PDFDocument.load(b, { updateMetadata: false, parseSpeed: ParseSpeeds.Fastest })));
  const ctx = doc.context;
  const name = (d, r) => decode(d.context.lookup(r).get(N('Name'))) || '';
  const byName = (d) => { const m = new Map(); for (const r of listedLayers(d)) { const nm = name(d, r); if (!m.has(nm)) m.set(nm, []); m.get(nm).push(r); } return m; };
  const here = byName(doc);
  const there = byName(src);
  const shown = [shownByFile(doc), shownByFile(src)];
  const fileOf = (d) => kindAt(d.catalog, 'PMLayerFile', PDFName)?.decodeText() || layerFileId(d);
  const sameFile = fileOf(doc) === fileOf(src);
  const find = layerFinder(src);
  const read = layerReader(doc);
  const marks = markLayers(src);
  const got = new Map(); // that PDF's reference → this one's (null: to be added, but can't be)
  const keys = new Map(); // this PDF's reference → its key
  for (const [key, v] of layerKeysIn(doc).all) if (!keys.has(String(v))) keys.set(String(v), key);
  let added = false;
  // The layer here that's the same one as that (null if none is).
  const twin = (ref) => {
    const nm = name(src, ref);
    const a = there.get(nm) || [];
    const b = here.get(nm) || [];
    const inA = new Set(a.map(String));
    const inB = new Set(b.map(String));
    const [few, many] = inA.size < inB.size ? [inA, inB] : [inB, inA];
    // (numbered alike, as in two copies of one file)
    if (few.size && (few.size === many.size || sameFile) && [...few].every((k) => many.has(k))) return inB.has(String(ref)) ? b.find((x) => String(x) === String(ref)) : null;
    // (numbered anew by the app that saved it: by their order, if as many and on or off alike)
    if (a.length !== b.length || !(a.length === 1 || a.every((x, i) => shown[1](x) === shown[0](b[i])))) return null;
    return b[a.findIndex((x) => String(x) === String(ref))] || null;
  };
  const copied = new Map(); // (a layer added for one markup or rule is there for the rest)
  const layer = (ref) => {
    if (copied.has(String(ref))) return copied.get(String(ref));
    let to = twin(ref);
    if (!to && add) {
      to = ctx.register(PDFObjectCopier.for(src.context, ctx).copy(src.context.lookup(ref)));
      added = true;
    }
    copied.set(String(ref), to);
    return to;
  };
  let rules = null;
  const rule = (ref) => {
    const o = src.context.lookup(ref);
    let missing = false;
    const part = (v, deep = 0) => { // (a /VE's: /And …, a layer, or another one)
      const x = src.context.lookup(v);
      if (x instanceof PDFArray) return deep > 10 ? undefined : ctx.obj(x.asArray().map((y, i) => (i === 0 ? src.context.lookup(y) : part(y, deep + 1))).filter(Boolean));
      if (!(v instanceof PDFRef) || String(x?.get?.(N('Type'))) !== '/OCG') return undefined;
      const to = layer(v);
      if (!to) missing = true;
      return to || undefined;
    };
    const g = o.lookup(N('OCGs'));
    const of = (g instanceof PDFArray ? g.asArray() : [o.get(N('OCGs'))]).map((v) => (v ? part(v) : null)).filter(Boolean);
    const ve = o.lookup(N('VE')) instanceof PDFArray ? part(o.get(N('VE'))) : null;
    if (missing) return null;
    const made = ctx.obj({ Type: 'OCMD', OCGs: of, ...(o.lookup(N('P')) instanceof PDFName ? { P: o.lookup(N('P')) } : {}), ...(ve ? { VE: ve } : {}) });
    const says = layerSays(ctx, made);
    rules ||= [...layerKeysIn(doc).all.values()].filter((v) => String(ctx.lookup(v)?.get?.(N('Type'))) === '/OCMD');
    const had = rules.find((v) => layerSays(ctx, v) === says);
    if (had) return had;
    if (!add) return null;
    added = true;
    const to = ctx.register(made);
    rules.push(to);
    return to;
  };
  const left = new Set();
  const notes = [];
  const steady = doc.catalog.has(PMLAYERFILE) || ctx.lookup(ctx.trailerInfo.ID) instanceof PDFArray;
  for (const it of items) {
    const on = find(it);
    if (!on) { delete it.layerKey; continue; }
    // (a name no layer here has, and one that shows: made when it's saved, as for a new markup)
    if (!on.rule && !here.has(it.layer) && there.get(it.layer)?.length === 1 && shown[1](on.ref)) {
      const o = src.context.lookup(on.ref);
      if (!leftOutOf(o, 'Print') && !leftOutOf(o, 'Export')) { delete it.layerKey; continue; }
    }
    const k = String(on.ref);
    if (!got.has(k)) got.set(k, on.rule ? rule(on.ref) : layer(on.ref));
    const ref = got.get(k);
    if (!ref) { left.add(it); continue; }
    if (on.rule) delete it.layer; else it.layer = layerNameNow(ctx.lookup(ref), rename);
    it.layerKey = keys.get(String(ref)) || read.keyOf(ref);
    notes.push([it, ref]);
  }
  // (a PDF with no id of its own: the one its keys go by is kept from now on)
  let changed = added;
  if (add && notes.length && !steady) { doc.catalog.set(PMLAYERFILE, N(layerFileId(doc) || '0')); changed = true; }
  // (noted on their pages also when the layer was here already, as they need it once a page is copied out)
  if (add) for (const [it, ref] of notes) for (const at of [doc.catalog, doc.getPages()[it.page]?.node]) {
    if (!at || dictAt(at, 'PMLayerKeys')?.has(N(it.layerKey))) continue;
    noteLayerKey(ctx, at, it.layerKey, ref);
    changed = true;
  }
  if (added) settleLayers(doc, [marks]);
  const mine = layerFinder(doc, rename);
  // This PDF's layers by name, as applyLayers has them when saving.
  let names = null;
  const byNameNow = () => {
    const refs = new Map();
    refs.every = new Map();
    refs.off = new Set();
    refs.onPage = layersByPage(doc);
    const shows = shownByFile(doc);
    const given = new Map(layers.map((l) => [l.name, l]));
    for (const ref of listedLayers(doc)) {
      const nm = layerNameNow(ctx.lookup(ref), rename);
      if (!refs.has(nm)) { refs.set(nm, ref); refs.every.set(nm, []); }
      refs.every.get(nm).push(ref);
      const L = given.get(nm);
      if (!(L && !L.mixed?.visible ? L.visible !== false : shows(ref))) refs.off.add(String(ref));
    }
    return refs;
  };
  const place = (it) => {
    const L = mine(it);
    if (L) return layerSays(ctx, L.ref);
    if (!it.layer) return null;
    names ||= byNameNow();
    const on = layerOf(names, { page: it.page, layer: it.layer }); // (known by its name: the one it's saved on)
    return on ? layerSays(ctx, on) : null;
  };
  const same = (a, b) => {
    const [x, y] = [place(a), place(b)];
    // (a name no layer in this PDF has yet: the same name, which a rule doesn't have)
    return x && y ? x === y : (a.layer || '') === (b.layer || '') && (!!a.layer || !(x || y));
  };
  return { bytes: changed ? await doc.save({ updateFieldAppearances: false }) : bytes, added, left, same };
}

// The layers of a flattened drawing's markups, for when they're put back: (markup, its place in the list,
// how many) → as layerReader. From the annotations kept in the drawing (see meltedOn), else each one's own drawing.
function flatLayers(doc, node, rec) {
  const read = layerReader(doc);
  const byId = new Map();
  const st = doc.context.lookup(rec.get(N('Content')));
  const annots = st instanceof PDFStream ? listAt(st.dict, 'Annots') : null;
  for (const r of annots?.asArray() || []) {
    const d = doc.context.lookup(r);
    const it = d instanceof PDFDict && d.has(PM) ? parsePM(d) : null;
    const on = it && read(d, r);
    if (on) for (const id of [it.id, it.symPart?.of]) if (id && !byId.has(id)) byId.set(id, on);
  }
  const names = listAt(rec, 'Names');
  const xobjs = dictAt(node.Resources(), 'XObject');
  return (it, k, n) => {
    if (annots) return byId.get(it.id) || null;
    const ref = names?.size() === n ? xobjs?.get(names.get(k)) : null;
    const x = doc.context.lookup(ref);
    return x instanceof PDFStream ? read(x.dict, ref) : null;
  };
}

// Pages copied from one PDF into another bring copies of the layers they draw with, but not whether
// those were on or off, which is kept with the whole document. So before copying, markLayers puts a
// number on each of the source's layers (the copies carry it), and once the pages are in, settleLayers
// lists the copies, sets each on or off as its own layer was, and takes the numbers off again. Never by
// name: a file can have two layers called the same, one on and one off, and so can two files.
// doc: one read just for this copy (it's changed). forPrint: a layer left out of printing counts as off.
const LAYER_MARK = PDFName.of('PMLayerCopy');
let layerMarks = 0;
export function markLayers(doc, { forPrint = false } = {}) {
  const ctx = doc.context;
  const marks = new Map(); // number → { shown, rules }
  try {
    noteLayersInPages(doc);
    const list = (o, k) => listAt(o, k)?.asArray() || [];
    const rules = list(dictAt(dictAt(doc.catalog, 'OCProperties'), 'D'), 'AS').map((r) => ctx.lookup(r)).filter((r) => kindAt(r, 'Event', PDFName))
      .map((r) => ({ event: kindAt(r, 'Event', PDFName), category: list(r, 'Category').map((x) => ctx.lookup(x)).filter((x) => x instanceof PDFName), ocgs: new Set(list(r, 'OCGs').map(String)) }));
    const shows = shownByFile(doc);
    for (const [ref, o] of ctx.enumerateIndirectObjects()) {
      if (!(o instanceof PDFDict) || String(o.get(N('Type'))) !== '/OCG') continue;
      const key = String(ref);
      const n = ++layerMarks;
      o.set(LAYER_MARK, PDFNumber.of(n));
      marks.set(n, { shown: shows(ref) && !(forPrint && leftOutOf(o, 'Print')), rules: rules.filter((r) => r.ocgs.has(key)) });
    }
  } catch (err) { console.warn('Layers of the copied pages not read:', err); }
  return marks;
}
export function settleLayers(doc, sources) {
  const ctx = doc.context;
  shareLayerKeys(doc);
  repairLayerList(doc);
  const came = [];
  for (const [ref, o] of ctx.enumerateIndirectObjects()) {
    if (!(o instanceof PDFDict) || !o.has(LAYER_MARK)) continue;
    const n = o.lookup(LAYER_MARK)?.asNumber?.();
    o.delete(LAYER_MARK);
    const m = sources.map((s) => s.get(n)).find(Boolean);
    if (m) came.push({ ref, ...m });
  }
  if (!came.length) return;
  let props = dictAt(doc.catalog, 'OCProperties');
  if (!props) { props = ctx.obj({}); doc.catalog.set(OCPROPS, props); }
  let d = dictAt(props, 'D');
  if (!d) { d = ctx.obj({ BaseState: 'ON' }); props.set(N('D'), d); }
  unshareLayerLists(ctx, props);
  const listIn = (o, k) => { let a = listAt(o, k); if (!a) { a = ctx.obj([]); o.set(N(k), a); } return a; };
  // Layers repairLayerList doesn't come across (used only inside a pattern or a markup's own drawing).
  const ocgs = listIn(props, 'OCGs');
  const listed = new Set(ocgs.asArray().map(String));
  for (const { ref } of came) if (!listed.has(String(ref))) { ocgs.push(ref); listIn(d, 'Order').push(ref); }
  // On or off counts only for layers meant for viewing, and only if the document's settings are too: some CAD
  // exports say designing alone, and those would show however they're set. So both are for viewing as well.
  for (const { ref } of came) forViewingToo(ctx, ctx.lookup(ref));
  forViewingToo(ctx, d);
  // On or off, said for each where the document's own starting state isn't that already.
  const startsOn = String(d.lookup(N('BaseState')) || '/ON') === '/ON';
  for (const { ref, shown } of came) if (!shown) listIn(d, 'OFF').push(ref); else if (!startsOn) listIn(d, 'ON').push(ref);
  // The rules that leave a layer out when printing or exporting: into the document's own of the same kind.
  const kind = (event, category) => `${event} ${category.map(String).sort().join(' ')}`;
  for (const { ref, rules } of came) for (const { event, category } of rules) {
    const as = listIn(d, 'AS');
    let into = null;
    for (let i = 0; i < as.size() && !into; i++) {
      const r = ctx.lookup(as.get(i));
      if (r instanceof PDFDict && kind(r.lookup(N('Event')), (listAt(r, 'Category')?.asArray() || []).map((x) => ctx.lookup(x))) === kind(event, category)) into = r;
    }
    if (!into) { into = ctx.obj({ Event: event, Category: ctx.obj(category), OCGs: ctx.obj([]) }); as.push(into); }
    listIn(into, 'OCGs').push(ref);
  }
}

export function repairLayerList(doc) {
  const ctx = doc.context;
  const S = (r) => String(r);
  const isOCG = (o) => o instanceof PDFDict && S(o.get(N('Type'))) === '/OCG';
  const perPage = [];
  const used = new Map(); // ref text → ref
  const seenRes = new Set();
  const memberships = new Set(); // (each looked into once: one that names itself can't loop)
  const note = (list, v) => {
    if (!(v instanceof PDFRef)) return;
    const o = ctx.lookup(v);
    if (isOCG(o)) { if (!used.has(S(v))) { used.set(S(v), v); list.push(v); } return; }
    if (o instanceof PDFDict && S(o.get(N('Type'))) === '/OCMD' && !memberships.has(S(v))) { // a membership: the layers it's made of
      memberships.add(S(v));
      const g = o.get(N('OCGs'));
      const arr = ctx.lookup(g);
      if (arr instanceof PDFArray) arr.asArray().forEach((x) => note(list, x)); else note(list, g);
    }
  };
  const walk = (list, res, depth = 0) => {
    if (!(res instanceof PDFDict) || depth > 12 || seenRes.has(res)) return;
    seenRes.add(res);
    const pr = res.lookupMaybe(N('Properties'), PDFDict);
    if (pr) for (const [, v] of pr.entries()) note(list, v);
    const xo = res.lookupMaybe(N('XObject'), PDFDict);
    if (xo) for (const [, v] of xo.entries()) {
      const st = ctx.lookup(v);
      if (!(st instanceof PDFStream)) continue;
      note(list, st.dict.get(N('OC')));
      walk(list, st.dict.lookupMaybe(N('Resources'), PDFDict), depth + 1);
    }
  };
  doc.getPages().forEach((page) => {
    const list = [];
    walk(list, ctx.lookupMaybe(page.node.getInheritableAttribute(N('Resources')), PDFDict));
    const annots = page.node.lookupMaybe(ANNOTS, PDFArray);
    if (annots) for (const r of annots.asArray()) { const a = ctx.lookup(r); if (a instanceof PDFDict) note(list, a.get(N('OC'))); }
    perPage.push({ page, list });
  });
  let props = dictAt(doc.catalog, 'OCProperties');
  const listed = new Set();
  const ocgs0 = listAt(props, 'OCGs');
  if (ocgs0) for (const r of ocgs0.asArray()) listed.add(S(r));
  const missing = [...used.values()].filter((r) => !listed.has(S(r)));
  if (!missing.length) return 0;
  if (!props) { props = ctx.obj({}); doc.catalog.set(OCPROPS, props); }
  unshareLayerLists(ctx, props);
  let ocgs = ocgs0;
  if (!ocgs) { ocgs = ctx.obj([]); props.set(N('OCGs'), ocgs); }
  let d = dictAt(props, 'D');
  if (!d) { d = ctx.obj({}); props.set(N('D'), d); }
  if (!d.has(N('BaseState'))) d.set(N('BaseState'), N('ON'));
  let order = listAt(d, 'Order');
  if (!order) { order = ctx.obj([]); d.set(N('Order'), order); }
  // Each sheet's name for its group: its bookmark if it has one, else "Page n".
  const titles = new Map();
  try {
    for (let o = doc.catalog.lookupMaybe(N('Outlines'), PDFDict)?.lookupMaybe(N('First'), PDFDict), k = 0; o && k < 5000; o = o.lookupMaybe(N('Next'), PDFDict), k++) {
      const dest = o.lookup(N('Dest')) || o.lookupMaybe(N('A'), PDFDict)?.lookup(N('D'));
      const pg = dest instanceof PDFArray ? S(dest.get(0)) : null;
      const t = decode(o.lookup(N('Title')));
      if (pg && t && !titles.has(pg)) titles.set(pg, t);
    }
  } catch { /* no usable bookmarks */ }
  const miss = new Set(missing.map(S));
  perPage.forEach(({ page, list }, i) => {
    const add = list.filter((r) => miss.has(S(r)));
    if (!add.length) return;
    add.forEach((r) => { ocgs.push(r); miss.delete(S(r)); });
    order.push(ctx.obj([hexText(titles.get(S(page.ref)) || `Page ${i + 1}`), ...add]));
  });
  return missing.length;
}

// The layer a markup goes on: the very one it came on (see layerFinder), hidden or not. For one that's only
// known by its layer's name (new here, or from an older PlanMark): of the layers with that name (combined sheets each bring their
// own copy of a CAD layer), the one its own page draws with, so turning that sheet's layer off in
// another viewer hides it too; else the first.
function layerOf(refs, it) {
  const own = refs?.own?.(it);
  if (own) return own;
  if (!it?.layer || !refs) return null;
  const all = refs.every?.get(it.layer);
  if (!(all?.length > 1)) return refs.get(it.layer) || null;
  // (some of them on and some off: one that's on, as the markup shows)
  const on = all.filter((r) => !refs.off?.has(String(r)));
  const from = on.length ? on : all;
  const mine = refs.onPage?.[it.page];
  return (mine && from.find((r) => mine.has(String(r)))) || from[0];
}

// The layers each page draws with (its resources, forms in them, and its annotations): [Set(ref text)].
function layersByPage(doc) {
  const ctx = doc.context;
  return doc.getPages().map((page) => {
    const out = new Set();
    const seen = new Set();
    const looked = new Set();
    // A layer, or a membership (/OCMD) of layers: its layers (each membership looked into once).
    const note = (v, depth = 0) => {
      if (!(v instanceof PDFRef || v instanceof PDFDict) || depth > 16) return; // (a membership can be written in place)
      const o = v instanceof PDFRef ? ctx.lookup(v) : v;
      if (o instanceof PDFDict && String(o.get(N('Type'))) === '/OCMD') {
        if (looked.has(v)) return;
        looked.add(v);
        const g0 = o.get(N('OCGs'));
        const g = g0 instanceof PDFRef && ctx.lookup(g0) instanceof PDFArray ? ctx.lookup(g0) : g0;
        if (g instanceof PDFArray) g.asArray().forEach((x) => note(x, depth + 1)); else note(g, depth + 1);
        return;
      }
      if (v instanceof PDFRef) out.add(String(v));
    };
    const walk = (res, depth = 0) => {
      if (!(res instanceof PDFDict) || depth > 12 || seen.has(res)) return;
      seen.add(res);
      try {
        const pr = res.lookupMaybe(N('Properties'), PDFDict);
        if (pr) for (const [, v] of pr.entries()) note(v);
        const xo = res.lookupMaybe(N('XObject'), PDFDict);
        if (xo) for (const [, v] of xo.entries()) {
          const st = ctx.lookup(v);
          if (!(st instanceof PDFStream)) continue;
          note(st.dict.get(N('OC')));
          walk(st.dict.lookupMaybe(N('Resources'), PDFDict), depth + 1);
        }
      } catch { /* a damaged part: skipped */ }
    };
    try { walk(ctx.lookupMaybe(page.node.getInheritableAttribute(N('Resources')), PDFDict)); } catch { /* none */ }
    // And the layers its markups are on.
    try { for (const r of page.node.lookupMaybe(ANNOTS, PDFArray)?.asArray() || []) { const a = ctx.lookup(r); if (a instanceof PDFDict) note(a.get(N('OC'))); } } catch { /* none */ }
    return out;
  });
}

// A layer given with `mixed` ({ visible, print, export }) is several in the file with one name, some on and
// some off, which nobody has switched here: for what's true in it, each stays as the file has it. leaveOut:
// 'Print' or 'Export' (a copy for that): those of them left out of it are off.
// forDrawing: a copy that's only drawn or printed. PDFium shows a layer made only for designing even when
// it's off, so in such a copy a hidden one is made for viewing too.
function applyLayers(doc, { layers = [], items = [], remove = [], rename = [], states = null, leaveOut = null, forDrawing = false } = {}) {
  const ctx = doc.context;
  const asInFile = shownByFile(doc);
  const refs = new Map();
  const removed = new Set();
  const find = layerFinder(doc); // (asked once the layers are renamed)
  refs.own = (it) => { const L = find(it); return L && !removed.has(String(L.ref)) ? L.ref : null; };
  const wanted = [...layers];
  // (a layer only named by markups, not in the layers given: made if the file lacks it, shown; if the
  // file has it, it keeps its own on/off, as in a batch job that gives no layers)
  for (const it of items) if (it.layer && !wanted.some((l) => l.name === it.layer)) wanted.push({ name: it.layer, visible: true, byItems: true });
  let props = doc.catalog.lookupMaybe(OCPROPS, PDFDict);
  if (!props && !wanted.length) return refs;
  if (!props) { props = ctx.obj({}); doc.catalog.set(OCPROPS, props); }
  unshareLayerLists(ctx, props);
  let ocgs = props.lookupMaybe(N('OCGs'), PDFArray);
  if (!ocgs) { ocgs = ctx.obj([]); props.set(N('OCGs'), ocgs); }
  let d = props.lookupMaybe(N('D'), PDFDict);
  if (!d) { d = ctx.obj({}); props.set(N('D'), d); }
  let order = d.lookupMaybe(N('Order'), PDFArray);
  if (!order) { order = ctx.obj([]); d.set(N('Order'), order); }
  const nameOf = (ref) => decode(ctx.lookup(ref, PDFDict)?.get(N('Name'))) || '';
  const sameRef = (a, b) => String(a) === String(b);
  for (const [from, to] of rename) {
    for (let i = 0; i < ocgs.size(); i++) if (nameOf(ocgs.get(i)) === from) ctx.lookup(ocgs.get(i), PDFDict).set(N('Name'), hexText(to));
  }
  // Drop layers deleted in PlanMark (from the list, the panel order and on/off lists).
  if (remove.length) {
    const gone = [];
    for (let i = ocgs.size() - 1; i >= 0; i--) {
      const ref = ocgs.get(i);
      if (remove.includes(nameOf(ref))) { gone.push(ref); removed.add(String(ref)); ocgs.remove(i); }
    }
    const stripped = new Set();
    const strip = (arr) => {
      if (!arr || stripped.has(arr)) return;
      stripped.add(arr);
      for (let i = arr.size() - 1; i >= 0; i--) {
        const v = arr.get(i);
        if (gone.some((g) => sameRef(g, v))) arr.remove(i);
        else { const sub = v instanceof PDFRef ? ctx.lookup(v) : v; if (sub instanceof PDFArray) strip(sub); } // (a sub-list kept as its own object too)
      }
    };
    strip(order);
    strip(d.lookupMaybe(N('ON'), PDFArray));
    strip(d.lookupMaybe(N('OFF'), PDFArray));
  }
  // A name can belong to several OCGs (a layer copied in with each sheet): settings apply to all of them.
  const every = new Map();
  for (let i = 0; i < ocgs.size(); i++) {
    const ref = ocgs.get(i);
    const name = nameOf(ref);
    if (!refs.has(name)) refs.set(name, ref);
    if (!every.has(name)) every.set(name, []);
    every.get(name).push(ref);
  }
  const allOf = (name) => every.get(name) || (refs.has(name) ? [refs.get(name)] : []);
  const inFile = new Set(refs.keys());
  for (const L of wanted) {
    if (refs.has(L.name)) continue;
    const ref = ctx.register(ctx.obj({ Type: 'OCG', Name: hexText(L.name), Intent: [N('View'), N('Design')] }));
    ocgs.push(ref);
    order.push(ref);
    refs.set(L.name, ref);
    every.set(L.name, [ref]);
  }
  const inOrder = new Set();
  const seenOrder = new Set();
  const collect = (arr) => {
    if (!(arr instanceof PDFArray) || seenOrder.has(arr)) return;
    seenOrder.add(arr);
    for (let i = 0; i < arr.size(); i++) { const v = arr.get(i); inOrder.add(String(v)); const sub = v instanceof PDFRef ? ctx.lookup(v) : v; if (sub instanceof PDFArray) collect(sub); }
  };
  collect(order);
  for (const L of wanted) for (const r of allOf(L.name)) if (!inOrder.has(String(r))) { order.push(r); inOrder.add(String(r)); }
  // Visibility: hidden layers go in /OFF (and out of /ON); layers PlanMark doesn't list keep theirs.
  const listed = new Set(wanted.filter((l) => !(l.byItems && inFile.has(l.name))).map((l) => l.name));
  const shown = []; // the layers listed here that are on, and off
  const hidden = [];
  for (const L of wanted) if (listed.has(L.name)) for (const ref of allOf(L.name)) {
    const on = L.mixed?.visible ? asInFile(ref) : !!L.visible;
    const out = leaveOut && L.mixed?.[leaveOut.toLowerCase()] && leftOutOf(ctx.lookup(ref), leaveOut);
    (on && !out ? shown : hidden).push(ref);
  }
  const isHidden = new Set(hidden.map(String));
  const keepOff = [];
  const offArr = d.lookupMaybe(N('OFF'), PDFArray);
  if (offArr) for (let i = 0; i < offArr.size(); i++) { const v = offArr.get(i); if (!listed.has(nameOf(v))) keepOff.push(v); }
  const off = [...keepOff, ...hidden];
  if (off.length) d.set(N('OFF'), ctx.obj(off)); else d.delete(N('OFF'));
  const onArr = d.lookupMaybe(N('ON'), PDFArray);
  if (onArr) for (let i = onArr.size() - 1; i >= 0; i--) if (isHidden.has(String(onArr.get(i)))) onArr.remove(i);
  if (!d.has(N('BaseState'))) d.set(N('BaseState'), N('ON'));
  if (String(d.lookup(N('BaseState'))) !== '/ON') {
    // (layers start off, or unchanged, unless listed in /ON: the shown ones are listed there)
    const onList = d.lookupMaybe(N('ON'), PDFArray) || ctx.obj([]);
    for (const r of shown) if (!onList.asArray().some((v) => sameRef(v, r))) onList.push(r);
    d.set(N('ON'), onList);
  }
  if (forDrawing) { // (every layer that's off now, also those not given here)
    const now = shownByFile(doc);
    for (const ref of ocgs.asArray()) { const o = ctx.lookup(ref); if (o instanceof PDFDict && !now(ref)) forViewingToo(ctx, o); }
  }
  // A default view meant only for design would ignore layers meant for viewing: it's for both.
  const intent = d.lookup(N('Intent'));
  const intents = intent instanceof PDFName ? [intent.asString()] : intent instanceof PDFArray ? intent.asArray().map((x) => ctx.lookup(x)).filter((x) => x instanceof PDFName).map((x) => x.asString()) : null;
  if (intents && !intents.includes('/View') && !intents.includes('/All')) d.set(N('Intent'), ctx.obj([...new Set(['View', ...intents.map((x) => x.replace(/^\//, ''))])].map((x) => N(x))));
  // Locked layers (/D /Locked), and layers left out of printing or exporting: each layer's /Usage, with
  // the /AS rules that make viewers apply them when printing or exporting.
  // (Not for a layer of the file's that only a markup here names: that says nothing about printing it.)
  const listedRefs = wanted.filter((l) => refs.has(l.name) && listed.has(l.name));
  const locked = listedRefs.filter((l) => l.locked).flatMap((l) => allOf(l.name));
  const lockArr = d.lookupMaybe(N('Locked'), PDFArray);
  const keepLock = [];
  if (lockArr) for (let i = 0; i < lockArr.size(); i++) { const v = lockArr.get(i); if (!listed.has(nameOf(v))) keepLock.push(v); }
  if (keepLock.length || locked.length) d.set(N('Locked'), ctx.obj([...keepLock, ...locked])); else d.delete(N('Locked'));
  // Only "leave out" is written (PrintState / ExportState OFF): a layer that prints follows whether it
  // shows, so a layer hidden here isn't printed or exported by other viewers either.
  const printOff = [], exportOff = [], mine = { Print: [], Export: [] };
  for (const L of listedRefs) {
    for (const ref of allOf(L.name)) {
      if (!L.mixed?.print) mine.Print.push(ref);
      if (!L.mixed?.export) mine.Export.push(ref);
      const ocg = ctx.lookup(ref, PDFDict);
      if (!ocg) continue;
      let usage = ocg.lookupMaybe(N('Usage'), PDFDict);
      if (L.print === false || L.export === false) { if (!usage) { usage = ctx.obj({}); ocg.set(N('Usage'), usage); } }
      if (!usage) continue;
      if (L.print === false) { usage.set(N('Print'), ctx.obj({ PrintState: N('OFF') })); printOff.push(ref); } else if (!L.mixed?.print) usage.delete(N('Print'));
      if (L.export === false) { usage.set(N('Export'), ctx.obj({ ExportState: N('OFF') })); exportOff.push(ref); } else if (!L.mixed?.export) usage.delete(N('Export'));
      if (!usage.keys().length) ocg.delete(N('Usage'));
    }
  }
  // The /AS rules: other rules (View, Zoom…) and other layers' print/export kept; these layers' redone.
  const oldAs = d.lookupMaybe(N('AS'), PDFArray);
  const as = [];
  const isMine = (ev, v) => mine[ev.slice(1)].some((m) => sameRef(m, v));
  if (oldAs) for (let i = 0; i < oldAs.size(); i++) {
    const rule = ctx.lookup(oldAs.get(i), PDFDict);
    if (!rule) continue;
    const ev = rule.get(N('Event'))?.asString?.() || String(rule.get(N('Event')) || '');
    if (ev !== '/Print' && ev !== '/Export') { as.push(oldAs.get(i)); continue; }
    const arr = rule.lookupMaybe(N('OCGs'), PDFArray);
    const rest = [];
    if (arr) for (let k = 0; k < arr.size(); k++) if (!isMine(ev, arr.get(k))) rest.push(arr.get(k));
    if (rest.length) { rule.set(N('OCGs'), ctx.obj(rest)); as.push(oldAs.get(i)); }
  }
  if (printOff.length) as.push(ctx.obj({ Event: N('Print'), Category: ctx.obj([N('Print')]), OCGs: ctx.obj(printOff) }));
  if (exportOff.length) as.push(ctx.obj({ Event: N('Export'), Category: ctx.obj([N('Export')]), OCGs: ctx.obj(exportOff) }));
  if (as.length) d.set(N('AS'), ctx.obj(as)); else d.delete(N('AS'));
  // Saved layer states (the Layers panel's picker): alternate configurations, /OCProperties /Configs.
  if (states) {
    const cfgs = states.map((st) => {
      const off = st.off.flatMap(allOf);
      return ctx.obj({ Name: hexText(st.name), BaseState: N('ON'), ...(off.length ? { OFF: ctx.obj(off) } : {}) });
    });
    if (cfgs.length) props.set(N('Configs'), ctx.obj(cfgs)); else props.delete(N('Configs'));
  }
  refs.every = every;
  refs.off = isHidden;
  refs.onPage = layersByPage(doc);
  return refs;
}

// How much drawing each page carries: the compressed size of its content streams plus the form
// XObjects it draws (CAD exports often put the whole sheet in one). Over about 1 MB a page is heavy
// (the idea from Open PDF Studio's progressive-render.js, LGPL: idea only, no code).
export async function pageContentSizes(bytes) {
  try {
    const doc = await readDoc(bytes);
    const ctx = doc.context;
    const len = (o) => { const st = o instanceof PDFRef ? ctx.lookup(o) : o; return st?.getContentsSize?.() ?? st?.contents?.length ?? 0; };
    return doc.getPages().map((page) => {
      let n = 0;
      const c = page.node.get(N('Contents'));
      const arr = c instanceof PDFRef ? ctx.lookup(c) : c;
      if (arr instanceof PDFArray) for (let i = 0; i < arr.size(); i++) n += len(arr.get(i)); else if (c) n += len(c);
      // Forms inside forms too (stitched sheets nest the drawings a few levels deep); each counted once.
      const seen = new Set();
      const walk = (res, depth) => {
        const xo = res?.lookupMaybe(N('XObject'), PDFDict);
        if (!xo || depth > 8) return;
        for (const [, ref] of xo.entries()) {
          const key = String(ref);
          if (ref instanceof PDFRef && seen.has(key)) continue;
          seen.add(key);
          const st = ref instanceof PDFRef ? ctx.lookup(ref) : ref;
          if (String(st?.dict?.get(N('Subtype'))) !== '/Form') continue;
          n += len(st);
          walk(st.dict.lookupMaybe(N('Resources'), PDFDict), depth + 1);
        }
      };
      walk(page.node.Resources(), 0);
      return n;
    });
  } catch { return []; }
}

// The layers' Lock / Print / Export settings and saved layer states, as the PDF has them.
export async function readLayerProps(bytes) {
  const out = { props: new Map(), states: [] };
  try {
    const doc = await readDoc(bytes);
    const ctx = doc.context;
    const props = doc.catalog.lookupMaybe(OCPROPS, PDFDict);
    if (!props) return out;
    const nameOf = (ref) => decode(ctx.lookup(ref, PDFDict)?.get(N('Name'))) || '';
    const ocgs = props.lookupMaybe(N('OCGs'), PDFArray);
    const d = props.lookupMaybe(N('D'), PDFDict);
    const lockArr = d?.lookupMaybe(N('Locked'), PDFArray);
    const locked = new Set();
    for (let i = 0; i < (lockArr?.size() || 0); i++) locked.add(nameOf(lockArr.get(i)));
    for (let i = 0; i < (ocgs?.size() || 0); i++) {
      const ocg = ctx.lookupMaybe(ocgs.get(i), PDFDict); // (one damaged entry doesn't stop the rest)
      const name = nameOf(ocgs.get(i));
      const usage = ocg?.lookupMaybe(N('Usage'), PDFDict);
      const state = (k, s) => String(usage?.lookupMaybe(N(k), PDFDict)?.get(N(s)) || '') !== '/OFF';
      const now = { print: state('Print', 'PrintState'), export: state('Export', 'ExportState') };
      // Several with one name: it prints if any of them does; mixed: not all the same.
      const had = out.props.get(name);
      const mixed = { print: !!had && (had.mixed.print || had.print !== now.print), export: !!had && (had.mixed.export || had.export !== now.export) };
      out.props.set(name, { locked: locked.has(name), print: now.print || !!had?.print, export: now.export || !!had?.export, mixed });
    }
    const cfgs = props.lookupMaybe(N('Configs'), PDFArray);
    for (let i = 0; i < (cfgs?.size() || 0); i++) {
      const c = cfgs.lookupMaybe(i, PDFDict);
      if (!c) continue;
      const names = (k) => { const a = c.lookupMaybe(N(k), PDFArray); const o = []; for (let j = 0; j < (a?.size() || 0); j++) o.push(nameOf(a.get(j))); return o; };
      // A state that starts with every layer off lists the ones it shows (/ON): the rest are off.
      const base = String(c.lookup(N('BaseState')) || '/ON');
      const on = new Set(names('ON'));
      const off = base === '/OFF' ? [...new Set((ocgs?.asArray() || []).map(nameOf))].filter((n) => !on.has(n)) : names('OFF');
      out.states.push({ name: decode(c.get(N('Name'))) || `State ${i + 1}`, off });
    }
  } catch { /* unreadable: defaults */ }
  return out;
}

// A copy of the PDF that opens with these layers shown or hidden (its /OCProperties /D), for the
// Mac or Windows drawing engine, which can't hide layers itself but does follow the PDF's own settings.
export async function withLayerStates(bytes, layers, rename = []) {
  const doc = await PDFDocument.load(bytes, { updateMetadata: false, ignoreEncryption: true });
  applyLayers(doc, { layers, rename, forDrawing: true });
  return doc.save({ objectsPerTick: 2000 });
}

// Names of layers that the pages' own drawing uses (CAD layers), as opposed to markup-only layers.
export async function contentLayerNames(bytes) {
  const out = new Set();
  try {
    const doc = await readDoc(bytes);
    const ctx = doc.context;
    const props = doc.catalog.lookupMaybe(OCPROPS, PDFDict);
    if (!props) return out;
    const nameByRef = new Map();
    const ocgs = props.lookupMaybe(N('OCGs'), PDFArray);
    for (let i = 0; i < (ocgs?.size() || 0); i++) nameByRef.set(String(ocgs.get(i)), decode(ctx.lookup(ocgs.get(i), PDFDict)?.get(N('Name'))) || '');
    const looked = new Set(); // memberships looked into (one that names itself can't loop)
    const note = (v, depth = 0) => {
      if (!v || depth > 16) return;
      const dict = v instanceof PDFRef ? ctx.lookup(v) : v;
      if (nameByRef.has(String(v))) { out.add(nameByRef.get(String(v))); return; }
      // A copy of a layer (sheets combined into one set): the same layer, by its name.
      if (dict instanceof PDFDict && dict.lookupMaybe(N('Type'), PDFName)?.asString() === '/OCG') { const nm = decode(dict.get(N('Name'))); if (nm) out.add(nm); return; }
      if (dict instanceof PDFDict) { // an OCMD: { OCGs: ref | [refs] }
        if (v instanceof PDFRef) { if (looked.has(String(v))) return; looked.add(String(v)); }
        const g0 = dict.get(N('OCGs'));
        const g = g0 instanceof PDFRef && ctx.lookup(g0) instanceof PDFArray ? ctx.lookup(g0) : g0;
        if (g instanceof PDFArray) for (let i = 0; i < g.size(); i++) note(g.get(i), depth + 1);
        else if (g) note(g, depth + 1);
      }
    };
    // Every resource dictionary the pages draw with, however deeply forms are nested (CAD exports
    // with xrefs nest them many levels), and the patterns' too. One bad part doesn't stop the rest.
    const seen = new Set();
    const walk = (res) => {
      if (!(res instanceof PDFDict)) return;
      try {
        const pr = res.lookupMaybe(N('Properties'), PDFDict);
        if (pr) for (const [, v] of pr.entries()) note(v);
      } catch { /* skip */ }
      for (const key of ['XObject', 'Pattern']) {
        let xo = null;
        try { xo = res.lookupMaybe(N(key), PDFDict); } catch { /* skip */ }
        if (xo) for (const [, ref] of xo.entries()) {
          if (seen.has(String(ref))) continue;
          seen.add(String(ref));
          try {
            const st = ctx.lookup(ref);
            const dict = st?.dict || (st instanceof PDFDict ? st : null);
            if (!dict) continue;
            note(dict.get(N('OC')));
            walk(dict.lookupMaybe(N('Resources'), PDFDict));
          } catch { /* skip */ }
        }
      }
    };
    for (const page of doc.getPages()) { try { walk(page.node.Resources()); } catch { /* skip */ } }
  } catch { /* unreadable: treat every layer as a markup layer */ }
  return out;
}

// ---------- flatten / unflatten ----------
//
// Flattening draws markups into the page's own content, so every viewer shows them and they can no
// longer be selected or edited as annotations. Each flatten adds one content stream to the page and
// records it under /PMFlat (with the markups' data, if unflattening is allowed) so PlanMark can take
// that stream back out and restore the markups later.

const PMFLAT = PDFName.of('PMFlat');

function contentsArray(node) {
  const c = node.get(PDFName.of('Contents'));
  if (c instanceof PDFArray) return c;
  // An array kept as its own object (Acrobat and others do): its streams, in a list of the page's own
  // (never a list holding a list, which the standard doesn't allow).
  const looked = c instanceof PDFRef ? node.context.lookup(c) : null;
  const arr = node.context.obj(looked instanceof PDFArray ? looked.asArray() : c ? [c] : []);
  node.set(PDFName.of('Contents'), arr);
  return arr;
}

// A markup, not a pop-up note or a reply (/IRT alone: a group's members point at their lead with /IRT
// too, and /RT /Group; those are markups).
const meltedMarkup = (d) => d instanceof PDFDict && String(d.get(N('Subtype'))) !== '/Popup' && (!d.has(N('IRT')) || isGroupLink(d));
// An annotation's drawing as a viewer draws it on the page: its normal appearance (the one its /AS
// names, for one with states) and the matrix putting its box on the annotation's /Rect (ISO 32000
// 12.5.5). None for pop-up notes, replies (drawn as icons of their own, not flattened) and markups
// with no drawing.
function meltedDrawing(d) {
  if (!meltedMarkup(d)) return null;
  const apd = d.lookupMaybe(N('AP'), PDFDict);
  let apRef = apd?.get(N('N'));
  let ap = apRef && d.context.lookup(apRef);
  if (ap instanceof PDFDict) { apRef = ap.get(d.get(N('AS'))); ap = apRef && d.context.lookup(apRef); }
  if (!(ap instanceof PDFStream) || !(apRef instanceof PDFRef)) return null;
  const num = (a, i, dflt) => { const v = a?.lookupMaybe(i, PDFNumber); return v ? v.asNumber() : dflt; };
  const bb = ap.dict.lookupMaybe(N('BBox'), PDFArray);
  const R = d.lookupMaybe(N('Rect'), PDFArray);
  if (!bb || !R) return null;
  const mx = ap.dict.lookupMaybe(N('Matrix'), PDFArray);
  const M = [0, 1, 2, 3, 4, 5].map((i) => num(mx, i, [1, 0, 0, 1, 0, 0][i]));
  const corners = [[num(bb, 0), num(bb, 1)], [num(bb, 2), num(bb, 1)], [num(bb, 2), num(bb, 3)], [num(bb, 0), num(bb, 3)]]
    .map(([x, y]) => [M[0] * x + M[2] * y + M[4], M[1] * x + M[3] * y + M[5]]);
  const tx = corners.map((c) => c[0]); const ty = corners.map((c) => c[1]);
  const [x0, x1, y0, y1] = [Math.min(...tx), Math.max(...tx), Math.min(...ty), Math.max(...ty)];
  const [r0, r1, r2, r3] = [num(R, 0), num(R, 1), num(R, 2), num(R, 3)];
  const rx0 = Math.min(r0, r2); const ry0 = Math.min(r1, r3);
  if (!(x1 - x0) || !(y1 - y0)) return null;
  const sx = (Math.abs(r2 - r0)) / (x1 - x0); const sy = (Math.abs(r3 - r1)) / (y1 - y0);
  return { ap, apRef, m: [sx, 0, 0, sy, rx0 - sx * x0, ry0 - sy * y0] };
}
// A name for an XObject of the page not taken yet: base, base1, base2… (as Bluebeam names its own).
function freeXObjectName(node, base) {
  const res = node.Resources() || (node.set(N('Resources'), node.context.obj({})), node.Resources());
  let x = res.lookupMaybe(N('XObject'), PDFDict);
  if (!x) { x = node.context.obj({}); res.set(N('XObject'), x); }
  for (let i = 0; ; i++) { const n = i ? `${base}${i}` : base; if (!x.has(N(n))) return n; }
}
// items: markups to flatten (any pages). all: every item (needed for measurement labels).
// updateFieldAppearances: false for a print whose form couldn't be drawn in (see printPdf), so
// saving doesn't try again what failed.
// pageOf: the page of the PDF a markup goes on, from its own page number (a page copied out of its
// document on its own, say: the markups keep their numbers, which measurements and legends go by).
// skipped: an array that gets 'StampArtwork' for each stamp whose artwork couldn't be put in (it's
// left out of the page otherwise without a word: a Snapshot then falls back to its picture).
// reportPages: only stamps on these pages (of the PDF) are told of, as when printing some pages.
export async function flattenItems(baseBytes, items, all, { keepData = true, getAsset, layers, renameLayers, updateFieldAppearances = true, pageOf = null, skipped = null, reportPages = null, looks, leaveOut = null } = {}) {
  const doc = await PDFDocument.load(baseBytes, { updateMetadata: false });
  const ctx = doc.context;
  setExportShown(ctx, layers, doc, { rename: renameLayers, leaveOut }); // (no layers given, as in a batch: the file's own)
  const res = await makeRes(doc, items, getAsset, looks);
  const told = reportPages && new Set(reportPages);
  for (const it of items) if (it.type === 'stamp' && it.kind !== 'text' && it.asset && !it.hidden && !res.xobjs.has(it.asset) && (!told || told.has(pageOf ? pageOf(it.page) : it.page))) skipped?.push('StampArtwork');
  const layerRefs = applyLayers(doc, { layers, items, rename: renameLayers, leaveOut });
  const pages = doc.getPages();
  if (all && !pageOf) setPageCount(all, pages.length); // (with pageOf, the pages here aren't all the document's)
  const byPage = new Map();
  for (const it of items) {
    const pi = pageOf ? pageOf(it.page) : it.page;
    if (!pages[pi] || it.type === 'viewport' || (it.type === 'link' && !linkVisible(it)) || it.type === 'field') continue;
    if (!byPage.has(pi)) byPage.set(pi, []);
    byPage.get(pi).push(it);
  }
  // With unflattening allowed, the markups also go in as annotations kept inside the flattened drawing,
  // the way Bluebeam keeps them (see meltedOn), so Bluebeam's Unflatten brings them back too.
  const melted = new Map(); // page index -> the annotations kept in its flattened drawing
  if (keepData) {
    const at = (it) => (pageOf ? { ...it, page: pageOf(it.page) } : it);
    const index = new Map(pages.map((p, i) => [p, i]));
    try {
      res.dr = drPlan(doc);
      writeMarkupAnnots(doc, res, [...byPage.values()].flat().map(at), layerRefs, {
        items: pageOf ? all.map(at) : all,
        add: (page, ref) => { const pi = index.get(page); if (!melted.has(pi)) melted.set(pi, []); melted.get(pi).push(ref); },
      });
    } catch (err) { console.warn('Flatten: markups not kept for Bluebeam', err); melted.clear(); } // (PlanMark's own record still is)
  }
  for (const [pi, list] of byPage) {
    const page = pages[pi];
    const rot = page.getRotation().angle;
    const ops = [];
    const names = [];
    // Kept for Bluebeam: the drawing is the annotations' own drawings, each named as Bluebeam names
    // them (BBA, BBA1…), which is what Bluebeam's Unflatten takes out of the page (a drawing of
    // anything else stays, so the markups would show twice).
    if (melted.get(pi)?.length) {
      for (const ref of melted.get(pi)) {
        const d = ctx.lookup(ref);
        const drawn = d instanceof PDFDict && meltedDrawing(d);
        if (!drawn) continue;
        if (d.get(N('OC'))) drawn.ap.dict.set(N('OC'), d.get(N('OC')));
        const name = freeXObjectName(page.node, 'BBA');
        page.node.Resources().lookupMaybe(N('XObject'), PDFDict).set(N(name), drawn.apRef);
        names.push(N(name));
        ops.push(pushGraphicsState(), concatTransformationMatrix(...drawn.m), drawObject(name), popGraphicsState());
      }
    } else for (const it of list) {
      const { ap } = appearance(ctx, res, it, rot, all, undefined, layerOf(layerRefs, it));
      // A flattened markup keeps its layer: the drawing's form XObject carries /OC (and its drawing
      // is marked as on the layer).
      if (layerOf(layerRefs, it)) ctx.lookup(ap).dict.set(N('OC'), layerOf(layerRefs, it));
      const name = page.node.newXObject('PMFlat', ap);
      names.push(name);
      ops.push(pushGraphicsState(), drawObject(name), popGraphicsState());
    }
    // Isolate the page's existing content so leftover graphics state can't shift our drawing.
    const before = ctx.register(ctx.contentStream([pushGraphicsState()]));
    const after = ctx.register(ctx.contentStream([popGraphicsState()]));
    page.node.wrapContentStreams(before, after);
    const stream = ctx.contentStream(ops);
    if (melted.get(pi)?.length) { stream.dict.set(BBTYPE, N('Melted')); stream.dict.set(ANNOTS, ctx.obj(melted.get(pi))); }
    const streamRef = ctx.register(stream);
    contentsArray(page.node).push(streamRef);
    const record = ctx.obj({
      Content: streamRef,
      Names: names,
      ...(keepData ? { Items: hexText(JSON.stringify(list.map(({ page: _p, layerKey: _k, ...rest }) => rest))) } : {}),
    });
    const existing = page.node.lookupMaybe(PMFLAT, PDFArray);
    if (existing) existing.push(record); else page.node.set(PMFLAT, ctx.obj([record]));
  }
  if (keepData) storeAssets(doc, res, items, getAsset);
  return doc.save({ updateFieldAppearances });
}

// Bluebeam's flattened markups that can be unflattened (Flatten with "Allow Markup Recovery"): a content
// stream of the page marked /BBType /Melted, drawing the markups, with their annotations, as they were,
// in its /Annots. Bluebeam's Unflatten takes that stream out and puts the annotations back on the page.
// PlanMark's flatten writes the same (beside its own /PMFlat record), so either app can unflatten.
const BBTYPE = PDFName.of('BBType');
function contentRefs(node) {
  const c = node.get(PDFName.of('Contents'));
  const looked = c instanceof PDFRef ? node.context.lookup(c) : c;
  return looked instanceof PDFArray ? looked.asArray() : c ? [c] : [];
}
function meltedOn(node) {
  const out = [];
  for (const ref of contentRefs(node)) {
    const st = ref instanceof PDFRef ? node.context.lookup(ref) : ref;
    if (!(st instanceof PDFStream) || String(st.dict.get(BBTYPE)) !== '/Melted') continue;
    const annots = st.dict.lookupMaybe(ANNOTS, PDFArray);
    if (annots?.size()) out.push({ ref, stream: st, annots });
  }
  return out;
}
// The markups (not their pop-up notes or replies; a group's members each) among a flattened drawing's annotations.
function meltedMarkups(annots) {
  let n = 0;
  for (let i = 0; i < annots.size(); i++) if (meltedMarkup(annots.lookupMaybe(i, PDFDict))) n++;
  return n;
}
// A PlanMark record whose flattened drawing is still on the page. Gone (Bluebeam unflattened it, or the
// page's content was rewritten), its markups are already back or can't be taken out: it's dropped.
const liveRecord = (rec, refs) => refs.has(String(rec.get(PDFName.of('Content'))));
// The XObject names a flattened drawing draws (only its own: Bluebeam's BBA…, PlanMark's PMFlat…).
function drawnNames(st) {
  let txt = '';
  try { txt = new TextDecoder('latin1').decode(st instanceof PDFRawStream ? decodePDFRawStream(st).decode() : st.getUnencodedContents()); } catch { return []; }
  return [...txt.matchAll(/\/((?:BBA|PMFlat)[^\s/[\]()<>{}%]*)\s+Do\b/g)].map((m) => m[1]);
}

// Removes flattened content from the given pages and returns the restored markups: PlanMark's own
// (from its /PMFlat record) and Bluebeam's (melted: its annotations are put back on the page, to be
// read as the page's markups; how many in `melted`). Content flattened without unflattening allowed
// stays in place. ids: the PlanMark ids among the annotations put back (a markup's, a symbol's), so
// only those are taken from the page as PlanMark markups.
export async function unflattenPages(baseBytes, pageIndices) {
  const doc = await PDFDocument.load(baseBytes, { updateMetadata: false });
  const pages = doc.getPages();
  const restored = [];
  const ids = new Set();
  let melted = 0;
  for (const pi of pageIndices) {
    const node = pages[pi]?.node;
    if (!node) continue;
    const records = node.lookupMaybe(PMFLAT, PDFArray);
    const refs = new Set(contentRefs(node).map(String));
    const keep = [];
    for (let i = 0; i < (records?.size() || 0); i++) {
      const rec = records.lookupMaybe(i, PDFDict);
      if (!rec || !liveRecord(rec, refs)) continue; // a damaged or spent record: dropped, the others still come back
      const json = decode(rec.lookup(PDFName.of('Items')));
      if (!json) { keep.push(rec); continue; }
      const ref = rec.get(PDFName.of('Content'));
      const layerFor = flatLayers(doc, node, rec);
      const contents = contentsArray(node);
      for (let k = contents.size() - 1; k >= 0; k--) if (String(contents.get(k)) === String(ref)) contents.remove(k); // (the same object, however it was read)
      const xobjs = node.Resources()?.lookupMaybe(PDFName.of('XObject'), PDFDict);
      const names = rec.lookupMaybe(PDFName.of('Names'), PDFArray);
      if (xobjs && names) for (let k = 0; k < names.size(); k++) xobjs.delete(names.get(k));
      try { JSON.parse(json).forEach((x, k, all) => { const it = { ...x, page: pi }; putLayer(it, layerFor(it, k, all.length), doc, node); restored.push(it); }); } catch { /* damaged record */ }
    }
    if (keep.length) node.set(PMFLAT, doc.context.obj(keep)); else node.delete(PMFLAT);
    // Bluebeam's (and any PlanMark one without a record of its own left): the drawing out, the
    // annotations (with their pop-up notes) back on the page.
    for (const m of meltedOn(node)) {
      const contents = contentsArray(node);
      for (let k = contents.size() - 1; k >= 0; k--) if (String(contents.get(k)) === String(m.ref)) contents.remove(k);
      const xobjs = node.Resources()?.lookupMaybe(PDFName.of('XObject'), PDFDict);
      if (xobjs) for (const n of drawnNames(m.stream)) xobjs.delete(PDFName.of(n));
      let annots = node.lookupMaybe(ANNOTS, PDFArray);
      if (!annots) { annots = doc.context.obj([]); node.set(ANNOTS, annots); }
      const on = new Set(annots.asArray().map(String));
      const put = (r) => { if (r instanceof PDFRef && !on.has(String(r))) { on.add(String(r)); annots.push(r); } };
      for (let i = 0; i < m.annots.size(); i++) {
        const r = m.annots.get(i);
        const d = m.annots.lookupMaybe(i, PDFDict);
        if (!d) continue;
        d.set(PDFName.of('P'), pages[pi].ref);
        put(r instanceof PDFRef ? r : doc.context.register(d)); // (one kept in the list itself: given its own object)
        put(d.get(PDFName.of('Popup')));
        try { const it = d.has(PM) && JSON.parse(decode(d.lookup(PM))); if (it) for (const id of [it.id, it.symPart?.of, it.symbol?.id]) if (id) ids.add(String(id)); } catch { /* damaged: read as another app's */ }
      }
      melted += meltedMarkups(m.annots);
    }
  }
  return { bytes: await doc.save(), items: restored, melted, ids: [...ids] };
}

// Number of markups that can be unflattened on each page: { pageIndex: count }. PlanMark's own (from
// its records) and Bluebeam's (melted), each flattened drawing counted once.
export async function countFlattened(bytes) {
  const counts = {};
  try {
    const doc = await readDoc(bytes);
    doc.getPages().forEach((page, pi) => {
      const refs = new Set(contentRefs(page.node).map(String));
      const records = page.node.lookupMaybe(PMFLAT, PDFArray);
      const ours = new Set();
      let n = 0;
      for (let i = 0; i < (records?.size() || 0); i++) {
        const rec = records.lookupMaybe(i, PDFDict);
        if (!rec || !liveRecord(rec, refs)) continue;
        const json = decode(rec.lookup(PDFName.of('Items')));
        try { if (json) { n += JSON.parse(json).length; ours.add(String(rec.get(PDFName.of('Content')))); } } catch { /* ignore */ }
      }
      for (const m of meltedOn(page.node)) if (!ours.has(String(m.ref))) n += meltedMarkups(m.annots);
      if (n) counts[pi] = n;
    });
  } catch { /* encrypted or unreadable */ }
  return counts;
}

// ---------- OCR text layer ----------
//
// Recognized text is written as invisible text (rendering mode 3) positioned over the scanned image,
// the way Acrobat/Bluebeam "make searchable" works, so the PDF is searchable and selectable in any
// viewer. Each page's OCR stream is recorded under /PMOcr and replaced if OCR is run again.

const PMOCR = PDFName.of('PMOcr');

// pages: { pageIndex: [{ s, quad: [bl, br, tr, tl] }] } in PDF space.
export async function addOcrText(baseBytes, pages) {
  const doc = await PDFDocument.load(baseBytes, { updateMetadata: false });
  const ctx = doc.context;
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const all = doc.getPages();
  for (const [key, lines] of Object.entries(pages)) {
    const page = all[+key];
    if (!page) continue;
    removeOcr(page.node);
    const ops = [pushGraphicsState(), beginText(), setTextRenderingMode(TextRenderingMode.Invisible)];
    for (const ln of lines) {
      const text = sanitizeText(ln.s).replace(/\n/g, ' ');
      const [bl, br, , tl] = ln.quad;
      const len = Math.hypot(br[0] - bl[0], br[1] - bl[1]);
      const h = Math.hypot(tl[0] - bl[0], tl[1] - bl[1]);
      if (!text || len < 0.5 || h < 0.5) continue;
      const u = [(br[0] - bl[0]) / len, (br[1] - bl[1]) / len];
      const v = [(tl[0] - bl[0]) / h, (tl[1] - bl[1]) / h];
      // The text's selection box (baseline - 0.2 × size to + 0.85 × size, as highlights draw it) fills the
      // line's box exactly, so highlights cover the letters (see inkBox in ocr.js).
      const size = h / 1.05;
      const k = len / (font.widthOfTextAtSize(text, size) || 1); // stretch to the line's width
      const base = [bl[0] + v[0] * size * 0.2, bl[1] + v[1] * size * 0.2];
      ops.push(setFontAndSize('PMOcrHelv', size), setTextMatrix(u[0] * k, u[1] * k, v[0], v[1], base[0], base[1]),
        showText(font.encodeText(text)));
    }
    ops.push(endText(), popGraphicsState());
    const res = page.node.normalizedEntries().Resources;
    let fonts = res.lookupMaybe(PDFName.of('Font'), PDFDict);
    if (!fonts) { fonts = ctx.obj({}); res.set(PDFName.of('Font'), fonts); }
    // Its own name: a page's /Helv may be another font (a CAD or form font), used by its text.
    fonts.set(PDFName.of('PMOcrHelv'), font.ref);
    const before = ctx.register(ctx.contentStream([pushGraphicsState()]));
    const after = ctx.register(ctx.contentStream([popGraphicsState()]));
    page.node.wrapContentStreams(before, after);
    const ref = ctx.register(ctx.contentStream(ops));
    contentsArray(page.node).push(ref);
    page.node.set(PMOCR, ctx.obj({ Content: ref, Lines: lines.length }));
  }
  return doc.save();
}

function removeOcr(node) {
  const rec = node.lookupMaybe(PMOCR, PDFDict);
  if (!rec) return;
  const ref = rec.get(PDFName.of('Content'));
  const contents = contentsArray(node);
  for (let k = contents.size() - 1; k >= 0; k--) if (String(contents.get(k)) === String(ref)) contents.remove(k); // (the same object, however it was read)
  node.delete(PMOCR);
}
