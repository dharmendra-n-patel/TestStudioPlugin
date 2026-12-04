// The ts-audit skill's one entry point. Claude runs it and reads the summary; it never drives the browser itself.
//
//   node run-audit.mjs [--repo=<dir>] [--page=path | --pending] [--nvda] [--device="iPhone 15"] [--area=Admin]
//
// --device audits in that one Playwright device profile only, with every check a device setup can run, instead of
// the seven setups. --pending checks, in each setup, only the pages the master list (ts-scan's issues.mjs) has open
// issues on in that setup, and leaves out setups with none. Every audit updates the master list. --area names the part
// of the app audited (Bot, Admin, ...) in the report's file name, for this audit only; teststudio.json's area is the
// default.
//
// Finds what this machine can test with (Chrome, Edge, Playwright's Firefox and WebKit, NVDA), scans the pages in
// each setup it can run (desktop, and phone and tablet emulation), with the audit's extra checks, and writes
// .teststudio/audits/<id>/ {audit.json, <App>[-<Area>]_AccessibilityScan_<YYYY-MM-DD>.html, and each setup's
// scan.json and report.html}. With --nvda (Windows, NVDA installed) NVDA listens while the desktop setup runs in a
// visible window. Progress goes to stderr; stdout gets the summary. Exit codes as run-scan.mjs: 0 done, 2 usage,
// 3 unreachable or nothing checked, 4 another job is running, 5 stopped (what was found so far is kept).
import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync, renameSync } from 'node:fs';
import { join, relative } from 'node:path';
import { combine, renderAudit } from './audit-report.mjs';
import { writeStatusReport } from './status-report.mjs';
import { nvdaPath, screenLocked, startListening, stopListening, spokenLines, transcript } from './nvda.mjs';

const runtime = new URL('../../../runtime/lib/', import.meta.url);
const scanScripts = new URL('../../ts-scan/scripts/', import.meta.url);
const { FOLDER, UserError, run, requireRepo, loadSettings, readJson, isLoopback, isChromium, lockRepo, ensureAnswering, initRepo, reportFileName, appTitle } = await import(new URL('repo.mjs', runtime));
const { ensurePackages, runScript, deviceProfile } = await import(new URL('runtime.mjs', runtime));
const { checkRepo, resolveSession } = await import(new URL('session.mjs', runtime));
const { startProgress } = await import(new URL('progress.mjs', runtime));
const { pagesToCheck, pagesNamed, scanTargets } = await import(new URL('pages.mjs', runtime));
const { build } = await import(new URL('assemble.mjs', scanScripts));
const { writeReport } = await import(new URL('report.mjs', scanScripts));
const master = await import(new URL('issues.mjs', scanScripts));

