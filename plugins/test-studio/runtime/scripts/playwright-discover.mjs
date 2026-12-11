#!/usr/bin/env node
// Page discovery: crawls an application's same-origin pages with Playwright and writes their observations as JSON.
// Playwright is driven directly, not through Playwright MCP, which waits on every call for network activity that apps
// which poll never finish. The snapshot is Playwright's AI-mode aria snapshot ([ref=…] markers included).
import { chromium } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { settlePage, trackRequests } from './settle.mjs';
import { layoutOf } from './layout.mjs';
import { attrSelector, describeStep, destructiveName, looksDestructive, mayChangeData, replaySteps, runMarker } from './click-steps.mjs';
import { INIT_SCRIPT, appFrames, inFrames } from './a11y-checks.mjs';

function arg(name, fallback = undefined) {
  const prefix = `--${name}=`;
  const hit = process.argv.find(x => x.startsWith(prefix));
  return hit ? hit.slice(prefix.length) : fallback;
}

const startUrl = arg('url');
const headless = arg('headless', 'true') !== 'false';
const storageState = arg('storage-state');
// Observe only --url, without following its links or clicking anything.
const singlePage = arg('single-page', 'false') === 'true';
// With --single-page, clicks to replay after loading --url (base64url JSON, as in StepsJson): a view's fresh snapshot.
const singleClicks = (() => { const raw = arg('clicks'); if (!singlePage || !raw) return []; try { return JSON.parse(Buffer.from(raw, 'base64url').toString('utf8')); } catch { return []; } })();
// Pages crawled at once, each in its own tab of one signed-in browser context.
const concurrency = singlePage ? 1 : Math.min(8, Math.max(1, Number.parseInt(arg('concurrency', '3'), 10) || 3));
// Route rules from teststudio.json, as base64url JSON arrays of path patterns.
const routeRules = name => { const raw = arg(name); if (!raw) return []; try { return JSON.parse(Buffer.from(raw, 'base64url').toString('utf8')); } catch { return []; } };
const includeRoutes = routeRules('include');
const excludeRoutes = routeRules('exclude');
// The app allows data changes: discovery may send one message in a chat box (a text field with its own button and no
// form) to see what the app shows once a conversation exists, and deletes what it sent when the crawl ends.
const allowDataChanges = arg('allow-data-changes', 'false') === 'true';
const sentMessage = '{{run}} Hello';
// The ts-discover skill always passes this: even with data changes allowed, nothing named like a destructive action is
// clicked. Here that's the one click data changes allow: a chat box's send control.
const keepDestructiveGuard = arg('keep-destructive-guard', 'false') === 'true';

if (!startUrl) {
  console.error('Missing --url=<application-url>');
  process.exit(2);
}

