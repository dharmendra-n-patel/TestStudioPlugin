// What every ts-* skill needs about the repo: finding it, its settings, setting up .teststudio/, route rules, the lock
// and whether the app answers.
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { failActive } from './progress.mjs';

export const FOLDER = '.teststudio';
export const FORMAT = 1;
/** The local-only entries in .teststudio/.gitignore. */
export const IGNORED = ['pages.json', 'skill-scans/', 'audits/', 'issues/', '.lock'];

/** An error whose message is for the user, with its exit code: 2 usage, 3 unreachable, 4 locked. */
export class UserError extends Error { constructor(code, message) { super(message); this.code = code; } }

/** The nearest folder from `start` upward with .teststudio/teststudio.json, or null. */
export function findRepo(start = process.cwd()) {
  for (let d = resolve(start); ; d = dirname(d)) {
    if (existsSync(join(d, FOLDER, 'teststudio.json'))) return d;
    if (dirname(d) === d) return null;
  }
}

/** The repo for a command, or a UserError saying how to set one up. */
export function requireRepo(start) {
  return findRepo(start) ?? (() => { throw new UserError(2, 'No .teststudio/teststudio.json here or above. Set it up with the ts-discover skill (it takes the app\'s URL).'); })();
}

export const readJson = file => JSON.parse(readFileSync(file, 'utf8'));

/** Written to a temporary name and moved into place, with the format number. */
export function writeJson(file, value) {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file + '.tmp', JSON.stringify({ format: FORMAT, ...value }, null, 2) + '\n');
  renameSync(file + '.tmp', file);
}

/**
 * teststudio.json with the defaults; a newer format than this knows is refused. The standard is WCAG 2.2 AA unless
 * it says Wcag21AA (in any case): a misspelt value doesn't quietly drop to 2.1.
 */
export function loadSettings(repo) {
  const s = readJson(join(repo, FOLDER, 'teststudio.json'));
  if ((s.format ?? 0) > FORMAT) throw new UserError(2, 'teststudio.json was written by a newer version of the test-studio plugin. Update the plugin.');
  return {
    baseUrl: 'http://localhost:5000', includeRoutes: [], excludeRoutes: [], startPages: [], standard: 'Wcag22AA',
    allowDataChanges: false, browser: 'chrome', testBrowsers: [], ...s,
    checks: { crawl: true, keyboard: true, uiCheck: true, tree: true, ...(s.checks ?? {}) },
    standard: /^wcag21aa$/i.test(String(s.standard ?? '').trim()) ? 'Wcag21AA' : 'Wcag22AA',
  };
}

/** A name part: anything but letters, digits and dots becomes one hyphen (so "_" stays the separator). */
/** A name with spaces and characters a file name can't hold turned to hyphens. */
export const namePart = s => String(s).trim().replace(/[^A-Za-z0-9.]+/g, '-').replace(/^-+|-+$/g, '');

/**
 * The app's name and area as reports show them: teststudio.json's appName (else the app's host), and the area (--area,
 * else teststudio.json's) or null.
 */
export const appTitle = (settings, area = settings.area) => ({ appName: settings.appName?.trim() || new URL(settings.baseUrl).host, area: area?.trim() || null });

/** "ChatAIU-Admin": the app's name and area for a file name. */
export function appLabel(settings, area = settings.area) {
  const { appName, area: a } = appTitle(settings, area);
  return [appName, a].filter(Boolean).map(namePart).join('-');
}

/** The day, local time, as YYYY-MM-DD. */
export const localDate = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

/**
 * Every scan, oldest first, as { id, dir }: in skill-scans/<Area>/<id>/, or in skill-scans/<id>/ where scans were
 * kept before.
 */
export function scanFolders(repo) {
  const root = join(repo, FOLDER, 'skill-scans'), found = [];
  if (!existsSync(root)) return found;
  for (const d of readdirSync(root, { withFileTypes: true }).filter(d => d.isDirectory())) {
    if (existsSync(join(root, d.name, 'scan.json'))) { found.push({ id: d.name, dir: join(root, d.name) }); continue; }
    for (const e of readdirSync(join(root, d.name))) if (existsSync(join(root, d.name, e, 'scan.json'))) found.push({ id: e, dir: join(root, d.name, e) });
  }
  return found.sort((a, b) => a.id.localeCompare(b.id));
}

