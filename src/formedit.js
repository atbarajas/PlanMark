// Editing a PDF's form fields in place: position and size, name, tooltip, font, size (or auto),
// color, alignment, border and fill, multi-line, character limit, read-only and required, choices.
//
// The field is changed where it is, never rebuilt, so whatever else the form carries (scripts that
// format dates or add up totals, tab order, field hierarchy) stays. A widget is found by its object
// number, which PDF.js reports as the annotation id ("12R").
//
// Fonts: a standard PDF font or a font installed on the Mac is put in the form's font resources
// (AcroForm /DR) and named in the field's /DA, so any PDF app typing into the field uses it; the
// field's look (/AP) is redrawn with it, so every PDF app shows the change, including ones that
// never redraw fields themselves. A field that keeps a font PlanMark can't draw with (an embedded
// subset) gets a look in the closest standard font and is also marked for viewers that can to
// redraw it in its own font (/NeedAppearances).
import {
  PDFDocument, PDFName, PDFDict, PDFRef, PDFString, PDFHexString, PDFArray, PDFNumber, StandardFonts,
  PDFTextField, PDFCheckBox, PDFRadioGroup, PDFDropdown, PDFOptionList, PDFSignature, TextAlignment,
} from '../vendor/pdf-lib.esm.min.js';
import '../vendor/fontkit.umd.min.js';

const { fontkit } = self;

export const STANDARD_FIELD_FONTS = [
  ['Helvetica', 'Helvetica'], ['Helvetica-Bold', 'Helvetica Bold'], ['Helvetica-Oblique', 'Helvetica Italic'], ['Helvetica-BoldOblique', 'Helvetica Bold Italic'],
  ['Times-Roman', 'Times'], ['Times-Bold', 'Times Bold'], ['Times-Italic', 'Times Italic'], ['Times-BoldItalic', 'Times Bold Italic'],
  ['Courier', 'Courier'], ['Courier-Bold', 'Courier Bold'], ['Courier-Oblique', 'Courier Italic'], ['Courier-BoldOblique', 'Courier Bold Italic'],
];
const STD_NAMES = new Set(Object.values(StandardFonts));
// The short names Acrobat puts in /DR for the standard fonts.
const ALIASES = { Helv: 'Helvetica', HeBo: 'Helvetica-Bold', TiRo: 'Times-Roman', TiBo: 'Times-Bold', Cour: 'Courier', CoBo: 'Courier-Bold' };

// "/Helv 0 Tf 0 g" → { key, size, color: [r, g, b] }
export function parseDA(da = '') {
  const out = { key: null, size: null, color: null };
  const tf = da.match(/\/([^\s/]+)\s+([\d.]+)\s+Tf/);
  if (tf) { out.key = tf[1]; out.size = +tf[2]; }
  const rg = da.match(/([\d.]+)\s+([\d.]+)\s+([\d.]+)\s+rg/);
  const g = da.match(/(?:^|\s)([\d.]+)\s+g(?:\s|$)/);
  const k = da.match(/([\d.]+)\s+([\d.]+)\s+([\d.]+)\s+([\d.]+)\s+k/);
  if (rg) out.color = [+rg[1], +rg[2], +rg[3]];
  else if (k) out.color = [0, 1, 2].map((i) => (1 - +k[i + 1]) * (1 - +k[4]));
  else if (g) out.color = [+g[1], +g[1], +g[1]];
  return out;
}
const daString = (key, size, color) => `/${key} ${+(+size).toFixed(2)} Tf ${(color || [0, 0, 0]).map((v) => +v.toFixed(3)).join(' ')} rg`;

export function refFromId(id) {
  const m = /^(\d+)R(\d*)$/.exec(id || '');
  return m ? PDFRef.of(+m[1], m[2] ? +m[2] : 0) : null;
}

