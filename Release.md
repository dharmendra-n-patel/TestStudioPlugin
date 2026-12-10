# Release notes

## 2026-12-10

- **Resume a scan or audit:** `--resume` (or "resume the scan", "resume the audit") carries on with the newest scan or audit that was stopped, failed, was killed or ran into an expired sign-in, or `--resume=<id>` for another. It keeps that run's folder, pages and settings, skips the pages it finished (and, in an audit, the setups that finished), and ends as one run with one report. Each run's `run.json` keeps what resuming needs. A page cut short is checked again from its start; with NVDA, the transcript covers only what it heard after resuming.
- **Expired sign-in:** when a page goes to sign-in and the app's start page does too, a scan or audit ends there (exit 5, `sessionExpired` in the summary) instead of skipping every page left, so you can sign in again and resume. A single page that goes to sign-in is still skipped as before.
- **Unfinished runs:** a scan whose script failed partway is now a partial result (exit 5) that can be resumed, not a finished one (exit 0).
- **Audit reports kept, by area and date:** every audit is kept, in `.teststudio/audits/<Area>/<YYYYMMDD-HHMMSS>/` (`All` when there's no area); older audits are no longer deleted after the newest three. Audits already in `.teststudio/audits/<id>/` stay there, and the director's summary still finds them.
- **Scan reports kept, by area and date:** every scan is kept, in `.teststudio/skill-scans/<Area>/<YYYYMMDD-HHMMSS>/` (`All` when there's no area); older scans are no longer deleted after the newest five. `--scan=<id>` (readout, review, mark) and the comparison with the last scan find scans in any area folder, and in the old `skill-scans/<id>/` folders too.

## 2026-12-08

- **Keyboard check:** the Tab walk follows focus into iframes from the app's own host (any port, such as a chat widget served by another local app), so their focus order, keyboard traps and visible focus are tested on the host page; their elements are named through the iframe as axe names them (`#chat | #send`). Third-party iframes are still skipped.
- **Keyboard check in dialogs:** each dialog the crawl opens (a chat window, say) is Tab-walked too, for its focus order, traps, visible focus and controls Tab can't reach, with its own screen-reader Tab order; going round a modal dialog counts as a whole walk. An iframe inside a dialog counts as in the dialog, so focus kept in it isn't reported as a trap.
- **Screen reader's Tab order:** a stop inside such an iframe records the focused control, not the iframe.
- **Crawl in iframes:** scans and audits click the controls inside those iframes too, so a chat widget's own dialogs (Leave feedback, End conversation) are reached and checked from the host page.
- **Discovery in iframes:** discovery looks inside those iframes for tabs, menus and other click targets, so a dialog opened in one is found as a view. A click step on something in an iframe has a `frame` list in `pages.json` (the iframes leading to it, outermost first); steps without it work as before.
- **Checks in iframes:** the clickable-area checks, the UI check's text checks, the dialog check and the audit's label-in-name, field-contrast, hover, focus-not-obscured and status-message checks also run inside those iframes, with findings named through the iframe. Reflow and orientation stay page-wide.
- **Screenshots in iframes:** an issue inside an iframe gets its screenshot and overlay box where the iframe shows it.
- **Same-named controls listed once:** ts-duplicate-name is one item to review per name (shown on the first of them, with how many there are) instead of one per copy, so a "Sources" button in every chat answer is one item, not one per answer in every state. Marks and master-list entries made for single copies of it no longer match; mark the new item instead.
- **Screenshot boxes on styled radios and checkboxes:** when the input itself is invisible and its label draws it (Rivet's radios, whose circle is the label's `::before`), the issue's red box goes round the drawn circle and its label instead of the invisible input below them.
- **Chat in an iframe:** with `allowDataChanges`, discovery types its one marked message into a chat box inside such an iframe too, and the scan replays it, waiting until the answer has finished streaming (the iframe stops changing and isn't busy), so the answered state (its links, sources, follow-up questions and live region) is checked.
- **Data changes:** with `allowDataChanges`, scans no longer click Save, Submit, Send or other controls that change data themselves; data changes only let them replay the message discovery sent. A chat's feedback, transcript email and live-agent buttons are left alone.
- **Audit, across pages:** the audit compares the pages it checked: titles shared by pages or left as a template's (2.4.2), navigation whose links change order (3.2.3), header, navigation and footer links to one address named differently (3.2.4), help that moves to another part of the page (3.2.6), and fewer than two of a search, a site map and navigation reaching most pages (2.4.5). The comparisons need 2 pages (3 for 2.4.5); with fewer, those criteria are "Not tested here".
- **Audit, more checks on each page:** focus indicators photographed before and after focus for 3:1 contrast (1.4.11); fields asking for a name, email, phone or address with no autocomplete (1.3.5); instructions that point by color, shape, place or sound (1.3.3); password and code fields that refuse paste or turn away password managers, and CAPTCHAs (3.3.8); placeholder headings and labels (2.4.6); draggable elements and custom touch gestures (2.5.7, 2.5.1). Most are listed to review.
- **Audit, motion and pointer:** in desktop setups, animations running over 5 s, video playing without controls and self-advancing carousels (2.2.2), the screen watched for 2 s for anything flashing more than 3 times a second (2.3.1), and up to 8 controls a page pressed and moved off before letting go, to find actions that happen on press (2.5.2).
- **Audit, with data changes allowed:** single keys pressed with nothing focused, to find character-key shortcuts (2.1.4), and required and formatted fields given a wrong value and left, to check errors are text tied to the field and say how to fix it (3.3.1, 3.3.3). Read-only audits list these criteria as "Not tested here".
- **Text contrast to review:** text whose contrast axe can't work out (a pseudo-element, a gradient or an image behind it) is measured from the screen: its text is hidden, the area behind it is photographed and compared with the text color. Text that passes even against the darkest of that area is no longer listed to review; the rest stays to review with the ratio measured.
- **Install:** the plugin's packages now include `pngjs`; an existing install adds it on its next run, and the message says it's installing the skills' packages, once per plugin version, instead of "First run".
- **Clipped text:** text hidden for screen readers (a link's "(opens in new tab)") no longer makes its parent's text count as cut off, so ts-text-clipped isn't reported on a box whose visible text fits. A box that hides overflow only sideways and scrolls up and down (a chat window at 200% zoom) no longer counts text below its bottom as cut off (ts-text-clipped, ts-resize-text).
- **Skip link:** a skip link whose target is the page's last Tab stop (a chat launcher at the end of the page) no longer fails ts-skip-link when the next Tab leaves the page. While a modal dialog (an open chat window) keeps focus from the skip link, the link isn't tested, instead of Enter being pressed on whatever has focus (which closed the chat).

## 2026-12-04

- **Report names:** scan and audit reports are named `<App>[-<Area>]_AccessibilityScan_<YYYY-MM-DD>.html` (local date), from the new `appName` and `area` settings in `teststudio.json`, or `--area` for one run.
- **Audit report:** shows how many WCAG issues were found at each severity (critical, serious, moderate, minor), counted as the director's summary counts them.
- **Report headings:** scan and audit reports and the director's summary show the app name and area (`ChatAIU · Bot`) instead of the URL's host.
- **Setup:** setting up a repo asks which browser to use, Chrome or Edge (`--browser=chrome|msedge` on `discover.mjs`).
- **Director's summary:** its file name includes the area and uses the local date.

## 2026-12-01

- **Install:** the plugin installs from GitHub (`dharmendra-n-patel/TestStudioPlugin`); the README's install steps and requirements say so.
