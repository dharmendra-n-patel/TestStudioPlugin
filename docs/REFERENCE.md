# Test Studio plugin: technical reference

The details behind the [README](../README.md), for developers and pipelines. Test Studio's page discovery, accessibility scans and WCAG audits, as Claude Code skills. The plugin stands alone: it
works in any repo and needs only Node.js 20 or later and Chrome or Edge (see [Requirements](#requirements)).

| Skill | What it does |
|---|---|
| `test-studio:ts-discover` | Finds the app's pages and views into `.teststudio/pages.json`. It sets up `.teststudio/` first when there's none. |
| `test-studio:ts-auth` | Opens a browser window for you to sign in (IU Login, Entra ID, the app's own form). The session is saved outside the repo. |
| `test-studio:ts-scan` | Scans the pages (axe-core plus Test Studio's keyboard, UI and clickable-area checks), compares with the last scan, writes an HTML report, helps fix issues in the source, and marks the ones that aren't real. |
| `test-studio:ts-audit` | Audits the pages against every WCAG 2.2 A and AA criterion with what the machine has: desktop browsers, phone and tablet emulation, extra checks, and NVDA when asked. Says per criterion what failed, what a person must check, and what couldn't be tested here. |

Ask in plain words, such as "discover the app at http://localhost:5000", "sign in for scanning" or "scan
/projects/5", or call a skill by name. Scans are read-only: no forms are submitted, and nothing that looks
destructive is clicked. The first run installs Playwright and axe-core into the plugin, once.

Discovery, scans and audits run in the background. Claude follows them with Claude Code's Monitor tool, so the session shows
where they are as they go: when they start, about every 30 seconds, and how they end. A job that crashes is reported
as failed, not left looking busy. The progress log is `runtime/lib/progress.mjs`, and the follower is
`runtime/lib/watch.mjs`.

In the repo, `.teststudio/teststudio.json` (settings) and `.teststudio/marks/` (issues marked as not real) are
committed. `pages.json`, `skill-scans/`, `audits/` and `issues/` (the master list) are local to each developer.

### The master list

Every scan and audit adds to `.teststudio/issues/`: one entry per rule, element, page and setup (the browser engine,
and the device when there is one), with when it was first found, last found and last checked, and a status:

- **Open**, or **Found again** after it was no longer found.
- **No longer found**: a later run in the same setup checked that page, the UI state it was found in and the check
  that finds it, and didn't find it. A run that didn't check all of that leaves the entry as it was. It isn't "fixed".
- **Marked**: a mark covers it. Removing the mark opens it again.

`issues.html` shows the whole list, filtered by status, setup and text, with each open entry's newest screenshot of
its element (kept in `issues/shots/` while the entry is open, so it stays when you delete old scan folders). Ask "what's still open?" or "rescan the open
issues": `--pending` rescans only the pages with open issues, in a scan's setup or, for an audit, in every setup. The
element is a CSS path, so a change in the markup around it can close an entry and open a similar one.

## Requirements

| Tool | Needed for | Install (Windows) |
|---|---|---|
| [Claude Code](https://docs.claude.com/en/docs/claude-code/setup) | Everything | See its setup page. |
| [Git](https://git-scm.com/downloads) | Installing and updating the plugin from GitHub | `winget install --id Git.Git -e` |
| [Node.js](https://nodejs.org/) 20 or later, with npm | Everything: the skills run Node scripts | `winget install --id OpenJS.NodeJS.LTS -e` |
| Google Chrome or Microsoft Edge | Discovery, sign-in, scans, and the audit's desktop setup | `winget install --id Google.Chrome -e`. Edge comes with Windows. |
| Playwright and axe-core | Everything | Installed by the plugin on first use (below). |
| Playwright's Firefox and WebKit builds | Optional: the audit's Firefox and WebKit setups, and iPhone or iPad scans | Below. |
| [NVDA](https://www.nvaccess.org/download/) | Optional: audits with NVDA (Windows only) | `winget install --id NVAccess.NVDA -e`. It must be installed, not the portable copy. |

On macOS or Linux, install Node.js, Git and Chrome or Edge the usual way for that system; everything but NVDA works
there.

After installing, open a new terminal and check:

```bash
node --version
```

```bash
npm --version
```

`node --version` must print v20 or later.

### Playwright and axe-core

The plugin pins `@playwright/test`, `axe-core` and `pngjs` in `runtime/package.json`. The first discovery, sign-in, scan or
audit runs `npm install` in the plugin's `runtime/` folder (about 10 MB, about a minute), so that first run needs
access to the npm registry. Each plugin version has its own copy, so the first run after an update installs them
again. Playwright drives the installed Chrome or Edge, so no browser is downloaded for that.

To install them ahead of time, for example on a machine that is online only for setup, run `npm install` in the
`runtime/` folder. For an installed plugin that's `~/.claude/plugins/cache/test-studio/test-studio/<version>/runtime`
(`%USERPROFILE%\.claude\plugins\cache\test-studio\test-studio\<version>\runtime` on Windows); from a clone, it's
`plugins/test-studio/runtime`.

```bash
npm install --no-audit --no-fund
```

### Playwright's browsers (optional)

Firefox and WebKit aren't the installed browsers: Playwright needs its own builds of them, about 100 MB each, kept in
Playwright's shared folder (`%LOCALAPPDATA%\ms-playwright` on Windows). Without them, an audit lists those setups as
not run, and an iPhone or iPad scan stops with a message. Claude asks before downloading them. To install them
yourself, after the packages above are installed, run this in the same `runtime/` folder:

```bash
node node_modules/playwright-core/cli.js install firefox webkit
```

On Linux, WebKit and Firefox also need system libraries:
`sudo node node_modules/playwright-core/cli.js install-deps firefox webkit`.

When the plugin's Playwright version changes, these builds are downloaded again for the new version.

### NVDA (optional)

Only "audit … with NVDA" uses it. Install NVDA normally, so it's in `Program Files\NVDA`. The audit restarts NVDA
silently with its speech log on and puts it back as it was afterwards; your NVDA settings don't change. It needs
Windows PowerShell, which comes with Windows, and an unlocked screen.

## Install

```bash
claude plugin marketplace add dharmendra-n-patel/TestStudioPlugin
claude plugin install test-studio@test-studio
```

The plugin is on GitHub at <https://github.com/dharmendra-n-patel/TestStudioPlugin>. In a session, the same is
`/plugin marketplace add dharmendra-n-patel/TestStudioPlugin` and then `/plugin install test-studio@test-studio`.
New sessions pick the skills up.

If you installed it from Azure DevOps before, remove that marketplace first with
`claude plugin marketplace remove test-studio`, then add it from GitHub as above.

To get a newer version:

```bash
claude plugin marketplace update test-studio
claude plugin update test-studio@test-studio
```

To try changes from a clone without installing them, run `claude --plugin-dir ./plugins/test-studio`.

## Usage

### The first time in a repo

1. Start the app, then ask "discover the app at http://localhost:5000". That sets up `.teststudio/` and finds the
   pages.
2. If the app needs sign-in, ask "sign in for scanning", sign in in the window that opens, and close it. Then ask
   to discover again, so the pages behind sign-in are found.
3. Ask "scan the app".

To check one page, you can skip discovery: "scan /projects/5" works in a repo that has only `teststudio.json`.

### What you can ask

| You ask | What happens |
|---|---|
| "Discover the app at http://localhost:5000" | Sets up `.teststudio/` if there's none, then finds every page and view (what tabs, menus and similar controls open). |
| "Discover again", "find new pages" | Crawls again. Pages it doesn't find any more are flagged as no longer found, never removed. |
| "Am I signed in for scanning?" | Says whether a sign-in is saved for this repo and app, and how old it is. |
| "Sign in for scanning" | Opens a browser window. You sign in however the app asks and close the window; Claude never sees or types credentials. |
| "Sign out of scanning" | Deletes the saved sign-in. |
| "Scan the app" | Scans every discovered page and view. |
| "Scan /projects/5" | Discovers that page and its views (without crawling the rest of the app), then scans them. |
| "Quick scan of /projects/5" | The same with `quick` depth (see below): a fast check. |
| "Deep scan of the app" | `deep` depth: a screenshot of every failing element and every element to review. |
| "Scan /projects/5 on an iPhone 15" | Emulates that device (one of Playwright's device profiles: screen, touch, user agent and browser engine) instead of a desktop window. iPhones and iPads run in WebKit, Android devices in Chrome or Edge. Compared only with scans of the same device. |
| "What does a screen reader say on the Sources view?" | Shows the reading order (what the down arrow reads) or the Tab order of that page or UI state, from the latest scan, with problems marked. |
| "Any screen reader problems on /projects/5?" | Lists each line with a problem once, with where it's heard. |
| "What's new since the last scan?" | Compares with the last comparable scan: new issues, and issues no longer found. |
| "Audit /projects/5", "full audit of the app" | Scans in desktop Chrome or Edge, iPhone 15 and iPad Pro 11 emulation, with the audit's extra checks, and reports all 55 WCAG 2.2 A and AA criteria. Setups whose browser isn't installed are listed as not run, and so are the setups the audit didn't include. |
| "Scan, then audit" | Scans also run the audit's checks, so an audit of the same pages within 2 hours reuses that scan for its desktop setup (same browser, depth standard or deep, same pages, checks and sign-in) instead of checking them again. Its report says which scan it used. Not with NVDA. |
| "Audit again, I fixed some pages", "audit with a fresh scan" | `--rescan`: the desktop setup checks every page again instead of reusing a scan. Claude also uses it by itself after fixing issues. |
| "Audit in every setup", "audit on desktop and Android too" | Picks the setups (`--setups=all`, or ids such as `desktop,android-phone`): `desktop`, `firefox`, `webkit`, `iphone`, `ipad`, `android-phone`, `android-tablet`. |
| "Audit /projects/5 on a Pixel 7" | The audit in that one device only, instead of the chosen setups. |
| "Audit /projects/5 with NVDA" | The same, with NVDA listening to the desktop setup in a visible window (Windows, NVDA installed). Keep off the keyboard and mouse until it's done; the report has what NVDA said. |
| "Resume the scan", "resume the audit" | Carries on with the newest scan or audit that was stopped, failed, was killed or ran into an expired sign-in, in its own folder with its pages and settings, from the first page it didn't finish (an audit keeps the setups that finished). It ends as one scan or audit, with one report. If the sign-in expired, sign in again first. |
| "Make the summary for the director" | Writes the one-page summary of issues by severity from the latest full audit (see below). |
| "What's still open?", "what's open on the iPhone?" | Lists open issues from the master list, across every scan and audit. |
| "Rescan the open issues" | Scans only the pages with open issues (`--pending`), in the app's browser or the device named. |
| "Re-audit the open issues" | The same in every audit setup that has open issues. |
| "Fix the top issues" | Finds each issue's source, fixes it, and rescans only the pages involved. |
| "Yes, that's a false positive" | Confirms a likely false positive (see below): it becomes a mark. |
| "No, that one's real" | Puts a likely false positive back among the failures. |
| "That one's a false positive: …" | Marks the issue as a false positive, with your reason, in `.teststudio/marks/`. |
| "That's by design: …" | Marks the issue as real but accepted, with your reason. |
| "List the marks", "remove the mark on …" | Shows the marks, or takes one back. |
| "Don't scan /admin/*" | Adds the route to `excludeRoutes`, so discovery and scans leave it out. |
| "Only scan /projects/*" | Sets `includeRoutes`, so only matching pages are found and scanned. |
| "Also discover /a11y, nothing links to it" | Adds it to `startPages`. |

Marks don't count as failures, and the report lists them with their reason. Commit `.teststudio/marks/` so they're
reviewed and apply to everyone's scans.

### Report names

A scan's report and an audit's report are named for the app and the day the run started (local time), so a copied
report says what it is: `<App>[-<Area>]_AccessibilityScan_<YYYY-MM-DD>.html`, for example
`ChatAIU_AccessibilityScan_2026-12-03.html` or `ChatAIU-Admin_AccessibilityScan_2026-12-03.html`. The app is
`appName` in `teststudio.json` (set it to the name in column B of the tracking spreadsheet), the area is `area` there
or `--area=Admin` for one run, and spaces and characters a file name can't hold become hyphens. Each run keeps its
own folder, so two runs on the same day don't overwrite each other. An audit's setup reports stay `report.html` in
their setup's folder, and the master list stays `issues.html`.

Both reports, and the director's summary, show the app and area in their heading (`ChatAIU · Admin`), and how many
WCAG issues were found at each severity (critical, serious, moderate, minor).

### The director's summary

Each full audit (not one page, `--pending`, `--device`, or a stopped audit) also writes
`.teststudio/audits/<Area>/<id>/accessibility-summary-<App>[-<Area>]-<YYYY-MM-DD>.html`: one self-contained page to send to a director. It
shows only how many WCAG issues the audit found at each severity (axe-core's critical, serious, moderate and minor),
with the app, its owner, the date and the setups. An issue is one problem on one element, counted once however many
pages and setups it was found in. Marked issues aren't counted; best-practice issues and findings to review are
mentioned in one line, not counted. Set `appName` and `owner` in `teststudio.json` for the page's heading.

The counts come from automated checks only. Many WCAG criteria need a person, so 0 issues isn't a pass, and the page
makes no conformance claim.

### Likely false positives

After a scan, Claude checks each failing issue against the app's source. When the source shows the rule doesn't
apply (a data table that may scroll sideways, a decorative image, a "clickable" element that only passes the click to
a real button), Claude records it as a likely false positive, with the reason and the file. The report is written
again with these in their own section, labelled as the LLM's judgment that nobody has confirmed, and not counted as
failures or in the WCAG criteria. The scan itself doesn't change, so comparisons with other scans don't either.

Claude then asks you about each one. Confirm it, and it becomes a mark. Reject it, and it counts again. Likely false
positives belong to one scan and stay local; a new scan is checked afresh.

### Screen reader readout

Each scan in Chrome or Edge saves the browser's accessibility tree for every UI state, and what's focused at each Tab
stop. From those, the report's Screen reader section shows, for any page and UI state, the reading order and the Tab
order, as a screen reader would say them. Ask Claude for the same in the chat. Lines with a problem are marked:

- a control with no name, heard only as "button" or "link";
- a control named by its icon, such as "info-circle";
- a name that leaves out the visible text (a link that shows "Report 2026" but is heard as "Open");
- a focusable element with no role, heard as plain text;
- a focusable element inside `aria-hidden`, on it or a parent: Tab reaches it, but screen readers are told to skip it.

What's inside `aria-hidden` isn't in the reading order, as screen readers skip it. The readout approximates NVDA in
browse mode. It isn't a recording, real screen readers word things differently, and a person should still listen to
the pages with one.

### Scan depths

| Depth | Clicks through controls | UI check (zoom, reflow, text spacing) | Screenshots (failures first, then items to review) |
|---|---|---|---|
| `quick` | Only what's on the page as loaded, one click deep | Off | Up to 150 a scan, 10 a state |
| `standard` (default) | Up to ten clicks deep | On | Up to 150 a scan, 10 a state |
| `deep` | Up to ten clicks deep | On | Every failing element |

Repeats are checked twice a page, at every depth and in audits too. The same control on every row of a table, card
or list item (a row's Edit, a card's Details) and a pager's page numbers are clicked on two of them. A UI state laid
out like two already checked on the page, with other content (the next page of records, a third record's dialog),
isn't checked again; the scan's skipped list says how many there were. Different commands (a toolbar's Settings and
Help) are each clicked. The same goes for a page's views: a view laid out like its page with other content is
skipped, and discovery no longer keeps one (a table sorted by each column was a view per column), so the next
discovery marks those as no longer found.

A quick scan is compared only with earlier quick scans; standard and deep scans are compared with each other.
Scans are compared only when the app's URL, the standard, the browser engine and the device (or none) match too.

### Settings

`.teststudio/teststudio.json` is committed. Claude changes it only when you ask.

| Setting | Default | What it does |
|---|---|---|
| `baseUrl` | `http://localhost:5000` | The app. |
| `startPages` | `[]` | Paths nothing links to, such as `["/a11y"]`. Discovery starts from them too. |
| `includeRoutes` | `[]` | When set, only matching paths are discovered and scanned. Whole-path patterns with `*`, such as `"/projects/*"`. |
| `excludeRoutes` | `[]` | Paths never discovered, scanned or clicked through to, such as `"/admin/*"`. |
| `standard` | `"Wcag22AA"` | WCAG 2.2 AA. `"Wcag21AA"` counts only WCAG 2.1 A and AA failures; any other value means 2.2 AA. |
| `browser` | `"chrome"` | `"msedge"` uses Edge. Scans also run in `"firefox"` or `"webkit"`, without the keyboard checks and the accessibility tree; discovery and sign-in need Chrome or Edge. |
| `allowDataChanges` | `false` | Lets discovery send one marked message in a chat box (an app's iframe included), which it deletes afterwards where it can, and scans replay that message to check what the app shows once it answers. Scans never click controls that change data themselves (Save, Submit, Send and the like). An audit also chooses options in lists, presses single keys with nothing focused, and types wrong values into required and formatted fields (without submitting), to check what changes the page, single-key shortcuts and error messages. Only on a localhost URL. Controls that look destructive (Delete, Remove) are never clicked, either way. |
| `checks` | all `true` | `crawl` (clicking through controls), `keyboard` (Tab order and focus), `uiCheck` (zoom, reflow, text spacing), `tree` (saving the accessibility tree). |
| `appName` | the URL's host | The app's name, as in column B of the tracking spreadsheet: in the reports' headings and file names, and on the director's summary. |
| `area` | none | The part of the app this repo's runs cover (Bot, Admin, Online...), in the reports' headings and file names. `--area` overrides it for one run. |
| `owner` | none | The team or person on the director's summary. |

### Running the scripts yourself

The skills run Node scripts, which also work on their own, in a terminal or a pipeline. From a clone of this repo
(an installed plugin has the same files under Claude Code's plugin folder):

```bash
node plugins/test-studio/skills/ts-discover/scripts/discover.mjs --repo=<repo> --url=http://localhost:5000 [--browser=chrome|msedge]
```

```bash
node plugins/test-studio/skills/ts-auth/scripts/sign-in.mjs --repo=<repo> [--status | --forget]
```

```bash
node plugins/test-studio/skills/ts-scan/scripts/run-scan.mjs --repo=<repo> [--page=projects/5 | --pending] [--depth=quick|standard|deep] [--device="iPhone 15"] [--area=Admin]
node plugins/test-studio/skills/ts-scan/scripts/run-scan.mjs --repo=<repo> --resume[=<id>]
```

```bash
node plugins/test-studio/skills/ts-scan/scripts/mark.mjs --repo=<repo> --rule=<rule> --target=<target> --kind=false-positive|by-design --note="<reason>"
```

```bash
node plugins/test-studio/skills/ts-audit/scripts/run-audit.mjs --repo=<repo> [--page=projects/5 | --pending] [--nvda] [--setups=desktop,iphone,ipad | --device="Pixel 7"] [--rescan] [--area=Admin]
node plugins/test-studio/skills/ts-audit/scripts/run-audit.mjs --repo=<repo> --resume[=<id>]
```

```bash
node plugins/test-studio/skills/ts-audit/scripts/status-report.mjs --repo=<repo>
```

```bash
node plugins/test-studio/skills/ts-scan/scripts/issues.mjs --repo=<repo> [--status=pending|open|reopened|no-longer-found|marked|all] [--page=<text>] [--setup=<text>]
```

- `--url` is needed only to set up a repo that has no `.teststudio/` yet. `--browser` picks that repo's browser at
  setup, `chrome` (the default) or `msedge`; afterwards, change `browser` in `teststudio.json`.
- `--device` takes a Playwright device profile name, in any case; an unknown name lists the close ones. A device scan
  skips the UI check, and in WebKit (iPhones, iPads) the keyboard checks and the accessibility tree.
- Give `--page` without its leading slash. Git Bash on Windows turns an argument that starts with `/` into a
  Windows path.
- `mark.mjs` takes the issue's `rule` and `target` from the scan's `summary.json`. It also takes `--list`, and
  `--remove` with `--rule` and `--target`. A mark rewrites the latest scan's report.
- `readout.mjs` prints what a screen reader would say, from the latest scan: with no arguments, the UI states;
  `--state=<n>` for one state's reading order, with `--tab` for its Tab order; `--problems` for every line with a
  problem. `--page=<text>` keeps the states whose page contains the text.
- `review.mjs` records a likely false positive for the latest scan (or `--scan=<id>`) and rewrites its report:
  `--rule`, `--target`, `--reason` and `--source=<file:line>`. `--withdraw` takes one back, and `--list` shows them.
- `status-report.mjs` writes the director's summary again from the latest full audit.
- Ctrl+C stops a scan or discovery after the current page and keeps what it has so far.
- In a pipeline, set `TS_SESSION_FILE` to a session file kept as a pipeline secret, outside the repo. Scans and
  discovery use it instead of a saved sign-in.

The scan writes `.teststudio/skill-scans/<Area>/<id>/` with `summary.json` (also printed on stdout), the report (see Report names) and
screenshots, and keeps every scan: a folder for the area (`All` when there's none), and in it a folder named by the scan's start date and time (`YYYYMMDD-HHMMSS`). The audit writes `.teststudio/audits/<Area>/<id>/` with `audit.json` (its
summary is printed on stdout), the report, the director's summary after a full audit, and a folder per setup with that setup's `scan.json` and `report.html`,
and keeps every audit: a folder for the area (`All` when there's none), and in it a folder named by the audit's start date and time (`YYYYMMDD-HHMMSS`). Both update the master list, `.teststudio/issues/issues.json` and `issues.html`,
which `issues.mjs` also prints (open and found-again entries by default) as JSON. Its Firefox and WebKit setups, and any iPhone or iPad scan, need Playwright's own builds, a separate download:
`node node_modules/playwright-core/cli.js install firefox webkit` in `plugins/test-studio/runtime`.

| Exit code | Meaning |
|---|---|
| 0 | Done. |
| 1 | Discovery or the scan failed (the message says why); for sign-in, not signed in. |
| 2 | A setup problem; the message says what. |
| 3 | The app isn't answering, the sign-in expired, or no page could be opened. |
| 4 | Another Test Studio job is running in this repo. |
| 5 | Stopped or not finished (a stop, an expired sign-in, or a failure partway); what was found so far is kept, and `--resume` carries on. |

## Layout

- `.claude-plugin/marketplace.json`: this folder is a marketplace with one plugin.
- `plugins/test-studio/.claude-plugin/plugin.json`: the plugin.
- `plugins/test-studio/skills/`: the four skills.
- `plugins/test-studio/runtime/`: shared by the skills. It holds the browser scripts, the shared code and the npm
  packages.

## Updating

Everything the plugin runs is in this repo: the browser scripts, the report template, and the rule and WCAG
criteria files are edited here. After a change, raise `version` in `plugins/test-studio/.claude-plugin/plugin.json`: installed copies only update when it
changes. Check the result:

```bash
claude plugin validate plugins/test-studio
```

Commit and push to `main` on GitHub; others get it with the update commands above.
