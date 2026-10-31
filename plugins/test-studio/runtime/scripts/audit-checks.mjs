// The checks only the ts-audit skill runs (input.audit in a11y-scan.mjs): WCAG 2.2 AA criteria the scan doesn't
// otherwise test. Functions passed to page.evaluate run in the page and use only window.__ts (INIT_SCRIPT in
// a11y-checks.mjs). Rule ids ("ts-…") must match the ts-scan skill's custom-rules.json.

const MAX_HOVERS = 25;
const MAX_PER_RULE = 50;

/** Audio, video or an embedded player on the page: without any, WCAG 1.2's criteria don't apply. */
export const hasMedia = page => page.evaluate(() => !!document.querySelector('video, audio, object, embed, '
  + 'iframe[src*="youtube"], iframe[src*="vimeo"], iframe[src*="kaltura"], iframe[src*="panopto"], iframe[src*="brightcove"]')).catch(() => false);

/**
 * 2.5.3 Label in Name: a control that shows text but is named by aria-label or aria-labelledby with a name that
 * doesn't contain that text. Text hidden from sight (sr-only) or from screen readers (aria-hidden) isn't "shown".
 */
export const labelInName = (page, max = MAX_PER_RULE) => page.evaluate(max => {
  const { cssPath, html, visible, srOnly } = window.__ts;
  const norm = s => (s || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  const shown = e => {
    if (e.tagName === 'INPUT') return e.value;
    let text = '';
    const walker = document.createTreeWalker(e, NodeFilter.SHOW_TEXT);
    for (let n; (n = walker.nextNode());) {
      const p = n.parentElement;
      if (!visible(p) || srOnly(p, getComputedStyle(p)) || p.closest('[aria-hidden="true"]')) continue;
      text += ' ' + n.textContent;
    }
    return text;
  };
  const out = [];
  const sel = 'a[href], button, input[type=submit], input[type=button], [role=button], [role=link], [role=tab], [role=menuitem], '
    + '[role=menuitemcheckbox], [role=menuitemradio], [role=checkbox], [role=radio], [role=switch], [role=option]';
  for (const e of document.querySelectorAll(sel)) {
    if (out.length >= max) break;
    if (!visible(e) || e.closest('[aria-hidden="true"]')) continue;
    const by = (e.getAttribute('aria-labelledby') || '').split(/\s+/).filter(Boolean).map(id => document.getElementById(id)?.textContent || '').join(' ');
    const name = (by.trim() || e.getAttribute('aria-label') || '').replace(/\s+/g, ' ').trim();
    if (!name) continue;
    const text = norm(shown(e));
    // Icon-only controls and single characters ("×", "1") show nothing a speech user would say.
    if (text.length < 2) continue;
    if (norm(name).includes(text)) continue;
    out.push({ id: 'ts-label-in-name', review: false, target: cssPath(e), html: html(e),
      summary: `It shows “${shown(e).replace(/\s+/g, ' ').trim().slice(0, 60)}” but its accessible name is “${name.slice(0, 80)}”, which doesn't contain that text. A speech-input user who says what they see can't activate it.` });
  }
  return out;
}, max).catch(() => []);

/**
 * 1.4.11 Non-text Contrast, for form fields: whether the field's edge (a border, or its fill against what's behind
 * it) reaches 3:1, on the field or on a wrapper drawn tightly around it. Findings are for a person to check: an
 * underline, an icon or a label can identify a field too.
 */
export const fieldContrast = (page, max = MAX_PER_RULE) => page.evaluate(max => {
  const { cssPath, html, visible } = window.__ts;
  const rgb = c => { const m = String(c).match(/[\d.]+/g); return m && m.length >= 3 ? { r: +m[0], g: +m[1], b: +m[2], a: m[3] === undefined ? 1 : +m[3] } : null; };
  const lum = c => [c.r, c.g, c.b].map(v => (v /= 255) <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4).reduce((s, v, i) => s + v * [0.2126, 0.7152, 0.0722][i], 0);
  const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
  const solid = c => c && c.a > 0.9;
  // The color behind an element; null over an image or gradient, where it can't be told.
  const behind = e => {
    for (let n = e.parentElement; n; n = n.parentElement) {
      const s = getComputedStyle(n);
      if (s.backgroundImage !== 'none') return null;
      const c = rgb(s.backgroundColor);
      if (solid(c)) return c;
    }
    return { r: 255, g: 255, b: 255, a: 1 };
  };
  const edge = e => {
    const s = getComputedStyle(e), around = behind(e);
    if (!around) return null;
    const fill = rgb(s.backgroundColor);
    const borders = ['Top', 'Right', 'Bottom', 'Left'].filter(k => parseFloat(s[`border${k}Width`]) >= 1 && s[`border${k}Style`] !== 'none')
      .map(k => rgb(s[`border${k}Color`])).filter(solid);
    const shadow = s.boxShadow !== 'none' ? rgb(s.boxShadow) : null;
    return Math.max(1, solid(fill) ? ratio(fill, around) : 1, ...borders.map(c => ratio(c, around)), ...(solid(shadow) ? [ratio(shadow, around)] : []));
  };
  // A dialog that just opened may still be fading its fields' borders in: measure them as they end up.
  document.getAnimations?.().forEach(a => { try { a.finish(); } catch { } });
  const out = [];
  const sel = 'input:not([type=hidden]):not([type=checkbox]):not([type=radio]):not([type=submit]):not([type=button]):not([type=reset])'
    + ':not([type=image]):not([type=range]):not([type=color]):not([type=file]), textarea, select';
  for (const e of document.querySelectorAll(sel)) {
    if (out.length >= max) break;
    if (!visible(e) || e.disabled || e.closest('[aria-hidden="true"]')) continue;
    const r = e.getBoundingClientRect();
    let best = edge(e), at = e;
    if (best === null) continue;
    // A field drawn by its wrapper (a search box's frame around a borderless input): up to two parents that hug it.
    for (let n = e.parentElement, i = 0; n && i < 2 && best < 3; n = n.parentElement, i++) {
      const p = n.getBoundingClientRect();
      if (p.width - r.width > 120 || p.height - r.height > 48) break;
      const v = edge(n);
      if (v !== null && v > best) { best = v; at = n; }
    }
    if (best >= 3) continue;
    out.push({ id: 'ts-field-contrast', review: true, target: cssPath(e), html: html(e),
      summary: `The field's edge has a contrast of ${best.toFixed(2)}:1 against what's around it${at === e ? '' : ' (its frame included)'}. WCAG 1.4.11 needs 3:1 for what shows where a field is, unless something else does (a visible label right by it, an underline that meets 3:1).` });
  }
  return out;
}, max).catch(() => []);

/**
 * 1.4.13 Content on Hover or Focus: hovers up to MAX_HOVERS controls; content that appears (a tooltip, a popup) must
 * stay while the pointer moves onto it and close with Escape. Browser tooltips from title attributes don't count.
 */
export async function hoverContent(page) {
  const findings = [];
  const controls = await page.evaluate(max => {
    const { visible } = window.__ts;
    document.querySelectorAll('[data-ts-h]').forEach(e => e.removeAttribute('data-ts-h'));
    const sel = 'a[href], button, [role=button], [role=link], [role=tab], [role=menuitem], [aria-describedby], [aria-haspopup], [data-tooltip], [data-bs-toggle], abbr';
    let k = 0;
    for (const e of document.querySelectorAll(sel)) {
      if (k >= max) break;
      const r = e.getBoundingClientRect();
      if (!visible(e) || r.top < 0 || r.top > innerHeight || e.closest('[aria-hidden="true"]')) continue;
      e.setAttribute('data-ts-h', String(k++));
    }
    return k;
  }, MAX_HOVERS).catch(() => 0);
  // What's drawn over the page (positioned, or a tooltip by role or class) and visible now. Visually hidden text (the
  // sr-only pattern is position: absolute too) is never seen, so it isn't content shown on hover.
  const shownNow = () => page.evaluate(() => {
    const { cssPath, html, visible, srOnly } = window.__ts;
    return [...document.querySelectorAll('body *')].filter(e => {
      if (!visible(e) || e.hasAttribute('data-ts-h')) return false;
      const s = getComputedStyle(e);
      if (srOnly(e, s)) return false;
      return (s.position === 'absolute' || s.position === 'fixed' || e.getAttribute('role') === 'tooltip' || /tooltip|popover/i.test(e.className))
        && (e.innerText || '').trim().length > 0 && !e.closest('[aria-hidden="true"]');
    }).map(e => ({ sel: cssPath(e), html: html(e), text: e.innerText.replace(/\s+/g, ' ').trim().slice(0, 60) }));
  }).catch(() => []);
  const stillShown = sel => page.evaluate(sel => { try { const e = document.querySelector(sel); return !!e && window.__ts.visible(e); } catch { return false; } }, sel).catch(() => false);
  const away = async () => { await page.mouse.move(1, 1); await page.keyboard.press('Escape').catch(() => { }); await page.waitForTimeout(150); };

  await away();
  for (let k = 0; k < controls; k++) {
    // What's shown with nothing hovered, taken again for each control: content that loads late (a chat widget's
    // button) would otherwise look like it appeared on hover.
    const before = new Set((await shownNow()).map(x => x.sel));
    const trigger = page.locator(`[data-ts-h="${k}"]`);
    try { await trigger.hover({ timeout: 2000 }); } catch { continue; }
    await page.waitForTimeout(400);
    const appeared = (await shownNow()).filter(x => !before.has(x.sel));
    if (appeared.length) {
      const content = appeared[0];
      const who = await trigger.evaluate(e => ({ sel: window.__ts.cssPath(e), html: window.__ts.html(e) })).catch(() => null);
      // Hoverable: the pointer moves from the control onto the content without it closing.
      const box = await page.locator(content.sel).first().boundingBox().catch(() => null);
      if (box && who) {
        await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 5 });
        await page.waitForTimeout(300);
        if (!await stillShown(content.sel))
          findings.push({ id: 'ts-hover-content', review: false, target: who.sel, html: who.html,
            summary: `Hovering it shows “${content.text}”, which closed when the pointer moved onto it. Content shown on hover must stay while the pointer is over it.` });
      }
      // Dismissible: Escape closes it without moving the pointer away.
      await trigger.hover({ timeout: 2000 }).catch(() => { });
      await page.waitForTimeout(300);
      if (who && await stillShown(content.sel)) {
        await page.keyboard.press('Escape');
        await page.waitForTimeout(200);
        if (await stillShown(content.sel))
          findings.push({ id: 'ts-hover-content', review: false, target: who.sel, html: who.html,
            summary: `Hovering it shows “${content.text}”, and Escape didn't close it. Content shown on hover or focus must close with Escape, without moving the pointer or focus.` });
      }
    }
    await away();
  }
  await page.evaluate(() => document.querySelectorAll('[data-ts-h]').forEach(e => e.removeAttribute('data-ts-h'))).catch(() => { });
  return findings;
}

