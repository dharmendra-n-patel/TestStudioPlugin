# runtime

Shared by the plugin's `ts-auth`, `ts-discover` and `ts-scan` skills. Their scripts find it at `../../../runtime`,
which is the plugin root's `runtime/`. It isn't a skill.

- `scripts/`: the browser scripts, run as their own Node processes. `playwright-discover.mjs` crawls,
  `a11y-scan.mjs` scans (with `a11y-checks.mjs`), `click-steps.mjs` and `settle.mjs` serve both, and `ts-auth.mjs` is
  the sign-in window.
- `lib/`: what the skills share.
  - `repo.mjs`: finding the repo, settings, setting up `.teststudio/`, route rules and the lock.
  - `session.mjs`: finding the saved sign-in.
  - `discovery.mjs`: running discovery and merging it into `pages.json`, for the whole app or one page.
  - `progress.mjs` and `watch.mjs`: a job's progress log, and the follower Claude Code's Monitor tool runs.
  - `runtime.mjs`: installing the packages and running the scripts.
- `package.json`: `@playwright/test` and `axe-core`, at pinned versions. On first use,
  `lib/runtime.mjs` runs `npm install` here, into the installed copy of the plugin. `node_modules/` isn't committed.
  Playwright drives the installed Chrome or Edge, so no browser is downloaded.
