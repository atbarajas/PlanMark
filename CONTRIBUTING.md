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

Small, focused pull requests are the easiest to review. Before a big change, open an issue first so we can
agree it fits.

- **Bluebeam and Foxit come first.** Markups PlanMark saves must look and behave right in Bluebeam Revu and
  Foxit PDF Editor, and their markups must open right in PlanMark. Say in the pull request how you checked.
- **Keep the app dependency free.** PlanMark has no build step for the web code and no npm packages: outside
  code is copied into `vendor/` with its license file next to it. Add a new library only after asking in an
  issue, and only under a license that works with the GPL-3.0 (MIT, BSD, Apache-2.0 and similar).
- **Run the tests.** Start `python3 serve.py`, open http://127.0.0.1:8765/tests/index.html in a browser and
  wait for the results. UI checks are in `tests/ui-*.js` (run with `node`, with `serve.py` running).
- **Don't change the release setup** (`.github/workflows/release.yml`, `tools/sharepoint-release.py`,
  `tools/sign-update.sh`) or the version number. Releases are made by the owner only.

By sending a pull request, you agree that your contribution is licensed under the GPL-3.0, the same as
the rest of PlanMark ([LICENSE](LICENSE)).

## Security

If you find a security problem (for example in the updater or the Microsoft sign-in), please don't post
the details in a public issue. Use GitHub's **Report a vulnerability** button on the Security tab of
this repository instead.
