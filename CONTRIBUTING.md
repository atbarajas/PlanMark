# Contributing to PlanMark

Thanks for your interest. PlanMark is a personal project, kept up in spare time, and provided as is.
Please read this before you spend time on a change.

## Bug reports and ideas

- Use **Help › Report a Bug…** or **Help › Suggest a Feature…** in PlanMark (your version and computer are
  filled in for you), or open an issue in the
  [Issues](https://github.com/atbarajas/PlanMark/issues) page here.
- Everything posted on GitHub is public. Leave out project names, addresses, client names and anything
  else private. If a drawing is needed to show the problem, make a small sample PDF instead of sharing a
  real one.
- There's no promise of a reply or a fix, or of when.

## Pull requests

Anyone can send one. You don't need to be invited: you work in your own copy (a fork), and nothing reaches
PlanMark until the owner has looked at it and merged it.

1. Press **Fork** at the top of [PlanMark's page](https://github.com/atbarajas/PlanMark). GitHub makes a copy
   under your account.
2. Get your copy onto your computer and make a branch for the change:
   ```sh
   git clone https://github.com/YOUR-NAME/PlanMark.git
   cd PlanMark
   git checkout -b my-change
   ```
3. Run `python3 serve.py` and open http://127.0.0.1:8765/ to try PlanMark in a browser. `mac/build.sh` builds the
   Mac app and `win/build.sh` the Windows one, if your change needs them.
4. Make the change, run the tests (below), and push the branch to your fork.
5. On GitHub, press **Compare & pull request** and fill in the form.

For something small, such as a typo, the pencil button on a file's page on GitHub does all of this for you.

Small, focused pull requests are the easiest to review. Before a big change, open an issue first so we can
agree it fits: a big one nobody asked for may be closed, even if it works.

- **Bluebeam and Foxit come first.** Markups PlanMark saves must look and behave right in Bluebeam Revu and
  Foxit PDF Editor, and their markups must open right in PlanMark. Say in the pull request how you checked.
- **Keep the app dependency free.** PlanMark has no build step for the web code and no npm packages: outside
  code is copied into `vendor/` with its license file next to it. The owner adds it: ask in an issue. It has to be
  under a license that works with the GPL-3.0 (MIT, BSD, Apache-2.0 and similar).
- **Run the tests.** Start `python3 serve.py`, open http://127.0.0.1:8765/tests/index.html in a browser and
  wait for the results. `node tests/suite.js` does the same without a window, and UI checks are in `tests/ui-*.js`
  (run with `node`, with `serve.py` running). Those need [Playwright](https://playwright.dev), installed outside
  this folder:
  ```sh
  npm install -g playwright
  npx playwright install chromium
  export NODE_PATH="$(npm root -g)"   # so that Node finds it
  ```
  Add a test for what you fix or add.
- **Send only what you may share.** Your own work, or code under a license that works with the GPL-3.0, saying
  where it's from. Nothing copied or decompiled from Bluebeam, Foxit, Adobe or other closed programs, and no real
  drawings: make a small sample instead.
- **AI tools are fine.** Point yours at [AGENTS.md](AGENTS.md) first (Claude Code finds it by itself). Say that
  you used one, and read and try the result yourself before you send it.
- **Some files are the owner's only.** A check stops a change from a fork that touches the version number, what
  builds, signs or updates PlanMark, outside code (`vendor/`), `tools/`, `.github/`, or what AI tools are told. The check says
  which file it is. If your change needs one of them, leave it out and say so in the pull request.

### What happens next

The tests run on GitHub too, and both apps are built. They may wait until the owner allows them.
The owner may ask for changes, and decides what goes in and when. A merged change reaches people with the next
release.

Checks on pull requests run code from people we don't know, so they get no secrets and can't write anything.
Please don't send changes that use `pull_request_target` or loosen that.

By sending a pull request, you agree that your contribution is licensed under the GPL-3.0, the same as
the rest of PlanMark ([LICENSE](LICENSE)).

## Security

If you find a security problem (for example in the updater or the Microsoft sign-in), please don't post
the details in a public issue. [SECURITY.md](SECURITY.md) says how to report it privately.
