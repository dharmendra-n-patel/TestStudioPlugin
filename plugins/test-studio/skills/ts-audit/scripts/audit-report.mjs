// Turns the setups' scans into the audit: one status per WCAG criterion, the issues merged across setups, and the
// HTML page. combine() is pure, so the same scans always give the same audit.
import { readFileSync } from 'node:fs';

const scanScripts = new URL('../../ts-scan/scripts/', import.meta.url);
const { classify, criteriaFromTags, markKey } = await import(new URL('assemble.mjs', scanScripts));
const wcag = JSON.parse(readFileSync(new URL('../../ts-scan/report/wcag-criteria.json', import.meta.url), 'utf8')).criteria;
const coverage = JSON.parse(readFileSync(new URL('../coverage.json', import.meta.url), 'utf8')).criteria;
const { uiCheckCriteria } = JSON.parse(readFileSync(new URL('../../ts-scan/custom-rules.json', import.meta.url), 'utf8'));

export const STATUS = {
  fail: 'Failures found',
  review: 'To review',
  na: 'Not applicable',
  auto: 'No automated failures',
  partial: 'No automated failures; a person checks the rest',
  person: 'Needs a person',
  untested: 'Not tested here',
};

/**
 * The audit from the setups that ran: `runs` are [{ setup, scan, media }] (scan as assemble.mjs builds it), `skipped`
 * the setups that couldn't run ([{ setup, reason }]), `nvda` { listened, reason, transcript }.
 */
export function combine({ header, runs, skipped, marks, nvda, allowDataChanges }) {
  const standard = header.standard;
  const issues = new Map(), review = new Map(), checked = new Set();
  const merge = (into, run, i, rules) => {
    const key = markKey(i.ruleId, i.target);
    const rule = rules.get(i.ruleId);
    let x = into.get(key);
    if (!x) into.set(key, x = { rule: i.ruleId, help: rule.help, helpUrl: rule.helpUrl, impact: i.impact, criteria: criteriaFromTags(rule.tags),
      target: i.target, html: i.html.slice(0, 400), why: i.failureSummary, pages: [], setups: [] });
    // The first setup's screenshot of it, beside the audit's report in that setup's folder.
    if (i.screenshotFile && /^[\w.-]+\.jpg$/.test(i.screenshotFile)) x.shot ??= `${run.setup.id}/${i.screenshotFile}`;
    for (const o of i.occurrences) if (!x.pages.includes(o.pagePath)) x.pages.push(o.pagePath);
    if (!x.setups.includes(run.setup.id)) x.setups.push(run.setup.id);
  };
  for (const run of runs) {
    const rules = new Map(run.scan.rules.map(r => [r.id, r]));
    const { baseline, review: toReview } = classify(run.scan, marks);
    baseline.forEach(i => merge(issues, run, i, rules));
    toReview.forEach(i => merge(review, run, i, rules));
    run.scan.checkedCriteria.forEach(c => checked.add(c));
  }
  const media = runs.some(r => r.media);
  const ran = new Set(runs.map(r => r.setup.id));
  const deviceRan = runs.some(r => r.setup.device);
  const keyboardRan = runs.some(r => r.setup.keyboard);
  const desktopRan = runs.some(r => !r.setup.device), uiCheckRan = runs.some(r => r.setup.full && !r.setup.device);
  const pageCount = new Set(header.pages.map(p => p.split(' › ')[0].toLowerCase())).size; // views are their page's

  const criteria = wcag.filter(c => standard === 'Wcag22AA' || c.version !== '2.2').map(c => {
    const cov = coverage[c.id] ?? { auto: 'none' };
    const failing = [...issues.values()].filter(i => i.criteria.includes(c.id));
    const toCheck = [...review.values()].filter(i => i.criteria.includes(c.id));
    let status, why = null;
    if (failing.length) status = 'fail';
    else if (toCheck.length) status = 'review';
    else if (cov.media && !media) { status = 'na'; why = 'No audio or video was found on the pages checked.'; }
    else if (cov.auto !== 'none' && (checked.has(c.id) || (cov.axe && runs.length))) status = cov.auto === 'full' ? 'auto' : 'partial';
    else if (cov.auto !== 'none') {
      status = 'untested';
      why = cov.needsDataChanges && !allowDataChanges ? 'Checking it chooses options, types or presses keys, which may save data, and data changes aren\'t allowed for this app (allowDataChanges in teststudio.json).'
        : cov.minPages && pageCount < cov.minPages ? `It compares pages, and needs ${cov.minPages} or more; ${pageCount} ${pageCount === 1 ? 'was' : 'were'} checked.`
        : c.id === '1.3.4' && !deviceRan ? 'No device setup ran.'
        : c.id === '1.4.13' && !desktopRan ? 'Content on hover is checked with a mouse, in a desktop setup, and none ran.'
        : uiCheckCriteria.includes(c.id) && !uiCheckRan ? 'The zoom, reflow and text-spacing check runs only in the desktop setup, and it didn\'t run.'
        : !keyboardRan ? 'The keyboard checks need Chrome, Edge or Chromium, and none ran.'
        : 'The checks for it didn\'t complete on any page (see the setups\' reports).';
    } else status = 'person';
    const screenReader = cov.screenReader ? (nvda.listened ? 'NVDA listened: see the transcript.' : `A screen reader is needed to check it: ${nvda.reason}`) : null;
    return { id: c.id, name: c.name, level: c.level, version: c.version, status, label: STATUS[status], why, how: cov.how ?? null, person: cov.person ?? null,
      screenReader, failures: failing.length, toReview: toCheck.length,
      setups: [...new Set([...failing, ...toCheck].flatMap(i => i.setups))] };
  });
  const count = s => criteria.filter(c => c.status === s).length;
  return {
    ...header,
    setups: [
      ...runs.map(r => ({ ...r.setup, ran: true, states: r.scan.states.length, skippedSteps: r.scan.skipped.length,
        failing: [...issues.values()].filter(i => i.setups.includes(r.setup.id)).length, toReview: [...review.values()].filter(i => i.setups.includes(r.setup.id)).length,
        report: `${r.setup.id}/report.html` })),
      ...skipped.map(s => ({ ...s.setup, ran: false, reason: s.reason })),
    ],
    counts: Object.fromEntries(Object.keys(STATUS).map(s => [s, count(s)])),
    criteria,
    issues: [...issues.values()],
    review: [...review.values()],
    media,
    nvda,
    ranSetups: [...ran],
  };
}

