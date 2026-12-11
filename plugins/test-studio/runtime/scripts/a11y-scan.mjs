// Accessibility scan of an application's discovered pages, driving Playwright directly. Run by the ts-scan skill's
// run-scan.mjs:
//
//   node scripts/a11y-scan.mjs --input=<json file>
//
// The input names the base URL, the pages, the saved sign-in, the checks and the output folder. On each page it runs
// axe-core and the clickable-area checks on the page as loaded and on each UI state its clicks reach (up to ten clicks
// deep, one in a quick scan), walks it with Tab, renders it at several sizes for the UI check, and saves its accessibility tree. Progress
// goes to stderr as "TS_PROGRESS {json}" lines; "stop" on stdin ends the scan after the current page. Everything
// found goes to <outDir>/raw.json (read by the ts-scan skill's assemble.mjs), with screenshots, snapshots and trees beside it; stdout
// gets one summary line. raw.remaining says how many pages weren't finished. After each finished page, what the scan
// knows so far goes to <outDir>/checkpoint.json; with input.resume, the scan starts from it, at the first page not
// finished, so a stopped, failed or killed scan can carry on with the same input. When the saved sign-in expires
// (the start page goes to sign-in too), the scan ends with raw.sessionExpired, at the page that found it.
import { chromium, firefox, webkit, devices } from '@playwright/test';
import { existsSync, readFileSync, renameSync, writeFileSync, mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { settlePage, trackRequests } from './settle.mjs';
import { layoutOf } from './layout.mjs';
import { changesData, describeStep, looksDestructive, mayChangeData, replaySteps, stepLocator } from './click-steps.mjs';
import {
  INIT_SCRIPT, readLive, runAxe, runScannerChecks, textCheck, reflowCheck, drawOverlay, rectsFor, highlight, clearHighlight,
  tabWalk, analyzeWalk, dialogCheck, analyzeDialog, toResults, axTree, focusedAxNode, inFrames, focusedDoc, pixelContrast, verifyAxe,
} from './a11y-checks.mjs';
import {
  hasMedia, labelInName, fieldContrast, hoverContent, focusObscured, statusMessages, unheardMessages, orientationCheck, markupChecks, movingContent,
  flashes, focusShot, focusIndicator, errorMessages, pageFacts, acrossPages,
} from './audit-checks.mjs';
import { bringToFront } from './windows.mjs';

const AXE_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22a', 'wcag22aa', 'best-practice'];
// WCAG 1.4.12's test values.
const SPACING_CSS = '* { line-height: 1.5 !important; letter-spacing: 0.12em !important; word-spacing: 0.16em !important; } p { margin-bottom: 2em !important; }';

const inputArg = process.argv.find(a => a.startsWith('--input='));
if (!inputArg) { console.error('Usage: node scripts/a11y-scan.mjs --input=<json file>'); process.exit(2); }
const input = JSON.parse(readFileSync(inputArg.slice('--input='.length), 'utf8'));
const { baseUrl, pages: targets, storageState, loginPath, signedIn, allowDataChanges, outDir } = input;
// The ts-scan skill always sets this: controls that look destructive stay unclicked even when data changes are allowed.
const keepDestructiveGuard = input.keepDestructiveGuard === true;
const checks = { crawl: true, keyboard: true, uiCheck: true, tree: true, ...(input.checks || {}) };
// input.depth: "quick" clicks only the controls on the page as loaded (one click deep); "deep" photographs every
// failing element, with no screenshot cap; "standard" (the default) is neither.
const depth = ['quick', 'deep'].includes(input.depth) ? input.depth : 'standard';
const MAX_DEPTH = depth === 'quick' ? 1 : 10;
const MAX_SHOTS = depth === 'deep' ? Infinity : 150, MAX_SHOTS_PER_STATE = depth === 'deep' ? Infinity : 10;
// The ts-audit skill's runs: its extra checks (audit-checks.mjs), a Playwright device profile ("iPhone 15") to emulate,
// and, while NVDA listens, a visible window kept in front.
const audit = input.audit === true;
const device = input.device ? devices[input.device] : null;
if (input.device && !device) { console.error(`Unknown device profile: ${input.device}`); process.exit(2); }
const VIEWPORT = device?.viewport ?? { width: 1280, height: 800 };
// A page's or view's crawl has no click or state limit; MAX_DEPTH bounds it.
const base = new URL(baseUrl);
mkdirSync(outDir, { recursive: true });

const axePath = createRequire(import.meta.url).resolve('axe-core/axe.min.js');
const signOut = /\b(log ?out|sign ?out|log ?off|sign ?off)\b/i;
const plainError = text => String(text).replace(/\u001b\[[0-9;]*m/g, '').split('\n')[0].trim();

let stopRequested = false;
process.stdin.setEncoding('utf8');
process.stdin.on('data', text => { if (text.includes('stop')) stopRequested = true; });
process.stdin.on('error', () => { });

const raw = { axeVersion: '', interactions: 0, stopped: false, skipped: [], states: [], uiChecks: [], media: false };
const skippedSet = new Set();
const skip = why => { if (!skippedSet.has(why) && skippedSet.size < 200) { skippedSet.add(why); raw.skipped.push(why); } return false; };
const progress = (message, extra = {}) => process.stderr.write(`TS_PROGRESS ${JSON.stringify({ message, ...extra })}\n`);
// The page or view being checked ("/projects/1 › Sources", its number and the total), and what's being clicked on it,
// so the progress log shows the scan moving through a page with many controls.
let checking = null;
const report = step => progress(`Checking ${checking.page}`, { ...checking, step, states: raw.states.length, issues: issueCount });
const shotKeys = new Map(); // issue key → screenshot file, so each failing element is photographed once
let shots = 0, issueCount = 0;
const layoutClicked = new Set();
const dialogsSeen = new Set();
// The audit's: each page's facts for the checks across pages, and how many stops of a Tab walk get their focus
// indicator photographed.
const facts = [];
const MAX_FOCUS_SHOTS = 30;

// chrome or msedge (installed channels), or Playwright's own chromium, firefox or webkit. run-scan.mjs turns the keyboard
// and tree checks off for firefox and webkit: they need the DevTools Protocol.
const browserName = process.env.TEST_STUDIO_BROWSER;
const headless = input.headless !== false;
const browser = browserName === 'firefox' ? await firefox.launch({ headless })
  : browserName === 'webkit' ? await webkit.launch({ headless })
  : await chromium.launch({ headless, ...(browserName === 'chromium' ? {} : { channel: browserName || 'chrome' }) });
let context, page, cdp, pending;

async function startContext() {
  if (context) await context.close().catch(() => { });
  context = await browser.newContext({ ...(device ?? { viewport: VIEWPORT }), ...(storageState ? { storageState } : {}) });
  await context.addInitScript({ path: axePath });
  await context.addInitScript({ content: INIT_SCRIPT });
  // New tabs a click opens aren't followed; alert/confirm/prompt are dismissed, so "Are you sure?" cancels.
  page = await context.newPage();
  page.on('popup', p => p.close().catch(() => { }));
  page.on('dialog', d => d.dismiss().catch(() => { }));
  pending = trackRequests(page);
  if (checks.tree) {
    cdp = await context.newCDPSession(page);
    await cdp.send('Accessibility.enable').catch(() => { });
  }
}

const pathOf = u => new URL(u, base).pathname.replace(/\/+$/, '').toLowerCase();
const relativePath = url => { try { const u = new URL(url); return u.origin === base.origin ? u.pathname + u.search : null; } catch { return null; } };
const toSignIn = url => { try { const u = new URL(url); return u.origin !== base.origin || (signedIn && !!loginPath && u.pathname.toLowerCase().startsWith(loginPath.toLowerCase())); } catch { return true; } };
const routeMatches = (pattern, path) => {
  const trim = p => p.length > 1 ? p.replace(/\/+$/, '') : p;
  return new RegExp('^' + trim(pattern).replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*') + '$', 'i').test(trim(path));
};
const excluded = path => (input.exclude || []).some(p => routeMatches(p, path.split('?')[0]));

async function settle() { await settlePage(page, pending).catch(() => { }); }

let wentToSignIn = false;
/** Whether the saved sign-in has expired: the app's start page also goes to sign-in, not just one page. */
async function sessionExpired() {
  try { await page.goto(baseUrl, { waitUntil: 'domcontentloaded', timeout: 30000 }); await settle(); return toSignIn(page.url()); } catch { return false; }
}

/** Navigates and waits for the page to settle; null on success or the error. */
async function open(url) {
  try {
    const response = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30000 });
    if (response && response.status() >= 400) return `HTTP ${response.status()}`;
  } catch (e) { return plainError(e.message); }
  await settle();
  if (signedIn && toSignIn(page.url())) { wentToSignIn = true; return 'redirected to sign-in; the saved session may have expired'; }
  // Discovery saves the address a page ends up at, so landing elsewhere now means the app won't open it directly (some
  // only show a page reached by clicking through). Checking where it went instead would report the wrong page.
  if (pathOf(page.url()) !== pathOf(url)) return `it went to ${relativePath(page.url()) ?? page.url()} instead; the app may only open it from another page`;
  return null;
}

const snapshot = () => page.ariaSnapshot({ mode: 'ai' }).catch(() => page.locator('body').ariaSnapshot().catch(() => ''));
// Tells UI states apart, ignoring refs and states a click flips without changing what's on screen.
const fingerprint = snap => createHash('sha1').update(snap.replace(/ \[(ref=[^\]]+|active|focused|checked(=[a-z]+)?|pressed(=[a-z]+)?|expanded|selected|cursor=[a-z]+)\]/g, '')).digest('hex');
// States of one layout (layout.mjs) checked on a page and its views together: the page as loaded and one more, or two
// reached by clicks. A repeated control is clicked twice there, in every state and view together.
const MAX_SAME_LAYOUT = 2, MAX_GROUP_CLICKS = 2;
const pageMemory = new Map(); // page path → { layouts, groupClicks }
const memoryOf = path => {
  const key = path.split('?')[0].toLowerCase();
  if (!pageMemory.has(key)) pageMemory.set(key, { layouts: new Map(), groupClicks: new Map() });
  return pageMemory.get(key);
};
const showsSomething = () => page.evaluate(() => {
  const banner = document.getElementById('blazor-error-ui');
  return !!(document.body?.innerText || '').replace(banner?.innerText ?? '', '').trim();
}).catch(() => false);

