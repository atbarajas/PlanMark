// Every interface icon in PlanMark, in one place. To change an icon, change it here.
//
// Not for document content: symbols and stamps drawn into PDFs live in symbols.js and stamps.js.
//
// The look (see styles.css, "Icons"): line art on a 24×24 grid, in the current text color, round ends and corners,
// one stroke weight for every icon at every size (set in CSS, never per icon); parts marked class="f" are filled.
// Generic icons come from Tabler Icons (MIT license, vendor/LICENSE-tabler.txt), outline set, version 3.24.0;
// the comment after each gives its Tabler name. PlanMark's own icons, for markup, measuring and PDF tools Tabler
// doesn't cover, are drawn on the same grid in the same style.
//
//   icon('print')               → <svg class="icon" …>, 20px (toolbars, rails, status bar)
//   icon('x', 'sm')             → 16px (panel buttons, lists); 'xs' 12px (inline with small text); 'lg' 24px
//   <svg data-icon="print" data-size="sm"></svg> in index.html is filled in by hydrateIcons() at startup.

const GLYPHS = {
  livedim: { d: '<path d="M4 19l9 -9"/><path d="M4 19m-1.5 0a1.5 1.5 0 1 0 3 0a1.5 1.5 0 1 0 -3 0"/><rect class="s" x="13" y="4" width="8" height="6" rx="1.5"/><path d="M15 7h4"/><path d="M13 10l-1 1"/>' }, // a line being drawn, with its length tag (PlanMark)
  ortho: { d: '<path d="M6 19v-14"/><path d="M6 19h13"/><path d="M6 14h5v5"/><path d="M4 7l2 -2l2 2"/><path d="M17 17l2 2l-2 2"/>' }, // a right angle: lines only across and up/down (PlanMark)
  // ---- PlanMark's own: quick marks ----
  quickmarks: { d: '<path d="M4 13l4 4l8 -9"/><path d="M14 17h6"/><path d="M14 13.5h6"/>' }, // a check mark beside an equals sign
  quicknumbers: { d: '<path d="M12 12m-9 0a9 9 0 1 0 18 0a9 9 0 1 0 -18 0"/><path d="M10 9.5l2.5 -2v9"/><path d="M10 16.5h5"/>' }, // 1 in a circle
  quickletters: { d: '<path d="M12 12m-9 0a9 9 0 1 0 18 0a9 9 0 1 0 -18 0"/><path d="M8.5 16.5l3.5 -9l3.5 9"/><path d="M9.8 13.3h4.4"/>' }, // A in a circle
  // ---- Tabler Icons ----
  open: { d: '<path d="M5 19l2.757 -7.351a1 1 0 0 1 .936 -.649h12.307a1 1 0 0 1 .986 1.164l-.996 5.211a2 2 0 0 1 -1.964 1.625h-14.026a2 2 0 0 1 -2 -2v-11a2 2 0 0 1 2 -2h4l3 3h7a2 2 0 0 1 2 2v2"/>' }, // folder-open
  save: { d: '<path d="M6 4h10l4 4v10a2 2 0 0 1 -2 2h-12a2 2 0 0 1 -2 -2v-12a2 2 0 0 1 2 -2"/><path d="M12 14m-2 0a2 2 0 1 0 4 0a2 2 0 1 0 -4 0"/><path d="M14 4l0 4l-6 0l0 -4"/>' }, // device-floppy
  print: { d: '<path d="M17 17h2a2 2 0 0 0 2 -2v-4a2 2 0 0 0 -2 -2h-14a2 2 0 0 0 -2 2v4a2 2 0 0 0 2 2h2"/><path d="M17 9v-4a2 2 0 0 0 -2 -2h-6a2 2 0 0 0 -2 2v4"/><path d="M7 13m0 2a2 2 0 0 1 2 -2h6a2 2 0 0 1 2 2v4a2 2 0 0 1 -2 2h-6a2 2 0 0 1 -2 -2z"/>' }, // printer
  saveas: { d: '<path d="M14 3v4a1 1 0 0 0 1 1h4"/><path d="M11.5 21h-4.5a2 2 0 0 1 -2 -2v-14a2 2 0 0 1 2 -2h7l5 5v5m-5 6h7m-3 -3l3 3l-3 3"/>' }, // file-export
  search: { d: '<path d="M10 10m-7 0a7 7 0 1 0 14 0a7 7 0 1 0 -14 0"/><path d="M21 21l-6 -6"/>' }, // search
  security: { d: '<path d="M12 3a12 12 0 0 0 8.5 3a12 12 0 0 1 -8.5 15a12 12 0 0 1 -8.5 -15a12 12 0 0 0 8.5 -3"/><path d="M12 11m-1 0a1 1 0 1 0 2 0a1 1 0 1 0 -2 0"/><path d="M12 12l0 2.5"/>' }, // shield-lock
  split: { d: '<path d="M4 4m0 2a2 2 0 0 1 2 -2h12a2 2 0 0 1 2 2v12a2 2 0 0 1 -2 2h-12a2 2 0 0 1 -2 -2z"/><path d="M12 4l0 16"/>' }, // layout-columns
  'split-stack': { d: '<path d="M4 4m0 2a2 2 0 0 1 2 -2h12a2 2 0 0 1 2 2v12a2 2 0 0 1 -2 2h-12a2 2 0 0 1 -2 -2z"/><path d="M4 12l16 0"/>' }, // layout-rows
  'split-none': { d: '<path d="M4 4m0 2a2 2 0 0 1 2 -2h12a2 2 0 0 1 2 2v12a2 2 0 0 1 -2 2h-12a2 2 0 0 1 -2 -2z"/>' }, // square
  checktakeoff: { d: '<path d="M3.5 5.5l1.5 1.5l2.5 -2.5"/><path d="M3.5 11.5l1.5 1.5l2.5 -2.5"/><path d="M3.5 17.5l1.5 1.5l2.5 -2.5"/><path d="M11 6l9 0"/><path d="M11 12l9 0"/><path d="M11 18l9 0"/>' }, // list-check
  fade: { d: '<path d="M12 12m-9 0a9 9 0 1 0 18 0a9 9 0 1 0 -18 0"/><path d="M12 17a5 5 0 0 0 0 -10v10"/>' }, // contrast
  present: { d: '<path d="M3 4l18 0"/><path d="M4 4v10a2 2 0 0 0 2 2h12a2 2 0 0 0 2 -2v-10"/><path d="M12 16l0 4"/><path d="M9 20l6 0"/><path d="M8 12l3 -3l2 2l3 -3"/>' }, // presentation
  prev: { d: '<path d="M15 6l-6 6l6 6"/>' }, // chevron-left
  next: { d: '<path d="M9 6l6 6l-6 6"/>' }, // chevron-right
  pages: { d: '<path d="M15 3v4a1 1 0 0 0 1 1h4"/><path d="M18 17h-7a2 2 0 0 1 -2 -2v-10a2 2 0 0 1 2 -2h4l5 5v7a2 2 0 0 1 -2 2z"/><path d="M16 17v2a2 2 0 0 1 -2 2h-7a2 2 0 0 1 -2 -2v-10a2 2 0 0 1 2 -2h2"/>' }, // files
  toollib: { d: '<path d="M3 21h4l13 -13a1.5 1.5 0 0 0 -4 -4l-13 13v4"/><path d="M14.5 5.5l4 4"/><path d="M12 8l-5 -5l-4 4l5 5"/><path d="M7 8l-1.5 1.5"/><path d="M16 12l5 5l-4 4l-5 -5"/><path d="M16 17l-1.5 1.5"/>' }, // tools
  symbols: { d: '<path d="M4 20l16 0"/><path d="M9.4 10l5.2 0"/><path d="M7.8 15l8.4 0"/><path d="M6 20l5 -15h2l5 15"/>' }, // traffic-cone
  layers: { d: '<path d="M12 4l-8 4l8 4l8 -4l-8 -4"/><path d="M4 12l8 4l8 -4"/><path d="M4 16l8 4l8 -4"/>' }, // stack-2
  settings: { d: '<path d="M10.325 4.317c.426 -1.756 2.924 -1.756 3.35 0a1.724 1.724 0 0 0 2.573 1.066c1.543 -.94 3.31 .826 2.37 2.37a1.724 1.724 0 0 0 1.065 2.572c1.756 .426 1.756 2.924 0 3.35a1.724 1.724 0 0 0 -1.066 2.573c.94 1.543 -.826 3.31 -2.37 2.37a1.724 1.724 0 0 0 -2.572 1.065c-.426 1.756 -2.924 1.756 -3.35 0a1.724 1.724 0 0 0 -2.573 -1.066c-1.543 .94 -3.31 -.826 -2.37 -2.37a1.724 1.724 0 0 0 -1.065 -2.572c-1.756 -.426 -1.756 -2.924 0 -3.35a1.724 1.724 0 0 0 1.066 -2.573c-.94 -1.543 .826 -3.31 2.37 -2.37c1 .608 2.296 .07 2.572 -1.065z"/><path d="M9 12a3 3 0 1 0 6 0a3 3 0 0 0 -6 0"/>' }, // settings
  details: { d: '<path d="M3 12a9 9 0 1 0 18 0a9 9 0 0 0 -18 0"/><path d="M12 9h.01"/><path d="M11 12h1v4h1"/>' }, // info-circle
  list: { d: '<path d="M13 5h8"/><path d="M13 9h5"/><path d="M13 15h8"/><path d="M13 19h5"/><path d="M3 4m0 1a1 1 0 0 1 1 -1h4a1 1 0 0 1 1 1v4a1 1 0 0 1 -1 1h-4a1 1 0 0 1 -1 -1z"/><path d="M3 14m0 1a1 1 0 0 1 1 -1h4a1 1 0 0 1 1 1v4a1 1 0 0 1 -1 1h-4a1 1 0 0 1 -1 -1z"/>' }, // list-details
  scales: { d: '<path d="M19.875 12c.621 0 1.125 .512 1.125 1.143v5.714c0 .631 -.504 1.143 -1.125 1.143h-15.875a1 1 0 0 1 -1 -1v-5.857c0 -.631 .504 -1.143 1.125 -1.143h15.75z"/><path d="M9 12v2"/><path d="M6 12v3"/><path d="M12 12v3"/><path d="M18 12v3"/><path d="M15 12v2"/><path d="M3 3v4"/><path d="M3 5h18"/><path d="M21 3v4"/>' }, // ruler-measure
  fields: { d: '<path d="M12 3a3 3 0 0 0 -3 3v12a3 3 0 0 0 3 3"/><path d="M6 3a3 3 0 0 1 3 3v12a3 3 0 0 1 -3 3"/><path d="M13 7h7a1 1 0 0 1 1 1v8a1 1 0 0 1 -1 1h-7"/><path d="M5 7h-1a1 1 0 0 0 -1 1v8a1 1 0 0 0 1 1h1"/><path d="M17 12h.01"/><path d="M13 12h.01"/>' }, // forms
  link: { d: '<path d="M9 15l6 -6"/><path d="M11 6l.463 -.536a5 5 0 0 1 7.071 7.072l-.534 .464"/><path d="M13 18l-.397 .534a5.068 5.068 0 0 1 -7.127 0a4.972 4.972 0 0 1 0 -7.071l.524 -.463"/>' }, // link
  sign: { d: '<path d="M3 17c3.333 -3.333 5 -6 5 -8c0 -3 -1 -3 -2 -3s-2.032 1.085 -2 3c.034 2.048 1.658 4.877 2.5 6c1.5 2 2.5 2.5 3.5 1l2 -3c.333 2.667 1.333 4 3 4c.53 0 2.639 -2 3 -2c.517 0 1.517 .667 3 2"/>' }, // signature
  bookmark: { d: '<path d="M18 7v14l-6 -4l-6 4v-14a4 4 0 0 1 4 -4h4a4 4 0 0 1 4 4z"/>' }, // bookmark
  compare: { d: '<path d="M11 16h10"/><path d="M11 16l4 4"/><path d="M11 16l4 -4"/><path d="M13 8h-10"/><path d="M13 8l-4 4"/><path d="M13 8l-4 -4"/>' }, // arrows-diff
  undo: { d: '<path d="M9 14l-4 -4l4 -4"/><path d="M5 10h11a4 4 0 1 1 0 8h-1"/>' }, // arrow-back-up
  redo: { d: '<path d="M15 14l4 -4l-4 -4"/><path d="M19 10h-11a4 4 0 1 0 0 8h1"/>' }, // arrow-forward-up
  back: { d: '<path d="M5 12l14 0"/><path d="M5 12l6 6"/><path d="M5 12l6 -6"/>' }, // arrow-left
  "zoom-in": { d: '<path d="M10 10m-7 0a7 7 0 1 0 14 0a7 7 0 1 0 -14 0"/><path d="M7 10l6 0"/><path d="M10 7l0 6"/><path d="M21 21l-6 -6"/>' }, // zoom-in
  "zoom-out": { d: '<path d="M10 10m-7 0a7 7 0 1 0 14 0a7 7 0 1 0 -14 0"/><path d="M7 10l6 0"/><path d="M21 21l-6 -6"/>' }, // zoom-out
  "fit-page": { d: '<path d="M4 8v-2a2 2 0 0 1 2 -2h2"/><path d="M4 16v2a2 2 0 0 0 2 2h2"/><path d="M16 4h2a2 2 0 0 1 2 2v2"/><path d="M16 20h2a2 2 0 0 0 2 -2v-2"/>' }, // maximize
  "fit-width": { d: '<path d="M7 8l-4 4l4 4"/><path d="M17 8l4 4l-4 4"/><path d="M3 12l18 0"/>' }, // arrows-horizontal
  rulers: { d: '<path d="M17 3l4 4l-14 14l-4 -4z"/><path d="M16 7l-1.5 -1.5"/><path d="M13 10l-1.5 -1.5"/><path d="M10 13l-1.5 -1.5"/><path d="M7 16l-1.5 -1.5"/>' }, // ruler-2
  "align-left": { d: '<path d="M4 6l16 0"/><path d="M4 12l10 0"/><path d="M4 18l14 0"/>' }, // align-left
  "align-center": { d: '<path d="M4 6l16 0"/><path d="M8 12l8 0"/><path d="M6 18l12 0"/>' }, // align-center
  "align-right": { d: '<path d="M4 6l16 0"/><path d="M10 12l10 0"/><path d="M6 18l14 0"/>' }, // align-right
  select: { d: '<path d="M7.904 17.563a1.2 1.2 0 0 0 2.228 .308l2.09 -3.093l4.907 4.907a1.067 1.067 0 0 0 1.509 0l1.047 -1.047a1.067 1.067 0 0 0 0 -1.509l-4.907 -4.907l3.113 -2.09a1.2 1.2 0 0 0 -.309 -2.228l-13.582 -3.904l3.904 13.563z"/>' }, // pointer
  pan: { d: '<path d="M8 13v-7.5a1.5 1.5 0 0 1 3 0v6.5"/><path d="M11 5.5v-2a1.5 1.5 0 1 1 3 0v8.5"/><path d="M14 5.5a1.5 1.5 0 0 1 3 0v6.5"/><path d="M17 7.5a1.5 1.5 0 0 1 3 0v8.5a6 6 0 0 1 -6 6h-2h.208a6 6 0 0 1 -5.012 -2.7a69.74 69.74 0 0 1 -.196 -.3c-.312 -.479 -1.407 -2.388 -3.286 -5.728a1.5 1.5 0 0 1 .536 -2.022a1.867 1.867 0 0 1 2.28 .28l1.47 1.47"/>' }, // hand-stop
  text: { d: '<path d="M3 3m0 2a2 2 0 0 1 2 -2h14a2 2 0 0 1 2 2v14a2 2 0 0 1 -2 2h-14a2 2 0 0 1 -2 -2z"/><path d="M10 8h4"/><path d="M12 8v8"/>' }, // square-letter-t
  zoombox: { d: '<path d="M10 10m-6 0a6 6 0 1 0 12 0a6 6 0 1 0 -12 0"/><path d="M21 21l-6.5 -6.5"/><path d="M7 10h6M10 7v6"/>' }, // zoom tool
  typewriter: { d: '<path d="M5 9h14a2 2 0 0 1 2 2v6a2 2 0 0 1 -2 2h-14a2 2 0 0 1 -2 -2v-6a2 2 0 0 1 2 -2z"/><path d="M7 9v-4h10v4"/><path d="M7 13h1M10 13h1M13 13h1M16 13h1M8 16h8"/>' }, // typewriter
  areahl: { d: '<rect x="3" y="6" width="14" height="12" rx="1"/><path d="M3 12l6 -6M3 17l11 -11M7 18l10 -10M12 18l5 -5"/><path d="M21 15v4h-4l4 -4z"/>' }, // area highlight: a hatched box
  highlight: { d: '<path d="M3 19h4l10.5 -10.5a2.828 2.828 0 1 0 -4 -4l-10.5 10.5v4"/><path d="M12.5 5.5l4 4"/><path d="M4.5 13.5l4 4"/><path d="M21 15v4h-8l4 -4z"/>' }, // highlight
  line: { d: '<path d="M6 18m-2 0a2 2 0 1 0 4 0a2 2 0 1 0 -4 0"/><path d="M18 6m-2 0a2 2 0 1 0 4 0a2 2 0 1 0 -4 0"/><path d="M7.5 16.5l9 -9"/>' }, // line
  arrow: { d: '<path d="M17 7l-10 10"/><path d="M8 7l9 0l0 9"/>' }, // arrow-up-right
  rect: { d: '<path d="M3 3m0 2a2 2 0 0 1 2 -2h14a2 2 0 0 1 2 2v14a2 2 0 0 1 -2 2h-14a2 2 0 0 1 -2 -2z"/>' }, // square
  squiggly: { d: '<path d="M7 5v5a5 5 0 0 0 10 0v-5"/><path d="M4 19l2 -2l2 2l2 -2l2 2l2 -2l2 2l2 -2l2 2"/>' }, // wavy underline
  underline: { d: '<path d="M7 5v5a5 5 0 0 0 10 0v-5"/><path d="M5 19h14"/>' }, // underline
  strikeout: { d: '<path d="M5 12l14 0"/><path d="M16 6.5a4 2 0 0 0 -4 -1.5h-1a3.5 3.5 0 0 0 0 7h2a3.5 3.5 0 0 1 0 7h-1.5a4 2 0 0 1 -4 -1.5"/>' }, // strikethrough
  textsel: { d: '<path d="M10 12h4"/><path d="M9 4a3 3 0 0 1 3 3v10a3 3 0 0 1 -3 3"/><path d="M15 4a3 3 0 0 0 -3 3v10a3 3 0 0 0 3 3"/>' }, // cursor-text
  angle: { d: '<path d="M21 19h-18l9 -15"/><path d="M20.615 15.171h.015"/><path d="M19.515 11.771h.015"/><path d="M17.715 8.671h.015"/><path d="M15.415 5.971h.015"/>' }, // angle
  crop: { d: '<path d="M8 5v10a1 1 0 0 0 1 1h10"/><path d="M5 8h10a1 1 0 0 1 1 1v10"/>' }, // crop
  snapshot: { d: '<path d="M7 19a2 2 0 0 1 -2 -2"/><path d="M5 13v-2"/><path d="M5 7a2 2 0 0 1 2 -2"/><path d="M11 5h2"/><path d="M17 5a2 2 0 0 1 2 2"/><path d="M19 11v2"/><path d="M19 17v4"/><path d="M21 19h-4"/><path d="M13 19h-2"/>' }, // screenshot
  cutcontent: { d: '<path d="M6 7m-3 0a3 3 0 1 0 6 0a3 3 0 1 0 -6 0"/><path d="M6 17m-3 0a3 3 0 1 0 6 0a3 3 0 1 0 -6 0"/><path d="M8.6 8.6l10.4 10.4"/><path d="M8.6 15.4l10.4 -10.4"/>' }, // scissors
  erasecontent: { d: '<path d="M19 20h-10.5l-4.21 -4.3a1 1 0 0 1 0 -1.41l10 -10a1 1 0 0 1 1.41 0l5 5a1 1 0 0 1 0 1.41l-9.2 9.3"/><path d="M18 13.3l-6.3 -6.3"/>' }, // eraser
  fcheck: { d: '<path d="M9 11l3 3l8 -8"/><path d="M20 12v6a2 2 0 0 1 -2 2h-12a2 2 0 0 1 -2 -2v-12a2 2 0 0 1 2 -2h9"/>' }, // checkbox
  fradio: { d: '<path d="M12 12m-1 0a1 1 0 1 0 2 0a1 1 0 1 0 -2 0"/><path d="M12 12m-9 0a9 9 0 1 0 18 0a9 9 0 1 0 -18 0"/>' }, // circle-dot
  stamp: { d: '<path d="M21 17.85h-18c0 -4.05 1.421 -4.05 3.79 -4.05c5.21 0 1.21 -4.59 1.21 -6.8a4 4 0 1 1 8 0c0 2.21 -4 6.8 1.21 6.8c2.369 0 3.79 0 3.79 4.05z"/><path d="M5 21h14"/>' }, // rubber-stamp
  image: { d: '<path d="M15 8h.01"/><path d="M3 6a3 3 0 0 1 3 -3h12a3 3 0 0 1 3 3v12a3 3 0 0 1 -3 3h-12a3 3 0 0 1 -3 -3v-12z"/><path d="M3 16l5 -5c.928 -.893 2.072 -.893 3 0l5 5"/><path d="M14 14l1 -1c.928 -.893 2.072 -.893 3 0l3 3"/>' }, // photo
  newpdf: { d: '<path d="M14 3v4a1 1 0 0 0 1 1h4"/><path d="M17 21h-10a2 2 0 0 1 -2 -2v-14a2 2 0 0 1 2 -2h7l5 5v11a2 2 0 0 1 -2 2z"/><path d="M12 11l0 6"/><path d="M9 14l6 0"/>' }, // file-plus
  pdf: { d: '<path d="M14 3v4a1 1 0 0 0 1 1h4"/><path d="M5 13v-8a2 2 0 0 1 2 -2h7l5 5v11a2 2 0 0 1 -2 2h-5.5m-9.5 -2h7m-3 -3l3 3l-3 3"/>' }, // file-import
  symsearch: { d: '<path d="M10 10m-6 0a6 6 0 1 0 12 0a6 6 0 1 0 -12 0"/><path d="M14.5 14.5l5.5 5.5"/><path d="M10 7l2.6 4.5h-5.2z"/><path d="M20 4v4"/><path d="M18 6h4"/>' }, // a magnifier over a symbol, with a plus (find more like it)
  scalebar: { d: '<path d="M3 13h18v4h-18z"/><path d="M3 13h4.5v4h-4.5z" fill="currentColor"/><path d="M12 13h4.5v4h-4.5z" fill="currentColor"/><path d="M6 8h12"/><path d="M6 6.5v3M18 6.5v3"/>' },
  truescale: { d: '<path d="M4 6h16v12h-16z"/><path d="M8 6v12"/><path d="M12 6v12"/><path d="M16 6v12"/><path d="M4 21h16"/><path d="M4 20v2"/><path d="M20 20v2"/>' }, // parking stalls over a dimension line
  hatchpat: { d: '<path d="M4 4h16v16h-16z"/><path d="M4 10l6 -6"/><path d="M4 16l12 -12"/><path d="M8 20l12 -12"/><path d="M14 20l6 -6"/>' }, // a box filled with a hatch: Hatch patterns
  linetype: { d: '<path d="M3 7h7"/><path d="M15 7h6"/><path d="M11.5 5.5v3l1.5 -3v3"/><path d="M3 17h4"/><path d="M11 17h2"/><path d="M17 17h4"/><path d="M8 15l2 4"/><path d="M10 15l-2 4"/><path d="M14 15l2 4"/><path d="M16 15l-2 4"/>' }, // a line broken by letters, a fence line
  stitch: { d: '<path d="M12 5h-7a1 1 0 0 0 -1 1v12a1 1 0 0 0 1 1h7"/><path d="M12 5h7a1 1 0 0 1 1 1v12a1 1 0 0 1 -1 1h-7"/><path d="M12 3v2m0 3v2m0 3v2m0 3v3"/><path d="M7 10l2 2l-2 2"/><path d="M17 10l-2 2l2 2"/>' }, // two sheets meeting at a match line
  resize: { d: '<path d="M3 5h11"/><path d="M12 7l2 -2l-2 -2"/><path d="M5 3l-2 2l2 2"/><path d="M19 10v11"/><path d="M17 19l2 2l2 -2"/><path d="M21 12l-2 -2l-2 2"/><path d="M3 10m0 2a2 2 0 0 1 2 -2h7a2 2 0 0 1 2 2v7a2 2 0 0 1 -2 2h-7a2 2 0 0 1 -2 -2z"/>' }, // dimensions
  autolink: { d: '<path d="M9 15l6 -6"/><path d="M11 6l.463 -.536a5 5 0 0 1 7.072 0a4.993 4.993 0 0 1 -.001 7.072"/><path d="M12.603 18.534a5.07 5.07 0 0 1 -7.127 0a4.972 4.972 0 0 1 0 -7.071l.524 -.463"/><path d="M16 19h6"/><path d="M19 16v6"/>' }, // link-plus
  labels: { d: '<path d="M7.5 7.5m-1 0a1 1 0 1 0 2 0a1 1 0 1 0 -2 0"/><path d="M3 6v5.172a2 2 0 0 0 .586 1.414l7.71 7.71a2.41 2.41 0 0 0 3.408 0l5.592 -5.592a2.41 2.41 0 0 0 0 -3.408l-7.71 -7.71a2 2 0 0 0 -1.414 -.586h-5.172a3 3 0 0 0 -3 3z"/>' }, // tag
  payitems: { d: '<path d="M5 4h14v16l-2.5 -1.5l-2.5 1.5l-2 -1.5l-2 1.5l-2.5 -1.5l-2.5 1.5z"/><path d="M9 8h6M9 12h6"/>' },
  payest: { d: '<path d="M12 3v18"/><path d="M16 7.5c0 -1.7 -1.8 -3 -4 -3s-4 1.3 -4 3s1.8 2.6 4 3s4 1.5 4 3.3s-1.8 3.2 -4 3.2s-4 -1.4 -4 -3"/>' },
  planchange: { d: '<path d="M4 4h7v7h-7z"/><path d="M13 13h7v7h-7z"/><path d="M15 6h3a1 1 0 0 1 1 1v3"/><path d="M17 8.5l2 2l2 -2"/><path d="M9 18h-3a1 1 0 0 1 -1 -1v-3"/><path d="M3 15.5l2 -2l2 2"/>' }, // one sheet for another: Plan change
  pins: { d: '<path d="M4 4h9v6h-3l-1.5 3l-1.5 -3h-3z"/><path d="M16 7h4M15 12h5M5 17h15M5 21h10"/>' }, // a pin's tab over its list (ours)
  issues: { d: '<path d="M9 5h10M9 12h10M9 19h10"/><path d="M4 4.5l1 1l2 -2M4 11.5l1 1l2 -2"/><path d="M5 19m-1 0a1 1 0 1 0 2 0a1 1 0 1 0 -2 0"/>' },
  merge: { d: '<path d="M7 18m-2 0a2 2 0 1 0 4 0a2 2 0 1 0 -4 0"/><path d="M7 6m-2 0a2 2 0 1 0 4 0a2 2 0 1 0 -4 0"/><path d="M17 12m-2 0a2 2 0 1 0 4 0a2 2 0 1 0 -4 0"/><path d="M7 8l0 8"/><path d="M7 8a4 4 0 0 0 4 4h4"/>' }, // git-merge
  reduce: { d: '<path d="M5 9l4 0l0 -4"/><path d="M3 3l6 6"/><path d="M5 15l4 0l0 4"/><path d="M3 21l6 -6"/><path d="M19 9l-4 0l0 -4"/><path d="M15 9l6 -6"/><path d="M19 15l-4 0l0 4"/><path d="M15 15l6 6"/>' }, // arrows-minimize
  ocr: { d: '<path d="M4 8v-2a2 2 0 0 1 2 -2h2"/><path d="M4 16v2a2 2 0 0 0 2 2h2"/><path d="M16 4h2a2 2 0 0 1 2 2v2"/><path d="M16 20h2a2 2 0 0 0 2 -2v-2"/><path d="M12 16v-7"/><path d="M9 9h6"/>' }, // text-recognition
  clear: { d: '<path d="M8 6h12"/><path d="M6 12h12"/><path d="M4 18h12"/>' }, // clear-all
  csv: { d: '<path d="M14 3v4a1 1 0 0 0 1 1h4"/><path d="M5 12v-7a2 2 0 0 1 2 -2h7l5 5v4"/><path d="M7 16.5a1.5 1.5 0 0 0 -3 0v3a1.5 1.5 0 0 0 3 0"/><path d="M10 20.25c0 .414 .336 .75 .75 .75h1.25a1 1 0 0 0 1 -1v-1a1 1 0 0 0 -1 -1h-1a1 1 0 0 1 -1 -1v-1a1 1 0 0 1 1 -1h1.25a.75 .75 0 0 1 .75 .75"/><path d="M16 15l2 6l2 -6"/>' }, // file-type-csv
  table: { d: '<path d="M3 5a2 2 0 0 1 2 -2h14a2 2 0 0 1 2 2v14a2 2 0 0 1 -2 2h-14a2 2 0 0 1 -2 -2v-14z"/><path d="M3 10h18"/><path d="M10 3v18"/>' }, // table
  columns: { d: '<path d="M3 3m0 1a1 1 0 0 1 1 -1h16a1 1 0 0 1 1 1v16a1 1 0 0 1 -1 1h-16a1 1 0 0 1 -1 -1zm6 -1v18m6 -18v18"/>' }, // columns-3
  report: { d: '<path d="M8 5h-2a2 2 0 0 0 -2 2v12a2 2 0 0 0 2 2h5.697"/><path d="M18 14v4h4"/><path d="M18 11v-4a2 2 0 0 0 -2 -2h-2"/><path d="M8 3m0 2a2 2 0 0 1 2 -2h2a2 2 0 0 1 2 2v0a2 2 0 0 1 -2 2h-2a2 2 0 0 1 -2 -2z"/><path d="M18 18m-4 0a4 4 0 1 0 8 0a4 4 0 1 0 -8 0"/><path d="M8 11h4"/><path d="M8 15h3"/>' }, // report
  unlock: { d: '<path d="M5 13a2 2 0 0 1 2 -2h10a2 2 0 0 1 2 2v6a2 2 0 0 1 -2 2h-10a2 2 0 0 1 -2 -2v-6z"/><path d="M11 16a1 1 0 1 0 2 0a1 1 0 0 0 -2 0"/><path d="M8 11v-5a4 4 0 0 1 8 0"/>' }, // lock-open
  lock: { d: '<path d="M5 13a2 2 0 0 1 2 -2h10a2 2 0 0 1 2 2v6a2 2 0 0 1 -2 2h-10a2 2 0 0 1 -2 -2v-6z"/><path d="M11 16a1 1 0 1 0 2 0a1 1 0 0 0 -2 0"/><path d="M8 11v-4a4 4 0 1 1 8 0v4"/>' }, // lock
  fdesign: { d: '<path d="M4 20h4l10.5 -10.5a2.828 2.828 0 1 0 -4 -4l-10.5 10.5v4"/><path d="M13.5 6.5l4 4"/><path d="M19.001 19m-2 0a2 2 0 1 0 4 0a2 2 0 1 0 -4 0"/><path d="M19.001 15.5v1.5"/><path d="M19.001 21v1.5"/><path d="M22.032 17.25l-1.299 .75"/><path d="M17.27 20l-1.3 .75"/><path d="M15.97 17.25l1.3 .75"/><path d="M20.733 20l1.3 .75"/>' }, // pencil-cog
  snapset: { d: '<path d="M14 6m-2 0a2 2 0 1 0 4 0a2 2 0 1 0 -4 0"/><path d="M4 6l8 0"/><path d="M16 6l4 0"/><path d="M8 12m-2 0a2 2 0 1 0 4 0a2 2 0 1 0 -4 0"/><path d="M4 12l2 0"/><path d="M10 12l10 0"/><path d="M17 18m-2 0a2 2 0 1 0 4 0a2 2 0 1 0 -4 0"/><path d="M4 18l11 0"/><path d="M19 18l1 0"/>' }, // adjustments-horizontal
  eye: { d: '<path d="M10 12a2 2 0 1 0 4 0a2 2 0 0 0 -4 0"/><path d="M21 12c-2.4 4 -5.4 6 -9 6c-3.6 0 -6.6 -2 -9 -6c2.4 -4 5.4 -6 9 -6c3.6 0 6.6 2 9 6"/>' }, // eye
  "eye-off": { d: '<path d="M10.585 10.587a2 2 0 0 0 2.829 2.828"/><path d="M16.681 16.673a8.717 8.717 0 0 1 -4.681 1.327c-3.6 0 -6.6 -2 -9 -6c1.272 -2.12 2.712 -3.678 4.32 -4.674m2.86 -1.146a9.055 9.055 0 0 1 1.82 -.18c3.6 0 6.6 2 9 6c-.666 1.11 -1.379 2.067 -2.138 2.87"/><path d="M3 3l18 18"/>' }, // eye-off
  comment: { d: '<path d="M8 9h8"/><path d="M8 13h6"/><path d="M18 4a3 3 0 0 1 3 3v8a3 3 0 0 1 -3 3h-5l-5 3v-3h-2a3 3 0 0 1 -3 -3v-8a3 3 0 0 1 3 -3h12z"/>' }, // message
  x: { d: '<path d="M18 6l-12 12"/><path d="M6 6l12 12"/>' }, // x
  plus: { d: '<path d="M12 5l0 14"/><path d="M5 12l14 0"/>' }, // plus
  dots: { d: '<path d="M5 12m-1 0a1 1 0 1 0 2 0a1 1 0 1 0 -2 0"/><path d="M12 12m-1 0a1 1 0 1 0 2 0a1 1 0 1 0 -2 0"/><path d="M19 12m-1 0a1 1 0 1 0 2 0a1 1 0 1 0 -2 0"/>' }, // dots
  "chevron-left": { d: '<path d="M15 6l-6 6l6 6"/>' }, // chevron-left
  'page-first': { d: '<path d="M7 6v12"/><path d="M17 6l-6 6l6 6"/>' }, // PlanMark: to the first page
  'page-last': { d: '<path d="M17 6v12"/><path d="M7 6l6 6l-6 6"/>' }, // PlanMark: to the last page
  "chevron-right": { d: '<path d="M9 6l6 6l-6 6"/>' }, // chevron-right
  "chevron-up": { d: '<path d="M6 15l6 -6l6 6"/>' }, // chevron-up
  "chevron-down": { d: '<path d="M6 9l6 6l6 -6"/>' }, // chevron-down
  "arrow-up": { d: '<path d="M12 5l0 14"/><path d="M18 11l-6 -6"/><path d="M6 11l6 -6"/>' }, // arrow-up
  "arrow-down": { d: '<path d="M12 5l0 14"/><path d="M18 13l-6 6"/><path d="M6 13l6 6"/>' }, // arrow-down
  indent: { d: '<path d="M20 6l-11 0"/><path d="M20 12l-7 0"/><path d="M20 18l-11 0"/><path d="M4 8l4 4l-4 4"/>' }, // indent-increase
  outdent: { d: '<path d="M20 6l-7 0"/><path d="M20 12l-9 0"/><path d="M20 18l-7 0"/><path d="M8 8l-4 4l4 4"/>' }, // indent-decrease
  pencil: { d: '<path d="M4 20h4l10.5 -10.5a2.828 2.828 0 1 0 -4 -4l-10.5 10.5v4"/><path d="M13.5 6.5l4 4"/>' }, // pencil
  check: { d: '<path d="M5 12l5 5l10 -10"/>' }, // check
  "expand-all": { d: '<path d="M9 12h6"/><path d="M12 9v6"/><path d="M3 5a2 2 0 0 1 2 -2h14a2 2 0 0 1 2 2v14a2 2 0 0 1 -2 2h-14a2 2 0 0 1 -2 -2v-14z"/>' }, // square-plus
  filter: { d: '<path d="M4 4h16v2.172a2 2 0 0 1 -.586 1.414l-4.414 4.414v7l-6 2v-8.5l-4.48 -4.928a2 2 0 0 1 -.52 -1.345v-2.227z"/>' }, // filter
  share: { d: '<path d="M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2 -2v-2"/><path d="M7 9l5 -5l5 5"/><path d="M12 4l0 12"/>' }, // upload

  // Ribbon (Home and Format tabs)
  cut: { d: '<path d="M6 7m-3 0a3 3 0 1 0 6 0a3 3 0 1 0 -6 0"/><path d="M6 17m-3 0a3 3 0 1 0 6 0a3 3 0 1 0 -6 0"/><path d="M8.6 8.6l10.4 10.4"/><path d="M8.6 15.4l10.4 -10.4"/>' }, // scissors
  copy: { d: '<path d="M7 7m0 2.667a2.667 2.667 0 0 1 2.667 -2.667h8.666a2.667 2.667 0 0 1 2.667 2.667v8.666a2.667 2.667 0 0 1 -2.667 2.667h-8.666a2.667 2.667 0 0 1 -2.667 -2.667z"/><path d="M4.012 16.737a2.005 2.005 0 0 1 -1.012 -1.737v-10c0 -1.1 .9 -2 2 -2h10c.75 0 1.158 .385 1.5 1"/>' }, // copy
  paste: { d: '<path d="M9 5h-2a2 2 0 0 0 -2 2v12a2 2 0 0 0 2 2h10a2 2 0 0 0 2 -2v-12a2 2 0 0 0 -2 -2h-2"/><path d="M9 3m0 2a2 2 0 0 1 2 -2h2a2 2 0 0 1 2 2v0a2 2 0 0 1 -2 2h-2a2 2 0 0 1 -2 -2z"/>' }, // clipboard
  pasteplace: { d: '<path d="M9 5h-2a2 2 0 0 0 -2 2v12a2 2 0 0 0 2 2h10a2 2 0 0 0 2 -2v-12a2 2 0 0 0 -2 -2h-2"/><path d="M9 3m0 2a2 2 0 0 1 2 -2h2a2 2 0 0 1 2 2v0a2 2 0 0 1 -2 2h-2a2 2 0 0 1 -2 -2z"/><path d="M9 14l2 2l4 -4"/>' }, // clipboard-check
  trash: { d: '<path d="M4 7l16 0"/><path d="M10 11l0 6"/><path d="M14 11l0 6"/><path d="M5 7l1 12a2 2 0 0 0 2 2h8a2 2 0 0 0 2 -2l1 -12"/><path d="M9 7v-3a1 1 0 0 1 1 -1h4a1 1 0 0 1 1 1v3"/>' }, // trash
  copybase: { d: '<path d="M9 7m0 2.667a2.667 2.667 0 0 1 2.667 -2.667h6.666a2.667 2.667 0 0 1 2.667 2.667v6.666a2.667 2.667 0 0 1 -2.667 2.667h-6.666a2.667 2.667 0 0 1 -2.667 -2.667z"/><path d="M6.012 14.737a2.005 2.005 0 0 1 -1.012 -1.737v-8c0 -1.1 .9 -2 2 -2h8c.75 0 1.158 .385 1.5 1"/><path d="M1.5 20.5h6"/><path d="M4.5 17.5v6"/>' }, // copy, and a base point (crosshair)
  duplicate: { d: '<path d="M7 9.667a2.667 2.667 0 0 1 2.667 -2.667h8.666a2.667 2.667 0 0 1 2.667 2.667v8.666a2.667 2.667 0 0 1 -2.667 2.667h-8.666a2.667 2.667 0 0 1 -2.667 -2.667z"/><path d="M4.012 16.737a2 2 0 0 1 -1.012 -1.737v-10c0 -1.1 .9 -2 2 -2h10c.75 0 1.158 .385 1.5 1"/><path d="M11 14h6"/><path d="M14 11v6"/>' }, // copy-plus
  painter: { d: '<path d="M3 21v-4a4 4 0 1 1 4 4h-4"/><path d="M21 3a16 16 0 0 0 -12.8 10.2"/><path d="M21 3a16 16 0 0 1 -10.2 12.8"/><path d="M10.6 9a9 9 0 0 1 4.4 4.4"/>' }, // brush
  tofront: { d: '<path class="f" d="M12 4l-8 4l8 4l8 -4l-8 -4"/><path d="M8 14l-4 2l8 4l8 -4l-4 -2"/><path d="M8 10l-4 2l8 4l8 -4l-4 -2"/>' }, // stack-front
  toback: { d: '<path d="M4 8l8 4l8 -4l-8 -4z"/><path class="f" d="M12 16l-4 -2l-4 2l8 4l8 -4l-4 -2l-4 2z"/><path d="M8 10l-4 2l4 2m8 0l4 -2l-4 -2"/>' }, // stack-back
  forward: { d: '<path d="M7 9.5l-3 1.5l8 4l8 -4l-3 -1.5"/><path d="M4 15l8 4l8 -4"/><path d="M12 11v-7"/><path d="M9 7l3 -3l3 3"/>' }, // stack-pop
  backward: { d: '<path d="M6 10l-2 1l8 4l8 -4l-2 -1"/><path d="M4 15l8 4l8 -4"/><path d="M12 4v7"/><path d="M15 8l-3 3l-3 -3"/>' }, // stack-push
  'al-left': { d: '<path d="M4 4l0 16"/><path d="M8 9m0 2a2 2 0 0 1 2 -2h8a2 2 0 0 1 2 2v2a2 2 0 0 1 -2 2h-8a2 2 0 0 1 -2 -2z"/>' }, // layout-align-left
  'al-center': { d: '<path d="M12 4l0 5"/><path d="M12 15l0 5"/><path d="M6 9m0 2a2 2 0 0 1 2 -2h8a2 2 0 0 1 2 2v2a2 2 0 0 1 -2 2h-8a2 2 0 0 1 -2 -2z"/>' }, // layout-align-center
  'al-right': { d: '<path d="M20 4l0 16"/><path d="M4 9m0 2a2 2 0 0 1 2 -2h8a2 2 0 0 1 2 2v2a2 2 0 0 1 -2 2h-8a2 2 0 0 1 -2 -2z"/>' }, // layout-align-right
  'al-top': { d: '<path d="M4 4l16 0"/><path d="M9 8m0 2a2 2 0 0 1 2 -2h2a2 2 0 0 1 2 2v8a2 2 0 0 1 -2 2h-2a2 2 0 0 1 -2 -2z"/>' }, // layout-align-top
  'al-middle': { d: '<path d="M4 12l5 0"/><path d="M15 12l5 0"/><path d="M9 6m0 2a2 2 0 0 1 2 -2h2a2 2 0 0 1 2 2v8a2 2 0 0 1 -2 2h-2a2 2 0 0 1 -2 -2z"/>' }, // layout-align-middle
  'al-bottom': { d: '<path d="M4 20l16 0"/><path d="M9 4m0 2a2 2 0 0 1 2 -2h2a2 2 0 0 1 2 2v8a2 2 0 0 1 -2 2h-2a2 2 0 0 1 -2 -2z"/>' }, // layout-align-bottom
  'dist-h': { d: '<path d="M4 4l0 16"/><path d="M20 4l0 16"/><path d="M9 6m0 2a2 2 0 0 1 2 -2h2a2 2 0 0 1 2 2v8a2 2 0 0 1 -2 2h-2a2 2 0 0 1 -2 -2z"/>' }, // layout-distribute-vertical (bars left and right: spaces across)
  'dist-v': { d: '<path d="M4 4l16 0"/><path d="M4 20l16 0"/><path d="M6 9m0 2a2 2 0 0 1 2 -2h8a2 2 0 0 1 2 2v2a2 2 0 0 1 -2 2h-8a2 2 0 0 1 -2 -2z"/>' }, // layout-distribute-horizontal (bars top and bottom: spaces down)
  'eye-off': { d: '<path d="M10.585 10.587a2 2 0 0 0 2.829 2.828"/><path d="M16.681 16.673a8.717 8.717 0 0 1 -4.681 1.327c-3.6 0 -6.6 -2 -9 -6c1.272 -2.12 2.712 -3.678 4.32 -4.674m2.86 -1.146a9.055 9.055 0 0 1 1.82 -.18c3.6 0 6.6 2 9 6c-.666 1.11 -1.379 2.067 -2.138 2.87"/><path d="M3 3l18 18"/>' }, // eye-off
  selectall: { d: '<path d="M8 8m0 1a1 1 0 0 1 1 -1h6a1 1 0 0 1 1 1v6a1 1 0 0 1 -1 1h-6a1 1 0 0 1 -1 -1z"/><path d="M12 20v.01"/><path d="M16 20v.01"/><path d="M8 20v.01"/><path d="M4 20v.01"/><path d="M4 16v.01"/><path d="M4 12v.01"/><path d="M4 8v.01"/><path d="M4 4v.01"/><path d="M8 4v.01"/><path d="M12 4v.01"/><path d="M16 4v.01"/><path d="M20 4v.01"/><path d="M20 8v.01"/><path d="M20 12v.01"/><path d="M20 16v.01"/><path d="M20 20v.01"/>' }, // select-all
  info: { d: '<path d="M3 12a9 9 0 1 0 18 0a9 9 0 0 0 -18 0"/><path d="M12 9h.01"/><path d="M11 12h1v4h1"/>' }, // info-circle
  addtool: { d: '<path d="M12 17l-6 4v-14a4 4 0 0 1 4 -4h4a4 4 0 0 1 4 4v5"/><path d="M16 19h6"/><path d="M19 16v6"/>' }, // bookmark-plus
  pin: { d: '<path d="M9 3.5h6"/><path d="M10 3.5v5.5l-3 3.5v1.5h10v-1.5l-3 -3.5v-5.5"/><path d="M12 14v7"/>' }, // pushpin (ours)
  titleblock: { d: '<rect x="3" y="4" width="18" height="16" rx="1.5"/><path d="M12 13.5h9"/><path d="M12 13.5v6.5"/><path d="M12 16.8h9"/><path d="M16.5 13.5v3.3"/>' }, // a sheet with its title block (ours)
  categories: { d: '<path d="M3.5 7a1.5 1.5 0 0 1 1.5 -1.5h4l2 2h8a1.5 1.5 0 0 1 1.5 1.5v8.5a1.5 1.5 0 0 1 -1.5 1.5h-14a1.5 1.5 0 0 1 -1.5 -1.5z"/><path d="M7.5 12h9"/><path d="M7.5 15h6"/>' }, // a folder of sheets (ours)
  collapseall: { d: '<path d="M7 4.5l5 4.5l5 -4.5"/><path d="M7 19.5l5 -4.5l5 4.5"/><path d="M4 12h16"/>' }, // fold in (ours)
  expandall: { d: '<path d="M7 8.5l5 -4.5l5 4.5"/><path d="M7 15.5l5 4.5l5 -4.5"/><path d="M4 12h16"/>' }, // fold out (ours)
  history: { d: '<path d="M12 8l0 4l2 2"/><path d="M3.05 11a9 9 0 1 1 .5 4m-.5 5v-5h5"/>' }, // history
  asmtakeoff: { d: '<path d="M4 3m0 2a2 2 0 0 1 2 -2h12a2 2 0 0 1 2 2v14a2 2 0 0 1 -2 2h-12a2 2 0 0 1 -2 -2z"/><path d="M8 7m0 1a1 1 0 0 1 1 -1h6a1 1 0 0 1 1 1v1a1 1 0 0 1 -1 1h-6a1 1 0 0 1 -1 -1z"/><path d="M8 14l0 .01"/><path d="M12 14l0 .01"/><path d="M16 14l0 .01"/><path d="M8 17l0 .01"/><path d="M12 17l0 .01"/><path d="M16 17l0 .01"/>' }, // calculator
  assemblies: { d: '<path d="M12 4l-8 4l8 4l8 -4l-8 -4"/><path d="M4 12l8 4l8 -4"/><path d="M4 16l8 4l8 -4"/>' }, // stack-2
  alltools: { d: '<path d="M4 4h6v6h-6z"/><path d="M14 4h6v6h-6z"/><path d="M4 14h6v6h-6z"/><path d="M17 14v6"/><path d="M14 17h6"/>' }, // PlanMark: every tool
  estimate: { d: '<path d="M6 3h9l4 4v14h-13z"/><path d="M15 3v4h4"/><path d="M9 11h3"/><path d="M9 15h3"/><path d="M15 10.5c-.4-.6-1.1-.9-1.7-.6c-.7.3-.6 1.1 0 1.4l.9.4c.7.3.8 1.2 0 1.5c-.7.3-1.4 0-1.8-.6"/><path d="M14.2 9.2v.6m0 4.3v.6"/>' }, // PlanMark: a priced sheet
  bold: { d: '<path d="M7 5h6a3.5 3.5 0 0 1 0 7h-6z"/><path d="M13 12h1a3.5 3.5 0 0 1 0 7h-7v-7"/>' }, // bold
  italic: { d: '<path d="M11 5l6 0"/><path d="M7 19l6 0"/><path d="M14 5l-4 14"/>' }, // italic
  // ---- PlanMark's own ----
  // Modify (CAD editing): the line being edited is solid, the result dashed or marked.
  cadoffset: { d: '<path d="M4 20v-8a6 6 0 0 1 6 -6h10"/><path d="M8 20v-8a2 2 0 0 1 2 -2h10" stroke-dasharray="2 2.5"/>' },
  cadtrim: { d: '<path d="M8 3v18"/><path d="M16 3v18"/><path d="M3 12h5"/><path d="M16 12h5"/><path d="M10 10l4 4M14 10l-4 4"/>' },
  cadextend: { d: '<path d="M19 3v18"/><path d="M3 12h7"/><path d="M10 12h8" stroke-dasharray="2 2.5"/><path d="M15 9l3 3l-3 3"/>' },
  cadbreak: { d: '<path d="M3 12h6"/><path d="M15 12h6"/><path d="M9 9v6"/><path d="M15 9v6"/>' },
  cadjoin: { d: '<path d="M3 17l6 -8"/><path d="M15 9l6 8"/><path d="M9 9h6"/><circle class="f" cx="9" cy="9" r="1.5"/><circle class="f" cx="15" cy="9" r="1.5"/>' },
  cadexplode: { d: '<path d="M4 18l4 -6"/><path d="M10 9h4"/><path d="M16 12l4 6"/><path d="M12 3v2M12 19v2M5 5l1.5 1.5M19 5l-1.5 1.5"/>' },
  cadreverse: { d: '<path d="M4 9h14l-3 -3"/><path d="M20 15h-14l3 3"/>' },
  cadfillet: { d: '<path d="M4 4v8a8 8 0 0 0 8 8h8"/><path d="M4 12v8h8" stroke-dasharray="2 2.5"/>' },
  cadchamfer: { d: '<path d="M4 4v10l6 6h10"/><path d="M4 14v6h6" stroke-dasharray="2 2.5"/>' },
  caddivide: { d: '<path d="M3 16h18"/><path d="M3 13v6M21 13v6"/><circle class="f" cx="9" cy="16" r="1.8"/><circle class="f" cx="15" cy="16" r="1.8"/><path d="M6 8h12"/>' },
  cadmeasure: { d: '<path d="M3 16h18"/><circle class="f" cx="7" cy="16" r="1.8"/><circle class="f" cx="12" cy="16" r="1.8"/><circle class="f" cx="17" cy="16" r="1.8"/><path d="M7 11v-3h5v3"/>' },
  cadmirror: { d: '<path d="M12 3v18" stroke-dasharray="2 2.5"/><path d="M9 7l-6 10h6z"/><path d="M15 7l6 10h-6z"/>' },
  cadmove: { d: '<path d="M12 3v18M3 12h18"/><path d="M9 6l3 -3l3 3M9 18l3 3l3 -3M6 9l-3 3l3 3M18 9l3 3l-3 3"/>' },
  cadcopy: { d: '<rect x="3" y="9" width="10" height="10" rx="1"/><rect x="11" y="3" width="10" height="10" rx="1" stroke-dasharray="2 2.5"/><path d="M8 14l7 -7"/>' },
  cadrotate: { d: '<path d="M20 11a8 8 0 1 0 -2.3 5.7"/><path d="M20 4v7h-7"/><circle class="f" cx="12" cy="12" r="1.5"/>' },
  cadscalef: { d: '<rect x="3" y="11" width="10" height="10" rx="1"/><path d="M3 3h18v18" stroke-dasharray="2 2.5"/><path d="M10 14l8 -8M13 6h5v5"/>' },
  cadstretch: { d: '<path d="M3 17h7l3 -6h8"/><rect x="11" y="4" width="10" height="16" stroke-dasharray="2 2.5"/><path d="M15 15l3 -3l-3 -3"/>' },
  cadlengthen: { d: '<path d="M3 12h11"/><path d="M14 12h7" stroke-dasharray="2 2.5"/><path d="M3 9v6"/><path d="M18 9l3 3l-3 3"/>' },
  cadpolar: { d: '<circle cx="12" cy="12" r="2"/><circle class="f" cx="12" cy="4" r="1.8"/><circle class="f" cx="19" cy="16" r="1.8"/><circle class="f" cx="5" cy="16" r="1.8"/><path d="M12 7v2M15 13l2 1.5M9 13l-2 1.5" stroke-dasharray="1 1.5"/>' },
  cadpath: { d: '<path d="M3 19c4 0 4 -12 9 -12s5 12 9 12" stroke-dasharray="2 2.5"/><rect class="f" x="2" y="16" width="3" height="3"/><rect class="f" x="10.5" y="5.5" width="3" height="3"/><rect class="f" x="19" y="16" width="3" height="3"/>' },
  cadgrid: { d: '<rect x="3" y="3" width="5" height="5" rx="1"/><rect x="10" y="3" width="5" height="5" rx="1"/><rect x="17" y="3" width="4" height="5" rx="1"/><rect x="3" y="10" width="5" height="5" rx="1"/><rect x="10" y="10" width="5" height="5" rx="1"/><rect x="3" y="17" width="5" height="4" rx="1"/>' },
  group: { d: '<path d="M3 3h4M3 3v4M21 3h-4M21 3v4M3 21h4M3 21v-4M21 21h-4M21 21v-4"/><rect x="7" y="7" width="6" height="6" rx="1"/><circle cx="15" cy="15" r="3"/>' },
  ungroup: { d: '<path d="M3 3h4M3 3v4M21 21h-4M21 21v-4" stroke-dasharray="2 2"/><rect x="5" y="5" width="6" height="6" rx="1"/><circle cx="17" cy="17" r="3"/>' },
  exportbax: { d: '<path d="M14 3v4a1 1 0 0 0 1 1h4"/><path d="M17 21h-10a2 2 0 0 1 -2 -2v-14a2 2 0 0 1 2 -2h7l5 5v11a2 2 0 0 1 -2 2z"/><path d="M9 15l3 -3l3 3M12 12v6"/>' },
  exportfdf: { d: '<path d="M14 3v4a1 1 0 0 0 1 1h4"/><path d="M17 21h-10a2 2 0 0 1 -2 -2v-14a2 2 0 0 1 2 -2h7l5 5v11a2 2 0 0 1 -2 2z"/><path d="M9 15l3 -3l3 3M12 12v6"/>' },
  dim: { d: '<path d="M4 16v-9M20 16v-9"/><path d="M4 10h16"/><path d="M7 8l-3 2l3 2M17 8l3 2l-3 2"/><path d="M4 19h16" stroke-dasharray="2 2.5"/>' },
  qty: { d: '<rect x="3" y="6" width="18" height="12" rx="2"/><path d="M7 10v4M6 11l1 -1"/><path d="M10 10h2a1 1 0 0 1 0 2h-1a1 1 0 0 0 0 2h2"/><path d="M15 12h3"/>' },
  readscales: { d: '<rect x="3" y="4" width="18" height="16" rx="1.5"/><path d="M13 14h8M13 14v6"/><path d="M15 17h4"/><path d="M6 8h6M6 11h4" stroke-dasharray="1.5 2"/>' },
  selcontent: { d: '<path d="M3 3h4M3 3v4M21 3h-4M21 3v4M3 21h4M3 21v-4M21 21h-4M21 21v-4" stroke-dasharray="2 2"/><path d="M7 15l3 -4l3 3l4 -6"/>' },
  rotl: { d: '<path d="M4 11a8 8 0 1 1 2.3 5.7"/><path d="M4 4v7h7"/>' },
  rotr: { d: '<path d="M20 11a8 8 0 1 0 -2.3 5.7"/><path d="M20 4v7h-7"/>' },
  fliph: { d: '<path d="M12 3v18" stroke-dasharray="2 2.5"/><path d="M9 7l-6 10h6z"/><path d="M15 7l6 10h-6z" class="f"/>' },
  flipv: { d: '<path d="M3 12h18" stroke-dasharray="2 2.5"/><path d="M7 9l10 -6v6z"/><path d="M7 15l10 6v-6z" class="f"/>' },
  tomarkups: { d: '<path d="M4 18l5 -8l4 4l4 -7"/><circle cx="4" cy="18" r="1.6"/><circle cx="9" cy="10" r="1.6"/><circle cx="13" cy="14" r="1.6"/><circle cx="17" cy="7" r="1.6"/><path d="M15 20h6M18 17v6" transform="translate(0 -3)"/>' },
  redactapply: { d: '<rect class="f" x="4" y="9" width="12" height="4" rx="1"/><path d="M4 5h16M4 17h8"/><path d="M15 17l2 2l4 -4"/>' },
  recolor: { d: '<path d="M12 21a9 9 0 0 1 0 -18c4.97 0 9 3.582 9 8c0 1.06 -.474 2.078 -1.318 2.828c-.844 .75 -1.989 1.172 -3.182 1.172h-2.5a2 2 0 0 0 -1 3.75a1.3 1.3 0 0 1 -1 2.25"/><circle cx="7.5" cy="10.5" r="1"/><circle cx="12" cy="7.5" r="1"/><circle cx="16.5" cy="10.5" r="1"/>' },
  unflatten: { d: '<path d="M4 20h16"/><path d="M6 16l6 -10l6 10"/><path d="M12 6v8M9 9l3 -3l3 3"/>' },
  live: { d: '<circle cx="8" cy="8" r="3"/><circle cx="16" cy="8" r="3"/><path d="M2 20a6 6 0 0 1 12 0M10 20a6 6 0 0 1 12 0"/>' },
  liverec: { d: '<path d="M9 5h-2a2 2 0 0 0 -2 2v12a2 2 0 0 0 2 2h10a2 2 0 0 0 2 -2v-12a2 2 0 0 0 -2 -2h-2"/><rect x="9" y="3" width="6" height="4" rx="1"/><path d="M9 12h6M9 16h4"/>' },
  cadscale: { d: '<path d="M4 20h16"/><path d="M4 17v6M20 17v6" transform="translate(0 -3)"/><path d="M6 13l10 -10"/><path d="M11 3h5v5"/>' },
  "rotate-left": { d: '<path d="M5 10.5a7.5 7.5 0 1 1 2.2 6"/><path d="M4.5 5v5.5h5.5"/>' },
  "rotate-right": { d: '<path d="M19 10.5a7.5 7.5 0 1 0 -2.2 6"/><path d="M19.5 5v5.5h-5.5"/>' },
  page: { d: '<rect x="3" y="3" width="7.5" height="10" rx="1.5"/><rect x="13.5" y="3" width="7.5" height="10" rx="1.5"/><path d="M12 15.5v6M9 18.5h6"/>' },
  "collapse-all": { d: '<path d="M9 12h6"/><path d="M3 5a2 2 0 0 1 2 -2h14a2 2 0 0 1 2 2v14a2 2 0 0 1 -2 2h-14a2 2 0 0 1 -2 -2v-14z"/>' },
  // Up and down in the box: the box drawn round the text, so they don't look like the across ones
  "valign-top": { d: '<rect x="3" y="3" width="18" height="18" rx="2.5"/><path d="M7 7.5h10M7 11h10"/>' },
  "valign-middle": { d: '<rect x="3" y="3" width="18" height="18" rx="2.5"/><path d="M7 10.25h10M7 13.75h10"/>' },
  "valign-bottom": { d: '<rect x="3" y="3" width="18" height="18" rx="2.5"/><path d="M7 13h10M7 16.5h10"/>' },
  edittext: { d: '<path d="M4 7v-2h11v2"/><path d="M9.5 5v14"/><path d="M7.5 19h4"/><path d="M20.4 12.6a1.4 1.4 0 0 0 -2 -2l-5.4 5.4v2h2z"/>' },
  redact: { d: '<path d="M4 6h16"/><rect class="f" x="4" y="10" width="16" height="4" rx="1"/><path d="M4 18h10"/>' },
  callout: { d: '<rect x="10" y="3" width="11" height="8" rx="2"/><path d="M11 11l-7 8"/><path d="M7.6 17.6l-3.6 1.4l.9 -3.8"/>' },
  polyline: { d: '<path d="M4 18l5 -9l5 5l6 -8"/>' },
  arc: { d: '<path d="M4 17a8 8 0 0 1 16 0"/><circle cx="4" cy="17" r="1.3"/><circle cx="20" cy="17" r="1.3"/><circle cx="12" cy="9" r="1.3"/>' },
  polygon: { d: '<path d="M12 3.5l8 5.5l-3 10.5h-10l-3 -10.5z"/>' },
  freepen: { d: '<path d="M17 3.5l3.5 3.5l-10 10l-4.5 1l1 -4.5z"/><path d="M3 21c2 -1.5 3.5 -1.5 5 0s3 1.5 5 0"/>' }, // a pen nib over a squiggle
  pen: { d: '<path d="M14.5 4.5l5 5l-8 8h-5v-5z"/><path d="M12 7l5 5"/><path d="M3 21h7"/>' }, // a marker tip over a stroke
  ellipse: { d: '<ellipse cx="12" cy="12" rx="9" ry="6"/>' },
  // Sketch to Scale: the shape above a dimension line (drawn at real lengths you type) (PlanMark)
  skpolygon: { d: '<path d="M12 2.5l7.5 4.5l-2.5 8h-10l-2.5 -8z"/><path d="M3 21h18"/><path d="M3 19v4M21 19v4"/>' },
  skrect: { d: '<rect x="4" y="3" width="16" height="12" rx="1.5"/><path d="M3 21h18"/><path d="M3 19v4M21 19v4"/>' },
  skellipse: { d: '<ellipse cx="12" cy="9" rx="8.5" ry="5.5"/><path d="M3 21h18"/><path d="M3 19v4M21 19v4"/>' },
  skpolyline: { d: '<path d="M3.5 15l5 -9l4.5 5l7 -8"/><path d="M3 21h18"/><path d="M3 19v4M21 19v4"/>' },
  cloud: { d: '<path d="M4.5 7.5a2.5 2.5 0 0 1 5 0a2.5 2.5 0 0 1 5 0a2.5 2.5 0 0 1 5 0a2.25 2.25 0 0 1 0 4.5a2.25 2.25 0 0 1 0 4.5a2.5 2.5 0 0 1 -5 0a2.5 2.5 0 0 1 -5 0a2.5 2.5 0 0 1 -5 0a2.25 2.25 0 0 1 0 -4.5a2.25 2.25 0 0 1 0 -4.5z"/>' },
  cloudplus: { d: '<path d="M8 4a2 2 0 0 1 4 0a2 2 0 0 1 4 0a2 2 0 0 1 4 0a1.5 1.5 0 0 1 0 3a1.5 1.5 0 0 1 0 3a2 2 0 0 1 -4 0a2 2 0 0 1 -4 0a2 2 0 0 1 -4 0a1.5 1.5 0 0 1 0 -3a1.5 1.5 0 0 1 0 -3z"/><path d="M9.5 12l-5.5 7"/><path d="M7.4 17.1l-3.4 1.9l.4 -3.9"/>' },
  viewport: { d: '<rect x="3" y="5" width="18" height="14" rx="2" stroke-dasharray="3 3"/><path d="M7 15h10"/><path d="M7 13.5v3M12 14v2M17 13.5v3"/>' },
  measure: { d: '<path d="M4 12h16"/><path d="M4 8v8M20 8v8"/><path d="M7 10l-3 2l3 2M17 10l3 2l-3 2"/>' },
  area: { d: '<path d="M4 8l7 -4l9 5l-2 10l-12 1z"/><path d="M8 14l4 -4M10 17l6 -6"/>' },
  fillarea: { d: '<path d="M3 4h12v9h-12z" stroke-dasharray="2 2"/><path d="M14.5 13.5l3.5 -3.5l3 3l-3.5 3.5z"/><path d="M14.5 13.5c-1.2 1.6 -1.2 3 0 4c1.2 -1 1.2 -2.4 0 -4z" fill="currentColor"/><path d="M5 20h14"/>' }, // a dashed outline, a paint bucket tipping into it
  hatcharea: { d: '<path d="M3 3h11v11h-11z"/><path d="M3 9l6 -6M3 14l11 -11M8 14l6 -6"/><path d="M16 16m-3 0a3 3 0 1 0 6 0a3 3 0 1 0 -6 0"/><path d="M18.2 18.2l2.8 2.8"/>' }, // a hatched patch and a magnifier (find every patch like it)
  polylength: { d: '<path d="M4 18l5 -9l5 5l6 -8"/><circle class="f" cx="4" cy="18" r="1.6"/><circle class="f" cx="9" cy="9" r="1.6"/><circle class="f" cx="14" cy="14" r="1.6"/><circle class="f" cx="20" cy="6" r="1.6"/>' },
  volume: { d: '<path d="M4 8l8 -4l8 4v8l-8 4l-8 -4z"/><path d="M4 8l8 4l8 -4M12 12v8"/>' },
  alignment: { d: '<path d="M3 17c4 0 5 -10 9 -10s5 10 9 10"/><path d="M3 15v4M21 15v4M12 5v4"/>' },
  nelabel: { d: '<path d="M4 20l5 -5"/><path d="M12 4v8M12 4l-2 2M12 4l2 2"/><path d="M15 9h6M21 9l-2 -2M21 9l-2 2"/>' },
  points: { d: '<path d="M6 6m-1.5 0a1.5 1.5 0 1 0 3 0a1.5 1.5 0 1 0 -3 0M17 9m-1.5 0a1.5 1.5 0 1 0 3 0a1.5 1.5 0 1 0 -3 0M9 17m-1.5 0a1.5 1.5 0 1 0 3 0a1.5 1.5 0 1 0 -3 0"/><path d="M14 19h7M18 16l3 3l-3 3"/>' },
  stalabel: { d: '<path d="M4 20l5 -5"/><rect x="9" y="5" width="12" height="8" rx="1.5"/><path d="M12 9h6"/>' },
  grade: { d: '<path d="M3 18l18 -9"/><path d="M13 13v5h-10" stroke-dasharray="2 2"/><path d="M15 18h6"/>' },
  radius: { d: '<circle cx="12" cy="12" r="9"/><path d="M12 12l6.4 -6.4"/><circle class="f" cx="12" cy="12" r="1.5"/>' },
  countlbl: { d: '<circle class="f" cx="6" cy="14" r="3"/><path d="M11 11h10M11 15h7"/>' }, // a count marker with its label beside it
  count: { d: '<circle class="f" cx="6.5" cy="7" r="2.5"/><circle class="f" cx="17.5" cy="6.5" r="2.5"/><circle class="f" cx="11.5" cy="17" r="2.5"/>' },
  ftext: { d: '<rect x="3" y="7" width="18" height="10" rx="2"/><path d="M7 10v4"/>' },
  fdrop: { d: '<rect x="3" y="7" width="18" height="10" rx="2"/><path d="M14 11l2 2l2 -2"/>' },
  snapcontent: { d: '<path d="M4 8v-2a2 2 0 0 1 2 -2h2M16 4h2a2 2 0 0 1 2 2v2M20 16v2a2 2 0 0 1 -2 2h-2M8 20h-2a2 2 0 0 1 -2 -2v-2"/><path d="M8 16v-6l4 -2l4 2v6z"/>' },
  note: { d: '<path d="M5 4h14v11l-5 5h-9z"/><path class="f" d="M14 20v-5h5"/><path d="M8.5 8.5h7M8.5 12h5"/>' },
  flag: { d: '<path class="f" d="M2.5 12l3.5 -4.5h10v9h-10z"/><path d="M16 7.5h5.5v9h-5.5"/>' },
  snap: { d: '<rect x="8" y="8" width="8" height="8" rx="1"/><path d="M12 3v3M12 18v3M3 12h3M18 12h3"/>' },
  snapmk: { d: '<path d="M6 18l10 -10"/><circle cx="6" cy="18" r="2"/><rect x="15" y="4" width="5" height="5" rx="1"/>' },
  bates: { d: '<rect x="5" y="3" width="14" height="18" rx="2"/><path d="M8 7h8"/><path d="M9 13.5v4M11.5 13.5v4M14 13.5v4M16 13.5v4"/>' },
  hf: { d: '<rect x="5" y="3" width="14" height="18" rx="2"/><path d="M8 6.5h8M8 17.5h5"/>' },
  uncrop: { d: '<path d="M8 5v10a1 1 0 0 0 1 1h10"/><path d="M5 8h10a1 1 0 0 1 1 1v10"/><path d="M3 21l18 -18"/>' },
  flatten: { d: '<path d="M12 3v7M9 7l3 3l3 -3"/><path d="M4 14l8 4l8 -4"/><path d="M4 18l8 4l8 -4"/>' },
  legend: { d: '<rect x="3" y="4" width="18" height="16" rx="2"/><rect class="f" x="6" y="8" width="2.5" height="2.5" rx=".5"/><rect class="f" x="6" y="13.5" width="2.5" height="2.5" rx=".5"/><path d="M11 9.25h6M11 14.75h6"/>' },
  batch: { d: '<path d="M8 4h10a2 2 0 0 1 2 2v10"/><rect x="4" y="8" width="12" height="13" rx="2"/><path d="M7 18h6M10 18v-3"/><circle cx="10" cy="13" r="1.5"/>' },
  batchlink: { d: '<path d="M8 4h10a2 2 0 0 1 2 2v10"/><rect x="4" y="8" width="12" height="13" rx="2"/><path d="M8.5 16.5l3 -3"/><path d="M10 12.5l.5 -.5a1.8 1.8 0 0 1 2.5 2.5l-.5 .5M10 17.5l-.5 .5a1.8 1.8 0 0 1 -2.5 -2.5l.5 -.5"/>' },
  slipsheet: { d: '<path d="M15 3v4a1 1 0 0 0 1 1h4"/><path d="M18 17h-7a2 2 0 0 1 -2 -2v-10a2 2 0 0 1 2 -2h4l5 5v7a2 2 0 0 1 -2 2z"/><path d="M16 17v2a2 2 0 0 1 -2 2h-7a2 2 0 0 1 -2 -2v-10a2 2 0 0 1 2 -2h2"/>' }, // files: a new sheet over the old
  project: { d: '<path d="M3 7a2 2 0 0 1 2 -2h4l2 2h8a2 2 0 0 1 2 2v9a2 2 0 0 1 -2 2h-14a2 2 0 0 1 -2 -2z"/><circle cx="10" cy="13.5" r="1.6"/><circle cx="15" cy="13.5" r="1.6"/><path d="M7.5 17.5a2.5 2.5 0 0 1 5 0M12.5 17.5a2.5 2.5 0 0 1 5 0"/>' }, // a shared folder (two people in it)
  sets: { d: '<path d="M7 4h11a2 2 0 0 1 2 2v10"/><rect x="3" y="7" width="14" height="14" rx="2"/><path d="M11 16.5h6M11 16.5v4.5"/>' },
  replace: { d: '<path d="M2.6 15l2.9-8.5L8.4 15M3.6 12.3h3.8"/><path d="M1.8 10.2h7.4"/><path d="M10.4 10.5h3M12 8.9l1.6 1.6-1.6 1.6"/><path d="M14.8 6.5V15h2a2.1 2.1 0 0 0 0-4.3h-2 1.8a2.1 2.1 0 0 0 0-4.2z"/>', vb: 20 },
  verifyscale: { d: '<path d="M3 14v6"/><path d="M21 14v6"/><path d="M3 17h18"/><path d="M8 8l3 3l5 -6"/>' }, // a dimension line with a check
  thin: { d: '<path d="M4 20l16 -16"/><path d="M6 6l4 4"/><path d="M7 10h3v-3"/><path d="M18 18l-4 -4"/><path d="M17 14h-3v3"/>' }, // a line, squeezed thin
};