const KEEP = 3;
const arg = name => process.argv.find(a => a.startsWith(`--${name}=`))?.slice(name.length + 3);
const flag = name => process.argv.includes(`--${name}`);
const fail = (code, message) => { throw new UserError(code, message); };
const writeJson = (file, value) => { writeFileSync(file + '.tmp', JSON.stringify(value, null, 2)); renameSync(file + '.tmp', file); };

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
  const { baseUrl, standard, browser } = settings;
  const pending = flag('pending');
  if (pending && arg('page')) fail(2, 'Give --page or --pending, not both.');
  lockRepo(repo);
  const what = arg('page') ? '/' + arg('page').replace(/^\//, '') : pending ? 'the pages with open issues' : 'the discovered pages';
  const progress = startProgress(repo, `accessibility audit of ${what} at ${baseUrl}${arg('device') ? ` on ${arg('device')}` : ''}`);

  ensurePackages();
  const device = arg('device') ? deviceProfile(arg('device'), browser) : null;
  initRepo(repo); // adds audits/ and issues/ to .teststudio/.gitignore in a repo set up before they existed
  checkRepo(repo);
  const found = resolveSession(repo, baseUrl);
  const session = found?.file ?? null;
  await ensureAnswering(baseUrl);
  process.stderr.write(found ? `Signed in (${found.from}).\n` : 'No saved sign-in: auditing signed out. Pages behind sign-in will be skipped.\n');
  const allowDataChanges = settings.allowDataChanges === true && isLoopback(baseUrl);

  // What this machine has.
  progress.note('finding the browsers and screen readers on this machine');
  const probe = await runScript('engines.mjs', []);
  let engines = {};
  try { engines = JSON.parse(probe.stdout.trim().split('\n').at(-1)); } catch { fail(2, `Couldn't check the browsers: ${probe.errors.join(' ')}`.trim()); }
  const nvda = nvdaPath();
  const listen = flag('nvda');
  let nvdaReason = !listen ? 'NVDA wasn\'t asked to listen (run the audit with --nvda).'
    : !nvda ? (process.platform === 'win32' ? 'NVDA isn\'t installed.' : 'NVDA runs only on Windows.') : null;

  // The pages each setup checks: the same for every setup, or with --pending, those with open issues in that setup.
  const list = master.load(repo);
  const plan = setups(browser, device);
  const keyOf = setup => master.setupKey(setup.browser, setup.device);
  const pagesOf = new Map();
  if (pending) {
    for (const setup of plan) {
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
    const pages = await pagesToCheck({ repo, settings, session: found, progress, page: arg('page') });
    for (const setup of plan) pagesOf.set(setup.id, pages);
  }
  const allPages = [...new Map([...pagesOf.values()].flat().map(p => [`${p.url}|${p.view ?? ''}`, p])).values()];
  progress.note(`auditing ${allPages.length} ${allPages.length === 1 ? 'page or view' : 'pages and views'}, ${session ? 'signed in' : 'signed out'}`);

  const started = new Date();
  const pad = n => String(n).padStart(2, '0');
  const id0 = `${started.getFullYear()}${pad(started.getMonth() + 1)}${pad(started.getDate())}-${pad(started.getHours())}${pad(started.getMinutes())}${pad(started.getSeconds())}`;
  const auditsDir = join(ts, 'audits');
  let id = id0;
  for (let n = 2; existsSync(join(auditsDir, id)); n++) id = `${id0}-${n}`;
  const auditDir = join(auditsDir, id);
  mkdirSync(auditDir, { recursive: true });

  const runs = [], skipped = [], events = [];
  let speech = [], stopped = false;
  for (const [n, setup] of plan.entries()) {
    const pages = pagesOf.get(setup.id);
    if (!pages) { skipped.push({ setup, reason: 'The master list has no open issues on its pages in this setup.' }); continue; }
    const available = engines[setup.browser];
    if (available !== true) { skipped.push({ setup, reason: `${setup.browser} can't be started here (${available ?? 'unknown'}).` }); continue; }
    if (stopped) { skipped.push({ setup, reason: 'The audit was stopped.' }); continue; }
    progress.step(`setup ${n + 1} of ${plan.length}: ${setup.label}`);
    process.stderr.write(`Setup ${n + 1} of ${plan.length}: ${setup.label}\n`);

    // NVDA listens to the desktop setup only, in a visible window kept in front, which a locked screen doesn't allow.
    if (setup.full && listen && nvda && !nvdaReason && !isChromium(setup.browser)) nvdaReason = `NVDA listens only to Chrome, Edge or Chromium here, and ${setup.label} runs in ${setup.browser}.`;
    if (setup.full && listen && nvda && !nvdaReason && screenLocked()) nvdaReason = 'The Windows screen was locked, so no window could be in front for NVDA to follow. Unlock it and keep it unlocked while the audit runs.';
    const listening = setup.full && listen && nvda && !nvdaReason && isChromium(setup.browser) ? await startListening(nvda) : null;
    if (setup.full && listen && nvda && !nvdaReason && !listening) nvdaReason = 'NVDA didn\'t start with its speech log.';

    const outDir = join(auditDir, setup.id);
    mkdirSync(outDir, { recursive: true });
    const checks = settings.checks;
    const input = {
      baseUrl, pages: scanTargets(pages), storageState: session, loginPath: null, signedIn: !!session,
      allowDataChanges, keepDestructiveGuard: true, exclude: settings.excludeRoutes,
      checks: { crawl: checks.crawl !== false, keyboard: setup.keyboard && checks.keyboard !== false, uiCheck: !!setup.full && !setup.device && checks.uiCheck !== false, tree: setup.keyboard && checks.tree !== false },
      depth: setup.full ? 'standard' : 'quick', outDir, headless: !listening, foreground: !!listening,
      audit: true, device: setup.device ?? null,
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
    if (!existsSync(rawFile)) { skipped.push({ setup, reason: `The scan failed (exit code ${code}). ${errors.slice(0, 3).join(' ')}`.trim() }); rmSync(outDir, { recursive: true, force: true }); continue; }
    const raw = readJson(rawFile);
    const scan = build(raw, {
      ...appTitle(settings, arg('area')), baseUrl, standard, browser: setup.browser, device: setup.device ?? null, depth: input.depth,
      mode: allowDataChanges ? 'Data changes allowed' : 'Read-only', startedUtc: new Date(setupStarted).toISOString(), durationMs: Date.now() - setupStarted,
    });
    rmSync(rawFile);
    if (!scan.states.length) { skipped.push({ setup, reason: `No page could be opened.${scan.skipped[0] ? ' The first: ' + scan.skipped[0] : ''}` }); continue; }
    writeJson(join(outDir, 'scan.json'), scan);
    writeReport(repo, outDir);
    runs.push({ setup, scan, media: raw.media === true, ran: ['audit', ...Object.entries({ crawl: input.checks.crawl, keyboard: input.checks.keyboard, 'ui-check': input.checks.uiCheck }).filter(([, on]) => on).map(([c]) => c)] });
    if (raw.stopped) stopped = true;
  }
  if (!runs.length) { rmSync(auditDir, { recursive: true, force: true }); fail(3, `No setup could check a page. ${skipped.map(s => `${s.setup.label}: ${s.reason}`).join(' ')}`); }
  const said = nvdaReason ? [] : transcript(events, speech);
  if (listen && nvda && !nvdaReason && !said.length) nvdaReason = 'NVDA said nothing while the scan ran: the browser window may not have stayed in front (the keyboard or mouse used, another window or a notification that took the foreground, or the screen locked).';

  const marksDir = join(ts, 'marks');
  const marks = existsSync(marksDir) ? readdirSync(marksDir).filter(f => f.endsWith('.json')).map(f => readJson(join(marksDir, f))) : [];
  const audit = combine({
    header: { audit: id, ...appTitle(settings, arg('area')), reportFile: reportFileName(settings, arg('area'), started), baseUrl, standard, device: device?.name ?? null, startedUtc: started.toISOString(), durationMs: Date.now() - started.getTime(),
      signedIn: !!session, mode: allowDataChanges ? 'Data changes allowed' : 'Read-only', pages: scanTargets(allPages).map(p => p.view ? `${p.path} › ${p.view}` : p.path), pending, onePage: !!arg('page'), stopped },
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
  for (const d of readdirSync(auditsDir).sort().reverse().slice(KEEP)) rmSync(join(auditsDir, d), { recursive: true, force: true });
  // The director's summary, from a full audit only.
  const statusReport = !pending && !device && !arg('page') && !stopped ? writeStatusReport(repo) : null;

  // The summary Claude reads: counts, each criterion's status, and the issues with where they were found.
  const summary = {
    audit: id, folder: relative(repo, auditDir), report: join(auditDir, audit.reportFile), statusReport, baseUrl, standard, device: audit.device, signedIn: !!session, mode: audit.mode, stopped,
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
  if (stopped) progress.stopped(`partial result, ${result}`); else progress.done(result);
  process.stdout.write(JSON.stringify(summary, null, 2) + '\n');
  process.exit(stopped ? 5 : 0);
});