const base = new URL(startUrl);
// Browser errors carry terminal color codes; strip them so the stored error is plain text.
const plainError = text => String(text).replace(/\u001b\[[0-9;]*m/g, '').split('\n')[0].trim();

// Links that led to pages that didn't load (an HTTP error, a network failure): not pages of the app, so they aren't
// returned as pages, only counted (with a few examples) so the run can say how many were skipped.
const broken = [];
let brokenCount = 0;
// The start page failing means the app is down or unreachable, not a broken link: the crawl fails rather than
// finishing with nothing (in a full crawl; a single-page snapshot just returns no page).
let startError = null;

function normalizeUrl(input) {
  try {
    const u = new URL(input, base);
    u.hash = '';
    if (u.origin !== base.origin) return null;
    if (!['http:', 'https:'].includes(u.protocol)) return null;
    return u.toString();
  } catch {
    return null;
  }
}

function isSafeCrawlUrl(url) {
  try {
    const u = new URL(url);
    const path = u.pathname.toLowerCase();
    const blocked = [
      '/logout', '/log-out', '/signout', '/sign-out', '/delete', '/remove',
      '/unsubscribe', '/deactivate', '/destroy', '/revoke', '/terminate'
    ];
    return !blocked.some(token => path.includes(token));
  } catch {
    return false;
  }
}

// Whole-path, case-insensitive glob match where * matches any characters (/ included); a trailing slash is ignored.
// Keep in step with ApplicationTarget.RouteMatches/KeepsRoute, which the app uses to mark pages outside the rules.
const trimSlash = p => p.length > 1 ? p.replace(/\/+$/, '') : p;
const routeMatches = (pattern, path) =>
  new RegExp('^' + trimSlash(pattern).replace(/[.+?^${}()|[\]\\]/g, '\\$&').replaceAll('*', '.*') + '$', 'i').test(trimSlash(path));
const excluded = url => excludeRoutes.some(p => routeMatches(p, new URL(url).pathname));
// Excluded pages are never visited. With include rules only included pages are crawled; the start URL, when outside them,
// is read just for its links (accept, addLink).
const kept = url => !excluded(url) && (includeRoutes.length === 0 || includeRoutes.some(p => routeMatches(p, new URL(url).pathname)));

// A path segment that is a record id by its shape: digits, GUIDs, long hex, dates, or text with a run of 4+ digits
// (order-104233). Text ids such as /products/blue-shirt are found from sibling links instead (learnIdSegments).
function isIdSegment(p) {
  return /^\d+$/.test(p)
    || /^[0-9a-f]{8}-[0-9a-f-]{27,}$/i.test(p)
    || /^[0-9a-f]{16,}$/i.test(p)
    || /^\d{4}-\d{2}-\d{2}/.test(p)
    || /\d{4,}/.test(p);
}

// Path prefixes whose next segment is a learned id, e.g. "products/*": the segment after /products, whatever follows it.
const learnedIdTemplates = new Set();
// Segments that name a screen, not a record, even among record links: /products/new is the create page.
const actionWords = new Set(['new', 'create', 'add', 'edit', 'update', 'delete', 'search', 'list', 'index', 'all', 'details', 'import', 'export', 'settings']);

// One page's links that differ in a single path segment are records of one route when they come from a table or grid
// (3+) or are numerous anywhere (10+): /products/blue-shirt, /products/red-hat, … The first segment is never treated
// so, which keeps a top menu (/projects, /settings, …) apart, as are small menus outside tables.
function learnIdSegments(links) {
  const groups = new Map();
  for (const link of links) {
    const segments = new URL(link.href).pathname.split('/').filter(Boolean).map(s => isIdSegment(s) ? ':id' : s);
    for (let i = 1; i < segments.length; i++) {
      if (segments[i] === ':id') continue;
      if (actionWords.has(segments[i].toLowerCase())) continue;
      const key = segments.slice(0, i).join('/') + '/*';
      const group = groups.get(key) ?? { values: new Set(), inTable: new Set() };
      group.values.add(segments[i]);
      if (link.inTable) group.inTable.add(segments[i]);
      groups.set(key, group);
    }
  }
  for (const [key, group] of groups)
    if (group.inTable.size >= 3 || group.values.size >= 10) learnedIdTemplates.add(key);
}

function routePattern(url) {
  const parts = new URL(url).pathname.split('/').filter(Boolean).map(p => isIdSegment(p) ? ':id' : p);
  for (let i = 1; i < parts.length; i++)
    if (parts[i] !== ':id' && !actionWords.has(parts[i].toLowerCase()) && learnedIdTemplates.has(parts.slice(0, i).join('/') + '/*')) parts[i] = ':id';
  return '/' + parts.join('/');
}

function classifyInteractive(role) {
  return ['button','link','textbox','searchbox','checkbox','radio','combobox','spinbutton','slider','switch','tab','menuitem'].includes(role);
}

function interactivesFromSnapshot(snapshot) {
  const items = [];
  for (const line of snapshot.split('\n')) {
    const match = line.match(/^\s*-\s+([a-zA-Z][\w-]*)\s+(?:"([^"]*)")?.*?\[ref=[^\]]+\]/);
    if (!match) continue;
    const role = match[1].toLowerCase();
    if (!classifyInteractive(role)) continue;
    items.push({ role, name: match[2] ?? '' });
  }
  const seen = new Set();
  return items.filter(x => {
    const key = `${x.role}|${x.name}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  }).slice(0, 80);
}

const queue = excluded(startUrl) ? [] : [new URL(startUrl).toString()];
// Pages nothing links to (--start-paths, base64url JSON array of paths, from the developer tool's settings): crawled
// from the start too, as long as the route rules keep them.
for (const path of singlePage ? [] : routeRules('start-paths')) {
  const url = normalizeUrl(new URL(path, startUrl).toString());
  if (url && isSafeCrawlUrl(url) && kept(url) && !queue.includes(url)) queue.push(url);
}
const queued = new Set(queue);
// One page per route: /projectdetail/<id> is crawled for its first id only, and ?page=2 or ?sort= variants of a path
// not at all, so a data-driven app ends once every distinct screen is seen rather than after every record.
const queuedRoutes = new Set(queue.map(routePattern));
// Pages from earlier discoveries (--known-file, a JSON array of URLs, most preferred first): the first per route is
// that route's representative, so rediscovery revisits it rather than whichever record it meets first.
// Patterns are taken when needed, as text-id routes are learned during the crawl.
let knownUrls = [];
try {
  const knownFile = arg('known-file');
  knownUrls = (knownFile ? JSON.parse(readFileSync(knownFile, 'utf8')) : []).map(normalizeUrl).filter(u => u && isSafeCrawlUrl(u));
} catch { }
// Known URL queued for a route → the link that was found for it, crawled instead if the known one fails to load.
const fallback = new Map();
const visited = new Set();
const pages = [];
// Where the first page ended up, and whether it looks signed out (a sign-in control and no sign-out control), so Test
// Studio can tell a reused sign-in session had expired: some apps redirect to sign-in, others show a public page.
let landedUrl = null;
let looksSignedOut = false;
const signInName = /^(sign ?in|log ?in|login)$/i, signOutName = /^(sign ?out|log ?out|logout)$/i;

// Clicking through: many apps navigate in click handlers, with an href that is a placeholder (resolving to a page that
// doesn't exist) or no link at all (a table row, a card, a tab). Discovery clicks those on each page, from a fresh load,
// and keeps what a click reached: another page (the URL changed) or a view of this one (same URL, different content,
// such as a section picked from an in-page menu). A popup toggle (aria-haspopup or aria-expanded: a dropdown, a menu
// button) is clicked to reach what it shows, and a click that opens a dialog keeps the dialog as a view, so forms in
// dialogs are found. It never clicks anything that could change data or end the session, nor pages through a table;
// confirm() dialogs are dismissed.
const MAX_CLICK_DEPTH = 10, MAX_LINK_RETRIES = 400, MAX_RETRIES_PER_LINK = 5;
// Paging through a table changes what's shown without being another screen: never a view, and its links aren't broken.
const pagerName = /^(\d+|[«»‹›<>]+|(go to )?(the )?(next|previous|prev|first|last)( page)?|page \d+)$/i;
// Nor anything showing this run's marker: what discovery sent itself (a conversation named by its message), which is
// deleted at the end.
const clickSafe = name => !mayChangeData(name) && !/\b(log ?out|sign ?out|log ?off|sign ?off|cancel)\b/i.test(name) && !name.includes(runMarker);
const clickQueue = [];
const clickKeys = new Set();
let linkRetries = 0;
const retriesPerLink = new Map();
const pagerLinks = new Set();
// Placeholder links: each link URL that failed to load → the pages it was found on, with the click that follows it there.
const linkSources = new Map();
const failedLinks = new Map();
const resolvedLinks = new Set();
// How each page found by a link can be reached by clicking, for a scan that can't open it directly (some apps only show
// a page reached from another one): the start page and the clicks from there.
const foundVia = new Map();
const seenViews = new Set();
// Views reached by a repeated control (a list's rows, a row's button, a menu toggle or what a toggle shows; not a tab,
// a section link or a button of a short navigation, whose views are each a section of the page and kept by name) laid out like ones it already led to (the second, third...
// conversation of a list, the dialog for another row): at most MAX_SAME_LAYOUT of each layout are kept, as many as the scan checks, and what the rest show
// isn't clicked. The same kind of control there (the other rows) isn't clicked either once one leads to such a view, or
// once two in a row lead to nothing new: no change (the row already open), or the layout the page already had (a
// page that opens on one conversation, showing another). One that leads to a view kept starts the count again, so the
// selected tab of a tab strip, which changes nothing, doesn't stop the others.
const MAX_SAME_LAYOUT = 2, MAX_KIND_MISSES = 2;
const viewLayouts = new Map();
const fullKinds = new Set();
const kindMisses = new Map();
let sameLayoutViews = 0;
// Per page, whatever was clicked first: a chat list's conversations under each month's toggle are one kind of row.
const kindOf = job => job.step.kind ? `${job.url}|${frameKey(job.step)}${job.step.kind}` : null;
const missed = (job, now = false) => {
  const kind = kindOf(job);
  if (!kind) return;
  const n = (kindMisses.get(kind) ?? 0) + 1;
  kindMisses.set(kind, n);
  if (now || n >= MAX_KIND_MISSES) fullKinds.add(kind);
};
// Pages where a step typed a message (with --allow-data-changes), cleaned up once the crawl ends.
const sentFrom = new Set();
const pathOf = url => new URL(url).pathname.replace(/\/+$/, '').toLowerCase();
// Stopping (Ctrl+C, which runScript passes on): a "stop" line on stdin ends the crawl after the pages in progress, and
// the pages found so far are written as usual (with "stopped": true, so the caller knows the crawl didn't cover the
// whole app).
let stopRequested = false;
process.stdin.setEncoding('utf8');
process.stdin.on('data', text => { if (text.includes('stop')) stopRequested = true; });
process.stdin.on('error', () => { });

// TEST_STUDIO_BROWSER picks the browser: the container image sets "chromium" (its bundled build); unset, the
// installed Google Chrome is used.
const browserName = process.env.TEST_STUDIO_BROWSER;
const browser = await chromium.launch({ headless, ...(browserName === 'chromium' ? {} : { channel: browserName || 'chrome' }) });
// A browser that dies mid-crawl must fail the whole crawl: carrying on would record every remaining page as one that
// couldn't load, and saving that would replace those pages' scenarios with nothing.
let browserLost = false;
browser.on('disconnected', () => { browserLost = true; });

// Loads a page in the given tab, then replays any clicks that lead on from it. Throws for a page that can't be read; the
// caller records it as failed.
async function openPage(page, consoleErrors, pending, url, clicks = []) {
  consoleErrors.length = 0;
  const response = await page.goto(url, { waitUntil: 'load', timeout: 30000 });
  if (response && response.status() >= 400) throw new Error(`HTTP ${response.status()} at ${url}`);
  // Client-rendered apps are still empty when navigation returns; wait for the page to render (settle.mjs).
  await settlePage(page, pending);
  // Typing in a step sends a message: remember where, so what was sent is deleted at the end.
  if (clicks.some(c => c.fill != null)) sentFrom.add(url);
  const error = clicks.length ? await replaySteps(page, clicks, () => settlePage(page, pending)) : null;
  if (error) throw new Error(error);
  await throwIfNotFound(page, url);
}

// Many apps (Blazor's router among them) answer an unknown address with 200 and a "Not found" page. That's a page that
// didn't load, so a link to it is clicked where it was found, in case a click handler overrides its href.
const notFoundText = /^\s*(error )?404\b|^\s*((page|resource|content) )?not found\b|\b(page|content|resource)( you('re| are) looking for| you requested)? (could not|cannot|can't|does not|doesn't|was not|wasn't) (be found|exist|found)|nothing at this address/i;
async function throwIfNotFound(page, url) {
  const texts = await page.evaluate(() => [document.title, ...Array.from(document.querySelectorAll('h1, [role=alert]'))
    .filter(e => e.checkVisibility()).map(e => (e.textContent || '').trim())]).catch(() => []);
  if (texts.some(t => notFoundText.test(t))) throw new Error(`page not found at ${url}`);
}

async function readPage(page, consoleErrors, pending, url) {
  await openPage(page, consoleErrors, pending, url, singlePage ? singleClicks : []);
  return observe(page, consoleErrors);
}

// Click steps on what's in an app's iframe (a chat widget's) say which iframe (click-steps.mjs); keys tell them apart.
const inFrame = (step, f) => f.chain.length ? { ...step, frame: f.chain } : step;
const frameKey = step => step.frame ? step.frame.join(' | ') + ' | ' : '';
// What's on screen now, so a view reached by clicking reads as its own state; header, navigation and footer are left
// out, since they're the same in every view. The app's iframes are read whole.
const contentPrint = async page => {
  const own = await page.locator('main').first().ariaSnapshot({ timeout: 5000 })
    .catch(() => page.locator('body').ariaSnapshot({ timeout: 5000 })).catch(() => '');
  const frames = (await appFrames(page).catch(() => [])).slice(1);
  const inner = await Promise.all(frames.map(f => f.frame.locator('body').ariaSnapshot({ timeout: 5000 }).catch(() => '')));
  return [own, ...inner].join('\n');
};
const dialogOpen = page => inFrames(page, () => Array.from(document.querySelectorAll('[role=dialog], [role=alertdialog], dialog[open]')).some(e => e.checkVisibility()))
  .then(per => per.some(f => f.value)).catch(() => false);
// The open dialog's accessible name: its label, what labels it, or its first heading. The innermost (an iframe's) first.
const dialogName = page => inFrames(page, () => {
  const d = Array.from(document.querySelectorAll('[role=dialog], [role=alertdialog], dialog[open]')).find(e => e.checkVisibility());
  if (!d) return '';
  const byId = (d.getAttribute('aria-labelledby') || '').split(/\s+/).map(id => document.getElementById(id)?.textContent || '').join(' ');
  return (d.getAttribute('aria-label') || byId || d.querySelector('h1, h2, h3, h4, legend')?.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 60);
}).then(per => per.map(f => f.value).filter(Boolean).pop() ?? '').catch(() => '');
// What can be clicked on screen now, page-wide: links by their href and the rest by tag or role and text. Compared before
// and after a toggle's click, the difference is what the toggle showed (a menu's items). A listbox's options are values
// to pick (a picker's records), not views, so they're left out.
const clickables = page => inFrames(page, () => {
  const norm = s => (s || '').replace(/\s+/g, ' ').trim();
  const sig = x => x ? x.tagName.toLowerCase() + [...x.classList].sort().map(c => '.' + c).join('') : '';
  const out = [];
  for (const e of document.querySelectorAll('a[href], button, [role=button], [role=menuitem], [role=menuitemradio], [role=menuitemcheckbox]')) {
    if (!e.checkVisibility() || e.closest('[aria-hidden="true"], [inert], [role=listbox], [role=option]') || e.hasAttribute('disabled')) continue;
    const text = norm((e.innerText || '').split('\n').find(l => l.trim()) || e.getAttribute('aria-label')).slice(0, 60);
    const label = norm(e.getAttribute('aria-label')) || text;
    if (e.matches('a[href]')) {
      const raw = e.getAttribute('href');
      const links = Array.from(document.querySelectorAll('a[href]'));
      out.push({ key: 'a|' + raw + '|' + label, link: { href: e.href, raw, nth: links.filter(x => x.getAttribute('href') === raw).indexOf(e), blank: e.target === '_blank', text: label,
        textNth: label ? links.filter(x => norm(x.textContent).toLowerCase().includes(label.toLowerCase())).indexOf(e) : -1 } });
      continue;
    }
    if (!text) continue;
    const css = e.tagName === 'BUTTON' ? 'button' : `[role="${e.getAttribute('role')}"]`;
    const nth = Array.from(document.querySelectorAll(css)).filter(x => norm(x.textContent).toLowerCase().includes(text.toLowerCase())).indexOf(e);
    if (nth >= 0) out.push({ key: css + '|' + text + '|' + nth, step: { css, text, nth, label, kind: sig(e.parentElement) + '>' + sig(e) }, toggle: e.matches('[aria-haspopup]:not([aria-haspopup=false]), [aria-expanded]') });
  }
  return out;
}).then(per => per.flatMap(f => f.value.map(c => ({ ...c, key: f.prefix + c.key,
  ...(c.step ? { step: inFrame(c.step, f) } : { link: { ...c.link, ...(f.chain.length ? { frame: f.chain } : {}) } }) })))).catch(() => []);

// What the page shows, and what in it can be clicked or filled in; the app's iframes' (a chat widget's) too, with the
// iframes leading to each (inFrame). The snapshot (AI mode) already holds what's in iframes.
async function observe(page, consoleErrors) {
  const snapshot = await page.ariaSnapshot({ mode: 'ai' });
  const [own, ...frames] = await inFrames(page, () => {
    // Inside a table pager. Only an element holding no table counts: a grid's wrapper is often named for its pager too.
    const inPager = e => {
      for (let x = e.parentElement; x; x = x.parentElement)
        if (x.matches('[class*="pagination" i], [class*="pager" i], [class*="paging" i], [class*="paginator" i], [aria-label*="pagination" i]')
          && !x.querySelector('table, [role=grid], [role=table], [role=treegrid]')) return true;
      return false;
    };
    return {
    url: location.href,
    title: document.title || location.pathname || '/',
    // With each link, how to click it again: its href exactly as written and its place among links written the same, and
    // its place among links showing its text (for an href that changes from one render to the next).
    links: Array.from(document.querySelectorAll('a[href]'))
      .map((a, _, all) => {
        const raw = a.getAttribute('href');
        const label = (a.textContent || a.getAttribute('aria-label') || '').replace(/\s+/g, ' ').trim().slice(0, 60).toLowerCase();
        return { href: a.href, raw, nth: all.filter(x => x.getAttribute('href') === raw).indexOf(a), blank: a.target === '_blank',
          textNth: label ? all.filter(x => (x.textContent || '').replace(/\s+/g, ' ').toLowerCase().includes(label)).indexOf(a) : -1,
          pager: inPager(a), visible: a.checkVisibility(),
          chrome: !!a.closest('header, footer, [role=banner], [role=contentinfo]') && !a.closest('main, [role=main]'),
          text: (a.textContent || a.getAttribute('aria-label') || '').trim(), inTable: !!a.closest('table, [role=grid], [role=table], [role=treegrid]') };
      })
      .filter(x => x.href)
      .slice(0, 250),
    // Things a click handler made clickable, in the page's main content: tabs, a row or card with a pointer cursor that
    // isn't a control, and row buttons that open a record. The first of each table or list stands for the rest.
    targets: (() => {
      const root = document.querySelector('main, [role=main]') || document.body;
      const norm = s => (s || '').replace(/\s+/g, ' ').trim();
      const visible = e => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(e).visibility !== 'hidden'; };
      const controls = 'a[href], button, input, select, textarea, label, summary, [role=button], [role=link], [role=checkbox], [role=switch], [role=menuitem], [role=tab], [contenteditable]';
      const out = [], groups = new Set();
      // What kind of thing it is, shared by the same control in every row of a list: its parent's and its own tag and classes.
      const sig = x => x ? x.tagName.toLowerCase() + [...x.classList].sort().map(c => '.' + c).join('') : '';
      const MAX_SECTIONS = 10;
      const shortNav = e => { const nav = e.closest('nav, [role=navigation]'); return !!nav && nav.querySelectorAll('button').length <= MAX_SECTIONS; };
      const add = (e, css, group) => {
        if (!visible(e) || e.closest('[aria-hidden="true"], [inert], [aria-haspopup], [aria-expanded], [role=listbox], [role=option]') || e.hasAttribute('disabled')) return;
        if (inPager(e)) return;
        if (group && groups.has(group)) return;
        const text = norm((e.innerText || '').split('\n').find(l => l.trim())).slice(0, 50);
        if (!text) return;
        const nth = Array.from(document.querySelectorAll(css)).filter(x => norm(x.textContent).toLowerCase().includes(text.toLowerCase())).indexOf(e);
        if (nth < 0) return;
        if (group) groups.add(group);
        // A tab, or a button of a short navigation (a page's sub-navigation between its sections), is a section of its
        // own, like a section link: never one of a kind. A long one (a chat list's conversations) is a list's rows.
        const section = e.matches('[role=tab]') || (e.matches('button') && shortNav(e));
        out.push({ css, text, nth, label: norm(e.getAttribute('aria-label')) || text, ...(section ? {} : { kind: sig(e.parentElement) + '>' + sig(e) }) });
      };
      // The selected tab too: clicking it changes nothing, which keeps it from being taken for a view when reached from another tab.
      for (const e of root.querySelectorAll('[role=tab]')) add(e, '[role="tab"]');
      // Buttons of a short navigation switch between the page's sections (a "Sub-navigation" of Document, Q&A, Url...).
      for (const e of root.querySelectorAll('nav button, [role=navigation] button')) if (shortNav(e)) add(e, 'button');
      for (const e of root.querySelectorAll('tr button, [role=row] button, li button, [role=listitem] button'))
        if (/\b(view|details?|open|edit|manage|show|select)\b/i.test(norm(e.getAttribute('aria-label') || e.innerText))) add(e, 'button', e.closest('table, [role=grid], [role=table], ul, ol, [role=list]'));
      let looked = 0;
      for (const e of root.querySelectorAll('tr, li, article, div, td, span, img')) {
        if (++looked > 4000) break;
        // A row holding a link is followed by that link; one holding only icon buttons may still open on click itself.
        if (getComputedStyle(e).cursor !== 'pointer' || e.matches(controls) || e.closest(controls) || e.querySelector('a[href]')) continue;
        if (e.parentElement && getComputedStyle(e.parentElement).cursor === 'pointer') continue;
        add(e, e.tagName.toLowerCase(), e.parentElement);
      }
      return out.slice(0, 20);
    })(),
    // Popup toggles anywhere on the page (a header's dropdown, a menu button), clicked to reach what they show. Not a
    // combobox's or select's list, and not a disclosure that's already open.
    toggles: (() => {
      const norm = s => (s || '').replace(/\s+/g, ' ').trim();
      const sig = x => x ? x.tagName.toLowerCase() + [...x.classList].sort().map(c => '.' + c).join('') : '';
      const out = [], seen = new Set();
      for (const e of document.querySelectorAll('button, [role=button], a')) {
        if (!e.matches('[aria-haspopup]:not([aria-haspopup=false]):not([aria-haspopup=listbox]):not([aria-haspopup=tree]):not([aria-haspopup=grid]), [aria-expanded=false]')
          || e.matches('[role=combobox]')) continue;
        if (!e.checkVisibility() || e.closest('[aria-hidden="true"], [inert]') || e.hasAttribute('disabled') || inPager(e)) continue;
        const text = norm((e.innerText || '').split('\n').find(l => l.trim())).slice(0, 50);
        const label = norm(e.getAttribute('aria-label')) || text;
        if (!text || seen.has(text.toLowerCase())) continue;
        const tag = e.tagName.toLowerCase();
        const css = `${tag === 'button' || tag === 'a' ? tag : '[role="button"]'}${e.hasAttribute('aria-haspopup') ? '[aria-haspopup]' : '[aria-expanded]'}`;
        const nth = Array.from(document.querySelectorAll(css)).filter(x => norm(x.textContent).toLowerCase().includes(text.toLowerCase())).indexOf(e);
        if (nth < 0) continue;
        seen.add(text.toLowerCase());
        out.push({ css, text, nth, label, kind: sig(e.parentElement) + '>' + sig(e) });
      }
      return out;
    })(),
    testIds: Array.from(document.querySelectorAll('[data-testid]'))
      .map(el => el.getAttribute('data-testid'))
      .filter(Boolean)
      .slice(0, 100),
    // Only those on screen: a closed dialog's heading isn't the page's.
    headings: Array.from(document.querySelectorAll('h1,h2,h3'))
      .filter(el => el.checkVisibility())
      .map(el => ({ level: Number(el.tagName.substring(1)), text: (el.textContent || '').trim() }))
      .filter(x => x.text)
      .slice(0, 50),
    // Data-entry forms, read from the DOM (never filled or submitted here), for form validation and submit tests:
    // (a form with no method is kept: client-rendered forms, such as Blazor's EditForm, submit through script)
    // each visible field's label, role, type and constraints, and the submit button. Search forms (GET, role=search)
    // and sign-in forms (a password field) aren't data entry; forms with no fields (a row's Delete button) are skipped.
    // A text field with its own button and no <form> around it (a chat box, a comment box: common in Blazor, which
    // handles the click) is read as a form of that one field.
    forms: (() => {
      const text = el => (el?.innerText || el?.textContent || '').replace(/\s+/g, ' ').trim();
      const visible = el => !!(el.offsetWidth || el.offsetHeight || el.getClientRects().length);
      const labelOf = el => text(el.labels?.[0]) || el.getAttribute('aria-label')
        || (el.getAttribute('aria-labelledby') || '').split(/\s+/).map(id => text(document.getElementById(id))).join(' ').trim()
        || el.getAttribute('placeholder') || el.getAttribute('title') || '';
      const roleOf = el => {
        const tag = el.tagName.toLowerCase(), type = (el.getAttribute('type') || 'text').toLowerCase();
        if (el.getAttribute('role')) return el.getAttribute('role');
        if (tag === 'textarea') return 'textbox';
        if (tag === 'select') return el.multiple || el.size > 1 ? 'listbox' : 'combobox';
        if (type === 'checkbox' || type === 'radio') return type;
        if (type === 'number') return 'spinbutton';
        if (type === 'range') return 'slider';
        if (type === 'search') return 'searchbox';
        if (['text', 'email', 'tel', 'url'].includes(type)) return el.getAttribute('list') ? 'combobox' : 'textbox';
        return 'field';
      };
      const editable = el => ['INPUT', 'SELECT', 'TEXTAREA'].includes(el.tagName) && !['hidden', 'submit', 'button', 'reset', 'image', 'file'].includes((el.type || '').toLowerCase())
        && visible(el) && !el.disabled && !el.readOnly;
      const fieldOf = el => ({
          label: labelOf(el), role: roleOf(el), type: el.tagName === 'INPUT' ? (el.type || 'text').toLowerCase() : el.tagName.toLowerCase(),
          name: el.name || null, required: el.required || el.getAttribute('aria-required') === 'true',
          min: el.getAttribute('min'), max: el.getAttribute('max'), minLength: el.minLength > 0 ? el.minLength : null, maxLength: el.maxLength > 0 ? el.maxLength : null,
          pattern: el.getAttribute('pattern'), step: el.getAttribute('step'), value: el.type === 'checkbox' || el.type === 'radio' ? (el.checked ? 'checked' : '') : (el.value || ''),
          options: el.tagName === 'SELECT' ? Array.from(el.options).filter(o => o.value !== '' && !o.disabled).map(o => ({ value: o.value, text: o.text.trim() })).slice(0, 30) : []
        });
      const nameOf = b => (b.getAttribute('aria-label') || text(b) || b.value || b.getAttribute('title') || '').trim();
      // How to find a formless form's field and button again, in click-steps' step shape: by a naming attribute, else by tag.
      const attr = (tag, name, v) => `${tag}[${name}="${v.replace(/["\\]/g, '\\$&')}"]`;
      const locate = (el, names) => {
        const tag = el.tagName.toLowerCase();
        const hit = names.map(n => [n, el.getAttribute(n)]).find(([, v]) => v);
        const css = hit ? attr(tag, hit[0], hit[1]) : tag;
        return { css, nth: Array.from(document.querySelectorAll(css)).indexOf(el) };
      };
      const buttonStep = b => text(b)
        ? { css: b.tagName.toLowerCase(), text: text(b), nth: Array.from(document.querySelectorAll(b.tagName.toLowerCase())).filter(x => text(x).toLowerCase().includes(text(b).toLowerCase())).indexOf(b), label: nameOf(b) }
        : { ...locate(b, ['aria-label', 'title', 'id']), label: nameOf(b) };
      // With a dialog open, only its forms: the page behind it can't be used.
      const scope = Array.from(document.querySelectorAll('[role=dialog], [role=alertdialog], dialog[open]')).find(e => e.checkVisibility()) ?? document;
      const forms = Array.from(scope.querySelectorAll('form')).map(form => {
        const fields = Array.from(form.elements).filter(editable).map(fieldOf).slice(0, 30);
        const submit = Array.from(form.querySelectorAll('button, input[type=submit]'))
          .find(b => visible(b) && (b.tagName === 'INPUT' || !b.getAttribute('type') || b.getAttribute('type') === 'submit'));
        return {
          action: form.action || location.href, method: (form.getAttribute('method') || '').toLowerCase(), noValidate: form.noValidate,
          search: form.getAttribute('role') === 'search' || !!form.closest('[role=search]'), hasPassword: !!form.querySelector('input[type=password]'),
          submit: submit ? nameOf(submit) : null, fields
        };
      });
      // The nearest box (up to four levels out) holding only this field and some buttons; the button is the one named as
      // sending (or a submit button), else the only one. Its button may be disabled until something is typed.
      for (const el of scope.querySelectorAll('textarea, input')) {
        if (el.closest('form, [role=search]') || !editable(el) || !['textbox', 'combobox'].includes(roleOf(el)) || el.type === 'search') continue;
        let box = el.parentElement;
        for (let up = 0; box && up < 4; up++, box = box.parentElement) {
          if (Array.from(box.querySelectorAll('input, select, textarea')).filter(editable).length > 1) break;
          const buttons = Array.from(box.querySelectorAll('button, input[type=submit], [role=button]')).filter(visible);
          if (!buttons.length) continue;
          const submit = buttons.find(b => b.getAttribute('type') === 'submit' || /\b(send|submit|post|ask|reply|comment|save|add|go)\b/i.test(nameOf(b)))
            ?? (buttons.length === 1 ? buttons[0] : null);
          if (submit && nameOf(submit)) forms.push({ action: location.href, method: '', noValidate: true, search: false, hasPassword: false, formless: true, submit: nameOf(submit), fields: [fieldOf(el)],
            inDialog: !!el.closest('[role=dialog], [role=alertdialog], dialog'),
            locate: { ...locate(el, ['aria-label', 'placeholder', 'name', 'id']), label: labelOf(el) }, send: buttonStep(submit) });
          break;
        }
      }
      return forms.filter(f => f.fields.length > 0 && f.submit && !f.search && !f.hasPassword && f.method !== 'get').slice(0, 5);
    })()
  }; });
  const meta = own.value;
  for (const f of frames) {
    const m = f.value;
    meta.links.push(...m.links.map(l => ({ ...l, ...(f.chain.length ? { frame: f.chain } : {}) })));
    meta.targets.push(...m.targets.map(t => inFrame(t, f)));
    meta.toggles.push(...m.toggles.map(t => inFrame(t, f)));
    meta.testIds.push(...m.testIds);
    meta.headings.push(...m.headings);
    meta.forms.push(...m.forms.map(x => x.formless ? { ...x, locate: inFrame(x.locate, f), send: inFrame(x.send, f) } : x));
  }
  return { snapshot, meta, consoleErrors: consoleErrors.slice(0, 20) };
}

