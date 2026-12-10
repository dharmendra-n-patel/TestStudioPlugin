---
name: ts-scan
description: Scan a web app's discovered pages for accessibility issues (WCAG 2.1/2.2 AA) with Test Studio's checks, compare with the last scan, keep the master list of issues across scans, and explain or fix what it finds in the source. Use when the user asks to scan, check accessibility, run an a11y scan, rescan open issues, or asks what's new, still open or no longer found, in a repo with a .teststudio/ folder. Not for writing tests or flows; for a full audit or a criterion-by-criterion result, use the ts-audit skill.
---

# ts-scan

Runs Test Studio's accessibility scan (axe-core plus its own keyboard, UI and clickable-area checks, and the ts-audit
skill's own checks) over the pages in `.teststudio/pages.json`, then helps the user act on the result.

**The scan itself is a script, not you.** The same pages must give the same issues every time, or "new" and "no longer
found" mean nothing. Your job is to run the script, read its summary, check its issues against the source, explain
it and help fix it.

## Rules

- **Never open a browser yourself** to check a page: no browser or Playwright tools, and no `npx playwright`. Only
  `scripts/run-scan.mjs` drives the browser. It never clicks controls that look destructive, never signs out and
  dismisses `confirm()`.
- **No compliance claims.** No failures is not a pass: say "no automated failures found" and that a person still needs
  to check what automation can't. Between scans an issue is "new" or "no longer found", never "fixed".
- **Sign-in is the ts-auth skill's job.** The scan uses the saved sign-in by itself (or `TS_SESSION_FILE` in
  pipelines). Never read, print or copy a session file, and never handle credentials.
- **Don't edit `teststudio.json`, `pages.json` or `marks/`** unless the user asks. Marks are written only by
  `scripts/mark.mjs`, never by hand. Asking to exclude a route from scans counts as asking to change `excludeRoutes`.
- **A scan is an audit's desktop setup.** A scan runs the audit's checks too, so a finished standard (or deep)
  desktop scan under 2 hours old stands in for the desktop setup of an audit of the same pages: the audit doesn't
  check them again there, unless the audit is run with `--rescan` (after fixes: the ts-audit skill says when). Suggest an audit only when the user needs the criterion-by-criterion picture, other
  setups (phone, tablet, other browsers) or the director's summary; for finding and fixing issues, a scan is enough.
- **A likely false positive is your judgment, not a fact.** Call it "likely a false positive" until the user
  confirms it, and only a confirmed one becomes a mark.

## Steps

1. **Check the repo.** You need `.teststudio/teststudio.json`, and `.teststudio/pages.json` unless the user named one
   page. If `pages.json` is missing for a whole-app scan, run discovery first (the ts-discover skill). With no
   `.teststudio/` at all, ts-discover sets it up.
