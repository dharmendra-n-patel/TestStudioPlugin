// The checks scripts/a11y-scan.mjs runs on each page and UI state. Functions passed to page.evaluate run in the page,
// so they use only what INIT_SCRIPT puts on window.__ts, never variables from this module. Rule ids ("ts-…") must
// match the ts-scan skill's custom-rules.json, which holds their text and WCAG tags.

import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { mayChangeData } from './click-steps.mjs';

export const MAX_TABS = 150;
// Tabs that may leave focus on one element before it counts as stuck there: more than a date and time field has parts.
const MAX_SAME_STOP = 10;
const BACKWARD_JUMP_PX = 150;
const MAX_ORDER_REVIEWS_PER_PAGE = 3;

// Runs in every document before its own scripts: helpers for the checks, and a record of live-region changes (what
// a screen reader would announce) since the scan last read it.
export const INIT_SCRIPT = `(() => {
  const look = e => { const s = getComputedStyle(e); return [s.outlineStyle, s.outlineWidth, s.outlineColor, s.boxShadow, s.borderTopColor, s.borderBottomColor,
    s.borderTopWidth, s.borderBottomWidth, s.backgroundColor, s.color, s.textDecorationLine].join('|'); };
  // An id a framework made for this render (Blazor's id_<guid>, a component library's SP3-hCloswqqaU) names the element
  // only until the next render, so the path goes by position instead and stays the same from one state and scan to the
  // next. Generated: a GUID, or a part (between - _ : .) of 6 or more characters that isn't words written the way people
  // write them (projectName, ProjectName, HTMLParser, row12). Taking a written id for generated only costs readability.
  // Random ids can read as words (uMqwRKSfMU), so the scan also learns their shape by loading a page twice:
  // window.__tsShapes holds [prefix, length of the random part] for each id that changed ("SP3-", 10), which may carry a
  // fixed suffix after - or _ (SP3-3o-mnZYVX0-dialog-description).
  const generated = id => /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i.test(id)
    || (window.__tsShapes || []).some(([prefix, n]) => id.startsWith(prefix) && id.length >= prefix.length + n && /^([-_]|$)/.test(id.slice(prefix.length + n)))
    || id.split(/[-_:. ]/).some(p => p.length >= 6 && !/^(?:[a-z]+|[A-Z][a-z]+|[A-Z]{2,}(?![a-z]))+\\d*$/.test(p));
  // In a table row, grid row or listbox option the path goes by position too, never by a record's id, and names the
  // row's step (tr, or [role=row] or [role=option] on another element), so the scan can tell the same cell on every
  // row is one issue (issueKey in a11y-scan.mjs).
  const ROW = 'tr, [role=row], [role=option]';
  // With useIds false the path never stops at an id: where an element is, for comparing ids between two loads.
  // With renderedOnly it counts only siblings that are drawn in the page's flow: not a working selector (nth-of-type
  // counts the rest too) but the same element's same key when closed dialogs pile up before it, or one is open there.
  const rendered = n => (n.getClientRects().length > 0 || getComputedStyle(n).display === 'contents')
    && !n.matches('dialog, [role=dialog], [role=alertdialog], :has(> dialog, > [role=dialog], > [role=alertdialog])')
    && !/fixed|absolute/.test(getComputedStyle(n).position);
  const cssPath = (e, useIds = true, renderedOnly = false) => {
    const unique = n => useIds && n.id && !generated(n.id) && !n.closest(ROW) && document.querySelectorAll('#' + CSS.escape(n.id)).length === 1;
    const parts = [];
    for (let n = e; n && n.nodeType === 1 && n !== document.documentElement; n = n.parentElement) {
      if (unique(n)) { parts.unshift('#' + CSS.escape(n.id)); break; }
      let i = 1; for (let s = n.previousElementSibling; s; s = s.previousElementSibling) if (s.tagName === n.tagName && (!renderedOnly || rendered(s))) i++;
      const row = n.tagName !== 'TR' && n.matches('[role=row], [role=option]') ? '[role=' + n.getAttribute('role') + ']' : '';
      parts.unshift(n.tagName.toLowerCase() + row + ':nth-of-type(' + i + ')');
    }
    return parts.join(' > ');
  };
  // Markup as the scan keeps it: without the scan's own tags, Blazor's render markers (_bl_12) or attributes naming a
  // generated id, all of which change from one render to the next, so the same element reads the same in every state.
  const plain = s => s.replace(/ (data-ts-[a-z]+|_bl_\\d+)="[^"]*"/g, '')
    .replace(/ (id|for|aria-(?:labelledby|describedby|controls|owns|activedescendant|flowto)|data-[\\w-]+)="([^"]*)"/g, (m, a, v) => v.split(/\\s+/).some(generated) ? '' : m)
    .replace(/\\s+/g, ' ');
  const html = e => plain(e.outerHTML).slice(0, 300);
  // checkVisibility() also catches what a box test misses: the content of a closed <details>, which keeps its layout
  // boxes but isn't rendered (content-visibility: hidden).
  const visible = e => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(e).visibility !== 'hidden' && (!e.checkVisibility || e.checkVisibility()); };
  // Visually hidden on purpose (the "sr-only" pattern): text for screen readers, never meant to be seen.
  const srOnly = (e, s) => { const r = e.getBoundingClientRect(); return r.width <= 1 || r.height <= 1 || /rect\\(0/.test(s.clip) || /inset\\(50%/.test(s.clipPath); };
  const FOCUSABLE = 'a[href], button, input:not([type=hidden]), select, textarea, summary, iframe, [tabindex]:not([tabindex="-1"]), [contenteditable=""], [contenteditable=true]';
  window.__ts = { look, cssPath, generated, ROW, plain, html, visible, srOnly, FOCUSABLE };

  window.__tsLive = [];
  const regionOf = n => { const e = n.nodeType === 1 ? n : n.parentElement; return e && e.closest('[aria-live]:not([aria-live="off"]), [role=status], [role=alert], [role=log], output'); };
  const watch = () => new MutationObserver(ms => {
    for (const m of ms) {
      const region = regionOf(m.target); if (!region) continue;
      const text = (region.innerText || region.textContent || '').replace(/\\s+/g, ' ').trim(); if (!text) continue;
      const politeness = region.getAttribute('aria-live') || (region.getAttribute('role') === 'alert' ? 'assertive' : 'polite');
      const last = window.__tsLive[window.__tsLive.length - 1];
      if (!last || last.text !== text) window.__tsLive.push({ text: text.slice(0, 300), politeness });
    }
  }).observe(document.documentElement, { childList: true, subtree: true, characterData: true });
  if (document.documentElement) watch(); else document.addEventListener('DOMContentLoaded', watch);
})();`;

/** Live-region text since the last read, cleared as it's read. */
export const readLive = page => page.evaluate(() => { const l = window.__tsLive || []; window.__tsLive = []; return l; }).catch(() => []);

const urlOf = f => { try { return new URL(f.url()); } catch { return null; } };

/**
 * The documents the checks look at: the page and its iframes from the app's own host (any port: a chat widget served by
 * another local app), as axe checks them, that can be reached (shown, not aria-hidden, inert or behind a modal
 * <dialog>), nested ones included; not third-party embeds. Each with its selector prefix, as axe writes iframe hops
 * ("#chat | "), the selectors of the iframes leading to it (a click step's frame), and where its document's (0, 0) is in
 * the page's document.
 */
export async function appFrames(page) {
  const main = page.mainFrame(), host = urlOf(main)?.hostname;
  const out = [{ frame: main, prefix: '', chain: [], x: 0, y: 0 }];
  const visit = async parent => {
    for (const frame of parent.frame.childFrames()) {
      if (urlOf(frame)?.hostname !== host) continue;
      const el = await frame.frameElement().catch(() => null);
      if (!el) continue;
      const at = await el.evaluate(e => {
        const modal = document.querySelector('dialog:modal');
        if (e.closest('[aria-hidden="true"], [inert]') || !window.__ts.visible(e) || (modal && !modal.contains(e))) return null;
        const r = e.getBoundingClientRect();
        return { sel: window.__ts.cssPath(e), x: r.left + e.clientLeft + scrollX, y: r.top + e.clientTop + scrollY };
      }).catch(() => null);
      await el.dispose();
      const scroll = at && await frame.evaluate(() => window.__ts ? [scrollX, scrollY] : null).catch(() => null);
      if (!scroll) continue;
      const f = { frame, prefix: parent.prefix + at.sel + ' | ', chain: [...parent.chain, at.sel], x: parent.x + at.x - scroll[0], y: parent.y + at.y - scroll[1] };
      out.push(f);
      await visit(f);
    }
  };
  await visit(out[0]);
  return out;
}

/** fn run in each of appFrames' documents: [{ ...frame, value }]. The page's failure throws; an iframe's is skipped. */
export async function inFrames(page, fn, arg) {
  const out = [];
  for (const f of await appFrames(page)) {
    const value = f.prefix ? await f.frame.evaluate(fn, arg).catch(() => undefined) : await f.frame.evaluate(fn, arg);
    if (value !== undefined) out.push({ ...f, value });
  }
  return out;
}

/** Findings from inFrames, their selectors (`keys`) written through the iframe and their rects moved into the page's document. */
export const fromFrames = (per, keys = ['target']) => per.flatMap(f => f.value.map(x => {
  const y = { ...x };
  for (const k of keys) if (y[k]) y[k] = f.prefix + y[k];
  if (y.rect) y.rect = { ...y.rect, x: y.rect.x + f.x, y: y.rect.y + f.y };
  return y;
}));

/**
 * Where focus is: the innermost of the app's documents holding it ({ frame, prefix }), and whether it's on that
 * document itself (body) rather than an element. A third-party iframe holding focus counts as an element of the page.
 */
export async function focusedDoc(page) {
  const main = page.mainFrame(), host = urlOf(main)?.hostname;
  let frame = main, prefix = '';
  for (let i = 0; i < 5; i++) {
    const s = await frame.evaluate(() => {
      const e = document.activeElement;
      return { body: !e || e === document.body || e === document.documentElement, sel: e?.tagName === 'IFRAME' ? window.__ts.cssPath(e) : null };
    });
    if (!s.sel) return { frame, prefix, body: s.body };
    const h = await frame.evaluateHandle(() => document.activeElement);
    const child = await h.asElement()?.contentFrame().catch(() => null);
    await h.dispose();
    if (!child || urlOf(child)?.hostname !== host || !await child.evaluate(() => !!window.__ts).catch(() => false)) return { frame, prefix, body: false };
    frame = child; prefix += s.sel + ' | ';
  }
  return { frame, prefix, body: false };
}

/**
 * Lets axe check inside the page's iframes from the app's own host (any port: a chat widget served by another local
 * app), not third-party embeds. axe answers only same-origin frames running its own version, so each such frame gets
 * our axe again when the app loaded another one, and every frame involved allows the others' origins.
 */