const relPath = url => { const u = new URL(url); return u.pathname + u.search; };

// Retrying a placeholder link goes first and has a budget, overall and per link (it's clicked where it was found until a
// click works, on at most MAX_RETRIES_PER_LINK pages); clicking around has none.
function enqueueClick(job) {
  if (singlePage || clickKeys.has(job.key)) return;
  const tries = job.retryOf ? retriesPerLink.get(job.retryOf) ?? 0 : 0;
  if (job.retryOf && (resolvedLinks.has(job.retryOf) || tries >= MAX_RETRIES_PER_LINK || linkRetries >= MAX_LINK_RETRIES)) return;
  clickKeys.add(job.key);
  if (job.retryOf) { linkRetries++; retriesPerLink.set(job.retryOf, tries + 1); clickQueue.unshift(job); }
  else clickQueue.push(job);
}

// Records a read page or view and queues its links and click targets: one page per route, each route's known page
// preferred. `here` reopens what was read (a URL and the clicks after loading it), `steps` is what's saved for the scan,
// and `view` names a view of the page reached by clicking.
function accept(url, { snapshot, meta, consoleErrors }, { here = null, steps = null, view = null, dialog = false } = {}) {
  const actualUrl = normalizeUrl(meta.url ?? url) ?? url;
  here ??= { url: actualUrl, clicks: [] };
  const rawLinks = (meta.links ?? []).map(x => ({ ...x, href: normalizeUrl(x.href), text: x.text ?? '', inTable: !!x.inTable })).filter(x => x.href && isSafeCrawlUrl(x.href) && !excluded(x.href));
  const linkList = [...new Map(rawLinks.map(x => [x.href, x])).values()];
  const links = linkList.map(x => ({ href: x.href, text: x.text, inTable: x.inTable }));
  // Saved for the page (link journeys, CRUD controls) only when on screen; a hidden link is still crawled by URL.
  const shown = new Set(rawLinks.filter(x => x.visible !== false).map(x => x.href));
  // Learn text-id routes from this page's links before its own pattern is taken and its links are queued.
  learnIdSegments(links);
  // A newly learned pattern also covers links queued earlier (as /queues/document), so the route isn't queued twice.
  for (const q of queued) queuedRoutes.add(routePattern(q));

  // A redirect can land outside the rules (an included path bouncing to /login, say); judge where the page ended up.
  const title = meta.title || new URL(actualUrl).pathname || '/';
  // A view shares its page's URL; the fragment keeps it a record of its own, and a browser never sends it to the app.
  const pageUrl = view ? `${actualUrl}#view=${encodeURIComponent(view)}` : actualUrl;
  // Two links can land on one page; it's saved once.
  if (kept(actualUrl) && !pages.some(p => p.url === pageUrl)) pages.push({
    url: pageUrl,
    title: view ? `${title} › ${view}` : title,
    view,
    steps: steps ?? foundVia.get(url) ?? null,
    routePattern: routePattern(actualUrl),
    snapshot,
    interactives: interactivesFromSnapshot(snapshot),
    links: links.filter(x => shown.has(x.href)),
    testIds: meta.testIds ?? [],
    headings: meta.headings ?? [],
    forms: meta.forms ?? [],
    consoleErrors,
    discoveryError: null
  });

  // Clicks are keyed by the page, not the view: a view repeats its page's menu and tabs, which were clicked from the page.
  const hereKey = routePattern(actualUrl);
  // A page outside includeRoutes (the start URL as the way in, a redirect) is only read for its links to included pages.
  const inScope = kept(actualUrl);
  for (const link of singlePage ? [] : linkList) addLink(link, here, hereKey, inScope);
  if (inScope && here.clicks.length < MAX_CLICK_DEPTH && !singlePage) {
    // An open dialog covers the page, so nothing behind it is clicked from there.
    if (!dialog) {
      for (const step of (meta.targets ?? []).filter(t => clickSafe(t.label) && !pagerName.test(t.label)))
        enqueueClick({ url: here.url, clicks: here.clicks, step, key: `${hereKey}|${frameKey(step)}${step.css}|${step.text}` });
      for (const step of (meta.toggles ?? []).filter(t => clickSafe(t.label)))
        enqueueClick({ url: here.url, clicks: here.clicks, step, toggle: true, key: `${hereKey}|toggle|${frameKey(step)}${step.css}|${step.text}` });
    }
    // With data changes allowed, one marked message in each chat box (not from a state already reached by sending one):
    // what the app shows once a conversation exists is a view of its own. In a dialog view, only a chat box the dialog
    // shows from an iframe (a chat window), not a field of the dialog itself (feedback, a transcript's email address).
    if (allowDataChanges && !here.clicks.some(c => c.fill != null))
      for (const form of (meta.forms ?? []).filter(f => f.locate?.nth >= 0 && f.send?.nth >= 0 && !destructiveName.test(f.submit) && !(dialog && f.inDialog)
        && !(keepDestructiveGuard && looksDestructive(f.send?.label ?? f.send?.text))))
        enqueueClick({ url: here.url, clicks: [...here.clicks, { css: form.locate.css, nth: form.locate.nth, label: form.locate.label, fill: sentMessage,
          ...(form.locate.frame ? { frame: form.locate.frame } : {}) }], step: form.send, viewName: `After “${form.submit}”`, key: `${hereKey}|send|${frameKey(form.locate)}${form.locate.css}` });
  }
}