/** The scan with this id, else the newest one when no id is given; null when there's none. */
export const findScan = (repo, id) => (id ? scanFolders(repo).findLast(s => s.id === id) : scanFolders(repo).at(-1)) ?? null;

/** A run's folder name: when it started, local time, as YYYYMMDD-HHMMSS. */
export const runId = d => `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}-${[d.getHours(), d.getMinutes(), d.getSeconds()].map(n => String(n).padStart(2, '0')).join('')}`;

/**
 * The scan or audit to resume (kind: 'skill-scans' or 'audits'): the one with this id, else the newest, among the runs
 * in any area folder whose run.json says they didn't finish. Throws a UserError (2) when there's none.
 */
export function unfinishedRun(repo, kind, id) {
  const root = join(repo, FOLDER, kind), found = [];
  if (existsSync(root)) for (const area of readdirSync(root, { withFileTypes: true }).filter(d => d.isDirectory())) {
    for (const r of readdirSync(join(root, area.name))) {
      const file = join(root, area.name, r, 'run.json');
      if (existsSync(file)) { const run = readJson(file); if (!run.finished) found.push({ id: r, dir: join(root, area.name, r), run }); }
    }
  }
  found.sort((a, b) => a.id.localeCompare(b.id));
  const what = kind === 'audits' ? 'audit' : 'scan';
  const pick = id && id !== true ? found.findLast(r => r.id === id) : found.at(-1);
  if (!pick) throw new UserError(2, found.length ? `There is no unfinished ${what} ${id}. Unfinished: ${found.map(r => r.id).join(', ')}.` : `There is no unfinished ${what} to resume.`);
  return pick;
}

/** A run's report file by the naming standard: <App>[-<Area>]_AccessibilityScan_<YYYY-MM-DD>.html. */
export const reportFileName = (settings, area, started) => `${appLabel(settings, area)}_AccessibilityScan_${localDate(started)}.html`;

/**
 * Writes .teststudio/ at `root`; on an existing one, adds only what's missing. Returns a line per change. A new
 * teststudio.json takes `browser` (chrome or msedge) when given.
 */
export function initRepo(root, url, browser) {
  const dir = join(root, FOLDER), done = [];
  const rel = p => relative(root, p).replace(/\\/g, '/');
  mkdirSync(dir, { recursive: true });
  const settingsFile = join(dir, 'teststudio.json');
  if (!existsSync(settingsFile)) {
    writeJson(settingsFile, {
      baseUrl: (url ?? 'http://localhost:5000').replace(/\/+$/, ''), includeRoutes: [], excludeRoutes: [], startPages: [], standard: 'Wcag22AA',
      checks: { crawl: true, keyboard: true, uiCheck: true, tree: true }, allowDataChanges: false, browser: browser ?? 'chrome', testBrowsers: [],
    });
    done.push(`Created ${rel(settingsFile)}`);
  } else if (url) done.push(`Kept ${rel(settingsFile)} as it is; change its baseUrl to use ${url} every time.`);

  const ignoreFile = join(dir, '.gitignore');
  const ignore = existsSync(ignoreFile) ? readFileSync(ignoreFile, 'utf8').split(/\r?\n/) : null;
  const missing = IGNORED.filter(e => !ignore?.some(l => l.trim() === e));
  if (missing.length) {
    // The file's trailing blank lines dropped first, so the new entries follow the last one.
    const lines = [(ignore ?? ['# Local to each developer: written by the test-studio skills, never committed.']).join('\n').trimEnd(), ...missing].join('\n') + '\n';
    writeFileSync(ignoreFile, lines);
    done.push(ignore ? `Added ${missing.join(', ')} to ${rel(ignoreFile)}` : `Created ${rel(ignoreFile)}`);
  }
  for (const d of ['marks'].map(x => join(dir, x)).filter(x => !existsSync(x))) { mkdirSync(d); done.push(`Created ${rel(d)}/`); }
  return done;
}

/** Whether a URL's host is this machine. */
export function isLoopback(url) {
  try {
    const h = new URL(url).hostname.toLowerCase();
    return h === 'localhost' || h === '[::1]' || /^127\./.test(h);
  } catch { return false; }
}

export const isChromium = browser => !['firefox', 'webkit'].includes(browser);