async function shareAxeWithFrames(page) {
  const main = page.mainFrame(), host = urlOf(main)?.hostname;
  const frames = page.frames().filter(f => f !== main && urlOf(f)?.hostname === host);
  if (!frames.length) return;
  const version = await main.evaluate(() => window.axe?.version).catch(() => null);
  if (!version) return;
  const origins = [...new Set([main, ...frames].map(f => urlOf(f).origin))];
  for (const frame of frames) {
    if (await frame.evaluate(() => window.axe?.version).catch(() => null) !== version) {
      axeSource ??= readFileSync(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8');
      await frame.evaluate(axeSource).catch(() => { });
    }
  }
  for (const frame of [main, ...frames]) await frame.evaluate(o => window.axe?.configure({ allowedOrigins: o }), origins).catch(() => { });
}
let axeSource;

/** axe-core on the whole document and its iframes from the app's host: violations, incomplete (needs review) and the rules that passed. */
export async function runAxe(page, tags) {
  await shareAxeWithFrames(page);
  return page.evaluate(async tags => {
    if (!window.axe) return { missing: true };
    const r = await axe.run(document, { runOnly: { type: 'tag', values: tags }, resultTypes: ['violations', 'incomplete'], elementRef: true });
    // Shadow DOM hops are " >>> ", iframe hops " | ". The selector of an element in a row, or through a generated id,
    // is written as the app's own checks write it (cssPath), when the element is in this document.
    const { cssPath, generated, ROW } = window.__ts;
    const target = n => {
      const t = n.target.map(p => Array.isArray(p) ? p.join(' >>> ') : p).join(' | '), e = n.element;
      const ids = (t.match(/#(?:\\.|[\w-])+/g) || []).map(x => x.slice(1).replace(/\\/g, ''));
      return e && e.getRootNode() === document && (ids.some(generated) || e.closest(ROW)) ? cssPath(e) : t;
    };
    const rule = (x, review) => ({ id: x.id, review, impact: x.impact, help: x.help, description: x.description, helpUrl: x.helpUrl, tags: x.tags,
      nodes: x.nodes.slice(0, 100).map(n => ({ target: target(n), html: window.__ts.plain(n.html).slice(0, 600), impact: n.impact,
        summary: n.failureSummary || [...n.any, ...n.all, ...n.none].map(c => c.message).join('\n') })) });
    return { version: axe.version, missing: false,
      results: [...r.violations.map(x => rule(x, false)), ...r.incomplete.map(x => rule(x, true))],
      passes: r.passes.map(p => ({ id: p.id, tags: p.tags })) };
  }, tags);
}

/**
 * Settles what axe left to review, other than text contrast (pixelContrast measures that), by looking at the element
 * in its page, iframe or shadow root. Each verdict is 'pass' (the node is dropped; a rule left with no node counts as
 * passed), 'fail' (it stays to review, saying what the check found) or null (it stays to review as axe said):
 * - aria-valid-attr-value: aria-labelledby and aria-describedby IDs must be in the element's document or shadow root;
 *   aria-controls on a control with aria-haspopup passes when its IDs are; otherwise a button whose name doesn't
 *   look like it changes data is clicked, and passes when the IDs are there once it opens (it's closed again with
 *   Escape, or a second click); an empty aria-checked fails on a role that needs it. An invalid
 *   aria-current stays to review (axe would list it under this same message).
 * - aria-prohibited-attr: a name (aria-label or aria-labelledby) on a div or span with no role fails: it has nothing
 *   to name, and screen readers leave it out.
 * - th-has-data-cells: a table passes when it has no data rows (an empty table) or every header has a cell in its
 *   column (or row), even an empty one; it fails when a header has none.
 * - link-in-text-block: a link in text passes when it's underlined or bordered, bolder, or its color has 3:1 against
 *   the text around it; otherwise it fails.
 * - bypass: the page passes with a main landmark, a heading or a skip link to an element that exists; otherwise it fails.
 * - empty-table-header (an issue, not a review item: axe wants visible text): a header passes when screen readers have
 *   a name for it, from aria-label or aria-labelledby, or text in it (visually hidden too, such as rvt-sr-only, or an
 *   image's alt) that isn't hidden from them; otherwise it stays as axe reported it.
 * Changes axe's { results, passes } in place.
 */
export async function verifyAxe(page, axe) {
  for (const r of axe.results.filter(r => VERIFY.has(r.id) && (r.review || r.id === 'empty-table-header'))) {
    const kept = [];
    for (const n of r.nodes) {
      const v = await verifyNode(page, r.id, n.target).catch(() => null);
      if (v?.verdict === 'pass') continue;
      if (v?.verdict === 'fail' && r.review) n.summary += '\nChecked in the page: ' + v.summary;
      kept.push(n);
    }
    r.nodes = kept;
    if (!kept.length && !axe.passes.some(p => p.id === r.id)) axe.passes.push({ id: r.id, tags: r.tags });
  }
  axe.results = axe.results.filter(r => r.nodes.length);
}
const VERIFY = new Set(['aria-valid-attr-value', 'aria-prohibited-attr', 'th-has-data-cells', 'link-in-text-block', 'bypass', 'empty-table-header']);

async function verifyNode(page, rule, target) {
  const at = await targetFrame(page, target);
  if (!at) return null;
  if (rule === 'bypass') return at.frame.frame.evaluate(() => {
    const ok = document.querySelector('main, [role=main], h1, h2, h3, h4, h5, h6, [role=heading]') ||
      [...document.querySelectorAll('a[href^="#"]')].slice(0, 3).some(a => a.getAttribute('href').length > 1 && document.getElementById(decodeURIComponent(a.getAttribute('href').slice(1))));
    return ok ? { verdict: 'pass' } : { verdict: 'fail', summary: 'The page has no skip link to its content, no main landmark and no headings, so keyboard and screen reader users can\'t skip what repeats on every page. Add a <main> element (or a skip link to it) and headings.' };
  });
  const el = (await at.frame.frame.evaluateHandle(findTarget, at.sel).catch(() => null))?.asElement();
  if (!el) return null;
  try {
    return await el.evaluate((e, rule) => {
      const pass = { verdict: 'pass' }, fail = summary => ({ verdict: 'fail', summary });
      const root = e.getRootNode(), ids = a => (e.getAttribute(a) || '').trim().split(/\s+/).filter(Boolean);
      const missing = a => ids(a).filter(id => !root.getElementById?.(id));
      const role = (e.getAttribute('role') || '').trim().split(/\s+/)[0];

      if (rule === 'aria-valid-attr-value') {
        const current = e.getAttribute('aria-current');
        if (current !== null && !['page', 'step', 'location', 'date', 'time', 'true', 'false', ''].includes(current.trim())) return null;
        const problems = [];
        for (const a of ['aria-labelledby', 'aria-describedby']) {
          const m = missing(a);
          if (m.length) problems.push(`${a} points to ${m.map(id => `"${id}"`).join(', ')}, which ${m.length > 1 ? 'aren\'t' : 'isn\'t'} in this page${root === document ? '' : '\'s shadow root'}, so that text isn't announced.`);
        }
        const checkedRoles = ['checkbox', 'radio', 'switch', 'menuitemcheckbox', 'menuitemradio'];
        if (e.getAttribute('aria-checked')?.trim() === '' && checkedRoles.includes(role) && !(e.tagName === 'INPUT' && /^(checkbox|radio)$/i.test(e.type)))
          problems.push(`aria-checked is empty on a ${role}, so screen readers don't announce whether it's checked. Set it to "true" or "false".`);
        if (problems.length) return fail(problems.join('\n'));
        const popup = !['false', null].includes(e.getAttribute('aria-haspopup'));
        if (!popup || !missing('aria-controls').length) return pass;
        const button = e.tagName === 'BUTTON' ? e.type !== 'submit' || !e.form : e.getAttribute('role') === 'button' && !e.closest('a[href]');
        return button ? { verdict: null, open: (e.getAttribute('aria-label') || e.innerText || '').trim() } : null;
      }

      if (rule === 'aria-prohibited-attr') {
        if (role || !/^(DIV|SPAN)$/.test(e.tagName)) return null;
        const named = ['aria-label', 'aria-labelledby'].filter(a => e.hasAttribute(a));
        return named.length ? fail(`${named.join(' and ')} on a <${e.tagName.toLowerCase()}> with no role names nothing, so screen readers don't announce it. Give the element a role that takes a name (such as region or group), or put the text in the page.`) : null;
      }

      if (rule === 'th-has-data-cells') {
        // axe names the table; each of its headers is checked.
        const table = e.closest('table');
        if (!table) return null;
        const rows = [...table.rows].filter(r => r.closest('table') === table);
        const data = rows.filter(r => [...r.cells].some(c => c.tagName === 'TD'));
        if (!data.length) return pass;
        const col = c => { let i = 0; for (const x of c.parentElement.cells) { if (x === c) return i; i += x.colSpan || 1; } return -1; };
        const empty = [];
        for (const th of rows.flatMap(r => [...r.cells].filter(c => c.tagName === 'TH'))) {
          if (e.tagName === 'TH' && th !== e) continue;
          const row = th.parentElement, rowCells = [...row.cells].some(c => c.tagName === 'TD');
          const isRowHeader = th.scope === 'row' || th.getAttribute('role') === 'rowheader' || (th.scope !== 'col' && rowCells);
          const start = col(th), end = start + (th.colSpan || 1);
          const ok = isRowHeader ? rowCells : data.some(r => [...r.cells].some(c => { const s = col(c); return s < end && s + (c.colSpan || 1) > start; }));
          if (!ok) empty.push(`“${th.textContent.trim().slice(0, 40)}”`);
        }
        return !empty.length ? pass : fail(`No data cell is in the ${empty.length > 1 ? 'columns (or rows) of the headers' : 'column (or row) of the header'} ${empty.join(', ')}, so ${empty.length > 1 ? 'they head' : 'it heads'} nothing. Remove ${empty.length > 1 ? 'them' : 'it'}, or add the cells.`);
      }

      if (rule === 'empty-table-header') {
        const named = (e.getAttribute('aria-label') || '').trim() ||
          ids('aria-labelledby').map(id => root.getElementById?.(id)?.textContent || '').join('').trim();
        if (named) return pass;
        const heard = n => {
          if (n.nodeType === 3) return n.textContent.trim() !== '';
          if (n.nodeType !== 1 || n.getAttribute('aria-hidden') === 'true') return false;
          const st = getComputedStyle(n);
          if (st.display === 'none' || st.visibility === 'hidden') return false;
          if (n.tagName === 'IMG') return !!(n.getAttribute('alt') || '').trim();
          return !!(n.getAttribute('aria-label') || '').trim() || [...n.childNodes].some(heard);
        };
        return [...e.childNodes].some(heard) ? pass : null;
      }

      if (rule === 'link-in-text-block') {
        const s = getComputedStyle(e);
        if (/underline/.test(s.textDecorationLine) || parseFloat(s.borderBottomWidth) > 0 && s.borderBottomStyle !== 'none') return pass;
        let block = e.parentElement;
        while (block && getComputedStyle(block).display.startsWith('inline')) block = block.parentElement;
        if (!block) return null;
        const b = getComputedStyle(block);
        if ((+s.fontWeight >= 600) !== (+b.fontWeight >= 600)) return pass;
        const rgb = c => (c.match(/[\d.]+/g) || []).slice(0, 3).map(Number);
        const lum = c => rgb(c).map(v => (v /= 255) <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4).reduce((t, v, i) => t + v * [0.2126, 0.7152, 0.0722][i], 0);
        const [l1, l2] = [lum(s.color), lum(b.color)], ratio = (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
        return ratio >= 3 ? pass : fail(`The link is told from the text around it by color alone, and its color has only ${ratio.toFixed(2)}:1 against that text, where 3:1 is needed. Underline the link, or darken or lighten it.`);
      }
      return null;
    }, rule).then(v => v?.open !== undefined ? openPopup(page, el, v.open) : v);
  } finally { await el.dispose(); }
}

// Opens a popup button to see whether what its aria-controls names is there once open, then closes it again.
async function openPopup(page, el, name) {
  if (mayChangeData(name)) return null;
  const url = page.url();
  await el.click({ timeout: 2000 });
  await page.waitForTimeout(300);
  const there = await el.evaluate(e => { const root = e.getRootNode(); return (e.getAttribute('aria-controls') || '').trim().split(/\s+/).every(id => root.getElementById(id)); }).catch(() => false);
  if (page.url() === url && await el.evaluate(e => e.getAttribute('aria-expanded') === 'true').catch(() => false)) {
    await page.keyboard.press('Escape');
    await page.waitForTimeout(150);
    if (await el.evaluate(e => e.getAttribute('aria-expanded') === 'true').catch(() => false)) await el.click({ timeout: 2000 }).catch(() => { });
  }
  return there ? { verdict: 'pass' } : null;
}

/**
 * The Accessibility Test Framework's clickable-area checks, for the web: targets under 44 px (axe checks WCAG's 24),
 * elements that look clickable but aren't controls, and links with one name and different destinations. In the page
 * and the app's iframes (appFrames).
 */
export async function runScannerChecks(page) {
  const per = await inFrames(page, () => {
    const { cssPath, html, visible, srOnly } = window.__ts;
    const results = [];
    const add = (id, review, nodes) => { if (nodes.length) results.push({ id, review, nodes: nodes.slice(0, 50) }); };
    const CONTROL = 'a[href], button, input:not([type=hidden]), select, textarea, summary, [role=button], [role=link], [role=checkbox], [role=radio], ' +
      '[role=switch], [role=tab], [role=menuitem], [role=option], [role=combobox], [role=slider]';

    const small = [];
    for (const e of document.querySelectorAll(CONTROL)) {
      if (!visible(e) || e.closest('[aria-hidden="true"], [inert]')) continue;
      // A label enlarges a checkbox's target; a link inside a sentence is exempt (WCAG 2.5.8's inline exception).
      if (e.labels && e.labels.length) continue;
      if (e.tagName === 'A' && getComputedStyle(e).display === 'inline' && [...(e.parentElement?.childNodes || [])].some(n => n.nodeType === 3 && n.textContent.trim())) continue;
      const r = e.getBoundingClientRect();
      if ((r.width < 44 || r.height < 44) && r.width >= 24 && r.height >= 24)
        small.push({ target: cssPath(e), html: html(e), summary: `The target is ${Math.round(r.width)} by ${Math.round(r.height)} px; 44 by 44 px is recommended for touch.` });
    }
    add('ts-target-size-advisory', false, small);

    const fake = [];
    for (const e of document.body.querySelectorAll('*')) {
      if (e.matches(CONTROL + ', label, option, [role], [tabindex], html, body') || e.closest(CONTROL + ', label, [aria-hidden="true"]')) continue;
      const pointer = getComputedStyle(e).cursor === 'pointer' && getComputedStyle(e.parentElement).cursor !== 'pointer';
      if (!(pointer || e.hasAttribute('onclick')) || !visible(e) || e.querySelector(CONTROL)) continue;
      fake.push({ target: cssPath(e), html: html(e), summary: (pointer ? 'It shows a pointer cursor' : 'It has a click handler') +
        ' but is a plain <' + e.tagName.toLowerCase() + '> with no role or tabindex. Use a <button> or <a href>, or add the role, tabindex="0" and key handling.' });
    }
    add('ts-clickable-no-role', false, fake);

    const byName = new Map();
    for (const a of document.querySelectorAll('a[href]')) {
      if (!visible(a)) continue;
      const name = (a.getAttribute('aria-label') || a.innerText || '').replace(/\s+/g, ' ').trim().toLowerCase();
      if (!name) continue;
      (byName.get(name) || byName.set(name, []).get(name)).push(a);
    }
    // One finding per name, on its first element, keyed by the name (sameName: its markup isn't part of the key), so
    // a control repeated in every card or chat answer is one item, not one per copy and per state.
    const dup = [];
    // What a screen reader user hears around a control: its description, and the label of the row, list item, card,
    // region, dialog or fieldset it's in (a row or list item with no label: its text). Controls of one name that
    // this tells apart (an "Edit" in each row) are clear in context (2.4.4, 2.4.6), so they aren't reported.
    const textOf = ids => (ids || '').split(/\s+/).filter(Boolean).map(id => document.getElementById(id)?.innerText || '').join(' ');
    const context = e => {
      const c = e.closest('tr, [role=row], li, [role=listitem], article, [role=article], dialog, [role=dialog], fieldset, [role=region], [role=group], section[aria-label], section[aria-labelledby]');
      const own = c && (c.getAttribute('aria-label') || textOf(c.getAttribute('aria-labelledby')) ||
        c.querySelector(':scope > legend, :scope > caption, h1, h2, h3, h4, h5, h6, [role=heading]')?.innerText ||
        (c.matches('tr, [role=row], li, [role=listitem]') ? c.innerText : ''));
      return ((own || '') + ' ' + textOf(e.getAttribute('aria-describedby'))).replace(/\s+/g, ' ').trim().toLowerCase();
    };
    const apart = list => { const keys = list.map(context); return keys.every(Boolean) && new Set(keys).size === list.length; };
    const once = (kind, name, list, text) => apart(list) || dup.push({ target: cssPath(list[0]), html: html(list[0]), key: `${kind} named "${name}"`, sameName: true,
      summary: text + ' This is the first of them.' });
    for (const [name, links] of byName) {
      const places = new Set(links.map(a => a.href.split('#')[0])).size;
      if (places < 2) continue;
      once('links', name, links, `${links.length} links are named "${name}" but go to ${places} different places.`);
    }
    // Menu and disclosure buttons with one name that open different things (a header's "System" menu and an account menu
    // whose hidden text was copied from it). What each opens: aria-controls, or a library's own toggle attribute.
    const toggles = new Map();
    for (const b of document.querySelectorAll('button, [role=button]')) {
      if (!visible(b) || !b.matches('[aria-expanded], [aria-haspopup]:not([aria-haspopup=false])')) continue;
      const by = (b.getAttribute('aria-labelledby') || '').split(/\s+/).map(id => document.getElementById(id)?.innerText || '').join(' ');
      const name = (b.getAttribute('aria-label') || by || b.innerText || '').replace(/\s+/g, ' ').trim().toLowerCase();
      if (!name) continue;
      (toggles.get(name) || toggles.set(name, []).get(name)).push(b);
    }
    const opens = b => b.getAttribute('aria-controls') || [...b.attributes].find(a => /^data-.*toggle/.test(a.name) && a.value)?.value || b;
    for (const [name, list] of toggles) {
      const targets = new Set(list.map(opens));
      if (targets.size < 2) continue;
      once('buttons', name, list, `${list.length} buttons are named "${name}" but open ${targets.size} different menus or panels.`);
    }
    add('ts-duplicate-name', true, dup);

    // Fields a sighted user sees no label for: named only by aria-label, a visually hidden <label> (sr-only), title or
    // a placeholder (a field named by nothing is axe's "label" rule). The name is taken in the accessible-name order, and
    // the message says which one it is, so a hidden label isn't reported as missing. A button just after the field (a
    // search box and its Search button) may serve as its label (WCAG technique G167), so those are for a person to judge.
    const shown = n => visible(n) && !srOnly(n, getComputedStyle(n)) && !!(n.innerText || '').trim();
    const unlabelled = [], judge = [];
    for (const e of document.querySelectorAll('input:not([type=hidden]):not([type=button]):not([type=submit]):not([type=reset]):not([type=image]), select, textarea, ' +
      '[role=textbox], [role=searchbox], [role=combobox], [role=spinbutton], [role=slider]')) {
      if (!visible(e) || e.disabled || e.closest('[aria-hidden="true"], [inert]')) continue;
      if ([...(e.labels || [])].some(shown)) continue;
      const labelledBy = (e.getAttribute('aria-labelledby') || '').split(/\s+/).map(id => id && document.getElementById(id)).filter(Boolean);
      if (labelledBy.some(shown)) continue;
      const attr = a => (e.getAttribute(a) || '').trim();
      const hiddenLabel = [...(e.labels || [])].map(l => l.textContent).join(' ').trim();
      const [by, text] = labelledBy.length ? ['aria-labelledby, pointing at hidden text', labelledBy.map(l => l.textContent).join(' ')]
        : attr('aria-label') ? ['aria-label', attr('aria-label')]
        : hiddenLabel ? ['a visually hidden <label>', hiddenLabel]
        : attr('title') ? ['title', attr('title')]
        : attr('placeholder') ? ['placeholder', attr('placeholder')]
        : [];
      const name = (text || '').replace(/\s+/g, ' ').trim();
      if (!name) continue;
      const box = e.parentElement?.parentElement || e.parentElement;
      const button = [...box.querySelectorAll('button, input[type=submit], input[type=button], [role=button]')]
        .find(b => visible(b) && (e.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING));
      const placeholder = attr('placeholder');
      const summary = by === 'placeholder'
        ? `Its only label is the placeholder "${name}", which disappears once something is typed.`
        : `It is named "${name}" (${by}), so screen readers announce it, but no label is shown.` +
          (placeholder ? ` The only visible cue is the placeholder "${placeholder}", which disappears once something is typed.` : '');
      (button ? judge : unlabelled).push({ target: cssPath(e), html: html(e),
        summary: button ? `${summary} The button "${(button.innerText || button.value || button.getAttribute('aria-label') || '').trim()}" after it may serve as its label; check that its purpose is clear without one.` : summary });
    }
    add('ts-visible-label', false, unlabelled);
    add('ts-visible-label', true, judge);

    // Landmarks a screen reader lists by kind and name: two navigations need names that tell them apart.
    const KINDS = { navigation: 'navigation', complementary: 'complementary', search: 'search', region: 'region' };
    const kindOf = e => KINDS[e.getAttribute('role')] || ({ NAV: 'navigation', ASIDE: 'complementary', SEARCH: 'search' })[e.tagName]
      || (e.tagName === 'SECTION' && (e.getAttribute('aria-label') || '').trim() || e.tagName === 'SECTION' && e.hasAttribute('aria-labelledby') ? 'region' : '');
    const landmarkName = e => ((e.getAttribute('aria-labelledby') || '').split(/\s+/).map(id => (id && document.getElementById(id)?.textContent) || '').join(' ').trim()
      || e.getAttribute('aria-label') || '').replace(/\s+/g, ' ').trim();
    const byKind = new Map();
    for (const e of document.querySelectorAll('nav, aside, search, section[aria-label], section[aria-labelledby], [role=navigation], [role=complementary], [role=search], [role=region]')) {
      if (!visible(e) || e.closest('[aria-hidden="true"], [inert]')) continue;
      // An <aside> inside an article or section is no landmark.
      if (e.tagName === 'ASIDE' && !e.hasAttribute('role') && e.parentElement?.closest('article, section, aside, nav')) continue;
      const kind = kindOf(e);
      if (kind) (byKind.get(kind) || byKind.set(kind, []).get(kind)).push(e);
    }
    const landmarks = [];
    for (const [kind, list] of byKind) {
      if (list.length < 2) continue;
      const names = list.map(landmarkName);
      list.forEach((e, i) => {
        const same = names[i] && names.filter(n => n.toLowerCase() === names[i].toLowerCase()).length;
        if (names[i] && same < 2) return;
        landmarks.push({ target: cssPath(e), html: html(e).slice(0, 200), summary: names[i]
          ? `${same} of the page's ${list.length} ${kind} landmarks are named "${names[i]}".`
          : `One of the page's ${list.length} ${kind} landmarks has ${e.hasAttribute('aria-label') ? 'an empty name (aria-label="")' : 'no name'}.` });
      });
    }
    add('ts-landmark-name', false, landmarks);
    return results;
  });
  // One result per rule, its nodes from every document.
  const by = new Map();
  for (const f of per) for (const r of f.value) {
    const key = r.id + '|' + r.review;
    if (!by.has(key)) by.set(key, { ...r, nodes: [] });
    by.get(key).nodes.push(...fromFrames([{ ...f, value: r.nodes }], ['target', 'key']));
  }
  return [...by.values()];
}

/**
 * The UI check's look at text, in document coordinates so it can be boxed on a full-page screenshot: text cut off by
 * a box that hides overflow (or ends in an ellipsis), text drawn over other text, and lines over 100 characters. In
 * the page and the app's iframes, whose boxes are moved to where the iframe shows them.
 */
export async function textCheck(page, { lineLength = false } = {}) {
  const per = await inFrames(page, lineLength => {
    const { cssPath, html, visible, srOnly } = window.__ts;
    const out = { clipped: [], overlap: [], long: [] };
    const doc = r => ({ x: r.left + scrollX, y: r.top + scrollY, w: r.width, h: r.height });
    // The element's own text only: its child elements are checked themselves, and one hidden for screen readers (a
    // 1px "(opens in new tab)" whose words wrap down past the box) is never drawn.
    const textRect = e => {
      let u = null;
      for (const n of e.childNodes) {
        if (n.nodeType !== 3 || !n.textContent.trim()) continue;
        const range = document.createRange(); range.selectNodeContents(n);
        const r = range.getBoundingClientRect();
        u = u ? { left: Math.min(u.left, r.left), top: Math.min(u.top, r.top), right: Math.max(u.right, r.right), bottom: Math.max(u.bottom, r.bottom) } : r;
      }
      return u;
    };
    // Kept where it's never drawn until focused, like a skip link at top: -96px: above or left of the page, or fixed
    // outside the viewport. Its text overlaps nothing (scrolled content passes the same viewport spot).
    const offScreen = e => {
      const r = e.getBoundingClientRect();
      if (r.right + scrollX <= 0 || r.bottom + scrollY <= 0) return true;
      if (r.bottom > 0 && r.right > 0 && r.top < innerHeight && r.left < innerWidth) return false;
      for (let n = e; n && n !== document.body; n = n.parentElement) if (getComputedStyle(n).position === 'fixed') return true;
      return false;
    };
    // Inside a visually hidden wrapper (the sr-only pattern on a parent, as in <div class="sr-only"><table>): a table
    // won't shrink to 1px itself, so its cells keep their size but are clipped away and never drawn.
    const clippedAway = e => {
      for (let n = e.parentElement; n && n !== document.body; n = n.parentElement) {
        const s = getComputedStyle(n);
        if (/rect\(0/.test(s.clip) || /inset\(50%/.test(s.clipPath)) return true;
        const r = n.getBoundingClientRect();
        if ((r.width <= 1 || r.height <= 1) && /hidden|clip/.test(s.overflowX + s.overflowY)) return true;
      }
      return false;
    };
    // The fixed or sticky box (a non-modal dialog, a sticky header) drawn opaquely at a viewport point, or null. Text
    // under it is covered, not overlapped: it scrolls out from under the box, or the box closes. Only in the viewport.
    const opaque = s => s.backgroundImage !== 'none' || /^rgb\(/.test(s.backgroundColor) || /^rgba\(.*,\s*1\)$/.test(s.backgroundColor);
    // The open popup (positioned, opaque, controlled by an expanded toggle) an element is in, or null.
    const popupOf = e => {
      for (let n = e; n && n !== document.body; n = n.parentElement) {
        if (!n.id) continue;
        const s = getComputedStyle(n);
        if ((s.position === 'absolute' || s.position === 'fixed') && opaque(s) &&
          document.querySelector(`[aria-expanded="true"][aria-controls~="${CSS.escape(n.id)}"]`)) return n;
      }
      return null;
    };
    const overlayAt = (x, y) => {
      if (x < 0 || y < 0 || x >= innerWidth || y >= innerHeight) return null;
      let painted = false;
      for (let n = document.elementFromPoint(x, y); n && n !== document.body; n = n.parentElement) {
        const s = getComputedStyle(n);
        if (opaque(s)) painted = true;
        // An open popup (a dropdown menu, a listbox: positioned and controlled by an expanded toggle) also covers
        // what is under it on purpose, until it closes.
        const popup = s.position === 'absolute' && n.id && document.querySelector(`[aria-expanded="true"][aria-controls~="${CSS.escape(n.id)}"]`);
        if (s.position === 'fixed' || s.position === 'sticky' || popup) return painted ? n : null;
      }
      return null;
    };
    const els = [];
    for (const e of document.body.querySelectorAll('*')) {
      if (/^(SCRIPT|STYLE|NOSCRIPT|TEMPLATE|svg|SVG|OPTION)$/.test(e.tagName)) continue;
      if (![...e.childNodes].some(n => n.nodeType === 3 && n.textContent.trim())) continue;
      // Inert content is the page behind an open modal dialog: the dialog is drawn over it on purpose.
      if (!visible(e) || e.closest('[aria-hidden="true"], [inert]')) continue;
      if (srOnly(e, getComputedStyle(e)) || clippedAway(e)) continue;
      if (offScreen(e)) continue;
      els.push(e);
      if (els.length >= 800) break;
    }
    const seen = new Set();
    for (const e of els) {
      const t = textRect(e);
      for (let n = e, i = 0; n && n !== document.body && i < 4; n = n.parentElement, i++) {
        const s = getComputedStyle(n);
        const hides = /hidden|clip/.test(s.overflowX) || /hidden|clip/.test(s.overflowY);
        if (!hides && s.textOverflow !== 'ellipsis') continue;
        const c = n.getBoundingClientRect();
        if (c.width < 2 || c.height < 2) break;
        const ellipsis = s.textOverflow === 'ellipsis' && n.scrollWidth > n.clientWidth + 1;
        // Per axis: a box with overflow-x hidden but overflow-y auto (a chat window) scrolls to text below it.
        const hx = /hidden|clip/.test(s.overflowX), hy = /hidden|clip/.test(s.overflowY);
        const cut = (hx && (t.right > c.right + 2 || t.left < c.left - 2)) || (hy && t.bottom > c.bottom + 2);
        if ((ellipsis || cut) && !seen.has(n)) {
          seen.add(n);
          // The whole text kept in a title or accessible name (on the box or a control around it): still to review,
          // since a title shows only on hover, but not an issue.
          const full = (n.innerText || '').replace(/\s+/g, ' ').trim().toLowerCase();
          const kept = full && [n, n.closest('a, button, [role=button], [role=link], td, th, [role=cell], [role=gridcell]')].some(x => x &&
            ['title', 'aria-label'].some(a => (x.getAttribute(a) || '').replace(/\s+/g, ' ').trim().toLowerCase().includes(full)));
          out.clipped.push({ target: cssPath(n), html: html(n), rect: doc(c), review: !!kept,
            summary: (ellipsis ? 'The text ends in an ellipsis: "' + (n.innerText || '').trim().slice(0, 80) + '"' : 'The text runs past the edge of a box that hides overflow, so part of it is cut off.') +
              (kept ? ' Its whole text is in its title or accessible name; check that people who can\'t hover (keyboard, touch) can read it too.' : '') });
        }
        break;
      }
    }
    // Each line of each element's own text, compared line by line: a wrapped inline element's bounding box spans
    // its neighbours, so whole-element boxes would report text that only sits beside other text.
    // Lines outside the boxes that clip them (overflow other than visible on the element or an ancestor) are never
    // drawn there: a line-clamped paragraph keeps rects for the lines it hides, and so does text scrolled out of view.
    const clipOf = e => {
      let c = null;
      for (let n = e; n && n !== document.body; n = n.parentElement) {
        const s = getComputedStyle(n);
        if (s.overflowX === 'visible' && s.overflowY === 'visible') continue;
        const r = n.getBoundingClientRect();
        c = c ? { left: Math.max(c.left, r.left), top: Math.max(c.top, r.top), right: Math.min(c.right, r.right), bottom: Math.min(c.bottom, r.bottom) } : r;
      }
      return c;
    };
    const hidden = (r, c) => c && (r.top >= c.bottom - 1 || r.bottom <= c.top + 1 || r.left >= c.right - 1 || r.right <= c.left + 1);
    const lines = [];
    els.forEach((e, owner) => {
      const clip = clipOf(e);
      for (const t of e.childNodes) {
        if (t.nodeType !== 3 || !t.textContent.trim()) continue;
        const range = document.createRange(); range.selectNodeContents(t);
        for (const line of [...range.getClientRects()].slice(0, 20)) {
          if (hidden(line, clip)) continue;
          // Only the part inside the clip is drawn (an ellipsis cell's line runs on under the next cell).
          const left = clip ? Math.max(line.left, clip.left) : line.left, right = clip ? Math.min(line.right, clip.right) : line.right;
          const top = clip ? Math.max(line.top, clip.top) : line.top, bottom = clip ? Math.min(line.bottom, clip.bottom) : line.bottom;
          const r = { left, right, top, bottom, width: right - left, height: bottom - top };
          if (r.width * r.height > 20) lines.push({ owner, r });
        }
      }
    });
    lines.sort((a, b) => a.r.top - b.r.top);
    const reported = new Set();
    for (let i = 0; i < lines.length && out.overlap.length < 30; i++) {
      const a = lines[i];
      for (let j = i + 1; j < lines.length && lines[j].r.top < a.r.bottom; j++) {
        const b = lines[j];
        if (a.owner === b.owner || reported.has(b.owner)) continue;
        const ea = els[a.owner], eb = els[b.owner];
        if (ea.contains(eb) || eb.contains(ea)) continue;
        const w = Math.min(a.r.right, b.r.right) - Math.max(a.r.left, b.r.left), h = Math.min(a.r.bottom, b.r.bottom) - Math.max(a.r.top, b.r.top);
        if (w <= 0 || h <= 0 || w * h < 0.25 * Math.min(a.r.width * a.r.height, b.r.width * b.r.height)) continue;
        const overlay = overlayAt(Math.max(a.r.left, b.r.left) + w / 2, Math.max(a.r.top, b.r.top) + h / 2);
        if (overlay && !(overlay.contains(ea) && overlay.contains(eb))) continue;
        // One of the two is in an open popup drawn over the other (also where the point is off screen and can't be hit-tested).
        if (popupOf(ea) !== popupOf(eb)) continue;
        reported.add(b.owner);
        out.overlap.push({ target: cssPath(eb), html: html(eb), rect: doc(b.r),
          summary: 'Its text overlaps the text of ' + cssPath(ea) + ': "' + (ea.innerText || '').trim().slice(0, 50) + '"' });
      }
    }
    if (lineLength) {
      for (const e of document.querySelectorAll('p, li, dd, blockquote, td')) {
        const text = (e.innerText || '').trim();
        if (text.length < 200 || !visible(e)) continue;
        const range = document.createRange(); range.selectNodeContents(e);
        const lines = new Set([...range.getClientRects()].map(r => Math.round(r.top))).size;
        const perLine = text.length / Math.max(1, lines);
        if (lines >= 2 && perLine > 100) out.long.push({ target: cssPath(e), html: html(e), rect: doc(e.getBoundingClientRect()), summary: `Lines average ${Math.round(perLine)} characters.` });
        if (out.long.length >= 10) break;
      }
    }
    return out;
  }, lineLength);
  const all = list => fromFrames(per.map(f => ({ ...f, value: f.value[list] })));
  return { clipped: all('clipped'), overlap: all('overlap'), long: all('long') };
}

/** At the current width, whether the page scrolls sideways, and the outermost elements sticking out past the edge. */
export async function reflowCheck(page) {
  return page.evaluate(() => {
    const { cssPath, html, visible } = window.__ts;
    const width = document.documentElement.clientWidth, overflow = document.documentElement.scrollWidth - width;
    if (overflow <= 1) return [];
    const scrolls = e => { for (let n = e.parentElement; n; n = n.parentElement) if (/auto|scroll/.test(getComputedStyle(n).overflowX) && n !== document.documentElement && n !== document.body) return true; return false; };
    const wide = [];
    for (const e of document.body.querySelectorAll('*')) {
      if (!visible(e) || scrolls(e)) continue;
      const r = e.getBoundingClientRect();
      if (r.right <= width + 1) continue;
      const p = e.parentElement, pr = p && p.getBoundingClientRect();
      if (p && p !== document.body && pr.right > width + 1) continue; // its parent sticks out too: report the parent
      // Tables, maps, diagrams and code are allowed to scroll in two directions. Where hiding one stops the page
      // scrolling sideways, it alone is the cause: a review item, not an issue.
      const exempt = /^(TABLE|PRE|CODE|CANVAS|VIDEO|IMG|svg)$/.test(e.tagName);
      let alone = false;
      if (exempt) {
        const was = e.style.getPropertyValue('display'), pri = e.style.getPropertyPriority('display');
        e.style.setProperty('display', 'none', 'important');
        alone = document.documentElement.scrollWidth - document.documentElement.clientWidth <= 1;
        if (was) e.style.setProperty('display', was, pri); else e.style.removeProperty('display');
        if (!e.getAttribute('style')) e.removeAttribute('style');
      }
      wide.push({ target: cssPath(e), html: html(e), rect: { x: r.left + scrollX, y: r.top + scrollY, w: r.width, h: r.height }, review: alone,
        summary: `At ${width} px the page scrolls sideways by ${overflow} px; this element ends at ${Math.round(r.right)} px.` +
          (alone ? ' Only this element makes the page scroll, and tables, maps and code may scroll; check whether this one must.' : exempt ? ' (Tables, maps and code may scroll; check whether this one must.)' : '') });
      if (wide.length >= 5) break;
    }
    return wide.length ? wide : [{ target: 'html', html: '<html>', rect: { x: 0, y: 0, w: width, h: 10 }, summary: `At ${width} px the page scrolls sideways by ${overflow} px.` }];
  });
}

/** Boxes and numbers the given items (document coordinates) on the page, for a full-page screenshot; returns a cleanup. */
export async function drawOverlay(page, items) {
  await page.evaluate(items => {
    const layer = document.createElement('div');
    layer.id = '__ts_overlay';
    Object.assign(layer.style, { position: 'absolute', left: '0', top: '0', width: '0', height: '0', zIndex: '2147483647', pointerEvents: 'none' });
    for (const it of items) {
      const box = document.createElement('div');
      Object.assign(box.style, { position: 'absolute', left: (it.rect.x - 3) + 'px', top: (it.rect.y - 3) + 'px', width: (it.rect.w + 6) + 'px', height: (it.rect.h + 6) + 'px',
        border: '3px solid #c0162c', borderRadius: '3px', boxSizing: 'border-box' });
      const tag = document.createElement('div');
      tag.textContent = String(it.n);
      Object.assign(tag.style, { position: 'absolute', left: '-3px', top: '-22px', background: '#c0162c', color: '#fff', font: 'bold 12px/18px sans-serif', padding: '0 5px', borderRadius: '3px' });
      box.appendChild(tag);
      layer.appendChild(box);
    }
    document.body.appendChild(layer);
  }, items);
  return () => page.evaluate(() => document.getElementById('__ts_overlay')?.remove()).catch(() => { });
}

// The element an axe selector names in this document (shadow DOM hops " >>> "), or null. Runs in the page.
const findTarget = sel => {
  let root = document, el = null;
  for (const part of sel.split(' >>> ')) { try { el = root.querySelector(part); } catch { return null; } if (!el) return null; root = el.shadowRoot || el; }
  return el === document.documentElement || el === document.body || el === document.head || el.closest('head') ? null : el;
};

// The app's document an axe selector is in, and the selector within it: { frame, sel } or null.
async function targetFrame(page, target) {
  const i = target.lastIndexOf(' | ');
  if (i < 0) return { frame: { frame: page.mainFrame(), x: 0, y: 0 }, sel: target };
  const frame = (await appFrames(page)).find(f => f.prefix === target.slice(0, i + 3));
  return frame ? { frame, sel: target.slice(i + 3) } : null;
}

/** Element rectangles (document coordinates) for axe selectors, for the overlay; null for ones not found. One in an iframe is where the iframe shows it. */
export async function rectsFor(page, targets) {
  const out = [];
  for (const t of targets) {
    const at = await targetFrame(page, t);
    const r = at && await at.frame.frame.evaluate(sel => {
      let root = document, el = null;
      for (const part of sel.split(' >>> ')) { try { el = root.querySelector(part); } catch { return null; } if (!el) return null; root = el.shadowRoot || el; }
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0 ? { x: r.left + scrollX, y: r.top + scrollY, w: r.width, h: r.height } : null;
    }, at.sel).catch(() => null);
    out.push(r ? { ...r, x: r.x + at.frame.x, y: r.y + at.frame.y } : null);
  }
  return out;
}

/**
 * Scrolls the element to the middle of the viewport and draws a box around it; returns the clip to photograph (the
 * element with some of the page around it), or null if it isn't visible. One in an iframe is boxed where the iframe
 * shows it.
 */
/**
 * In the element's frame: for a native input made invisible (opacity 0) and drawn by its label instead, as Rivet's
 * radios and checkboxes are (the circle is the label's absolutely positioned ::before, outside every element's box),
 * where the labels and those pseudo-elements are drawn: { left, top, right, bottom } offsets from the input's own
 * edges. Null for anything else.
 */
const drawnBy = e => {
  if (!e.labels?.length || getComputedStyle(e).opacity !== '0') return null;
  const own = e.getBoundingClientRect();
  let u = null; // the input's own box is left out: it draws nothing
  const add = r => { if (r.width && r.height) u = u ? { left: Math.min(u.left, r.left), top: Math.min(u.top, r.top), right: Math.max(u.right, r.right), bottom: Math.max(u.bottom, r.bottom) } : { left: r.left, top: r.top, right: r.right, bottom: r.bottom }; };
  const px = v => parseFloat(v) || 0;
  for (const l of e.labels) {
    add(l.getBoundingClientRect());
    for (const which of ['::before', '::after']) {
      const s = getComputedStyle(l, which);
      if (s.content === 'none' || s.position !== 'absolute') continue;
      // Placed against its containing block: the label if positioned, else the label's offset parent.
      const cb = getComputedStyle(l).position !== 'static' ? l : l.offsetParent;
      if (!cb) continue;
      const c = cb.getBoundingClientRect();
      const w = px(s.width) + (s.boxSizing === 'border-box' ? 0 : px(s.paddingLeft) + px(s.paddingRight) + px(s.borderLeftWidth) + px(s.borderRightWidth));
      const h = px(s.height) + (s.boxSizing === 'border-box' ? 0 : px(s.paddingTop) + px(s.paddingBottom) + px(s.borderTopWidth) + px(s.borderBottomWidth));
      const x = s.left !== 'auto' ? c.left + cb.clientLeft + px(s.left) : s.right !== 'auto' ? c.right - cb.clientLeft - px(s.right) - w : null;
      const y = s.top !== 'auto' ? c.top + cb.clientTop + px(s.top) : s.bottom !== 'auto' ? c.bottom - cb.clientTop - px(s.bottom) - h : null;
      if (x !== null && y !== null) add({ left: x, top: y, right: x + w, bottom: y + h, width: w, height: h });
    }
  }
  return u && { left: u.left - own.left, top: u.top - own.top, right: u.right - own.right, bottom: u.bottom - own.bottom };
};

export async function highlight(page, target) {
  await clearHighlight(page);
  const at = await targetFrame(page, target);
  const el = at && (await at.frame.frame.evaluateHandle(findTarget, at.sel).catch(() => null))?.asElement();
  if (!el) return null;
  let r = null;
  try {
    await el.evaluate(e => e.scrollIntoView({ block: 'center', inline: 'center' }));
    if (at.frame.frame !== page.mainFrame()) await el.scrollIntoViewIfNeeded({ timeout: 2000 }).catch(() => { }); // the iframe too
    const b = await el.boundingBox(); // in the page's viewport, wherever the element is
    const d = await el.evaluate(drawnBy).catch(() => null);
    if (b && d) Object.assign(b, { x: b.x + d.left, y: b.y + d.top, width: b.width - d.left + d.right, height: b.height - d.top + d.bottom });
    if (b) r = { left: b.x, top: b.y, right: b.x + b.width, bottom: b.y + b.height, width: b.width, height: b.height };
  } catch { return null; }
  finally { await el.dispose(); }
  return r && page.evaluate(r => {
    if (r.width < 1 || r.height < 1 || r.bottom < 0 || r.right < 0 || r.top > innerHeight || r.left > innerWidth) return null;
    const box = document.createElement('div');
    box.id = '__ts_hl';
    Object.assign(box.style, { position: 'fixed', left: (r.left - 4) + 'px', top: (r.top - 4) + 'px', width: (r.width + 8) + 'px', height: (r.height + 8) + 'px',
      border: '3px solid #c0162c', borderRadius: '4px', boxShadow: '0 0 0 9999px rgba(0,0,0,.12)', zIndex: '2147483647', pointerEvents: 'none' });
    document.documentElement.appendChild(box);
    const pad = 96, left = Math.max(0, r.left - pad), top = Math.max(0, r.top - pad);
    return { x: left, y: top, width: Math.min(innerWidth, Math.max(r.right + pad, left + 480)) - left, height: Math.min(innerHeight, Math.max(r.bottom + pad, top + 270)) - top };
  }, r);
}

export const clearHighlight = page => page.evaluate(() => document.getElementById('__ts_hl')?.remove()).catch(() => { });

const MAX_PIXEL_CONTRAST = 200;
let PNG;
/**
 * Text contrast axe couldn't decide (a pseudo-element, an image or a gradient behind it, overlapping boxes), measured
 * from pixels: the element's text is hidden, the area it covered is photographed, and the text color is compared with
 * every background pixel there. Where even the darkest 2% pass (4.5:1, or 3:1 for large text), the item is dropped;
 * otherwise it stays to review with the ratio measured. Text that is see-through, under opacity or filled with a
 * gradient isn't measured. A gradient behind the text is first worked out from its colors (gradientContrast), which
 * takes no screenshot, so a table of many cells over a scroll-shadow background doesn't use up the screenshots.
 * Returns the results with emptied ones left out.
 */
export async function pixelContrast(page, results) {
  PNG ??= createRequire(import.meta.url)('pngjs').PNG;
  let budget = MAX_PIXEL_CONTRAST;
  for (const r of results.filter(r => r.id === 'color-contrast' && r.review)) {
    const kept = [];
    for (const n of r.nodes) {
      if (/gradient/i.test(n.summary)) {
        const g = await gradientContrast(page, n.target).catch(() => null);
        if (g && g.ratio >= g.needed) continue;
      }
      const v = budget-- > 0 ? await measure(page, n.target).catch(() => null) : null;
      if (v && v.ratio >= v.needed) continue;
      if (v) n.summary += `\nMeasured from the screenshot, the text has a contrast of ${v.ratio.toFixed(2)}:1 against what's behind it, where ${v.needed}:1 is needed.`;
      else if (budget < 0) n.summary += `\nNot measured from a screenshot: only the first ${MAX_PIXEL_CONTRAST} such items in a page or view are.`;
      kept.push(n);
    }
    r.nodes = kept;
  }
  return results.filter(r => r.nodes.length);
}

/**
 * The lowest contrast text can have over the gradients behind it, from their colors alone: the element and its parents
 * are layered from the first opaque background up, and each gradient layer may or may not cover the text, at any point
 * along its color stops (sampled in tenths, interpolated as browsers do, with premultiplied alpha). Where position
 * decides, this is the worst case, so a pass is certain; a fail isn't, and pixelContrast then measures it. Null (not
 * worked out) for an image behind the text, opacity, filters or blending, see-through text over an unknown backdrop,
 * or no opaque background found.
 */
async function gradientContrast(page, target) {
  const at = await targetFrame(page, target);
  const el = at && (await at.frame.frame.evaluateHandle(findTarget, at.sel).catch(() => null))?.asElement();
  if (!el) return null;
  try {
    return await el.evaluate(e => {
      const rgba = s => { const m = String(s).match(/[\d.]+/g); return m && m.length >= 3 ? [+m[0], +m[1], +m[2], m[3] === undefined ? 1 : +m[3]] : null; };
      const over = (a, b) => [0, 1, 2].map(i => a[i] * a[3] + b[i] * (1 - a[3]));
      const lum = c => c.map(v => (v /= 255) <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4).reduce((s, v, i) => s + v * [0.2126, 0.7152, 0.0722][i], 0);
      // background-image layers, split at the commas between them (not those inside a gradient's parentheses).
      const layersOf = img => { const out = []; let depth = 0, from = 0; for (let i = 0; i < img.length; i++) { const c = img[i]; if (c === '(') depth++; else if (c === ')') depth--; else if (c === ',' && !depth) { out.push(img.slice(from, i)); from = i + 1; } } out.push(img.slice(from)); return out.map(l => l.trim()); };
      // The colors a gradient can show: its stops and nine steps between each pair, in premultiplied alpha.
      const samplesOf = stops => {
        const out = [];
        for (let k = 0; k < stops.length; k++) {
          out.push(stops[k]);
          const a = stops[k], b = stops[k + 1];
          if (b) for (let t = 0.1; t < 0.95; t += 0.1) {
            const al = a[3] + (b[3] - a[3]) * t;
            out.push(al ? [0, 1, 2].map(j => (a[j] * a[3] + (b[j] * b[3] - a[j] * a[3]) * t) / al).concat(al) : [0, 0, 0, 0]);
          }
        }
        return out;
      };
      const s = getComputedStyle(e), fg = rgba(s.color);
      if (!fg || /text/.test(s.backgroundClip + s.webkitBackgroundClip)) return null;
      const chain = [];
      let base = null;
      for (let n = e; n; n = n.parentElement) {
        const st = getComputedStyle(n);
        if (+st.opacity < 1 || st.filter !== 'none' || st.mixBlendMode !== 'normal') return null;
        chain.push(st);
        const bg = rgba(st.backgroundColor);
        if (bg && bg[3] === 1) { base = bg; break; }
      }
      if (!base) return null;
      let colors = [base.slice(0, 3)];
      for (let i = chain.length - 1; i >= 0; i--) {
        const st = chain[i], bg = rgba(st.backgroundColor);
        if (i < chain.length - 1 && bg && bg[3] > 0) colors = colors.map(c => over(bg, c));
        if (st.backgroundImage === 'none') continue;
        // The first layer is painted on top, so they're laid from the last.
        for (const layer of layersOf(st.backgroundImage).reverse()) {
          if (!/^(repeating-)?(linear|radial|conic)-gradient\(/.test(layer)) return null;
          const stops = (layer.match(/rgba?\([^)]*\)/g) || []).map(rgba);
          if (stops.length < 2 || stops.some(x => !x)) return null;
          const next = new Map(colors.map(c => [c.map(Math.round).join(), c]));
          for (const c of colors) for (const sm of samplesOf(stops)) { const v = over(sm, c); next.set(v.map(Math.round).join(), v); }
          colors = [...next.values()];
          if (colors.length > 5000) return null;
        }
      }
      let ratio = Infinity;
      for (const c of colors) {
        const f = lum(over(fg, c)), b = lum(c);
        ratio = Math.min(ratio, (Math.max(f, b) + 0.05) / (Math.min(f, b) + 0.05));
      }
      const px = parseFloat(s.fontSize), bold = +s.fontWeight >= 700;
      return { ratio, needed: px >= 24 || (bold && px >= 18.66) ? 3 : 4.5 };
    });
  } finally { await el.dispose(); }
}

async function measure(page, target) {
  const at = await targetFrame(page, target);
  const el = at && (await at.frame.frame.evaluateHandle(findTarget, at.sel).catch(() => null))?.asElement();
  if (!el) return null;
  try {
    await el.evaluate(e => e.scrollIntoView({ block: 'center', inline: 'center' }));
    if (at.frame.frame !== page.mainFrame()) await el.scrollIntoViewIfNeeded({ timeout: 2000 }).catch(() => { });
    // The text's color and size, and where its own text is drawn relative to the element's box; hides the text.
    const t = await el.evaluate(e => {
      const s = getComputedStyle(e), m = s.color.match(/[\d.]+/g);
      if (!m || (m[3] !== undefined && +m[3] < 1) || /text/.test(s.backgroundClip + s.webkitBackgroundClip)) return null;
      for (let n = e; n; n = n.parentElement) if (+getComputedStyle(n).opacity < 1) return null;
      let u = null;
      for (const c of e.childNodes) {
        if (c.nodeType !== 3 || !c.textContent.trim()) continue;
        const range = document.createRange(); range.selectNodeContents(c);
        const r = range.getBoundingClientRect();
        u = u ? { left: Math.min(u.left, r.left), top: Math.min(u.top, r.top), right: Math.max(u.right, r.right), bottom: Math.max(u.bottom, r.bottom) } : r;
      }
      if (!u || u.right - u.left < 1 || u.bottom - u.top < 1) return null;
      const b = e.getBoundingClientRect(), px = parseFloat(s.fontSize), bold = +s.fontWeight >= 700;
      e.setAttribute('data-ts-style', e.getAttribute('style') ?? '');
      for (const [k, v] of [['color', 'transparent'], ['-webkit-text-fill-color', 'transparent'], ['text-shadow', 'none'], ['transition', 'none']]) e.style.setProperty(k, v, 'important');
      return { fg: m.slice(0, 3).map(Number), x: u.left - b.left, y: u.top - b.top, w: u.right - u.left, h: u.bottom - u.top,
        needed: px >= 24 || (bold && px >= 18.66) ? 3 : 4.5 };
    });
    if (!t) return null;
    let shot;
    try {
      const b = await el.boundingBox();
      if (!b) return null;
      shot = await page.screenshot({ type: 'png', scale: 'css', clip: { x: b.x + t.x, y: b.y + t.y, width: t.w, height: t.h } });
    } finally {
      await el.evaluate(e => { const s = e.getAttribute('data-ts-style'); if (s) e.setAttribute('style', s); else e.removeAttribute('style'); e.removeAttribute('data-ts-style'); }).catch(() => { });
    }
    const { data } = PNG.sync.read(shot);
    const lum = c => c.map(v => (v /= 255) <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4).reduce((s, v, i) => s + v * [0.2126, 0.7152, 0.0722][i], 0);
    const fg = lum(t.fg), ratios = [];
    for (let i = 0; i < data.length; i += 4) {
      const bg = lum([data[i], data[i + 1], data[i + 2]]);
      ratios.push((Math.max(fg, bg) + 0.05) / (Math.min(fg, bg) + 0.05));
    }
    ratios.sort((a, b) => a - b);
    return { ratio: ratios[Math.floor(ratios.length * 0.02)], needed: t.needed };
  } finally { await el.dispose(); }
}

/**
 * Tags the page's controls and records how each looks unfocused, presses Tab until focus comes back to a stop it has
 * seen (or MAX_TABS), then tries the skip link (unless skipLink is false). Coming back without having gone round the page is a trap. Leaves focus wherever it ends up. onStop is called after each Tab that
 * landed on an element (for the screen reader's Tab order). Focus is followed into iframes from the app's own host (any
 * port: a chat widget served by another local app), as axe is; their controls are tagged too, and their selectors go
 * through the iframe the way axe writes them ("#chat | button:nth-of-type(1)").
 */
export async function tabWalk(page, onStop, { skipLink = true } = {}) {
  await page.evaluate(() => {
    if (document.activeElement && document.activeElement !== document.body) document.activeElement.blur();
    // Tab resumes from the last click or focus (the sequential focus navigation starting point); move it to the top.
    const start = document.createElement('span'); start.tabIndex = -1; document.body.prepend(start); start.focus(); start.blur(); start.remove();
  });
  // Tags one document's controls, numbered from k.
  const tag = k => {
    const { look, cssPath, html, visible, FOCUSABLE } = window.__ts;
    const sel = 'a[href], button, input:not([type=hidden]), select, textarea, summary, [tabindex], [role=button], [role=link], [role=tab], ' +
      '[role=menuitem], [role=menuitemcheckbox], [role=menuitemradio], [role=checkbox], [role=radio], [role=switch], [role=combobox], [role=slider], [role=option], [onclick]';
    const composite = ['tab', 'menuitem', 'menuitemcheckbox', 'menuitemradio', 'option', 'treeitem', 'gridcell', 'radio'];
    const out = [];
    window.__tsBase = {};
    // An open modal <dialog> makes the rest of the page inert: only its own controls can be reached.
    const modal = document.querySelector('dialog:modal');
    for (const e of document.querySelectorAll(sel)) {
      if (e.closest('[aria-hidden="true"], [inert]') || e.disabled || !visible(e) || (modal && !modal.contains(e))) continue;
      e.setAttribute('data-ts-k', String(k));
      const radio = e.tagName === 'INPUT' && e.type === 'radio';
      const mustReach = e.getAttribute('tabindex') !== '-1' && !composite.includes(e.getAttribute('role') || '') && !e.querySelector(FOCUSABLE);
      // The element, its parent and its first descendants: a design system may show focus on a child (Rivet's step
      // indicator turns crimson and its label underlines while the link itself keeps outline: none).
      window.__tsBase[k] = [e, e.parentElement, ...[...e.querySelectorAll('*')].slice(0, 6)].map(n => n ? look(n) : '').join('#');
      // Tab stops in the browser's own order (tabIndex 0 or more): what a walk that went round the page reached.
      out.push({ k: k++, sel: cssPath(e), html: html(e), group: radio && e.name ? 'radio:' + e.name : '', mustReach, tabbable: e.tabIndex >= 0 });
    }
    return out;
  };
  const main = page.mainFrame(), host = urlOf(main)?.hostname;
  const elements = await main.evaluate(tag, 0), tagged = [main];
  // The app's iframes that can be reached, and theirs.
  for (const f of (await appFrames(page)).slice(1)) {
    const inner = await f.frame.evaluate(tag, elements.length).catch(() => null);
    if (!inner) continue;
    tagged.push(f.frame);
    elements.push(...inner.map(e => ({ ...e, sel: f.prefix + e.sel })));
  }
  const read = () => {
    const e = document.activeElement;
    if (!e || e === document.body || e === document.documentElement) return { body: true };
    if (e.tagName === 'IFRAME') {
      const r = e.getBoundingClientRect();
      return { frame: true, sel: window.__ts.cssPath(e), top: r.top + scrollY + e.clientTop, left: r.left + scrollX + e.clientLeft, dialog: !!e.closest('dialog, [role=dialog], [role=alertdialog]') };
    }
    [e, e.parentElement].forEach(n => n && n.getAnimations && n.getAnimations().forEach(a => { try { a.finish(); } catch { } }));
    const r = e.getBoundingClientRect();
    const k = e.hasAttribute('data-ts-k') ? +e.getAttribute('data-ts-k') : -1;
    const now = [e, e.parentElement, ...[...e.querySelectorAll('*')].slice(0, 6)].map(n => n ? window.__ts.look(n) : '').join('#');
    // A tagged control focus landed inside: one that moves focus on into itself (a conversation to its latest message).
    const box = e.parentElement?.closest('[data-ts-k]');
    return { k, within: box ? +box.getAttribute('data-ts-k') : -1, sel: window.__ts.cssPath(e), html: window.__ts.html(e), top: r.top + scrollY,
      left: r.left + scrollX, right: r.right + scrollX,
      visible: k < 0 || now !== window.__tsBase[k], dialog: !!e.closest('dialog, [role=dialog], [role=alertdialog]') };
  };
  // A stop is known by the tag put on it above, not its selector, which changes when the page changes around it (a
  // control removed when it loses focus gives its selector to the next).
  // The focused element, read in the innermost of the app's iframes that has focus; { frame: true } when that is a
  // third-party iframe, or an iframe of the app's with nothing in it focused.
  const focused = async () => {
    // An iframe in a dialog (a chat widget's) puts everything in it in the dialog.
    let frame = main, prefix = '', top = 0, left = 0, dialog = false;
    for (;;) {
      const s = frame === main ? await frame.evaluate(read) : await frame.evaluate(read).catch(() => null); // an iframe may be navigating
      if (!s) return { frame: true };
      if (!s.frame) return !prefix ? s : s.body ? { frame: true } : { ...s, sel: prefix + s.sel, top: s.top + top, left: s.left + left, right: s.right + left, dialog: s.dialog || dialog };
      const h = await frame.evaluateHandle(() => document.activeElement);
      const child = await h.asElement()?.contentFrame().catch(() => null);
      await h.dispose();
      if (!child || urlOf(child)?.hostname !== host) return { frame: true };
      frame = child; prefix += s.sel + ' | '; top += s.top; left += s.left; dialog ||= s.dialog;
    }
  };
  const id = s => s.k >= 0 ? 'k' + s.k : s.sel;
  const reachedAll = () => {
    const reached = new Set(stops.flatMap(s => [s.k, s.within]));
    const groups = new Set(elements.filter(e => reached.has(e.k) && e.group).map(e => e.group));
    return elements.every(e => !e.tabbable || reached.has(e.k) || (e.group && groups.has(e.group)));
  };
  const stops = []; let complete = false, trapped = null, bodies = 0, frames = 0, wrapped = false, same = 0;
  for (let i = 0; i < MAX_TABS; i++) {
    await page.keyboard.press('Tab');
    const s = await focused();
    if (s.body) { wrapped = true; if (++bodies > 2) { complete = true; break; } continue; } // past the last stop; the next Tab starts over
    if (s.frame) { if (++frames > 30) break; continue; }
    s.wrapped = wrapped; wrapped = false;
    // Tab moving through one element's own parts (a date or time field's month, day and year) leaves it focused; a
    // Tab key handler that keeps focus where it is never lets go.
    if (!s.wrapped && stops.length && id(stops.at(-1)) === id(s)) {
      if (++same >= MAX_SAME_STOP) { trapped = { stop: s, size: 1, presses: same }; break; }
      continue;
    }
    same = 0;
    const seen = stops.findIndex(x => id(x) === id(s));
    if (seen >= 0) {
      // Back at a stop already seen. Having gone past the page's last stop, or through every Tab stop on the page (a
      // browser can wrap round without leaving the page), it has been round the whole page.
      if (bodies > 0 || reachedAll()) { complete = true; break; }
      // A modal dialog keeps focus inside it on purpose; the dialog check tests that Escape or a button closes it. With
      // the rest of the page out of reach (inert, or behind a modal <dialog>), going round the dialog is the whole walk.
      if (stops.slice(seen).every(x => x.dialog)) { complete = reachedAll(); break; }
      trapped = { stop: s, size: stops.length - seen };
      break;
    }
    stops.push(s);
    if (onStop) await onStop(s);
  }
  if (stops.length === 0 && bodies > 0) complete = true;
  const skip = !skipLink ? null : await page.evaluate(() => {
    const a = [...document.querySelectorAll('a[href^="#"]')].find(a => a.getAttribute('href').length > 1 && /skip|jump to|main content/i.test(a.textContent));
    if (!a) return null;
    const href = a.getAttribute('href'), id = decodeURIComponent(href.slice(1));
    a.setAttribute('data-ts-skip', '1');
    return { sel: window.__ts.cssPath(a), html: window.__ts.html(a), href, base: document.baseURI, targetExists: !!(document.getElementById(id) || document.getElementsByName(id)[0]) };
  });
  if (skip && skip.targetExists) {
    await page.locator('[data-ts-skip]').focus();
    // An open modal dialog (a chat window) can keep focus from the link; Enter would then press whatever has it.
    skip.unreachable = !await page.evaluate(() => !!document.activeElement?.hasAttribute('data-ts-skip')).catch(() => true);
  }
  if (skip && skip.targetExists && !skip.unreachable) {
    const before = page.url().split('#')[0];
    const probe = id => {
      const t = document.getElementById(id) || document.getElementsByName(id)[0], e = document.activeElement;
      const on = !!e && e !== document.body && e !== document.documentElement;
      return { url: location.href, left: !on, onTarget: !!t && on && t.contains(e),
        moved: !!t && on && (t.contains(e) || !!(t.compareDocumentPosition(e) & Node.DOCUMENT_POSITION_FOLLOWING)) };
    };
    const id = decodeURIComponent(skip.href.slice(1));
    const read = async () => {
      try { return await page.evaluate(probe, id); }
      catch { await page.waitForLoadState(); return page.evaluate(probe, id); } // the link loaded another page mid-read
    };
    await page.keyboard.press('Enter');
    await page.waitForTimeout(100); // a script that moves focus back does so first
    const followed = await read();
    await page.keyboard.press('Tab');
    const after = await read();
    // Focus on the target, then Tab leaving the page: the target is the page's last stop (a chat launcher at the end of <body>).
    skip.moved = after.moved || (followed.onTarget && after.left);
    // With a <base href> elsewhere, "#main" is another page's fragment, and a client router goes there.
    if (after.url.split('#')[0] !== before) { skip.opened = after.url; skip.moved = false; }
  } else if (skip) skip.moved = false;
  // Controls hidden by the walk itself (a dropdown that closes when focus leaves it) were only reachable while open.
  const gone = (await Promise.all(tagged.map(f => f.evaluate(() => [...document.querySelectorAll('[data-ts-k]')].filter(e => !window.__ts.visible(e)).map(e => +e.getAttribute('data-ts-k'))).catch(() => [])))).flat();
  await Promise.all(tagged.map(f => f.evaluate(() => document.querySelectorAll('[data-ts-k], [data-ts-skip]').forEach(e => { e.removeAttribute('data-ts-k'); e.removeAttribute('data-ts-skip'); })).catch(() => { })));
  return { elements, stops, complete, trapped, skip, gone };
}

/** A Tab walk's findings, as results in axe's shape (ts-* ids). */
export function analyzeWalk(walk) {
  const f = [];
  const add = (id, s, summary, review = false) => f.push({ id, review, target: s.sel, html: s.html, summary });
  const trap = walk.trapped;
  if (trap)
    add('ts-keyboard-trap', trap.stop, trap.size === 1
      ? `Focus stayed on this element after Tab was pressed ${trap.presses + 1} times, so the rest of the page can't be reached.`
      : `Pressing Tab kept moving focus round ${trap.size} elements, starting with this one, without reaching the rest of the page.`);
  // Unreached controls count only when the walk saw every stop.
  if (walk.complete && !walk.trapped) {
    const reached = new Set(walk.stops.map(s => s.k));
    const groups = new Set(walk.elements.filter(e => reached.has(e.k) && e.group).map(e => e.group));
    const gone = new Set(walk.gone || []);
    for (const e of walk.elements.filter(e => e.mustReach && !reached.has(e.k) && !gone.has(e.k) && !(e.group && groups.has(e.group))))
      add('ts-keyboard-reachable', e, 'Tab never reached this element. Use a native button or link, or add tabindex="0" and handle Enter and Space.');
  }
  const unseen = new Set();
  for (const s of walk.stops.filter(s => !s.visible)) {
    if (unseen.has(s.sel)) continue;
    unseen.add(s.sel);
    add('ts-focus-visible', s, 'With keyboard focus this element looked the same as without it. Don\'t remove the outline (outline: none) without another visible style for :focus-visible.');
  }
  let jumps = 0;
  for (let i = 1; i < walk.stops.length && jumps < MAX_ORDER_REVIEWS_PER_PAGE; i++) {
    const prev = walk.stops[i - 1], cur = walk.stops[i];
    if (prev.dialog || cur.dialog || cur.wrapped || cur.top >= prev.top - BACKWARD_JUMP_PX) continue;
    // Up into the next column to the right (from the end of a sidebar to the top of the main content) is reading order.
    if (cur.left >= prev.right - 1) continue;
    jumps++;
    add('ts-focus-order', cur, `Tab moved focus up ${Math.round(prev.top - cur.top)} px, from ${prev.sel} to this element. Check that this order matches how the page reads.`, true);
  }
  const skip = walk.skip;
  if (skip && !skip.unreachable && (!skip.targetExists || !skip.moved))
    add('ts-skip-link', skip, skip.opened
      ? `Following the link to ${skip.href} opened ${skip.opened} instead of moving on this page: "#…" resolves against the page's base URL (${skip.base}), and a client router such as Blazor's then navigates there. ` +
        'Stop the navigation and move focus to the target in code (tabindex="-1" on it, then focus()).'
      : skip.targetExists
        ? `After following the link to ${skip.href}, the next Tab didn't land in or after its target. Make the target focusable (tabindex="-1") or check nothing moves focus back.`
        : `The link points to ${skip.href}, but the page has no element with that id.`);
  return f;
}

/**
 * Finds the dialog now open (null when there is none), checks focus moved into it, Tabs through a modal one to see
 * focus stay inside, then presses Escape. The page is left changed (the dialog closed, if it could). With dialogs open
 * in the page and in an app's iframe (a chat window, and a dialog the chat opened), the iframe's is the one checked:
 * the innermost. In an iframe, focus outside its document counts as on the page's element that has it.
 */
export async function dialogCheck(page) {
  const open = () => [...document.querySelectorAll('dialog[open], [role=dialog], [role=alertdialog]')].some(window.__ts.visible);
  const at = (await inFrames(page, open)).filter(f => f.value).pop();
  if (!at) return null;
  const { frame, prefix } = at, inner = !!prefix;
  const d = await frame.evaluate(inner => {
    const { cssPath, html, visible, FOCUSABLE } = window.__ts;
    const dlg = [...document.querySelectorAll('dialog[open], [role=dialog], [role=alertdialog]')].filter(visible).pop();
    if (!dlg) return null;
    dlg.setAttribute('data-ts-dlg', '1');
    const modal = dlg.getAttribute('aria-modal') === 'true' || dlg.matches(':modal');
    const name = (dlg.getAttribute('aria-label') || (dlg.getAttribute('aria-labelledby') && document.getElementById(dlg.getAttribute('aria-labelledby'))?.innerText) || '').trim();
    return { sel: cssPath(dlg), html: html(dlg), name, modal, focusInside: dlg.contains(document.activeElement) && (!inner || document.hasFocus()), hasFocusable: !!dlg.querySelector(FOCUSABLE) };
  }, inner);
  if (!d) return null;
  d.sel = prefix + d.sel;
  // Focus on the page's own element (not an iframe, not the page itself): its selector; else null.
  const onPage = () => page.evaluate(() => { const e = document.activeElement; return !e || e === document.body || e === document.documentElement || e.tagName === 'IFRAME' ? null : window.__ts.cssPath(e); });
  d.escapedTo = null;
  if (d.modal && d.hasFocusable) {
    for (let i = 0; i < 15 && !d.escapedTo; i++) {
      await page.keyboard.press('Tab');
      const s = await frame.evaluate(inner => {
        const e = document.activeElement, dlg = document.querySelector('[data-ts-dlg]');
        if (inner && !document.hasFocus()) return { out: true };
        return { sel: !dlg || !e || e === document.body || e === document.documentElement || dlg.contains(e) ? null : window.__ts.cssPath(e) };
      }, inner);
      d.escapedTo = s.out ? await onPage() : s.sel && prefix + s.sel;
    }
  }
  await page.keyboard.press('Escape');
  await page.waitForTimeout(300);
  const after = await frame.evaluate(inner => {
    const dlg = document.querySelector('[data-ts-dlg]'), e = document.activeElement;
    const r = dlg && dlg.isConnected ? dlg.getBoundingClientRect() : null;
    const open = !!r && r.width > 0 && r.height > 0 && getComputedStyle(dlg).visibility !== 'hidden' && !(dlg.tagName === 'DIALOG' && !dlg.open);
    dlg?.removeAttribute('data-ts-dlg');
    return { open, out: inner && !document.hasFocus(), lost: !e || e === document.body || e === document.documentElement || (!!dlg && dlg.contains(e)) };
  }, inner).catch(() => ({ open: false, out: true })); // the iframe went with the dialog (a chat window closed)
  d.closed = !after.open;
  // Focus that left the iframe is lost only if the page has it on nothing.
  d.focusLost = d.closed && (after.out ? !await onPage() && (await focusedDoc(page)).body : after.lost);
  return d;
}

export function analyzeDialog(d) {
  const f = [];
  const add = (id, summary) => f.push({ id, review: false, target: d.sel, html: d.html, summary });
  if (!d.focusInside) add('ts-dialog-focus', 'Focus stayed outside the dialog after it opened. Move focus to the dialog or its first control.');
  if (d.escapedTo) add('ts-dialog-focus-contained', `Pressing Tab in the modal dialog moved focus to ${d.escapedTo}, behind it.`);
  if (!d.closed) add('ts-dialog-escape', 'The dialog was still open after pressing Escape.');
  else if (d.focusLost) add('ts-dialog-focus-return', 'After Escape closed the dialog, focus was on the page itself instead of the control that opened it.');
  return f;
}

/** Findings ({ id, review, target, html, summary }) grouped into results in axe's shape. */
export function toResults(findings) {
  const by = new Map();
  for (const x of findings) {
    const key = x.id + '|' + x.review;
    if (!by.has(key)) by.set(key, { id: x.id, review: x.review, nodes: [] });
    by.get(key).nodes.push({ target: x.target, html: x.html, summary: x.summary });
  }
  return [...by.values()];
}

// ---- The accessibility tree (what assistive technology reads), from Chrome's DevTools Protocol ----

const RELATIONS = new Set(['labelledby', 'describedby', 'controls', 'owns', 'activedescendant', 'details', 'errormessage', 'flowto']);

function nameFrom(name) {
  const s = (name?.sources || []).find(x => x.value && String(x.value.value ?? '').trim() && !x.superseded);
  if (!s) return null;
  if (s.type === 'relatedElement') return s.attribute || ({ labelfor: 'label', labelwrapped: 'label', tablecaption: 'caption' }[s.nativeSource] ?? s.nativeSource ?? 'related element');
  if (s.type === 'contents') return 'contents';
  if (s.type === 'placeholder') return 'placeholder';
  return s.attribute || s.nativeSource || s.type;
}

/** One CDP AX node, pruned to what the saved accessibility tree keeps. */
export function pruneNode(n, parent = null) {
  const props = {};
  for (const p of n.properties || []) {
    if (RELATIONS.has(p.name) || p.value?.value === undefined) continue;
    props[p.name] = String(p.value.value);
  }
  const value = n.value?.value;
  return { id: n.nodeId, parent, role: n.role?.value || 'unknown', name: String(n.name?.value ?? ''), nameFrom: nameFrom(n.name),
    description: n.description?.value ? String(n.description.value) : null, value: value === undefined || value === '' ? null : String(value),
    props: Object.keys(props).length ? props : null, children: [] };
}

/** The whole tree with ignored nodes left out (their children move up), capped at maxNodes. */
export async function axTree(cdp, maxNodes = 5000) {
  const { nodes } = await cdp.send('Accessibility.getFullAXTree');
  if (!nodes.length) return [];
  const byId = new Map(nodes.map(n => [n.nodeId, n]));
  const out = [];
  // Kept descendants of a node, through ignored ones; iterative so deep pages don't overflow the stack.
  const root = nodes.find(n => !n.parentId) || nodes[0];
  const stack = [{ n: root, parent: null }];
  const recs = new Map();
  while (stack.length && out.length < maxNodes) {
    const { n, parent } = stack.pop();
    const keep = !n.ignored && n.role?.value !== 'InlineTextBox';
    let id = parent;
    if (keep) {
      const rec = pruneNode(n, parent);
      out.push(rec); recs.set(rec.id, rec);
      if (parent && recs.has(parent)) recs.get(parent).children.push(rec.id);
      id = rec.id;
    }
    const kids = (n.childIds || []).map(c => byId.get(c)).filter(Boolean);
    for (let i = kids.length - 1; i >= 0; i--) stack.push({ n: kids[i], parent: id });
  }
  return out;
}

/** The AX node of the focused element (for the Tab order), or null. */
export async function focusedAxNode(cdp) {
  let { result } = await cdp.send('Runtime.evaluate', { expression: 'document.activeElement' });
  // Focus inside an iframe: its document's focused element (for an iframe the page's own process renders; another
  // site's iframe gives the iframe's node).
  for (let i = 0; i < 5 && result?.objectId && result.className === 'HTMLIFrameElement'; i++) {
    const inner = await (async () => {
      const { node } = await cdp.send('DOM.describeNode', { objectId: result.objectId });
      if (!node.contentDocument) return null;
      const { object: doc } = await cdp.send('DOM.resolveNode', { backendNodeId: node.contentDocument.backendNodeId });
      const { result: e } = await cdp.send('Runtime.callFunctionOn', { objectId: doc.objectId, functionDeclaration: 'function () { return this.activeElement; }' });
      await cdp.send('Runtime.releaseObject', { objectId: doc.objectId }).catch(() => { });
      return e?.className === 'HTMLBodyElement' ? null : e;
    })().catch(() => null);
    if (!inner?.objectId) break;
    await cdp.send('Runtime.releaseObject', { objectId: result.objectId }).catch(() => { });
    result = inner;
  }
  if (!result?.objectId) return null;
  try {
    const { nodes } = await cdp.send('Accessibility.getPartialAXTree', { objectId: result.objectId, fetchRelatives: false });
    const n = nodes.find(x => !x.ignored) || nodes[0];
    if (!n) return null;
    // Focused but hidden from screen readers: aria-hidden on it or a parent. Chrome exposes an element while it has
    // focus whatever its aria-hidden, so the page is asked; Tab lands on it while screen readers are told to skip it.
    const rec = pruneNode(n);
    if (n.ignored) rec.ignored = (n.ignoredReasons || []).map(r => r.name).filter(Boolean);
    const { result: hidden } = await cdp.send('Runtime.callFunctionOn', { objectId: result.objectId, functionDeclaration: `function () { return !!this.closest('[aria-hidden="true"]'); }`, returnByValue: true });
    if (hidden?.value) rec.ariaHidden = true;
    return rec;
  } finally {
    await cdp.send('Runtime.releaseObject', { objectId: result.objectId }).catch(() => { });
  }
}