/**
 * Visible, enabled controls that act on the page itself, tagged data-ts-i; the key (role|name|nth) finds one again after
 * a reload. Those in the app's iframes (a chat widget's) too, their keys and groups starting with the iframe's selector.
 */
const controlsIn = () => {
  document.querySelectorAll('[data-ts-i]').forEach(e => e.removeAttribute('data-ts-i'));
  const sel = 'button, input[type=submit], input[type=button], input[type=reset], input[type=image], input[type=checkbox], input[type=radio], ' +
    'summary, a[href], [role=button], [role=tab], [role=menuitem], [role=menuitemcheckbox], [role=menuitemradio], [role=switch], ' +
    '[role=checkbox], [role=radio], [role=combobox], [aria-expanded], [aria-haspopup], [onclick]';
  const counts = new Map(), out = [];
  // Rows stand for their table or list: the same control on every row opens the same kind of state, and clicking
  // each would spend the page's time on repeats. In a table, grid or listbox the rows are records, so a row (an option)
  // and a control in a row are one control per place in it, whatever its name: "Edit Blue shirt" and "Edit Red hat" are
  // one control, in the group the crawl clicks twice. In a plain list the items may be different commands, so its key
  // keeps the name.
  const boxes = new Map(), rowSeen = new Map();
  const { cssPath } = window.__ts;
  // Anything else repeated: an item whose parent holds 3 or more of its kind (same tag and class), such as a card, a
  // list item or a pager's button. The same control in each is one group when the items are records or pages, not
  // different commands: they hold text besides their controls, or the names are page numbers or share their first word
  // ("Edit Record 1", "Edit Record 2"). A toolbar's Save, Export and Print stay three controls.
  const kin = (a, b) => a.tagName === b.tagName && a.getAttribute('class') === b.getAttribute('class');
  const repeatedItem = e => {
    for (let r = e, d = 0; r?.parentElement && r !== document.body && d < 8; r = r.parentElement, d++) {
      let n = 0;
      for (const s of r.parentElement.children) if (kin(s, r) && ++n >= 3) return r;
    }
    return null;
  };
  const extraText = new Map(); // item → whether it holds text besides its controls'
  const holdsText = item => {
    if (!extraText.has(item)) {
      let text = item.innerText || '';
      for (const c of item.querySelectorAll(sel)) text = text.replace(c.innerText || '', '');
      extraText.set(item, /\w/.test(text));
    }
    return extraText.get(item);
  };
  const members = new Map(); // generic group → its candidates, decided after the loop
  let i = 0;
  for (const e of document.querySelectorAll(sel)) {
    if (e.closest('[aria-hidden="true"], [inert]') || e.disabled || e.getAttribute('aria-disabled') === 'true') continue;
    const r = e.getBoundingClientRect();
    if (r.width === 0 || r.height === 0 || getComputedStyle(e).visibility === 'hidden') continue;
    if (e.tagName === 'A') {
      // Links to other pages are discovery's job; here only in-page links and links acting as buttons.
      const href = (e.getAttribute('href') || '').trim();
      const inPage = href === '' || href.startsWith('#') || /^javascript:/i.test(href) || e.hasAttribute('aria-expanded') || e.hasAttribute('aria-haspopup') || e.hasAttribute('role');
      if (!inPage || e.target === '_blank') continue;
      // Skip links are the Tab walk's to check, and one kept off-screen until focused can't be clicked.
      if (href.length > 1 && href.startsWith('#') && /skip|jump to|main content/i.test(e.textContent)) continue;
    }
    const label = e.labels && e.labels[0] ? e.labels[0].innerText : '';
    const name = (e.getAttribute('aria-label') || label || e.innerText || e.value || e.getAttribute('title') || e.getAttribute('name') || e.id || '')
      .replace(/\s+/g, ' ').trim().slice(0, 60);
    const role = e.getAttribute('role') || (e.tagName === 'A' ? 'link' : e.tagName === 'SUMMARY' ? 'disclosure'
      : e.tagName === 'INPUT' ? (['checkbox', 'radio'].includes(e.type) ? e.type : 'button') : e.tagName === 'BUTTON' ? 'button' : e.tagName.toLowerCase());
    const row = e.closest('tr, [role=row], li, [role=listitem], [role=option]');
    const records = row?.closest('table, [role=grid], [role=table], [role=treegrid], [role=listbox]');
    const box = records || row?.closest('ul, ol, [role=list]');
    let group = null, item = null;
    if (box) {
      if (!boxes.has(box)) boxes.set(box, boxes.size);
      // A header row's controls (sort buttons) are its own, not the records'.
      const head = !!(row.closest('thead') || row.querySelector('th, [role=columnheader]'));
      const place = e === row ? 'row' : (head ? 'head ' : '') + Array.from(row.querySelectorAll(sel)).indexOf(e);
      const rowKey = boxes.get(box) + '|' + role + '|' + (records ? place : name);
      // Two rows of a table here, as the crawl clicks two; a plain list's same-named control once, as before.
      const seen = rowSeen.get(rowKey) || 0;
      if (seen >= (records && !head ? 2 : 1)) continue;
      rowSeen.set(rowKey, seen + 1);
      if (records && !head) group = 'records ' + cssPath(records, true, true) + '|' + role + '|' + place;
    }
    if (!group && (item = repeatedItem(e))) {
      // Where the control sits in its item, so the same control in every item has the same place.
      let place = '';
      for (let n = e; n !== item; n = n.parentElement) place = n.tagName + '/' + place;
      const words = name.split(' ');
      const kind = /^\d+$/.test(name) ? '#' : words.length > 1 ? words[0].toLowerCase() : name;
      group = 'items ' + cssPath(item.parentElement, true, true) + '|' + item.tagName + '|' + place + '|' + role + '|' + kind;
    }
    // A search form's button only shows results: a form with role=search, inside <search>, or sent with an explicit GET.
    const searchForm = f => !!f && (f.getAttribute('role') === 'search' || !!f.closest('search, [role=search]') || (f.getAttribute('method') || '').toLowerCase() === 'get');
    const submit = ((e.tagName === 'BUTTON' && e.type === 'submit' && !!e.form) || (e.tagName === 'INPUT' && ['submit', 'image'].includes(e.type))) && !searchForm(e.form);
    const base = role + '|' + name, n = counts.get(base) || 0;
    counts.set(base, n + 1);
    e.setAttribute('data-ts-i', String(i));
    const c = { i: i++, key: base + '|' + n, role, name, submit, group,
      layout: !!e.closest('header, nav, footer, [role=banner], [role=navigation], [role=contentinfo]') };
    // The current page of a pager shows nothing new.
    c.current = !!e.closest('[aria-current]:not([aria-current=false])');
    out.push(c);
    if (item) members.set(group, [...(members.get(group) || []), { c, item }]);
  }
  // A generic group is repeats when it has 2 or more members and its items hold text besides their controls, or its
  // names are page numbers or share a first word; otherwise its members are separate controls. Of repeats, the first
  // two that aren't the current page are kept.
  for (const [group, list] of members) {
    const kind = group.slice(group.lastIndexOf('|') + 1);
    const repeats = list.length >= 2 && (list.some(m => holdsText(m.item)) || kind === '#' || list.some(m => m.c.name.includes(' ')) || list.every(m => m.c.name === list[0].c.name));
    if (!repeats) { for (const m of list) m.c.group = null; continue; }
    let kept = 0;
    for (const m of list) if (m.c.current || kept++ >= 2) out.splice(out.indexOf(m.c), 1);
  }
  return out;
};
const candidates = () => inFrames(page, controlsIn).then(per => per.flatMap(f => f.value.map(c =>
  ({ ...c, key: f.prefix + c.key, group: c.group && f.prefix + c.group, prefix: f.prefix, frame: f.frame })))).catch(() => []);
