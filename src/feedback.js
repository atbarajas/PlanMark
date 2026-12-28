// Help › Report a Bug… and Help › Suggest a Feature…: a short form in PlanMark, sent on as a new issue
// on PlanMark's own GitHub repository (Issues). Copies released before the open-source release (2026.12.19) sent them to atbarajas/planmark-feedback,
// so keep that one open until those copies are updated.
//
// Where reports go: change the repository, and the next release sends them there. With an email
// address too, the form also offers "Email it instead" (for anyone without a GitHub account); it's
// left empty, so reports go to GitHub only.
export const FEEDBACK = {
  repo: 'atbarajas/PlanMark',
  email: '',
};

// A link can only be so long: a browser or mail app cuts off (or refuses) a longer one. Windows hands a
// mailto: link to the mail app with about 2,000 characters at most.
export const MAX_GITHUB = 7500;
export const MAX_EMAIL = 1800;

const KINDS = {
  bug: { tag: 'Bug', label: 'bug', untitled: 'Bug report' },
  idea: { tag: 'Idea', label: 'enhancement', untitled: 'Feature idea' },
};

// The two links for a report. kind: 'bug' | 'idea'; subject and body: what was typed; about: a line or
// two on the version and computer; report: the drawing report, as shown (and maybe changed) in the
// form, or ''. Each link is kept within its limit, whatever is in it: the report is shortened to its
// first lines and as many of its latest as fit, or left out, and then, if need be, what was written is
// cut short. cut then says so (the message says the rest is on the clipboard to paste in), and full
// is the whole message, to put there.
// Returns { github, email, cut: { github, email }, full }.
export function feedbackLinks({ kind = 'bug', subject = '', body = '', about = '', report = '' }, to = FEEDBACK) {
  const k = KINDS[kind] || KINDS.bug;
  const title = `[${k.tag}] ${String(subject).trim().slice(0, 120) || k.untitled}`;
  const said = String(body).trim() || '(nothing written)';
  const text = (words, rep, note) => [
    words,
    '',
    '---',
    about,
    ...(rep ? ['', 'Drawing report:', '```', rep, '```'] : []),
    ...(note ? ['', note] : []),
  ].join('\n');
  const enc = encodeURIComponent;
  const gh = (t) => `https://github.com/${to.repo}/issues/new?title=${enc(title)}&labels=${enc(k.label)}&body=${enc(t)}`;
  const mail = (t) => `mailto:${to.email}?subject=${enc(`PlanMark: ${title}`)}&body=${enc(t)}`;
  const NOTE = 'This was too long to send whole: the rest is on the clipboard, paste it here.';
  const fit = (make, max) => {
    const whole = make(text(said, report, ''));
    if (whole.length <= max) return { url: whole, cut: false };
    // The report shortened (its first lines say which version and computer; then the latest that fit)…
    if (report) {
      const lines = report.split('\n');
      const head = lines.slice(0, 5);
      for (let n = lines.length - 6; n >= 5; n = Math.floor(n * 0.75)) {
        const url = make(text(said, [...head, '…', ...lines.slice(-n)].join('\n'), NOTE));
        if (url.length <= max) return { url, cut: true };
      }
      const url = make(text(said, head.join('\n'), NOTE));
      if (url.length <= max) return { url, cut: true };
    }
    // …then left out, and what was written cut short as needed (the longest start of it that fits).
    // (by whole characters: half an emoji can't be put in a link)
    const chars = Array.from(said);
    const start = (n) => `${chars.slice(0, n).join('')}…`;
    let lo = 0;
    let hi = chars.length;
    while (lo < hi) {
      const mid = Math.ceil((lo + hi) / 2);
      if (make(text(start(mid), '', NOTE)).length <= max) lo = mid; else hi = mid - 1;
    }
    return { url: make(text(start(lo), '', NOTE)), cut: true };
  };
  const g = fit(gh, MAX_GITHUB);
  const e = to.email ? fit(mail, MAX_EMAIL) : { url: '', cut: false }; // (no address: no email)
  return { github: g.url, email: e.url, cut: { github: g.cut, email: e.cut }, full: `${title}\n\n${text(said, report, '')}` };
}
