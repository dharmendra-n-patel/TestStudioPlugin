// Where the bundled scripts are, and their Node packages: installed into runtime/node_modules on first use (npm,
// never npx), then reused. Playwright drives the installed Chrome or Edge, so no browser is downloaded.
import { spawn, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { UserError, isChromium } from './repo.mjs';
import { noteActive } from './progress.mjs';

export const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
export const script = name => join(ROOT, 'scripts', name);

/** Installs the packages once (about 10 MB, needs the npm registry). Throws a UserError when it can't. */
export function ensurePackages() {
  const [major] = process.versions.node.split('.').map(Number);
  if (major < 20) throw new UserError(2, `Node.js 20 or later is needed; this is ${process.versions.node}.`);
  if (existsSync(join(ROOT, 'node_modules', '@playwright', 'test')) && existsSync(join(ROOT, 'node_modules', 'axe-core'))
    && existsSync(join(ROOT, 'node_modules', 'pngjs'))) return;
  process.stderr.write('Installing the test-studio skills\' packages (Playwright, axe-core, pngjs), once per plugin version.\n');
  noteActive('installing the skills\' packages, once per plugin version (up to a minute)');
  // One command line through the shell: npm is a .cmd script on Windows.
  const npm = spawnSync('npm install --no-audit --no-fund --loglevel=error', { cwd: ROOT, stdio: ['ignore', 'ignore', 'pipe'], encoding: 'utf8', shell: true });
  if (npm.status !== 0) throw new UserError(2, `Installing the skills' packages failed (npm install in ${ROOT}). ${(npm.stderr || npm.error?.message || '').trim()}`);
}

/**
 * A Playwright device profile by name, in any case ("iphone 15" is "iPhone 15"), and the browser it runs in: WebKit for
 * iPhones and iPads, the app's browser (`primary`) or Chrome for Chromium profiles. Needs the packages installed.
 */
export function deviceProfile(name, primary) {
  const { devices } = createRequire(join(ROOT, 'package.json'))('@playwright/test');
  const names = Object.keys(devices);
  const wanted = name.trim().toLowerCase();
  const found = names.find(n => n.toLowerCase() === wanted);
  if (!found) {
    const words = wanted.split(/\s+/);
    const like = w => names.filter(n => !/landscape/i.test(n) && w.every(x => n.toLowerCase().includes(x)));
    const near = (like(words).length ? like(words) : like(words.slice(0, 1))).slice(-10); // the newest, listed last
    throw new UserError(2, `Playwright has no device profile called "${name}".${near.length ? ` Similar: ${near.join(', ')}.` : ''}`);
  }
  const engine = devices[found].defaultBrowserType;
  return { name: found, browser: engine === 'chromium' ? (isChromium(primary) ? primary : 'chrome') : engine };
}

/**
 * Runs a bundled script with Node from the plugin's runtime/. Its "TS_PROGRESS {json}" stderr lines go to `onProgress`, the rest
 * is collected; Ctrl+C asks it to stop after the current page ("stop" on stdin). Resolves to { code, stdout, errors }.
 */
export function runScript(name, args, { env = {}, onProgress = () => { } } = {}) {
  return new Promise(done => {
    const child = spawn(process.execPath, [script(name), ...args], { cwd: ROOT, env: { ...process.env, ...env }, stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '', buffer = '';
    const errors = [];
    child.stdout.setEncoding('utf8').on('data', t => { stdout += t; });
    child.stderr.setEncoding('utf8').on('data', t => {
      buffer += t;
      for (let nl; (nl = buffer.indexOf('\n')) >= 0; buffer = buffer.slice(nl + 1)) {
        const line = buffer.slice(0, nl);
        if (!line.startsWith('TS_PROGRESS ')) { if (errors.length < 40) errors.push(line); continue; }
        try { onProgress(JSON.parse(line.slice(12))); } catch { }
      }
    });
    child.stdin.on('error', () => { });
    process.on('SIGINT', () => child.stdin.write('stop\n'));
    child.on('exit', code => done({ code: code ?? 1, stdout, errors }));
  });
}
