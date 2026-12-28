# Research: Bluebeam drawing sets & sheet version control (2026-10-07)

Summary of online research to guide PlanMark's "drawing sets / slip sheet" feature.

## Bluebeam behavior
- **Sets (Core+):** a virtual collection of PDFs (.bex), browsed as one document.
  - **Tags:** Sheet Number / Revision tags come from regions drawn once on a title block.
    "Stack Revisions" groups versions of the same sheet number. Previous revisions can be
    hidden, greyed or crossed out.
  - **Modify Set** options when adding revisions:
    - Copy markups Previous→Current
    - Unflatten before copy
    - Flatten after copy
    - Stamp previous revisions "Superseded" (burned into the old PDF)
  - Source: https://support.bluebeam.com/user-manual/menus/window/sets-panel.html
- **Batch Slip Sheet (Complete/Max only, about $440/yr):**
  - **Matching:** by File Name + Page Index, Page Label, Page Region (OCR/text of title-block
    region) or Manual. Matched and Unmatched tabs let you re-pair pages.
  - **Mode:** Insert (keep old + stamp Superseded) or Replace.
  - **Markups:** copied at the same page coordinates. There is no auto-align, so sheets need the
    same size and registration.
  - **Report:** optional PDF/CSV.
  - Source: https://support.bluebeam.com/user-manual/menus/batch/slip-sheet.html
- **Superseded stamp:** placed as a locked markup.
- **Industry convention:** "SUPERSEDED BY <sheet> Rev X", date, initials. Red, bordered, near the
  title block. Keep superseded sheets archived; never delete them.
- **Pain points:**
  - bookmarks break after a slip sheet
  - label matching errors
  - markups come in rotated when page /Rotate differs between PDFs
  - everything depends on clean page labels

## Proposed PlanMark design (minimal)
- **Data:** DrawingSet { name, folder, sheets[] }. Each Sheet { number, title, versions[] }. Each
  version { file (relative path), page, rev, date, status current|superseded, supersededBy }.
  Store it as a `.planmarkset` JSON sidecar. Old PDFs move to a `Superseded/` folder.
- **"Add revision…" workflow:**
  1. Pick the new PDF(s).
  2. Auto-match pages to sheets: sheet number from a title-block region (text, or OCR fallback),
     then page label, then file name.
  3. Show a match table: old ↔ new, thumbnails, Rev label; re-pair or skip rows.
  4. Options: copy markups, flatten the old sheet, stamp SUPERSEDED, archive the old file.
  5. Run, then optionally open the Compare overlay.
- **Carry forward:** copy live markups at the same positions. Normalize for crop box and
  rotation; offer a 2-point align when the sizes differ (reuse the Compare alignment). Tag each
  copy "carried from Rev X".
- **Defer:** folder batches, wildcard filters, categories, reports, bookmark repair, cloud
  check-in/out.