// Other names for the same drawing, so a control can say what it is and still share art.
// Where the text sits in its box, as one picture: across (left, center, right) and up and down (top,
// middle, bottom). The Style bar's Alignment button shows the one that's set (textpos-center-top …).
{
  const xs = { left: [6.5, 6.5], center: [6.5, 8.5], right: [6.5, 10.5] };
  const ys = { top: 8, middle: 10.25, bottom: 12.5 };
  for (const [h, [x1, x2]] of Object.entries(xs)) for (const [v, y] of Object.entries(ys)) {
    GLYPHS[`textpos-${h}-${v}`] = { d: `<rect x="3" y="3" width="18" height="18" rx="2.5"/><path d="M${x1} ${y}h11M${x2} ${y + 3.5}h7"/>` };
  }
}

const ALIASES = {
  croppreset: 'crop', pagescale: 'scales', sigs: 'sign', bookmarks: 'bookmark', markups: 'list', links: 'link', preview: 'eye', fold: 'chevron-up', cmd: 'search', vps: 'viewport', "field.text": 'ftext', "field.checkbox": 'fcheck', "field.radio": 'fradio', "field.choice": 'fdrop', "field.sig": 'sign', "field.link": 'link',
};

const SIZES = new Set(['xs', 'sm', 'md', 'lg']);

