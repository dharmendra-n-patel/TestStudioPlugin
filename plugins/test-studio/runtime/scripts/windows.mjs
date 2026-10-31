// Puts the window a page is in at the front, on Windows: NVDA follows only the foreground window, so the ts-audit
// skill's NVDA listening needs the scan's window there. Elsewhere, or when it can't, it does nothing.
import { spawnSync } from 'node:child_process';

// Finds the visible window whose title starts with $env:TS_TITLE and brings it to the front.
const SCRIPT = `
Add-Type -Namespace TS -Name W -MemberDefinition @'
public delegate bool EnumProc(System.IntPtr h, System.IntPtr l);
[DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc p, System.IntPtr l);
[DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowText(System.IntPtr h, System.Text.StringBuilder s, int n);
[DllImport("user32.dll")] public static extern bool IsWindowVisible(System.IntPtr h);
[DllImport("user32.dll")] public static extern bool SetForegroundWindow(System.IntPtr h);
[DllImport("user32.dll")] public static extern bool ShowWindow(System.IntPtr h, int c);
[DllImport("user32.dll")] public static extern bool BringWindowToTop(System.IntPtr h);
[DllImport("user32.dll")] public static extern System.IntPtr GetForegroundWindow();
[DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(System.IntPtr h, System.IntPtr pid);
[DllImport("user32.dll")] public static extern bool AttachThreadInput(uint a, uint b, bool attach);
[DllImport("kernel32.dll")] public static extern uint GetCurrentThreadId();
'@
$found = New-Object System.Collections.ArrayList
[TS.W]::EnumWindows({ param($h, $l)
  if ([TS.W]::IsWindowVisible($h)) { $sb = New-Object System.Text.StringBuilder 512; [void][TS.W]::GetWindowText($h, $sb, 512); if ($sb.ToString().StartsWith($env:TS_TITLE)) { [void]$found.Add($h) } }
  $true }, [IntPtr]::Zero) | Out-Null
if ($found.Count -eq 0) { exit 1 }
$h = $found[0]
[TS.W]::ShowWindow($h, 9) | Out-Null
# Windows lets only the foreground window's input thread hand over the foreground: attach to it for the switch.
$fg = [TS.W]::GetWindowThreadProcessId([TS.W]::GetForegroundWindow(), [IntPtr]::Zero)
$me = [TS.W]::GetCurrentThreadId()
[TS.W]::AttachThreadInput($me, $fg, $true) | Out-Null
[TS.W]::BringWindowToTop($h) | Out-Null
$ok = [TS.W]::SetForegroundWindow($h)
[TS.W]::AttachThreadInput($me, $fg, $false) | Out-Null
if (-not $ok -or [TS.W]::GetForegroundWindow() -ne $h) { exit 1 }
`;

/** Brings the page's window to the front; true when it did. The page's title is changed to a marker for a moment to find the window. */
export async function bringToFront(page) {
  if (process.platform !== 'win32') return false;
  const marker = 'TS-' + Math.random().toString(36).slice(2, 10);
  const title = await page.title().catch(() => '');
  await page.evaluate(m => { document.title = m; }, marker).catch(() => { });
  await page.waitForTimeout(300);
  const ps = spawnSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', SCRIPT], { env: { ...process.env, TS_TITLE: marker }, timeout: 20000 });
  await page.evaluate(t => { document.title = t; }, title).catch(() => { });
  await page.bringToFront().catch(() => { });
  return ps.status === 0;
}
