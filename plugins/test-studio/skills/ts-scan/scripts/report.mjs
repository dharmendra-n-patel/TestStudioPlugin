// Port of A11yReport.RenderAsync and AssessmentResult.Build (an unreviewed local scan): fills Test Studio's own
// report template (report/a11y-report.html, copied from TestStudio.Infrastructure/Templates) with the scan as JSON.
// One self-contained page, screenshots inlined. The page renders everything from the data block.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { countsAgainst, criteriaFromTags, markKey } from './assemble.mjs';

const here = new URL('../report/', import.meta.url);
const template = () => readFileSync(new URL('a11y-report.html', here), 'utf8');
const wcag = JSON.parse(readFileSync(new URL('wcag-criteria.json', here), 'utf8')).criteria;
const cap = s => s[0].toUpperCase() + s.slice(1);
const SAFE = /^[A-Za-z0-9._-]+$/;

const level = tags => tags.includes('wcag2a') || tags.includes('wcag21a') ? 'A'
  : tags.includes('wcag2aa') || tags.includes('wcag21aa') ? 'AA'
  : tags.includes('wcag22a') || tags.includes('wcag22aa') ? '2.2 AA' : 'Best practice';
const label = steps => !steps.length ? 'As loaded' : 'After ' + steps.map(s => s[0].toLowerCase() + s.slice(1)).join(', then ');

/** The report's HTML for a scan (assemble.mjs's shape) in `dir`, with the repo's marks applied. */
export function render(scan, marks, dir, tool) {
  const byKey = new Map(marks.map(m => [markKey(m.ruleId, m.selector), m]));
  const markOf = i => byKey.get(markKey(i.ruleId, i.target));
  const asIssue = i => ({ ...i, impact: cap(i.impact) });
  const rules = scan.rules.map(r => ({ ...r, impact: cap(r.impact), criteria: criteriaFromTags(r.tags), level: level(r.tags), aiWhy: null, aiFix: null }));
  const issues = scan.issues.filter(i => !markOf(i)), review = scan.review.filter(i => !markOf(i));
  const marked = [...scan.issues.map(i => [i, false]), ...scan.review.map(i => [i, true])].filter(([i]) => markOf(i)).map(([i, needsReview]) => {
    const m = markOf(i);
    return { issue: asIssue(i), needsReview, kind: m.kind, kindLabel: m.kind === 'FalsePositive' ? 'False positive' : 'By design', note: m.note ?? null, markedBy: null };
  });

  // Each criterion: failed by a rule mapped to it, needs review, no automated failures, or only a person can check.
  const criteriaOf = new Map(rules.map(r => [r.id, r.criteria]));
  const count = (list, id) => list.filter(i => criteriaOf.get(i.ruleId)?.includes(id)).length;
  const criteria = wcag.filter(c => scan.standard === 'Wcag22AA' || c.version !== '2.2').map(c => {
    const failed = count(issues, c.id), toReview = count(review, c.id);
    const status = failed ? 'fail' : toReview ? 'review' : scan.checkedCriteria.includes(c.id) ? 'noautomatedfailures' : 'manual';
    return { id: c.id, name: c.name, level: c.level, version: c.version, status, issues: failed || toReview, note: null, reviewedBy: null };
  });

  const shots = {};
  for (const file of new Set([...issues, ...review].map(i => i.screenshotFile).filter(Boolean)))
    if (SAFE.test(file) && existsSync(join(dir, file))) shots[file] = 'data:image/jpeg;base64,' + readFileSync(join(dir, file)).toString('base64');

  const data = {
    scan: {
      ...scan, summary: null, issues: issues.map(asIssue), review: review.map(asIssue), marked, rules,
      states: scan.states.map(s => ({ ...s, label: label(s.steps) })),
    },
    criteria,
    decided: criteria.filter(c => c.status === 'fail').length,
    baseline: rules.filter(r => countsAgainst(r, scan.standard)).map(r => r.id),
    shots,
    fixedIssues: [],
    standard: scan.standard === 'Wcag22AA' ? 'WCAG 2.2 Level AA' : 'WCAG 2.1 Level AA',
    generatedUtc: new Date().toISOString(),
    unreviewed: tool,
  };
  // As the C# serializer does: <, > and & escaped, so nothing in the data can close the script block.
  const json = JSON.stringify(data).replace(/</g, '\\u003C').replace(/>/g, '\\u003E').replace(/&/g, '\\u0026');
  return template().replace('/*DATA*/null', () => json);
}
