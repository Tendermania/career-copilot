// Desktop behaviour: which monitor the window opens on, and closing the program once its last
// browser tab is closed. Nothing here touches other programs: the only process it ever ends is this one.
import { execFileSync, spawn } from "node:child_process";

// ---------- Close when the last tab closes ----------
// Each tab holds an event stream open (it drops the instant the tab closes) and pings as a fallback.

const LIVE = new Set();
const PINGS = new Map();
let seenTab = false, seenLive = false, emptyAt = 0, working = 0;

export function live(req, res) {
  res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache, no-transform", Connection: "keep-alive" });
  res.write(": ok\n\n");
  LIVE.add(res);
  seenTab = seenLive = true;
  emptyAt = 0;
  req.on("close", () => LIVE.delete(res));
}
const tabId = (body) => String(body?.id || "x").slice(0, 40);
export function ping(body) {
  PINGS.set(tabId(body), Date.now());
  seenTab = true;
  emptyAt = 0;
}
export function bye(body) {
  PINGS.delete(tabId(body));
}
/** Wrap a saving request so the program never closes halfway through it. */
export function busy() {
  working++;
  return () => { working--; };
}

export function watchTabs({ enabled, graceMs = Number(process.env.CC_QUIT_GRACE_MS) || 0, quit = () => process.exit(0), log = console.log, every = 1000 }) {
  const timer = setInterval(() => {
    if (!seenTab || !enabled()) return;
    const now = Date.now();
    for (const [id, at] of PINGS) if (now - at > 100_000) PINGS.delete(id); // hidden tabs ping slowly
    if (seenLive ? LIVE.size : PINGS.size) { emptyAt = 0; return; }
    emptyAt ||= now;
    // A short wait so a page reload doesn't stop the program.
    if (now - emptyAt < (graceMs || (seenLive ? 4000 : 15_000)) || working > 0) return;
    clearInterval(timer);
    log("Browser tab closed. Closing Career Copilot.");
    quit();
  }, every);
  timer.unref?.();
  return timer;
}

// ---------- Which monitor the window opens on (Windows only) ----------

// Only browser windows are moved, so an editor or the server's own console with the same words in its title stays put.
const PS_MOVE = `
Add-Type @"
using System; using System.Text; using System.Collections.Generic; using System.Runtime.InteropServices;
public class CCW {
  public delegate bool EP(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] static extern bool EnumWindows(EP cb, IntPtr l);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] static extern int GetWindowTextLength(IntPtr h);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr h, IntPtr a, int x, int y, int cx, int cy, uint f);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int c);
  [DllImport("user32.dll")] public static extern bool IsZoomed(IntPtr h);
  public static List<IntPtr> Find(string needle) {
    var r = new List<IntPtr>();
    EnumWindows((h, l) => { if (IsWindowVisible(h)) { int n = GetWindowTextLength(h); if (n > 0) { var sb = new StringBuilder(n + 1); GetWindowText(h, sb, sb.Capacity); if (sb.ToString().IndexOf(needle, StringComparison.OrdinalIgnoreCase) >= 0) r.Add(h); } } return true; }, IntPtr.Zero);
    return r;
  }
}
"@
[void][CCW]::SetProcessDPIAware()
Add-Type -AssemblyName System.Windows.Forms
$all = [System.Windows.Forms.Screen]::AllScreens
if ($all.Length -lt 2) { exit }
$mode = $env:CC_SCREEN; $t = $null
if ($mode -match '^[0-9]+$' -and [int]$mode -ge 1 -and [int]$mode -le $all.Length) { $t = $all[[int]$mode - 1] }
elseif ($mode -eq 'primary') { $t = [System.Windows.Forms.Screen]::PrimaryScreen }
if (-not $t) { $t = $all | Where-Object { -not $_.Primary } | Select-Object -First 1 }
for ($i = 0; $i -lt 120; $i++) {
  Start-Sleep -Milliseconds 500
  $found = @([CCW]::Find('Career Copilot') | Where-Object { $p = 0; [void][CCW]::GetWindowThreadProcessId($_, [ref]$p); (Get-Process -Id $p -ErrorAction SilentlyContinue).ProcessName -match '^(chrome|msedge|firefox|brave|opera|vivaldi|arc|chromium)$' })
  if ($found.Count -eq 0) { continue }
  $fg = [CCW]::GetForegroundWindow()
  $h = if ($found -contains $fg) { $fg } else { $found[0] }
  if ([System.Windows.Forms.Screen]::FromHandle($h).DeviceName -eq $t.DeviceName) { exit }
  $wa = $t.WorkingArea; $max = [CCW]::IsZoomed($h)
  if ($max) { [void][CCW]::ShowWindow($h, 9) }
  $cw = [Math]::Min(1500, $wa.Width - 80); $ch = [Math]::Min(950, $wa.Height - 80)
  [void][CCW]::SetWindowPos($h, [IntPtr]::Zero, $wa.X + [int](($wa.Width - $cw) / 2), $wa.Y + [int](($wa.Height - $ch) / 2), $cw, $ch, 0x0044)
  Start-Sleep -Milliseconds 300
  if ($max) { [void][CCW]::ShowWindow($h, 3) }
  exit
}
`;
const PS_LIST = `Add-Type -AssemblyName System.Windows.Forms; [System.Windows.Forms.Screen]::AllScreens | ForEach-Object { "$($_.Primary)|$($_.Bounds.Width)|$($_.Bounds.Height)" }`;
const psArgs = (script) => ["-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-ExecutionPolicy", "Bypass", "-EncodedCommand", Buffer.from(script, "utf16le").toString("base64")];

/** [{ n, primary, w, h }]; empty when it can't be read. */
export function listScreens() {
  if (process.platform !== "win32") return [];
  try {
    const out = execFileSync("powershell", psArgs(PS_LIST), { timeout: 8000, windowsHide: true }).toString();
    return out.split(/\r?\n/).filter(Boolean).map((l, i) => {
      const [pr, w, h] = l.split("|");
      return { n: i + 1, primary: /true/i.test(pr), w: Number(w), h: Number(h) };
    });
  } catch {
    return [];
  }
}

/** Second monitor by default, or the one chosen in Settings. With one monitor nothing happens. */
export function moveWindow(mode = "auto") {
  if (process.platform !== "win32") return;
  try {
    const child = spawn("powershell", psArgs(PS_MOVE), { stdio: "ignore", detached: true, windowsHide: true, env: { ...process.env, CC_SCREEN: String(mode) } });
    child.on("error", () => {});
    child.unref();
  } catch {
    // Placing the window is a convenience.
  }
}