const stepOf = c => c.name ? `Click ${c.role} “${c.name}”` : `Click unnamed ${c.role}`;
const untag = () => inFrames(page, () => document.querySelectorAll('[data-ts-i]').forEach(e => e.removeAttribute('data-ts-i'))).catch(() => { });

function clickable(pagePath) {
  return c => {
    if (signOut.test(c.name)) return skip(`${stepOf(c)}: it would end the session`);
    if (keepDestructiveGuard && looksDestructive(c.name)) return skip(`${stepOf(c)} on ${pagePath}: controls that look destructive are never clicked`);
    // An option's name is a value to pick (a record's title), not an action: "Restore Agent" is a product.
    // Even where data changes are allowed, which only lets the scan replay what discovery sent (a chat question), the
    // crawl itself never submits or clicks what may change data: a chat's feedback, transcript email or live agent.
    if (c.submit || (c.role !== 'option' && mayChangeData(c.name)))
      return skip(`${stepOf(c)} on ${pagePath}: ${allowDataChanges ? 'the crawl never clicks controls that may change data' : 'the scan is read-only for this app'}`);
    // Header, navigation and footer controls repeat on every page; click them on the first page only.
    if (c.layout) { if (layoutClicked.has(c.key)) return false; layoutClicked.add(c.key); }
    return true;
  };
}

// The control the last click() was on: whether it takes focus, its selector and markup.
let lastClicked = null;
// In an iframe of the app's, on that iframe's document.
const focusOnPage = () => focusedDoc(page).then(f => f.body).catch(() => false);

/** Finds the control again by key and clicks it; null on success or the error. */
async function click(candidate) {
  const current = (await candidates()).find(c => c.key === candidate.key);
  if (!current) return 'no longer on the page';
  const control = current.frame.locator(`[data-ts-i="${current.i}"]`);
  // For the focus check after the click: a control that takes focus should keep it, or hand it on.
  lastClicked = await control.evaluate((e, prefix) => ({ focusable: e.tabIndex >= 0 && !e.disabled, sel: prefix + window.__ts.cssPath(e), html: window.__ts.html(e),
    href: e.tagName === 'A' ? e.getAttribute('href') : null }), current.prefix).catch(() => null);
  try { await control.click({ timeout: 5000 }); return null; }
  catch (e) { return plainError(e.message); }
}

async function replay(steps) {
  for (const s of steps) { if (await click(s)) return false; await settle(); }
  return true;
}

// As assemble.mjs keys issues: an element in a row is one issue for its place on every row, and generated GUIDs don't
// make markup differ.
const tableRow = /\b(tr|[a-z][a-z0-9-]*\[role=(?:row|option)\]):nth-of-type\(\d+\)/g;
const issueKey = (id, n, at = n.key ?? n.target) => at.match(tableRow) ? id + '\n' + at.replace(tableRow, '$1')
  : id + '\n' + at + '\n' + (n.sameName ? '' : n.html).replace(/\s+/g, ' ').trim().replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, '');

