// The master list: every failure and item to review that a scan or an audit found, one entry per rule, element, page
// and setup (browser engine, and device when there is one), with its status across runs. Local to each developer, in
// .teststudio/issues/ (issues.json, and issues.html to read it), which scans and audits keep up to date. An open
// entry keeps the newest screenshot of its element in shots/, as scan folders may be deleted; it's deleted once the entry
// is no longer open.
//
//   node issues.mjs [--repo=<dir>] [--status=pending|open|reopened|no-longer-found|marked|all] [--page=<text>] [--setup=<text>]
//
// Prints the matching entries as JSON (pending, open and reopened, by default) and writes issues.html again.
//
// An entry is "no longer found" only when a later run of the same setup checked its page, the UI state it was found
// in, and the check that finds it; otherwise it stays as it was. Never "fixed": a run can't know that.
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { countsAgainst, criteriaFromTags, splitByMarks } from './assemble.mjs';

const customRules = JSON.parse(readFileSync(new URL('../custom-rules.json', import.meta.url), 'utf8')).rules;
export const STATUS = { open: 'Open', reopened: 'Found again', 'no-longer-found': 'No longer found', marked: 'Marked' };
export const PENDING = ['open', 'reopened'];
const KEEP_RUNS = 10, KEEP_HISTORY = 20;

const dirOf = repo => join(repo, '.teststudio', 'issues');
const engine = browser => (['firefox', 'webkit'].includes(browser) ? browser : 'chromium');
/** Where an issue was seen: "chromium", "webkit · iPhone 15". Scans and audits in the same setup share it. */
export const setupKey = (browser, device) => engine(browser) + (device ? ` · ${device}` : '');
export const setupLabel = key => {
  const [e, device] = key.split(' · ');
  const name = { chromium: 'Chrome or Edge', firefox: 'Firefox', webkit: 'WebKit' }[e] ?? e;
  return device ? `${device}, ${name} emulation` : `Desktop, ${name}`;
};
const stepsKey = steps => (steps ?? []).join(' → ');
const idOf = (rule, target, page, setup) => [rule, target, page.toLowerCase(), setup].join('|');
const capped = (list, n) => list.slice(-n);

/** The list, or an empty one. */
export function load(repo) {
  const file = join(dirOf(repo), 'issues.json');
  return existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : { issues: [] };
}

/** Writes issues.json and issues.html, after deleting the screenshots of entries that aren't open any more. */
export function save(repo, list) {
  const dir = dirOf(repo), shots = join(dir, 'shots');
  mkdirSync(dir, { recursive: true });
  for (const e of list.issues) if (e.shot && !PENDING.includes(e.status)) delete e.shot;
  const kept = new Set(list.issues.map(e => e.shot).filter(Boolean));
  if (existsSync(shots)) for (const f of readdirSync(shots)) if (!kept.has(f)) rmSync(join(shots, f), { force: true });
  list.updated = new Date().toISOString();
  list.issues.sort((a, b) => a.page.localeCompare(b.page) || a.rule.localeCompare(b.rule) || a.target.localeCompare(b.target) || a.setup.localeCompare(b.setup));
  const write = (name, text) => { writeFileSync(join(dir, name + '.tmp'), text); renameSync(join(dir, name + '.tmp'), join(dir, name)); };
  write('issues.json', JSON.stringify({ format: 1, ...list }, null, 2) + '\n');
  write('issues.html', render(list));
  return join(dir, 'issues.html');
}

const setStatus = (entry, status, at, run) => {
  if (entry.status === status) return;
  entry.status = status;
  entry.history = capped([...(entry.history ?? []), { at, run, status }], KEEP_HISTORY);
};

/**
 * Adds a run to the list. `scan` is one scan as assemble.mjs builds it, `run` its scan or audit id, `ran` the checks
 * that ran ('crawl', 'keyboard', 'ui-check', 'audit'). With `repo` and `dir` (the folder with the scan's
 * screenshots), each entry found takes its element's new screenshot. Returns what changed: { added, reopened, noLongerFound }.
 */
