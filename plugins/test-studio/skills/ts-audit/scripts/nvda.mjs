// Listening with NVDA, for the ts-audit skill's --nvda (Windows only). NVDA is restarted with its input/output log
// level, which writes everything it says to %TEMP%\nvda.log, and put back as it was afterwards: restarted with its own
// settings if it was running, quit if it wasn't. The log level is a command-line option, so NVDA's saved settings
// never change.
import { existsSync, readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';

const LOG = () => join(process.env.TEMP || process.env.TMP || '.', 'nvda.log');
const wait = ms => new Promise(r => setTimeout(r, ms));

/** The installed NVDA's nvda.exe, or null (not Windows, or not installed). */
export function nvdaPath() {
  if (process.platform !== 'win32') return null;
  return [process.env.ProgramFiles, process.env['ProgramFiles(x86)']].filter(Boolean)
    .map(d => join(d, 'NVDA', 'nvda.exe')).find(existsSync) ?? null;
}

const runs = (image, ...filters) => spawnSync('tasklist', ['/FI', `IMAGENAME eq ${image}`, ...filters.flatMap(f => ['/FI', f]), '/NH'], { encoding: 'utf8' })
  .stdout?.toLowerCase().includes(image.toLowerCase()) ?? false;
const running = () => runs('nvda.exe');

/**
 * Whether this Windows session's screen is locked (LogonUI is up in it): then no window is in front, and NVDA hears
 * only the lock screen. LogonUI in another session (another user's sign-in screen) doesn't count.
 */
export function screenLocked() {
  if (process.platform !== 'win32') return false;
  const me = spawnSync('tasklist', ['/FI', `PID eq ${process.pid}`, '/FO', 'CSV', '/NH'], { encoding: 'utf8' }).stdout ?? '';
  const session = me.split('","')[3];
  return session ? runs('LogonUI.exe', `SESSION eq ${session}`) : runs('LogonUI.exe');
}
// Through the shell (Start-Process): the installed NVDA asks for UI Access, which Windows grants only to a program
// started that way; started directly, it fails with EACCES.
const launch = (exe, args) => {
  const quote = s => `'${s.replace(/'/g, "''")}'`;
  spawnSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', `Start-Process -FilePath ${quote(exe)} -ArgumentList ${args.map(quote).join(',')}`], { stdio: 'ignore', timeout: 20000 });
};

/** Starts (or restarts) NVDA with speech logging. Returns what stopListening needs, or null when NVDA didn't start. */
export async function startListening(exe) {
  const was = running();
  launch(exe, was ? ['-r', '--log-level=12'] : ['--log-level=12']);
  // NVDA writes a new log when it starts; give it time to load before anything it should hear.
  for (let i = 0; i < 20; i++) { await wait(1000); if (i >= 6 && running() && existsSync(LOG()) && /NVDA initialized/.test(readFileSync(LOG(), 'utf8'))) return { exe, was }; }
  return null;
}

/** Puts NVDA back as it was: restarted without the log level if it was running, quit if it wasn't. */
export async function stopListening(listening) {
  launch(listening.exe, listening.was ? ['-r'] : ['-q']);
  await wait(3000);
}

/**
 * What NVDA said, from its log: [{ at, text }], `at` in milliseconds since the epoch (the log has the time of day,
 * read as today's local time). NVDA's own commands (language, pitch) are dropped.
 */
export function spokenLines() {
  if (!existsSync(LOG())) return [];
  const lines = readFileSync(LOG(), 'utf8').split(/\r?\n/), out = [];
  const today = new Date();
  for (let i = 0; i < lines.length - 1; i++) {
    const t = /^IO - speech\.speech\.speak \((\d\d):(\d\d):(\d\d)\.(\d{3})\)/.exec(lines[i]);
    const said = t && /^Speaking \[(.*)\]$/.exec(lines[i + 1]);
    if (!said) continue;
    const parts = [...said[1].matchAll(/'((?:[^'\\]|\\.)*)'|"((?:[^"\\]|\\.)*)"/g)].map(m => (m[1] ?? m[2]).replace(/\\n/g, ' ').trim())
      .filter(p => p && !/^[a-z]{2}(_[A-Z]{2})?$/.test(p));
    if (!parts.length) continue;
    const at = new Date(today.getFullYear(), today.getMonth(), today.getDate(), +t[1], +t[2], +t[3], +t[4]).getTime();
    out.push({ at, text: parts.join(', ') });
  }
  return out;
}

/**
 * Speech grouped by what the scan was doing when it was said: `events` are the scan's progress steps
 * ([{ at, page, step }]), and each line goes to the last step that started before it. Lines that say a control is
 * "unavailable" are flagged: focus is on a control that was just disabled.
 */
export function transcript(events, lines) {
  const groups = [];
  let e = -1;
  for (const line of lines.filter(l => events.length && l.at >= events[0].at)) {
    while (e + 1 < events.length && events[e + 1].at <= line.at) e++;
    const ev = events[e];
    let g = groups.at(-1);
    if (!g || g.event !== e) groups.push(g = { event: e, page: ev.page, step: ev.step || 'Opening the page', said: [], flags: [] });
    g.said.push(line.text);
    if (/(^|, )unavailable(,|$)/.test(line.text) && !g.flags.includes('unavailable'))
      g.flags.push('unavailable');
  }
  return groups.map(({ event, ...g }) => g);
}
