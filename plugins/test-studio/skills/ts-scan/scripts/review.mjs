// Records what Claude found checking a scan's issues against the app's source: an issue that is likely a false
// positive, with the reason and where in the source it shows. Kept in the scan's own folder (review.json, local and
// never committed); the scan itself doesn't change, so comparisons don't either. The report is written again: likely
// false positives are listed apart, as not confirmed, and not counted as failures. A person confirms one with
// mark.mjs, which makes it a committed mark.
//
//   node review.mjs [--repo=<dir>] [--scan=<id>] --rule=<rule id> --target=<css path> --reason=<why> [--source=<file:line>]
//   node review.mjs [--repo=<dir>] [--scan=<id>] --rule=<rule id> --target=<css path> --withdraw
//   node review.mjs [--repo=<dir>] [--scan=<id>] --list
//
// The scan is the latest one unless --scan names it. Prints one line of JSON. Exit codes: 0 done, 2 usage.
import { existsSync, readdirSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { markKey } from './assemble.mjs';
import { writeReport } from './report.mjs';

const runtime = new URL('../../../runtime/lib/', import.meta.url);
const { FOLDER, UserError, run, requireRepo, readJson, writeJson } = await import(new URL('repo.mjs', runtime));

const arg = name => process.argv.find(a => a.startsWith(`--${name}=`))?.slice(name.length + 3);
const has = name => process.argv.includes(`--${name}`);

await run(async () => {
  const repo = requireRepo(arg('repo'));
  const scans = join(repo, FOLDER, 'skill-scans');
  const ids = existsSync(scans) ? readdirSync(scans).filter(d => existsSync(join(scans, d, 'scan.json'))).sort() : [];
  const id = arg('scan') ?? ids.at(-1);
  if (!id || !ids.includes(id)) throw new UserError(2, id ? `There is no scan ${id}.` : 'There is no scan yet to review. Scan first.');
  const dir = join(scans, id);
  const file = join(dir, 'review.json');
  const items = existsSync(file) ? readJson(file).items ?? [] : [];

  if (has('list')) { process.stdout.write(JSON.stringify({ scan: id, likelyFalsePositives: items }) + '\n'); return; }

  const rule = arg('rule'), target = arg('target');
  if (!rule || !target) throw new UserError(2, 'Give the issue as --rule=<rule id> --target=<css path>, as summary.json shows them.');
  const key = markKey(rule, target);
  const rest = items.filter(i => markKey(i.rule, i.target) !== key);

  let next;
  if (has('withdraw')) {
    if (rest.length === items.length) throw new UserError(2, `${rule} on ${target} isn't listed as a likely false positive in scan ${id}.`);
    next = rest;
  } else {
    const reason = arg('reason')?.trim();
    if (!reason) throw new UserError(2, 'Give --reason: what in the source shows the issue is a false positive.');
    const scan = readJson(join(dir, 'scan.json'));
    const issue = [...scan.issues, ...scan.review].find(i => markKey(i.ruleId, i.target) === key);
    if (!issue) throw new UserError(2, `Scan ${id} has no ${rule} issue on ${target}. Check the rule and target in its summary.json.`);
    next = [...rest, { rule, target, reason, source: arg('source')?.trim() || null, pages: issue.occurrences.map(o => o.pagePath), at: new Date().toISOString() }];
  }

  writeJson(file, { scan: id, items: next });
  // summary.json says the same as the report.
  const summaryFile = join(dir, 'summary.json');
  if (existsSync(summaryFile)) {
    writeFileSync(summaryFile + '.tmp', JSON.stringify({ ...readJson(summaryFile), likelyFalsePositives: next }, null, 2));
    renameSync(summaryFile + '.tmp', summaryFile);
  }
  writeReport(repo, dir);
  process.stdout.write(JSON.stringify({ scan: id, likelyFalsePositives: next.length, report: join(dir, 'report.html') }) + '\n');
});
