// The HTML report of an unreviewed local scan: fills the report template (report/a11y-report.html) with the scan as
// JSON.
// One self-contained page, screenshots inlined. The page renders everything from the data block.
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { countsAgainst, criteriaFromTags, markKey, splitByMarks } from './assemble.mjs';
import { readingOrder, tabOrder } from './screen-reader.mjs';

const here = new URL('../report/', import.meta.url);
const template = () => readFileSync(new URL('a11y-report.html', here), 'utf8');
const wcag = JSON.parse(readFileSync(new URL('wcag-criteria.json', here), 'utf8')).criteria;
const cap = s => s[0].toUpperCase() + s.slice(1);
const SAFE = /^[A-Za-z0-9._-]+$/;

const level = tags => tags.includes('wcag2a') || tags.includes('wcag21a') ? 'A'
  : tags.includes('wcag2aa') || tags.includes('wcag21aa') ? 'AA'
  : tags.includes('wcag22a') || tags.includes('wcag22aa') ? '2.2 AA' : 'Best practice';
export const label = steps => !steps.length ? 'As loaded' : 'After ' + steps.map(s => s[0].toLowerCase() + s.slice(1)).join(', then ');

/**
 * The report's HTML for a scan (assemble.mjs's shape) in `dir`, with the repo's marks applied and the LLM's likely
 * false positives (review.json's items: rule, target, reason, source) listed apart. A mark wins over a likely one.
 */
export function render(scan, marks, dir, tool, likely = []) {
  const likelyByKey = new Map(likely.map(l => [markKey(l.rule, l.target), l]));
  const likelyOf = i => likelyByKey.get(markKey(i.ruleId, i.target));
  const asIssue = i => ({ ...i, impact: cap(i.impact) });
  const rules = scan.rules.map(r => ({ ...r, impact: cap(r.impact), criteria: criteriaFromTags(r.tags), level: level(r.tags), aiWhy: null, aiFix: null }));
  // A page-scoped mark covers only its pages: the rest of the issue stays open (see splitByMarks).
  const split = [...scan.issues.map(i => [splitByMarks(i, marks), false]), ...scan.review.map(i => [splitByMarks(i, marks), true])];
  const open = split.filter(([s]) => s.open).map(([s, needsReview]) => [s.open, needsReview]);
  const counted = ([i]) => !likelyOf(i);
  const issues = open.filter(x => !x[1] && counted(x)).map(([i]) => i), review = open.filter(x => x[1] && counted(x)).map(([i]) => i);
  const marked = split.filter(([s]) => s.marked).map(([s, needsReview]) => {
    const m = s.mark;
    return { issue: asIssue(s.marked), needsReview, kind: m.kind, kindLabel: m.kind === 'FalsePositive' ? 'False positive' : 'By design', note: m.note ?? null, markedBy: null };
  });
  const likelyList = open.filter(([i]) => likelyOf(i)).map(([i, needsReview]) => {
    const l = likelyOf(i);
    return { issue: asIssue(i), needsReview, reason: l.reason, source: l.source ?? null };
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

  // What a screen reader would say on each UI state, from its saved accessibility tree and Tab order.
  const saved = file => file && SAFE.test(file) && existsSync(join(dir, file)) ? JSON.parse(readFileSync(join(dir, file), 'utf8')) : null;
  const readouts = scan.states.map(s => {
    const tree = saved(s.treeFile), stops = saved(s.tabOrderFile);
    const read = tree ? readingOrder(tree).map(l => [l.depth, l.text, l.problem]) : [];
    const tab = stops ? tabOrder(stops).map(l => [l.text, l.problem]) : null;
    return { id: s.id, label: `${s.pagePath} · ${label(s.steps)}`, read, tab, problems: read.filter(l => l[2]).length + (tab ?? []).filter(l => l[1]).length };
  }).filter(r => r.read.length);

  const data = {
    scan: {
      ...scan, summary: null, issues: issues.map(asIssue), review: review.map(asIssue), marked, likely: likelyList, rules,
      states: scan.states.map(s => ({ ...s, label: label(s.steps) })),
    },
    criteria,
    decided: criteria.filter(c => c.status === 'fail').length,
    baseline: rules.filter(r => countsAgainst(r, scan.standard)).map(r => r.id),
    shots,
    fixedIssues: [],
    readouts,
    standard: scan.standard === 'Wcag22AA' ? 'WCAG 2.2 Level AA' : 'WCAG 2.1 Level AA',
    generatedUtc: new Date().toISOString(),
    unreviewed: tool,
  };
  // As the C# serializer does: <, > and & escaped, so nothing in the data can close the script block.
  const json = JSON.stringify(data).replace(/</g, '\\u003C').replace(/>/g, '\\u003E').replace(/&/g, '\\u0026');
  return template().replace('/*DATA*/null', () => json);
}

/**
 * Writes the report into `outDir` from its scan.json, the repo's marks and the LLM's review.json, when there is one,
 * and returns its path. The file is scan.json's reportFile (the naming standard's name), else report.html (an audit's
 * setups, and scans from before the standard).
 */
export function writeReport(repo, outDir) {
  const read = file => JSON.parse(readFileSync(file, 'utf8'));
  const marksDir = join(repo, '.teststudio', 'marks');
  const marks = existsSync(marksDir) ? readdirSync(marksDir).filter(f => f.endsWith('.json')).map(f => read(join(marksDir, f))) : [];
  const reviewFile = join(outDir, 'review.json');
  const likely = existsSync(reviewFile) ? read(reviewFile).items ?? [] : [];
  const scan = read(join(outDir, 'scan.json'));
  const file = join(outDir, scan.reportFile ?? 'report.html');
  writeFileSync(file, render(scan, marks, outDir, 'Test Studio ts-scan skill', likely));
  return file;
}