// Queues a link found where `here` leads, and keeps the click that follows it there, for when its href turns out to be
// a placeholder. A hidden link (in a closed menu) can't be clicked where it is; the menu's toggle adds it once open.
// `inScope` says whether `here` is within includeRoutes.
function addLink(link, here, hereKey, inScope = true) {
  if (link.text.includes(runMarker)) return; // a record discovery made, deleted at the end
  const route = routePattern(link.href);
  const label = link.text.replace(/\s+/g, ' ').trim().slice(0, 60);
  const pager = link.pager || pagerName.test(label);
  if (pager) pagerLinks.add(link.href);
  // A link is found again by its href, unless that holds a GUID: some apps make it anew on each render (a sub-menu's
  // href="/00f843a1-…"), so it's found by its text and place among links showing that text instead.
  const byText = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i.test(link.raw ?? '') && label && link.textNth >= 0;
  const found = link.raw && link.visible !== false && !link.blank && !pager && link.nth >= 0 && clickSafe(label)
    ? (byText ? { css: 'a[href]', text: label, nth: link.textNth, label } : { css: attrSelector('a', 'href', link.raw), nth: link.nth, label })
    : null;
  const step = found && link.frame?.length ? { ...found, frame: link.frame } : found;
  if (!kept(link.href)) {
    // Outside includeRoutes: never opened. On an included page it may still be a placeholder whose click shows a view of
    // this page (a section nav with href="Sources"), so it's clicked where it is; where else it leads isn't kept. The app's
    // header and footer menus aren't sections of the page: discovering one page, they'd be clicked through one by one.
    if (inScope && step && !link.chrome) enqueueClick({ url: here.url, clicks: here.clicks, step, key: `${hereKey}|${frameKey(step)}${step.css}|${step.text ?? ''}|${step.nth}` });
    return;
  }
  if (step) {
    const source = { url: here.url, clicks: here.clicks, step, key: `${hereKey}|${frameKey(step)}${step.css}|${step.text ?? ''}|${step.nth}`, retryOf: link.href };
    const sources = linkSources.get(link.href) ?? [];
    if (sources.length < 5) linkSources.set(link.href, [...sources, source]);
    if (failedLinks.has(link.href)) enqueueClick(source);
  }
  if (!queued.has(link.href) && !visited.has(link.href) && !queuedRoutes.has(route)) {
    // The route's page from an earlier discovery stands in for this link, so rediscovery keeps the same record.
    const known = knownUrls.find(k => routePattern(k) === route);
    const target = known && !queued.has(known) && !visited.has(known) && !excluded(known) ? known : link.href;
    if (target !== link.href) fallback.set(target, link.href);
    // Saved for the link even when a known page stands in for it, since the link is crawled if that page fails.
    if (step) foundVia.set(link.href, { from: relPath(here.url), clicks: [...here.clicks, step] });
    queued.add(target);
    queuedRoutes.add(route);
    queue.push(target);
  }
}

