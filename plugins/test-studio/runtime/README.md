# runtime

Shared by the plugin's `ts-auth`, `ts-discover`, `ts-scan` and `ts-audit` skills. Their scripts find it at
`../../../runtime`, which is the plugin root's `runtime/`. It isn't a skill.

- `scripts/`: the browser scripts, run as their own Node processes. `playwright-discover.mjs` crawls,
  `a11y-scan.mjs` scans (with `a11y-checks.mjs`, and `audit-checks.mjs` for an audit), `click-steps.mjs` and
  `settle.mjs` serve both, `layout.mjs` tells when a UI state is laid out like another with other content (a sorted
  or paged table, another record's dialog), and `ts-auth.mjs` is the sign-in window. For the ts-audit skill, `engines.mjs` checks which
  browsers Playwright can start, and `windows.mjs` keeps a visible browser window in front for NVDA (Windows only).
- `lib/`: what the skills share.
  - `repo.mjs`: finding the repo, settings, setting up `.teststudio/`, route rules and the lock.
  - `session.mjs`: finding the saved sign-in.
  - `discovery.mjs`: running discovery and merging it into `pages.json`, for the whole app or one page.
  - `pages.mjs`: which pages a scan or an audit checks, including the pages with open issues for `--pending`.
  - `progress.mjs` and `watch.mjs`: a job's progress log, and the follower Claude Code's Monitor tool runs.
  - `runtime.mjs`: installing the packages, running the scripts, and finding a `--device` profile.
- `package.json`: `@playwright/test`, `axe-core` and `pngjs` (reads screenshots' pixels for text contrast), at pinned versions. On first use,
  `lib/runtime.mjs` runs `npm install` here, into the installed copy of the plugin. `node_modules/` isn't committed.
  Playwright drives the installed Chrome or Edge, so no browser is downloaded. Only an audit's Firefox and WebKit
  setups, and iPhone or iPad scans, need Playwright's own builds, installed separately and only when the user agrees.