/**
 * Highlights and photographs each failing element, and each element to review, the first time it's seen, setting
 * node.shot. Failures first, so items to review never use up a state's screenshots before them.
 */
async function photograph(results) {
  let taken = 0;
  for (const r of [...results.filter(r => !r.review), ...results.filter(r => r.review)]) {
    for (const n of r.nodes) {
      const key = issueKey(r.id, n);
      if (shotKeys.has(key)) { n.shot = shotKeys.get(key); continue; }
      shotKeys.set(key, null);
      if (!r.review) issueCount++;
      if (shots >= MAX_SHOTS || taken >= MAX_SHOTS_PER_STATE) continue;
      const clip = await highlight(page, n.target).catch(() => null);
      if (!clip) continue;
      const file = `issue-${String(++shots).padStart(3, '0')}.jpg`;
      try { await page.screenshot({ path: join(outDir, file), type: 'jpeg', quality: 70, clip }); n.shot = file; shotKeys.set(key, file); taken++; }
      catch { shots--; }
    }
  }
  await clearHighlight(page);
}

// Ids a framework makes anew on each render (SP3-hCloswqqaU, then SP3-uMqwRKSfMU), learned by loading each page twice
// and comparing the id at each place: their shape, the part both share and the length of the rest ("SP3-", 10),
// handed to the page as window.__tsShapes so selectors and markup leave such ids out (generated() in INIT_SCRIPT).
const idShapes = new Map();
const idsByPlace = () => page.evaluate(() => Object.fromEntries(Array.from(document.querySelectorAll('[id]'), e => [window.__ts.cssPath(e, false), e.id]))).catch(() => ({}));
async function learnIdShapes(reload) {
  const before = await idsByPlace();
  if (await reload()) return;
  const after = await idsByPlace();
  for (const [place, a] of Object.entries(before)) {
    const b = after[place];
    if (!b || a === b || a.length !== b.length) continue;
    let p = 0;
    while (p < a.length && a[p] === b[p]) p++;
    if (a.length - p >= 6) idShapes.set(a.slice(0, p) + '|' + (a.length - p), [a.slice(0, p), a.length - p]);
  }
}
const shareIdShapes = () => page.evaluate(shapes => { window.__tsShapes = shapes; }, [...idShapes.values()]).catch(() => { });

/** Checks the current state with axe, the clickable-area checks and (if on) the tree, and records it. */
async function capture(pagePath, title, steps, url, snap, events = []) {
  await untag();
  await shareIdShapes();
  const id = raw.states.length + 1;
  const n3 = String(id).padStart(3, '0');
  const state = { id, pagePath, pageTitle: title, url, steps, snapshotFile: `state-${n3}.yml`, treeFile: null, tabOrderFile: null, events, results: [], passes: [], checked: [] };
  writeFileSync(join(outDir, state.snapshotFile), snap);
  raw.states.push(state);

  const axe = await runAxe(page, AXE_TAGS);
  if (axe.missing) throw new Error('axe-core didn\'t load into the page. Run npm install in the workspace.');
  raw.axeVersion = axe.version;
  await verifyAxe(page, axe);
  state.results.push(...await pixelContrast(page, axe.results));
  state.passes = axe.passes;
  state.results.push(...await runScannerChecks(page).catch(() => []));
  if (audit) {
    state.results.push(...toResults([...await labelInName(page), ...await fieldContrast(page), ...await markupChecks(page)]));
    state.checked.push('label-in-name', 'field-contrast', 'markup');
    if (await hasMedia(page)) raw.media = true;
  }
  if (checks.tree) {
    try { const tree = await axTree(cdp); state.treeFile = `tree-${n3}.json`; writeFileSync(join(outDir, state.treeFile), JSON.stringify(tree)); }
    catch (e) { process.stderr.write(`tree of ${pagePath} failed: ${plainError(e.message)}\n`); }
  }
  await addKeys(state.results);
  await photograph(state.results);
  return state;
}

/** Adds the app's own findings to a state and photographs the new ones. */
async function addFindings(state, findings) {
  const results = toResults(findings);
  state.results.push(...results);
  await addKeys(results);
  await photograph(results);
}

/**
 * Gives each failing element a key that ignores hidden elements before it (closed dialogs some apps leave in the page
 * shift every position after them): node.key, set only where it differs from the selector. assemble.mjs prefers
 * it, so the same element is one issue in every state; the selector stays the one shown and used.
 */
async function addKeys(results) {
  const nodes = results.flatMap(r => r.nodes).filter(n => !n.key && !/ >>> | \| /.test(n.target));
  if (!nodes.length) return;
  const keys = await page.evaluate(targets => targets.map(t => {
    try { const e = document.querySelector(t); return e ? window.__ts.cssPath(e, true, true) : null; } catch { return null; }
  }), nodes.map(n => n.target)).catch(() => []);
  nodes.forEach((n, i) => { if (keys[i] && keys[i] !== n.target) n.key = keys[i]; });
}

/** The UI check: the page at 1280 px, 320 px, 640 px and with text spacing, each with its issues boxed on a screenshot. */
async function uiCheck(state) {
  if (audit) report('UI check');
  const findings = [];
  const shoot = async (variant, items) => {
    const numbered = items.filter(x => x.rect).map((x, i) => ({ ...x, n: i + 1 }));
    let file = null;
    if (numbered.length) {
      const remove = await drawOverlay(page, numbered);
      file = `ui-${String(state.id).padStart(3, '0')}-${variant}.jpg`;
      try { await page.screenshot({ path: join(outDir, file), type: 'jpeg', quality: 60, fullPage: true }); } catch { file = null; }
      await remove();
    }
    raw.uiChecks.push({ pagePath: state.pagePath, variant, screenshotFile: file, items: numbered.map(x => ({ n: x.n, ruleId: x.ruleId, target: x.target, summary: x.summary })) });
  };
  const tag = (list, ruleId) => list.map(x => ({ ...x, ruleId }));

  // 1280 px, as loaded: cut-off, overlapping and over-long text, plus axe's contrast and target-size failures.
  const desktop = await textCheck(page, { lineLength: true });
  const baseline = [...tag(desktop.clipped, 'ts-text-clipped'), ...tag(desktop.overlap, 'ts-text-overlap'), ...tag(desktop.long, 'ts-line-length')];
  const known = new Set([...desktop.clipped, ...desktop.overlap].map(x => x.target));
  const axeItems = state.results.filter(r => !r.review && ['color-contrast', 'target-size'].includes(r.id)).flatMap(r => r.nodes.map(n => ({ ruleId: r.id, target: n.target, summary: n.summary })));
  const axeRects = await rectsFor(page, axeItems.map(x => x.target)).catch(() => []);
  await shoot('desktop', [...baseline, ...axeItems.map((x, i) => ({ ...x, rect: axeRects[i] }))]);
  findings.push(...baseline.map(x => ({ id: x.ruleId, review: !!x.review, target: x.target, html: x.html, summary: x.summary })));

  // The same page re-laid out: only what's newly wrong there is reported under that variant's rule. An element is
  // reported once, under the first variant it fails in: a cell cut off at 640 px is cut off at 320 px too.
  const variant = async (name, ruleId, setup, teardown, extra) => {
    await setup();
    await page.waitForTimeout(300);
    await settle();
    const t = await textCheck(page);
    const items = [...tag([...t.clipped, ...t.overlap].filter(x => !known.has(x.target)), ruleId), ...(extra ? tag(await extra(), ruleId) : [])];
    items.forEach(x => known.add(x.target));
    await shoot(name, items);
    findings.push(...items.map(x => ({ id: ruleId, review: !!x.review, target: x.target, html: x.html, summary: `${name === 'spacing' ? 'With text spacing increased' : `At ${name === 'reflow' ? 320 : 640} px wide`}: ${x.summary}` })));
    await teardown();
    await page.waitForTimeout(200);
  };
  // 200% before 400%: text cut off at both is reported under 1.4.4, where it first goes wrong.
  await variant('zoom', 'ts-resize-text', () => page.setViewportSize({ width: 640, height: 400 }), () => page.setViewportSize(VIEWPORT));
  await variant('reflow', 'ts-reflow', () => page.setViewportSize({ width: 320, height: 640 }), () => page.setViewportSize(VIEWPORT), () => reflowCheck(page));
  await variant('spacing', 'ts-text-spacing',
    () => page.addStyleTag({ content: SPACING_CSS }).then(h => h.evaluate(e => e.id = '__ts_spacing')),
    () => page.evaluate(() => document.getElementById('__ts_spacing')?.remove()));
  state.checked.push('ui-check');
  await addFindings(state, findings);
}

