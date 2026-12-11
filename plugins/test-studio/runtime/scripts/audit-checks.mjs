// The checks only the ts-audit skill runs (input.audit in a11y-scan.mjs): WCAG 2.2 AA criteria the scan doesn't
// otherwise test. Functions passed to page.evaluate run in the page and use only window.__ts (INIT_SCRIPT in
// a11y-checks.mjs). Rule ids ("ts-…") must match the ts-scan skill's custom-rules.json. They look in the page and in its
// iframes from the app's own host (appFrames), whose elements' selectors go through the iframe ("#chat | button").

import { createRequire } from 'node:module';
import { appFrames, focusedDoc, fromFrames, inFrames } from './a11y-checks.mjs';

const { PNG } = createRequire(import.meta.url)('pngjs');

const MAX_HOVERS = 25;
const MAX_PER_RULE = 50;

/** Audio, video or an embedded player on the page: without any, WCAG 1.2's criteria don't apply. */
export const hasMedia = page => page.evaluate(() => !!document.querySelector('video, audio, object, embed, '
  + 'iframe[src*="youtube"], iframe[src*="vimeo"], iframe[src*="kaltura"], iframe[src*="panopto"], iframe[src*="brightcove"]')).catch(() => false);

/**
 * 2.5.3 Label in Name: a control that shows text but is named by aria-label or aria-labelledby with a name that
 * doesn't contain that text. Text hidden from sight (sr-only) or from screen readers (aria-hidden) isn't "shown".
 */
export const labelInName = (page, max = MAX_PER_RULE) => inFrames(page, max => {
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
}, max).then(per => fromFrames(per).slice(0, max)).catch(() => []);

/**
 * 1.4.11 Non-text Contrast, for form fields: whether the field's edge (a border, or its fill against what's behind
 * it) reaches 3:1, on the field or on a wrapper drawn tightly around it. Findings are for a person to check: an
 * underline, an icon or a label can identify a field too.
 */
export const fieldContrast = (page, max = MAX_PER_RULE) => inFrames(page, max => {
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
}, max).then(per => fromFrames(per).slice(0, max)).catch(() => []);

/**
 * 1.4.13 Content on Hover or Focus: hovers up to MAX_HOVERS controls; content that appears (a tooltip, a popup) must
 * stay while the pointer moves onto it and close with Escape. Browser tooltips from title attributes don't count.
 */
