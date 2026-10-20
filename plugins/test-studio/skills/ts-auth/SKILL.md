---
name: ts-auth
description: Sign in to the app Test Studio scans, so scans and discovery reach pages behind sign-in; check whether a saved sign-in exists, or delete it. Use when the user asks to sign in or log in for scanning, when a scan reports pages redirected to sign-in or an expired session, or before the first scan of an app that needs sign-in. In a repo with a .teststudio/ folder.
---

# ts-auth

The user signs in themselves, in a real browser window, however the app asks: Entra ID, IU Login, MFA, or its own
form. The session is saved outside the repo, in `%LOCALAPPDATA%\TestStudio\auth`. `ts` and the ts-scan skill both
find it there.

## Rules

- **Never ask for, type or handle credentials.** Don't fill in sign-in forms, don't drive the window, and don't
  script a sign-in. If the user offers a password, tell them it isn't needed and that they shouldn't share it.
- **Never read, print, copy or summarize the session file.** It holds live cookies. Only the script touches it.
- **Never put a session in the repo**, and never suggest committing one. In pipelines, `TS_SESSION_FILE` names one
  kept as a pipeline secret.

## Steps

1. **Check first:**

   ```bash
   node "${CLAUDE_SKILL_DIR}/scripts/sign-in.mjs" --repo=<repo root> --status
   ```

   Exit code 0 means signed in, with the age of the session. 1 means not signed in.
2. **Sign in** when the user wants to, or when a scan said pages redirected to sign-in. Run it in the background,
   because it waits for the user:

   ```bash
   node "${CLAUDE_SKILL_DIR}/scripts/sign-in.mjs" --repo=<repo root>
   ```

   Before it starts, tell the user that a browser window will open, that they should sign in there, and that they
   should close the window once the app shows them signed in. Then wait for the script to finish; don't hurry the
   user. Report its last line as is.
   - Exit 1: no signed-in page was seen, or the window was closed on the sign-in provider's page. Ask the user to try
     again.
   - Exit 3: the app isn't running.
3. **Afterwards:** if pages behind sign-in were missing from `pages.json`, discovery has to run again signed in
   (the ts-discover skill) before a scan can reach them. Then offer to scan.
4. **Sign out** when the user asks: run the script with `--forget`.

## Sessions expire

A session lasts as long as the app's cookies do, often hours. When a scan says every page redirected to sign-in, or
pages that used to be scanned are now skipped with "redirected to sign-in", sign in again.