/**
 * Tab walk on the page as loaded, or on a dialog the crawl opened (without the skip link: the page's, tried on the page
 * as loaded), with each stop's accessibility node for the screen reader's Tab order.
 */
async function keyboard(state, inDialog = false) {
  if (audit) report(inDialog ? 'Tab walk in the dialog' : 'Tab walk');
  const order = [], extra = [];
  const start = page.url();
  // In an audit, each stop is also checked for being hidden under something fixed (2.4.11), the page for having
  // changed when focus arrived (3.2.1), and the stop before for its focus indicator's contrast (1.4.11), now that
  // focus has left it.
  let shot = null, shotsTaken = 0;
  const onStop = async s => {
    if (checks.tree) { const n = await focusedAxNode(cdp).catch(() => null); if (n) order.push(n); }
    if (!audit) return;
    if (shot) { const weak = await focusIndicator(page, shot).catch(() => null); shot = null; if (weak && !extra.some(x => x.target === weak.target)) extra.push(weak); }
    if (shotsTaken++ < MAX_FOCUS_SHOTS) shot = await focusShot(page).catch(() => null);
    const hidden = await focusObscured(page);
    if (hidden && !extra.some(x => x.target === hidden.sel))
      extra.push({ id: 'ts-focus-obscured', review: false, target: hidden.sel, html: hidden.html, summary: `With focus on it, ${hidden.by} covered all of it.` });
    if (pathOf(page.url()) !== pathOf(start) && !extra.some(x => x.id === 'ts-focus-change'))
      extra.push({ id: 'ts-focus-change', review: false, target: s.sel, html: s.html, summary: `Tabbing onto it went to ${relativePath(page.url()) ?? page.url()}.` });
  };
  let walk;
  try { walk = await tabWalk(page, checks.tree || audit ? onStop : null, { skipLink: !inDialog }); }
  catch (e) { process.stderr.write(`keyboard check on ${state.pagePath} failed: ${plainError(e.message)}\n`); return; }
  finally { await shot?.el.dispose().catch(() => { }); }
  if (walk.complete) state.checked.push('keyboard', ...(audit ? ['focus-obscured', 'on-focus', 'focus-contrast'] : []));
  if (order.length) { state.tabOrderFile = `tab-${String(state.id).padStart(3, '0')}.json`; writeFileSync(join(outDir, state.tabOrderFile), JSON.stringify(order)); }
  await addFindings(state, [...analyzeWalk(walk), ...extra]);
}

/**
 * The ts-audit skill's checks on the page as loaded: content shown on hover (with a mouse, not on a touch device),
 * the other orientation (on a device), and lists that change the page when an option is chosen (only where data
 * changes are allowed: choosing may save). Returns false when the page couldn't be opened again.
 */
async function auditPage(state, reach) {
  if (await reach()) return false;
  const findings = [];
  if (!device) {
    report('hover check'); findings.push(...await hoverContent(page)); state.checked.push('hover');
    report('motion check'); findings.push(...await movingContent(page), ...flashes(await watchFrames())); state.checked.push('motion');
  } else { report('orientation check'); findings.push(...await orientationCheck(page, VIEWPORT, settle)); state.checked.push('orientation'); }
  if (allowDataChanges) {
    report('list check');
    const lists = Math.min(5, await page.locator('select:visible').count().catch(() => 0));
    for (let i = 0; i < lists; i++) {
      if (i > 0 && await reach()) break;
      const select = page.locator('select:visible').nth(i);
      const next = await select.evaluate(e => e.disabled || e.multiple || e.options.length < 2 ? null
        : { index: (e.selectedIndex + 1) % e.options.length, sel: window.__ts.cssPath(e), html: window.__ts.html(e) }).catch(() => null);
      if (!next) continue;
      const before = page.url();
      await select.selectOption({ index: next.index }).catch(() => { });
      await settle();
      if (pathOf(page.url()) !== pathOf(before))
        findings.push({ id: 'ts-input-change', review: false, target: next.sel, html: next.html, summary: `Choosing another option went to ${relativePath(page.url()) ?? page.url()}.` });
    }
    state.checked.push('input-change');
    report('shortcut check');
    if (!await reach()) { const k = await characterKeys(reach); findings.push(...k.findings); if (k.checked) state.checked.push('shortcuts'); }
    report('error message check');
    if (!await reach()) { const m = await errorMessages(page, settle); findings.push(...m.findings); if (m.reacted) state.checked.push('error-messages'); }
  }
  await addFindings(state, findings);
  return true;
}

/** The page shows no change for 400 ms with nothing done: then a change after a key or a press is that action's. */
async function still() {
  const a = fingerprint(await snapshot());
  await page.waitForTimeout(400);
  return a === fingerprint(await snapshot());
}

/**
 * 2.1.4 Character Key Shortcuts, only where data changes are allowed (a shortcut may save or delete): single keys
 * pressed with nothing focused. One that moves focus, changes the page or goes elsewhere is a shortcut to review.
 * Not checked on a page that keeps changing by itself.
 */
