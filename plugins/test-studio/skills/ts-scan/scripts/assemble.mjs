// Turns the scan script's raw.json into one issue per rule and element, and compares two scans. Pure functions, no I/O, so the
// same raw.json always gives the same scan.json.
import { readFileSync } from 'node:fs';

const customRules = JSON.parse(readFileSync(new URL('../custom-rules.json', import.meta.url), 'utf8'));
export const IMPACTS = ['critical', 'serious', 'moderate', 'minor'];
const rank = impact => { const i = IMPACTS.indexOf(String(impact ?? '').toLowerCase()); return i < 0 ? 3 : i; };

// A row step in a CSS path as cssPath (a11y-checks.mjs) writes it: tr:nth-of-type(n), li[role=option]:nth-of-type(n).
const TABLE_ROW = /\b(tr|[a-z][a-z0-9-]*\[role=(?:row|option)\]):nth-of-type\(\d+\)/;
const GUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;

/** The same element failing the same rule is one issue wherever it appears; a table row stands for every row. */
export function issueKey(ruleId, place, html) {
  return TABLE_ROW.test(place)
    ? `${ruleId}\n${place.replace(new RegExp(TABLE_ROW, 'g'), '$1')}`
    : `${ruleId}\n${place}\n${html.replace(/\s+/g, ' ').trim().replace(GUID, '')}`;
}

/** "wcag111" → "1.1.1". */
export const criteriaFromTags = tags => [...new Set(tags.map(t => /^wcag(\d)(\d)(\d+)$/.exec(t)).filter(Boolean).map(m => `${m[1]}.${m[2]}.${m[3]}`))];

