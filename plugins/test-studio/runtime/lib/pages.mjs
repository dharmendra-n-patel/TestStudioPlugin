// Which pages a scan or an audit checks, shared by the ts-scan and ts-audit skills: the discovered ones within the
// route rules or, with `page`, that page and its views, discovered first so its views are current.
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { FOLDER, UserError, readJson, isChromium, keepsRoute } from './repo.mjs';
import { discoverPages } from './discovery.mjs';

const fail = (code, message) => { throw new UserError(code, message); };
const pathOf = url => { const u = new URL(url); return u.pathname + u.search; };

/** pages.json's entries to check, in URL order. Throws a UserError (2) when there are none. */
export async function pagesToCheck({ repo, settings, session, progress, page }) {
  const { baseUrl, browser } = settings;
  const wanted = page && (page.startsWith('/') ? page : '/' + page);
  if (page) {
    if (!keepsRoute(settings, new URL(wanted, baseUrl).pathname)) fail(2, `${wanted} is left out by includeRoutes or excludeRoutes in teststudio.json.`);
    if (!isChromium(browser)) process.stderr.write(`Discovery needs Chrome, Edge or Chromium, so ${wanted}'s views aren't looked for in ${browser}.\n`);
    else {
      try {
        const { outcome } = await discoverPages({ repo, settings, session, progress, page: wanted });
        progress.note(`discovered ${outcome}`);
      } catch (e) {
        // The page didn't load by its URL: what pages.json already has, or the URL alone, is scanned instead.
        if (!(e instanceof UserError) || e.code !== 1) throw e;
        process.stderr.write(`${e.message}\nScanning ${wanted} without discovering it first.\n`);
      }
    }
  }

  // The pages: still found, within the route rules; with `page`, that page and its views.
  const pagesFile = join(repo, FOLDER, 'pages.json');
  if (!page && !existsSync(pagesFile)) fail(2, 'No pages discovered yet. Run discovery first (the ts-discover skill).');
  let pages = (existsSync(pagesFile) ? readJson(pagesFile).pages ?? [] : []).filter(p => !p.missingSince && keepsRoute(settings, new URL(p.url).pathname))
    .sort((a, b) => a.url.toLowerCase().localeCompare(b.url.toLowerCase()));
  if (page) {
    pages = pages.filter(p => pathOf(p.url).toLowerCase() === wanted.toLowerCase()
      || (p.view && new URL(p.url).pathname.replace(/\/$/, '').toLowerCase() === wanted.replace(/\/$/, '').toLowerCase()));
    // Not discovered: opened by its URL alone, without the views discovery would have found.
    if (!pages.length) pages = [{ url: new URL(wanted, baseUrl).toString(), title: null }];
  }
  if (!pages.length) fail(2, 'There are no pages to scan. Run discovery, and check the route rules in teststudio.json.');
  return pages;
}

/**
 * The pages a scan names in its results ("/path", "/path › view"), from pages.json, for a rescan of the master list's
 * pending issues. A page pages.json doesn't have is opened by its URL; a view it doesn't have can't be reached, and is
 * returned in `missing`. Pages the route rules leave out are dropped.
 */
export function pagesNamed({ repo, settings, names }) {
  const pagesFile = join(repo, FOLDER, 'pages.json');
  const all = (existsSync(pagesFile) ? readJson(pagesFile).pages ?? [] : []).filter(p => !p.missingSince);
  const nameOf = p => pathOf(p.url) + (p.view ? ` › ${p.view}` : '');
  const pages = [], missing = [];
  for (const name of names) {
    const found = all.find(p => nameOf(p).toLowerCase() === name.toLowerCase())
      ?? (name.includes(' › ') ? null : { url: new URL(name, settings.baseUrl).toString(), title: null });
    if (!found) missing.push(name);
    else if (keepsRoute(settings, new URL(found.url).pathname) && !pages.includes(found)) pages.push(found);
  }
  return { pages: pages.sort((a, b) => a.url.toLowerCase().localeCompare(b.url.toLowerCase())), missing };
}

/** The pages as a11y-scan.mjs's input takes them. */
export const scanTargets = pages => pages.map(p => ({ path: pathOf(p.url), title: p.title, view: p.view ?? null, steps: p.steps ? JSON.parse(p.steps) : null }));