const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

/** The audit as one self-contained HTML page. */
export function renderAudit(audit) {
  const setupLabel = new Map(audit.setups.map(s => [s.id, s.label]));
  const chip = s => `<span class="chip ${s}">${esc(STATUS[s])}</span>`;
  const issueRows = (list, kind) => list.map(i => `
      <details class="issue">
        <summary><span class="impact ${esc(i.impact)}">${esc(kind === 'review' ? 'review' : i.impact)}</span> ${esc(i.help)} <span class="muted">(${esc(i.criteria.join(', ') || 'best practice')})</span></summary>
        <dl>
          <dt>Element</dt><dd><code>${esc(i.target)}</code></dd>
          <dt>Markup</dt><dd><code>${esc(i.html)}</code></dd>
          <dt>Found</dt><dd>${esc(i.why)}</dd>
          <dt>Pages</dt><dd>${i.pages.map(esc).join('<br>')}</dd>
          <dt>Setups</dt><dd>${i.setups.map(s => esc(setupLabel.get(s) ?? s)).join(', ')}</dd>
          ${i.shot ? `<dt>Screenshot</dt><dd><a class="shot" href="${esc(i.shot)}"><img src="${esc(i.shot)}" alt="The element on ${esc(i.pages[0])} in ${esc(setupLabel.get(i.shot.split('/')[0]) ?? '')}, outlined (opens the full screenshot)" loading="lazy"></a></dd>` : ''}
          ${i.helpUrl ? `<dt>More</dt><dd><a href="${esc(i.helpUrl)}">${esc(i.helpUrl)}</a></dd>` : ''}
        </dl>
      </details>`).join('');
  const criterionRows = audit.criteria.map(c => `
      <tr class="${c.status}">
        <th scope="row">${esc(c.id)}</th>
        <td>${esc(c.name)} <span class="muted">${esc(c.level)}${c.version === '2.2' ? ', 2.2' : ''}</span></td>
        <td>${chip(c.status)}${c.failures ? ` <span class="muted">${c.failures} issue${c.failures === 1 ? '' : 's'}</span>` : c.toReview ? ` <span class="muted">${c.toReview} to check</span>` : ''}</td>
        <td>${[c.why, c.how && `Checked: ${c.how}`, c.person && `A person checks: ${c.person}`, c.screenReader, c.setups.length ? `In: ${c.setups.map(s => setupLabel.get(s) ?? s).join(', ')}` : null]
          .filter(Boolean).map(t => `<p>${esc(t)}</p>`).join('')}</td>
      </tr>`).join('');
  const setupRows = audit.setups.map(s => `
      <tr>
        <th scope="row">${esc(s.label)}</th>
        <td>${s.ran ? 'Ran' : 'Not run'}</td>
        <td>${s.ran ? `${s.states} UI state${s.states === 1 ? '' : 's'}, ${s.failing} issue${s.failing === 1 ? '' : 's'}, ${s.toReview} to review${s.skippedSteps ? `, ${s.skippedSteps} step${s.skippedSteps === 1 ? '' : 's'} skipped` : ''}` : esc(s.reason)}</td>
        <td>${s.ran ? `<a href="${esc(s.report)}">Report</a>` : ''}</td>
      </tr>`).join('');
  const transcript = audit.nvda.listened ? audit.nvda.transcript.map(g => `
      <details class="said${g.flags.length ? ' flagged' : ''}">
        <summary>${esc(g.page)} · ${esc(g.step)}${g.flags.includes('unavailable') ? ' <span class="chip fail">said “unavailable”</span>' : ''}</summary>
        <ol>${g.said.map(t => `<li>${esc(t)}</li>`).join('')}</ol>
      </details>`).join('') || '<p>NVDA said nothing while the scan ran.</p>' : `<p>${esc(audit.nvda.reason)}</p>`;
  const c = audit.counts;
  const appTitle = audit.area ? `${audit.appName} · ${audit.area}` : audit.appName;
  // As the director's summary counts them: WCAG issues only, each once however many pages and setups it was found in.
  const wcagIssues = audit.issues.filter(i => i.criteria.length);
  const severity = ['critical', 'serious', 'moderate', 'minor'].map(k => [k, wcagIssues.filter(i => i.impact === k).length]);

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Accessibility audit: ${esc(appTitle)}</title>
<style>
  :root { --bg: #ffffff; --fg: #1b1f24; --muted: #57606a; --line: #d0d7de; --panel: #f6f8fa; --link: #0b5cad;
    --fail: #b3261e; --fail-bg: #fdecea; --review: #8a5300; --review-bg: #fff4e0; --ok: #1a7f37; --ok-bg: #e6f4ea; --na: #57606a; --na-bg: #eef1f4; --person: #3b4a8f; --person-bg: #eceffb; }
  @media (prefers-color-scheme: dark) { :root:not([data-theme="light"]) { --bg: #0d1117; --fg: #e6edf3; --muted: #9da7b3; --line: #30363d; --panel: #161b22; --link: #6cb6ff;
    --fail: #ff8a80; --fail-bg: #3b1714; --review: #f2c06b; --review-bg: #33260d; --ok: #7ee2a0; --ok-bg: #11301c; --na: #9da7b3; --na-bg: #21262d; --person: #a9b8ff; --person-bg: #1d2340; } }
  :root[data-theme="dark"] { --bg: #0d1117; --fg: #e6edf3; --muted: #9da7b3; --line: #30363d; --panel: #161b22; --link: #6cb6ff;
    --fail: #ff8a80; --fail-bg: #3b1714; --review: #f2c06b; --review-bg: #33260d; --ok: #7ee2a0; --ok-bg: #11301c; --na: #9da7b3; --na-bg: #21262d; --person: #a9b8ff; --person-bg: #1d2340; }
  * { box-sizing: border-box; }
  body { margin: 0; background: var(--bg); color: var(--fg); font: 16px/1.5 system-ui, -apple-system, "Segoe UI", sans-serif; }
  main { max-width: 1100px; margin: 0 auto; padding: 24px 16px 64px; }
  h1 { font-size: 1.6rem; margin: 0 0 4px; } h2 { font-size: 1.25rem; margin: 40px 0 12px; }
  a { color: var(--link); } code { font-size: .85em; overflow-wrap: anywhere; }
  .muted { color: var(--muted); font-size: .9em; }
  .note { background: var(--panel); border: 1px solid var(--line); border-radius: 8px; padding: 12px 16px; }
  .counts { display: flex; flex-wrap: wrap; gap: 8px; padding: 0; list-style: none; }
  .counts li { border: 1px solid var(--line); border-radius: 8px; padding: 8px 12px; background: var(--panel); }
  .counts strong { font-size: 1.3rem; display: block; }
  .counts li.critical, .counts li.serious { border: 2px solid var(--fail); } .counts li.critical strong, .counts li.serious strong { color: var(--fail); }
  .scroll { overflow-x: auto; }
  table { border-collapse: collapse; width: 100%; min-width: 640px; }
  th, td { text-align: left; vertical-align: top; border-bottom: 1px solid var(--line); padding: 8px; }
  td p { margin: 0 0 4px; }
  .chip { display: inline-block; border-radius: 999px; padding: 1px 10px; font-size: .85em; white-space: nowrap; }
  .chip.fail { color: var(--fail); background: var(--fail-bg); } .chip.review { color: var(--review); background: var(--review-bg); }
  .chip.auto, .chip.partial { color: var(--ok); background: var(--ok-bg); } .chip.na, .chip.untested { color: var(--na); background: var(--na-bg); }
  .chip.person { color: var(--person); background: var(--person-bg); }
  details { border: 1px solid var(--line); border-radius: 8px; padding: 8px 12px; margin: 8px 0; background: var(--panel); }
  summary { cursor: pointer; } dl { display: grid; grid-template-columns: max-content 1fr; gap: 4px 12px; margin: 8px 0 0; } dd { margin: 0; }
  .impact { font-size: .8em; text-transform: uppercase; letter-spacing: .04em; color: var(--fail); } .impact.review, .impact.minor { color: var(--review); }
  .shot { display: inline-block; } .shot img { display: block; max-width: 100%; max-height: 240px; object-fit: contain; border: 1px solid var(--line); border-radius: 4px; background: var(--bg); }
  .said ol { margin: 8px 0 0; padding-left: 24px; } .said.flagged { border-color: var(--fail); }
  @media (max-width: 600px) { dl { grid-template-columns: 1fr; } }
</style>
</head>
<body>
<main>
  <h1>Accessibility audit: ${esc(appTitle)}</h1>
  <p class="muted">${esc(audit.standard === 'Wcag22AA' ? 'WCAG 2.2 Level AA' : 'WCAG 2.1 Level AA')} · ${esc(new Date(audit.startedUtc).toLocaleString())} · ${audit.pages.length} page${audit.pages.length === 1 ? '' : 's'} · ${audit.signedIn ? 'signed in' : 'signed out'} · ${esc(audit.mode)}${audit.device ? ` · ${esc(audit.device)} only` : ''}${audit.pending ? ' · only pages with open issues' : ''}</p>
  <p class="note">An unreviewed, automated audit by Test Studio's ts-audit skill: what this machine could test, and what a person still has to. “No automated failures” isn't a pass, and nothing here is a conformance claim.</p>

  <h2>WCAG issues by severity</h2>
  <ul class="counts" aria-label="WCAG issues by severity">
    ${severity.map(([k, n]) => `<li class="${k}"><strong>${n}</strong>${k[0].toUpperCase() + k.slice(1)}</li>`).join('\n    ')}
  </ul>
  <p class="muted">${wcagIssues.length} WCAG issue${wcagIssues.length === 1 ? '' : 's'} in all. An issue is one problem on one element, counted once however many pages and setups it was found in; best-practice issues, marked issues and findings to review aren't counted.</p>

  <h2>WCAG criteria by status</h2>
  <ul class="counts" aria-label="Criteria by status">
    <li><strong>${c.fail}</strong>${esc(STATUS.fail)}</li>
    <li><strong>${c.review}</strong>${esc(STATUS.review)}</li>
    <li><strong>${c.auto + c.partial}</strong>No automated failures</li>
    <li><strong>${c.person}</strong>${esc(STATUS.person)}</li>
    <li><strong>${c.untested}</strong>${esc(STATUS.untested)}</li>
    <li><strong>${c.na}</strong>${esc(STATUS.na)}</li>
  </ul>

  <h2>Setups</h2>
  <div class="scroll"><table>
    <thead><tr><th scope="col">Setup</th><th scope="col">Run</th><th scope="col">Result</th><th scope="col">Details</th></tr></thead>
    <tbody>${setupRows}</tbody>
  </table></div>

  <h2>WCAG criteria</h2>
  <div class="scroll"><table>
    <thead><tr><th scope="col">Criterion</th><th scope="col">Name</th><th scope="col">Status</th><th scope="col">Notes</th></tr></thead>
    <tbody>${criterionRows}</tbody>
  </table></div>

  <h2>Issues (${audit.issues.length})</h2>
  ${issueRows(audit.issues, 'issue') || '<p>No automated failures.</p>'}

  <h2>To review (${audit.review.length})</h2>
  ${issueRows(audit.review, 'review') || '<p>Nothing to review.</p>'}

  <h2>What NVDA said</h2>
  ${transcript}

  <h2>Pages</h2>
  <ul>${audit.pages.map(p => `<li>${esc(p)}</li>`).join('')}</ul>
</main>
</body>
</html>
`;
}
