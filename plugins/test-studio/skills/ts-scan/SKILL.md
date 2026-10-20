---
name: ts-scan
description: Scan a web app's discovered pages for accessibility issues (WCAG 2.1/2.2 AA) with Test Studio's checks, compare with the last scan, and explain or fix what it finds in the source. Use when the user asks to scan, check accessibility, run an a11y scan, or asks what's new or no longer found since the last scan, in a repo with a .teststudio/ folder. Not for writing tests or flows.
---

# ts-scan

Runs Test Studio's accessibility scan (axe-core plus its own keyboard, UI and clickable-area checks) over the pages in
`.teststudio/pages.json`, then helps the user act on the result.

**The scan itself is a script, not you.** The same pages must give the same issues every time, or "new" and "no longer
found" mean nothing. Your job is to run the script, read its summary, explain it and help fix it.

## Rules

- **Never open a browser yourself** to check a page: no browser or Playwright tools, and no `npx playwright`. Only
  `scripts/run-scan.mjs` drives the browser. It never clicks controls that look destructive, never signs out and
  dismisses `confirm()`.
- **No compliance claims.** No failures is not a pass: say "no automated failures found" and that a person still needs
  to check what automation can't. Between scans an issue is "new" or "no longer found", never "fixed".
- **Sign-in is the ts-auth skill's job.** The scan uses the saved sign-in by itself (or `TS_SESSION_FILE` in
  pipelines). Never read, print or copy a session file, and never handle credentials.
- **Don't edit `teststudio.json`, `pages.json` or `marks/`** unless the user asks.

## Steps

1. **Check the repo.** You need `.teststudio/teststudio.json` and `.teststudio/pages.json`. If `pages.json` is missing,
   run discovery first (the ts-discover skill). With no `.teststudio/` at all, ts-discover sets it up.
2. **Run the scan** in the background; it takes minutes, not seconds:

   ```bash
   node "${CLAUDE_SKILL_DIR}/scripts/run-scan.mjs" --repo=<repo root> [--page=path] [--depth=quick|standard|deep]
   ```

   - With no `--page`, it scans every page. Use `--page` when the user names one, and `--depth=quick` when they want
     a fast check (that skips what controls open and the UI check).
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
     4 another Test Studio job is running, 5 stopped (a partial result was saved). Report the message as is; don't
     retry on 2, 3 or 4. When exit 3 says pages redirected to sign-in, offer to sign in with the ts-auth skill.
3. **Read the summary** the script prints. It's also saved as `.teststudio/skill-scans/<id>/summary.json`.
   - `counts.failing` are the issues that fail the standard, by impact. `advisory` (best practices) and `review`
     (needs a person to judge) are separate: don't add them to the failures.
   - `change` and each issue's `new` exist only when an earlier comparable scan exists. Same app, standard, browser
     engine and quick-or-not.
   - `skipped` lists pages or clicks the scan couldn't open. Mention them, because a skipped page wasn't checked.
   - `signedIn: false` means the scan ran signed out. If any page in `skipped` says "redirected to sign-in", or the
     app obviously needs sign-in, say the result covers only the public pages. Offer to sign in (the ts-auth skill),
     then run discovery again and rescan.
4. **Report in a few lines.**
   - Pages, views and UI states checked.
   - Failures by impact.
   - What's new and what's no longer found.
   - The three to five issues worth fixing first. Pick by impact, then by how many pages share the issue: a shared
     header issue is one fix for many pages.
   - Where the HTML report is (`report` in the summary): Test Studio's own report page, self-contained, to open
     in a browser or share. It's marked as an unreviewed scan; don't describe it as an assessment or audit.
   - Then offer to fix them.
5. **Fixing**, when the user says yes:
   - Find the source behind each issue from its `target` (a CSS path) and `html`. Search the repo's `.razor`,
     `.cshtml`, `.html` and component files for the distinctive attributes or text.
   - Fix it in the source. Follow the rule's `helpUrl`, and keep to the project's components and conventions.
   - Group fixes for one shared component.
   - Afterwards, rescan only the pages involved (`--page`) and report what's no longer found. "No longer found" is
     not proof the fix is right: say what a person should still check.
6. **When the user says an issue isn't real**, tell them to mark it in `ts ui`. Marks are committed and reviewed, so
   don't write mark files yourself.

## Files

- `scripts/run-scan.mjs`: the entry point. It locks the repo, checks the app answers, builds the scan input, runs
  Test Studio's `a11y-scan.mjs`, assembles, compares and writes `summary.json` and `report.html`.
- `${CLAUDE_PLUGIN_ROOT}/runtime/`: shared by the plugin's skills. It holds Test Studio's browser scripts and the
  shared code (repo, settings, lock, sign-in). The first run installs Playwright and axe-core there, once, which needs
  the npm registry and Node 20 or later. The scan uses the installed Chrome or Edge.
- `scripts/assemble.mjs`: one issue per rule and element, baseline vs advisory, the comparison. It's a port of
  `ScanAssembler`, and must give the same result for the same input.
- `scripts/report.mjs`: the HTML report. It fills `report/a11y-report.html`, Test Studio's report template copied
  unchanged, with the scan's data, as `A11yReport` does.
- `custom-rules.json` and `report/wcag-criteria.json`: copies of `CustomRules.cs` and `Wcag.cs`, exported by
  TestStudioCLI's `.claude/sync-plugin.mjs`. Don't edit them here.
- Scan output: `.teststudio/skill-scans/<id>/`, which holds `scan.json`, `summary.json`, `report.html`, screenshots
  (`issue-*.jpg`), accessibility trees and Tab orders. Open a screenshot when it helps to show the user an issue.
