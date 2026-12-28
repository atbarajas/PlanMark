// Command search shows where each command is in the menu bar (MENU_PATHS in src/main.js). This checks
// that table against the Mac and Windows apps' own menu code, so a menu change can't leave command
// search pointing at the old place. No browser needed: node tests/menu-paths.js. Exits 1 on a failure.
const fs = require('fs');
const path = require('path');
const root = path.join(__dirname, '..');
let failed = 0;
const check = (ok, name, info) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${info ? ` (${info})` : ''}`); if (!ok) failed++; };

// The static menus in mac/main.swift (buildMenu, fillToolsMenu) or win/MenuBar.cs (Build, FillTools):
// { command name: ['File › Export', …] } (a few are in two places).
function nativeMenus(file, win) {
  const src = fs.readFileSync(path.join(root, file), 'utf8');
  const parts = win
    ? [[src.slice(src.indexOf('void Build()'), src.indexOf('void About()')), null], [src.slice(src.indexOf('public void FillTools('), src.indexOf('// ---------- light / dark')), 'Tools']]
    : [[src.slice(src.indexOf('private func buildMenu()'), src.indexOf('NSApp.helpMenu = helpMenu')), null], [src.slice(src.indexOf('func fillToolsMenu('), src.indexOf('private func buildMenu()')), 'Tools']];
  const out = {};
  const name = (s) => s.replace(/&&/g, '\0').replace(/&/g, '').replace(/\0/g, '&');
  const head = win ? /^Group\("([^"]+)"/ : /^(?:submenu|group)\("([^"]+)"/;
  const item = win ? /^Cmd\("([^"]+)", "([^"]+)"/ : /^(?:cmd|shown|edit)\("([^"]+)", "([^"]+)"/;
  for (const [body, top] of parts) {
    const open = top ? [[0, top]] : [];
    let depth = 0, flat = null;
    for (let i = 0; i < body.length; i++) {
      const c = body[i];
      if (c === '"') { i = body.indexOf('"', i + 1); continue; }
      const rest = body.slice(i, i + 200);
      let m;
      if ((m = rest.match(head))) open.push([depth + 1, name(m[1])]);
      else if ((m = rest.match(item))) { const p = open.length ? open.map((o) => o[1]).join(' › ') : flat; if (p) (out[m[2]] ||= []).push(p); }
      else if ((m = rest.match(/^NSMenu\(title: "(Window|Help)"\)/))) flat = m[1];
      if (c === '(' || c === '[') depth++;
      if (c === ')' || c === ']') { while (open.length > (top ? 1 : 0) && open[open.length - 1][0] === depth) open.pop(); depth--; }
    }
    // the snap items (a loop of tuples, not cmd(…))
    if (top) for (const m of body.matchAll(/\("Snap[^"]*", "([^"]+)"/g)) (out[m[1]] ||= []).push(top);
  }
  return out;
}

// MENU_PATHS / MENU_PATHS_WIN from src/main.js.
const main = fs.readFileSync(path.join(root, 'src', 'main.js'), 'utf8');
const table = (nm) => {
  const i = main.indexOf(`const ${nm} = {`);
  const obj = Function(`return ${main.slice(main.indexOf('{', i), main.indexOf('\n};', i) + 2)}`)();
  const out = {};
  for (const [p, names] of Object.entries(obj)) for (const n of names.split(' ')) out[n] = p;
  return out;
};
const mac = table('MENU_PATHS');
const win = { ...mac, ...table('MENU_PATHS_WIN') };

for (const [label, file, isWin, want] of [['Mac', 'mac/main.swift', false, mac], ['Windows', 'win/MenuBar.cs', true, win]]) {
  const have = nativeMenus(file, isWin);
  const n = Object.keys(have).length;
  check(n > 120, `${label}: read the menus`, `${n} commands`);
  // Side Bar Buttons (show / hide a rail button) aren't in command search: no path needed
  const wrong = Object.entries(have).filter(([k, p]) => !k.startsWith('railBtn:') && !p.includes(want[k])).map(([k, p]) => `${k}: menus say ${p.join(' and ')}, table says ${want[k] || 'nothing'}`);
  check(!wrong.length, `${label}: every menu command has its path`, wrong.join('; '));
  const gone = Object.keys(want).filter((k) => !(k in have));
  check(!gone.length, `${label}: nothing in the table that the menus don't have`, gone.join(', '));
}
// The apps must take the Tools menu the page sends (the Mac app lost this once, so its Tools menu
// showed only OCR, Flatten, Batch and Snap)
const macSrc = fs.readFileSync(path.join(root, 'mac', 'main.swift'), 'utf8');
check(/case "menuTools":[^]*?fillToolsMenu\(body\["cats"\]/.test(macSrc), 'Mac: the Tools menu the page sends is used');
check(/case "menuTools":/.test(fs.readFileSync(path.join(root, 'win', 'Commands.cs'), 'utf8')), 'Windows: the Tools menu the page sends is used');
console.log(failed ? `${failed} failed` : 'all passed');
process.exit(failed ? 1 : 0);
