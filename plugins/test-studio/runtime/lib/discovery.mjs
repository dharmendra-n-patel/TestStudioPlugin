// Discovery, shared by the ts-discover skill and the ts-scan skill's --page. Crawls the app with
// playwright-discover.mjs and merges what it finds into .teststudio/pages.json. The caller holds the repo's lock and
// progress log, and ends the log itself.
import { existsSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { FOLDER, UserError, readJson, writeJson, isLoopback, routeList, keepsRoute, plural } from './repo.mjs';
import { runScript } from './runtime.mjs';

const b64 = value => Buffer.from(JSON.stringify(value)).toString('base64url');
const pathOf = url => { const u = new URL(url); return u.pathname + u.search; };
const nameOf = p => pathOf(p.url) + (p.view ? ` (${p.view})` : '');
const trimSlash = p => (p.length > 1 ? p.replace(/\/+$/, '') : p).toLowerCase();

/**
 * Discovers the app, or with `page` (a path) only that page and its views, into pages.json. Returns
 * { summary, complete, outcome }: summary is { pages, views, added, missing, complete, brokenLinks, signedIn }.
 */
export async function discoverPages({ repo, settings, session, progress, page = null }) {
  const baseUrl = settings.baseUrl;
  // One page: started from it, and kept to its path, so other pages' links are only clicked there (a placeholder link
  // can show a view of it) and nothing past them is crawled.
  const pagePath = page && new URL(page, baseUrl).pathname;
  const onPage = p => trimSlash(new URL(p.url).pathname) === trimSlash(pagePath);

  // Known pages go to the crawl as each route's representative, so rediscovery revisits the same record. Views are
  // left out: loading one by URL shows its page without the view. Clicking finds them again.
  const pagesFile = join(repo, FOLDER, 'pages.json');
  const file = existsSync(pagesFile) ? readJson(pagesFile) : { pages: [] };
  const existing = file.pages ?? [];
  const known = page ? [] : existing.filter(p => !p.view)
    .sort((a, b) => (!!a.missingSince - !!b.missingSince) || String(a.discoveredAt).localeCompare(String(b.discoveredAt))).map(p => p.url);

  const allowDataChanges = settings.allowDataChanges === true && isLoopback(baseUrl);
  const args = [`--url=${page ? new URL(page, baseUrl).toString() : baseUrl}`, '--headless=true', '--concurrency=3', '--keep-destructive-guard=true'];
  if (allowDataChanges) args.push('--allow-data-changes=true');
  const rules = { include: page ? [pagePath] : routeList(settings.includeRoutes), exclude: routeList(settings.excludeRoutes) };
  for (const name of ['include', 'exclude']) if (rules[name].length) args.push(`--${name}=${b64(rules[name])}`);
  if (!page && settings.startPages.length) args.push(`--start-paths=${b64(settings.startPages)}`);
  if (session) args.push(`--storage-state=${session.file}`);
  // In a file: a long list would overflow the Windows command line.
  const knownFile = known.length ? join(tmpdir(), `ts-known-${randomUUID()}.json`) : null;
  if (knownFile) { writeFileSync(knownFile, JSON.stringify(known)); args.push(`--known-file=${knownFile}`); }

  const what = page ? `${pagePath} and its views` : baseUrl;
  process.stderr.write(`Discovering ${what} ${session ? `signed in (${session.from})` : 'signed out'}.\n`);
  progress.note(`${page ? `discovering ${what}` : 'crawling'}, ${session ? 'signed in' : 'signed out'}${known.length ? `, ${plural(known.length, 'page')} known from last time` : ''}`);
  let last = 0;
  const result = await runScript('playwright-discover.mjs', args, {
    env: { TEST_STUDIO_BROWSER: settings.browser },
    onProgress: p => {
      if (!p.url) return;
      let path = p.url;
      try { path = pathOf(p.url); } catch { }
      progress.step(`${plural(p.found ?? 0, page ? 'page or view' : 'page')} found so far, now on ${path}`);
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
    throw new UserError(3, 'The saved sign-in has expired: the app shows a sign-in page, so nothing was saved. Sign in again (the ts-auth skill).');

  const now = new Date().toISOString();
  const found = (crawl.pages ?? []).filter(x => { try { new URL(x.url); return true; } catch { return false; } }).map(x => ({
    url: x.url, title: x.title?.trim() ? x.title : x.url, routePattern: x.routePattern ?? null, view: x.view?.trim() ? x.view : null,
    steps: x.steps ? JSON.stringify(x.steps) : null,
    snapshot: JSON.stringify({ snapshot: x.snapshot ?? '', interactives: x.interactives ?? [], links: x.links ?? [], testIds: x.testIds ?? [], headings: x.headings ?? [], forms: x.forms ?? [], consoleErrors: x.consoleErrors ?? [], discoveryError: x.discoveryError ?? null }),
    discoveredAt: now, missingSince: null,
  }));
  const complete = !crawl.stopped;

  // Merging: a page found again (by URL, ignoring case) takes the crawl's details and is no longer missing; pages
  // not found again are flagged, never removed, and only after a full crawl that reached at least half of the pages
  // last seen (less is the app being down or signed out, not half its screens gone). Views don't count towards the
  // half: a page reached whose views aren't found again has lost them (a sorted table discovery now leaves to the
  // page). One page's discovery judges only that page and its views.
  const byUrl = new Map(existing.map(p => [p.url.toLowerCase(), p]));
  const added = [];
  for (const d of found) {
    const current = byUrl.get(d.url.toLowerCase());
    if (current) Object.assign(current, { title: d.title, routePattern: d.routePattern, snapshot: d.snapshot, view: d.view, steps: d.steps, discoveredAt: now, missingSince: null });
    else added.push(d);
  }
  const reached = new Set(found.map(p => p.url.toLowerCase()));
  const keeps = p => keepsRoute(settings, new URL(p.url).pathname) && (!page || onPage(p));
  const lastSeen = existing.filter(p => !p.missingSince && !p.view && keeps(p));
  const missing = [];
  if (complete && lastSeen.filter(p => reached.has(p.url.toLowerCase())).length * 2 >= lastSeen.length)
    for (const p of existing.filter(p => !reached.has(p.url.toLowerCase()) && keeps(p) && !p.missingSince)) { p.missingSince = now; missing.push(p); }

  const all = [...existing, ...added].sort((a, b) => a.url.toLowerCase() < b.url.toLowerCase() ? -1 : a.url.toLowerCase() > b.url.toLowerCase() ? 1 : 0);
  writeJson(pagesFile, { discoveredAt: complete && !page ? now : (file.discoveredAt ?? now), pages: all });

  const current = all.filter(p => !p.missingSince && (!page || onPage(p)));
  const summary = {
    pages: current.filter(p => !p.view).length, views: current.filter(p => p.view).length,
    added: added.map(nameOf), missing: missing.map(nameOf), complete, brokenLinks: crawl.brokenCount ?? 0, signedIn: !!session,
    lookalikesSkipped: crawl.lookalikesSkipped ?? 0,
  };
  const outcome = `${plural(summary.pages, 'page')} and ${plural(summary.views, 'view')}, ${summary.added.length} new, ${summary.missing.length} no longer found`
    + `${summary.lookalikesSkipped ? `, ${summary.lookalikesSkipped} look-alike list ${summary.lookalikesSkipped === 1 ? 'item' : 'items'} skipped` : ''}`
    + `${summary.brokenLinks ? `, ${plural(summary.brokenLinks, 'broken link')}` : ''}, ${session ? 'signed in' : 'signed out'}`;
  return { summary, complete, outcome };
}