/** 2.4.11 Focus Not Obscured: whether the focused element is entirely hidden by something fixed or sticky. Null when not. */
export const focusObscured = page => page.evaluate(() => {
  const e = document.activeElement;
  if (!e || e === document.body || e === document.documentElement) return null;
  const r = e.getBoundingClientRect();
  if (r.width < 1 || r.height < 1) return null;
  const points = [[0.5, 0.5], [0.1, 0.1], [0.9, 0.1], [0.1, 0.9], [0.9, 0.9]].map(([x, y]) => [r.left + r.width * x, r.top + r.height * y])
    .filter(([x, y]) => x >= 0 && y >= 0 && x < innerWidth && y < innerHeight);
  if (!points.length) return null; // off screen altogether: the focus-visible check's, not this one's
  const pinned = n => { for (; n && n !== document.body; n = n.parentElement) if (/fixed|sticky/.test(getComputedStyle(n).position)) return n; return null; };
  let by = null;
  for (const [x, y] of points) {
    const top = document.elementFromPoint(x, y);
    if (!top || top === e || e.contains(top) || top.contains(e)) return null;
    const p = pinned(top);
    if (!p || p.contains(e)) return null;
    by = p;
  }
  return { sel: window.__ts.cssPath(e), html: window.__ts.html(e), by: window.__ts.cssPath(by) };
}).catch(() => null);

