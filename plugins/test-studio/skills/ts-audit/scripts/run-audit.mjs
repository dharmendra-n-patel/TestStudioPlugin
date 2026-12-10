// The ts-audit skill's one entry point. Claude runs it and reads the summary; it never drives the browser itself.
//
//   node run-audit.mjs [--repo=<dir>] [--page=path | --pending] [--nvda] [--setups=<id>,<id>|all | --device="iPhone 15"] [--rescan] [--area=Admin]
//   node run-audit.mjs [--repo=<dir>] --resume[=<id>]
//
// --setups picks the setups to run (ids: desktop, firefox, webkit, iphone, ipad, android-phone, android-tablet, or
// all); the default is desktop, iphone and ipad. The others are listed in the report as not run. The desktop setup
// reuses a recent scan that checked the same way (reusableScan); --rescan checks the pages again instead, for when
// pages were fixed since that scan.
// --resume carries on with an audit that was stopped, failed or was killed (the newest, or the one named), in its own
// folder, with its setups, pages and settings: finished setups are kept as they are, and the others carry on from the
// first page they didn't finish. NVDA's transcript then covers only what it heard after resuming. Each audit's
// run.json keeps what --resume needs, which setups finished, and whether the audit did.
// --device audits in that one Playwright device profile only, with every check a device setup can run, instead of
// the seven setups. --pending checks, in each setup, only the pages the master list (ts-scan's issues.mjs) has open
// issues on in that setup, and leaves out setups with none. Every audit updates the master list. --area names the part
// of the app audited (Bot, Admin, ...) in the report's file name, for this audit only; teststudio.json's area is the
// default.
//
// Finds what this machine can test with (Chrome, Edge, Playwright's Firefox and WebKit, NVDA), scans the pages in
// each setup it can run (desktop, and phone and tablet emulation), with the audit's extra checks, and writes
// .teststudio/audits/<Area, or All>/<id>/ {audit.json, <App>[-<Area>]_AccessibilityScan_<YYYY-MM-DD>.html, and each setup's
// scan.json and report.html}. With --nvda (Windows, NVDA installed) NVDA listens while the desktop setup runs in a
// visible window. Progress goes to stderr; stdout gets the summary. Exit codes as run-scan.mjs: 0 done, 2 usage,
// 3 unreachable or nothing checked, 4 another job is running, 5 stopped or not finished (what was found so far is kept; --resume carries on).
import { cpSync, existsSync, mkdirSync, readdirSync, rmSync, writeFileSync, renameSync } from 'node:fs';
import { basename, join, relative } from 'node:path';
import { combine, renderAudit } from './audit-report.mjs';
import { writeStatusReport } from './status-report.mjs';
import { nvdaPath, screenLocked, startListening, stopListening, spokenLines, transcript } from './nvda.mjs';

const runtime = new URL('../../../runtime/lib/', import.meta.url);
const scanScripts = new URL('../../ts-scan/scripts/', import.meta.url);
const { FOLDER, UserError, run, requireRepo, loadSettings, readJson, isLoopback, isChromium, lockRepo, ensureAnswering, initRepo, reportFileName, appTitle, namePart, runId, unfinishedRun, scanFolders } = await import(new URL('repo.mjs', runtime));
const { ensurePackages, runScript, deviceProfile } = await import(new URL('runtime.mjs', runtime));
const { checkRepo, resolveSession } = await import(new URL('session.mjs', runtime));
const { startProgress } = await import(new URL('progress.mjs', runtime));
const { pagesToCheck, pagesNamed, scanTargets } = await import(new URL('pages.mjs', runtime));
const { build } = await import(new URL('assemble.mjs', scanScripts));
const { writeReport } = await import(new URL('report.mjs', scanScripts));
const master = await import(new URL('issues.mjs', scanScripts));

const arg = name => process.argv.find(a => a.startsWith(`--${name}=`))?.slice(name.length + 3);
const flag = name => process.argv.includes(`--${name}`);
const fail = (code, message) => { throw new UserError(code, message); };
const writeJson = (file, value) => { writeFileSync(file + '.tmp', JSON.stringify(value, null, 2)); renameSync(file + '.tmp', file); };

