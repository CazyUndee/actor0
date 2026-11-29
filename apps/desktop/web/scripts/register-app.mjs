/**
 * Put this checkout in the Start Menu, so Windows search finds it.
 *
 * Typing "actor0" in the Windows search bar enumerates the Start Menu's
 * `Programs` folder — that is the whole mechanism for a desktop app that was
 * never registered with the Store. A working copy run from a terminal is
 * therefore invisible to it, which is what this script fixes: one shortcut,
 * pointing at `dev-launcher.vbs`, described in the words somebody would search
 * for.
 *
 * The shortcut is named "actor0 (dev)" on purpose. The installer owns plain
 * "actor0" for the packaged app, and two shortcuts that look identical are how
 * you end up unable to tell which copy you just opened. Both answer to "actor0".
 *
 * Usage:
 *   node scripts/register-app.mjs           create or update the shortcut
 *   node scripts/register-app.mjs --remove  take it back out
 *
 * Only Windows has this problem: macOS and Linux index applications by their
 * bundle or .desktop file, neither of which this dev copy has.
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const webRoot = dirname(here);
const launcher = join(here, "dev-launcher.vbs");
const icon = join(webRoot, "resources", "app", "icon.ico");
const shortcutName = "actor0 (dev).lnk";

if (process.platform !== "win32") {
  console.log("nothing to do: this registers a Start Menu shortcut, which only Windows uses.");
  process.exit(0);
}
if (!existsSync(launcher)) throw new Error(`missing ${launcher}`);

const work = mkdtempSync(join(tmpdir(), "actor0-register-"));
const script = join(work, "register.ps1");
const remove = process.argv.includes("--remove");

// A .ps1 written to a file rather than passed with -Command: the paths here
// contain spaces and parentheses, and quoting them through a shell command line
// twice (bash, then PowerShell) is where this kind of script usually breaks.
writeFileSync(
  script,
  [
    "$ErrorActionPreference = 'Stop'",
    "$programs = [Environment]::GetFolderPath('Programs')",
    `$link = Join-Path $programs '${shortcutName}'`,
    ...(remove
      ? ["if (Test-Path -LiteralPath $link) { Remove-Item -LiteralPath $link -Force; Write-Output 'removed' } else { Write-Output 'absent' }"]
      : [
          "$shell = New-Object -ComObject WScript.Shell",
          "$sc = $shell.CreateShortcut($link)",
          "$sc.TargetPath = (Join-Path $env:SystemRoot 'System32\\wscript.exe')",
          `$sc.Arguments = '"' + '${launcher.replace(/'/g, "''")}' + '"'`,
          `$sc.WorkingDirectory = '${webRoot.replace(/'/g, "''")}'`,
          `if (Test-Path -LiteralPath '${icon.replace(/'/g, "''")}') { $sc.IconLocation = '${icon.replace(/'/g, "''")},0' }`,
          // Windows matches the description too, so it says what the app is in
          // the words somebody would type, not in the words the folder uses.
          // Plain ASCII: PowerShell 5.1 reads a BOM-less .ps1 as ANSI, and the
          // em dash this said first arrived in the shortcut as three glyphs.
          "$sc.Description = 'actor0 - local coding agent'",
          "$sc.Save()",
          "if (-not (Test-Path -LiteralPath $link)) { throw 'the shortcut was not written' }",
          "Write-Output 'written'",
        ]),
    `Write-Output $link`,
  ].join("\r\n"),
  "utf8",
);

try {
  const out = execFileSync("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", script], {
    encoding: "utf8",
  });
  const [state, path] = out.trim().split(/\r?\n/);
  console.log(`shortcut ${state}: ${path}`);
  if (!remove && state === "written") {
    console.log('type "actor0" in the Windows search bar; the entry reads "actor0 (dev)".');
  }
} finally {
  rmSync(work, { recursive: true, force: true });
}
