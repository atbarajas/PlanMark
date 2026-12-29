// Building a PDF a little at a time, so the screen keeps moving while it's made.
//
// pdf-lib reads and writes a file object by object, and can stop for the browser every so many
// objects. That's a poor measure: a few objects can take a second, or thousands nothing (and written
// in batches, the count can step over every stop). A recovery copy of a big set was made in one go, and
// PlanMark stood still for seconds. With a pace, the work stops by the clock instead: after a few
// milliseconds of it, whatever is waiting (a key, the pointer, a frame) goes first.
//
//   const pace = gentlePace({ keepGoing, slice });
//   PDFDocument.load(bytes, { parseSpeed: pace.speed }); doc.save({ objectsPerTick: pace.speed });
//   await pace.rest(); // in work of our own
//   pace.done();
//
// keepGoing(): false once the result isn't wanted any more; the work then ends with a PaceStopped error.
// slice(): how many milliseconds to work at a time, asked each time.
import { PDFParser, PDFWriter, PDFStreamWriter } from '../vendor/pdf-lib.esm.min.js';

export class PaceStopped extends Error {
  constructor() { super('Not needed any more'); this.name = 'PaceStopped'; }
}

const paces = new Map(); // the number handed to pdf-lib as "objects per tick" → its pace
let made = 0;

export function gentlePace({ keepGoing = () => true, slice = () => 8 } = {}) {
  let from = performance.now();
  // true: time to stop for a moment (the caller waits for a timer, then goes on)
  const due = () => {
    const now = performance.now();
    if (now - from < slice()) return false;
    if (!keepGoing()) throw new PaceStopped();
    // (the wait isn't counted as work: the next look at the clock after it starts a new stretch)
    from = Infinity;
    setTimeout(() => { from = performance.now(); }, 0);
    return true;
  };
  const speed = 1e9 + ++made; // (as an ordinary count, it would never stop)
  const pace = {
    speed,
    due,
    rest: async () => { if (due()) await new Promise((r) => setTimeout(r, 0)); },
    done: () => paces.delete(speed),
  };
  paces.set(speed, pace);
  return pace;
}

// The readers and writers made with a pace's number stop when it says.
const paced = (o, n) => { const p = paces.get(n); if (p) o.shouldWaitForTick = p.due; return o; };
const readerFor = PDFParser.forBytesWithOptions;
PDFParser.forBytesWithOptions = function (bytes, n, ...rest) { return paced(readerFor.call(this, bytes, n, ...rest), n); };
for (const W of [PDFWriter, PDFStreamWriter]) {
  const writerFor = W.forContext;
  W.forContext = function (ctx, n, ...rest) { return paced(writerFor.call(this, ctx, n, ...rest), n); };
}
