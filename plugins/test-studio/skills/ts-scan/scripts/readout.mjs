// What a screen reader would say on a scanned page or UI state, as plain text for the chat: the reading order (as the
// down arrow moves through the page) or the Tab order, from the scan's saved accessibility trees. An approximation
// of NVDA in browse mode (screen-reader.mjs), not a recording. Lines with a problem end with "⚠ <problem>".
//
//   node readout.mjs [--repo=<dir>] [--scan=<id>] [--page=<text>]             the UI states, with their problems
//   node readout.mjs [--repo=<dir>] [--scan=<id>] --state=<n> [--tab]        one state's reading order, or Tab order
//   node readout.mjs [--repo=<dir>] [--scan=<id>] [--page=<text>] --problems every line with a problem, once each
//
// The scan is the latest one unless --scan names it. --page keeps the states whose page contains the text ("Sources"
// or "projects/5"). Exit codes: 0 done, 2 usage.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { readingOrder, tabOrder } from './screen-reader.mjs';
import { label } from './report.mjs';

const runtime = new URL('../../../runtime/lib/', import.meta.url);
const { FOLDER, UserError, run, requireRepo, readJson } = await import(new URL('repo.mjs', runtime));

const arg = name => process.argv.find(a => a.startsWith(`--${name}=`))?.slice(name.length + 3);
const has = name => process.argv.includes(`--${name}`);
const out = lines => process.stdout.write(lines.join('\n') + '\n');
const flagged = l => l.problem ? `   ⚠ ${l.problem}` : '';

await run(async () => {
  const repo = requireRepo(arg('repo'));
  const scans = join(repo, FOLDER, 'skill-scans');
  const ids = existsSync(scans) ? readdirSync(scans).filter(d => existsSync(join(scans, d, 'scan.json'))).sort() : [];
  const id = arg('scan') ?? ids.at(-1);
  if (!id || !ids.includes(id)) throw new UserError(2, id ? `There is no scan ${id}.` : 'There is no scan yet. Scan first.');
  const dir = join(scans, id);
  const scan = readJson(join(dir, 'scan.json'));
  const saved = file => file && /^[\w.-]+$/.test(file) && existsSync(join(dir, file)) ? JSON.parse(readFileSync(join(dir, file), 'utf8')) : null;
  const page = arg('page')?.replace(/^\//, '').toLowerCase();
  const states = scan.states.filter(s => s.treeFile && (!page || s.pagePath.toLowerCase().includes(page)));
  if (!scan.states.some(s => s.treeFile)) throw new UserError(2, `Scan ${id} saved no accessibility trees: it ran in ${scan.browser}, or with the tree check off. Scan in Chrome or Edge.`);
  if (!states.length) throw new UserError(2, `No UI state in scan ${id} is on a page matching "${arg('page')}".`);
  const name = s => `${s.pagePath} · ${label(s.steps)}`;
  const readout = s => ({ read: readingOrder(saved(s.treeFile) ?? []), tab: s.tabOrderFile ? tabOrder(saved(s.tabOrderFile) ?? []) : null });

  if (arg('state')) {
    const s = scan.states.find(x => String(x.id) === arg('state'));
    if (!s?.treeFile) throw new UserError(2, `Scan ${id} has no accessibility tree for state ${arg('state')}. Run without --state to list them.`);
    const { read, tab } = readout(s);
    if (has('tab')) {
      if (!tab) throw new UserError(2, `State ${s.id} has no Tab order: it's checked on each page and view as loaded, not on the states its clicks reach.`);
      return out([`Tab order of ${name(s)} (scan ${id}):`, ...tab.map((l, i) => `${i + 1}. ${l.text}${flagged(l)}`)]);
    }
    return out([`Reading order of ${name(s)} (scan ${id}):`, ...read.map(l => `${'  '.repeat(l.depth)}${l.text}${flagged(l)}`)]);
  }

  if (has('problems')) {
    // A shared header's problem would repeat on every state: each is listed once, with where it's heard.
    const seen = new Map();
    for (const s of states) {
      const { read, tab } = readout(s);
      for (const [where, list] of [['reading order', read], ['Tab order', tab ?? []]])
        for (const l of list.filter(x => x.problem)) {
          const key = `${l.text}\n${l.problem}`;
          const e = seen.get(key) ?? { line: l, where: new Set(), states: new Set() };
          e.where.add(where); e.states.add(s.id); seen.set(key, e);
        }
    }
    if (!seen.size) return out([`No line has a problem the readout can tell, in ${states.length} UI states of scan ${id}.`]);
    return out([`Problems in what a screen reader would say (scan ${id}, ${states.length} UI states):`,
      ...[...seen.values()].map(e => `- “${e.line.text}”: ${e.line.problem} (${[...e.where].join(' and ')}; states ${[...e.states].join(', ')})`)]);
  }

  out([`UI states with a readout in scan ${id} (--state=<n> for one, add --tab for its Tab order):`,
    ...states.map(s => { const { read, tab } = readout(s); const n = [...read, ...(tab ?? [])].filter(l => l.problem).length;
      return `${s.id}. ${name(s)}${tab ? ' [Tab order]' : ''}${n ? ` (${n} ${n === 1 ? 'problem' : 'problems'})` : ''}`; })]);
});