// Opens a page as `job` says, clicks one more thing and reports what it reached: another page (the URL changed), a
// dialog it opened (a view named for the dialog), what a toggle showed (a menu's items), a view of the same page (its
// content changed), or nothing (no change, or it left the app).
async function runClick(page, consoleErrors, pending, job) {
  await openPage(page, consoleErrors, pending, job.url, job.clicks);
  const startPath = pathOf(page.url()), before = await contentPrint(page), hadDialog = await dialogOpen(page);
  const shown = job.toggle ? await clickables(page) : [];
  const error = await replaySteps(page, [job.step], () => settlePage(page, pending));
  if (error) throw new Error(error);
  const landed = normalizeUrl(page.url());
  if (!landed) return null;
  if (pathOf(landed) !== startPath) {
    await throwIfNotFound(page, landed);
    return { landed, view: null, result: await observe(page, consoleErrors) };
  }
  if (!hadDialog && await dialogOpen(page))
    return { landed, view: await dialogName(page) || job.step.label || job.step.text, dialog: true, result: await observe(page, consoleErrors) };
  if (job.toggle) {
    const seen = new Set(shown.map(c => c.key));
    return { landed, menu: (await clickables(page)).filter(c => !seen.has(c.key)) };
  }
  // The same layout with other content (the table sorted or paged, a filter applied) is the page itself: the scan
  // clicks that on the page.
  const after = await contentPrint(page);
  if (after === before || layoutOf(after) === layoutOf(before)) return { landed, same: true };
  return { landed, view: job.viewName ?? (job.step.label || job.step.text), result: await observe(page, consoleErrors) };
}

