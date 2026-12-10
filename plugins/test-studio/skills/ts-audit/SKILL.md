---
name: ts-audit
description: Audit a web app's pages against every WCAG 2.2 A and AA criterion with what this machine can test (Chrome, Edge, Playwright's Firefox and WebKit, phone and tablet emulation, and NVDA if asked), and say per criterion what failed, what a person must check, and what couldn't be tested here; and write the one-page summary of issues by severity that teams send to their director. Use when the user asks for a full audit, a WCAG audit, an audit across browsers or devices, a criterion-by-criterion result, or a summary or status report for a director or manager, in a repo with a .teststudio/ folder. For a quick scan or a comparison with the last scan, use the ts-scan skill.
---

# ts-audit

Runs Test Studio's scan in each chosen setup this machine supports (desktop, iPhone 15 and iPad Pro 11 unless told otherwise), adds checks the scan doesn't do (label in name,
orientation, content on hover, focus hidden under sticky content, focus or input changing the page, unannounced
status messages, field and focus-indicator contrast, input purpose, instructions by color or place, sign-in paste,
placeholder headings and labels, dragging and gestures, moving and flashing content, actions on press, and across
pages: titles, navigation order, names and help kept the same, ways to find pages; where data changes are allowed,
single-key shortcuts and error messages), and reports each of the 55 WCAG 2.2 A and AA criteria with one status:

- **Failures found**, **To review**: what the checks found, merged across setups.
- **No automated failures** (or "…; a person checks the rest"): the checks ran and found nothing. Never a pass.
- **Needs a person**: no automated check exists (captions, reading order, time limits, images of text).
- **Not tested here**: a check exists but couldn't run here (no device setup, data changes not allowed, too few pages to compare).
- **Not applicable**: only the audio and video criteria, when no page has any.

**The audit is a script, not you.** Your job is to run it, read its summary, check its issues against the source,
explain it and help fix it.

## Rules

- **Never open a browser yourself** to check a page. Only the scripts drive browsers.
- **No compliance claims.** Say "no automated failures", never "passes" or "conforms". Every audit leaves criteria
  for a person: say which.
- **Never install anything without asking.** Playwright's Firefox and WebKit builds are downloads (about 100 MB
  each); a setup whose browser isn't installed is reported as not run, with the reason. If the user wants it, ask
  first, then run `node node_modules/playwright-core/cli.js install firefox webkit` in `${CLAUDE_PLUGIN_ROOT}/runtime`.
