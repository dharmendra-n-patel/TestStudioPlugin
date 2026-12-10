// The ts-scan skill's one entry point. Claude runs it and reads the summary; it never drives the browser itself.
//
//   node run-scan.mjs [--repo=<dir>] [--page=path | --pending] [--depth=quick|standard|deep] [--device="iPhone 15"] [--area=Admin]
//   node run-scan.mjs [--repo=<dir>] --resume[=<id>]
//
// --resume carries on with a scan that was stopped, failed or was killed (the newest, or the one named), in its own
// folder, with its pages and settings, from the first page it didn't finish; it then ends as one scan. Each scan's
// run.json keeps what --resume needs, and says whether the scan finished.
// --device emulates one of Playwright's device profiles (screen, touch, user agent, and its browser engine) instead of
// a 1280×800 desktop window. --pending scans only the pages with open issues in the master list (issues.mjs) for this
// setup. Every scan updates the master list. --area names the part of the app scanned (Bot, Admin, ...) in the report's
// file name, for this scan only; teststudio.json's area is the default.
//
// Reads .teststudio/teststudio.json and pages.json (with --page, discovering that page and its views into it first), runs a11y-scan.mjs from the skills' runtime
// (destructive guard always on), assembles and compares the result, and writes .teststudio/skill-scans/<Area, or All>/<id>/
// {scan.json,summary.json,<App>[-<Area>]_AccessibilityScan_<YYYY-MM-DD>.html} beside the script's screenshots and trees. Progress goes to stderr; stdout
// gets summary.json. Exit codes: 0 done, 2 usage, 3 unreachable or nothing checked, 4 another job is running,
// 5 stopped or not finished (a partial result was saved; --resume carries on).
import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync, renameSync } from 'node:fs';
import { join, relative } from 'node:path';
import { build, classify, compare } from './assemble.mjs';
import { writeReport } from './report.mjs';
import * as master from './issues.mjs';

const runtime = new URL('../../../runtime/lib/', import.meta.url);
const { FOLDER, UserError, run, requireRepo, loadSettings, readJson, isLoopback, isChromium, lockRepo, ensureAnswering, initRepo, reportFileName, appTitle, namePart, scanFolders, runId, unfinishedRun } = await import(new URL('repo.mjs', runtime));
const { ensurePackages, runScript, deviceProfile } = await import(new URL('runtime.mjs', runtime));
const { checkRepo, resolveSession } = await import(new URL('session.mjs', runtime));
const { startProgress } = await import(new URL('progress.mjs', runtime));
const { pagesToCheck, pagesNamed, scanTargets } = await import(new URL('pages.mjs', runtime));

const arg = name => process.argv.find(a => a.startsWith(`--${name}=`))?.slice(name.length + 3);
const pending = process.argv.includes('--pending');
const resumeArg = process.argv.find(a => a === '--resume' || a.startsWith('--resume='));
const fail = (code, message) => { throw new UserError(code, message); };
const writeJson = (file, value) => { writeFileSync(file + '.tmp', JSON.stringify(value, null, 2)); renameSync(file + '.tmp', file); };