export function record(list, { scan, run, at, browser, device, ran, marks, repo, dir }) {
  const setup = setupKey(browser, device);
  const rules = new Map(scan.rules.map(r => [r.id, r]));
  const stepsOf = new Map(scan.states.map(s => [s.id, stepsKey(s.steps)]));
  const checkedStates = new Set(scan.states.map(s => `${s.pagePath.toLowerCase()}|${stepsKey(s.steps)}`));
  // Axe and the scanner's own checks run on every page; the rest only when their check ran. Focus lost comes from
  // clicking through controls, though it's among the keyboard rules.
  const ruleRan = id => { const c = customRules[id]; if (!c) return true; const src = id === 'ts-focus-lost' ? 'crawl' : c.source; return src === 'scanner' || ran.includes(src); };
  const byId = new Map(list.issues.map(e => [e.id, e]));
  const seen = new Set(), changed = { added: [], reopened: [], noLongerFound: [] };

  for (const [issue, review] of [...scan.issues.map(i => [i, false]), ...scan.review.map(i => [i, true])]) {
    const rule = rules.get(issue.ruleId);
    const counted = review || countsAgainst(rule, scan.standard);
    const { open, marked } = splitByMarks(issue, marks);
    // Marked and best-practice results are still there: they keep an entry from looking no longer found.
    for (const o of [...(marked?.occurrences ?? []), ...(counted ? [] : open?.occurrences ?? [])]) seen.add(idOf(issue.ruleId, issue.target, o.pagePath, setup));
    if (!counted) continue;
    for (const o of open?.occurrences ?? []) {
      const id = idOf(issue.ruleId, issue.target, o.pagePath, setup);
      seen.add(id);
      let e = byId.get(id);
      if (!e) {
        e = { id, rule: issue.ruleId, help: rule.help, helpUrl: rule.helpUrl || null, criteria: criteriaFromTags(rule.tags), target: issue.target, page: o.pagePath, setup,
          status: 'open', firstFound: at, history: [{ at, run, status: 'open' }] };
        list.issues.push(e); byId.set(id, e); changed.added.push(e);
      } else if (e.status === 'no-longer-found') { setStatus(e, 'reopened', at, run); changed.reopened.push(e); }
      else if (e.status === 'marked') setStatus(e, 'open', at, run);
      Object.assign(e, { kind: review ? 'review' : 'failure', impact: issue.impact, html: issue.html.slice(0, 400), why: issue.failureSummary, lastFound: at, lastChecked: at });
      e.states = [...new Set([...(e.states ?? []), stepsOf.get(o.stateId) ?? ''])].slice(-KEEP_RUNS);
      e.runs = capped([...new Set([...(e.runs ?? []), run])], KEEP_RUNS);
      const shot = issue.screenshotFile && /^[\w.-]+\.jpg$/.test(issue.screenshotFile) && dir && join(dir, issue.screenshotFile);
      if (shot && existsSync(shot)) {
        e.shot = createHash('sha256').update(id).digest('hex').slice(0, 16) + '.jpg';
        mkdirSync(join(dirOf(repo), 'shots'), { recursive: true });
        copyFileSync(shot, join(dirOf(repo), 'shots', e.shot));
      }
    }
  }

  for (const e of list.issues) {
    if (e.setup !== setup || seen.has(e.id) || !PENDING.includes(e.status) || !ruleRan(e.rule)) continue;
    if (!(e.states ?? ['']).some(s => checkedStates.has(`${e.page.toLowerCase()}|${s}`))) continue;
    setStatus(e, 'no-longer-found', at, run);
    e.lastChecked = at;
    changed.noLongerFound.push(e);
  }
  applyMarks(list, marks, at);
  return changed;
}

