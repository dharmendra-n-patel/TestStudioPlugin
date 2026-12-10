# Test Studio

Test Studio checks a website for problems that make it hard to use for people with disabilities, such as people who
use a screen reader or only a keyboard. It works inside Claude Code: you ask in plain words, and Claude does the
work. You don't need to type commands.

Developers and pipelines: every detail (settings, scripts, exit codes) is in the
[technical reference](docs/REFERENCE.md).

## Set up (one time)

Ask your technical contact to install these on your computer, or follow the links:

1. [Claude Code](https://docs.claude.com/en/docs/claude-code/setup)
2. [Node.js](https://nodejs.org/) (version 20 or newer) and [Git](https://git-scm.com/downloads)
3. Google Chrome or Microsoft Edge (Edge is already on Windows)

Then install Test Studio. In a terminal, run these two lines:

```bash
claude plugin marketplace add dharmendra-n-patel/TestStudioPlugin
claude plugin install test-studio@test-studio
```

The first check you run takes an extra minute while it downloads what it needs. That happens once.

## Check a website in three steps

**1. Open the project.** Open Claude Code in the website's project folder, and make sure the website is running
(for example at `http://localhost:5000`).

**2. Let it find the pages.** Type:

> Discover the app at http://localhost:5000

If the website needs a login, type **Sign in for scanning**. A browser window opens: log in as usual, then close it.
Claude never sees your password. Then type **Discover again** so it finds the pages behind the login.

**3. Check it.** Type one of these:

| You want | Type |
|---|---|
| A quick check that finds problems | **Scan the app** |
| One page only | **Scan /contact** (the page's address) |
| A full report against the accessibility standard (WCAG 2.2), on a computer, an iPhone and an iPad | **Audit the app** |

A check takes a few minutes, about a minute per page. An audit takes longer. Claude shows short updates while it
works.

## Read the results

Claude tells you how many problems it found, from most serious (critical) to least (minor), where they are, with a
picture of each, and gives you a report to open in your browser. Ask about them in plain words:

- "What are the most serious problems?"
- "Explain this problem in simple terms."
- "What's still open?"

## Fix problems

| You want | Type |
|---|---|
| Claude to fix them in the code | **Fix the top issues** |
| A new full report after pages were fixed | **Audit again, I fixed some pages** |
| To check only the problems still open | **Rescan the open issues** |
| To say something isn't really a problem | **That one's a false positive:** and the reason |

## If a check gets interrupted

If the computer went to sleep, the window closed or you stopped it, type **Resume the scan** (or **Resume the
audit**). It carries on where it stopped. If it says the login expired, type **Sign in for scanning** first.

## Share with your manager

Type **Make the summary for the director**. You get a one-page summary of how many problems were found at each
level of seriousness, ready to send.

## Good to know

- **No problems found doesn't mean the site is fully accessible.** Some things only a person can check, and Claude
  tells you which.
- **Every report is kept**, by area and date, in the project's `.teststudio` folder.
- **Checks never delete or submit anything** on the website.

## Get the newest version

```bash
claude plugin marketplace update test-studio
claude plugin update test-studio@test-studio
```

Then open a new Claude Code session.
