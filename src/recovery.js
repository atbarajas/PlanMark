// When recovery copies are made, and of which open PDF (the copies themselves: main.js, "autosave").
//
// A copy waits for a quiet moment where it can: a pause in the changes, and nothing moving on screen.
// But someone reviewing a big set may never leave it still, so no change waits longer than COPY.latest
// for its copy to be started, whatever is going on. With several PDFs changed, the one whose changes
// have waited longest goes first, and one whose copy can't be made just now doesn't hold up the others.
export const COPY = {
  most: 120000, // ms: while changes go on, a copy at least this often
  latest: 100000, // ms a change waits at most for its copy to be started (so there's one by two minutes, also for a big PDF)
  gap: 5000, // ms to wait, once it's due whatever is going on, for the end of a drag or a stroke
  retry: 30000, // ms before trying again a PDF whose copy failed
};

// Has the change waited as long as it may? pause: Preferences › Recovery copies.
export const overdueAt = (since, pause) => since + Math.max(COPY.latest, pause);

// docs: the PDFs with changes no copy has: { since (when the first of them was seen), lastEditAt,
// copiedAt, failedAt }. quiet: nothing is moving. Returns the one to copy now, or null.
export function pickForCopy(docs, { now, pause, quiet }) {
  const due = docs.filter((d) => {
    if (d.failedAt && now - d.failedAt < COPY.retry) return false;
    if (now >= overdueAt(d.since, pause)) return true;
    return quiet && (now - d.lastEditAt >= pause || now - (d.copiedAt || 0) >= Math.max(COPY.most, pause));
  });
  return due.reduce((a, b) => (!a || b.since < a.since ? b : a), null);
}