// The pdf-lib field and widget for a PDF.js annotation id.
function findWidget(doc, id) {
  const ref = refFromId(id);
  const dict = ref && doc.context.lookup(ref);
  if (!(dict instanceof PDFDict)) return null;
  const form = doc.getForm();
  let fields = [];
  try { fields = form.getFields(); } catch { /* broken form */ }
  for (const field of fields) {
    const widgets = field.acroField.getWidgets();
    const i = widgets.findIndex((w) => w.dict === dict);
    if (i >= 0) return { form, field, widget: widgets[i], index: i, widgets, ref };
  }
  return null;
}

function formDR(doc) {
  const acro = doc.catalog.getOrCreateAcroForm();
  let dr = acro.dict.lookupMaybe(PDFName.of('DR'), PDFDict);
  if (!dr) { dr = doc.context.obj({}); acro.dict.set(PDFName.of('DR'), dr); }
  let fonts = dr.lookupMaybe(PDFName.of('Font'), PDFDict);
  if (!fonts) { fonts = doc.context.obj({}); dr.set(PDFName.of('Font'), fonts); }
  return { acro, fonts };
}

// The font a /DA key names: in the form's resources, or (Bluebeam does this) only in the field's
// own appearance's resources. Returns the font dictionary's ref or dict, or null.
function fontEntry(doc, key, widgets = []) {
  const { fonts } = formDR(doc);
  if (fonts.has(PDFName.of(key))) return fonts.get(PDFName.of(key));
  for (const w of widgets) {
    const n = w.dict.lookupMaybe(PDFName.of('AP'), PDFDict)?.lookup(PDFName.of('N'));
    const res = n?.dict?.lookupMaybe?.(PDFName.of('Resources'), PDFDict);
    const f = res?.lookupMaybe(PDFName.of('Font'), PDFDict);
    if (f?.has(PDFName.of(key))) return f.get(PDFName.of(key));
  }
  return null;
}

// The base font named by a /DA key ("Helvetica", "ABCDEF+ArialMT"…).
function baseFontOf(doc, key, widgets) {
  if (!key) return null;
  const e = fontEntry(doc, key, widgets);
  const f = e && doc.context.lookup(e);
  const bf = f instanceof PDFDict ? f.lookupMaybe(PDFName.of('BaseFont'), PDFName)?.asString?.()?.slice(1) : null;
  return bf || ALIASES[key] || (STD_NAMES.has(key) ? key : null);
}
const standardFor = (base) => {
  if (!base) return null;
  const n = base.replace(/^[A-Z]{6}\+/, '');
  if (STD_NAMES.has(n)) return n;
  return { Arial: 'Helvetica', ArialMT: 'Helvetica', 'Arial-BoldMT': 'Helvetica-Bold', TimesNewRoman: 'Times-Roman', TimesNewRomanPSMT: 'Times-Roman', CourierNew: 'Courier', CourierNewPSMT: 'Courier' }[n] || null;
};

// What the editor shows for a field: { font (base font name), fontKey, size (0 = auto), color,
// tooltip, border, fill, borderWidth }.
export async function readFieldStyle(bytes, id) {
  const doc = await PDFDocument.load(bytes, { updateMetadata: false });
  const hit = findWidget(doc, id);
  if (!hit) return null;
  const { field, widget } = hit;
  const da = parseDA(widget.getDefaultAppearance?.() || field.acroField.getDefaultAppearance?.() || '');
  const mk = widget.getAppearanceCharacteristics();
  const tu = field.acroField.dict.lookup(PDFName.of('TU'));
  return {
    font: baseFontOf(doc, da.key, field.acroField.getWidgets()), fontKey: da.key, size: da.size ?? 0, color: da.color || [0, 0, 0],
    tooltip: tu instanceof PDFString || tu instanceof PDFHexString ? tu.decodeText() : '',
    border: mk?.getBorderColor?.() || null, fill: mk?.getBackgroundColor?.() || null,
    borderWidth: widget.getBorderStyle?.()?.getWidth?.() ?? 1,
  };
}