async function characterKeys(reach) {
  const findings = [];
  if (!await still()) return { findings, checked: false };
  for (const key of ['?', '/', 'j', 'k', 'n', 'g', 's', 'c', 'h', 'x']) {
    if (findings.length >= 3 || stopRequested) break;
    await page.evaluate(() => { const a = document.activeElement; if (a && a !== document.body) a.blur(); }).catch(() => { });
    const before = fingerprint(await snapshot()), url = page.url();
    await page.keyboard.press(key);
    await page.waitForTimeout(300);
    // Only a new address is waited for: a page that keeps changing (a timer, an animation) would hold every key to the cap.
    if (pathOf(page.url()) !== pathOf(url)) await settle();
    const went = pathOf(page.url()) !== pathOf(url) ? page.url() : null;
    const focused = await page.evaluate(() => {
      const a = document.activeElement;
      return a && a !== document.body && a !== document.documentElement ? { sel: window.__ts.cssPath(a), html: window.__ts.html(a) } : null;
    }).catch(() => null);
    if (!went && !focused && fingerprint(await snapshot()) === before) continue;
    findings.push({ id: 'ts-character-key', review: true, target: focused?.sel ?? 'body', html: focused?.html ?? '<body>',
      summary: `Pressing “${key}” with nothing focused ${went ? `went to ${relativePath(went) ?? went}` : focused ? 'moved focus here' : 'changed the page'}. ` +
        'If it\'s a keyboard shortcut, check it can be turned off or changed, or works only while its control has focus.' });
    if (await reach()) break;
  }
  return { findings, checked: true };
}

/**
 * 2.5.2 Pointer Cancellation: up to 8 controls the crawl would click, pressed with the mouse and, before letting go,
 * moved off (which cancels a click). One that changed the page on the press acts on the down-event. Not checked on a
 * page that keeps changing by itself.
 */
async function pointerDown(list, reach) {
  const findings = [];
  let fresh = false;
  if (await reach() || !await still()) return null;
  fresh = true;
  for (const c of list.slice(0, 8)) {
    if (stopRequested) break;
    if (!fresh) { if (await reach()) break; fresh = true; }
    const current = (await candidates()).find(x => x.key === c.key);
    const control = current && current.frame.locator(`[data-ts-i="${current.i}"]`);
    await control?.scrollIntoViewIfNeeded({ timeout: 2000 }).catch(() => { });
    const box = control && await control.boundingBox().catch(() => null);
    if (!box) continue;
    const info = await control.evaluate((e, prefix) => ({ sel: prefix + window.__ts.cssPath(e), html: window.__ts.html(e) }), current.prefix).catch(() => null);
    const before = fingerprint(await snapshot()), url = page.url();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.waitForTimeout(300);
    const went = pathOf(page.url()) !== pathOf(url);
    const changed = went || fingerprint(await snapshot()) !== before;
    await page.mouse.move(1, 1, { steps: 3 });
    await page.mouse.up();
    await page.waitForTimeout(300);
    if (pathOf(page.url()) !== pathOf(url)) await settle();
    if (changed || pathOf(page.url()) !== pathOf(url) || fingerprint(await snapshot()) !== before) fresh = false;
    if (changed && info) findings.push({ id: 'ts-pointer-down', review: true, target: info.sel, html: info.html,
      summary: `Pressing the mouse button on it ${went ? 'went to another page' : 'changed the page'} before the button was let go. ` +
        'Check the action happens on release, or moving off before letting go cancels it, or it can be undone.' });
  }
  return { findings, checked: true };
}

/** About 2 s of the viewport as small screenshots, for the flash check: through the DevTools Protocol at a quarter size where there is one. */
async function watchFrames(ms = 2000) {
  const vp = page.viewportSize() ?? VIEWPORT, frames = [];
  const scroll = await page.evaluate(() => [scrollX, scrollY]).catch(() => [0, 0]);
  const end = Date.now() + ms;
  while (Date.now() < end && frames.length < 80) {
    let png = null;
    if (cdp) png = await cdp.send('Page.captureScreenshot', { format: 'png', clip: { x: scroll[0], y: scroll[1], width: vp.width, height: vp.height, scale: 0.25 } })
      .then(r => Buffer.from(r.data, 'base64')).catch(() => null);
    png ??= await page.screenshot({ type: 'png', scale: 'css' }).catch(() => null);
    if (!png) break;
    frames.push({ t: Date.now(), png, cssWidth: vp.width });
  }
  return frames;
}