await run(async () => {
  const repo = requireRepo(arg('repo'));
  const ts = join(repo, FOLDER);
  const settings = loadSettings(repo);
  const { baseUrl, standard } = settings;
  if (resumeArg && (arg('page') || pending || arg('depth') || arg('device') || arg('area'))) fail(2, '--resume carries on with the earlier scan\'s pages and settings: give it alone.');
  if (pending && arg('page')) fail(2, 'Give --page or --pending, not both.');
  // Locked first: the progress log is one per repo, and a running job's must not be replaced.
  lockRepo(repo);
  // --resume: the unfinished scan, whose run.json has its settings and the scan script's input.
  const prior = resumeArg ? unfinishedRun(repo, 'skill-scans', resumeArg.slice('--resume='.length) || true) : null;
  if (prior && prior.run.input.baseUrl !== baseUrl) fail(2, `Scan ${prior.id} checked ${prior.run.input.baseUrl}, and baseUrl is now ${baseUrl}. Start a new scan instead.`);
  const depth = prior?.run.depth ?? (['quick', 'standard', 'deep'].includes(arg('depth')) ? arg('depth') : 'standard');
  const areaArg = prior ? prior.run.area ?? undefined : arg('area');
  const deviceName = prior ? prior.run.device : arg('device');
  const what = prior ? `the rest of scan ${prior.id}` : arg('page') ? '/' + arg('page').replace(/^\//, '') : pending ? 'the pages with open issues' : 'the discovered pages';
  const progress = startProgress(repo, `accessibility scan of ${what} at ${baseUrl} (${depth} depth${deviceName ? `, ${deviceName}` : ''})`);

  ensurePackages();
  // A device profile decides the browser engine: WebKit for iPhones and iPads.
  const device = deviceName ? deviceProfile(deviceName, prior?.run.browser ?? settings.browser) : null;
  const browser = prior?.run.browser ?? device?.browser ?? settings.browser;
  initRepo(repo); // adds issues/ to .teststudio/.gitignore in a repo set up before the master list existed
  checkRepo(repo);
  // The session: TS_SESSION_FILE, else the one the ts-auth skill saved. None: signed out.
  const found = resolveSession(repo, baseUrl);
  const session = found?.file ?? null;
  await ensureAnswering(baseUrl);
  process.stderr.write(found ? `Signed in (${found.from}).\n` : 'No saved sign-in: scanning signed out. Pages behind sign-in will be skipped.\n');

  // Data changes only against a loopback base URL; destructive-looking controls stay unclicked regardless.
  const allowDataChanges = prior ? prior.run.input.allowDataChanges : settings.allowDataChanges === true && isLoopback(baseUrl);

  const chromium = isChromium(browser);
  // With --page, that page and its views are discovered first, so the scan has its views as they are now. With
  // --pending, the pages the master list has open issues on in this setup. A resumed scan keeps its own pages.
  const list = master.load(repo);
  const setup = master.setupKey(browser, device?.name);
  let targets;
  if (prior) targets = prior.run.input.pages;
  else if (pending) {
    const names = master.pendingPages(list, setup);
    if (!names.length) {
      const elsewhere = master.pendingSetups(list);
      fail(2, `The master list has no open issues in ${master.setupLabel(setup)}.${elsewhere.length ? ` It has some in: ${elsewhere.map(s => `${s.label} (${s.count})`).join(', ')}; scan those with --device, or audit with --pending.` : ''}`);
    }
    const named = pagesNamed({ repo, settings, names });
    if (named.missing.length) process.stderr.write(`Not in pages.json, so not rescanned: ${named.missing.join(', ')}. Run discovery to find them again.\n`);
    if (!named.pages.length) fail(2, 'None of the pages with open issues can be opened: run discovery again.');
    targets = scanTargets(named.pages);
  } else targets = scanTargets(await pagesToCheck({ repo, settings, session: found, progress, page: arg('page') }));

  if (!chromium) process.stderr.write(`In ${browser} the scan skips the keyboard checks and the accessibility tree: they need Chrome, Edge or Chromium.\n`);
  // The UI check zooms and narrows a desktop window; a phone or tablet screen is already small.
  if (device) process.stderr.write(`Emulating ${device.name} in ${browser}, without the UI check (zoom, reflow, text spacing).\n`);
  progress.note(`checking ${targets.length} ${targets.length === 1 ? 'page or view' : 'pages and views'}, ${session ? 'signed in' : 'signed out'}`);

  // The scan's folder, named for when it started, in the area's folder (All when there's none); a resumed scan's own.
  const started = prior ? new Date(prior.run.started) : new Date();
  const partStarted = Date.now();
  let id, outDir;
  if (prior) ({ id, dir: outDir } = prior);
  else {
    const area = appTitle(settings, areaArg).area;
    const scansDir = join(ts, 'skill-scans', area ? namePart(area) : 'All');
    id = runId(started);
    for (let n = 2; existsSync(join(scansDir, id)); n++) id = `${runId(started)}-${n}`;
    outDir = join(scansDir, id);
    mkdirSync(outDir, { recursive: true });
  }

  const checks = settings.checks;
  const input = prior ? { ...prior.run.input, storageState: session, signedIn: !!session, outDir, resume: true } : {
    baseUrl,
    pages: targets,
    storageState: session, loginPath: null, signedIn: !!session,
    allowDataChanges, keepDestructiveGuard: true,
    exclude: settings.excludeRoutes,
    checks: { crawl: checks.crawl !== false, keyboard: chromium && checks.keyboard !== false, uiCheck: depth !== 'quick' && !device && checks.uiCheck !== false, tree: chromium && checks.tree !== false },
    depth, outDir, headless: true, device: device?.name ?? null,
    // The audit's own checks too, so a standard desktop scan can stand in for an audit's desktop setup (run-audit.mjs).
    audit: true,
  };
  // What --resume needs, without the sign-in (found again when it resumes), and whether the scan finished.
  const elapsed = () => (prior?.run.elapsedMs ?? 0) + Date.now() - partStarted;
  let media = false;
  const saveRun = finished => writeJson(join(outDir, 'run.json'), {
    started: started.toISOString(), area: areaArg ?? null, depth, browser, device: device?.name ?? null, standard,
    input: { ...input, storageState: null, resume: undefined }, media, elapsedMs: elapsed(), finished,
  });
  saveRun(false);
  const inputFile = join(outDir, 'input.json');
  writeFileSync(inputFile, JSON.stringify(input));

  // Run the scan script; its TS_PROGRESS lines become plain progress lines.
  const { code, errors } = await runScript('a11y-scan.mjs', [`--input=${inputFile}`], {
    env: { TEST_STUDIO_BROWSER: browser },
    onProgress: p => {
      process.stderr.write(p.index ? `Checking ${decodeURIComponent(p.page)} (${p.index} of ${targets.length})${p.step ? `: ${p.step}` : ''}\n` : `${p.message}\n`);
      if (p.index) progress.step(`page ${p.index} of ${targets.length} (${p.index - 1} done): ${decodeURIComponent(p.page)}`
        + `${p.step ? `, ${p.step}` : ''}${p.states ? `, ${p.states} UI states so far` : ''}`);
    },
  });
  rmSync(inputFile, { force: true });

  const rawFile = join(outDir, 'raw.json');
  const resumeHint = `Resume it with --resume=${id}.`;
  if (!existsSync(rawFile)) {
    // Pages finished before the scan script died are in its checkpoint, for --resume.
    if (existsSync(join(outDir, 'checkpoint.json'))) { saveRun(false); fail(5, `The scan failed (exit code ${code}). The pages it finished are kept. ${resumeHint} ${errors.join('\n')}`.trim()); }
    rmSync(outDir, { recursive: true, force: true }); fail(code === 0 ? 1 : 5, `The scan failed (exit code ${code}) and saved nothing. ${errors.join('\n')}`.trim());
  }

  // Pages left unchecked (a stop, or the scan script failing) make it a partial result, like a stop.
  const raw = readJson(rawFile);
  const stoppedByUser = raw.stopped, finished = !(raw.remaining > 0);
  media = raw.media === true;
  if (!finished) raw.stopped = true;
  const scan = build(raw, {
    ...appTitle(settings, areaArg), baseUrl, standard, browser, device: device?.name ?? null, depth,
    mode: allowDataChanges ? 'Data changes allowed' : 'Read-only',
    startedUtc: started.toISOString(), durationMs: elapsed(),
  });
  scan.reportFile = reportFileName(settings, areaArg, started);
  rmSync(rawFile);

  // A scan that opened no page says nothing about the app; saved, it would read as clean and be compared with the next.
  if (!scan.states.length && !stoppedByUser) {
    rmSync(outDir, { recursive: true, force: true });
    fail(3, scan.skipped.length && scan.skipped.every(s => s.includes('redirected to sign-in'))
      ? (session ? 'Every page redirected to sign-in: the saved session has expired. Sign in again (the ts-auth skill).' : 'Every page redirected to sign-in. Sign in first (the ts-auth skill).')
      : `None of the ${targets.length} pages and views could be opened, so nothing was checked.${scan.skipped[0] ? ' The first: ' + scan.skipped[0] : ''}`);
  }
  writeJson(join(outDir, 'scan.json'), scan);
  saveRun(finished);
  if (finished) rmSync(join(outDir, 'checkpoint.json'), { force: true });

  // Marks (committed false positives and by-design issues, see mark.mjs) and the previous comparable scan.
  const marksDir = join(ts, 'marks');
  const marks = existsSync(marksDir) ? readdirSync(marksDir).filter(f => f.endsWith('.json')).map(f => readJson(join(marksDir, f))) : [];
  const engine = b => (['firefox', 'webkit'].includes(b) ? b : 'chromium');
  const previous = scanFolders(repo).filter(s => s.id < id).reverse()
    .find(d => { const s = readJson(join(d.dir, 'scan.json')); return s.standard === standard && s.baseUrl.replace(/\/$/, '').toLowerCase() === baseUrl.replace(/\/$/, '').toLowerCase() && engine(s.browser) === engine(browser) && (s.device ?? null) === (device?.name ?? null) && (s.depth === 'quick') === (depth === 'quick'); });
  const change = previous ? compare(readJson(join(previous.dir, 'scan.json')), scan, marks) : null;

  const { baseline, advisory, review, marked } = classify(scan, marks);
  const rule = new Map(scan.rules.map(r => [r.id, r]));

  // The master list: this scan's issues added, found again or no longer found, for this setup and the pages it checked.
  const ran = [...(input.audit ? ['audit'] : []), ...Object.entries({ crawl: input.checks.crawl, keyboard: input.checks.keyboard, 'ui-check': input.checks.uiCheck }).filter(([, on]) => on).map(([c]) => c)];
  const listed = master.record(list, { scan, run: id, at: started.toISOString(), browser, device: device?.name, ran, marks, repo, dir: outDir });
  const listReport = master.save(repo, list);
  const where = e => ({ rule: e.rule, target: e.target, page: e.page });
  const summary = {
    scan: id, folder: relative(repo, outDir), report: join(outDir, scan.reportFile), baseUrl, standard, browser, device: device?.name ?? null, depth, mode: scan.mode, signedIn: !!session, stopped: scan.stopped, resume: finished ? null : `--resume=${id}`, sessionExpired: raw.sessionExpired === true,
    pages: scan.pages, views: scan.views, uiStates: scan.states.length, interactions: scan.interactions,
    counts: { failing: baseline.length, ...Object.fromEntries(['critical', 'serious', 'moderate', 'minor'].map(i => [i, baseline.filter(x => x.impact === i).length])), advisory: advisory.length, review: review.length, marked },
    comparedWith: previous?.id ?? null,
    change: change && { new: change.new.length, noLongerFound: change.noLongerFound.length },
    skipped: scan.skipped,
    // The issues Claude explains and fixes: rule text, the element, and where it was seen.
    issues: baseline.map(i => ({
      rule: i.ruleId, help: rule.get(i.ruleId).help, helpUrl: rule.get(i.ruleId).helpUrl, impact: i.impact, target: i.target,
      html: i.html.slice(0, 400), why: i.failureSummary, pages: i.occurrences.map(o => o.pagePath), screenshot: i.screenshotFile,
      new: change ? change.new.includes(i) : null,
    })),
    advisory: advisory.map(i => ({ rule: i.ruleId, help: rule.get(i.ruleId).help, impact: i.impact, target: i.target, pages: i.occurrences.map(o => o.pagePath) })),
    review: review.map(i => ({ rule: i.ruleId, help: rule.get(i.ruleId).help, target: i.target, why: i.failureSummary, pages: i.occurrences.map(o => o.pagePath), screenshot: i.screenshotFile })),
    // The LLM's likely false positives, from its check of the source (review.mjs). None yet.
    likelyFalsePositives: [],
    noLongerFound: (change?.noLongerFound ?? []).map(i => ({ rule: i.ruleId, target: i.target, pages: i.occurrences.map(o => o.pagePath) })),
    masterList: {
      report: listReport, setup: master.setupLabel(setup), counts: master.counts(list),
      pendingHere: list.issues.filter(e => e.setup === setup && master.PENDING.includes(e.status)).length,
      added: listed.added.length, foundAgain: listed.reopened.map(where), noLongerFound: listed.noLongerFound.map(where),
    },
  };
  writeJson(join(outDir, 'summary.json'), summary);
  writeReport(repo, outDir);

  const c = summary.counts;
  const byImpact = ['critical', 'serious', 'moderate', 'minor'].filter(i => c[i]).map(i => `${c[i]} ${i}`).join(', ');
  const result = `${c.failing} failures${byImpact ? ` (${byImpact})` : ''}, ${c.advisory} advisory, ${c.review} to review`
    + (change ? `; since the last scan ${change.new.length} new, ${change.noLongerFound.length} no longer found` : '')
    + `; master list ${summary.masterList.pendingHere} open in this setup, ${listed.noLongerFound.length} no longer found`
    + `. Report: ${summary.report}`;
  if (raw.sessionExpired) process.stderr.write(`The saved sign-in expired after ${targets.length - raw.remaining} of ${targets.length} pages. Sign in again (the ts-auth skill), then resume with --resume=${id}.\n`);
  if (scan.stopped) progress.stopped(`partial result${raw.sessionExpired ? ', the sign-in expired' : ''}${finished ? '' : ` (${resumeHint})`}, ${result}`); else progress.done(result);

  process.stdout.write(JSON.stringify(summary, null, 2) + '\n');
  process.exit(scan.stopped ? 5 : 0);
});