/** Entries a mark covers become "marked"; marked ones whose mark is gone are open again, to be checked. */
export function applyMarks(list, marks, at = new Date().toISOString()) {
  for (const e of list.issues) {
    const { mark } = splitByMarks({ ruleId: e.rule, target: e.target, occurrences: [{ pagePath: e.page }] }, marks);
    if (mark && e.status !== 'marked') { setStatus(e, 'marked', at, 'mark'); e.mark = { kind: mark.kind, note: mark.note ?? null }; }
    else if (!mark && e.status === 'marked') { setStatus(e, 'open', at, 'mark removed'); delete e.mark; }
  }
}

/** The pages (as scans name them, "/path" or "/path › view") with pending entries in a setup. */
export const pendingPages = (list, setup) => [...new Set(list.issues.filter(e => e.setup === setup && PENDING.includes(e.status)).map(e => e.page))];

/** The setups with pending entries, and how many. */
export function pendingSetups(list) {
  const n = new Map();
  for (const e of list.issues) if (PENDING.includes(e.status)) n.set(e.setup, (n.get(e.setup) ?? 0) + 1);
  return [...n].map(([setup, count]) => ({ setup, label: setupLabel(setup), count }));
}

export const counts = list => Object.fromEntries(Object.keys(STATUS).map(s => [s, list.issues.filter(e => e.status === s).length]));

/** An entry as Claude reads it. */
export const brief = e => ({ status: e.status, rule: e.rule, help: e.help, kind: e.kind, impact: e.impact, criteria: e.criteria, target: e.target, html: e.html,
  why: e.why, page: e.page, setup: setupLabel(e.setup), firstFound: e.firstFound, lastFound: e.lastFound, lastChecked: e.lastChecked, ...(e.mark ? { mark: e.mark } : {}) });

const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const day = iso => iso ? new Date(iso).toLocaleDateString(undefined, { dateStyle: 'medium' }) : '';

