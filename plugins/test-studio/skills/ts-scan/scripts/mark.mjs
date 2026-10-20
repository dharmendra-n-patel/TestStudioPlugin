// Marks an issue from the latest scan as a false positive or as by design, in .teststudio/marks/, which is committed
// and reviewed like code. A marked issue no longer counts as a failure, and the report lists it with its note (the
// latest scan's report is written again). Claude runs it only when the user says an issue isn't real, with the
// user's reason; that includes confirming a likely false positive from review.mjs.
//
//   node mark.mjs [--repo=<dir>] --rule=<rule id> --target=<css path> --kind=false-positive|by-design --note=<why>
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

const runtime = new URL('../../../runtime/lib/', import.meta.url);
const { FOLDER, UserError, run, requireRepo, readJson, writeJson } = await import(new URL('repo.mjs', runtime));

const arg = name => process.argv.find(a => a.startsWith(`--${name}=`))?.slice(name.length + 3);
const has = name => process.argv.includes(`--${name}`);
const KINDS = { 'false-positive': 'FalsePositive', 'by-design': 'ByDesign' };

await run(async () => {
  const repo = requireRepo(arg('repo'));
  const dir = join(repo, FOLDER, 'marks');
  const marks = existsSync(dir) ? readdirSync(dir).filter(f => f.endsWith('.json')).map(f => ({ file: join(dir, f), mark: readJson(join(dir, f)) })) : [];

  if (has('list')) {
    process.stdout.write(JSON.stringify(marks.map(({ file, mark }) => ({ file, rule: mark.ruleId, target: mark.selector, kind: mark.kind, note: mark.note ?? null }))) + '\n');
    return;
  }

  const rule = arg('rule'), target = arg('target');
  if (!rule || !target) throw new UserError(2, 'Give the issue as --rule=<rule id> --target=<css path>, as summary.json shows them.');
  const key = markKey(rule, target);
  const same = marks.filter(({ mark }) => markKey(mark.ruleId, mark.selector) === key);
  const scans = join(repo, FOLDER, 'skill-scans');
  const latest = existsSync(scans) ? readdirSync(scans).filter(d => existsSync(join(scans, d, 'scan.json'))).sort().at(-1) : null;

  if (has('remove')) {
    if (!same.length) throw new UserError(2, `No mark for ${rule} on ${target}.`);
    for (const { file } of same) rmSync(file);
    if (latest) writeReport(repo, join(scans, latest));
    process.stdout.write(JSON.stringify({ removed: same.map(m => m.file) }) + '\n');
    return;
  }

  const kind = KINDS[arg('kind')];
  if (!kind) throw new UserError(2, 'Give --kind=false-positive or --kind=by-design.');
  const note = arg('note')?.trim();
  if (!note) throw new UserError(2, 'Give --note with the reason: marks are reviewed, and the report shows it.');

  // Only an issue the latest scan found, so a mistyped rule or target can't hide nothing (or something else).
  if (!latest) throw new UserError(2, 'There is no scan yet to mark an issue from. Scan first.');
  const scan = readJson(join(scans, latest, 'scan.json'));
  if (![...scan.issues, ...scan.review].some(i => markKey(i.ruleId, i.target) === key))
    throw new UserError(2, `The latest scan (${latest}) has no ${rule} issue on ${target}. Check the rule and target in its summary.json.`);

  // One file per rule and element, so marking it again replaces the mark.
  for (const { file } of same) rmSync(file);
  const file = join(dir, `${rule.replace(/[^\w-]/g, '_')}-${createHash('sha256').update(key).digest('hex').slice(0, 8)}.json`);
  writeJson(file, { ruleId: rule, selector: target, kind, note, markedAt: new Date().toISOString() });
  writeReport(repo, join(scans, latest));
  process.stdout.write(JSON.stringify({ marked: file, rule, target, kind, note }) + '\n');
});