/** How old a scan can be for the desktop setup to reuse it instead of scanning again. */
const REUSE_HOURS = 2;

/**
 * The newest scan the desktop setup can use as its own: finished within REUSE_HOURS, with the audit's checks, at
 * standard or deep depth, in the same browser with no device, and with the same standard, pages, checks, route rules,
 * sign-in state and data-changes setting as the setup's input, and not older than the last audit run with --rescan
 * (pages were fixed since). Null when there's none.
 */
function reusableScan(repo, want, standard) {
  const same = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
  const audits = join(repo, FOLDER, 'audits');
  // Only audits/<Area>/<id>/run.json: every audit is kept, so a recursive listing would read all their files.
  let rescanned = 0;
  if (existsSync(audits)) for (const area of readdirSync(audits, { withFileTypes: true }).filter(d => d.isDirectory())) {
    for (const id of readdirSync(join(audits, area.name))) {
      const f = join(audits, area.name, id, 'run.json');
      if (existsSync(f)) { const r = readJson(f); if (r.args?.rescan) rescanned = Math.max(rescanned, Date.parse(r.started)); }
    }
  }
  for (const s of scanFolders(repo).reverse()) {
    const file = join(s.dir, 'run.json');
    if (!existsSync(file)) continue;
    const r = readJson(file), i = r.input;
    if (Date.now() - Date.parse(r.started) > REUSE_HOURS * 3600e3 || Date.parse(r.started) < rescanned) continue;
    if (!r.finished || !i.audit || r.device || r.browser !== want.browser || r.standard !== standard || !['standard', 'deep'].includes(r.depth)) continue;
    if (i.baseUrl !== want.baseUrl || i.signedIn !== want.signedIn || i.allowDataChanges !== want.allowDataChanges) continue;
    if (!same(i.checks, want.checks) || !same(i.exclude, want.exclude) || !same(i.pages, want.pages)) continue;
    if (readJson(join(s.dir, 'scan.json')).stopped) continue;
    return { ...s, media: r.media === true };
  }
  return null;
}

/** The setups an audit runs when --setups doesn't name them: desktop in the app's browser, iPhone 15 and iPad Pro 11. */
const DEFAULT_SETUPS = ['desktop', 'iphone', 'ipad'];

/**
 * The setups an audit can run, in order. The desktop setup in the app's browser runs every check; the others are
 * quick (one click deep) and leave out what only Chromium does or what a desktop zoom tests. Device profiles are
 * Playwright's: WebKit stands in for Safari, Chromium for Chrome on Android. Neither is the real phone or its screen
 * reader. With `device` ({ name, browser }, from --device), that device alone, at standard depth.
 */
function setups(primary, device) {
  const engineName = b => isChromium(b) ? 'Chromium' : b === 'webkit' ? 'WebKit' : 'Firefox';
  if (device) return [{ id: 'device', label: `${device.name}, ${engineName(device.browser)} emulation`, browser: device.browser, device: device.name, full: true }]
    .map(s => ({ ...s, keyboard: isChromium(s.browser) }));
  const android = isChromium(primary) ? primary : 'chrome';
  return [
    { id: 'desktop', label: `Desktop, ${{ chrome: 'Chrome', msedge: 'Edge', chromium: 'Chromium' }[primary] ?? primary}`, browser: primary, full: true },
    { id: 'firefox', label: 'Desktop, Firefox (Playwright\'s build)', browser: 'firefox' },
    { id: 'webkit', label: 'Desktop, WebKit (Safari\'s engine)', browser: 'webkit' },
    { id: 'iphone', label: 'iPhone 15, WebKit emulation', browser: 'webkit', device: 'iPhone 15' },
    { id: 'ipad', label: 'iPad Pro 11, WebKit emulation', browser: 'webkit', device: 'iPad Pro 11' },
    { id: 'android-phone', label: 'Pixel 7, Chromium emulation', browser: android, device: 'Pixel 7' },
    { id: 'android-tablet', label: 'Galaxy Tab S9, Chromium emulation', browser: android, device: 'Galaxy Tab S9' },
  ].map(s => ({ ...s, keyboard: !!s.full && isChromium(s.browser) }));
}

