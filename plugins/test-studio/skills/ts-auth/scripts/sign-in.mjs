// The ts-auth skill's entry point: what `ts auth` (TestStudio.Local/Auth.cs) does. Opens the app in a browser window;
// the user signs in however the app asks (Entra ID, IU Login, its own form) and closes the window. The session is
// saved where ts and the ts-scan skill look for it, outside the repo. Nothing about it is printed but where it went.
//
//   node sign-in.mjs [--repo=<dir>]            sign in
//   node sign-in.mjs [--repo=<dir>] --status   is there a saved sign-in, and how old
//   node sign-in.mjs [--repo=<dir>] --forget   delete it
//
// Exit codes: 0 done, 1 not signed in, 2 usage, 3 the app isn't answering.
import { existsSync, mkdirSync, renameSync, rmSync, statSync } from 'node:fs';
import { dirname } from 'node:path';

const runtime = new URL('../../../runtime/lib/', import.meta.url);
const { UserError, findRepo, loadSettings, isChromium, ensureAnswering } = await import(new URL('repo.mjs', runtime));
const { ensurePackages, runScript } = await import(new URL('runtime.mjs', runtime));
const { sessionFileFor } = await import(new URL('session.mjs', runtime));

const arg = name => process.argv.find(a => a.startsWith(`--${name}=`))?.slice(name.length + 3);
const flag = name => process.argv.includes(`--${name}`);
const done = (code, message) => { process.stdout.write(message + '\n'); process.exit(code); };

const repo = findRepo(arg('repo')) ?? done(2, 'No .teststudio/teststudio.json here or above. Set it up with the ts-discover skill (it takes the app\'s URL) first.');
const settings = loadSettings(repo);
const { baseUrl } = settings;
const file = sessionFileFor(repo, baseUrl);

if (process.env.TS_SESSION_FILE) process.stdout.write(`Note: TS_SESSION_FILE is set, so scans use ${process.env.TS_SESSION_FILE}, not the sign-in saved here.\n`);

if (flag('status')) {
  if (!existsSync(file)) done(1, `Not signed in to ${baseUrl}.`);
  const hours = Math.round((Date.now() - statSync(file).mtimeMs) / 3_600_000);
  done(0, `Signed in to ${baseUrl}, saved ${hours < 1 ? 'within the hour' : hours < 48 ? `${hours} hours ago` : `${Math.round(hours / 24)} days ago`}. Sessions expire: if a scan reports sign-in redirects, sign in again.`);
}
if (flag('forget')) {
  if (!existsSync(file)) done(0, 'There was no saved sign-in.');
  rmSync(file);
  done(0, `Signed out: the saved sign-in for ${baseUrl} is deleted.`);
}

try { ensurePackages(); await ensureAnswering(baseUrl); }
catch (e) { if (e instanceof UserError) done(e.code, e.message); throw e; }

// Sign-in needs Chrome or Edge: Firefox and WebKit settings sign in with Chrome.
const channel = isChromium(settings.browser) ? settings.browser : 'chrome';

mkdirSync(dirname(file), { recursive: true });
const temp = `${file}.new`;
rmSync(temp, { force: true });
process.stdout.write(`A browser window is open at ${baseUrl}. Sign in, and close the window once the app shows you signed in.\n`);

// ts's own sign-in window (ts-auth.mjs, bundled in the skills' runtime).
const { stdout: output } = await runScript('ts-auth.mjs', [`--url=${baseUrl}`, `--out=${temp}`, `--channel=${channel}`]);

let outcome = null;
try { outcome = JSON.parse(output.trim().split('\n').filter(l => l.startsWith('{')).pop()); } catch { }
if (!outcome?.saved || !existsSync(temp)) { rmSync(temp, { force: true }); done(1, 'No signed-in page was seen. Try again.'); }
// Closed on the identity provider's page (another host): the sign-in didn't finish.
const host = u => { try { return new URL(u).hostname.toLowerCase(); } catch { return 'another site'; } };
if (host(outcome.url) !== host(baseUrl)) {
  rmSync(temp, { force: true });
  done(1, `The window was closed on ${host(outcome.url)}, before the sign-in came back to the app. Try again, and close the window once the app shows you signed in.`);
}
renameSync(temp, file);
done(0, 'Signed in. The session is saved outside the repo, where ts and the ts-scan skill both find it. Run discovery again if pages behind sign-in are missing.');