/** Counts against the standard: WCAG 2.1 A/AA always, 2.2 additions only under 2.2, best practices never. */
export function countsAgainst(rule, standard) {
  const t = rule.tags;
  const is21 = t.some(x => ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'].includes(x));
  const is22 = t.includes('wcag22a') || t.includes('wcag22aa');
  return is21 || (standard === 'Wcag22AA' && is22);
}

export function build(raw, header) {
  const issues = new Map(), review = new Map(), rules = new Map(), rowsOf = new Map();
  const passed = new Set(), checkedCriteria = new Set(), states = [];

  for (const s of raw.states) {
    const state = { id: s.id, pagePath: s.pagePath, pageTitle: s.pageTitle, url: s.url, steps: s.steps, snapshotFile: s.snapshotFile, treeFile: s.treeFile, tabOrderFile: s.tabOrderFile, newIssues: 0 };
    states.push(state);
    for (const p of s.passes) { passed.add(p.id); criteriaFromTags(p.tags).forEach(c => checkedCriteria.add(c)); }
    for (const c of s.checked ?? [])
      (c === 'keyboard' ? customRules.walkCriteria : c === 'ui-check' ? customRules.uiCheckCriteria : customRules.auditCriteria[c] ?? []).forEach(x => checkedCriteria.add(x));

    for (const r of s.results) {
      const rule = ruleFor(r, rules);
      if (!rule) continue;
      criteriaFromTags(rule.tags).forEach(c => checkedCriteria.add(c));
      const into = r.review ? review : issues;
      for (const n of r.nodes) {
        const place = n.key ?? n.target;
        // A finding keyed by a name (ts-duplicate-name) is one issue whichever element stands for it.
        const key = issueKey(r.id, place, n.sameName ? '' : n.html);
        const seen = into.get(key);
        if (seen) {
          rowsOf.get(seen)?.add(place);
          if (!seen.occurrences.some(o => o.pagePath === state.pagePath)) seen.occurrences.push({ pagePath: state.pagePath, stateId: state.id });
          seen.screenshotFile ??= n.shot ?? null;
          continue;
        }
        const issue = {
          ruleId: r.id, impact: n.impact ? IMPACTS[rank(n.impact)] : rule.impact, target: n.target, html: n.html,
          failureSummary: n.summary.trim(), screenshotFile: n.shot ?? null, occurrences: [{ pagePath: state.pagePath, stateId: state.id }],
        };
        into.set(key, issue);
        if (TABLE_ROW.test(place)) rowsOf.set(issue, new Set([place]));
        if (!r.review) state.newIssues++;
      }
    }
  }
  for (const [issue, rows] of rowsOf) if (rows.size > 1) issue.failureSummary += `\nThe same in ${rows.size - 1} more row${rows.size === 2 ? '' : 's'}.`;

  const byRule = (a, b) => (a.ruleId < b.ruleId ? -1 : a.ruleId > b.ruleId ? 1 : 0);
  const pageOf = p => p.split(' › ')[0];
  return {
    ...header,
    axeVersion: raw.axeVersion, interactions: raw.interactions, stopped: raw.stopped, skipped: raw.skipped, uiChecks: raw.uiChecks,
    pages: new Set(states.map(s => pageOf(s.pagePath).toLowerCase())).size,
    views: new Set(states.map(s => s.pagePath.toLowerCase()).filter(p => p.includes(' › '))).size,
    states,
    issues: [...issues.values()].sort((a, b) => rank(a.impact) - rank(b.impact) || b.occurrences.length - a.occurrences.length || byRule(a, b)),
    review: [...review.values()].sort((a, b) => rank(a.impact) - rank(b.impact) || byRule(a, b)),
    rules: [...rules.values()].sort((a, b) => rank(a.impact) - rank(b.impact) || (a.id < b.id ? -1 : 1)),
    passedRules: [...passed].sort(),
    checkedCriteria: [...checkedCriteria].sort(),
  };
}

// The rule a result belongs to, added the first time it's seen; its impact is the worst seen. Null for an unknown "ts-" id.
function ruleFor(r, rules) {
  const custom = customRules.rules[r.id];
  if (!custom && r.id.startsWith('ts-')) return null;
  const impact = custom?.impact ?? IMPACTS[rank(r.impact)];
  const known = rules.get(r.id);
  if (known) { if (rank(impact) < rank(known.impact)) known.impact = impact; return known; }
  const rule = custom
    ? { id: r.id, help: custom.help, description: custom.description, helpUrl: custom.helpUrl, impact, tags: custom.tags, source: custom.source }
    : { id: r.id, help: r.help ?? r.id, description: r.description ?? '', helpUrl: r.helpUrl ?? '', impact, tags: r.tags ?? [], source: 'axe' };
  rules.set(r.id, rule);
  return rule;
}

/** How marks and the comparison match results across scans: one rule on one element. */
export const markKey = (ruleId, target) => `${ruleId}|${target}`;

/**
 * One issue split by the repo's marks: the part on pages a mark covers (with that mark) and the open rest, each null
 * when empty. A mark matches one rule on one element; with `pages` it covers only those pages, so the same selector
 * on another page (a generic path like "main > div > p") stays open. A mark without `pages` covers every page.
 */
export function splitByMarks(issue, marks) {
  const key = markKey(issue.ruleId, issue.target);
  const same = marks.filter(m => markKey(m.ruleId, m.selector) === key);
  const markFor = page => same.find(m => !m.pages || m.pages.some(p => p.toLowerCase() === page.toLowerCase()));
  const occurrences = issue.occurrences ?? [];
  if (!occurrences.length) { const m = same.find(x => !x.pages); return m ? { open: null, marked: issue, mark: m } : { open: issue, marked: null, mark: null }; }
  const covered = occurrences.filter(o => markFor(o.pagePath)), rest = occurrences.filter(o => !markFor(o.pagePath));
  return {
    open: rest.length ? (covered.length ? { ...issue, occurrences: rest } : issue) : null,
    marked: covered.length ? (rest.length ? { ...issue, occurrences: covered } : issue) : null,
    mark: covered.length ? markFor(covered[0].pagePath) : null,
  };
}

/** The scan's issues split by the repo's marks (.teststudio/marks/*.json) and the standard. */
export function classify(scan, marks) {
  const rule = new Map(scan.rules.map(r => [r.id, r]));
  const issues = scan.issues.map(i => splitByMarks(i, marks)), reviews = scan.review.map(i => splitByMarks(i, marks));
  const open = issues.map(s => s.open).filter(Boolean), review = reviews.map(s => s.open).filter(Boolean);
  return {
    baseline: open.filter(i => countsAgainst(rule.get(i.ruleId), scan.standard)),
    advisory: open.filter(i => !countsAgainst(rule.get(i.ruleId), scan.standard)),
    review,
    marked: [...issues, ...reviews].filter(s => s.marked).length,
  };
}

/**
 * New and no-longer-found baseline issues since `previous`, as A11yScanCompare.Diff: matched by rule, selector and
 * page. New: no page it's on had that rule on that selector before (so a page-level issue on a newly checked page is
 * new). No longer found: no page it was on that `current` checked has it now; unchecked pages count for nothing.
 * Never "fixed": the scan can't know that. Returns the issues themselves.
 */
export function compare(previous, current, marks) {
  const checkedPages = new Set(current.states.map(s => s.pagePath.toLowerCase()));
  const keys = i => i.occurrences.filter(o => checkedPages.has(o.pagePath.toLowerCase()))
    .map(o => `${markKey(i.ruleId, i.target)}|${o.pagePath.toLowerCase()}`);
  const was = classify(previous, marks).baseline, is = classify(current, marks).baseline;
  const before = new Set(was.flatMap(keys)), now = new Set(is.flatMap(keys));
  return {
    new: is.filter(i => keys(i).every(k => !before.has(k))),
    noLongerFound: was.filter(i => { const k = keys(i); return k.length > 0 && k.every(x => !now.has(x)); }),
  };
}
