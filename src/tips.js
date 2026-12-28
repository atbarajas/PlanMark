// "Did you know?" on the start screen: one tip at a time, about things people don't stumble on.
// Text only (no pictures to go stale when the screens change). Keys go in {braces} and show as keys
// (the Windows app reads ⌘ as Ctrl). `show`, if any, is what "Show me" does:
//   'tool:<id>'  a practice sheet opens with that tool on
//   'palette'    command search opens
//   'prefs'      Preferences opens
//   'idea'       Help › Suggest a Feature… opens
// A tip with no `show` has no Show me button: it's done right where it says.

export const TIPS = [
  { id: 'undopoint', title: 'Take back a point while you draw',
    text: 'Drawing a polyline, area, cloud or length point by point? {⌘Z} or {Backspace} takes off the last point, and again for the one before. Your earlier markups stay as they are.',
    show: 'tool:polyline' },
  // (second, so it comes up early: the tips go in order, one per visit)
  { id: 'feedback', title: 'Tell us what would help',
    text: 'Help › Suggest a Feature… and Help › Report a Bug… send a note on GitHub (it needs a free GitHub account).',
    show: 'idea' },
  { id: 'cmdsearch', title: 'Find any command by typing',
    text: '{⌘K} opens command search: type a few letters of a tool, command, panel or setting, then press {Enter}.',
    show: 'palette' },
  { id: 'sketch', title: 'Sketch to scale',
    text: 'Click where a line starts, type its length, press {Tab} for the angle, then {Enter}. Each side of a polyline or area works the same way.',
    show: 'tool:line' },
  { id: 'polar', title: 'Lock lines to set angles',
    text: 'While drawing, press {F10} for polar tracking: the point locks to set angles, with the length and angle shown by the pointer. {F10} again turns it off.',
    show: 'tool:polyline' },
  { id: 'names', title: 'Give your takeoffs names',
    text: 'Count, Length, Area and Volume have a name box above the drawing. Type a name (Water main, say), and the next ones with that name match its style and add up under it.',
    show: 'tool:count' },
  { id: 'pin', title: 'Pin the files you always use',
    text: 'Point at a file under Recent on this screen and click its pin: it stays at the top under Pinned, whatever you open after it.' },
  { id: 'readscales', title: 'Set the scale of a whole set at once',
    text: 'Measure › Read scales reads the scale written on every sheet, checks it against the scale bars, and catches half-size (11×17) prints.' },
  { id: 'spacepan', title: 'Move the page with any tool on',
    text: 'Hold {Space} and drag to move the page, whichever tool you\'re using. Let go and carry on drawing.' },
  { id: 'prefsearch', title: 'Find a setting by name',
    text: 'Preferences has a search box: type rulers, snap or zoom to go straight to it. Each setting has a line saying what it does.',
    show: 'prefs' },
];

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

// A tip's text as HTML: escaped, with {keys} as <kbd>.
export const tipText = (t) => esc(t.text).replace(/\{([^{}]+)\}/g, '<kbd>$1</kbd>');

// The tip at n, wrapping round both ways (‹ from the first goes to the last).
export const tipAt = (n) => ((Math.trunc(n) % TIPS.length) + TIPS.length) % TIPS.length;