/** Route rules as discovery takes them: trimmed, a leading "/" added, no duplicates. */
export const routeList = rules => [...new Map((Array.isArray(rules) ? rules : String(rules ?? '').split('\n'))
  .map(x => x.trim()).filter(Boolean).map(x => (x.startsWith('/') || x.startsWith('*') ? x : '/' + x)).map(x => [x.toLowerCase(), x])).values()];

/** Whole-path, case-insensitive match with * wildcards; a trailing slash is ignored (except on the root). */
export function routeMatches(pattern, path) {
  const trim = p => (p.length > 1 ? p.replace(/\/+$/, '') : p);
  const re = '^' + trim(pattern).replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\\\*/g, '.*') + '$';
  return new RegExp(re, 'i').test(trim(path));
}

/** Whether discovery keeps a page at this path: not excluded, and included when there are include rules. */
export function keepsRoute(settings, path) {
  const include = routeList(settings.includeRoutes);
  return !routeList(settings.excludeRoutes).some(p => routeMatches(p, path)) && (!include.length || include.some(p => routeMatches(p, path)));
}

/**
 * One job per repo: .lock holds the job's process id and is removed when that process exits. One left behind by a
 * process that's gone (a crash) is taken over, as is one whose id the system has since given to another program
 * (Windows reuses ids soon: a killed job's went to a Chrome process). When the program can't be told, it's held.
 */
export function lockRepo(repo) {
  const file = join(repo, FOLDER, '.lock');
  const node = basename(process.execPath).replace(/\.exe$/i, '').toLowerCase();
  const program = pid => {
    const r = process.platform === 'win32'
      ? spawnSync('tasklist', ['/FI', `PID eq ${pid}`, '/FO', 'CSV', '/NH'], { encoding: 'utf8', windowsHide: true, timeout: 10_000 })
      : spawnSync('ps', ['-p', String(pid), '-o', 'comm='], { encoding: 'utf8', timeout: 10_000 });
    const name = process.platform === 'win32' ? /^"([^"]+)"/.exec(r.stdout ?? '')?.[1] : (r.stdout ?? '').trim();
    return name ? basename(name).replace(/\.exe$/i, '').toLowerCase() : null;
  };
  const alive = pid => {
    try { process.kill(pid, 0); } catch (e) { if (e.code !== 'EPERM') return false; }
    const name = program(pid);
    return name === null || name === node;
  };
  for (let retry = false; ; retry = true) {
    try { writeFileSync(file, String(process.pid), { flag: 'wx' }); break; }
    catch (e) {
      if (e.code !== 'EEXIST') throw e;
      let pid = 0;
      try { pid = Number(readFileSync(file, 'utf8').trim()); } catch { }
      if (retry || (pid && alive(pid))) throw new UserError(4, 'Another Test Studio job is running in this repo. Wait for it to finish.');
      try { unlinkSync(file); } catch { }
    }
  }
  process.on('exit', () => { try { if (readFileSync(file, 'utf8').trim() === String(process.pid)) unlinkSync(file); } catch { } });
}

/**
 * Throws a UserError (3) when the app doesn't answer within 10 seconds. A certificate Node rejects counts as answering:
 * the browser does the real browsing with its own trust store (Node in system-CA mode rejects the trusted, self-signed
 * ASP.NET dev certificate with DEPTH_ZERO_SELF_SIGNED_CERT).
 */
export async function ensureAnswering(baseUrl) {
  try { await fetch(baseUrl, { signal: AbortSignal.timeout(10_000), redirect: 'manual' }); }
  catch (e) {
    if (/CERT|UNABLE_TO_|HOSTNAME_MISMATCH/.test(e.cause?.code ?? '')) return;
    throw new UserError(3, `${baseUrl} isn't answering. Start the app, or fix baseUrl in .teststudio/teststudio.json.`);
  }
}

/** "3 pages", "1 page". */
export const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

/** Runs `main`, printing a UserError's message and exiting with its code; either way the progress log says it failed. */
export async function run(main) {
  try { await main(); }
  catch (e) {
    failActive(e instanceof UserError ? e.message : `unexpected error: ${e.message}`);
    if (!(e instanceof UserError)) throw e;
    process.stderr.write(e.message + '\n');
    process.exit(e.code);
  }
}