// Deletes what discovery sent: on each page where a message was typed, the item showing this run's marker (a
// conversation in a list) is removed with the delete control beside it, confirming in a dialog if one asks, until
// none is left. Only an item carrying the marker is touched. Returns how many were deleted and why it stopped early.
async function deleteSent() {
  const page = await context.newPage();
  page.on('dialog', d => d.accept().catch(() => { })); // confirm() for deleting what this run made
  const pending = trackRequests(page);
  let deleted = 0, problem = null;
  for (const url of sentFrom) {
    let left = Infinity;
    for (let i = 0; i < 200 && !problem; i++) {
      try { await openPage(page, [], pending, url); } catch (e) { problem = plainError(e.message); break; }
      // The smallest element showing the marker, outside text fields, then the nearest row or list item around it
      // (or a box with at most one link) that has a delete control. Many lists show an item's controls only once it's
      // selected, so with none beside it the item is opened (clicked) first and looked at again.
      const find = () => page.evaluate(marker => {
        document.querySelectorAll('[data-ts-delete]').forEach(e => e.removeAttribute('data-ts-delete'));
        const shows = Array.from(document.querySelectorAll('body *')).filter(e => !e.matches('textarea, input') && e.checkVisibility()
          && (e.textContent || '').includes(marker) && !Array.from(e.children).some(c => (c.textContent || '').includes(marker)));
        for (const e of shows) {
          for (let box = e, up = 0; box && box !== document.body && up < 5; box = box.parentElement, up++) {
            if (!box.matches('li, [role=listitem], tr, [role=row], article') && box.querySelectorAll('a[href], [role=link]').length > 1) break;
            const del = Array.from(box.querySelectorAll('button, [role=button], a')).find(b =>
              /\b(delete|remove|trash)\b/i.test(b.getAttribute('aria-label') || b.textContent || b.getAttribute('title') || ''));
            if (del) { box.setAttribute('data-ts-delete', 'item'); del.setAttribute('data-ts-delete', 'control'); return { count: shows.length, ready: true }; }
          }
        }
        const opener = shows.map(e => e.closest('a[href], button, [role=link], [role=button]')).find(Boolean);
        if (opener) opener.setAttribute('data-ts-delete', 'open');
        return { count: shows.length, ready: false, opener: !!opener };
      }, runMarker).catch(() => ({ count: 0 }));
      let found = await find();
      if (found.count && !found.ready && found.opener) {
        await page.locator('[data-ts-delete="open"]').click({ timeout: 5000 }).catch(() => { });
        await settlePage(page, pending);
        found = await find();
      }
      if (!found.count) break;
      if (!found.ready) { problem = 'no delete control was found beside an item showing the marker'; break; }
      // The last delete didn't take: stop rather than click it again and again.
      if (found.count >= left) { problem = 'deleting an item showing the marker did not remove it'; break; }
      left = found.count;
      try {
        await page.locator('[data-ts-delete="item"]').hover({ timeout: 3000 }).catch(() => { });
        await page.locator('[data-ts-delete="control"]').click({ timeout: 5000 });
        await settlePage(page, pending);
        const confirm = page.locator('[role=dialog]:visible, [role=alertdialog]:visible, dialog[open]').getByRole('button', { name: /^(delete|remove|yes|confirm|ok)\b/i }).first();
        if (await confirm.count()) { await confirm.click({ timeout: 5000 }); await settlePage(page, pending); }
        deleted++;
      } catch (e) { problem = plainError(e.message); }
    }
  }
  await page.close().catch(() => { });
  return { deleted, problem };
}

