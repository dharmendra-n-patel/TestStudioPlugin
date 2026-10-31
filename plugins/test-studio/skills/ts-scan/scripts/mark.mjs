// Marks an issue from a scan (the latest unless --scan names one) as a false positive or as by design, in
// .teststudio/marks/, which is committed and reviewed like code. A marked issue no longer counts as a failure, and
// the report lists it with its note (that scan's report is written again). Claude runs it only when the user says an
// issue isn't real, with the user's reason; that includes confirming a likely false positive from review.mjs.
//
// A mark covers the pages the scan found the issue on (`pages` in the mark file), so the same CSS path on another
// page still counts; --page=<path>[,<path>] narrows that to some of them, and --all-pages makes it cover every page
// (for an element every page shares, such as the site header). Marking the same issue on the same pages again
// replaces the mark. Mark files without `pages` (older ones) cover every page.
//
//   node mark.mjs [--repo=<dir>] [--scan=<id>] --rule=<rule id> --target=<css path> --kind=false-positive|by-design --note=<why> [--page=<path>[,<path>]|--all-pages]
//   node mark.mjs [--repo=<dir>] --rule=<rule id> --target=<css path> --remove
//   node mark.mjs [--repo=<dir>] --list
//
// Rule and target are an issue's `rule` and `target` in summary.json. Prints one line of JSON. Exit codes: 0 done,
// 2 usage (the message says what).
import { existsSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { markKey } from './assemble.mjs';
import { writeReport } from './report.mjs';
import * as master from './issues.mjs';

const runtime = new URL('../../../runtime/lib/', import.meta.url);
const { FOLDER, UserError, run, requireRepo, readJson, writeJson } = await import(new URL('repo.mjs', runtime));

const arg = name => process.argv.find(a => a.startsWith(`--${name}=`))?.slice(name.length + 3);
const has = name => process.argv.includes(`--${name}`);
const KINDS = { 'false-positive': 'FalsePositive', 'by-design': 'ByDesign' };
// The master list follows the marks: marked entries, and open again when their mark is removed.
const updateList = (repo, dir) => {
  const list = master.load(repo);
  if (!list.issues.length) return;
  master.applyMarks(list, existsSync(dir) ? readdirSync(dir).filter(f => f.endsWith('.json')).map(f => readJson(join(dir, f))) : []);
  master.save(repo, list);
};

await run(async () => {
  const repo = requireRepo(arg('repo'));
  const dir = join(repo, FOLDER, 'marks');
  const marks = existsSync(dir) ? readdirSync(dir).filter(f => f.endsWith('.json')).map(f => ({ file: join(dir, f), mark: readJson(join(dir, f)) })) : [];

  if (has('list')) {
    process.stdout.write(JSON.stringify(marks.map(({ file, mark }) => ({ file, rule: mark.ruleId, target: mark.selector, pages: mark.pages ?? 'all', kind: mark.kind, note: mark.note ?? null }))) + '\n');
    return;
  }

  const rule = arg('rule'), target = arg('target');
  if (!rule || !target) throw new UserError(2, 'Give the issue as --rule=<rule id> --target=<css path>, as summary.json shows them.');
  const key = markKey(rule, target);
  const same = marks.filter(({ mark }) => markKey(mark.ruleId, mark.selector) === key);
  const scans = join(repo, FOLDER, 'skill-scans');
  const latest = arg('scan') ?? (existsSync(scans) ? readdirSync(scans).filter(d => existsSync(join(scans, d, 'scan.json'))).sort().at(-1) : null);
  if (arg('scan') && !existsSync(join(scans, latest, 'scan.json'))) throw new UserError(2, `There is no scan ${latest} in ${scans}.`);

  if (has('remove')) {
    if (!same.length) throw new UserError(2, `No mark for ${rule} on ${target}.`);
    for (const { file } of same) rmSync(file);
    if (latest) writeReport(repo, join(scans, latest));
    updateList(repo, dir);
    process.stdout.write(JSON.stringify({ removed: same.map(m => m.file) }) + '\n');
    return;
  }

  const kind = KINDS[arg('kind')];
  if (!kind) throw new UserError(2, 'Give --kind=false-positive or --kind=by-design.');
  const note = arg('note')?.trim();
  if (!note) throw new UserError(2, 'Give --note with the reason: marks are reviewed, and the report shows it.');

  // Only an issue the scan found, so a mistyped rule or target can't hide nothing (or something else).
  if (!latest) throw new UserError(2, 'There is no scan yet to mark an issue from. Scan first.');
  const scan = readJson(join(scans, latest, 'scan.json'));
  const found = [...scan.issues, ...scan.review].filter(i => markKey(i.ruleId, i.target) === key);
  if (!found.length)
    throw new UserError(2, `Scan ${latest} has no ${rule} issue on ${target}. Check the rule and target in its summary.json.`);

  // The pages it covers: where the scan found it, or the ones --page names (which it must have been found on).
  const foundOn = [...new Set(found.flatMap(i => (i.occurrences ?? []).map(o => o.pagePath.toLowerCase())))];
  let pages = null;
  if (!has('all-pages')) {
    // Empty entries dropped before the leading "/" goes on, so "/" (the home page) stays a page of its own.
    const wanted = arg('page')?.split(',').map(p => p.trim()).filter(Boolean).map(p => '/' + p.replace(/^\//, '').toLowerCase());
    if (wanted && !wanted.length) throw new UserError(2, 'Give --page a page (--page=about, or --page=/ for the home page), or leave it out to mark the pages the scan found the issue on.');
    pages = [...new Set(wanted ?? foundOn)].sort();
    const missing = pages.filter(p => !foundOn.includes(p));
    if (missing.length) throw new UserError(2, `Scan ${latest} didn't find ${rule} on ${target} on ${missing.join(', ')}; it found it on ${foundOn.join(', ')}.`);
    if (!pages.length) throw new UserError(2, 'The scan has no page for this issue; give --all-pages to mark it everywhere.');
  }

  // One file per rule, element and pages, so marking it again on the same pages replaces that mark; a mark for every
  // page replaces all of the issue's marks.
  const scope = pages ? pages.join(',') : '*';
  for (const { file, mark } of same) if (!pages || (mark.pages ?? ['*']).map(p => p.toLowerCase()).sort().join(',') === scope) rmSync(file);
  const file = join(dir, `${rule.replace(/[^\w-]/g, '_')}-${createHash('sha256').update(pages ? `${key}|${scope}` : key).digest('hex').slice(0, 8)}.json`);
  writeJson(file, { ruleId: rule, selector: target, ...(pages ? { pages } : {}), kind, note, markedAt: new Date().toISOString() });
  writeReport(repo, join(scans, latest));
  updateList(repo, dir);
  process.stdout.write(JSON.stringify({ marked: file, rule, target, pages: pages ?? 'all', kind, note }) + '\n');
});
