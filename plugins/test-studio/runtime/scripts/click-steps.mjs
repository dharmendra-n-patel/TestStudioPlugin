// How discovery reaches a page or view the app only opens by clicking (a link whose href is a placeholder that a click
// handler overrides, a table row, a tab), and how the scan gets back to it. A step finds the element the same way in
// both: a CSS selector, optionally narrowed to elements containing some text, and its index among the matches.
//   { css: 'a[href="Sources"]', nth: 0, label: 'Sources' }
//   { css: 'tr', text: 'Agent Testing', nth: 0, label: 'Agent Testing' }
// A step with `fill` types that text into the element instead of clicking it ({{run}} becomes this process's marker),
// as discovery does to send a message in a chat box. It changes data, so only apps that allow that get one.
//   { css: 'textarea[placeholder="Send a message..."]', nth: 0, label: 'Send a message...', fill: '{{run}} Hello' }
// A step on an element in an iframe (one from the app's own host, such as a chat widget's) has `frame`: the selectors of
// the iframes leading to it, outermost first. Without it, the step is on the page itself.
//   { css: 'button', text: 'Leave feedback', nth: 0, label: 'Leave feedback', frame: ['#iu-chat-dialog-iframe'] }

/** This process's test-data marker, as generated tests make theirs ('TS' and six characters). */
export const runMarker = 'TS' + Date.now().toString(36).slice(-6);

/** The element a step clicks. */
export function stepLocator(page, step) {
  const root = (step.frame ?? []).reduce((r, sel) => r.frameLocator(sel), page);
  const all = step.text ? root.locator(step.css).filter({ hasText: step.text }) : root.locator(step.css);
  return all.nth(step.nth ?? 0);
}

/** A step in words, as the scan's states and the report show it. */
export const describeStep = step => step.fill != null
  ? `Type “${step.fill}” in “${step.label || step.text || step.css}”`
  : `Click “${step.label || step.text || step.css}”`;

/** Whether replaying the steps changes data (one of them types something in). */
export const changesData = steps => (steps ?? []).some(step => step.fill != null);

/** Clicks (or types into) each step in turn, waiting for the page to settle after each; null when all worked, else what failed. */
export async function replaySteps(page, steps, settle) {
  for (const step of steps) {
    try {
      // What's typed is sent by the next click; settlePage waits out the reply (a chat's answer) after it.
      if (step.fill != null) { await stepLocator(page, step).fill(step.fill.replaceAll('{{run}}', runMarker), { timeout: 5000 }); page.__tsSentAt = Date.now(); }
      else await stepLocator(page, step).click({ timeout: 5000 });
    }
    catch (e) { return `${describeStep(step)} failed: ${String(e.message).replace(/\u001b\[[0-9;]*m/g, '').split('\n')[0].trim()}`; }
    await settle();
  }
  return null;
}

/**
 * Opens a scenario's page as the scan does (observe and record use it; generated tests write the same in TypeScript,
 * PlaywrightSourceGenerator.OpenSource): a view by loading the page it was clicked on and replaying the clicks, a page
 * by its URL and, when the app sends that URL elsewhere and the page has steps, by its clicks too. Returns the clicks
 * replayed (none for a page that opened by URL); throws an Error saying what failed.
 */
export async function openTarget(page, url, steps, view, settle) {
  const load = async target => { await page.goto(target, { waitUntil: 'load', timeout: 30000 }); await settle(); };
  const samePath = (a, b) => new URL(a).pathname.replace(/\/+$/, '').toLowerCase() === new URL(b).pathname.replace(/\/+$/, '').toLowerCase();
  if (!view) {
    await load(url);
    if (!steps || samePath(page.url(), url)) return [];
  }
  const from = new URL(steps.from, url).toString();
  await load(from);
  const error = await replaySteps(page, steps.clicks, settle);
  if (error) throw new Error(`Clicking through from ${steps.from} failed: ${error}`);
  if (!view && !samePath(page.url(), url)) throw new Error(`Clicking through from ${steps.from} went to ${new URL(page.url()).pathname} instead`);
  return steps.clicks;
}

/** The --steps argument (base64url JSON, PageOpening.ScriptArguments), or null. */
export const readStepsArg = raw => { if (!raw) return null; try { return JSON.parse(Buffer.from(raw, 'base64url').toString('utf8')); } catch { return null; } };

/**
 * Names of controls that may change data or start work in the app, which read-only discovery and scans never click.
 * Icon buttons are often named by their icon ("trash"), so those count too. Sign-out is checked separately.
 */
export const actionName = /\b(delete|remove|trash|save|submit|send|pay|purchase|buy|order|checkout|confirm|approve|reject|publish|unpublish|archive|restore|reset|clear|update|create|add|new|copy|duplicate|clone|move|import|export|upload|download|run|rerun|start|stop|retrain|train|training|schedule|sync|refresh|reindex|rebuild|generate|execute|trigger|deploy|enable|disable|activate|deactivate|revoke|grant|invite|impersonate|assign|unassign)\b/i;

/**
 * Names actionName matches that only change what the page shows, matched whole so "Clear filters and save" still
 * counts as an action: clearing a field or the filters, and copying to the clipboard.
 */
const pageOnlyName = /^(clear|reset)( all| the| current)? (value|values|field|input|text|search|selection|filters?|dates?|date filters?)$|^copy( \w+)? to( the)? clipboard$/i;

/** Whether a control's name says it may change data or start work (actionName, less pageOnlyName). */
export const mayChangeData = name => actionName.test(name ?? '') && !pageOnlyName.test((name ?? '').replace(/\s+/g, ' ').trim());

/** Names of controls that delete or end something: discovery never sends a chat message through one. */
export const destructiveName = /\b(delete|remove|discard|archive|purge|erase|destroy|deactivate|unsubscribe|revoke|terminate)/i;

/**
 * With keepDestructiveGuard (the skills always set it), scans and discovery never click a control named like this, even
 * when the app allows data changes. Icon buttons are often named by their icon, hence trash.
 */
export const looksDestructive = name => destructiveName.test(name ?? '') || /\btrash\b/i.test(name ?? '');

/** A CSS attribute selector for an exact value. */
export const attrSelector = (tag, name, value) => `${tag}[${name}="${String(value).replace(/["\\]/g, '\\$&')}"]`;