function acceptClick(job, outcome) {
  if (outcome?.same) { missed(job); return; }
  if (!outcome || excluded(outcome.landed) || !isSafeCrawlUrl(outcome.landed)) return;
  const here = { url: job.url, clicks: [...job.clicks, job.step] };
  const steps = { from: relPath(job.url), clicks: here.clicks };
  if (outcome.menu) {
    // What the toggle showed, clicked with the toggle first: its links are followed by URL (and clicked if that fails),
    // its other items clicked like any target.
    if (here.clicks.length >= MAX_CLICK_DEPTH) return;
    const hereKey = `${routePattern(outcome.landed)}|${job.step.text}`;
    for (const item of outcome.menu) {
      if (item.link) {
        const href = normalizeUrl(item.link.href);
        if (href && isSafeCrawlUrl(href) && !excluded(href)) addLink({ ...item.link, href, visible: true, pager: false }, here, hereKey);
      } else if (clickSafe(item.step.label) && !pagerName.test(item.step.label))
        enqueueClick({ url: job.url, clicks: here.clicks, step: item.step, toggle: item.toggle, key: `${hereKey}|${frameKey(item.step)}${item.step.css}|${item.step.text}` });
    }
    return;
  }
  if (outcome.view) {
    const key = routePattern(outcome.landed) + '#' + outcome.view.toLowerCase();
    if (seenViews.has(key)) return;
    seenViews.add(key);
    if (job.step.kind) {
      const layout = `${routePattern(outcome.landed)}|${job.step.kind}|${layoutOf(outcome.result.snapshot)}`;
      const count = viewLayouts.get(layout) ?? 0;
      if (count >= MAX_SAME_LAYOUT) {
        sameLayoutViews++;
        missed(job, true);
        return;
      }
      viewLayouts.set(layout, count + 1);
      kindMisses.delete(kindOf(job));
    }
    accept(outcome.landed, outcome.result, { here, steps, view: outcome.view, dialog: outcome.dialog });
    return;
  }
  // Another page outside includeRoutes: not crawled.
  if (!kept(outcome.landed)) return;
  const route = routePattern(outcome.landed);
  if (queuedRoutes.has(route) || visited.has(outcome.landed)) return;
  queuedRoutes.add(route); queued.add(outcome.landed); visited.add(outcome.landed);
  accept(outcome.landed, outcome.result, { here, steps });
}

