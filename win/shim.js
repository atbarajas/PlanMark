// Runs in every PlanMark page in the Windows app, before the app's own code.
// 1. window.planmarkWinHost.postMessage(msg) → Promise: the same call the Mac app offers as
//    window.webkit.messageHandlers.host.postMessage, carried over WebView2's message channel.
// 2. Keyboard shortcuts: on the Mac the menu bar takes ⌘-keys before the page; here the same
//    commands are given to Ctrl-keys (the menu bar shows them, this does the work).
// 3. Shortcut labels in the page (⌘S, ⇧⌘Z, ⌥-click) read the Windows way (Ctrl+S, Ctrl+Shift+Z, Alt-click).
(() => {
  const wv = window.chrome && window.chrome.webview;
  if (!wv) return;
  const pending = new Map();
  let seq = 0;
  wv.addEventListener('message', (e) => {
    const m = e.data;
    if (!m || m.__reply == null) return;
    const p = pending.get(m.__reply);
    if (!p) return;
    pending.delete(m.__reply);
    if (m.error != null) p.reject(new Error(m.error)); else p.resolve(m.result);
  });
  const post = (msg, objects) => new Promise((resolve, reject) => {
    const id = ++seq;
    pending.set(id, { resolve, reject });
    const body = Object.assign({}, msg, { __id: id });
    if (objects && objects.length) wv.postMessageWithAdditionalObjects(body, objects); else wv.postMessage(body);
  });
  window.planmarkWinHost = {
    postMessage: (msg) => post(msg),
    // The paths of files dropped from Explorer (so they save back in place). [] where unknown.
    dropPaths: (files) => post({ cmd: 'dropPaths' }, files).catch(() => []),
  };
  window.PLANMARK_WIN = true;

  // ---------- keyboard ----------
  const KEYS = {
    'c+n': 'newPdf', 'c+o': 'open', 'c+s': 'save', 'c+s+s': 'saveAs',
    'c+p': 'print', 'c+w': 'closeTab', 'c+f4': 'closeTab', 'c+s+w': '#closeWindow', 'c+s+t': 'reopenTab',
    'c+z': 'undo', 'c+s+z': 'redo', 'c+y': 'redo',
    'c+x': '@cut', 'c+c': '@copy', 'c+v': '@paste', 'c+s+v': 'pasteInPlace', 'c+a+c': 'copyBase', 'c+d': 'duplicate', 'c+a': 'selectAll',
    'c+f': 'find', 'f3': 'findNext', 's+f3': 'findPrev', 'c+k': 'palette',
    'c+=': 'zoomIn', 'c++': 'zoomIn', 'c+-': 'zoomOut', 'c+9': 'fitPage', 'c+0': 'fit', 'c+8': 'actualSize',
    'c+4': 'singlePage', 'c+5': 'continuous', 'c+2': 'split', 'c+s+2': 'unsplit', 'c+\\': 'split',
    'c+enter': 'present', 'c+s+enter': 'presentStart', 'c+r': 'rulers',
    'c+l': 'goToPage', 'a+arrowleft': 'goBack', 'c+arrowleft': 'prevPage', 'c+arrowright': 'nextPage',
    'c+a+[': 'prevSheet', 'c+a+]': 'nextSheet', 'c+s+k': 'compare',
    'c+j': 'bringForward', 'c+s+j': 'bringFront', 'c+[': 'sendBackward', 'c+s+[': 'sendBack',
    'c+a+l': 'alignLeft', 'c+a+e': 'alignCenter', 'c+a+r': 'alignRight', 'c+a+t': 'alignTop', 'c+a+m': 'alignMiddle', 'c+a+b': 'alignBottom',
    'c+s+n': 'insertPage', 'c+s+i': 'insertPdf', 'c+s+x': 'extractPages', 'c+s+d': 'deletePages', 'c+s+r': 'rotatePages',
    'c+s+o': 'ocr', 'c+s+m': 'flatten', 'c+s+u': 'unflatten', 'c+s+f8': 'snapPdf', 'c+s+f7': 'snapMarkups',
    'c+tab': 'nextTab', 'c+s+tab': 'prevTab', 'c+/': 'shortcuts', 'f1': 'shortcuts', 'f11': '#fullScreen',
  };
  // Keys a typing box keeps for itself (its own Cut, Copy, Paste, Undo, word jumps, ⌘↩…).
  const TEXT_KEYS = new Set(['c+x', 'c+c', 'c+v', 'c+a', 'c+z', 'c+s+z', 'c+y', 'a+arrowleft', 'c+arrowleft', 'c+arrowright', 'c+enter', 'c+s+enter']);
  const editing = () => {
    const a = document.activeElement;
    return !!a && (a.matches('input, textarea, select') || a.isContentEditable);
  };
  const combo = (e) => {
    let k = e.key.toLowerCase();
    if (k === '_') k = '-';
    // Digits and brackets by the key itself, so Ctrl+Shift+2 and Ctrl+Shift+[ read as such (not @ or {).
    const m = /^Digit(\d)$/.exec(e.code || '');
    if (m) k = m[1];
    else if (e.code === 'BracketLeft') k = '[';
    else if (e.code === 'BracketRight') k = ']';
    else if (e.altKey && /^Key[A-Z]$/.test(e.code || '')) k = e.code.slice(3).toLowerCase();
    const shift = e.shiftKey && !['+', '_'].includes(e.key);
    return (e.ctrlKey ? 'c+' : '') + (e.altKey ? 'a+' : '') + (shift ? 's+' : '') + k;
  };
  async function edit(name) {
    const host = window.planmarkWinHost.postMessage;
    let os = null;
    try { os = name === 'paste' ? await host({ cmd: 'pasteboardImage' }) : { count: await host({ cmd: 'pasteboardCount' }) }; } catch { /* no clipboard */ }
    return window.planmarkHost && window.planmarkHost.edit(name, os);
  }
  window.planmarkWinHost.edit = edit;
  window.addEventListener('keydown', (e) => {
    if (e.metaKey || e.isComposing) return;
    const c = combo(e);
    const name = KEYS[c];
    if (!name || !window.planmarkHost) return;
    if (TEXT_KEYS.has(c) && editing()) return;
    if (name[0] === '@' && document.querySelector('dialog[open]:not(.floating)')) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    if (name[0] === '#') window.planmarkWinHost.postMessage({ cmd: 'winCommand', name: name.slice(1) }).catch(() => {});
    else if (name[0] === '@') edit(name.slice(1));
    else window.planmarkHost.command(name);
  }, true);

  // ---------- shortcut labels ----------
  const NAMES = { '⌘': 'Ctrl', '⌃': 'Ctrl', '⌥': 'Alt', '⇧': 'Shift' };
  const KEYNAMES = { '⌫': 'Delete', '⌦': 'Delete', '↩': 'Enter', '⏎': 'Enter', '⇥': 'Tab', '⎋': 'Esc', '−': '-' };
  const ORDER = ['Ctrl', 'Alt', 'Shift'];
  const SYM = /[⌘⌃⌥⇧⌫⌦↩⏎⇥⎋]/;
  function label(s) {
    if (!SYM.test(s)) return s;
    s = s.replace(/⌘\/Ctrl/g, '⌘').replace(/⌘Return/g, '⌘↩').replace(/⌘ ?\+ ?scroll/g, 'Ctrl + scroll');
    let out = '';
    for (let i = 0; i < s.length;) {
      if (!NAMES[s[i]]) { out += KEYNAMES[s[i]] || s[i]; i++; continue; }
      const mods = new Set();
      while (i < s.length && NAMES[s[i]]) mods.add(NAMES[s[i++]]);
      const m = ORDER.filter((x) => mods.has(x)).join('+');
      const next = s[i];
      if (next === '-' && /[A-Za-z]/.test(s[i + 1] || '')) out += m;      // ⌘-click → Ctrl-click
      else if (next && !/\s/.test(next) && !/[),.;:]/.test(next)) out += m + '+'; // ⇧⌘S → Ctrl+Shift+S
      else out += m;
    }
    return out;
  }
  function fix(node) {
    if (node.nodeType === 3) { if (SYM.test(node.nodeValue)) node.nodeValue = label(node.nodeValue); return; }
    if (node.nodeType !== 1) return;
    for (const a of ['title', 'placeholder', 'aria-label', 'data-tip']) {
      const v = node.getAttribute(a);
      if (v && SYM.test(v)) node.setAttribute(a, label(v));
    }
    const w = document.createTreeWalker(node, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
    for (let n = w.nextNode(); n; n = w.nextNode()) {
      if (n.nodeType === 3) { if (SYM.test(n.nodeValue)) n.nodeValue = label(n.nodeValue); continue; }
      for (const a of ['title', 'placeholder', 'aria-label', 'data-tip']) {
        const v = n.getAttribute(a);
        if (v && SYM.test(v)) n.setAttribute(a, label(v));
      }
    }
  }
  window.planmarkWinHost.label = label;
  const start = () => {
    fix(document.documentElement);
    new MutationObserver((list) => {
      for (const r of list) {
        if (r.type === 'characterData') fix(r.target);
        else if (r.type === 'attributes') {
          const v = r.target.getAttribute(r.attributeName);
          if (v && SYM.test(v)) r.target.setAttribute(r.attributeName, label(v));
        }
        else r.addedNodes.forEach(fix);
      }
    }).observe(document.documentElement, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ['title', 'placeholder', 'aria-label', 'data-tip'] });
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
})();
