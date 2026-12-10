// The accessibility summary a team sends to its director: one self-contained HTML page with how many WCAG issues the
// latest full audit (not --page, --pending, --device or a stopped one) found at each severity (axe-core's critical,
// serious, moderate, minor). An issue is one rule on one element, counted once however many pages and setups it was
// found in; marked issues aren't counted. Never a conformance claim.
//
//   node status-report.mjs [--repo=<dir>]
//
// Prints one line of JSON with the page's path. Exit codes: 0 done, 2 usage (no full audit).
import { existsSync, readdirSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, sep } from 'node:path';
import { pathToFileURL } from 'node:url';

const runtime = new URL('../../../runtime/lib/', import.meta.url);
const { FOLDER, UserError, run, requireRepo, loadSettings, readJson, appLabel, localDate } = await import(new URL('repo.mjs', runtime));

const SEVERITY = {
  critical: 'Blocks some people from using a feature at all.',
  serious: 'A serious barrier: some people can only get past it with great difficulty.',
  moderate: 'Some people have difficulty, but can get past it.',
  minor: 'An annoyance that makes a task slower or harder.',
};

/**
 * The newest audit that covered the whole app, or null: in any area folder (audits/<Area>/<id>/), or in
 * audits/<id>/ as audits were kept before. Audits from before `onePage` existed count as full.
 */
export function latestFullAudit(repo) {
  const dir = join(repo, FOLDER, 'audits');
  if (!existsSync(dir)) return null;
  const found = readdirSync(dir, { recursive: true }).filter(f => basename(f) === 'audit.json' && f.split(sep).length <= 3)
    .map(f => ({ dir: join(dir, dirname(f)), audit: readJson(join(dir, f)) }))
    .filter(({ audit }) => !audit.pending && !audit.device && !audit.onePage && !audit.stopped)
    .sort((a, b) => String(b.audit.startedUtc).localeCompare(String(a.audit.startedUtc)));
  return found[0] ?? null;
}

const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