export async function hoverContent(page) {
  const findings = [];
  // The page's controls, then those of the app's iframes, up to MAX_HOVERS in all.
  let hovered = 0;
  for (const { frame: doc, prefix } of await appFrames(page).catch(() => [])) {
    if (hovered >= MAX_HOVERS) break;
    const controls = await doc.evaluate(max => {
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
    }, MAX_HOVERS - hovered).catch(() => 0);
    hovered += controls;
    // What's drawn over the page (positioned, or a tooltip by role or class) and visible now. Visually hidden text (the
    // sr-only pattern is position: absolute too) is never seen, so it isn't content shown on hover.
    const shownNow = () => doc.evaluate(() => {
      const { cssPath, html, visible, srOnly } = window.__ts;
      return [...document.querySelectorAll('body *')].filter(e => {
        if (!visible(e) || e.hasAttribute('data-ts-h')) return false;
        const s = getComputedStyle(e);
        if (srOnly(e, s)) return false;
        return (s.position === 'absolute' || s.position === 'fixed' || e.getAttribute('role') === 'tooltip' || /tooltip|popover/i.test(e.className))
          && (e.innerText || '').trim().length > 0 && !e.closest('[aria-hidden="true"]');
      }).map(e => ({ sel: cssPath(e), html: html(e), text: e.innerText.replace(/\s+/g, ' ').trim().slice(0, 60) }));
    }).catch(() => []);
    const stillShown = sel => doc.evaluate(sel => { try { const e = document.querySelector(sel); return !!e && window.__ts.visible(e); } catch { return false; } }, sel).catch(() => false);
    const away = async () => { await page.mouse.move(1, 1); await page.keyboard.press('Escape').catch(() => { }); await page.waitForTimeout(150); };

    await away();
    for (let k = 0; k < controls; k++) {
      // What's shown with nothing hovered, taken again for each control: content that loads late (a chat widget's
      // button) would otherwise look like it appeared on hover.
      const before = new Set((await shownNow()).map(x => x.sel));
      const trigger = doc.locator(`[data-ts-h="${k}"]`);
      try { await trigger.hover({ timeout: 2000 }); } catch { continue; }
      await page.waitForTimeout(400);
      const appeared = (await shownNow()).filter(x => !before.has(x.sel));
      if (appeared.length) {
        const content = appeared[0];
        const who = await trigger.evaluate((e, prefix) => ({ sel: prefix + window.__ts.cssPath(e), html: window.__ts.html(e) }), prefix).catch(() => null);
        // Hoverable: the pointer moves from the control onto the content without it closing.
        const box = await doc.locator(content.sel).first().boundingBox().catch(() => null);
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
    await doc.evaluate(() => document.querySelectorAll('[data-ts-h]').forEach(e => e.removeAttribute('data-ts-h'))).catch(() => { });
  }
  return findings;
}

/**
 * 2.4.11 Focus Not Obscured: whether the focused element is entirely hidden by something fixed or sticky. Null when not.
 * In an app's iframe, what's fixed in that iframe's document; not what the page draws over the iframe.
 */
export const focusObscured = async page => {
  const at = await focusedDoc(page).catch(() => null);
  if (!at || at.body) return null;
  const hit = await at.frame.evaluate(() => {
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
  return hit && { ...hit, sel: at.prefix + hit.sel, by: at.prefix + hit.by };
};

/**
 * Message-like elements on screen now (alerts, validation and success messages, toasts) and whether a screen reader
 * hears them: inside a live region, the focused element (or what describes it), or inside a dialog that has focus
 * itself (as a dialog just opened does: the user is in it, and its content isn't a message). An element holding form
 * fields isn't a message, whatever its class says (a "feedback-radio-list" of rating buttons).
 */
export const statusMessages = page => inFrames(page, () => {
  const { cssPath, html, visible } = window.__ts;
  const LIVE = '[aria-live]:not([aria-live="off"]), [role=status], [role=alert], [role=log], output';
  const FIELD = 'input:not([type=hidden]), select, textarea, [role=textbox], [role=radio], [role=checkbox], [role=combobox], [role=slider], [role=spinbutton]';
  const sel = '[class*=alert], [class*=error], [class*=success], [class*=valid], [class*=toast], [class*=snackbar], [class*=notification], [class*=message], [class*=feedback]';
  const a = document.activeElement;
  const describing = new Set((a?.getAttribute('aria-describedby') || '').split(/\s+/).filter(Boolean));
  const focusedDialog = a && a.matches('dialog, [role=dialog], [role=alertdialog]') ? a : null;
  const found = [...document.querySelectorAll(sel)].filter(e => visible(e) && !e.closest('[aria-hidden="true"], dialog:not([open])') && !e.matches(FIELD) && !e.querySelector(FIELD));
  // The outermost of nested matches, so one message is one finding.
  return found.filter(e => !found.some(o => o !== e && o.contains(e))).map(e => ({
    text: (e.innerText || '').replace(/\s+/g, ' ').trim(),
    heard: !!e.closest(LIVE) || !!e.querySelector(LIVE) || (!!a && (e.contains(a) || describing.has(e.id))) || !!focusedDialog?.contains(e),
    sel: cssPath(e), html: html(e),
  })).filter(m => m.text && m.text.length <= 200);
}).then(per => fromFrames(per, ['sel'])).catch(() => []);

/**
 * 4.1.3: messages that appeared after a click that a screen reader isn't told about. `before` is statusMessages()
 * before it; `live` is what live regions announced meanwhile (readLive): a message whose text was announced there,
 * by a live region elsewhere on the page, was heard.
 */
export function unheardMessages(before, after, step, live = []) {
  const was = new Set(before.map(m => m.sel + '\n' + m.text));
  const norm = t => (t || '').replace(/\s+/g, ' ').trim().toLowerCase();
  const said = live.map(l => norm(l.text));
  return after.filter(m => !m.heard && !was.has(m.sel + '\n' + m.text) && !said.some(t => t.includes(norm(m.text)))).map(m => ({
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

/**
 * Markup and wording a person used to read for, on the page now (each state):
 *   1.3.5 Identify Input Purpose: a field whose label asks about the user (name, email, phone, address) with no
 *         autocomplete, or autocomplete="off";
 *   1.3.3 Sensory Characteristics: instructions that point to something by its color, shape, place or sound;
 *   3.3.8 Accessible Authentication: a password or one-time-code field that refuses paste, or has autocomplete="off",
 *         and a CAPTCHA;
 *   2.4.6 Headings and Labels: placeholder headings and labels ("Heading", "Field 1"), and two headings in a row
 *         that say the same;
 *   2.5.7 Dragging Movements and 2.5.1 Pointer Gestures: elements that can be dragged, or that take over touch
 *         gestures (touch-action: none).
 * Signs for a person to look at, so all are to review except paste refused, which is plain.
 */
export const markupChecks = (page, max = MAX_PER_RULE) => inFrames(page, max => {
  const { cssPath, html, visible, srOnly } = window.__ts;
  const out = [], counts = {};
  const add = (id, e, summary, review = true) => {
    if ((counts[id] = (counts[id] || 0) + 1) <= max) out.push({ id, review, target: cssPath(e), html: html(e), summary });
  };
  const shown = e => visible(e) && !e.closest('[aria-hidden="true"], [inert]');
  const clean = t => (t || '').replace(/\s+/g, ' ').trim();
  const labelOf = e => clean([...(e.labels ?? [])].map(l => l.innerText).join(' ')
    || e.getAttribute('aria-label')
    || (e.getAttribute('aria-labelledby') || '').split(/\s+/).map(id => document.getElementById(id)?.innerText || '').join(' ')
    || e.getAttribute('placeholder') || e.getAttribute('title'));
  const FIELDS = 'input:not([type]), input[type=text], input[type=email], input[type=tel], input[type=url], input[type=date], input[type=number], textarea, select';

  // 1.3.5: what the label asks for, and the autocomplete token for it.
  const PURPOSES = [
    [/\be-?mail\b/i, 'email address', 'email'], [/\b(phone|telephone|mobile|cell)\b/i, 'phone number', 'tel'],
    [/\b(first|given) ?name\b/i, 'first name', 'given-name'], [/\b(last|family) ?name\b|\bsurname\b/i, 'last name', 'family-name'],
    [/^(your |full )?name\b/i, 'name', 'name'], [/\buser ?name\b|\buser ?id\b/i, 'username', 'username'],
    [/\b(street|mailing|home|postal) address\b|^address( line ?1)?\b/i, 'street address', 'street-address'],
    [/^(city|town)\b/i, 'city', 'address-level2'], [/^(state|province)\b/i, 'state or province', 'address-level1'],
    [/\bzip\b|\bpostal ?code\b|\bpostcode\b/i, 'postal code', 'postal-code'], [/^country\b/i, 'country', 'country-name'],
    [/\b(date of birth|birth ?date|birthday)\b/i, 'date of birth', 'bday'], [/^(organi[sz]ation|company)\b/i, 'organization', 'organization'],
  ];
  for (const e of document.querySelectorAll(FIELDS)) {
    if (!shown(e) || e.disabled || e.readOnly || e.closest('[role=search], search')) continue;
    const ac = (e.getAttribute('autocomplete') || '').trim().toLowerCase();
    if (ac && ac !== 'off' && ac !== 'on') continue; // a token: whether it's valid is axe's autocomplete-valid
    const label = labelOf(e);
    const hit = PURPOSES.find(([re]) => re.test(label));
    if (!hit) continue;
    add('ts-input-purpose', e, `Its label “${label.slice(0, 60)}” asks for ${/^[aeiou]/i.test(hit[1]) ? 'an' : 'a'} ${hit[1]}, and it has ${ac ? `autocomplete="${ac}"` : 'no autocomplete'}. ` +
      `If it asks about the person filling it in, add autocomplete="${hit[2]}" so browsers and assistive technology can fill it in for them.`);
  }

  // 1.3.3: an instruction that names a color, a shape, a place or a sound, with a word in the same sentence that makes
  // it one: a verb or a control's name, and for a place an action ("see the table below" points to content, not a control).
  const ACT = /\b(click|press|tap|select|choose|use|hit|find|look for|see|open)\b|\b(button|link|icon|field|box|menu|panel|tab)\b/i;
  const DO = /\b(click|press|tap|select|choose|use)\b/i;
  const SENSE = [
    [/\b(red|green|blue|yellow|orange|purple|grey|gray)\b (button|link|icon|box|text|field|area|star|circle|arrow|asterisk)\b/i, 'its color', ACT],
    [/\b(round|square|circular|triangular|star-shaped|arrow-shaped)\b|\bthe (circle|triangle|star|arrow) (button|icon|link)\b/i, 'its shape', ACT],
    [/\b(on|in|at|to) the (left|right|top|bottom)\b|\b(top|bottom)[- ](left|right)\b|\b(above|below)\b/i, 'its place on the screen', DO],
    [/\bwhen you hear\b|\b(the|a) (beep|tone|chime|sound)\b/i, 'a sound', ACT],
  ];
  const seen = new Set();
  for (const e of document.body.querySelectorAll('p, li, label, legend, td, dd, span, div, small, strong, em')) {
    if (![...e.childNodes].some(n => n.nodeType === 3 && n.textContent.trim()) || !shown(e) || srOnly(e, getComputedStyle(e))) continue;
    const text = clean(e.innerText);
    if (text.length > 400 || seen.has(text)) continue;
    for (const sentence of text.split(/(?<=[.!?])\s+/)) {
      const kind = SENSE.find(([re, , act]) => re.test(sentence) && act.test(sentence));
      if (!kind) continue;
      seen.add(text);
      add('ts-sensory', e, `“${sentence.slice(0, 120)}” points to something by ${kind[1]}. Check it's also named some other way (its label or text), for people who can't see or hear it.`);
      break;
    }
  }

  // 3.3.8: paste refused (a paste event the page cancels), password managers turned away, a CAPTCHA.
  for (const e of document.querySelectorAll('input[type=password], input[autocomplete="one-time-code"], input[name*=otp i], input[id*=otp i]')) {
    if (!shown(e) || e.disabled) continue;
    let refused = false;
    try {
      const ev = new ClipboardEvent('paste', { clipboardData: new DataTransfer(), bubbles: true, cancelable: true });
      e.dispatchEvent(ev);
      refused = ev.defaultPrevented;
    } catch { }
    if (refused) add('ts-auth', e, 'It refuses paste: pasting into it is cancelled. People who can\'t remember or retype a password or code paste it from a password manager; let them.', false);
    else if ((e.getAttribute('autocomplete') || '').toLowerCase() === 'off')
      add('ts-auth', e, 'It has autocomplete="off", which can keep password managers from filling it in. Use autocomplete="current-password", "new-password" or "one-time-code".');
  }
  for (const e of document.querySelectorAll('iframe[src*="recaptcha"], iframe[src*="hcaptcha"], iframe[src*="turnstile"], .g-recaptcha, .h-captcha, .cf-turnstile, img[src*=captcha i], img[alt*=captcha i], input[name*=captcha i]')) {
    if (!shown(e)) continue;
    add('ts-auth', e, 'A CAPTCHA is part of this step. Check it isn\'t the only way through: a test of recognizing objects or the person\'s own content is allowed; transcribing distorted text or solving a puzzle needs another way.');
    break;
  }

  // 2.4.6: placeholder text left in a heading or label, and the same heading twice in a row.
  const GENERIC_HEADING = /^(heading|title|header|subheading|section( \d+)?|untitled|new (section|heading|page)|text|lorem ipsum.*|placeholder|todo|tbd|test)$/i;
  const GENERIC_LABEL = /^(field|input|text|value|label|textbox|select|enter (text|value)|type here)( ?\d+)?:?$/i;
  const headings = [...document.querySelectorAll('h1, h2, h3, h4, h5, h6, [role=heading]')].filter(shown);
  for (const [i, h] of headings.entries()) {
    const t = clean(h.innerText);
    if (!t) continue; // empty headings are axe's
    if (GENERIC_HEADING.test(t)) add('ts-heading-label', h, `The heading says only “${t}”. Headings should say what the section they introduce is about.`);
    const prev = headings[i - 1];
    if (prev && clean(prev.innerText).toLowerCase() === t.toLowerCase() && prev.tagName === h.tagName && prev.parentElement === h.parentElement)
      add('ts-heading-label', h, `It and the heading before it both say “${t}”. Check each says what its own section is about.`);
  }
  for (const e of document.querySelectorAll(FIELDS + ', input[type=password], input[type=search]')) {
    if (!shown(e)) continue;
    const t = labelOf(e);
    if (t && GENERIC_LABEL.test(t)) add('ts-heading-label', e, `Its label is only “${t}”. Labels should say what to enter.`);
  }

  // 2.5.7 and 2.5.1: dragging (draggable, a sortable list) and custom gestures (touch-action: none). A slider is
  // left out: clicking its track works without dragging.
  for (const e of document.querySelectorAll('[draggable=true], [class*=sortable], [class*=draggable], [class*=drag-handle], [class*=dnd]')) {
    if (!shown(e) || e.matches('input, [role=slider]') || e.parentElement?.closest('[draggable=true], [class*=sortable], [class*=draggable]')) continue;
    add('ts-dragging', e, 'It can be dragged. Check the same can be done with single clicks or taps (Move up and Move down buttons, a menu), without dragging.');
  }
  for (const e of document.body.querySelectorAll('*')) {
    if (getComputedStyle(e).touchAction !== 'none' || e.matches('input, [role=slider]') || !shown(e)) continue;
    const r = e.getBoundingClientRect();
    if (r.width < 24 || r.height < 24 || (e.parentElement && getComputedStyle(e.parentElement).touchAction === 'none')) continue;
    add('ts-gesture', e, 'It turns off the browser\'s touch gestures (touch-action: none), so it handles them itself: a swipe, a pinch, a drawn path. Check everything it does also works with single taps or clicks.');
  }
  return out;
}, max).then(per => fromFrames(per)).catch(() => []);

/**
 * 2.2.2 Pause, Stop, Hide: on the page as loaded, animations that run for more than 5 s (forever, usually), video
 * playing by itself without controls, and carousels set to advance by themselves.
 */
export const movingContent = page => inFrames(page, () => {
  const { cssPath, html, visible } = window.__ts;
  const out = [], seen = [];
  const add = (e, summary) => {
    if (seen.some(s => s === e || s.contains(e)) || out.length >= 20) return;
    seen.push(e);
    out.push({ id: 'ts-moving', review: true, target: cssPath(e), html: html(e), summary });
  };
  for (const a of document.getAnimations?.() ?? []) {
    if (a.playState !== 'running') continue;
    const t = a.effect?.getComputedTiming?.(), e = a.effect?.target;
    if (!t || !(e instanceof Element) || !visible(e) || e.closest('[aria-hidden="true"]')) continue;
    if (!(t.endTime === Infinity || t.endTime > 5000)) continue;
    const r = e.getBoundingClientRect();
    // A small spinner shows something is loading; WCAG lets that move while it does.
    if (r.width < 40 && r.height < 40) continue;
    add(e, `It keeps moving${t.endTime === Infinity ? ', forever' : ` for ${Math.round(t.endTime / 1000)} s`} (an animation), with nothing clicked. Check there's a way to pause, stop or hide it, or that the motion is essential.`);
  }
  for (const v of document.querySelectorAll('video')) {
    if (!visible(v) || v.paused || v.hasAttribute('controls') || !(v.loop || v.duration > 5)) continue;
    add(v, 'A video plays by itself for more than 5 s and shows no controls. Check there\'s a way to pause or stop it.');
  }
  for (const e of document.querySelectorAll('[data-bs-ride=carousel], [data-ride=carousel], [aria-roledescription=carousel i], [class*=carousel][data-interval], [class*=slider][data-autoplay]')) {
    if (!visible(e)) continue;
    add(e, 'It looks like a carousel that advances by itself. Check it can be paused and doesn\'t move on while it has focus or the pointer is over it.');
  }
  return out;
}).then(per => fromFrames(per)).catch(() => []);

/**
 * 2.3.1 Three Flashes: from screenshots of the viewport taken over about 2 s (`frames`: [{ t, png, cssWidth }]), each
 * 160 px square's brightness over time. A flash is a pair of opposing changes of 0.1 or more in relative luminance with
 * the darker state below 0.8; more than three in one second is a finding.
 */
export function flashes(frames) {
  if (frames.length < 6) return [];
  const imgs = frames.map(f => ({ t: f.t, ...PNG.sync.read(f.png) })), { width, height } = imgs[0];
  const LUM = new Float64Array(256).map((_, v) => (v /= 255) <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
  const scale = frames[0].cssWidth / width;
  const cell = Math.max(8, Math.round(160 / scale));
  const found = [];
  for (let y0 = 0; y0 + cell <= height; y0 += cell) for (let x0 = 0; x0 + cell <= width; x0 += cell) {
    const series = imgs.map(img => {
      let sum = 0, n = 0;
      for (let y = y0; y < y0 + cell; y += 2) for (let x = x0; x < x0 + cell; x += 2) {
        const i = (y * width + x) * 4, d = img.data;
        sum += 0.2126 * LUM[d[i]] + 0.7152 * LUM[d[i + 1]] + 0.0722 * LUM[d[i + 2]]; n++;
      }
      return sum / n;
    });
    // The turning points of the brightness: each swing of 0.1 or more the other way is half a flash.
    const swings = [];
    let dir = 0, hi = series[0], lo = series[0], extreme = series[0];
    for (let k = 1; k < series.length; k++) {
      const v = series[k];
      if (dir === 0) {
        hi = Math.max(hi, v); lo = Math.min(lo, v);
        if (hi - lo >= 0.1 && lo < 0.8) { swings.push(imgs[k].t); dir = v === hi ? 1 : -1; extreme = v; }
      } else if (dir === 1) {
        if (v > extreme) extreme = v;
        else if (extreme - v >= 0.1 && v < 0.8) { swings.push(imgs[k].t); dir = -1; extreme = v; }
      } else if (v < extreme) extreme = v;
      else if (v - extreme >= 0.1 && extreme < 0.8) { swings.push(imgs[k].t); dir = 1; extreme = v; }
    }
    for (let a = 0; a + 6 < swings.length; a++) if (swings[a + 6] - swings[a] <= 1000) {
      found.push({ x: Math.round(x0 * scale), y: Math.round(y0 * scale), size: Math.round(cell * scale), rate: Math.round(3000 / Math.max(1, swings[a + 6] - swings[a]) * 10) / 10 });
      break;
    }
  }
  if (!found.length) return [];
  const f = found[0];
  return [{ id: 'ts-flashing', review: true, target: 'body', html: '<body>',
    summary: `The page flashed about ${f.rate} times a second near ${f.x},${f.y} (a ${f.size} px square${found.length > 1 ? `, and ${found.length - 1} more` : ''}), with nothing touched. More than 3 flashes a second can cause seizures: check what flashes, how big and how bright it is.` }];
}

/**
 * 1.4.11 for focus indicators: the focused element photographed with a margin around it (focusShot, while it has
 * focus), then again once Tab has moved on (focusIndicator). What changed between the two is the focus indicator;
 * it should reach 3:1 against what it covers along at least one full side of the element.
 */
export async function focusShot(page) {
  const at = await focusedDoc(page).catch(() => null);
  if (!at || at.body) return null;
  const el = (await at.frame.evaluateHandle(() => document.activeElement).catch(() => null))?.asElement();
  if (!el) return null;
  const info = await el.evaluate((e, prefix) => ({ sel: prefix + window.__ts.cssPath(e), html: window.__ts.html(e) }), at.prefix).catch(() => null);
  // Three times, about 45 ms apart: what changes among them (an animation or a flash nearby) isn't the focus indicator.
  const img = info && await shootAround(page, el);
  if (!img) { await el.dispose(); return null; }
  img.moving = new Uint8Array(img.width * img.height);
  for (let n = 0; n < 2; n++) {
    await page.waitForTimeout(45);
    const again = await shootAround(page, el);
    if (!again || again.width !== img.width || again.height !== img.height) { await el.dispose(); return null; }
    for (let i = 0; i < img.moving.length; i++) {
      const j = i * 4;
      if (Math.abs(img.data[j] - again.data[j]) + Math.abs(img.data[j + 1] - again.data[j + 1]) + Math.abs(img.data[j + 2] - again.data[j + 2]) >= 24) img.moving[i] = 1;
    }
  }
  return { el, img, ...info };
}

async function shootAround(page, el) {
  const b = await el.boundingBox().catch(() => null), vp = page.viewportSize();
  if (!b || !vp || b.width < 1 || b.height < 1) return null;
  const pad = 6, x = Math.max(0, b.x - pad), y = Math.max(0, b.y - pad);
  const w = Math.min(vp.width, b.x + b.width + pad) - x, h = Math.min(vp.height, b.y + b.height + pad) - y;
  if (w < 4 || h < 4) return null;
  const png = await page.screenshot({ type: 'png', scale: 'css', clip: { x, y, width: w, height: h } }).catch(() => null);
  return png && { ...PNG.sync.read(png), w: b.width, h: b.height, x, y };
}

export async function focusIndicator(page, shot) {
  try {
    const off = await shootAround(page, shot.el), on = shot.img;
    if (!off || Math.abs(off.width - on.width) > 1 || Math.abs(off.height - on.height) > 1) return null;
    // Where the control that has focus now draws its own indicator (it's often right beside): not this one's.
    const now = await focusedDoc(page).then(async at => {
      if (at.body) return null;
      const h = await at.frame.evaluateHandle(() => document.activeElement);
      try { return await h.asElement()?.boundingBox(); } finally { await h.dispose(); }
    }).catch(() => null);
    const near = (x, y) => !!now && x + off.x >= now.x - 8 && x + off.x <= now.x + now.width + 8 && y + off.y >= now.y - 8 && y + off.y <= now.y + now.height + 8;
    const lin = v => (v /= 255) <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
    const lum = (d, i) => 0.2126 * lin(d[i]) + 0.7152 * lin(d[i + 1]) + 0.0722 * lin(d[i + 2]);
    const w = Math.min(on.width, off.width), h = Math.min(on.height, off.height), ratios = [];
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const i = (y * on.width + x) * 4, j = (y * off.width + x) * 4;
      if (on.moving[y * on.width + x] || near(x, y)) continue;
      if (Math.abs(on.data[i] - off.data[j]) + Math.abs(on.data[i + 1] - off.data[j + 1]) + Math.abs(on.data[i + 2] - off.data[j + 2]) < 24) continue;
      const a = lum(on.data, i), b = lum(off.data, j);
      ratios.push((Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05));
    }
    // Nothing changed: no visible focus at all, which the Tab walk's focus-visible check reports.
    if (ratios.length < 4) return null;
    const strong = ratios.filter(r => r >= 3).length;
    if (strong >= 8 && strong >= Math.min(on.w, on.h)) return null;
    ratios.sort((a, b) => a - b);
    const best = ratios[Math.floor(ratios.length * 0.9)];
    return { id: 'ts-focus-contrast', review: true, target: shot.sel, html: shot.html,
      summary: `With focus on it, ${ratios.length} px change, and its focus indicator's strongest part has a contrast of ${best.toFixed(2)}:1 against what it covers (${strong} px reach 3:1). WCAG 1.4.11 needs 3:1 for the indicator that shows where focus is.` };
  } finally { await shot.el.dispose().catch(() => { }); }
}

/**
 * 3.3.1 Error Identification and 3.3.3 Error Suggestion, only where data changes are allowed (typing may save): up to
 * six fields that must be filled in or have a format get a wrong value (a space, an "x"), then Tab leaves them. An
 * error that appears must be text, tied to its field or announced, and say how to fix it; a field only restyled is
 * reported too. Returns { findings, reacted }: whether any field showed an error, so the criteria count as checked.
 */
export async function errorMessages(page, settle) {
  const fields = await page.evaluate(() => {
    const { cssPath, html, visible } = window.__ts;
    const sel = 'input[required], textarea[required], input[aria-required=true], textarea[aria-required=true], input[type=email], input[type=url], input[type=tel], input[pattern], input[minlength]';
    return [...document.querySelectorAll(sel)].filter(e => visible(e) && !e.disabled && !e.readOnly && !e.closest('[role=search], search, [aria-hidden="true"]')
      && !['checkbox', 'radio', 'file', 'hidden', 'search', 'password', 'number', 'date', 'range', 'color'].includes(e.type)).slice(0, 6).map((e, k) => {
      e.setAttribute('data-ts-e', String(k));
      return { k, sel: cssPath(e), html: html(e), value: ['email', 'url', 'tel'].includes(e.type) || e.pattern || e.minLength > 1 ? 'x' : ' ' };
    });
  }).catch(() => []);
  if (!fields.length) return { findings: [], reacted: false };
  // What each field's surroundings show: the visible text pieces of the box it sits in, its look and aria-invalid.
  const look = () => page.evaluate(() => [...document.querySelectorAll('[data-ts-e]')].map(e => {
    let box = e.parentElement;
    for (let i = 0; i < 3 && box?.parentElement && box.parentElement.querySelectorAll('input, textarea, select').length <= 1; i++) box = box.parentElement;
    const s = getComputedStyle(e);
    // An error is often just after the field's box (a message under a label that holds the field): the next two
    // elements count too, unless they hold fields of their own.
    const after = [box.nextElementSibling, box.nextElementSibling?.nextElementSibling].filter(x => x && !x.querySelector('input, textarea, select') && !x.matches('input, textarea, select'));
    const texts = [box, ...after].flatMap(x => [x, ...x.querySelectorAll('*')]).filter(x => window.__ts.visible(x) && [...x.childNodes].some(n => n.nodeType === 3 && n.textContent.trim()))
      .map(x => ({ text: x.innerText.replace(/\s+/g, ' ').trim(), live: !!x.closest('[aria-live]:not([aria-live=off]), [role=alert], [role=status]') }));
    const ids = [...(e.getAttribute('aria-describedby') || '').split(/\s+/), ...(e.getAttribute('aria-errormessage') || '').split(/\s+/)].filter(Boolean);
    return { k: +e.getAttribute('data-ts-e'), invalid: e.getAttribute('aria-invalid') === 'true', style: [s.borderColor, s.outlineColor, s.backgroundColor, s.boxShadow].join('|'),
      tied: ids.map(id => document.getElementById(id)?.innerText.replace(/\s+/g, ' ').trim()).filter(Boolean).join(' '),
      label: [...(e.labels ?? [])].map(l => l.innerText).join(' ').replace(/\s+/g, ' ').trim(), texts };
  })).catch(() => []);
  const before = await look();
  for (const f of fields) {
    const field = page.locator(`[data-ts-e="${f.k}"]`);
    await field.fill(f.value, { timeout: 2000 }).catch(() => { });
    await field.press('Tab', { timeout: 2000 }).catch(() => { });
  }
  await page.waitForTimeout(300);
  await settle();
  const after = await look();
  await page.evaluate(() => document.querySelectorAll('[data-ts-e]').forEach(e => e.removeAttribute('data-ts-e'))).catch(() => { });
  const findings = [];
  let reacted = false;
  for (const a of after) {
    const b = before.find(x => x.k === a.k), f = fields.find(x => x.k === a.k);
    if (!b || !f) continue;
    const had = new Set(b.texts.map(t => t.text));
    const error = a.texts.find(t => !had.has(t.text) && t.text.length <= 200);
    const restyled = a.style !== b.style || (a.invalid && !b.invalid);
    if (!error && !restyled) continue;
    reacted = true;
    const what = f.value === ' ' ? 'a space' : '“x”';
    if (!error) {
      findings.push({ id: 'ts-error-identification', review: true, target: f.sel, html: f.html,
        summary: `After entering ${what} and leaving it, the field ${a.invalid ? 'was marked aria-invalid and ' : ''}changed its look, but no error text appeared. If it's showing an error, say what's wrong in text, tied to the field (aria-describedby or aria-errormessage).` });
      continue;
    }
    const tied = a.tied.includes(error.text) || a.label.includes(error.text) || error.live;
    if (!tied) findings.push({ id: 'ts-error-identification', review: true, target: f.sel, html: f.html,
      summary: `After entering ${what} and leaving it, “${error.text.slice(0, 100)}” appeared, but it isn't tied to the field (aria-describedby or aria-errormessage) or announced (a live region), so a screen reader user isn't told.` });
    if (/^(invalid|error|not valid|wrong|incorrect)( (value|input|entry|format|data))?[.!]?$/i.test(error.text))
      findings.push({ id: 'ts-error-suggestion', review: true, target: f.sel, html: f.html,
        summary: `After entering ${what}, the error says only “${error.text}”. Where the fix is known (the format, the length, an example), the message should say it.` });
  }
  return { findings, reacted };
}

/**
 * Facts about one page as loaded, for the cross-page checks: its title, its navigation's links in order, the links in
 * its header, navigation and footer by address, help (contact, support, chat) and where it sits, search and a site map.
 */
export const pageFacts = page => page.evaluate(() => {
  const { cssPath, html, visible } = window.__ts;
  const clean = t => (t || '').replace(/\s+/g, ' ').trim();
  const nameOf = e => clean(e.getAttribute('aria-label') || e.innerText || e.getAttribute('title') || e.querySelector('img[alt]')?.alt);
  const addr = a => { try { const u = new URL(a.href, location.href); return u.origin === location.origin ? (u.pathname.replace(/\/+$/, '') || '/').toLowerCase() : u.href; } catch { return null; } };
  const out = { path: location.pathname, title: clean(document.title), host: location.hostname, navs: [], repeated: [], help: [], search: false, sitemap: false };
  [...document.querySelectorAll('nav, [role=navigation]')].filter(n => !n.closest('[aria-hidden="true"]') && !n.parentElement?.closest('nav, [role=navigation]')).forEach((n, i) => {
    out.navs.push({ key: clean(n.getAttribute('aria-label')) || `navigation ${i + 1}`, sel: cssPath(n), html: html(n).slice(0, 200),
      links: [...n.querySelectorAll('a[href]')].map(a => ({ path: addr(a), name: nameOf(a) })).filter(l => l.path && l.name) });
  });
  const regionOf = e => e.closest('header, [role=banner]') ? 'header' : e.closest('footer, [role=contentinfo]') ? 'footer'
    : e.closest('nav, [role=navigation]') ? 'navigation' : e.closest('aside, [role=complementary]') ? 'sidebar' : 'main content';
  for (const a of document.querySelectorAll('header a[href], nav a[href], footer a[href], [role=banner] a[href], [role=navigation] a[href], [role=contentinfo] a[href]')) {
    const path = addr(a), name = nameOf(a);
    if (path && name && !a.closest('[aria-hidden="true"]')) out.repeated.push({ path, name: name.toLowerCase(), shown: name, region: regionOf(a), sel: cssPath(a), html: html(a) });
  }
  const fixed = e => { for (let n = e; n && n !== document.body; n = n.parentElement) if (getComputedStyle(n).position === 'fixed') return true; return false; };
  for (const e of document.querySelectorAll('a[href], button, [role=button]')) {
    const href = e.getAttribute('href') || '', name = nameOf(e);
    const kind = /^mailto:/i.test(href) ? 'email' : /^tel:/i.test(href) ? 'phone'
      : (/\b(help|support|contact( us)?|faq|live chat|chat|ask (us|a question))\b/i.exec(name)?.[0] || '').toLowerCase();
    if (!kind || e.closest('[aria-hidden="true"]') || !visible(e)) continue;
    out.help.push({ kind, name, region: fixed(e) ? 'fixed corner' : regionOf(e), sel: cssPath(e), html: html(e) });
  }
  out.search = !!document.querySelector('[role=search], search, input[type=search], input[aria-label*=search i], input[placeholder*=search i], form[action*=search i]');
  out.sitemap = [...document.querySelectorAll('a[href]')].some(a => /site ?map|a[-–] ?z index/i.test(a.innerText || ''));
  return out;
}).catch(() => null);

/**
 * The cross-page checks, from pageFacts of each page checked ([{ state, facts }]): 2.4.2 titles shared by pages or left
 * as a template's; 3.2.3 a navigation's links in another order; 3.2.4 a link to one address named differently in the
 * same part of different pages; 3.2.6 help in another part of the page; 2.4.5 fewer than two ways to find pages.
 * Returns { found: [{ state, finding }], checked }: the checks that had enough pages ('consistency' needs 2,
 * 'multiple-ways' 3).
 */
export function acrossPages(pages) {
  const found = [], list = pages.filter(p => p.facts);
  const at = (state, finding) => found.push({ state, finding });
  // 2.4.2
  const GENERIC = /^(home|index|untitled|page|new page|document|default|react app|blazor app|my ?app|web ?app|vite.*|app)$/i;
  const byTitle = new Map();
  for (const p of list) {
    const t = p.facts.title;
    if (t && (GENERIC.test(t) || t.toLowerCase() === p.facts.host.toLowerCase()) && !(p.facts.path === '/' && /^home$/i.test(t)))
      at(p.state, { id: 'ts-page-title', review: true, target: 'title', html: `<title>${t}</title>`, summary: `The page's title is only “${t}”. It should say what this page is (and the site's name).` });
    if (t) byTitle.set(t, [...(byTitle.get(t) || []), p]);
  }
  for (const [t, same] of byTitle) if (same.length > 1)
    for (const p of same) at(p.state, { id: 'ts-page-title', review: true, target: 'title', html: `<title>${t}</title>`,
      summary: `${same.length} pages have the title “${t}” (${same.map(x => x.facts.path).slice(0, 4).join(', ')}). Each page's title should say what that page is.` });
  if (list.length < 2) return { found, checked: [] };
  // 3.2.3: the links two pages' navigations share, in the order each shows them.
  const firstNav = new Map();
  for (const p of list) for (const n of p.facts.navs) {
    const ref = firstNav.get(n.key);
    if (!ref) { firstNav.set(n.key, { p, n }); continue; }
    const shared = new Set(n.links.map(l => l.path).filter(x => ref.n.links.some(l => l.path === x)));
    const order = links => [...new Set(links.map(l => l.path).filter(x => shared.has(x)))];
    const a = order(ref.n.links), b = order(n.links);
    if (a.length > 1 && a.join('\n') !== b.join('\n'))
      at(p.state, { id: 'ts-consistent-nav', review: false, target: n.sel, html: n.html,
        summary: `Its links are in a different order than on ${ref.p.facts.path}: ${b.slice(0, 5).map(x => n.links.find(l => l.path === x).name).join(', ')} here, ${a.slice(0, 5).map(x => ref.n.links.find(l => l.path === x).name).join(', ')} there. Navigation repeated on pages must keep its order.` });
  }
  // 3.2.4: for each address in each part of the page, the names each page gives its links there.
  const names = new Map();
  for (const p of list) {
    const here = new Map();
    for (const r of p.facts.repeated) { const k = r.region + '\n' + r.path; here.set(k, [...new Set([...(here.get(k) || []), r.name])].sort()); }
    for (const [k, n] of here) {
      const ref = names.get(k);
      if (!ref) { names.set(k, { p, n }); continue; }
      if (ref.n.join('|') === n.join('|')) continue;
      const r = p.facts.repeated.find(x => x.region + '\n' + x.path === k && !ref.n.includes(x.name));
      if (r) at(p.state, { id: 'ts-consistent-name', review: true, target: r.sel, html: r.html,
        summary: `The ${r.region}'s link to ${r.path} is named “${r.shown}” here and “${ref.n.join('” or “')}” on ${ref.p.facts.path}. Things that do the same should be named the same on every page.` });
    }
  }
  // 3.2.6: help of one kind in another part of the page.
  const helpAt = new Map();
  for (const p of list) for (const h of p.facts.help) {
    const ref = helpAt.get(h.kind);
    if (!ref) { helpAt.set(h.kind, { p, h }); continue; }
    if (ref.h.region !== h.region && !p.facts.help.some(x => x.kind === h.kind && x.region === ref.h.region))
      at(p.state, { id: 'ts-consistent-help', review: true, target: h.sel, html: h.html,
        summary: `Help (“${h.name}”) is in the ${h.region} here and in the ${ref.h.region} on ${ref.p.facts.path}. Help offered on several pages should be in the same place on each.` });
  }
  const checked = ['consistency'];
  // 2.4.5: a search, a site map, and navigation reaching at least half the pages each count as a way.
  if (list.length >= 3) {
    checked.push('multiple-ways');
    const paths = new Set(list.map(p => (p.facts.path.replace(/\/+$/, '') || '/').toLowerCase()));
    const reached = new Set(list.flatMap(p => p.facts.navs.flatMap(n => n.links.map(l => l.path))).filter(x => paths.has(x)));
    const ways = [list.some(p => p.facts.search) && 'a search', list.some(p => p.facts.sitemap) && 'a site map', reached.size >= paths.size / 2 && 'navigation'].filter(Boolean);
    if (ways.length < 2)
      at(list[0].state, { id: 'ts-multiple-ways', review: true, target: 'body', html: '<body>',
        summary: `Of the ways to find a page, the checked pages offer ${ways.length ? 'only ' + ways[0] : 'none of a search, a site map or navigation reaching most pages'}. Check there's a second (a search, a site map, a table of contents, links between related pages), unless the pages are steps of one process.` });
  }
  return { found, checked };
}
