<#
Strips the frame Windows draws around the app's borderless window.

The window is borderless and transparent (neutralino.config.json,
modes.window), so the page's own anti-aliased border-radius *is* the window's
silhouette. DWM adds two things neither the config nor the CSS can reach, and
both are a second border:

  1. WS_THICKFRAME, when the window is resizable: a real non-client area that
     shrinks the client rect by 7px a side and paints that band. Removing the
     style makes the client area the whole window.
  2. DWMWA_BORDER_COLOR (34): the 1px frame line Windows 11 draws around every
     window. It is translucent, so over a magenta backdrop the app's outermost
     pixel measured (200,47,200) — a blend — with the app's own content only
     from the second pixel inward. Setting DWMWA_COLOR_NONE removes it, and the
     same pixel then measured pure app content. Nothing in the app can ask for
     that: the attribute is a DWM call, and DwmSetWindowAttribute is not in
     Neutralino's native API.

Corner preference is set to DONOTROUND for the same reason the border is
cleared: the page's radius is the silhouette. DWM's own rounding is fixed at
8px and would clip the app's 16px curve.

That last sentence is the whole reason the app has no taskbar or Alt-Tab
preview, and it is a trade, not an oversight. Measured on the live window
three ways:

  transparent (this file as it stands)  16px anti-aliased  DwmRegisterThumbnail
                                        corners            reports a 200x108
                                                           source for a
                                                           1100x780 window and
                                                           draws nothing
  opaque, DWM rounds the corners        8px anti-aliased   previews work, but
                                        corners, not 16px  the corner is
                                                           Windows', not the
                                                           app's
  opaque, window region at 16px         16px, hard-edged   previews work, but a
                                        (no anti-aliasing) region edge cannot
                                                           anti-alias: the arcs
                                                           are 1px steps

A transparent window is WS_EX_LAYERED and Windows keeps no redirection surface
for one, which is why the first row has no preview; the anti-aliasing and the
preview are mutually exclusive on this platform. The app has chosen the corner.
DwmSetIconicThumbnail — the one way to hand DWM a preview bitmap for a window it
will not thumbnail — returns E_INVALIDARG to any process other than the window's
own, so it is not reachable from here either.

Run by both launch paths — scripts/run.mjs (dev, window mode) and
start-actor0.vbs (packaged) — so there is one copy of this and not two that
drift. The window does not exist when either starts it, so this polls.
#>
param(
  # How long to keep looking for the window. The packaged launcher starts this
  # before it starts the agent, so it has to outlast agent start plus window
  # creation; anything shorter silently loses the race on a slow machine.
  [int]$Seconds = 30,
  # Bring an already-running window back instead of stripping its frame. A
  # second launch uses this: the launcher finds the window and quits, but
  # *activating* a minimized window leaves it minimized, so the shortcut answers
  # a click with nothing on screen.
  [switch]$Restore
)

Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public class Frameless {
  [DllImport("user32.dll")] public static extern int GetWindowLong(IntPtr h, int i);
  [DllImport("user32.dll")] public static extern int SetWindowLong(IntPtr h, int i, int v);
  [DllImport("dwmapi.dll")] public static extern int DwmSetWindowAttribute(IntPtr h, int a, ref int v, int s);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int cmd);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
}
'@

$WS_THICKFRAME = 0x00040000
$GWL_STYLE = -16
$DWMWA_NCRENDERING_POLICY = 2
$DWMWA_WINDOW_CORNER_PREFERENCE = 33
$DWMWA_BORDER_COLOR = 34
$DWMNCRP_DISABLED = 1
$DWMWCP_DONOTROUND = 1
$DWMWA_COLOR_NONE = [int]0xFFFFFFFE

# The shell binary is named `actor0-<version>-win-x64.exe` in a package and
# `neutralino-win_x64.exe` in dev; both carry a main window and nothing else
# on the machine does under those names.
$deadline = (Get-Date).AddSeconds($Seconds)
if ($Restore) {
  # Restore *every* window titled actor0 rather than the first one found: a stale
  # instance and the live one can both exist, and restoring the visible one while
  # a minimized one is what the click was meant for answers nothing.
  $restored = 0
  Get-Process -ErrorAction SilentlyContinue |
    Where-Object { $_.ProcessName -match '^(actor0|neutralino)' -and $_.MainWindowHandle -ne 0 } |
    ForEach-Object {
      # SW_RESTORE (9) un-minimises and activates; SetForegroundWindow puts it
      # in front when another window has the focus.
      [Frameless]::ShowWindow($_.MainWindowHandle, 9) | Out-Null
      [Frameless]::SetForegroundWindow($_.MainWindowHandle) | Out-Null
      $restored++
    }
  if ($restored -gt 0) { exit 0 } else { exit 1 }
}
while ((Get-Date) -lt $deadline) {
  $app = Get-Process -ErrorAction SilentlyContinue |
    Where-Object { $_.MainWindowHandle -ne 0 -and $_.ProcessName -match '^(actor0|neutralino)' } |
    Select-Object -First 1
  if ($app) {
    $h = $app.MainWindowHandle
    $style = [Frameless]::GetWindowLong($h, $GWL_STYLE)
    if (($style -band $WS_THICKFRAME) -ne 0) {
      [Frameless]::SetWindowLong($h, $GWL_STYLE, $style -band (-bnot $WS_THICKFRAME)) | Out-Null
    }
    $ncr = $DWMNCRP_DISABLED
    [Frameless]::DwmSetWindowAttribute($h, $DWMWA_NCRENDERING_POLICY, [ref]$ncr, 4) | Out-Null
    $corner = $DWMWCP_DONOTROUND
    [Frameless]::DwmSetWindowAttribute($h, $DWMWA_WINDOW_CORNER_PREFERENCE, [ref]$corner, 4) | Out-Null
    $none = $DWMWA_COLOR_NONE
    $hr = [Frameless]::DwmSetWindowAttribute($h, $DWMWA_BORDER_COLOR, [ref]$none, 4)
    # A border that could not be cleared is the one failure worth reporting:
    # the app then wears two borders and nothing else says why. 0 is S_OK.
    if ($hr -ne 0) { Write-Output "win-frameless: could not clear the DWM border (hr=$hr)" }
    exit 0
  }
  Start-Sleep -Milliseconds 250
}
Write-Output "win-frameless: no app window within $Seconds s"
exit 1
