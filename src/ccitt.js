// CCITT Group 4 (fax) compression for black-and-white images: the standard way PDFs store 1-bit
// scans (Bluebeam, Foxit and Acrobat all read it, and it's allowed in PDF/A). A plan sheet scanned
// at 300 dpi typically takes 100-300 KB this way, against several MB as a gray or color JPEG.
//
// encodeG4(w, h, row) -> Uint8Array. row(y) returns a Uint8Array of w pixels, 1 = black, 0 = white.
// In the PDF: /Filter /CCITTFaxDecode /DecodeParms << /K -1 /Columns w /Rows h >> (BlackIs1 false:
// a decoded 0 bit is black, which is what a 1-bit DeviceGray image means by 0).

// Run-length codes (ITU-T T.4 tables), as bit strings. Index = run length / 64 for makeup codes.
const WHITE_TERM = ['00110101', '000111', '0111', '1000', '1011', '1100', '1110', '1111', '10011', '10100', '00111', '01000', '001000', '000011', '110100', '110101', '101010', '101011', '0100111', '0001100', '0001000', '0010111', '0000011', '0000100', '0101000', '0101011', '0010011', '0100100', '0011000', '00000010', '00000011', '00011010', '00011011', '00010010', '00010011', '00010100', '00010101', '00010110', '00010111', '00101000', '00101001', '00101010', '00101011', '00101100', '00101101', '00000100', '00000101', '00001010', '00001011', '01010010', '01010011', '01010100', '01010101', '00100100', '00100101', '01011000', '01011001', '01011010', '01011011', '01001010', '01001011', '00110010', '00110011', '00110100'];
const WHITE_MAKEUP = [null, '11011', '10010', '010111', '0110111', '00110110', '00110111', '01100100', '01100101', '01101000', '01100111', '011001100', '011001101', '011010010', '011010011', '011010100', '011010101', '011010110', '011010111', '011011000', '011011001', '011011010', '011011011', '010011000', '010011001', '010011010', '011000', '010011011'];
const BLACK_TERM = ['0000110111', '010', '11', '10', '011', '0011', '0010', '00011', '000101', '000100', '0000100', '0000101', '0000111', '00000100', '00000111', '000011000', '0000010111', '0000011000', '0000001000', '00001100111', '00001101000', '00001101100', '00000110111', '00000101000', '00000010111', '00000011000', '000011001010', '000011001011', '000011001100', '000011001101', '000001101000', '000001101001', '000001101010', '000001101011', '000011010010', '000011010011', '000011010100', '000011010101', '000011010110', '000011010111', '000001101100', '000001101101', '000011011010', '000011011011', '000001010100', '000001010101', '000001010110', '000001010111', '000001100100', '000001100101', '000001010010', '000001010011', '000000100100', '000000110111', '000000111000', '000000100111', '000000101000', '000001011000', '000001011001', '000000101011', '000000101100', '000001011010', '000001100110', '000001100111'];
const BLACK_MAKEUP = [null, '0000001111', '000011001000', '000011001001', '000001011011', '000000110011', '000000110100', '000000110101', '0000001101100', '0000001101101', '0000001001010', '0000001001011', '0000001001100', '0000001001101', '0000001110010', '0000001110011', '0000001110100', '0000001110101', '0000001110110', '0000001110111', '0000001010010', '0000001010011', '0000001010100', '0000001010101', '0000001011010', '0000001011011', '0000001100100', '0000001100101'];
// 1792-2560, the same for both colors.
const EXT_MAKEUP = ['00000001000', '00000001100', '00000001101', '000000010010', '000000010011', '000000010100', '000000010101', '000000010110', '000000010111', '000000011100', '000000011101', '000000011110', '000000011111'];

const toCode = (s) => ({ bits: parseInt(s, 2), len: s.length });
const WT = WHITE_TERM.map(toCode); const WM = WHITE_MAKEUP.map((s) => s && toCode(s));
const BT = BLACK_TERM.map(toCode); const BM = BLACK_MAKEUP.map((s) => s && toCode(s));
const XM = EXT_MAKEUP.map(toCode);
// Two-dimensional mode codes.
const PASS = toCode('0001');
const HORIZ = toCode('001');
const VERT = { '-3': toCode('0000010'), '-2': toCode('000010'), '-1': toCode('010'), 0: toCode('1'), 1: toCode('011'), 2: toCode('000011'), 3: toCode('0000011') };
const EOL = toCode('000000000001');

class BitWriter {
  constructor(size = 1 << 16) { this.buf = new Uint8Array(size); this.n = 0; this.acc = 0; this.k = 0; }
  put({ bits, len }) {
    for (let i = len - 1; i >= 0; i--) {
      this.acc = (this.acc << 1) | ((bits >> i) & 1);
      if (++this.k === 8) {
        if (this.n === this.buf.length) { const b = new Uint8Array(this.buf.length * 2); b.set(this.buf); this.buf = b; }
        this.buf[this.n++] = this.acc; this.acc = 0; this.k = 0;
      }
    }
  }
  done() { if (this.k) this.put({ bits: 0, len: 8 - this.k }); return this.buf.slice(0, this.n); }
}

function putRun(out, run, black) {
  const term = black ? BT : WT; const make = black ? BM : WM;
  while (run >= 2560) { out.put(XM[12]); run -= 2560; }
  if (run >= 64) {
    const m = run >> 6; // in 64s
    out.put(m <= 27 ? make[m] : XM[m - 28]);
    run -= m << 6;
  }
  out.put(term[run]);
}

// The positions where the color changes along a line (starting from white before pixel 0), then
// w twice, so the searches below always find something.
function changes(line, w, into) {
  let n = 0; let c = 0;
  for (let x = 0; x < w; x++) if (line[x] !== c) { into[n++] = x; c = line[x]; }
  into[n] = w; into[n + 1] = w;
  return n;
}

export function encodeG4(w, h, row) {
  const out = new BitWriter(Math.max(1024, (w * h) >> 5));
  let ref = new Int32Array(w + 2); let cur = new Int32Array(w + 2);
  ref[0] = w; ref[1] = w; // the imaginary all-white line above the first
  let refN = 0;
  for (let y = 0; y < h; y++) {
    const curN = changes(row(y), w, cur);
    let a0 = -1; let black = false; // color at a0
    let i = 0; // index into cur of the first change after a0
    let j = 0; // index into ref where the b1 search starts
    while (a0 < w) {
      while (i < curN && cur[i] <= a0) i++;
      const a1 = cur[i];
      // b1: the first change on the line above after a0 that goes to the other color. Changes alternate
      // white->black (even index) and black->white (odd), so it's the next one of the right parity.
      // (Stepped back first: one passed over for the wrong color may be right now a0 has moved.)
      while (j > 0 && ref[j - 1] > a0) j--;
      while (j < refN && (ref[j] <= a0 || (j & 1) !== (black ? 1 : 0))) j++;
      const b1 = ref[j]; const b2 = ref[j + 1];
      if (b2 < a1) { out.put(PASS); a0 = b2; continue; } // (color stays)
      const d = a1 - b1;
      if (d >= -3 && d <= 3) { out.put(VERT[d]); a0 = a1; black = !black; continue; }
      const a2 = cur[i + 1];
      out.put(HORIZ);
      putRun(out, a1 - Math.max(a0, 0), black);
      putRun(out, a2 - a1, !black);
      a0 = a2;
    }
    [ref, cur] = [cur, ref];
    refN = curN;
  }
  out.put(EOL); out.put(EOL); // end of block
  return out.done();
}
