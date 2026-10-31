// The ts-scan skill's one entry point. Claude runs it and reads the summary; it never drives the browser itself.
//
//   node run-scan.mjs [--repo=<dir>] [--page=path] [--depth=quick|standard|deep] [--device="iPhone 15"]
//
// --device emulates one of Playwright's device profiles (screen, touch, user agent, and its browser engine) instead of
// a 1280×800 desktop window.
//
// Reads .teststudio/teststudio.json and pages.json (with --page, discovering that page and its views into it first), runs a11y-scan.mjs from the skills' runtime
// (destructive guard always on), assembles and compares the result, and writes .teststudio/skill-scans/<id>/
// {scan.json,summary.json,report.html} beside the script's screenshots and trees. Progress goes to stderr; stdout
// gets summary.json. Exit codes: 0 done, 2 usage, 3 unreachable or nothing checked, 4 another job is running,
// 5 stopped.
import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync, renameSync } from 'node:fs';
import { join, relative } from 'node:path';
import { build, classify, compare } from './assemble.mjs';
import { writeReport } from './report.mjs';

const runtime = new URL('../../../runtime/lib/', import.meta.url);
const { FOLDER, UserError, run, requireRepo, loadSettings, readJson, isLoopback, isChromium, lockRepo, ensureAnswering } = await import(new URL('repo.mjs', runtime));
const { ensurePackages, runScript, deviceProfile } = await import(new URL('runtime.mjs', runtime));
const { checkRepo, resolveSession } = await import(new URL('session.mjs', runtime));
const { startProgress } = await import(new URL('progress.mjs', runtime));
const { pagesToCheck, scanTargets } = await import(new URL('pages.mjs', runtime));

const KEEP = 5;
const arg = name => process.argv.find(a => a.startsWith(`--${name}=`))?.slice(name.length + 3);
const fail = (code, message) => { throw new UserError(code, message); };
const writeJson = (file, value) => { writeFileSync(file + '.tmp', JSON.stringify(value, null, 2)); renameSync(file + '.tmp', file); };

