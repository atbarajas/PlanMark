# Bluebeam scorecard

How well PlanMark opens Bluebeam Revu's markups, and hands them back. For every markup Revu drew:

1. **Looks the same**: PlanMark's screen against the picture Revu saved in the file.
2. **Can be edited**: PlanMark made it a markup of its own.
3. **Same measurement**: the value Revu wrote.
4. **Survives a save**: PlanMark's saved copy still looks the same and keeps Revu's settings.
5. **Survives another app after that**: the saved copy, every markup moved and saved in real Bluebeam or Foxit
   (`bluebeam-resaved.pdf`, `foxit-resaved.pdf`), looks the same, keeps its settings, and reads the same in PlanMark.

A markup the other app never drew again is **not tested**, never a pass: its drawing is still PlanMark's, and shows
nothing of what the app does with it. (PDFium draws all the pictures here, from the drawing saved in the file.)
A new date alone isn't a redraw. Some kinds (stamps, snapshots, attachments) keep their drawing when moved, so they
always count as not tested and need a look by eye. Nothing in a file counts as tested without the copy the app was
given, or when its `-resaved.pdf` hasn't been opened in PlanMark since it last changed.

The picture check and its limits are adapted from RedColumn's (Apache-2.0, `vendor/LICENSE-redcolumn.txt`).

## Running it

Needs Playwright for Node, and `pip install numpy pillow pypdf pypdfium2`. Keep job files and results out of the repo.

    python3 serve.py &
    python3 tools/revu-scorecard/only-revu.py job.pdf in/job.pdf      # markups only, on blank sheets
    node tools/revu-scorecard/shots.js out in/*.pdf
    V=1 python3 tools/revu-scorecard/score.py out                     # V=1 lists every failure
    python3 tools/revu-scorecard/build-page.py out fixes.json site "What was tested"

For check 5, open `out/<file>/planmark-saved.pdf` in the app, select all on each page, nudge, nudge back (so it lies
where it was), and save it as `out/<file>/bluebeam-resaved.pdf` or `foxit-resaved.pdf`. Keep a copy of the file you
opened as `bluebeam-given.pdf` or `foxit-given.pdf`. Then:

    node tools/revu-scorecard/shots.js --reopen out                   # each of those, opened in PlanMark
    python3 tools/revu-scorecard/score.py out --apps bluebeam,foxit   # the apps a pass must have been tested in

## Foxit

    node tools/revu-scorecard/make-own.js in/own.pdf                  # PlanMark's own markups, to go through Foxit
    python3 tools/revu-scorecard/only-revu.py --foxit drawn.pdf in/drawn.pdf    # markups drawn in Foxit

`make-own.js` with `PM_URL` set to another version's `serve.py` makes the same markups as that version saves them.
Changes made on purpose there (a length made longer, words retyped) go in a second copy, checked by eye.

`make-seed.py` makes a 13-page sheet with about 160 markups for Revu to redraw (see the top of the file). It
isn't Bluebeam's work until Revu has redrawn it, and `only-revu.py` leaves out any markup it hasn't.

After a change to these tools: `python3 tools/revu-scorecard/test_score.py` (no browser needed).
