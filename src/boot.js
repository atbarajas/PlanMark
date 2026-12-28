// Runs before the page is drawn (a plain script in index.html's head, not a module): PlanMark starts
// in the look it was left in, with no flash of the default one. The saved theme is set straight away,
// so the window's background is the right color, and the interface stays invisible ("booting") until
// main.js has put every saved setting in place (toolbar layout, accent, panels…); main.js then shows
// it. If main.js never gets there (an error), the interface shows anyway after a few seconds.
(() => {
  const root = document.documentElement;
  try {
    const t = JSON.parse(localStorage.getItem('planmark.theme') || '"auto"');
    if (t === 'dark' || t === 'light') root.dataset.theme = t;
  } catch { /* storage unavailable: the system's theme */ }
  root.classList.add('booting');
  setTimeout(() => root.classList.remove('booting'), 4000);
})();