/**
 * Message-like elements on screen now (alerts, validation and success messages, toasts) and whether a screen reader
 * hears them: inside a live region, or the focused element (or what describes it).
 */
export const statusMessages = page => page.evaluate(() => {
  const { cssPath, html, visible } = window.__ts;
  const LIVE = '[aria-live]:not([aria-live="off"]), [role=status], [role=alert], [role=log], output';
  const sel = '[class*=alert], [class*=error], [class*=success], [class*=valid], [class*=toast], [class*=snackbar], [class*=notification], [class*=message], [class*=feedback]';
  const a = document.activeElement;
  const describing = new Set((a?.getAttribute('aria-describedby') || '').split(/\s+/).filter(Boolean));
  const found = [...document.querySelectorAll(sel)].filter(e => visible(e) && !e.closest('[aria-hidden="true"], dialog:not([open])'));
  // The outermost of nested matches, so one message is one finding.
  return found.filter(e => !found.some(o => o !== e && o.contains(e))).map(e => ({
    text: (e.innerText || '').replace(/\s+/g, ' ').trim(),
    heard: !!e.closest(LIVE) || !!e.querySelector(LIVE) || (!!a && (e.contains(a) || describing.has(e.id))),
    sel: cssPath(e), html: html(e),
  })).filter(m => m.text && m.text.length <= 200);
}).catch(() => []);

