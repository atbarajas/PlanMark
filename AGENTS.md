# Working on PlanMark

For AI agents, and useful to people too. Read this before you change anything. It says how PlanMark is put
together and what a finished change looks like. [CONTRIBUTING.md](CONTRIBUTING.md) covers how to send one, and
[.claude/skills/pull-request/SKILL.md](.claude/skills/pull-request/SKILL.md) how to write and review a pull request.

## The rules that matter most

1. **This repository is public.** No real drawings, project, client, company or coworker names, addresses, email
   addresses, sign-in IDs or folder paths, in code, tests, commit messages, branch names, pull requests or issues.
   Use made-up names and small made-up PDFs (`samples/`, `tests/fixtures/`). Comments and tests say "the owner", not a name.
2. **Never lose someone's work.** PlanMark writes to people's real PDFs. Anything that touches saving, autosave,
   recovery, undo, live sessions or pay items needs a test of what happens when it's interrupted or fails.
3. **Bluebeam and Foxit come first.** What PlanMark saves must look and behave right in Bluebeam Revu and Foxit PDF
   Editor, and their markups must open right here.
4. **Leave releases alone.** Merging a new version number sends an update to people who use PlanMark. Don't touch the
   version, the release files or What's New (`src/whatsnew.js`) unless the owner asked for a release.
5. **Say what's true.** Report the tests you ran and what they printed. Say plainly what you didn't try, such as
   Windows, a real Mac, Bluebeam or OneDrive.

## How it's put together

There's no build step for the web code, no framework and no npm packages. The same page runs in the Mac app, in the
Windows app and in a browser.

| Where | What it is |
|---|---|
| `index.html`, `styles.css`, `src/` | The app: plain JavaScript modules |
| `src/main.js` | Screens, tools, panels, undo and saving. It's very big: search it, don't read it through |
| `src/shapes.js` | How each markup is drawn, once, for both the screen and the saved PDF |
| `src/pdfio.js` | Reading and writing markups in the PDF |
| `mac/` | The Mac app (Swift) around the page |
| `win/` | The Windows app (C#) around the page |
| `serve.py` | The page in a browser, for trying and testing, with stand-ins for some of the apps' file commands |
| `tests/` | `run.js`: tests of the modules. `ui-*.js`: tests that click through the app |
| `vendor/` | Outside code, each with its license beside it |

The README is also the user guide. Its **Code layout** section says what every module does.

## Things that are easy to get wrong

- **Draw a markup in one place.** Change how it looks in `src/shapes.js`, so the screen and the PDF stay the same.
- **Bluebeam and Foxit draw a markup again when someone moves or edits it.** They use its standard PDF settings then, not
  the picture PlanMark saved. So a markup that looks right when opened can still change when it's moved. Check both.
- **Older PDFs must keep opening.** Files hold PlanMark's own data (`/PMData`). Add to it, and never change what an
  existing part of it means.
- **People in a live session may have different versions.** The same goes for the files in a session's folder.
- **The apps' commands come in pairs.** A command the page asks of the app needs the same name and answers in
  `mac/main.swift` and `win/Commands.cs`, and often in `serve.py` for the tests.
- **The Mac app isn't Chrome.** It uses Apple's WebKit, the tests use Chromium. WebKit cuts off a menu inside a
  scrolling box even when Chromium shows it. Say so if a change needs a look on a real Mac.
- **Text from a PDF, a file name or another person isn't safe HTML.** Put it in with `textContent`, or through `esc()`.
- **Interface words are plain English.** Short sentences for people who read drawings, not code. Use the names already
  in the menus. The settings, menus and messages show Mac shortcuts; the Windows app turns them into its own.
- **Icons come from `src/icons.js`,** and new outside code only after asking.

## Running and testing

```sh
python3 serve.py                      # then open http://127.0.0.1:8765/
node tests/suite.js                   # every module test, about a minute
node tests/ui-menus.js                # one click-through test (serve.py must be running)
node tests/ui-live-pictures.js stuck  # some take one part at a time: see the top of the file
```

- `http://127.0.0.1:8765/tests/index.html?only=forms,text` runs only the groups with those words in their name.
- The tests run with `node` need Playwright, installed outside this folder, which has no npm setup:
  `npm install -g playwright`, `npx playwright install chromium`, then `export NODE_PATH="$(npm root -g)"` so that Node
  finds it.
- Run the whole module suite, and the `ui-*.js` tests for the area you changed.
- **Fixing a bug:** add a test that fails without the fix, and see it fail.
- **Adding something:** module tests for the logic, and a `ui-*.js` test if people click it.
- Never weaken, skip or delete a test to get it to pass. If a test itself is wrong, show why in the pull request.
- "Recover unsaved work?" left over from an earlier run can block a click-through test. It isn't a bug: answer Later.
- The Mac app builds only on a Mac (`mac/build.sh`). The Windows app needs the .NET 8 SDK (`win/build.sh`).

## Ask the owner first

- anything under `.github/` or `tools/`, `src/site.json`, and the updaters (`mac/update.swift`, `win/Install.cs`);
- how the apps are built: `mac/build.sh`, `mac/Info.plist`, `win/build.sh`, `win/PlanMark.csproj`, `win/packages.lock.json`,
  `win/packages.sha256`;
- anything in `vendor/` or `mac/vendor/`: compare it with the original project's own release first, then
  `tools/check-vendor.sh --write`;
- what AI tools are told: `AGENTS.md`, `CLAUDE.md`, `.claude/`, `.mcp.json`;
- `tools/pr-guard.py`, which stops all of these from a fork (its test: `python3 -I tools/pr-guard-test.py`; the
  release's own tools: `python3 -I tools/release-test.py`);
- signing in, passwords, digital signatures and redaction;
- what's saved in PDFs or in a live session's folder;
- a new library, or code taken from another project (say where it's from and its license);
- removing something people use, or a change across many parts of the app.

Never use `pull_request_target` in a workflow, and never give secrets or permission to write to anything that runs on
a pull request. The one exception is `protected-files.yml`, which runs only main's own code: never have it check out,
build or run anything from a pull request.

## Finished means

- It does what was asked, and nothing unrelated came along.
- The tests pass, and there's a new one for what changed.
- You tried it in the app or a browser, and looked at the result.
- The README says how it works now, if people will notice the change.
- The pull request form is filled in, including what wasn't tested.