export function renderStatus({ audit, appName, owner }) {
  const standard = audit.standard === 'Wcag22AA' ? 'WCAG 2.2 Level AA' : 'WCAG 2.1 Level AA';
  const date = new Date(audit.startedUtc).toLocaleDateString(undefined, { year: 'numeric', month: 'long', day: 'numeric' });
  const ran = audit.setups.filter(s => s.ran), notRun = audit.setups.filter(s => !s.ran);
  const wcag = audit.issues.filter(i => i.criteria.length);
  const count = Object.fromEntries(Object.keys(SEVERITY).map(k => [k, wcag.filter(i => i.impact === k).length]));
  const total = wcag.length, bestPractice = audit.issues.length - total;

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Accessibility summary: ${esc(appName)}</title>
<style>
  :root { --bg: #ffffff; --fg: #1b1f24; --muted: #57606a; --line: #d0d7de; --panel: #f6f8fa;
    --critical: #8c1a12; --serious: #b3261e; --moderate: #8a5300; --minor: #3b4a8f; }
  @media (prefers-color-scheme: dark) { :root:not([data-theme="light"]) { --bg: #0d1117; --fg: #e6edf3; --muted: #9da7b3; --line: #30363d; --panel: #161b22;
    --critical: #ffb4ab; --serious: #ff8a80; --moderate: #f2c06b; --minor: #a9b8ff; } }
  :root[data-theme="dark"] { --bg: #0d1117; --fg: #e6edf3; --muted: #9da7b3; --line: #30363d; --panel: #161b22;
    --critical: #ffb4ab; --serious: #ff8a80; --moderate: #f2c06b; --minor: #a9b8ff; }
  * { box-sizing: border-box; }
  body { margin: 0; background: var(--bg); color: var(--fg); font: 16px/1.5 system-ui, -apple-system, "Segoe UI", sans-serif; }
  main { max-width: 860px; margin: 0 auto; padding: 24px 16px 64px; }
  h1 { font-size: 1.6rem; margin: 0 0 4px; } h2 { font-size: 1.25rem; margin: 32px 0 12px; }
  .muted { color: var(--muted); }
  .note { background: var(--panel); border: 1px solid var(--line); border-radius: 8px; padding: 12px 16px; }
  dl.facts { display: grid; grid-template-columns: max-content 1fr; gap: 4px 16px; margin: 16px 0; } dl.facts dd { margin: 0; } dl.facts dt { color: var(--muted); }
  .tiles { display: grid; grid-template-columns: repeat(auto-fit, minmax(170px, 1fr)); gap: 12px; padding: 0; margin: 0; list-style: none; }
  .tiles li { border: 1px solid var(--line); border-top: 6px solid var(--c); border-radius: 8px; padding: 12px 16px; background: var(--panel); }
  .tiles strong { display: block; font-size: 2.2rem; line-height: 1.1; }
  .tiles .name { font-weight: 600; color: var(--c); }
  .tiles p { margin: 6px 0 0; font-size: .9em; color: var(--muted); }
  .total { font-size: 1.1rem; margin: 16px 0 4px; }
  @media (max-width: 600px) { dl.facts { grid-template-columns: 1fr; } }
  @media print { .tiles li { break-inside: avoid; } }
</style>
</head>
<body>
<main>
  <h1>Accessibility summary: ${esc(appName)}</h1>
  <dl class="facts">
    ${owner ? `<dt>Owner</dt><dd>${esc(owner)}</dd>` : ''}
    <dt>Address</dt><dd>${esc(audit.baseUrl)}</dd>
    <dt>Audited</dt><dd>${esc(date)} against ${esc(standard)}, ${plural(audit.pages.length, 'page')}, ${audit.signedIn ? 'signed in' : 'signed out'}</dd>
    <dt>Tested in</dt><dd>${ran.map(s => esc(s.label)).join('; ')}${notRun.length ? `<br><span class="muted">Not run: ${notRun.map(s => esc(s.label)).join('; ')}</span>` : ''}</dd>
  </dl>

  <h2>WCAG issues by severity</h2>
  <ul class="tiles">
    ${Object.entries(SEVERITY).map(([k, what]) => `<li style="--c: var(--${k})"><strong>${count[k]}</strong><span class="name">${k[0].toUpperCase() + k.slice(1)}</span><p>${esc(what)}</p></li>`).join('\n    ')}
  </ul>
  <p class="total"><strong>${plural(total, 'WCAG issue')}</strong> in all.</p>
  <p class="muted">An issue is one problem on one element, counted once however many pages and browsers it was found in.${bestPractice || audit.review.length ? ` Not counted: ${[bestPractice && plural(bestPractice, 'best-practice issue') + ' (not WCAG failures)', audit.review.length && plural(audit.review.length, 'finding') + ' for a person to review'].filter(Boolean).join(' and ')}.` : ''}</p>

  <p class="note">From Test Studio's automated checks only. Automated checks find some accessibility problems, not all: many WCAG criteria need a person to check them, so 0 issues isn't a pass, and nothing here is a conformance claim.</p>
</main>
</body>
</html>
`;
}

/** Writes the page beside the latest full audit and returns its path. */
export function writeStatusReport(repo) {
  const found = latestFullAudit(repo);
  if (!found) throw new UserError(2, 'There is no full audit to report on. Run the ts-audit skill without --page, --pending or --device, and let it finish.');
  const settings = loadSettings(repo);
  const appName = [settings.appName ?? found.audit.appName, found.audit.area].filter(Boolean).join(' · ');
  const file = join(found.dir, `accessibility-summary-${appLabel(settings, found.audit.area ?? undefined)}-${localDate(new Date(found.audit.startedUtc))}.html`);
  writeFileSync(file, renderStatus({ audit: found.audit, appName, owner: settings.owner ?? null }));
  return file;
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  await run(async () => {
    const repo = requireRepo(process.argv.find(a => a.startsWith('--repo='))?.slice(7));
    process.stdout.write(JSON.stringify({ report: writeStatusReport(repo) }) + '\n');
  });
}