2. **Run the scan** in the background; it takes minutes, not seconds:

   ```bash
   node "${CLAUDE_SKILL_DIR}/scripts/run-scan.mjs" --repo=<repo root> [--page=path | --pending] [--depth=quick|standard|deep] [--device="iPhone 15"] [--area=Admin]
   ```

   - `--pending` when the user wants the open issues rechecked: it scans only the pages the master list (step 9) has
     open issues on in this setup (the app's browser, or `--device`). With no open issues there, it stops with exit
     2 and names the setups that have some.

   - `--resume` (alone) when the user wants to carry on with a scan that was stopped, failed, was killed or ran into
     an expired sign-in: the newest unfinished one, or `--resume=<id>` for another (the error lists them). It keeps
     that scan's folder, pages and settings, skips the pages it finished, and ends as one scan.
   - With no `--page`, it scans every page. Use `--page` when the user names one, and `--depth=quick` when they want
     a fast check (that skips what controls open and the UI check).
   - `--area` when the user names the part of the app scanned (Bot, Admin, Online...): it goes in the report's file
     name, `<App>[-<Area>]_AccessibilityScan_<YYYY-MM-DD>.html`, with `appName` (and `area`) from teststudio.json.
   - `--device` when the user names a phone or tablet: one of Playwright's device profiles, in any case. The script
     says which names are close when there's no such profile; pick one with the user, don't guess. The profile sets
     the screen, touch and user agent, and the engine: iPhones and iPads run in WebKit (no keyboard checks or
     accessibility tree), Android devices in Chrome or Edge. A device scan skips the UI check, and is compared only
     with scans of the same device. Call it emulation ("iPhone 15, WebKit emulation"), never Safari on a real iPhone.
     WebKit is Playwright's own build: if it isn't installed, the scan fails saying so; ask before installing it (see
     the ts-audit skill).
   - `--page` doesn't need discovery first: the script discovers that page and its views itself (in Chrome or Edge),
     updating them in `pages.json` without crawling the rest of the app, then scans them. If the page doesn't open by
     its URL (some apps only open it by clicking from another page), it scans what `pages.json` already has for it,
     or else just tries the URL. When that page is then skipped, run discovery of the whole app and scan it again.
   - Routes left out by `excludeRoutes` (or not matched by `includeRoutes`) in `teststudio.json` are never scanned,
     and the scan doesn't follow clicks that open them. Patterns are whole paths with `*`, such as `"/admin/*"`. When
     the user wants a route left out, offer to add it to `excludeRoutes`: the file is committed, so it applies to
     everyone's scans and discovery. With `--page` on a left-out route, the script stops with exit 2 and says so.
   - Give `--page` without its leading slash (`--page=projects/1`); the script adds it. Git Bash on Windows rewrites
     an argument that starts with `/` into a Windows path.
   - **Show progress.** Right after starting it, follow it with the Monitor tool, so the developer sees what's
     happening:
     - `command`: `node "${CLAUDE_PLUGIN_ROOT}/runtime/lib/watch.mjs" --repo=<repo root>`
     - `description`: "Test Studio scan of <the page, or the app>"
     - `timeout_ms`: 1800000

     Each event is one line: `Started:`, `Progress:` (about one every 30 seconds), and then `Done:`, `Failed:` or
     `Stopped:`. Pass each one on to the user as a single short line, without analysis until the scan is done. If the
     monitor expires before the last line, start it again; the scan keeps running either way. Without the Monitor
     tool, tell the user the scan is running, and that a standard scan takes about a minute per page or view.
   - Exit codes: 0 done, 2 setup problem (the message says what), 3 app not answering or nothing could be opened,
     4 another Test Studio job is running, 5 stopped or not finished (a partial result was saved). Report the message
     as is; don't retry on 2, 3 or 4. When exit 3 says pages redirected to sign-in, offer to sign in with the ts-auth
     skill. When the summary's `resume` is set (or exit 5 names `--resume=<id>`), offer to resume the scan with it;
     when `sessionExpired` is true, the sign-in expired partway: offer to sign in again with the ts-auth skill first,
     then resume.
3. **Read the summary** the script prints. It's also saved as `.teststudio/skill-scans/<Area>/<id>/summary.json`.
   - `counts.failing` are the issues that fail the standard, by impact. `advisory` (best practices) and `review`
     (needs a person to judge) are separate: don't add them to the failures.
   - `change` and each issue's `new` exist only when an earlier comparable scan exists. Same app, standard, browser
     engine, device (or none) and quick-or-not.
   - `skipped` lists pages or clicks the scan couldn't open. Mention them, because a skipped page wasn't checked.
   - `masterList`: what this scan changed in the master list (step 9): how many it added, which issues were found
     again or are no longer found, and how many are open in this setup.
   - `signedIn: false` means the scan ran signed out. If any page in `skipped` says "redirected to sign-in", or the
     app obviously needs sign-in, say the result covers only the public pages. Offer to sign in (the ts-auth skill),
     then run discovery again and rescan.
4. **Check the issues against the source** before reporting. For each failing issue (and each to review, when the
   source settles it), find the code behind it from its `target` and `html`, and decide whether the failure really
   applies.
   - It's likely a false positive only when the source shows the rule doesn't apply to that element: what it is or
     does, or a WCAG exception (a data table may scroll sideways at 320 px; a decorative image has empty alt), or a
     check that misread it (a "clickable" `div` that only passes a click on to a real button inside it).
   - Not a false positive: an issue that's minor, hard to fix, in a library component, or one you'd need to see the
     page to judge. When unsure, leave it counted.
   - Record each one; the report is written again with it listed apart:

     ```bash
     node "${CLAUDE_SKILL_DIR}/scripts/review.mjs" --repo=<repo root> --rule=<rule> --target=<target> --reason="<what in the source shows it>" --source=<file:line>
     ```

     The reason is one sentence naming the evidence. The report lists these under "Likely false positives", labelled
     as the LLM's judgment that nobody has confirmed, and doesn't count them as failures or in the WCAG criteria.
     `summary.json` lists them as `likelyFalsePositives`; `counts` stay the scan's own.
   - `--withdraw` (with `--rule` and `--target`) puts one back, and `--list` shows them. They belong to that scan
     only: a new scan starts with none, and you check it again.
5. **Report in a few lines.**
   - Pages, views and UI states checked.
   - Failures by impact. When some look like false positives, say how many of the failures those are, and that the
     report lists them apart, unconfirmed.
   - What's new and what's no longer found.
   - The three to five issues worth fixing first. Pick by impact, then by how many pages share the issue: a shared
     header issue is one fix for many pages.
   - Where the HTML report is (`report` in the summary): Test Studio's own report page, self-contained, to open
     in a browser or share. It's marked as an unreviewed scan; don't describe it as an assessment or audit.
   - The likely false positives, each with its reason, and ask the user to confirm or reject them (step 8).
   - Then offer to fix the rest.
6. **Fixing**, when the user says yes:
   - Find the source behind each issue from its `target` (a CSS path) and `html`. Search the repo's markup and
     component files for the distinctive attributes or text: `.razor`, `.cshtml`, `.html`, `.jsx`, `.tsx`, `.vue`,
     `.svelte`, Angular `.component.html`, and server templates such as `.php`, `.erb`, `.jinja`/`.j2`,
     `.hbs`, `.ejs`, `.jsp`, `.twig` and `.mustache`. Styles behind an issue (contrast, focus, size) can be in
     `.css`, `.scss` or `.less`.
   - Fix it in the source. Follow the rule's `helpUrl`, and keep to the project's components and conventions.
   - Group fixes for one shared component.
   - Afterwards, rescan only the pages involved (`--page`, or `--pending` for every page with open issues) and
     report what's no longer found. "No longer found" is
     not proof the fix is right: say what a person should still check.
7. **When the user asks what a screen reader says** on a page, a view or a UI state, show it from the latest scan:

   ```bash
   node "${CLAUDE_SKILL_DIR}/scripts/readout.mjs" --repo=<repo root> [--page=<text>]          # the UI states, with their problems
   node "${CLAUDE_SKILL_DIR}/scripts/readout.mjs" --repo=<repo root> --state=<n> [--tab]     # one state's reading or Tab order
   node "${CLAUDE_SKILL_DIR}/scripts/readout.mjs" --repo=<repo root> [--page=<text>] --problems
   ```

   - List the states first and pick the one the user means: `--page` keeps those whose page contains the text, such
     as "Sources" for a view. The reading order is what the down arrow reads; the Tab order (`--tab`) is what's
     announced at each Tab stop, for pages and views as loaded only.
   - Show the lines as they are, in a code block, and explain the ones marked with ⚠: a control with no name, one
     named by its icon ("info-circle"), a name that leaves out the visible text, a focusable element with no role, and
     one Tab reaches inside `aria-hidden` (on it or a parent). What's inside `aria-hidden` isn't in the reading order,
     as screen readers skip it.
   - Call it an approximation of NVDA built from the browser's accessibility tree, not a recording: real screen
     readers word things differently, and a person should still listen to the page with one.
   - The report has the same in its Screen reader section. A scan in Firefox or WebKit, or with the `tree` check off,
     has no readout.
8. **When the user says an issue isn't real**, or confirms a likely false positive, mark it, but only on their word,
   never on your own judgment:

   ```bash
   node "${CLAUDE_SKILL_DIR}/scripts/mark.mjs" --repo=<repo root> --rule=<rule> --target=<target> --kind=false-positive|by-design --note="<their reason>"
   ```

   - `rule` and `target` are the issue's, from `summary.json`. `false-positive`: the check is wrong.
     `by-design`: it's real, and the team accepts it. The note is their reason, in their words. Ask for it if they
     didn't give one; for a likely false positive they confirm, it's the reason they agreed with.
   - It writes one file in `.teststudio/marks/`. Tell the user it should be committed, so the mark is reviewed and
     applies to everyone's scans. A marked issue isn't counted as a failure; that scan's report is written again and
     lists it under "Marked by reviewers" with its note.
   - The mark covers only the pages the scan found the issue on (`pages` in the file), because CSS paths like
     `#main > div:nth-of-type(2) > p` repeat across pages and a mark on one page must not hide a real issue on
     another. `--page=<path>[,<path>]` narrows it to some of those pages (the home page is `--page=/`, which Git
     Bash rewrites unless the command starts with `MSYS_NO_PATHCONV=1`); `--all-pages` covers every page, only for an
     element every page shares (site header, navigation) and only when the user's reason holds everywhere.
   - `--scan=<id>` marks from an earlier scan (still in `skill-scans/`) instead of the latest, so marking an issue
     found on one page doesn't need that page scanned again.
   - A likely false positive the user rejects: withdraw it with `review.mjs --withdraw`, so it counts again.
   - `--list` shows the marks, and `--remove` (with `--rule` and `--target`) takes one back.
9. **The master list.** Every scan and audit adds to `.teststudio/issues/`, local to each developer: one entry per
   rule, element, page and setup, with its status across runs. When the user asks what's still open, or about an
   issue's history:

   ```bash
   node "${CLAUDE_SKILL_DIR}/scripts/issues.mjs" --repo=<repo root> [--status=pending|open|reopened|no-longer-found|marked|all] [--page=<text>] [--setup=<text>]
   ```

   - Statuses: `open`, `reopened` ("found again" after it was no longer found), `no-longer-found`, and `marked`
     (a mark covers it; removing the mark opens it again). `pending` (the default) is open and found again.
   - An entry is no longer found only when a later run in the same setup checked its page, the UI state it was in and
     the check that finds it. A run that didn't leaves it as it was: a quick scan doesn't close an issue found two
     clicks deep, and a scan without the audit's checks doesn't close an audit issue. It's still not "fixed".
   - `pendingSetups` says where open issues are, so you can offer `--pending` with the right `--device`, or an audit
     with `--pending` (the ts-audit skill) to recheck every setup at once.
   - `report` is `issues.html`: the whole list, filtered by status, setup and text in the page itself, with each open
     entry's newest screenshot. An entry's `screenshot` is that image's path: open it when it helps to show the
     user the element.
   - An element's CSS path can change with the markup around it; the old entry then looks no longer found and a new one
     appears. When one closes and a similar one opens on the same page, say they're probably the same issue.

## Files

- `scripts/run-scan.mjs`: the entry point. It locks the repo, checks the app answers, picks the pages
  (`runtime/lib/pages.mjs`, shared with ts-audit; with `--page` it discovers that page through
  `runtime/lib/discovery.mjs`, shared with ts-discover), builds the scan input, runs
  `a11y-scan.mjs`, assembles, compares and writes `summary.json` and the report.
- `${CLAUDE_PLUGIN_ROOT}/runtime/`: shared by the plugin's skills. It holds the browser scripts and the shared code
  (repo, settings, lock, sign-in). The first run installs Playwright and axe-core there, once, which needs the npm
  registry and Node 20 or later. The scan uses the installed Chrome or Edge.
- `scripts/assemble.mjs`: one issue per rule and element, baseline vs advisory, the comparison. The same input must
  always give the same result.
- `scripts/report.mjs`: the HTML report. It fills the template `report/a11y-report.html` with the scan's data, the
  marks and the scan's `review.json`.
- `scripts/review.mjs`: records your likely false positives for a scan, in its `review.json`, and writes the report
  again.
- `scripts/mark.mjs`: marks an issue as a false positive or by design, in `.teststudio/marks/`.
- `scripts/issues.mjs`: the master list. Scans, audits and marks update it; run on its own, it lists entries.
  Output: `.teststudio/issues/issues.json` and `issues.html`, local and never committed.
- `scripts/screen-reader.mjs`: turns a UI state's accessibility tree and Tab order into what a screen reader would
  say, with the problems marked. The report's Screen reader section and `scripts/readout.mjs` use it.
- `custom-rules.json` and `report/wcag-criteria.json`: Test Studio's own rules (their text and WCAG tags,
  including the ts-audit skill's, `source: "audit"`) and the WCAG criteria.
- Scan output: `.teststudio/skill-scans/<Area>/<id>/` (`All` when there's no area; `<id>` is the start date and time; every scan kept), which holds `scan.json`, `summary.json`, the report (`<App>[-<Area>]_AccessibilityScan_<YYYY-MM-DD>.html`; `report.html` in older scans), `review.json`
  (once you've recorded a likely false positive), screenshots
  (`issue-*.jpg`), accessibility trees and Tab orders. Open a screenshot when it helps to show the user an issue.
