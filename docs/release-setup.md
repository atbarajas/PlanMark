# Setting up releases (once)

After this, a release is merging into `main` a change that moves the version number on. GitHub builds the
Mac and Windows apps, signs them for the updater, puts them in the SharePoint folders PlanMark updates
from, downloads them again to check them, and only then removes the older version
(`.github/workflows/release.yml`, `tools/sharepoint-release.py`).

**How it's kept safe.** Work happens on other branches, which only ever get unsigned test builds.
Nothing is released until it's merged into `main`, and only the repository's owner merges: that merge is
the approval. The signing key and the Microsoft sign-in belong to a GitHub environment called
`production` that only `main` may use, so nothing running on another branch (a changed workflow or build
script included) can sign or upload anything. The apps are built in jobs that have neither the key nor
the sign-in; the key is handed only to the short job that signs what was built. The public copy and the
company's are built on separate computers, and only the second gets the company's settings.

It takes about 25 minutes, by someone who is a Microsoft 365 admin and owns the GitHub repository.
Nothing here goes in a chat or in the code: the key and IDs go only into Microsoft Entra and GitHub's
settings pages.

A public repository can do all of this on any GitHub plan. A private one needs GitHub Pro (or Team) for
environments with their own secrets and branch rules.

## 1. Two environments in GitHub