export function hasIcon(name) { return !!GLYPHS[ALIASES[name] || name]; }

// The two-tone look (Settings › Button artwork › Two-tone) gives closed shapes a soft fill of the
// icon's color: paths that end closed (z), whole circles drawn as two arcs, and rects, circles,
// ellipses and polygons. Marked once per icon with class "s"; the plain look ignores it.
const CIRCLE = /^M[\d.\s-]+m-?[\d.]+ 0a([\d.]+) \1 0 1 0 [\d.]+ 0a\1 \1 0 1 0 -[\d.]+ 0$/;
const softened = new Map();
function soften(d) {
  if (softened.has(d)) return softened.get(d);
  const out = d.replace(/<(path|rect|circle|ellipse|polygon)\b([^>]*?)(\/?)>/g, (m, tag, attrs, end) => {
    if (/\bclass=/.test(attrs)) return m;
    let closed = tag !== 'path';
    if (!closed) { const dd = (attrs.match(/\bd="([^"]*)"/) || [])[1]?.trim() || ''; closed = /z$/i.test(dd) || CIRCLE.test(dd); }
    return closed ? `<${tag} class="s"${attrs}${end}>` : m;
  });
  softened.set(d, out);
  return out;
}

export function icon(name, size = 'md') {
  const g = GLYPHS[ALIASES[name] || name];
  if (!g) { console.warn(`PlanMark: no icon named "${name}"`); return ''; }
  const vb = g.vb || 24;
  const cls = SIZES.has(size) && size !== 'md' ? ` icon-${size}` : '';
  return `<svg class="icon${cls}" viewBox="0 0 ${vb} ${vb}" aria-hidden="true" focusable="false">${soften(g.d)}</svg>`;
}

// Replace <svg data-icon="name" data-size="sm"></svg> placeholders with the real icons.
export function hydrateIcons(root = document) {
  for (const el of root.querySelectorAll('svg[data-icon]')) el.outerHTML = icon(el.dataset.icon, el.dataset.size);
}

export const ICON_NAMES = Object.keys(GLYPHS);
