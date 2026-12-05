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
  # Bound the wait for the native HWND, not the lifetime of the shadow.
  [int]$Seconds = 30,
  # Dev knows the exact PID it spawned. The packaged launcher supplies the
  # full path to the binary in its own install directory.
  [int]$TargetPid = 0,
  [string]$TargetPath = '',
  [switch]$Restore
)

if (($TargetPid -le 0 -and -not $TargetPath) -or ($Restore -and $TargetPid -le 0)) { exit 1 }

Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public class Frameless {
  [DllImport("user32.dll")] public static extern int GetWindowLong(IntPtr h, int i);
  [DllImport("user32.dll")] public static extern int SetWindowLong(IntPtr h, int i, int v);
  [DllImport("dwmapi.dll")] public static extern int DwmSetWindowAttribute(IntPtr h, int a, ref int v, int s);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);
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

# Both callers scope this to their own shell, not any Neutralino app on the desktop.
$deadline = (Get-Date).AddSeconds($Seconds)
while ((Get-Date) -lt $deadline) {
  if ($TargetPid -gt 0) {
    $app = Get-Process -Id $TargetPid -ErrorAction SilentlyContinue
    if (-not $app -or $app.ProcessName -ne 'neutralino-win_x64') { exit 1 }
  } else {
    $name = [IO.Path]::GetFileNameWithoutExtension($TargetPath)
    $app = Get-Process -Name $name -ErrorAction SilentlyContinue |
      Where-Object { $_.Path -eq $TargetPath } |
      Sort-Object StartTime -Descending | Select-Object -First 1
  }
  if ($app -and $app.MainWindowHandle -ne 0) {
    $h = $app.MainWindowHandle
    if ($Restore) {
      if ([Frameless]::IsIconic($h)) { [Frameless]::ShowWindow($h, 9) | Out-Null }
      [Frameless]::SetForegroundWindow($h) | Out-Null
      exit 0
    }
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
    # DWM does not cast a shadow for this layered host, even with a glass
    # frame. Follow the app with a click-through shadow outside its bounds.
    try {
      Add-Type -Path (Join-Path $PSScriptRoot 'win-shadow.cs') -ReferencedAssemblies System.Windows.Forms -ErrorAction Stop
      [WindowShadow]::Run($h, [uint32]$app.Id)
    } catch { Write-Output "win-frameless: shadow unavailable: $_" }
    exit 0
  }
  Start-Sleep -Milliseconds 250
}
Write-Output "win-frameless: no app window within $Seconds s"
exit 1