// Puts a font in the form's resources and returns { key, font } (font = pdf-lib font for drawing).
async function addFont(doc, spec, fontBytes) {
  const { fonts } = formDR(doc);
  let font;
  if (spec.std) font = await doc.embedFont(spec.std);
  else {
    doc.registerFontkit(fontkit);
    font = await doc.embedFont(fontBytes, { subset: false }); // all letters: people type anything later
  }
  let key = spec.std ? `PM${spec.std.replace(/[^A-Za-z]/g, '')}` : `PMF${(spec.ps || 'Font').replace(/[^A-Za-z0-9]/g, '').slice(0, 24)}`;
  for (let n = 2; fonts.has(PDFName.of(key)) && fonts.get(PDFName.of(key)) !== font.ref; n++) key = `${key.replace(/\d+$/, '')}${n}`;
  fonts.set(PDFName.of(key), font.ref);
  return { key, font };
}

const closestStandard = (n) => {
  const bold = /bold|black|heavy|semibold|demi/i.test(n);
  const italic = /italic|oblique/i.test(n);
  const fam = /courier|mono|consol|menlo/i.test(n) ? 'Courier' : /times|serif|roman|georgia|garamond/i.test(n) && !/sans/i.test(n) ? 'Times' : 'Helvetica';
  if (fam === 'Times') return bold && italic ? 'Times-BoldItalic' : bold ? 'Times-Bold' : italic ? 'Times-Italic' : 'Times-Roman';
  return `${fam}${bold && italic ? '-BoldOblique' : bold ? '-Bold' : italic ? '-Oblique' : ''}`;
};

const isTextLike = (f) => f instanceof PDFTextField || f instanceof PDFDropdown || f instanceof PDFOptionList;

// Applies a style to a field (all its widgets): { font: {std}|{ps}, size (0 = auto), color,
// align, border: [r,g,b]|null, fill: [r,g,b]|null, borderWidth } — keys left out stay as they are.
async function styleField(doc, field, style, fontBytes) {
  const acro = field.acroField;
  const widgets = acro.getWidgets();
  const cur = parseDA(widgets[0]?.getDefaultAppearance?.() || acro.getDefaultAppearance?.() || '');
  let key = cur.key || 'Helv';
  let drawFont = null;
  if (style.font) ({ key, font: drawFont } = await addFont(doc, style.font, fontBytes));
  else {
    // A font named in /DA but missing from /DR (pdf-lib and Bluebeam leave these): add it, so other
    // apps can find it.
    const { fonts } = formDR(doc);
    const std = ALIASES[key] || (STD_NAMES.has(key) ? key : null);
    if (!fonts.has(PDFName.of(key))) {
      const own = fontEntry(doc, key, widgets);
      if (own) fonts.set(PDFName.of(key), own);
      else if (std) fonts.set(PDFName.of(key), doc.context.register(doc.context.obj({ Type: 'Font', Subtype: 'Type1', BaseFont: std, Encoding: 'WinAnsiEncoding' })));
    }
  }
  const size = style.size !== undefined ? style.size : cur.size ?? 0;
  const color = style.color || cur.color || [0, 0, 0];
  let da = null;
  if (isTextLike(field) || style.font || style.size !== undefined || style.color) {
    da = daString(key, size, color);
    setDA(field, da);
  }
  if (style.align && field instanceof PDFTextField) {
    field.setAlignment({ left: TextAlignment.Left, center: TextAlignment.Center, right: TextAlignment.Right }[style.align]);
  }
  for (const w of widgets) {
    const mk = w.getOrCreateAppearanceCharacteristics();
    if (style.border !== undefined) { if (style.border) mk.setBorderColor(style.border); else mk.dict.delete(PDFName.of('BC')); }
    if (style.fill !== undefined) { if (style.fill) mk.setBackgroundColor(style.fill); else mk.dict.delete(PDFName.of('BG')); }
    if (style.borderWidth !== undefined) w.getOrCreateBorderStyle().setWidth(style.borderWidth);
  }
  return { key, drawFont, da };
}