async function scanPage(target) {
  const url = new URL(target.path, base).toString();
  // A view (a section of a page opened by clicking) is labelled with its page: "/projects/1 › Sources".
  const where = target.view ? `${target.path} › ${target.view}` : target.path;
  // A view reached by typing (a message sent in a chat box) changes data to open.
  if (!allowDataChanges && changesData(target.steps?.clicks)) { skip(`${where}: opening it changes data, and the scan is read-only for this app`); return; }
  // Opens the page by URL or, for a view or a page the app won't open by URL, by the clicks discovery recorded.
  const reach = async () => {
    const direct = target.view ? 'it is a view of the page' : await open(url);
    if (!direct || !target.steps) return direct;
    const error = await open(new URL(target.steps.from, base).toString());
    if (error) return `${direct}; opening ${target.steps.from} to click through failed too (${error})`;
    const clickError = await replaySteps(page, target.steps.clicks, settle);
    if (clickError) return `clicking through from ${target.steps.from} failed (${clickError})`;
    if (!target.view && pathOf(page.url()) !== pathOf(url)) return `clicking through from ${target.steps.from} went to ${relativePath(page.url()) ?? page.url()} instead`;
    return null;
  };
  const error = await reach();
  if (error) { skip(`${where}: couldn't open it (${error})`); return; }
  if (input.foreground) await bringToFront(page);
  if (!await showsSomething()) {
    // Blazor WebAssembly downloads its runtime with the DOM quiet, so the settle alone can return on the empty shell.
    await page.waitForFunction(() => !!(document.body?.innerText || '').trim(), null, { timeout: 10000 }).catch(() => { });
    await settle();
    if (!await showsSomething()) { skip(`${where}: it showed nothing a user could read or use (still loading, or it needs sign-in)`); return; }
  }
  // Opened again to learn which ids change from one render to the next; the second load is the one checked.
  let again = null;
  await learnIdShapes(async () => {
    again = await reach();
    if (!again && !await showsSomething()) await page.waitForFunction(() => !!(document.body?.innerText || '').trim(), null, { timeout: 10000 }).catch(() => { });
    return again;
  });
  if (again) { skip(`${where}: couldn't open it a second time (${again})`); return; }
  // A view opened by clicking (a side menu's section): focus should stay on the control or move to what it showed.
  const opener = target.view && target.steps?.clicks?.at(-1);
  const viewFocus = opener && opener.fill == null && await focusOnPage()
    ? await stepLocator(page, opener).evaluate(e => e.tabIndex >= 0 && !e.closest('dialog, [role=dialog], [role=alertdialog]') ? { sel: window.__ts.cssPath(e), html: window.__ts.html(e) } : null, null, { timeout: 2000 }).catch(() => null)
    : null;
  // The link that opened it is a placeholder when its href names another address, or none ("#", "javascript:"), yet the
  // click kept the browser on this page.
  const placeholder = opener && opener.fill == null
    ? await stepLocator(page, opener).evaluate((e, here) => {
      if (e.tagName !== 'A' || !e.hasAttribute('href')) return null;
      const raw = e.getAttribute('href').trim(), none = raw === '' || raw === '#' || /^javascript:/i.test(raw);
      const path = u => new URL(u).pathname.replace(/\/+$/, '').toLowerCase();
      if (!none && path(e.href) === path(here)) return null;
      return { sel: window.__ts.cssPath(e), html: window.__ts.html(e), raw, path: none ? null : new URL(e.href).pathname };
    }, page.url(), { timeout: 2000 }).catch(() => null)
    : null;
  // Its heading: a view (not a dialog, which has its own name) with no heading in the main content but the page's H1.
  const viewHeading = target.view && await page.evaluate(() => {
    if (Array.from(document.querySelectorAll('dialog[open], [role=dialog], [role=alertdialog]')).some(d => d.checkVisibility())) return null;
    const main = document.querySelector('main, [role=main]') || document.body;
    const own = Array.from(main.querySelectorAll('h2, h3, h4, h5, h6, [role=heading]:not([aria-level="1"])')).filter(window.__ts.visible);
    return own.length ? null : { sel: window.__ts.cssPath(main), html: window.__ts.html(main).slice(0, 120) };
  }).catch(() => null);
  await readLive(page); // what the page put in live regions while loading isn't announced
  const initialSnap = await snapshot();
  const initialPrint = fingerprint(initialSnap);
  const prints = new Set([initialPrint]);
  const { layouts, groupClicks } = memoryOf(target.path);
  // A view laid out like two states of its page already checked (the table sorted by another column, as discovery
  // found it before it knew better) is the page with other content.
  const initialLayout = layoutOf(initialSnap);
  if (target.view && (layouts.get(initialLayout) || 0) >= MAX_SAME_LAYOUT) { skip(`${where}: laid out like ${target.path} as already checked, with other content; not checked again`); return; }
  layouts.set(initialLayout, (layouts.get(initialLayout) || 0) + 1);
  let sameLayout = 0, sameLayoutExample = null;
  const loaded = await capture(where, target.title || await page.title(), target.view ? target.steps.clicks.map(describeStep) : [], page.url(), initialSnap);
  if (audit && !target.view) facts.push({ state: loaded, facts: await pageFacts(page) });
  if (viewFocus) await addFindings(loaded, [{ id: 'ts-focus-lost', review: false, target: viewFocus.sel, html: viewFocus.html,
    summary: `After ${describeStep(opener).replace(/^Click/, 'clicking')}, the page showed “${target.view}” and focus went to the page itself.` }]);
  if (placeholder) await addFindings(loaded, [{ id: 'ts-placeholder-link', review: false, target: placeholder.sel, html: placeholder.html,
    summary: placeholder.path
      ? `Its href goes to ${placeholder.path}, but clicking it showed “${target.view}” on this page instead.`
      : `Its href is "${placeholder.raw}", but clicking it showed “${target.view}”: it acts as a button.` }]);
  if (viewHeading) await addFindings(loaded, [{ id: 'ts-view-heading', review: false, target: viewHeading.sel, html: viewHeading.html,
    summary: 'The section shown has no heading of its own: the main content\'s only heading is the page\'s.' }]);

  // A stop ends the page at the next step, keeping the states found so far, rather than after every click is tried.
  if (checks.uiCheck && !stopRequested) await uiCheck(loaded).catch(e => process.stderr.write(`UI check on ${where} failed: ${plainError(e.message)}\n`));
  if (checks.keyboard && !stopRequested) await keyboard(loaded);
  if (audit && !stopRequested) {
    const opened = await auditPage(loaded, reach).catch(e => { process.stderr.write(`audit checks on ${where} failed: ${plainError(e.message)}\n`); return true; });
    if (!opened) return;
  }
  if (!checks.crawl || stopRequested) return;

  // Focus moved, the viewport changed, the skip link was followed, or the audit's checks hovered and chose.
  let dirty = checks.keyboard || checks.uiCheck || audit;
  const initial = await candidates();
  const initialKeys = new Set(initial.map(c => c.key));
  // A repeated control (a row's Edit, a pager's page numbers, a card's button) is clicked twice a page, in every state
  // and view together: page 2 of a table brings new rows whose Edit is the one already clicked.
  const firstClicks = c => {
    if (!c.group) return true;
    const n = groupClicks.get(c.group) || 0;
    if (n >= MAX_GROUP_CLICKS) return false;
    groupClicks.set(c.group, n + 1);
    return true;
  };
  const queue = initial.filter(clickable(where)).filter(firstClicks).map(c => [c]);
  if (audit && queue.length) loaded.checked.push('status-messages');
  // 2.5.2, with a mouse: the controls the crawl clicks first, pressed without letting go.
  if (audit && !device && queue.length && !stopRequested) {
    report('pointer check');
    const pressed = await pointerDown(queue.map(p => p[0]), reach).catch(() => null);
    if (pressed) { await addFindings(loaded, pressed.findings); if (pressed.checked) loaded.checked.push('pointer-cancel'); }
    dirty = true;
  }

  while (queue.length && !stopRequested) {
    const path = queue.shift();
    if (dirty || path.length > 1) {
      if (await reach()) return;
      dirty = path.length > 1;
      if (!await replay(path.slice(0, -1))) continue;
    }
    await readLive(page);
    const last = path.at(-1);
    raw.interactions++;
    report(stepOf(last));
    const steps = path.map(stepOf);
    const messagesBefore = audit ? await statusMessages(page) : [];
    const clickError = await click(last);
    if (clickError) { process.stderr.write(`${where}: ${stepOf(last)}: couldn't click (${clickError})\n`); continue; }
    await settle();

    const location = page.url();
    const landed = relativePath(location);
    if (landed === null || (signedIn && toSignIn(location))) {
      // Left the app, or the click ended the session: note it and carry on in a fresh signed-in browser.
      skip(`${stepOf(last)} on ${where}: it leaves the app or ends the session`);
      await startContext();
      dirty = true;
      continue;
    }
    if (excluded(landed)) { skip(`${stepOf(last)} on ${where}: it opens ${landed}, which is excluded`); dirty = true; continue; }
    // Read before anything else runs on the page; counted only if the click changed what's shown on this page. Not in
    // WebKit: like Safari, it doesn't focus a link or button that's clicked, so focus is on the page after any click.
    const focusLost = browserName !== 'webkit' && !!lastClicked?.focusable && await focusOnPage();

    const snap = await snapshot();
    const print = fingerprint(snap);
    if (prints.has(print)) { dirty = print !== initialPrint; continue; } // a state this page already reached
    prints.add(print);
    dirty = true;
    // The same layout with other content (the next page of records, another record's dialog): not checked again, nor
    // what it holds clicked through.
    const shape = layoutOf(snap);
    if ((layouts.get(shape) || 0) >= MAX_SAME_LAYOUT) { sameLayout++; sameLayoutExample ??= steps.join(' › '); continue; }
    layouts.set(shape, (layouts.get(shape) || 0) + 1);
    const events = (await readLive(page)).map(l => ({ type: 'live', text: l.text, detail: l.politeness }));
    const navigated = landed.split('?')[0].toLowerCase() !== target.path.split('?')[0].toLowerCase();
    const dialog = !navigated && /^\s*- (dialog|alertdialog)\b/m.test(snap);
    // A click that went to another page (a submitted form, say) is that page's state, reached from this one.
    const state = navigated
      ? await capture(landed, await page.title(), [...steps.slice(0, -1), `${steps.at(-1)} on ${where}`], location, snap, events)
      : await capture(where, target.title, steps, location, snap, events);
    // A link with no address ("#", "javascript:") that changed the page is a button in a link's clothing.
    const href = (lastClicked?.href ?? '').trim();
    if (!navigated && lastClicked?.href != null && (href === '' || href === '#' || /^javascript:/i.test(href)))
      await addFindings(state, [{ id: 'ts-placeholder-link', review: false, target: lastClicked.sel, html: lastClicked.html,
        summary: `Its href is "${href}", but ${steps.at(-1).replace(/^Click/, 'clicking')} changed this page: it acts as a button.` }]);
    // A dialog's focus is the dialog check's (focus into it, back on Escape).
    if (focusLost && !navigated && !dialog)
      await addFindings(state, [{ id: 'ts-focus-lost', review: false, target: lastClicked.sel, html: lastClicked.html,
        summary: `After ${steps.at(-1).replace(/^Click/, 'clicking')}, the page changed and focus went to the page itself.` }]);
    if (audit && !navigated) await addFindings(state, unheardMessages(messagesBefore, await statusMessages(page), steps.at(-1), [...events.map(e => ({ text: e.text })), ...await readLive(page)]));

    if (!navigated && path.length < MAX_DEPTH)
      // Never the same control twice in one path: a dialog's Close then its opener again is a loop, not a new state, and
      // a page that changes a little each time (a closed dialog left in the DOM) would otherwise run to MAX_DEPTH.
      for (const next of (await candidates()).filter(c => !initialKeys.has(c.key)).filter(clickable(where)))
        if (!path.some(p => p.role === next.role && p.name === next.name) && firstClicks(next)) queue.push([...path, next]);
    // After queueing what's inside it: the check presses Escape, which may close the dialog.
    if (dialog && checks.keyboard) {
      if (audit) report('dialog check');
      const d = await dialogCheck(page).catch(() => null);
      if (d) {
        state.events.push({ type: 'dialog', text: d.name || '' });
        if (!dialogsSeen.has(state.pagePath + '\n' + d.sel)) {
          dialogsSeen.add(state.pagePath + '\n' + d.sel);
          await addFindings(state, analyzeDialog(d));
          // The dialog's own Tab order, focus and traps (a chat widget's, in its iframe): opened again, as Escape may have
          // closed it.
          if (!stopRequested && !await reach() && await replay(path)) await keyboard(state, true);
        }
      }
    }
  }
  if (sameLayout) skip(`${where}: ${sameLayout} more UI state${sameLayout > 1 ? 's' : ''} laid out like ones already checked (other records or pages) ${sameLayout > 1 ? 'weren\'t' : 'wasn\'t'} checked, such as after ${sameLayoutExample.replace(/^Click/, 'clicking')}`);
}