const context = await browser.newContext(storageState ? { storageState } : {});
// The scan's helpers in every document, iframes included: appFrames and the selectors of iframes use them.
await context.addInitScript({ content: INIT_SCRIPT });
let active = 0;
// Clicks that send a message run one at a time: the tabs share one signed-in user, and a message sent in one tab
// changes what the others show (a chat app's current conversation), which hid the controls they were about to click.
let sending = Promise.resolve();
const oneSender = work => { const run = sending.then(work); sending = run.catch(() => { }); return run; };

// One tab: takes URLs from the shared queue until it's empty and no other tab can still add to it, or until stopped.
async function worker() {
  let page = null;
  const consoleErrors = [];
  let pending = null;
  const openTab = async () => {
    page = await context.newPage();
    page.on('console', m => { if (m.type() === 'error') consoleErrors.push(`[ERROR] ${m.text()}`); });
    page.on('dialog', d => d.dismiss().catch(() => { }));
    pending = trackRequests(page);
  };
  await openTab();
  while (!stopRequested && !browserLost) {
    // Pages by URL first, so the clicks run once the pages they start from are known.
    const url = queue.shift();
    const job = url ? null : clickQueue.shift();
    if (job?.retryOf && resolvedLinks.has(job.retryOf)) continue; // an earlier click on this link worked
    if (job && !job.retryOf && fullKinds.has(kindOf(job))) { sameLayoutViews++; continue; } // another row of a list already seen
    if (job) {
      active++;
      process.stderr.write(`TS_PROGRESS ${JSON.stringify({ url: `${job.url} › ${describeStep(job.step)}`, found: pages.length, visited: visited.size })}\n`);
      try {
        const outcome = job.clicks.some(c => c.fill != null) ? await oneSender(() => runClick(page, consoleErrors, pending, job)) : await runClick(page, consoleErrors, pending, job);
        // A placeholder link that works when clicked isn't broken, whatever it reached.
        if (job.retryOf) resolvedLinks.add(job.retryOf);
        acceptClick(job, outcome);
      } catch {
        if (browserLost) break;
        await page.close().catch(() => { });
        await openTab();
      } finally {
        active--;
      }
      continue;
    }
    if (!url) {
      if (active === 0) break;
      await new Promise(r => setTimeout(r, 50));
      continue;
    }
    if (visited.has(url)) continue;
    visited.add(url);
    active++;
    // Progress for Test Studio, one line per page on stderr (stdout carries only the final JSON).
    process.stderr.write(`TS_PROGRESS ${JSON.stringify({ url, found: pages.length, visited: visited.size })}\n`);
    try {
      const result = await readPage(page, consoleErrors, pending, url);
      // A link (or a known page standing in for one) that lands elsewhere when loaded by itself: some apps only open a page
      // reached from another one. Clicking the link where it was found shows what a user gets instead.
      if ((fallback.has(url) || linkSources.has(url)) && pathOf(page.url()) !== pathOf(url)) throw new Error(`it went to ${relPath(page.url())} instead`);
      if (landedUrl === null) {
        landedUrl = page.url();
        const controls = interactivesFromSnapshot(result.snapshot).filter(x => x.role === 'link' || x.role === 'button');
        looksSignedOut = controls.some(x => signInName.test(x.name.trim())) && !controls.some(x => signOutName.test(x.name.trim()));
      }
      accept(url, result);
    } catch (error) {
      if (browserLost) break;
      landedUrl ??= page.url();
      if (visited.size === 1) startError = plainError(error?.message ?? error);
      else if (kept(url)) {
        // Counted as broken at the end unless clicking the link where it was found works (its href a placeholder).
        failedLinks.set(url, plainError(error?.message ?? error));
        for (const source of linkSources.get(url) ?? []) enqueueClick(source);
      }
      // A known page that no longer loads (its record deleted, say): crawl the link that led to its route instead.
      const alternate = fallback.get(url);
      if (alternate && !queued.has(alternate) && !visited.has(alternate)) { queued.add(alternate); queue.unshift(alternate); }
      // Continue in a fresh tab: a failed load can leave this one on an error page or mid-navigation.
      await page.close().catch(() => { });
      await openTab();
    } finally {
      active--;
    }
  }
  await page?.close().catch(() => { });
}

try {
  await Promise.all(Array.from({ length: concurrency }, worker));
  let cleanup = null;
  if (sentFrom.size && !browserLost) {
    process.stderr.write(`TS_PROGRESS ${JSON.stringify({ url: 'Deleting the messages discovery sent', found: pages.length, visited: visited.size })}\n`);
    cleanup = await deleteSent();
    process.stderr.write(`Deleted ${cleanup.deleted} item(s) marked ${runMarker}${cleanup.problem ? `; stopped: ${cleanup.problem}` : ''}\n`);
  }
  // Links saved for journeys, without those to an address that didn't load (a click may open a dialog there, but it's
  // no page to land on) or showing this run's marker (what discovery sent, deleted above).
  for (const p of pages) p.links = p.links.filter(l => !failedLinks.has(l.href) && !l.text.includes(runMarker));
  for (const [url, error] of failedLinks) {
    if (resolvedLinks.has(url) || pagerLinks.has(url)) continue;
    brokenCount++;
    if (broken.length < 50) broken.push({ url, error });
  }
  // A plain message and a failing exit code (not a thrown error, whose stack trace would reach the user).
  if (browserLost) {
    console.error('The browser closed during discovery, so the crawl was abandoned and nothing was saved.');
    process.exitCode = 1;
  } else if (startError && !singlePage) {
    console.error(`The application's start page didn't load, so nothing was crawled: ${startError}`);
    process.exitCode = 1;
  } else process.stdout.write(JSON.stringify({
    startUrl,
    origin: base.origin,
    discoveredAt: new Date().toISOString(),
    stopped: stopRequested,
    landedUrl,
    looksSignedOut,
    brokenCount,
    broken,
    sameLayoutViews,
    cleanup: cleanup && { marker: runMarker, ...cleanup },
    pages
  }));
} finally {
  await browser.close().catch(() => { });
  // An open stdin keeps Node running; release it so the script ends when the crawl does.
  process.stdin.destroy();
}
