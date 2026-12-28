// One parsed copy of the open PDF, shared by everything that only reads it when a file opens
// (flattened markups, other apps' markups, layer names, signatures). Parsing a big drawing set
// takes about a second each time, so reading it once instead of five times makes opening faster.
// Only the latest file is kept (the active one, usually), so clicking another app's markup to edit
// it doesn't have to read the whole drawing set again.
import { PDFDocument, ParseSpeeds } from '../vendor/pdf-lib.esm.min.js';
// Fastest: parse in one go, without pausing every 100 objects (which only adds waiting).

let slot = null; // { bytes, doc: Promise<PDFDocument> }

// Read-only use only: callers must not change the document they get (takeForeign, which does,
// hands it on with rememberDoc for the bytes it saves).
export function readDoc(bytes) {
  if (slot?.bytes !== bytes) slot = { bytes, doc: PDFDocument.load(bytes, { updateMetadata: false, parseSpeed: ParseSpeeds.Fastest, ignoreEncryption: true }) };
  const { doc } = slot;
  doc.catch(() => { if (slot?.doc === doc) slot = null; });
  return doc;
}

// A document already parsed from exactly these bytes (and not to be changed any more).
export function rememberDoc(bytes, doc) {
  slot = { bytes, doc: Promise.resolve(doc) };
}