await run(async () => {
  const repo = requireRepo(arg('repo'));
  const ts = join(repo, FOLDER);
  const settings = loadSettings(repo);
  const { baseUrl, standard } = settings;
  const depth = ['quick', 'standard', 'deep'].includes(arg('depth')) ? arg('depth') : 'standard';
  // Locked first: the progress log is one per repo, and a running job's must not be replaced.
  lockRepo(repo);
  const what = arg('page') ? '/' + arg('page').replace(/^\//, '') : 'the discovered pages';
  const progress = startProgress(repo, `accessibility scan of ${what} at ${baseUrl} (${depth} depth${arg('device') ? `, ${arg('device')}` : ''})`);

  ensurePackages();
  // A device profile decides the browser engine: WebKit for iPhones and iPads.
  const device = arg('device') ? deviceProfile(arg('device'), settings.browser) : null;
  const browser = device?.browser ?? settings.browser;
  checkRepo(repo);
  // The session: TS_SESSION_FILE, else the one the ts-auth skill saved. None: signed out.
  const found = resolveSession(repo, baseUrl);
  const session = found?.file ?? null;
  await ensureAnswering(baseUrl);
  process.stderr.write(found ? `Signed in (${found.from}).\n` : 'No saved sign-in: scanning signed out. Pages behind sign-in will be skipped.\n');

  // Data changes only against a loopback base URL; destructive-looking controls stay unclicked regardless.
  const allowDataChanges = settings.allowDataChanges === true && isLoopback(baseUrl);

  const chromium = isChromium(browser);
  // With --page, that page and its views are discovered first, so the scan has its views as they are now.
  const pages = await pagesToCheck({ repo, settings, session: found, progress, page: arg('page') });

  if (!chromium) process.stderr.write(`In ${browser} the scan skips the keyboard checks and the accessibility tree: they need Chrome, Edge or Chromium.\n`);
  // The UI check zooms and narrows a desktop window; a phone or tablet screen is already small.
  if (device) process.stderr.write(`Emulating ${device.name} in ${browser}, without the UI check (zoom, reflow, text spacing).\n`);
  progress.note(`checking ${pages.length} ${pages.length === 1 ? 'page or view' : 'pages and views'}, ${session ? 'signed in' : 'signed out'}`);

  // The scan's folder, named for when it started.
  const started = new Date();
  const pad = n => String(n).padStart(2, '0');
  const id0 = `${started.getFullYear()}${pad(started.getMonth() + 1)}${pad(started.getDate())}-${pad(started.getHours())}${pad(started.getMinutes())}${pad(started.getSeconds())}`;
  const scansDir = join(ts, 'skill-scans');
  let id = id0;
  for (let n = 2; existsSync(join(scansDir, id)); n++) id = `${id0}-${n}`;
  const outDir = join(scansDir, id);
  mkdirSync(outDir, { recursive: true });

  const checks = settings.checks;
  const input = {
    baseUrl,
    pages: scanTargets(pages),
    storageState: session, loginPath: null, signedIn: !!session,
    allowDataChanges, keepDestructiveGuard: true,
    exclude: settings.excludeRoutes,
    checks: { crawl: checks.crawl !== false, keyboard: chromium && checks.keyboard !== false, uiCheck: depth !== 'quick' && !device && checks.uiCheck !== false, tree: chromium && checks.tree !== false },
    depth, outDir, headless: true, device: device?.name ?? null,
  };
  const inputFile = join(outDir, 'input.json');
  writeFileSync(inputFile, JSON.stringify(input));

  // Run the scan script; its TS_PROGRESS lines become plain progress lines.
  const { code, errors } = await runScript('a11y-scan.mjs', [`--input=${inputFile}`], {
    env: { TEST_STUDIO_BROWSER: browser },
    onProgress: p => {
      process.stderr.write(p.index ? `Checking ${decodeURIComponent(p.page)} (${p.index} of ${pages.length})${p.step ? `: ${p.step}` : ''}\n` : `${p.message}\n`);
      if (p.index) progress.step(`page ${p.index} of ${pages.length} (${p.index - 1} done): ${decodeURIComponent(p.page)}`
        + `${p.step ? `, ${p.step}` : ''}${p.states ? `, ${p.states} UI states so far` : ''}`);
    },
  });
  rmSync(inputFile, { force: true });

  const rawFile = join(outDir, 'raw.json');
  if (!existsSync(rawFile)) { rmSync(outDir, { recursive: true, force: true }); fail(code === 0 ? 1 : 5, `The scan failed (exit code ${code}) and saved nothing. ${errors.join('\n')}`.trim()); }

  const scan = build(readJson(rawFile), {
    appName: new URL(baseUrl).host, baseUrl, standard, browser, device: device?.name ?? null, depth,
    mode: allowDataChanges ? 'Data changes allowed' : 'Read-only',
    startedUtc: started.toISOString(), durationMs: Date.now() - started.getTime(),
  });
  rmSync(rawFile);

  // A scan that opened no page says nothing about the app; saved, it would read as clean and be compared with the next.
  if (!scan.states.length && !scan.stopped) {
    rmSync(outDir, { recursive: true, force: true });
    fail(3, scan.skipped.length && scan.skipped.every(s => s.includes('redirected to sign-in'))
      ? (session ? 'Every page redirected to sign-in: the saved session has expired. Sign in again (the ts-auth skill).' : 'Every page redirected to sign-in. Sign in first (the ts-auth skill).')
      : `None of the ${pages.length} pages and views could be opened, so nothing was checked.${scan.skipped[0] ? ' The first: ' + scan.skipped[0] : ''}`);
  }
  writeJson(join(outDir, 'scan.json'), scan);

  // Marks (committed false positives and by-design issues, see mark.mjs) and the previous comparable scan.
  const marksDir = join(ts, 'marks');
  const marks = existsSync(marksDir) ? readdirSync(marksDir).filter(f => f.endsWith('.json')).map(f => readJson(join(marksDir, f))) : [];
  const engine = b => (['firefox', 'webkit'].includes(b) ? b : 'chromium');
  const previousId = readdirSync(scansDir).filter(d => d < id && existsSync(join(scansDir, d, 'scan.json'))).sort().reverse()
    .find(d => { const s = readJson(join(scansDir, d, 'scan.json')); return s.standard === standard && s.baseUrl.replace(/\/$/, '').toLowerCase() === baseUrl.replace(/\/$/, '').toLowerCase() && engine(s.browser) === engine(browser) && (s.device ?? null) === (device?.name ?? null) && (s.depth === 'quick') === (depth === 'quick'); });
  const change = previousId ? compare(readJson(join(scansDir, previousId, 'scan.json')), scan, marks) : null;

  const { baseline, advisory, review, marked } = classify(scan, marks);
  const rule = new Map(scan.rules.map(r => [r.id, r]));
  const summary = {
    scan: id, folder: relative(repo, outDir), report: join(outDir, 'report.html'), baseUrl, standard, browser, device: device?.name ?? null, depth, mode: scan.mode, signedIn: !!session, stopped: scan.stopped,
    pages: scan.pages, views: scan.views, uiStates: scan.states.length, interactions: scan.interactions,
    counts: { failing: baseline.length, ...Object.fromEntries(['critical', 'serious', 'moderate', 'minor'].map(i => [i, baseline.filter(x => x.impact === i).length])), advisory: advisory.length, review: review.length, marked },
    comparedWith: previousId ?? null,
    change: change && { new: change.new.length, noLongerFound: change.noLongerFound.length },
    skipped: scan.skipped,
    // The issues Claude explains and fixes: rule text, the element, and where it was seen.
    issues: baseline.map(i => ({
      rule: i.ruleId, help: rule.get(i.ruleId).help, helpUrl: rule.get(i.ruleId).helpUrl, impact: i.impact, target: i.target,
      html: i.html.slice(0, 400), why: i.failureSummary, pages: i.occurrences.map(o => o.pagePath), screenshot: i.screenshotFile,
      new: change ? change.new.includes(i) : null,
    })),
    advisory: advisory.map(i => ({ rule: i.ruleId, help: rule.get(i.ruleId).help, impact: i.impact, target: i.target, pages: i.occurrences.map(o => o.pagePath) })),
    review: review.map(i => ({ rule: i.ruleId, help: rule.get(i.ruleId).help, target: i.target, why: i.failureSummary, pages: i.occurrences.map(o => o.pagePath) })),
    // The LLM's likely false positives, from its check of the source (review.mjs). None yet.
    likelyFalsePositives: [],
    noLongerFound: (change?.noLongerFound ?? []).map(i => ({ rule: i.ruleId, target: i.target, pages: i.occurrences.map(o => o.pagePath) })),
  };
  writeJson(join(outDir, 'summary.json'), summary);
  writeReport(repo, outDir);

  // Keep the newest few.
  for (const d of readdirSync(scansDir).sort().reverse().slice(KEEP)) rmSync(join(scansDir, d), { recursive: true, force: true });

  const c = summary.counts;
  const byImpact = ['critical', 'serious', 'moderate', 'minor'].filter(i => c[i]).map(i => `${c[i]} ${i}`).join(', ');
  const result = `${c.failing} failures${byImpact ? ` (${byImpact})` : ''}, ${c.advisory} advisory, ${c.review} to review`
    + (change ? `; since the last scan ${change.new.length} new, ${change.noLongerFound.length} no longer found` : '')
    + `. Report: ${summary.report}`;
  if (scan.stopped) progress.stopped(`partial result, ${result}`); else progress.done(result);

  process.stdout.write(JSON.stringify(summary, null, 2) + '\n');
  process.exit(scan.stopped ? 5 : 0);
});
