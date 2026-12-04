# Release notes

## 2026-12-04

- **Report names:** scan and audit reports are named `<App>[-<Area>]_AccessibilityScan_<YYYY-MM-DD>.html` (local date), from the new `appName` and `area` settings in `teststudio.json`, or `--area` for one run.
- **Audit report:** shows how many WCAG issues were found at each severity (critical, serious, moderate, minor), counted as the director's summary counts them.
- **Report headings:** scan and audit reports and the director's summary show the app name and area (`ChatAIU · Bot`) instead of the URL's host.
- **Setup:** setting up a repo asks which browser to use, Chrome or Edge (`--browser=chrome|msedge` on `discover.mjs`).
- **Director's summary:** its file name includes the area and uses the local date.

## 2026-12-01

- **Install:** the plugin installs from GitHub (`dharmendra-n-patel/TestStudioPlugin`); the README's install steps and requirements say so.