// The checkpoint: everything kept from one page to the next, as it stood after the last finished page. A page cut
// short by a stop isn't in it, so a resumed scan checks that page again from the start.
const checkpointFile = join(outDir, 'checkpoint.json');
const saveCheckpoint = done => {
  writeFileSync(checkpointFile + '.tmp', JSON.stringify({
    done, raw, shots, issueCount, shotKeys: [...shotKeys], layoutClicked: [...layoutClicked], dialogsSeen: [...dialogsSeen], idShapes: [...idShapes],
    pageMemory: [...pageMemory].map(([k, m]) => [k, { layouts: [...m.layouts], groupClicks: [...m.groupClicks] }]),
    facts: facts.map(f => ({ stateId: f.state.id, facts: f.facts })),
  }));
  renameSync(checkpointFile + '.tmp', checkpointFile);
};
let first = 0;
if (input.resume && existsSync(checkpointFile)) {
  const c = JSON.parse(readFileSync(checkpointFile, 'utf8'));
  Object.assign(raw, c.raw);
  for (const why of raw.skipped) skippedSet.add(why);
  shots = c.shots; issueCount = c.issueCount;
  for (const [k, v] of c.shotKeys) shotKeys.set(k, v);
  for (const k of c.layoutClicked) layoutClicked.add(k);
  for (const k of c.dialogsSeen) dialogsSeen.add(k);
  for (const [k, v] of c.idShapes) idShapes.set(k, v);
  for (const [k, m] of c.pageMemory) pageMemory.set(k, { layouts: new Map(m.layouts), groupClicks: new Map(m.groupClicks) });
  for (const f of c.facts) facts.push({ state: raw.states.find(s => s.id === f.stateId), facts: f.facts });
  first = c.done;
  progress(`Resuming at page ${first + 1} of ${targets.length}, ${first} already checked`);
}

let exitCode = 0, done = first;
try {
  await startContext();
  for (let i = first; i < targets.length; i++) {
    if (stopRequested) { raw.stopped = true; break; }
    const label = targets[i].view ? `${targets[i].path} › ${targets[i].view}` : targets[i].path;
    checking = { page: label, index: i + 1, total: targets.length };
    report(null);
    wentToSignIn = false;
    try { await scanPage(targets[i]); }
    catch (e) {
      // The browser closing ends the scan; anything else costs only this page.
      if (!browser.isConnected()) throw e;
      skip(`${targets[i].path}: the check failed (${plainError(e.message)})`);
      await startContext();
    }
    if (stopRequested) break;
    // An expired sign-in would skip every page left; the scan ends here instead, with this page not counted as done.
    if (signedIn && wentToSignIn && await sessionExpired()) { raw.sessionExpired = true; break; }
    done = i + 1;
    saveCheckpoint(done);
  }
  if (stopRequested) raw.stopped = true; // a stop during the last page cut it short too
  // The audit's checks that compare the pages checked: titles, and navigation, names and help kept the same.
  if (audit) {
    const { found, checked } = acrossPages(facts);
    for (const { state, finding } of found) state.results.push(...toResults([finding]));
    for (const f of facts) f.state.checked.push(...checked);
  }
} catch (e) {
  process.stderr.write(`Scan failed: ${plainError(e.message)}\n`);
  exitCode = 1;
} finally {
  raw.remaining = targets.length - done;
  writeFileSync(join(outDir, 'raw.json'), JSON.stringify(raw));
  await browser.close().catch(() => { });
  process.stdin.destroy();
}
process.stdout.write(JSON.stringify({ states: raw.states.length, issues: issueCount, stopped: raw.stopped }) + '\n');
process.exit(exitCode);
