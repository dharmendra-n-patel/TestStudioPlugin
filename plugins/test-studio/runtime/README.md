# runtime

Shared by the plugin's `ts-auth`, `ts-discover` and `ts-scan` skills. Their scripts find it at `../../../runtime`,
which is the plugin root's `runtime/`. It isn't a skill.

- `scripts/`: Test Studio's browser scripts, copied unchanged from the TestStudioCLI repo. They are
  `a11y-scan.mjs`, `a11y-checks.mjs`, `click-steps.mjs`, `settle.mjs` and `playwright-discover.mjs` from `scripts/`,
  and `ts-auth.mjs` from `src/TestStudio.Cli/runtime/`. Don't edit them here: `node .claude/sync-plugin.mjs` in
  TestStudioCLI updates them, along with the report template, the exported rules and criteria, and the package
  versions.
- `lib/`: what the skills share, ported from ts.
  - `repo.mjs`: finding the repo, settings, setting up `.teststudio/`, route rules and the lock.
  - `session.mjs`: finding the saved sign-in.
  - `runtime.mjs`: installing the packages and running the scripts.
- `package.json`: `@playwright/test` and `axe-core`, at the versions TestStudioCLI pins. On first use,
  `lib/runtime.mjs` runs `npm install` here, into the installed copy of the plugin. `node_modules/` isn't committed.
  Playwright drives the installed Chrome or Edge, so no browser is downloaded.