function setDA(field, da) {
  field.acroField.setDefaultAppearance(da);
  for (const w of field.acroField.getWidgets()) if (w.getDefaultAppearance()) w.setDefaultAppearance(da);
}

// Redraws a field's look. Text fields need a font PlanMark can draw with; without one the viewer is
// asked to redraw it from /DA (keeping the form's own font).
async function redraw(doc, field, drawFont, key, da) {
  if (field instanceof PDFSignature) return;
  da ||= field.acroField.getDefaultAppearance() || daString(key, 0);
  if (isTextLike(field)) {
    let font = drawFont;
    if (!font) {
      const base = baseFontOf(doc, key, field.acroField.getWidgets());
      const std = standardFor(base);
      font = await doc.embedFont(std || closestStandard(base || ''));
      if (!std) doc.catalog.getOrCreateAcroForm().dict.set(PDFName.of('NeedAppearances'), doc.context.obj(true));
    }
    try { field.updateAppearances(font); } catch (err) { console.warn('Field look not redrawn', err); }
    // pdf-lib rewrites /DA with the size it drew at and its own font name; put back ours (a font in
    // /DR, and size 0 for auto) so other apps keep auto-sizing and find the font.
    setDA(field, da);
    return;
  }
  try { field.updateAppearances(); } catch (err) { console.warn('Field look not redrawn', err); }
}

// Changes one field of the PDF. `changes`: rect [x0,y0,x1,y1] (this widget), name, tooltip,
// readOnly, required, multiline, maxLen (0/null = none), options (choices), delete, and the style
// keys above. fontBytes: the installed font's file when changes.font.ps is set.
export async function editFormField(bytes, id, changes, { fontBytes } = {}) {
  const doc = await PDFDocument.load(bytes, { updateMetadata: false });
  const hit = findWidget(doc, id);
  if (!hit) throw new Error('That form field is no longer in the PDF.');
  const { form, field, widget, index, widgets, ref } = hit;
  const acro = field.acroField;

  if (changes.delete) {
    if (widgets.length > 1) {
      // Just this copy of the field: off its page and out of the field.
      for (const page of doc.getPages()) page.node.removeAnnot(ref);
      acro.removeWidget(index);
    } else form.removeField(field);
    return doc.save();
  }
  if (changes.rect) {
    const [x0, y0, x1, y1] = changes.rect;
    widget.setRectangle({ x: Math.min(x0, x1), y: Math.min(y0, y1), width: Math.abs(x1 - x0), height: Math.abs(y1 - y0) });
  }
  if (changes.name !== undefined && changes.name.trim()) {
    const full = field.getName();
    const prefix = full.includes('.') ? full.slice(0, full.lastIndexOf('.') + 1) : '';
    const want = changes.name.trim();
    acro.setPartialName(prefix && want.startsWith(prefix) ? want.slice(prefix.length) : want);
  }
  if (changes.tooltip !== undefined) {
    if (changes.tooltip) acro.dict.set(PDFName.of('TU'), PDFHexString.fromText(changes.tooltip));
    else acro.dict.delete(PDFName.of('TU'));
  }
  if (changes.readOnly !== undefined) { if (changes.readOnly) field.enableReadOnly(); else field.disableReadOnly(); }
  if (changes.required !== undefined) { if (changes.required) field.enableRequired(); else field.disableRequired(); }
  if (field instanceof PDFTextField) {
    if (changes.multiline !== undefined) { if (changes.multiline) field.enableMultiline(); else field.disableMultiline(); }
    if (changes.maxLen !== undefined) {
      if (changes.maxLen > 0) {
        if (field.getText()?.length > changes.maxLen) field.setText(field.getText().slice(0, changes.maxLen));
        field.setMaxLength(changes.maxLen);
      } else field.removeMaxLength();
    }
  }
  if (changes.options && (field instanceof PDFDropdown || field instanceof PDFOptionList)) {
    const keep = field.getSelected();
    field.setOptions(changes.options);
    const still = keep.filter((v) => changes.options.includes(v));
    if (still.length) field.select(still[0]); else field.clear();
  }
  const styleKeys = ['font', 'size', 'color', 'align', 'border', 'fill', 'borderWidth'];
  const style = Object.fromEntries(styleKeys.filter((k) => changes[k] !== undefined).map((k) => [k, changes[k]]));
  const { key, drawFont, da } = await styleField(doc, field, style, fontBytes);
  // A moved, resized or restyled field gets a fresh look (the old one would be stretched).
  if (Object.keys(style).length || changes.rect || changes.multiline !== undefined || changes.maxLen !== undefined || changes.options) {
    await redraw(doc, field, drawFont, key, da);
  }
  return doc.save();
}

