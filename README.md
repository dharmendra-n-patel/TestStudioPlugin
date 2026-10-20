# Test Studio plugin for Claude Code

Test Studio's page discovery and accessibility scans, as Claude Code skills. The plugin stands alone: it works in any
repo and needs only Node.js 20 or later and Chrome or Edge.

| Skill | What it does |
|---|---|
| `test-studio:ts-discover` | Finds the app's pages and views into `.teststudio/pages.json`. It sets up `.teststudio/` first when there's none. |
| `test-studio:ts-auth` | Opens a browser window for you to sign in (IU Login, Entra ID, the app's own form). The session is saved outside the repo. |
| `test-studio:ts-scan` | Scans the pages (axe-core plus Test Studio's keyboard, UI and clickable-area checks), compares with the last scan, writes an HTML report, helps fix issues in the source, and marks the ones that aren't real. |

Ask in plain words, such as "discover the app at http://localhost:5000", "sign in for scanning" or "scan
/projects/5", or call a skill by name. Scans are read-only: no forms are submitted, and nothing that looks
destructive is clicked. The first run installs Playwright and axe-core into the plugin, once.

Discovery and scans run in the background. Claude follows them with Claude Code's Monitor tool, so the session shows
where they are as they go: when they start, about every 30 seconds, and how they end. A job that crashes is reported
as failed, not left looking busy. The progress log is `runtime/lib/progress.mjs`, and the follower is
`runtime/lib/watch.mjs`.

In the repo, `.teststudio/teststudio.json` (settings) and `.teststudio/marks/` (issues marked as not real) are
committed. `pages.json` and `skill-scans/` are local to each developer.

## Install

```bash
claude plugin marketplace add https://iuait.visualstudio.com/EA-NuGet/_git/TestStudioPlugin
claude plugin install test-studio@test-studio
```

This needs read access to the EA-NuGet project, and git signed in to Azure DevOps (Git Credential Manager does
that on Windows). In a session, the same is `/plugin marketplace add <URL>` and then
`/plugin install test-studio@test-studio`. New sessions pick the skills up.

To get a newer version:

```bash
claude plugin marketplace update test-studio
claude plugin update test-studio@test-studio
```

To try changes from a clone without installing them, run `claude --plugin-dir ./plugins/test-studio`.

## Layout

- `.claude-plugin/marketplace.json`: this folder is a marketplace with one plugin.
- `plugins/test-studio/.claude-plugin/plugin.json`: the plugin.
- `plugins/test-studio/skills/`: the three skills.
- `plugins/test-studio/runtime/`: shared by the skills. It holds the browser scripts, the shared code and the npm
  packages.

## Updating

Everything the plugin runs is in this repo: the browser scripts, the report template, and the rule and WCAG
criteria files are edited here. After a change, raise `version` in `plugins/test-studio/.claude-plugin/plugin.json`: installed copies only update when it
changes. Check the result:

```bash
claude plugin validate plugins/test-studio
```

Commit and push to `main`; others get it with the update commands above.