In the repository: **Settings › Environments › New environment**. Make two: `production` (the signing key and
the uploads) and `company-build` (the company's settings).

1. In both, **Deployment branches and tags**: choose **Selected branches and tags**, add `main`, and nothing else.
2. In `production`, tick **Required reviewers** and add yourself: a release then waits for your click on the
   run's page, twice: before it looks at what's out already, and before it signs and uploads. If you're the only
   one, leave **Prevent self-review** off, or you'd lock yourself out. Without this, merging into `main` is the
   approval.
3. Protect `main`: see section 6.

## 2. An uploader app in Microsoft Entra

1. **entra.microsoft.com › Applications › App registrations › New registration**.
   Name: **PlanMark Release Uploader**. Supported account types: **this organizational directory only**.
   Leave Redirect URI empty. **Register**.
2. On its Overview page, copy the **Application (client) ID** and the **Directory (tenant) ID**.
3. **API permissions**: remove User.Read, then **Add a permission › Microsoft Graph › Application
   permissions**: tick **Sites.Selected** › **Add permissions**, then **Grant admin consent** (Yes).
   Sites.Selected alone allows nothing: step 3 names the one site it may write to.
4. **Certificates & secrets › Federated credentials › Add credential**.
   Scenario: **GitHub Actions deploying Azure resources**.
   Organization: the GitHub account the repository is in. Repository: its name, with the same capitals as on GitHub.
   Entity type: **Environment**. GitHub environment name: `production`. Name: e.g. `planmark-production`. **Add**.
   For a repository made (or renamed) after July 15, 2026, GitHub signs in with ID numbers after both names, so
   choose the scenario **Other issuer** instead. Issuer: `https://token.actions.githubusercontent.com`. Subject
   identifier: `repo:<account>@<account ID>/<repository>@<repository ID>:environment:production`. Audience: as it
   is. If a release's check job stops with "No matching federated identity record found", its message has the
   exact subject to add. A new repository needs a new credential, even under the same name.
   (This lets GitHub sign in with no password: Microsoft accepts GitHub's own sign-in token, and only from
   that repository's production environment, which only `main` may use. There is no client secret to
   keep or renew.)

## 3. Let it write to the one site

Microsoft has no page for this, so it's two requests in Graph Explorer:

1. Open **developer.microsoft.com/graph/graph-explorer** and sign in as the admin.
2. Under **Modify permissions**, consent to **Sites.FullControl.All** (for Graph Explorer itself, so it
   can hand out a site permission; it doesn't go to the uploader app).
3. GET `https://graph.microsoft.com/v1.0/sites/<host>.sharepoint.com:/sites/<site>?$select=id`
   and copy the `id` from the response.
4. POST `https://graph.microsoft.com/v1.0/sites/<that id>/permissions` with this body:
   ```json
   { "roles": ["write"],
     "grantedToIdentities": [{ "application": { "id": "<Application (client) ID>", "displayName": "PlanMark Release Uploader" } }] }
   ```
   A response with `"roles": ["write"]` means it worked. The app can now add and remove files in
   that site's libraries, and nothing else in Microsoft 365: no other site, OneDrive, mail or Teams.

## 4. The key, the folders and the company's settings, in the environments

**Settings › Environments › production** (nothing goes in the repository-wide secrets, which every branch can use):

1. **Environment secrets › Add secret**. Name: `UPDATE_SIGNING_KEY`. Value: the update signing key,
   copied on the release Mac with `pbcopy < ~/.planmark/update-signing-key.pem` and pasted in.
   GitHub keeps it encrypted; nobody can read it back. A release checks every signed file against the
   key PlanMark trusts before uploading anything, so the wrong key stops it there.
2. **Environment secrets › Add secret** again. Name: `RELEASE_CONFIG`. Value (this JSON, on one line). A
   secret, not a variable: GitHub prints variables in the run's log, which anyone can read in a public
   repository.
   ```json
   { "tenant": "<Directory (tenant) ID>",
     "client": "<Application (client) ID>",
     "site": "<host>.sharepoint.com:/sites/<site>",
     "folders": [
       { "path": "<folder>/PlanMark/mac", "files": ["mac"] },
       { "path": "<folder>/PlanMark/windows", "files": ["x64"] } ] }
   ```
   Each `path` is a folder in the site's **Documents** library, written from the top of the library
   (without "Shared Documents"). `files` says what goes there: `mac` (the .dmg), `x64` and `arm64`
   (the Windows zips). Older versions are removed only for the kinds a folder gets. A folder that should
   stop getting updates is just taken out of the list.

3. In the other environment, **Settings › Environments › company-build**, add the secret `PLANMARK_SITE` (this
   JSON, on one line): the company's own settings, that its build writes into
   `web/src/site.json` (`tools/site-settings.sh`), so they stay out of the public code:
   ```json
   { "msClientId": "<PlanMark's Application (client) ID, for coworkers' Microsoft sign-in>",
     "msTenant": "<Directory (tenant) ID>",
     "updateFoldersMac": ["<folder>/PlanMark/mac"],
     "updateFoldersWindows": ["<folder>/PlanMark/windows", "<folder>/PlanMark/mac/Parallels"],
     "updateHelpWindows": "<what Help › Check for Updates says when it can't find the folder>" }
   ```
   Folders are written from the top of a synced OneDrive or SharePoint folder, with `/` between names.
   A release stops before anything is built if this secret is missing, isn't filled in, or has a mistake in it such
   as text where a list belongs (`tools/site-settings.sh --check`; only `updateHelpWindows` may be left out). Only the company's build has these settings: the copy on
   GitHub's Releases page and the Mac test builds are made without them. For a build on your own Mac, put the
   same JSON in `site.local.json` in the repository's top folder (it's never committed).

4. `COMPANY_BUILD_KEY`, in **both** environments with the same value (one job locks with it, another unlocks): a
   long random password that the release encrypts the company's build with while it passes from one job to the
   next. On a Mac, `openssl rand -hex 32 | pbcopy` makes one and copies it. Nobody needs to remember it: to change it, put in a new one.
   If a release has stopped partway, don't change it before that release is finished. If it was changed,
   use **Re-run all jobs**, not **Re-run failed jobs**: the build kept from before is locked with the old one.

## 5. Releasing

Merge the release into `main` (a pull request from the working branch, merged on github.com). If it moves
the version number on, the release starts by itself (**Actions › Release**, about 20 minutes):

1. **check**: it waits for an earlier release that's still running. The version must be newer than any in the folders; if it's in every folder already and
   checks out, it stops there (and removes older versions, if any are left).
2. **build-public** and **build-company**: the Mac and Windows apps, unsigned, with no key and no sign-in, side by
   side on separate computers. The public copy is checked to have no company settings in it; the company's is
   encrypted before it leaves its job. Both first check the outside code (`tools/check-vendor.sh`).
3. **public-draft**: the public copy goes into a draft on the Releases page, with the checksums of its files. Only
   people with write access see it. Each start of a release makes a draft of its own.
4. **release**: checks that it got exactly what the build job made, signs the installers, checks each signature
   against the key PlanMark trusts, uploads (each installer before its .sig), downloads every file again and
   checks it, then removes the older version.
5. **github-release**: shows the draft to everyone: the one whose commit and checksums are in the signed record in
   SharePoint, so that both copies are from the same build. Drafts of starts that never went out are taken away.
   A version finished late never takes a newer one's place as the latest.

To try again or repair a release: **Actions › Release › Run workflow**, on `main`. It uploads only what
isn't there and good already. The public copy waits in its draft for as long as that takes, and is never built
again. If only the last step fails, run the release again: that finishes it. Don't publish a draft by hand, as it may be
of another start.

**One version is one build.** Before any file goes up, a record of the release
(`PlanMark-<version>.release.json`: the commit it was built from and each file's SHA-256) goes into every
folder, signed with the update key like an installer (`….release.json.sig`). A record counts only if that
signature checks out against the key PlanMark trusts, so nothing unsigned in SharePoint can decide what gets
signed. Once a signed record exists the version is never built again: a retry, even after more changes
reached `main`, only copies the recorded files, and the record itself, to wherever they're missing or
damaged (checking each against the signed record, and signing one again only if it's the very file the
record names). If a recorded file reached no folder, or the version's files are there but no copy of its
record is authentic, the release stops without changing anything, and the fix is a new version number. A signed record
fixes its build for good: even if every installer is later deleted, the version is only finished with
the recorded files, never rebuilt. (A start broken off before any copy of the record was complete, signature
and all, is begun again.) Older records are removed
with older versions.

## 6. The rules for main, and changes from other people

**Settings › Rules › Rulesets**, a ruleset for the default branch, with nobody on its bypass list:

- **Restrict deletions** and **Block force pushes**.
- **Require a pull request before merging**, with **Require conversation resolution before merging**.
- **Require status checks to pass**, with these four, from GitHub Actions: `Tests`, `Version and release files`,
  `Mac and Windows apps` and `Protected files`. Tick **Require branches to be up to date before merging** too, so
  the checks have seen what's in main now.

**One person can't approve their own pull request** on GitHub. So with one maintainer, leave **Required approvals**
at 0 and **Require review from Code Owners** off: nobody else can merge anyway, and that person's merge is the
approval. Before giving anyone else write access, turn on both, with **Dismiss stale pull request approvals when new
commits are pushed**. From then on a second person has to approve the owner's own changes too.

**Settings › Actions › General**: **Require approval for all external contributors**, **Read repository contents and
packages permissions**, and **Allow GitHub Actions to create and approve pull requests** off. Don't connect a
computer of your own as a runner: a stranger's code would run on it.

**Settings › Actions › Policies**: GitHub blocks `pull_request_target` in public repositories unless a policy allows
it. Make one for the workflow file `.github/workflows/protected-files.yml` only, that allows only the event
`pull_request_target`. Do this before requiring `Protected files`, and see it pass on a pull request first:
without the policy it can't pass, and nothing could be merged.
The path starts with a dot. Without it the policy matches no file, and the check keeps failing before it starts.

What the checks do for a change from a fork (`tools/pr-guard.py`): it can't pass if it touches the version, what
builds, signs or updates PlanMark, outside code, or what AI tools are told. The owner makes such a change on a branch
here. That check is `Protected files`. GitHub runs it from main, whatever the pull request says, and without waiting for
anyone. The other three run what the pull request has in it. So look at `Protected files` first: if it's red, don't
allow the others to run. And read all of a change before merging it.

**A Mac test build** (**Actions › Mac test build**) can be started by hand for any branch of this repository, by
someone with write access. It has no secrets, but it's an app like any other once it's installed: only install one of
code that's been reviewed.