// For fields PlanMark creates (pdfio's applyForm): style a new pdf-lib field.
export async function styleNewField(doc, field, style, fontBytes) {
  const { key, drawFont, da } = await styleField(doc, field, style, fontBytes);
  await redraw(doc, field, drawFont, key, da);
}

// Redraws a field whose value changed, in its own font, size and color (pdf-lib would use
// Helvetica and replace auto size with a fixed one).
export async function refreshField(doc, field) {
  const da = field.acroField.getDefaultAppearance() || '';
  await redraw(doc, field, null, parseDA(da).key || 'Helv', da || null);
}

// Makes every field in the form editable again: clears the field's read-only flag (Ff bit 1, on the
// field or any parent it inherits from) and the widget's ReadOnly/Locked annotation flags (64, 128).
// A signature field that's already digitally signed is left alone, since changing it would break
// the signature. Returns { bytes, count } (count = fields that were locked; 0 = nothing changed).
export async function unlockAllFields(bytes) {
  const doc = await PDFDocument.load(bytes, { updateMetadata: false });
  const acro = doc.catalog.lookupMaybe(PDFName.of('AcroForm'), PDFDict);
  const fields = acro?.lookupMaybe(PDFName.of('Fields'), PDFArray);
  if (!fields) return { bytes, count: 0 };
  const Ff = PDFName.of('Ff'), F = PDFName.of('F'), FT = PDFName.of('FT'), V = PDFName.of('V'), Kids = PDFName.of('Kids');
  const num = (d, k) => d.lookupMaybe(k, PDFNumber)?.asNumber() ?? 0;
  let count = 0;
  const seen = new Set();
  // Returns whether this node or anything under it was unlocked; each named field that was counts once.
  const walk = (arr, ft, signed) => {
    let any = false;
    for (let i = 0; i < arr.size(); i++) {
      const d = arr.lookupMaybe(i, PDFDict);
      if (!d || seen.has(d)) continue;
      seen.add(d);
      const type = d.lookupMaybe(FT, PDFName)?.asString() ?? ft;
      const isSigned = signed || (type === '/Sig' && !!d.lookupMaybe(V, PDFDict));
      let hit = false;
      if (!isSigned) {
        const ff = num(d, Ff);
        if (ff & 1) { d.set(Ff, PDFNumber.of(ff & ~1)); hit = true; }
        const f = num(d, F);
        if (f & 192) { d.set(F, PDFNumber.of(f & ~192)); hit = true; }
      }
      const kids = d.lookupMaybe(Kids, PDFArray);
      if (kids && walk(kids, type, isSigned)) hit = true;
      if (hit && d.has(PDFName.of('T')) && !(kids && [...Array(kids.size()).keys()].some((k) => kids.lookupMaybe(k, PDFDict)?.has(PDFName.of('T'))))) count++;
      any = any || hit;
    }
    return any;
  };
  walk(fields, undefined, false);
  return count ? { bytes: await doc.save(), count } : { bytes, count: 0 };
}
