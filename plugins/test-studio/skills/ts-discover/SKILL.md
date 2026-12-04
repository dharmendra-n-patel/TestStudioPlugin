---
name: ts-discover
description: Find a web app's pages and views (what its links and controls open) with Test Studio's discovery, into .teststudio/pages.json, so the ts-scan skill can scan them; sets up .teststudio/ first when the repo has none. Use when the user asks to discover, crawl or find an app's pages, before the first scan, after signing in, or when a scan says there are no pages or a page is missing.
---

# ts-discover

Crawls the running app in a headless browser, the way Test Studio does: it follows links, opens views by clicking
tabs, menus and similar controls, and records how to reach each one. The result goes to `.teststudio/pages.json`,
which is local to each developer and never committed. The ts-scan and ts-audit skills read it.

## Rules

- **Never open a browser yourself.** Only the script drives it. It never clicks controls that look destructive, never
  signs out, and changes data only when `teststudio.json` allows it on a loopback URL.
- **Sign-in is the ts-auth skill's job.** Discovery uses the saved sign-in by itself. Never handle credentials or
  session files.
- **Don't edit `pages.json`.** Change what's crawled through `teststudio.json`, and only when the user asks.

## Steps

1. **Set up, if needed.** When there's no `.teststudio/`, ask the user for the app's base URL (for example
   `http://localhost:5000`) unless they already gave it, and pass it as `--url`. Also ask which browser to use, Chrome
   (the default) or Edge, unless they already said, and pass it as `--browser=chrome` or `--browser=msedge`; only
   these two, since discovery and sign-in run in them. That creates `teststudio.json` and a
   `.gitignore` for the local files. Tell the user that `teststudio.json` and `marks/` are meant to be committed.
2. **Sign in first if the app needs it** (the ts-auth skill). Otherwise only the public pages are found.
3. **Run discovery** in the background; a large app takes minutes:

   ```bash
   node "${CLAUDE_SKILL_DIR}/scripts/discover.mjs" --repo=<repo root> [--url=<base URL>] [--browser=chrome|msedge]
   ```

   - The first run installs Playwright and axe-core into the skills' runtime, once. That needs the npm registry, and
     Node 20 or later. It uses the installed Chrome or Edge.
   - **Show progress.** Right after starting it, follow it with the Monitor tool, so the developer sees what's
     happening:
     - `command`: `node "${CLAUDE_PLUGIN_ROOT}/runtime/lib/watch.mjs" --repo=<repo root>`
     - `description`: "Test Studio discovery of <base URL>"
     - `timeout_ms`: 1800000

     Each event is one line: `Started:`, `Progress:` (pages found so far, about one every 30 seconds), and then
     `Done:`, `Failed:` or `Stopped:`. Pass each one on to the user as a single short line. If the monitor expires
     before the last line, start it again; discovery keeps running either way. Without the Monitor tool, tell the
     user discovery is running.
   - Exit codes: 0 done, 2 setup problem (the message says what), 3 app not answering or the sign-in expired,
     4 another Test Studio job is running, 5 stopped (pages found so far are kept). Report the message as is. On 3
     with an expired sign-in, offer the ts-auth skill.
4. **Report** from the JSON line on stdout:
   - Pages and views found, and how many are new or no longer found.
   - Broken links, when there are any.
   - Whether it ran signed in. If it ran signed out and the app needs sign-in, say only public pages were found.
   - Then offer to scan (the ts-scan skill).

## Settings (`.teststudio/teststudio.json`)

Change these only when the user asks:

- `baseUrl`: the app.
- `startPages`: paths nothing links to, such as `["/a11y", "/projects/5"]`. Discovery starts from them too.
- `includeRoutes` and `excludeRoutes`: whole-path patterns with `*`, such as `"/admin/*"`. Excluded paths aren't
  crawled or scanned.
- `browser`: `chrome` (the default) or `msedge`. Discovery needs one of them.
- `allowDataChanges`: false by default. Even when it's true, it only applies on a loopback URL.