- **NVDA only when the user asks** (`--nvda`), and only after telling them what happens: NVDA restarts silently (a
  copy of their NVDA settings with no voice) with its speech log on, a Chrome, Edge or Chromium window (the app's browser) opens and must stay in front, and they must not use the keyboard or mouse until the
  desktop setup is done (a few minutes a page). The screen must stay unlocked: when it's locked no window can be in
  front, and the audit runs without NVDA and says so. NVDA's speech log also records what's typed while it runs; the script
  puts NVDA back as it was afterwards (restarted with its own settings, or quit if it wasn't running). Windows opens
  its Settings app (Accessibility) whenever NVDA starts; the script closes it (Windows won't hand the foreground from
  it to the browser), turns on Do Not Disturb (a notification takes the foreground too), and turns it off again afterwards if it was
  off: tell the user that too.
- **No notifications while NVDA listens.** Until the audit with `--nvda` has finished, send nothing that pops up on
  the desktop (no push notifications, no proactive files); report when it's done.
- **Device setups are emulation.** Say "iPhone 15, WebKit emulation", never "Safari on iPhone": there's no VoiceOver,
  TalkBack or real device. JAWS, VoiceOver, TalkBack and voice control aren't used: their criteria stay "Needs a
  person" or "Not tested here".
- **Sign-in is the ts-auth skill's job**, and marks are the ts-scan skill's (`mark.mjs`): an audit honours the repo's
  marks.
- **A recent scan is the desktop setup.** The desktop setup reuses the newest scan that checked the same way: finished
  under 2 hours ago, standard or deep depth, the app's browser with no device, and the same pages, checks, route
  rules, sign-in state and data-changes setting. Its label says "(from scan <id>)": tell the user, and that a
  change made since that scan isn't in the desktop results. Not with `--nvda` (NVDA must hear the setup run).
- **`--rescan` after fixes.** Pass `--rescan` (the desktop setup checks every page again, no reuse) whenever the
  source changed since the last scan: you fixed issues in this session, the user says pages were fixed or changed,
  or they ask to rescan or recheck. When unsure whether anything changed, ask. After an audit with `--rescan`, no
  later audit reuses a scan from before it. When
  the user asks for a scan and an audit together, run the audit alone: it does both.

## Steps

1. **Check the repo** as the ts-scan skill does: `.teststudio/teststudio.json`, and `pages.json` unless the user named
   one page.
2. **Run the audit** in the background; it scans the pages once per setup, so it takes several times as long as a
   scan:

   ```bash
   node "${CLAUDE_SKILL_DIR}/scripts/run-audit.mjs" --repo=<repo root> [--page=path | --pending] [--nvda] [--setups=<id>,<id>|all | --device="iPhone 15"] [--rescan] [--area=Admin]
   ```

   - `--setups` when the user names setups or wants all of them: ids `desktop`, `firefox`, `webkit`, `iphone`,
     `ipad`, `android-phone`, `android-tablet`, comma-separated, or `all`. Without it the audit runs `desktop`,
     `iphone` and `ipad`; the others are listed as not run ("Not one of this audit's setups"). Mention them in one
     line, not one by one, and offer `--setups=all` when the user wants Firefox, WebKit desktop or Android checked.
   - `--pending` when the user wants the open issues rechecked in every setup: each setup checks only the pages the
     master list (the ts-scan skill's step 9) has open issues on in that setup, and setups with none are listed as
     not run. Its criteria then cover only those pages: say so, and don't present it as a full audit.

   - `--page` as in the ts-scan skill (without its leading slash), and `--area` as there.
   - `--resume` (alone) as in the ts-scan skill: it carries on with an unfinished audit, keeping the setups that
     finished and resuming the others from the first page they didn't finish. With `--nvda`, NVDA's transcript then
     covers only what it heard after resuming: say so.
   - `--device` when the user wants the audit on one phone or tablet: that Playwright device profile alone, at
     standard depth, instead of the chosen setups (not with `--setups`). Names as in the ts-scan skill's `--device`. Criteria only a desktop
     checks (content on hover, zoom, reflow and text spacing) are then "Not tested here", and NVDA listens only when
     the device runs in Chrome or Edge (Android profiles).
   - Follow it with the Monitor tool, exactly as the ts-scan skill does (`runtime/lib/watch.mjs`), and pass each
     event on as one short line.
   - The setups (the default three are desktop, iPhone 15 and iPad Pro 11), each skipped when its browser can't start: desktop in the app's browser (`browser` in
     teststudio.json; every check, standard depth), Firefox and WebKit desktop, iPhone 15 and iPad Pro 11 (WebKit),
     Pixel 7 and Galaxy Tab S9 (Chromium). All but the first are quick (one click deep) and leave out the keyboard
     walk and the UI check.
   - Exit codes as the ts-scan skill's, and offer to resume (and to sign in again first, on `sessionExpired`) as it
     does.
3. **Read the summary** it prints (also `.teststudio/audits/<Area>/<id>/audit.json`):
   - `counts`: criteria by status. `criteria`: each one's status, and `why` for "Not tested here" and "Not
     applicable".
   - `setups`: which ran and which didn't, with the reason. Mention every one that didn't, with its reason; the setups left out of the audit can share one line.
   - `issues` and `review`: merged across setups, each with `criteria`, `pages`, `setups` and `screenshot` (the
     first setup's, when one was taken; the report shows it too).
   - `masterList`: what the audit changed in the master list (issues added, found again, no longer found, each with
     its setup), and `pendingSetups`, where open issues remain.
   - `nvda`: whether it listened, and steps it flagged (NVDA saying "unavailable": focus on a control that was just
     disabled). The transcript is in the report.
4. **Check the issues against the source** as the ts-scan skill does (its step 4), before reporting them.
5. **Report in a few lines:**
   - The setups that ran, and the ones that didn't with why.
   - Criteria with failures, each with its issues worth fixing first.
   - What to review, and what NVDA's transcript shows when it listened.
   - The criteria that need a person, grouped (media, content, consistency, input), and what's not tested here.
   - Where the report is (`report`): `<App>[-<Area>]_AccessibilityScan_<YYYY-MM-DD>.html`, with its counts of WCAG
     issues by severity and each setup's own report linked from it.
   - After a full audit, where the director's summary is (`statusReport`, step 6).
   - Then offer to fix issues (the ts-scan skill's step 6), and to rescan the pages involved.
6. **The director's summary**: `accessibility-summary-<App>[-<Area>]-<YYYY-MM-DD>.html` beside the latest full audit, one
   self-contained page the team sends. It shows only how many WCAG issues were found at each severity (axe-core's
   critical, serious, moderate, minor), with the app, owner, date and setups. An issue is one rule on one element,
   counted once across pages and setups; best-practice issues and findings to review get one line, not counted; marked
   issues aren't counted. A full audit writes it; `--page`, `--pending`, `--device` and a stopped audit don't, and the
   page always comes from the latest full one. To write it again (after `appName`, `area` or `owner` changed in
   teststudio.json):

   ```bash
   node "${CLAUDE_SKILL_DIR}/scripts/status-report.mjs" --repo=<repo root>
   ```

   Exit code 2 means there's no full audit yet: offer to run one. Zero issues is still not a pass: say so.

## Files

- `scripts/run-audit.mjs`: the entry point. Finds the browsers (`runtime/scripts/engines.mjs`) and NVDA, runs
  `runtime/scripts/a11y-scan.mjs` once per setup with `audit: true` (and `device` for the phone and tablet setups),
  builds each setup's scan with the ts-scan skill's `assemble.mjs`, and writes the audit.
- `runtime/scripts/audit-checks.mjs`: the checks only an audit runs. Their rules are in the ts-scan skill's
  `custom-rules.json` (`source: "audit"`).
- `scripts/audit-report.mjs`: one status per criterion, the issues merged across setups, and the audit's HTML report.
- `coverage.json`: for each criterion, what the checks cover and what a person checks.
- `scripts/status-report.mjs`: the director's summary, issues by severity from the latest full audit.
- `scripts/nvda.mjs`: starting NVDA with its speech log, reading it back, and grouping it by the scan's steps.
- Output: `.teststudio/audits/<Area>/<id>/` (`All` when there's no area; `<id>` is the start date and time), local and never committed, every audit kept. Each setup's results also go
  to the master list, `.teststudio/issues/` (the ts-scan skill's `issues.mjs`).