/** issues.html: the list as one self-contained page, filtered in the page itself. */
function render(list) {
  const c = counts(list);
  const setups = [...new Set(list.issues.map(e => e.setup))].sort();
  const rows = list.issues.map(e => `
      <tr data-status="${esc(e.status)}" data-setup="${esc(e.setup)}" data-text="${esc(`${e.rule} ${e.help} ${e.page} ${e.target} ${(e.criteria ?? []).join(' ')}`.toLowerCase())}">
        <td><span class="chip ${esc(e.status)}">${esc(STATUS[e.status])}</span>${e.kind === 'review' ? ' <span class="muted">to review</span>' : ''}</td>
        <td><details><summary>${esc(e.help)} <span class="muted">${esc(e.rule)}</span></summary>
          <dl><dt>Element</dt><dd><code>${esc(e.target)}</code></dd><dt>Markup</dt><dd><code>${esc(e.html)}</code></dd><dt>Found</dt><dd>${esc(e.why)}</dd>
          ${e.mark ? `<dt>Mark</dt><dd>${esc(e.mark.kind === 'FalsePositive' ? 'False positive' : 'By design')}: ${esc(e.mark.note)}</dd>` : ''}
          <dt>History</dt><dd>${(e.history ?? []).map(h => `${esc(day(h.at))}: ${esc(STATUS[h.status])} (${esc(h.run)})`).join('<br>')}</dd>
          ${e.helpUrl ? `<dt>More</dt><dd><a href="${esc(e.helpUrl)}">${esc(e.helpUrl)}</a></dd>` : ''}</dl></details>
          ${e.shot ? `<a class="shot" href="shots/${esc(e.shot)}"><img src="shots/${esc(e.shot)}" alt="The element on ${esc(e.page)}, outlined (opens the full screenshot)" loading="lazy"></a>` : ''}</td>
        <td>${esc((e.criteria ?? []).join(', ') || 'best practice')}</td>
        <td>${esc(e.page)}</td>
        <td>${esc(setupLabel(e.setup))}</td>
        <td>${esc(day(e.firstFound))}</td>
        <td>${esc(day(e.lastChecked))}</td>
      </tr>`).join('');
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Accessibility issues</title>
<style>
  :root { --bg: #ffffff; --fg: #1b1f24; --muted: #57606a; --line: #d0d7de; --panel: #f6f8fa; --link: #0b5cad;
    --open: #b3261e; --open-bg: #fdecea; --again: #8a5300; --again-bg: #fff4e0; --gone: #1a7f37; --gone-bg: #e6f4ea; --marked: #3b4a8f; --marked-bg: #eceffb; }
  @media (prefers-color-scheme: dark) { :root:not([data-theme="light"]) { --bg: #0d1117; --fg: #e6edf3; --muted: #9da7b3; --line: #30363d; --panel: #161b22; --link: #6cb6ff;
    --open: #ff8a80; --open-bg: #3b1714; --again: #f2c06b; --again-bg: #33260d; --gone: #7ee2a0; --gone-bg: #11301c; --marked: #a9b8ff; --marked-bg: #1d2340; } }
  :root[data-theme="dark"] { --bg: #0d1117; --fg: #e6edf3; --muted: #9da7b3; --line: #30363d; --panel: #161b22; --link: #6cb6ff;
    --open: #ff8a80; --open-bg: #3b1714; --again: #f2c06b; --again-bg: #33260d; --gone: #7ee2a0; --gone-bg: #11301c; --marked: #a9b8ff; --marked-bg: #1d2340; }
  * { box-sizing: border-box; }
  body { margin: 0; background: var(--bg); color: var(--fg); font: 16px/1.5 system-ui, -apple-system, "Segoe UI", sans-serif; }
  main { max-width: 1200px; margin: 0 auto; padding: 24px 16px 64px; }
  h1 { font-size: 1.6rem; margin: 0 0 4px; }
  a { color: var(--link); } code { font-size: .85em; overflow-wrap: anywhere; }
  .muted { color: var(--muted); font-size: .9em; }
  .note { background: var(--panel); border: 1px solid var(--line); border-radius: 8px; padding: 12px 16px; }
  .counts { display: flex; flex-wrap: wrap; gap: 8px; padding: 0; list-style: none; }
  .counts li { border: 1px solid var(--line); border-radius: 8px; padding: 8px 12px; background: var(--panel); }
  .counts strong { font-size: 1.3rem; display: block; }
  .filters { display: flex; flex-wrap: wrap; gap: 12px; margin: 16px 0; }
  .filters label { display: flex; flex-direction: column; font-size: .9em; }
  select, input { font: inherit; color: var(--fg); background: var(--bg); border: 1px solid var(--line); border-radius: 6px; padding: 4px 8px; }
  .scroll { overflow-x: auto; }
  table { border-collapse: collapse; width: 100%; min-width: 760px; }
  th, td { text-align: left; vertical-align: top; border-bottom: 1px solid var(--line); padding: 8px; }
  .chip { display: inline-block; border-radius: 999px; padding: 1px 10px; font-size: .85em; white-space: nowrap; }
  .chip.open { color: var(--open); background: var(--open-bg); } .chip.reopened { color: var(--again); background: var(--again-bg); }
  .chip.no-longer-found { color: var(--gone); background: var(--gone-bg); } .chip.marked { color: var(--marked); background: var(--marked-bg); }
  .shot { display: inline-block; margin-top: 6px; }
  .shot img { display: block; max-width: min(240px, 100%); max-height: 96px; object-fit: contain; border: 1px solid var(--line); border-radius: 4px; background: var(--panel); }
  summary { cursor: pointer; } dl { display: grid; grid-template-columns: max-content 1fr; gap: 4px 12px; margin: 8px 0 0; } dd { margin: 0; }
  @media (max-width: 600px) { dl { grid-template-columns: 1fr; } }
</style>
</head>
<body>
<main>
  <h1>Accessibility issues</h1>
  <p class="muted">Updated ${esc(new Date(list.updated).toLocaleString())} · ${list.issues.length} entries, one per rule, element, page and setup</p>
  <p class="note">Every failure and item to review that this developer's scans and audits found. “No longer found” means a later run of the same setup checked that page and UI state and didn't find it; it isn't a fix until a person agrees.</p>
  <ul class="counts" aria-label="Entries by status">${Object.entries(STATUS).map(([s, l]) => `<li><strong>${c[s]}</strong>${esc(l)}</li>`).join('')}</ul>
  <div class="filters">
    <label>Status<select id="f-status"><option value="pending">Open or found again</option>${Object.entries(STATUS).map(([s, l]) => `<option value="${s}">${esc(l)}</option>`).join('')}<option value="">All</option></select></label>
    <label>Setup<select id="f-setup"><option value="">All</option>${setups.map(s => `<option value="${esc(s)}">${esc(setupLabel(s))}</option>`).join('')}</select></label>
    <label>Search<input id="f-text" type="search" placeholder="Rule, page, element or criterion"></label>
  </div>
  <p id="shown" class="muted" aria-live="polite"></p>
  <div class="scroll"><table>
    <thead><tr><th scope="col">Status</th><th scope="col">Issue</th><th scope="col">WCAG</th><th scope="col">Page</th><th scope="col">Setup</th><th scope="col">First found</th><th scope="col">Last checked</th></tr></thead>
    <tbody>${rows}</tbody>
  </table></div>
</main>
<script>
  const rows = [...document.querySelectorAll('tbody tr')];
  const status = document.getElementById('f-status'), setup = document.getElementById('f-setup'), text = document.getElementById('f-text');
  function filter() {
    const s = status.value, u = setup.value, t = text.value.trim().toLowerCase();
    let shown = 0;
    for (const r of rows) {
      const ok = (!s || (s === 'pending' ? ['open', 'reopened'].includes(r.dataset.status) : r.dataset.status === s)) && (!u || r.dataset.setup === u) && (!t || r.dataset.text.includes(t));
      r.hidden = !ok; if (ok) shown++;
    }
    document.getElementById('shown').textContent = shown + ' of ' + rows.length + ' shown';
  }
  [status, setup].forEach(x => x.addEventListener('change', filter)); text.addEventListener('input', filter); filter();
</script>
</body>
</html>
`;
}

// Run directly: list the entries.
if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const runtime = new URL('../../../runtime/lib/', import.meta.url);
  const { UserError, run, requireRepo } = await import(new URL('repo.mjs', runtime));
  const arg = name => process.argv.find(a => a.startsWith(`--${name}=`))?.slice(name.length + 3);
  await run(async () => {
    const repo = requireRepo(arg('repo'));
    const list = load(repo);
    if (!list.issues.length) throw new UserError(2, 'The master list is empty: scan or audit first.');
    const status = arg('status') ?? 'pending';
    if (status !== 'all' && status !== 'pending' && !STATUS[status]) throw new UserError(2, `--status is pending, all, or one of ${Object.keys(STATUS).join(', ')}.`);
    const page = arg('page')?.toLowerCase(), setup = arg('setup')?.toLowerCase();
    const shown = list.issues.filter(e => (status === 'all' || (status === 'pending' ? PENDING.includes(e.status) : e.status === status))
      && (!page || e.page.toLowerCase().includes(page)) && (!setup || setupLabel(e.setup).toLowerCase().includes(setup)));
    const report = save(repo, list);
    const withShot = e => ({ ...brief(e), ...(e.shot ? { screenshot: join(dirOf(repo), 'shots', e.shot) } : {}) });
    process.stdout.write(JSON.stringify({ report, counts: counts(list), pendingSetups: pendingSetups(list), shown: shown.length, issues: shown.map(withShot) }, null, 2) + '\n');
  });
}