/** 4.1.3: messages that appeared after a click that a screen reader isn't told about. `before` is statusMessages() before it. */
export function unheardMessages(before, after, step) {
  const was = new Set(before.map(m => m.sel + '\n' + m.text));
  return after.filter(m => !m.heard && !was.has(m.sel + '\n' + m.text)).map(m => ({
    id: 'ts-status-message', review: true, target: m.sel, html: m.html,
    summary: `After ${step.replace(/^Click/, 'clicking')}, “${m.text.slice(0, 80)}” appeared outside any live region, and focus didn't move to it, so a screen reader doesn't announce it. If it's a status or error message, put it in a role="status" (or role="alert") region that's on the page before the message is added.`,
  }));
}

/**
 * 1.3.4 Orientation: the page in the other orientation. A "rotate your device" message, or most of the page's text
 * missing in one orientation, is a finding.
 */
export async function orientationCheck(page, viewport, settle) {
  const measure = () => page.evaluate(() => {
    const t = (document.body?.innerText || '').replace(/\s+/g, ' ').trim();
    return { length: t.length, rotate: /\b(rotate|turn) (your )?(device|phone|tablet|screen)\b|\b(portrait|landscape) (mode |orientation )?(only|required)\b/i.test(t) };
  }).catch(() => null);
  const a = await measure();
  await page.setViewportSize({ width: viewport.height, height: viewport.width });
  await page.waitForTimeout(300);
  await settle();
  const b = await measure();
  await page.setViewportSize(viewport);
  await page.waitForTimeout(300);
  await settle();
  if (!a || !b) return [];
  const which = a.rotate ? 'portrait' : b.rotate ? 'landscape' : null;
  if (which) return [{ id: 'ts-orientation', review: false, target: 'body', html: '<body>',
    summary: `In ${which} the page asks to rotate the device instead of showing its content. Content must work in both orientations unless one is essential.` }];
  const [small, large, smallName] = a.length < b.length ? [a.length, b.length, 'portrait'] : [b.length, a.length, 'landscape'];
  if (large > 200 && small / large < 0.5)
    return [{ id: 'ts-orientation', review: true, target: 'body', html: '<body>',
      summary: `In ${smallName} the page shows ${Math.round(100 * small / large)}% of the text it shows in the other orientation. Check nothing is hidden or locked to one orientation.` }];
  return [];
}
