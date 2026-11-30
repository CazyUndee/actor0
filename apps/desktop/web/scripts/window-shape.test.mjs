// The window's silhouette is decided in three files, and each one can be
// changed without the other two noticing:
//
//   neutralino.config.json   modes.window.transparent
//   scripts/run.mjs          the --window-transparent flag, which can turn it
//                            back on from the launcher whatever the config says
//   src/styles.css           --radius-window, which has to be the radius DWM is
//                            actually clipping at
//
// They were only consistent by hand. The failure mode is silent and specific:
// a transparent (WS_EX_LAYERED) window has no redirection surface, so Windows
// drops the app's taskbar card and Alt-Tab preview, and nothing in the app can
// see that. This test is the only thing that will fail when one of the three
// drifts.
import { strict as assert } from "node:assert";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const web = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (path) => readFileSync(join(web, path), "utf8");

/** DWM rounds a window's corners at 8px and offers no other radius. */
const DWM_ROUND_RADIUS = 8;

const windowMode = () => {
  const config = JSON.parse(read("neutralino.config.json"));
  return config.modes.window;
};

test("the window is opaque, so Windows keeps a surface to preview", () => {
  assert.equal(windowMode().transparent, false);
});

test("the launcher does not switch transparency back on", () => {
  // Prose may name the flag — this file's own header does — but no argument
  // may pass it. Strip line comments and look at what is left.
  const code = read("scripts/run.mjs").replace(/^\s*\/\/.*$/gm, "");
  assert.doesNotMatch(code, /--window-transparent/);
});

test("the shell's radius is the radius DWM clips at, and it is used", () => {
  const css = read("src/styles.css");
  const declared = /--radius-window:\s*(\d+)px/.exec(css);
  assert.ok(declared, "--radius-window is not declared");
  assert.equal(Number(declared[1]), DWM_ROUND_RADIUS);

  // The silhouette itself, not just the variable: .shell is the window body.
  const shell = /\.shell\s*\{[^}]*border-radius:\s*var\(--radius-window\)/.exec(css);
  assert.ok(shell, ".shell does not use --radius-window");

  // A wider radius on .shell would be a second curve inside the OS clip, which
  // is the "thinner corner" the transparent window was bought to avoid.
  assert.doesNotMatch(css, /\.shell\s*\{[^}]*border-radius:\s*var\(--radius-lg\)/);
});

test("the corner preference asks Windows for the rounding, not against it", () => {
  const script = read("scripts/win-frameless.ps1");
  assert.match(script, /\$DWMWCP_ROUND\s*=\s*2/);
  assert.match(script, /\$corner\s*=\s*\$DWMWCP_ROUND/);
  // The name is explained in the header; what matters is that nothing assigns
  // it. A file that only mentions DONOTROUND in prose is fine.
  assert.doesNotMatch(script, /\$corner\s*=\s*\$DWMWCP_DONOTROUND/);
});
