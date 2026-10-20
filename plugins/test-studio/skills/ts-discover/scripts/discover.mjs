// The ts-discover skill's entry point: what `ts discover` does (TestStudio.Local/Discover.cs over
// PageDiscoveryService and PageMerge), in Node. Crawls the app with Test Studio's playwright-discover.mjs and merges
// what it finds into .teststudio/pages.json by the server's rules. Read-only: destructive-looking controls are never
// clicked, and data changes only on a loopback base URL when teststudio.json allows them.
//
//   node discover.mjs [--repo=<dir>] [--url=<base URL>]
//
// With no .teststudio/ yet, --url sets one up first (ts init). Progress goes to stderr; stdout gets one JSON line:
// { pages, views, added, missing, complete, brokenLinks, signedIn }. Exit codes as ts: 0 done, 2 usage,
// 3 unreachable or signed out, 4 another job is running, 5 stopped (the pages found so far are kept).
import { existsSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';

const runtime = new URL('../../../runtime/lib/', import.meta.url);
const { FOLDER, UserError, run, findRepo, initRepo, loadSettings, readJson, writeJson, isLoopback, isChromium, routeList, keepsRoute, lockRepo, ensureAnswering, plural } = await import(new URL('repo.mjs', runtime));
const { ensurePackages, runScript } = await import(new URL('runtime.mjs', runtime));
const { checkRepo, resolveSession } = await import(new URL('session.mjs', runtime));
const { startProgress } = await import(new URL('progress.mjs', runtime));

const arg = name => process.argv.find(a => a.startsWith(`--${name}=`))?.slice(name.length + 3);
const b64 = value => Buffer.from(JSON.stringify(value)).toString('base64url');
const pathOf = url => { const u = new URL(url); return u.pathname + u.search; };
const nameOf = p => pathOf(p.url) + (p.view ? ` (${p.view})` : '');

await run(async () => {
  // The repo, set up first when there's none and the user gave the app's URL.
  let repo = findRepo(arg('repo'));
  const url = arg('url');
  if (!repo) {
    if (!url) throw new UserError(2, 'No .teststudio/ here or above. Give the app\'s base URL (--url=http://localhost:5000) to set one up in this folder.');
    repo = resolve(arg('repo') ?? process.cwd());
    for (const line of initRepo(repo, url)) process.stderr.write(line + '\n');
  } else if (url && loadSettings(repo).baseUrl.replace(/\/+$/, '') !== url.replace(/\/+$/, ''))
    process.stderr.write(`teststudio.json already names ${loadSettings(repo).baseUrl}; using that. Change baseUrl there to discover ${url}.\n`);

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

  // Known pages go to the crawl as each route's representative, so rediscovery revisits the same record. Views are
  // left out: loading one by URL shows its page without the view. Clicking finds them again.
  const pagesFile = join(repo, FOLDER, 'pages.json');
  const file = existsSync(pagesFile) ? readJson(pagesFile) : { pages: [] };
  const existing = file.pages ?? [];
  const known = existing.filter(p => !p.view)
    .sort((a, b) => (!!a.missingSince - !!b.missingSince) || String(a.discoveredAt).localeCompare(String(b.discoveredAt))).map(p => p.url);

  const allowDataChanges = settings.allowDataChanges === true && isLoopback(baseUrl);
  const args = [`--url=${baseUrl}`, '--headless=true', '--concurrency=3', '--keep-destructive-guard=true'];
  if (allowDataChanges) args.push('--allow-data-changes=true');
  for (const name of ['include', 'exclude']) { const list = routeList(settings[`${name}Routes`]); if (list.length) args.push(`--${name}=${b64(list)}`); }
  if (settings.startPages.length) args.push(`--start-paths=${b64(settings.startPages)}`);
  if (session) args.push(`--storage-state=${session.file}`);
  // In a file: a long list would overflow the Windows command line.
  const knownFile = known.length ? join(tmpdir(), `ts-known-${randomUUID()}.json`) : null;
  if (knownFile) { writeFileSync(knownFile, JSON.stringify(known)); args.push(`--known-file=${knownFile}`); }

  process.stderr.write(`Discovering ${baseUrl} ${session ? `signed in (${session.from})` : 'signed out'}.\n`);
  progress.note(`crawling ${session ? 'signed in' : 'signed out'}${known.length ? `, ${plural(known.length, 'page')} known from last time` : ''}`);
  let last = 0;
  const result = await runScript('playwright-discover.mjs', args, {
    env: { TEST_STUDIO_BROWSER: settings.browser },
    onProgress: p => {
      if (!p.url) return;
      let path = p.url;
      try { path = pathOf(p.url); } catch { }
      progress.step(`${plural(p.found ?? 0, 'page')} found so far, now on ${path}`);
      if (Date.now() - last < 3000) return;
      last = Date.now();
      process.stderr.write(`Crawling ${path}${p.found ? ` (${plural(p.found, 'page')} so far)` : ''}\n`);
    },
  }).finally(() => knownFile && rmSync(knownFile, { force: true }));
  // A failed crawl (the browser closing mid-way, say) saves nothing.
  if (result.code !== 0) throw new UserError(1, `Discovery failed (exit code ${result.code}). ${result.errors.join('\n')}`.trim());
  const crawl = JSON.parse(result.stdout);

  // An expired session shows as a redirect to the sign-in provider (another host) or a page that looks signed out.
  let landedElsewhere = false;
  try { landedElsewhere = new URL(crawl.landedUrl).hostname.toLowerCase() !== new URL(baseUrl).hostname.toLowerCase(); } catch { }
  if (session && (crawl.looksSignedOut || landedElsewhere))
    throw new UserError(3, 'The saved sign-in has expired: the app shows a sign-in page, so nothing was saved. Sign in again (the ts-auth skill, or ts auth).');

  const now = new Date().toISOString();
  const found = (crawl.pages ?? []).filter(x => { try { new URL(x.url); return true; } catch { return false; } }).map(x => ({
    url: x.url, title: x.title?.trim() ? x.title : x.url, routePattern: x.routePattern ?? null, view: x.view?.trim() ? x.view : null,
    steps: x.steps ? JSON.stringify(x.steps) : null,
    snapshot: JSON.stringify({ snapshot: x.snapshot ?? '', interactives: x.interactives ?? [], links: x.links ?? [], testIds: x.testIds ?? [], headings: x.headings ?? [], forms: x.forms ?? [], consoleErrors: x.consoleErrors ?? [], discoveryError: x.discoveryError ?? null }),
    discoveredAt: now, missingSince: null,
  }));
  const complete = !crawl.stopped;

  // PageMerge: a page found again (by URL, ignoring case) takes the crawl's details and is no longer missing; pages
  // not found again are flagged, never removed, and only after a full crawl that reached at least half of the pages
  // last seen (less is the app being down or signed out, not half its screens gone).
  const byUrl = new Map(existing.map(p => [p.url.toLowerCase(), p]));
  const added = [];
  for (const d of found) {
    const current = byUrl.get(d.url.toLowerCase());
    if (current) Object.assign(current, { title: d.title, routePattern: d.routePattern, snapshot: d.snapshot, view: d.view, steps: d.steps, discoveredAt: now, missingSince: null });
    else added.push(d);
  }
  const reached = new Set(found.map(p => p.url.toLowerCase()));
  const keeps = p => keepsRoute(settings, new URL(p.url).pathname);
  const lastSeen = existing.filter(p => !p.missingSince && keeps(p));
  const missing = [];
  if (complete && lastSeen.filter(p => reached.has(p.url.toLowerCase())).length * 2 >= lastSeen.length)
    for (const p of existing.filter(p => !reached.has(p.url.toLowerCase()) && keeps(p) && !p.missingSince)) { p.missingSince = now; missing.push(p); }

  const all = [...existing, ...added].sort((a, b) => a.url.toLowerCase() < b.url.toLowerCase() ? -1 : a.url.toLowerCase() > b.url.toLowerCase() ? 1 : 0);
  writeJson(pagesFile, { discoveredAt: complete ? now : (file.discoveredAt ?? now), pages: all });

  const current = all.filter(p => !p.missingSince);
  const summary = {
    pages: current.filter(p => !p.view).length, views: current.filter(p => p.view).length,
    added: added.map(nameOf), missing: missing.map(nameOf), complete, brokenLinks: crawl.brokenCount ?? 0, signedIn: !!session,
  };
  const outcome = `${plural(summary.pages, 'page')} and ${plural(summary.views, 'view')}, ${summary.added.length} new, ${summary.missing.length} no longer found`
    + `${summary.brokenLinks ? `, ${plural(summary.brokenLinks, 'broken link')}` : ''}, ${session ? 'signed in' : 'signed out'}`;
  if (complete) progress.done(outcome); else progress.stopped(`pages found so far kept, ${outcome}`);
  process.stdout.write(JSON.stringify(summary) + '\n');
  process.exit(complete ? 0 : 5);
});
