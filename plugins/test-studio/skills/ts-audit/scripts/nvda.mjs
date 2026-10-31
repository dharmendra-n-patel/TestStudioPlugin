// Listening with NVDA, for the ts-audit skill's --nvda (Windows only). NVDA is restarted with its input/output log
// level, which writes everything it says to %TEMP%\nvda.log, and put back as it was afterwards: restarted with its own
// settings if it was running, quit if it wasn't. It listens silently: started with a copy of the user's settings
// (%TEMP%\nvda-silent) whose voice is "No speech", which still logs what it would have said. The log level and the
// settings folder are command-line options, so NVDA's saved settings never change. While it listens, the Settings
// window is minimized and Do Not Disturb is on (off again afterwards if it was off), so nothing takes the foreground
// from the scan's browser.
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';

const TEMP = () => process.env.TEMP || process.env.TMP || '.';
const LOG = () => join(TEMP(), 'nvda.log');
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

// Before NVDA listens: minimizes the Windows Settings window (Windows won't hand the foreground from it to the scan's
// browser, so NVDA keeps reading Settings), and turns on Do Not Disturb (a notification takes the foreground too).
// Do Not Disturb is the shell's WNF_SHEL_QUIETHOURS_ACTIVE_PROFILE_CHANGED state: 0 off, 1 priority only, 2 alarms
// only. Prints what it was, so it can be put back.
const QUIET = `
Add-Type -Namespace TS -Name Q -MemberDefinition @'
public delegate bool EnumProc(System.IntPtr h, System.IntPtr l);
[DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc p, System.IntPtr l);
[DllImport("user32.dll")] public static extern bool EnumChildWindows(System.IntPtr h, EnumProc p, System.IntPtr l);
[DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetClassName(System.IntPtr h, System.Text.StringBuilder s, int n);
[DllImport("user32.dll")] public static extern bool IsWindowVisible(System.IntPtr h);
[DllImport("user32.dll")] public static extern bool IsIconic(System.IntPtr h);
[DllImport("user32.dll")] public static extern bool ShowWindow(System.IntPtr h, int c);
[DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(System.IntPtr h, out uint pid);
[DllImport("ntdll.dll")] public static extern int NtQueryWnfStateData(ref ulong name, System.IntPtr type, System.IntPtr id, out uint stamp, byte[] buf, ref uint size);
[DllImport("ntdll.dll")] public static extern int NtUpdateWnfStateData(ref ulong name, byte[] buf, uint size, System.IntPtr type, System.IntPtr scope, uint stamp, uint check);
'@
# Settings is a store app: its frame (ApplicationFrameWindow) belongs to ApplicationFrameHost, its content to SystemSettings.
$ids = @(Get-Process SystemSettings -ErrorAction SilentlyContinue | ForEach-Object Id)
if (-not $env:TS_DND -and $ids.Count) {
  [TS.Q]::EnumWindows({ param($h, $l)
    $sb = New-Object System.Text.StringBuilder 64; [void][TS.Q]::GetClassName($h, $sb, 64)
    if ($sb.ToString() -eq 'ApplicationFrameWindow' -and [TS.Q]::IsWindowVisible($h) -and -not [TS.Q]::IsIconic($h)) {
      $script:settings = $false
      [TS.Q]::EnumChildWindows($h, { param($c, $l) $p = 0; [void][TS.Q]::GetWindowThreadProcessId($c, [ref]$p); if ($ids -contains $p) { $script:settings = $true }; $true }, [IntPtr]::Zero) | Out-Null
      if ($script:settings) { [TS.Q]::ShowWindow($h, 6) | Out-Null }
    }
    $true }, [IntPtr]::Zero) | Out-Null
}
$name = [uint64]'0x0D83063EA3BF1C75'
$buf = New-Object byte[] 4; $size = [uint32]4; $stamp = [uint32]0
if ([TS.Q]::NtQueryWnfStateData([ref]$name, [IntPtr]::Zero, [IntPtr]::Zero, [ref]$stamp, $buf, [ref]$size) -ne 0) { exit 1 }
$was = [BitConverter]::ToInt32($buf, 0)
$set = if ($env:TS_DND) { [int]$env:TS_DND } elseif ($was -eq 0) { 1 } else { $was }
if ($set -ne $was -and [TS.Q]::NtUpdateWnfStateData([ref]$name, [BitConverter]::GetBytes($set), 4, [IntPtr]::Zero, [IntPtr]::Zero, 0, 0) -ne 0) { exit 1 }
$was
`;
const quiet = dnd => {
  const ps = spawnSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', QUIET], { encoding: 'utf8', env: { ...process.env, TS_DND: dnd ?? '' }, timeout: 20000 });
  return ps.status === 0 ? Number(ps.stdout.trim()) : null;
};

/** A copy of the user's NVDA settings (add-ons and profiles too, so NVDA says what it would for them) with no voice. */
function silentConfig() {
  const dir = join(TEMP(), 'nvda-silent'), mine = join(process.env.APPDATA || '', 'nvda');
  rmSync(dir, { recursive: true, force: true });
  if (process.env.APPDATA && existsSync(mine)) cpSync(mine, dir, { recursive: true, filter: f => !/[\\/]updates$/i.test(f) });
  else mkdirSync(dir, { recursive: true });
  // The voice is [speech]'s own `synth` key: its keys come before its [[voice]] subsections.
  const ini = join(dir, 'nvda.ini');
  const lines = existsSync(ini) ? readFileSync(ini, 'utf8').split(/\r?\n/) : [];
  let at = lines.indexOf('[speech]');
  if (at < 0) { lines.push('[speech]'); at = lines.length - 1; }
  let key = at + 1;
  while (key < lines.length && !/^\s*\[/.test(lines[key]) && !/^\s*synth\s*=/.test(lines[key])) key++;
  if (/^\s*synth\s*=/.test(lines[key] ?? '')) lines[key] = '\tsynth = silence';
  else lines.splice(at + 1, 0, '\tsynth = silence');
  writeFileSync(ini, lines.join('\r\n'));
  return dir;
}

/** Starts (or restarts) NVDA silently with speech logging. Returns what stopListening needs, or null when NVDA didn't start. */
export async function startListening(exe) {
  const dnd = quiet();
  const was = running();
  const args = ['-c', silentConfig(), '--log-level=12'];
  launch(exe, was ? ['-r', ...args] : args);
  // NVDA writes a new log when it starts; give it time to load before anything it should hear.
  for (let i = 0; i < 20; i++) { await wait(1000); if (i >= 6 && running() && existsSync(LOG()) && /NVDA initialized/.test(readFileSync(LOG(), 'utf8'))) return { exe, was, dnd }; }
  if (dnd === 0) quiet(0);
  return null;
}

/** Puts NVDA back as it was: restarted without the log level if it was running, quit if it wasn't; and Do Not Disturb off if it was. */
export async function stopListening(listening) {
  launch(listening.exe, listening.was ? ['-r'] : ['-q']);
  if (listening.dnd === 0) quiet(0);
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