await run(async () => {
  const repo = requireRepo(arg('repo'));
  const ts = join(repo, FOLDER);
  const settings = loadSettings(repo);
  const { baseUrl, standard } = settings;
  const resumeArg = process.argv.find(a => a === '--resume' || a.startsWith('--resume='));
  if (resumeArg && (arg('page') || flag('pending') || flag('nvda') || arg('device') || arg('setups') || flag('rescan') || arg('area'))) fail(2, '--resume carries on with the earlier audit\'s setups, pages and settings: give it alone.');
  if (flag('pending') && arg('page')) fail(2, 'Give --page or --pending, not both.');
  if (arg('device') && arg('setups')) fail(2, 'Give --setups or --device, not both: --device audits in that one device.');
  // --setups: ids from the full list, or all.
  const allIds = setups(settings.browser, null).map(s => s.id);
  const setupsArg = arg('setups') === 'all' ? allIds : arg('setups')?.split(',').map(x => x.trim().toLowerCase()).filter(Boolean);
  const unknown = (setupsArg ?? []).filter(x => !allIds.includes(x));
  if (unknown.length || setupsArg?.length === 0) fail(2, `Unknown setup${unknown.length === 1 ? '' : 's'} in --setups: ${unknown.join(', ') || '(none)'}. Use ${allIds.join(', ')}, or all.`);
  lockRepo(repo);
  // --resume: the unfinished audit, whose run.json has its settings, its setups' pages and which setups finished.
  const prior = resumeArg ? unfinishedRun(repo, 'audits', resumeArg.slice('--resume='.length) || true) : null;
  if (prior && prior.run.baseUrl !== baseUrl) fail(2, `Audit ${prior.id} checked ${prior.run.baseUrl}, and baseUrl is now ${baseUrl}. Start a new audit instead.`);
  const args = prior?.run.args ?? { page: arg('page') ?? null, pending: flag('pending'), nvda: flag('nvda'), device: arg('device') ?? null, setups: setupsArg ?? DEFAULT_SETUPS, rescan: flag('rescan'), area: arg('area') ?? null };
  const { pending } = args;
  const areaArg = args.area ?? undefined;
  const browser = prior?.run.browser ?? settings.browser;
  const what = prior ? `the rest of audit ${prior.id}` : args.page ? '/' + args.page.replace(/^\//, '') : pending ? 'the pages with open issues' : 'the discovered pages';
  const progress = startProgress(repo, `accessibility audit of ${what} at ${baseUrl}${args.device ? ` on ${args.device}` : ''}`);

  ensurePackages();
  const device = args.device ? deviceProfile(args.device, browser) : null;
  initRepo(repo); // adds audits/ and issues/ to .teststudio/.gitignore in a repo set up before they existed
  checkRepo(repo);
  const found = resolveSession(repo, baseUrl);
  const session = found?.file ?? null;
  await ensureAnswering(baseUrl);
  process.stderr.write(found ? `Signed in (${found.from}).\n` : 'No saved sign-in: auditing signed out. Pages behind sign-in will be skipped.\n');
  const allowDataChanges = prior ? prior.run.allowDataChanges : settings.allowDataChanges === true && isLoopback(baseUrl);

  // What this machine has.
  progress.note('finding the browsers and screen readers on this machine');
  const probe = await runScript('engines.mjs', []);
  let engines = {};
  try { engines = JSON.parse(probe.stdout.trim().split('\n').at(-1)); } catch { fail(2, `Couldn't check the browsers: ${probe.errors.join(' ')}`.trim()); }
  const nvda = nvdaPath();
  const listen = args.nvda;
  let nvdaReason = !listen ? 'NVDA wasn\'t asked to listen (run the audit with --nvda).'
    : !nvda ? (process.platform === 'win32' ? 'NVDA isn\'t installed.' : 'NVDA runs only on Windows.') : null;

  // The pages each setup checks: the same for every setup, or with --pending, those with open issues in that setup.
  const list = master.load(repo);
  const plan = prior?.run.plan ?? setups(browser, device);
  // The setups this audit runs: the device alone, or --setups (an audit from before --setups ran them all).
  const chosen = device || !args.setups ? plan : plan.filter(s => args.setups.includes(s.id));
  const keyOf = setup => master.setupKey(setup.browser, setup.device);
  const pagesOf = new Map(prior ? Object.entries(prior.run.pagesOf) : []);
  if (prior) { /* a resumed audit keeps its setups' pages */ } else if (pending) {
    for (const setup of chosen) {
      const names = master.pendingPages(list, keyOf(setup));
      if (!names.length) continue;
      const named = pagesNamed({ repo, settings, names });
      if (named.missing.length) process.stderr.write(`${setup.label}: not in pages.json, so not rechecked: ${named.missing.join(', ')}.\n`);
      if (named.pages.length) pagesOf.set(setup.id, named.pages);
    }
    if (!pagesOf.size) {
      const elsewhere = master.pendingSetups(list);
      fail(2, elsewhere.length ? `None of this audit's setups has open issues on a page it can open. Open issues are in: ${elsewhere.map(s => `${s.label} (${s.count})`).join(', ')}.` : 'The master list has no open issues.');
    }
  } else {
    const pages = await pagesToCheck({ repo, settings, session: found, progress, page: args.page });
    for (const setup of chosen) pagesOf.set(setup.id, pages);
  }
  const allPages = [...new Map([...pagesOf.values()].flat().map(p => [`${p.url}|${p.view ?? ''}`, p])).values()];
  progress.note(`auditing ${allPages.length} ${allPages.length === 1 ? 'page or view' : 'pages and views'}, ${session ? 'signed in' : 'signed out'}`);

  const started = prior ? new Date(prior.run.started) : new Date();
  const partStarted = Date.now();
  let id, auditDir;
  if (prior) ({ id, dir: auditDir } = prior);
  else {
    // By area (All when there's none), then the date and time the audit started.
    const area = appTitle(settings, areaArg).area;
    const auditsDir = join(ts, 'audits', area ? namePart(area) : 'All');
    id = runId(started);
    for (let n = 2; existsSync(join(auditsDir, id)); n++) id = `${runId(started)}-${n}`;
    auditDir = join(auditsDir, id);
    mkdirSync(auditDir, { recursive: true });
  }
  // What --resume needs: the settings, each setup's pages, and the setups that finished (their scan.json is kept).
  const setupsDone = { ...(prior?.run.setupsDone ?? {}) };
  const elapsed = () => (prior?.run.elapsedMs ?? 0) + Date.now() - partStarted;
  const saveRun = finished => writeJson(join(auditDir, 'run.json'), {
    started: started.toISOString(), baseUrl, browser, allowDataChanges, args, plan, pagesOf: Object.fromEntries(pagesOf), setupsDone, elapsedMs: elapsed(), finished,
  });
  saveRun(false);

  const runs = [], skipped = [], events = [];
  let speech = [], stopped = false, unfinished = false, sessionExpired = false;
  for (const setup of plan) {
    if (!chosen.includes(setup)) { skipped.push({ setup, reason: 'Not one of this audit\'s setups (add it with --setups).' }); continue; }
    const n = chosen.indexOf(setup);
    const pages = pagesOf.get(setup.id);
    if (!pages) { skipped.push({ setup, reason: 'The master list has no open issues on its pages in this setup.' }); continue; }
    const outDir = join(auditDir, setup.id);
    const labelled = from => from ? { ...setup, label: `${setup.label} (from scan ${from})` } : setup;
    if (setupsDone[setup.id] && existsSync(join(outDir, 'scan.json'))) { runs.push({ setup: labelled(setupsDone[setup.id].from), scan: readJson(join(outDir, 'scan.json')), ...setupsDone[setup.id] }); continue; }
    const checks = settings.checks;
    const setupChecks = { crawl: checks.crawl !== false, keyboard: setup.keyboard && checks.keyboard !== false, uiCheck: !!setup.full && !setup.device && checks.uiCheck !== false, tree: setup.keyboard && checks.tree !== false };
    // The desktop setup reuses a recent scan that checked the same way (scans run the audit's checks too), unless
    // NVDA is to listen, which needs the setup run now, or --rescan says pages were fixed since.
    const reuse = setup.id === 'desktop' && !args.rescan && !(listen && nvda && !nvdaReason) && !existsSync(join(outDir, 'checkpoint.json'))
      ? reusableScan(repo, { browser: setup.browser, baseUrl, signedIn: !!session, allowDataChanges, checks: setupChecks, exclude: settings.excludeRoutes, pages: scanTargets(pages) }, standard) : null;
    if (reuse) {
      process.stderr.write(`Setup ${n + 1} of ${chosen.length}: ${setup.label}, from scan ${reuse.id} (same pages and checks, under ${REUSE_HOURS} hours old)\n`);
      rmSync(outDir, { recursive: true, force: true });
      cpSync(reuse.dir, outDir, { recursive: true, filter: src => src === reuse.dir || !/^(summary|run|input|checkpoint)\.json$|_AccessibilityScan_.*\.html$/.test(basename(src)) });
      const scan = readJson(join(outDir, 'scan.json'));
      delete scan.reportFile;
      writeJson(join(outDir, 'scan.json'), scan);
      writeReport(repo, outDir);
      const done = { media: reuse.media, ran: ['audit', ...Object.entries({ crawl: setupChecks.crawl, keyboard: setupChecks.keyboard, 'ui-check': setupChecks.uiCheck }).filter(([, on]) => on).map(([c]) => c)], from: reuse.id };
      runs.push({ setup: labelled(reuse.id), scan, ...done });
      setupsDone[setup.id] = done;
      saveRun(false);
      continue;
    }
    const available = engines[setup.browser];
    if (available !== true) { skipped.push({ setup, reason: `${setup.browser} can't be started here (${available ?? 'unknown'}).` }); continue; }
    if (stopped) { unfinished = true; skipped.push({ setup, reason: sessionExpired ? 'The saved sign-in expired.' : 'The audit was stopped.' }); continue; }
    progress.step(`setup ${n + 1} of ${chosen.length}: ${setup.label}`);
    process.stderr.write(`Setup ${n + 1} of ${chosen.length}: ${setup.label}\n`);

    // NVDA listens to the desktop setup only, in a visible window kept in front, which a locked screen doesn't allow.
    if (setup.full && listen && nvda && !nvdaReason && !isChromium(setup.browser)) nvdaReason = `NVDA listens only to Chrome, Edge or Chromium here, and ${setup.label} runs in ${setup.browser}.`;
    if (setup.full && listen && nvda && !nvdaReason && screenLocked()) nvdaReason = 'The Windows screen was locked, so no window could be in front for NVDA to follow. Unlock it and keep it unlocked while the audit runs.';
    const listening = setup.full && listen && nvda && !nvdaReason && isChromium(setup.browser) ? await startListening(nvda) : null;
    if (setup.full && listen && nvda && !nvdaReason && !listening) nvdaReason = 'NVDA didn\'t start with its speech log.';

    mkdirSync(outDir, { recursive: true });
    const checkpoint = join(outDir, 'checkpoint.json');
    const input = {
      baseUrl, pages: scanTargets(pages), storageState: session, loginPath: null, signedIn: !!session,
      allowDataChanges, keepDestructiveGuard: true, exclude: settings.excludeRoutes,
      checks: setupChecks,
      depth: setup.full ? 'standard' : 'quick', outDir, headless: !listening, foreground: !!listening,
      audit: true, device: setup.device ?? null, resume: existsSync(checkpoint),
    };
    const inputFile = join(outDir, 'input.json');
    writeFileSync(inputFile, JSON.stringify(input));
    const setupStarted = Date.now();
    const { code, errors } = await runScript('a11y-scan.mjs', [`--input=${inputFile}`], {
      env: { TEST_STUDIO_BROWSER: setup.browser },
      onProgress: p => {
        if (listening && p.page) events.push({ at: Date.now(), page: decodeURIComponent(p.page), step: p.step ?? null });
        if (p.index) progress.step(`${setup.label}: page ${p.index} of ${pages.length}: ${decodeURIComponent(p.page)}${p.step ? `, ${p.step}` : ''}`);
      },
    });
    rmSync(inputFile, { force: true });
    if (listening) { await stopListening(listening); speech = spokenLines(); }

    const rawFile = join(outDir, 'raw.json');
    if (!existsSync(rawFile)) {
      // Pages finished before the scan script died stay in its checkpoint, for --resume.
      if (existsSync(checkpoint)) unfinished = true; else rmSync(outDir, { recursive: true, force: true });
      skipped.push({ setup, reason: `The scan failed (exit code ${code}). ${errors.slice(0, 3).join(' ')}`.trim() });
      continue;
    }
    const raw = readJson(rawFile);
    // Pages left unchecked (a stop, an expired sign-in, or the scan script failing) leave the setup to resume.
    const setupDone = !(raw.remaining > 0);
    if (!setupDone) { raw.stopped = true; unfinished = true; }
    if (raw.sessionExpired) sessionExpired = true;
    const scan = build(raw, {
      ...appTitle(settings, areaArg), baseUrl, standard, browser: setup.browser, device: setup.device ?? null, depth: input.depth,
      mode: allowDataChanges ? 'Data changes allowed' : 'Read-only', startedUtc: new Date(setupStarted).toISOString(), durationMs: Date.now() - setupStarted,
    });
    rmSync(rawFile);
    if (!scan.states.length) { skipped.push({ setup, reason: `No page could be opened.${scan.skipped[0] ? ' The first: ' + scan.skipped[0] : ''}` }); continue; }
    writeJson(join(outDir, 'scan.json'), scan);
    writeReport(repo, outDir);
    const done = { media: raw.media === true, ran: ['audit', ...Object.entries({ crawl: input.checks.crawl, keyboard: input.checks.keyboard, 'ui-check': input.checks.uiCheck }).filter(([, on]) => on).map(([c]) => c)] };
    runs.push({ setup, scan, ...done });
    if (setupDone) { setupsDone[setup.id] = done; rmSync(checkpoint, { force: true }); }
    saveRun(false);
    // A stop, or an expired sign-in (every setup after it would be skipped too), ends the audit here.
    if (raw.stopped || raw.sessionExpired) stopped = true;
  }
  if (!runs.length && !unfinished) { rmSync(auditDir, { recursive: true, force: true }); fail(3, `No setup could check a page. ${skipped.map(s => `${s.setup.label}: ${s.reason}`).join(' ')}`); }
  if (!runs.length) fail(5, `No setup finished a page this time. ${skipped.map(s => `${s.setup.label}: ${s.reason}`).join(' ')} Resume it with --resume=${id}.`);
  stopped ||= unfinished;
  const said = nvdaReason ? [] : transcript(events, speech);
  if (listen && nvda && !nvdaReason && !said.length) nvdaReason = 'NVDA said nothing while the scan ran: the browser window may not have stayed in front (the keyboard or mouse used, another window or a notification that took the foreground, or the screen locked).';

  const marksDir = join(ts, 'marks');
  const marks = existsSync(marksDir) ? readdirSync(marksDir).filter(f => f.endsWith('.json')).map(f => readJson(join(marksDir, f))) : [];
  const audit = combine({
    header: { audit: id, ...appTitle(settings, areaArg), reportFile: reportFileName(settings, areaArg, started), baseUrl, standard, device: device?.name ?? null, startedUtc: started.toISOString(), durationMs: elapsed(),
      signedIn: !!session, mode: allowDataChanges ? 'Data changes allowed' : 'Read-only', pages: scanTargets(allPages).map(p => p.view ? `${p.path} › ${p.view}` : p.path), pending, onePage: !!args.page, stopped },
    runs, skipped, marks, allowDataChanges,
    nvda: { listened: !nvdaReason, reason: nvdaReason, transcript: said },
  });

  // The master list, setup by setup: each one's issues added, found again or no longer found on the pages it checked.
  const listed = { added: [], reopened: [], noLongerFound: [] };
  for (const r of runs) {
    const c = master.record(list, { scan: r.scan, run: `audit ${id}`, at: r.scan.startedUtc, browser: r.setup.browser, device: r.setup.device, ran: r.ran, marks, repo, dir: join(auditDir, r.setup.id) });
    for (const k of Object.keys(listed)) listed[k].push(...c[k]);
  }
  const listReport = master.save(repo, list);
  const where = e => ({ rule: e.rule, target: e.target, page: e.page, setup: master.setupLabel(e.setup) });
  writeJson(join(auditDir, 'audit.json'), audit);
  writeFileSync(join(auditDir, audit.reportFile), renderAudit(audit));
  // The director's summary, from a full audit only.
  saveRun(!unfinished);
  const statusReport = !pending && !device && !args.page && !stopped ? writeStatusReport(repo) : null;

  // The summary Claude reads: counts, each criterion's status, and the issues with where they were found.
  const summary = {
    audit: id, folder: relative(repo, auditDir), report: join(auditDir, audit.reportFile), statusReport, baseUrl, standard, device: audit.device, signedIn: !!session, mode: audit.mode, stopped,
    resume: unfinished ? `--resume=${id}` : null, sessionExpired,
    pages: audit.pages,
    setups: audit.setups.map(s => s.ran ? { setup: s.label, ran: true, states: s.states, failing: s.failing, toReview: s.toReview, report: join(auditDir, s.report) } : { setup: s.label, ran: false, reason: s.reason }),
    counts: audit.counts,
    criteria: audit.criteria.map(c => ({ id: c.id, name: c.name, status: c.label, ...(c.why ? { why: c.why } : {}), ...(c.failures ? { failures: c.failures } : {}), ...(c.toReview ? { toReview: c.toReview } : {}) })),
    issues: audit.issues.map(i => ({ rule: i.rule, help: i.help, impact: i.impact, criteria: i.criteria, target: i.target, html: i.html, why: i.why, pages: i.pages, setups: i.setups, screenshot: i.shot ? join(auditDir, i.shot) : null })),
    review: audit.review.map(i => ({ rule: i.rule, help: i.help, criteria: i.criteria, target: i.target, why: i.why, pages: i.pages, setups: i.setups, screenshot: i.shot ? join(auditDir, i.shot) : null })),
    nvda: audit.nvda.listened ? { listened: true, steps: said.length, flagged: said.filter(g => g.flags.length).map(g => `${g.page} · ${g.step}: ${g.flags.join(', ')}`) } : { listened: false, reason: nvdaReason },
    masterList: {
      report: listReport, counts: master.counts(list), pendingSetups: master.pendingSetups(list),
      added: listed.added.length, foundAgain: listed.reopened.map(where), noLongerFound: listed.noLongerFound.map(where),
    },
  };
  const c = audit.counts;
  const result = `${c.fail} criteria with failures, ${c.review} to review, ${c.auto + c.partial} with no automated failures, ${c.person} need a person, ${c.untested} not tested here, ${c.na} not applicable`
    + `; master list ${master.counts(list).open + master.counts(list).reopened} open, ${listed.noLongerFound.length} no longer found. Report: ${summary.report}`;
  if (sessionExpired) process.stderr.write(`The saved sign-in expired. Sign in again (the ts-auth skill), then resume with --resume=${id}.\n`);
  if (stopped) progress.stopped(`partial result${sessionExpired ? ', the sign-in expired' : ''}${unfinished ? ` (resume it with --resume=${id})` : ''}, ${result}`); else progress.done(result);
  process.stdout.write(JSON.stringify(summary, null, 2) + '\n');
  process.exit(stopped ? 5 : 0);
});
