// The ts-discover skill's entry point. Crawls the app with playwright-discover.mjs and merges what it finds into
// .teststudio/pages.json (runtime/lib/discovery.mjs). Read-only: destructive-looking controls are never clicked, and
// data changes only on a loopback base URL when teststudio.json allows them.
//
//   node discover.mjs [--repo=<dir>] [--url=<base URL>] [--browser=chrome|msedge]
//
// With no .teststudio/ yet, --url sets one up first, with --browser as the app's browser (Chrome by default). Progress
// goes to stderr; stdout gets one JSON line: { pages, views, added, missing, complete, brokenLinks, signedIn }. Exit
// codes: 0 done, 2 usage, 3 unreachable or signed out, 4 another job is running, 5 stopped (the pages found so far are
// kept).
import { resolve } from 'node:path';

const runtime = new URL('../../../runtime/lib/', import.meta.url);
const { UserError, run, findRepo, initRepo, loadSettings, isChromium, lockRepo, ensureAnswering } = await import(new URL('repo.mjs', runtime));
const { ensurePackages } = await import(new URL('runtime.mjs', runtime));
const { discoverPages } = await import(new URL('discovery.mjs', runtime));
const { checkRepo, resolveSession } = await import(new URL('session.mjs', runtime));
const { startProgress } = await import(new URL('progress.mjs', runtime));

const arg = name => process.argv.find(a => a.startsWith(`--${name}=`))?.slice(name.length + 3);

await run(async () => {
  // The repo, set up first when there's none and the user gave the app's URL.
  let repo = findRepo(arg('repo'));
  const url = arg('url'), browser = arg('browser')?.toLowerCase();
  if (browser && !['chrome', 'msedge'].includes(browser)) throw new UserError(2, `--browser takes chrome or msedge, not ${arg('browser')}: discovery and sign-in run in Chrome or Edge.`);
  if (!repo) {
    if (!url) throw new UserError(2, 'No .teststudio/ here or above. Give the app\'s base URL (--url=http://localhost:5000) to set one up in this folder.');
    repo = resolve(arg('repo') ?? process.cwd());
    for (const line of initRepo(repo, url, browser)) process.stderr.write(line + '\n');
  } else {
    if (url && loadSettings(repo).baseUrl.replace(/\/+$/, '') !== url.replace(/\/+$/, ''))
      process.stderr.write(`teststudio.json already names ${loadSettings(repo).baseUrl}; using that. Change baseUrl there to discover ${url}.\n`);
    if (browser && loadSettings(repo).browser !== browser)
      process.stderr.write(`teststudio.json already names ${loadSettings(repo).browser}; using that. Change browser there to use ${browser}.\n`);
  }

  const settings = loadSettings(repo);
  const baseUrl = settings.baseUrl;
  // Locked first: the progress log is one per repo, and a running job's must not be replaced.
  lockRepo(repo);
  const progress = startProgress(repo, `discovery of ${baseUrl}`);
  if (!isChromium(settings.browser)) throw new UserError(2, `Discovery runs in Chrome, Edge or Chromium, not ${settings.browser}. Set "browser" in teststudio.json to chrome or msedge.`);
  ensurePackages();
  checkRepo(repo);
  const session = resolveSession(repo, baseUrl);
  await ensureAnswering(baseUrl);

  const { summary, complete, outcome } = await discoverPages({ repo, settings, session, progress });
  if (complete) progress.done(outcome); else progress.stopped(`pages found so far kept, ${outcome}`);
  process.stdout.write(JSON.stringify(summary) + '\n');
  process.exit(complete ? 0 : 5);
});
