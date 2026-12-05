// The window's silhouette is decided in three files, and each one can be
// changed without the other two noticing:
//
//   neutralino.config.json     modes.window.transparent
//   scripts/run.mjs            the --window-transparent flag, which turns it on
//                              from the launcher whatever the config says
//   scripts/win-frameless.ps1  DWMWA_WINDOW_CORNER_PREFERENCE, which decides
//                              whether the page's radius or Windows' is the
//                              corner
//   src/styles.css             --radius-window, the corner itself
//
// They were only consistent by hand, and the failure is silent: turn the window
// opaque, or leave DWM's corner rounding on, and the corner stops being the
// app's 16px anti-aliased one and becomes Windows' 8px — visibly a different
// app, and nothing in the app can see it.
//
// The trade this pins is deliberate and documented in scripts/win-frameless.ps1:
// a transparent window is WS_EX_LAYERED and Windows keeps no redirection surface
// for one, so the taskbar card and Alt-Tab have no preview. Measured three ways
// on the live window — transparent/16px anti-aliased/no preview; opaque + DWM
// rounding/8px/preview; opaque + region/16px hard-edged/preview. The corner was
// chosen. Do not "fix" the preview by flipping transparency without reading that
// header first.
import { strict as assert } from "node:assert";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const web = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (path) => readFileSync(join(web, path), "utf8");

const windowMode = () => JSON.parse(read("neutralino.config.json")).modes.window;
const script = () => read("scripts/win-frameless.ps1");
const styles = () => read("src/styles.css");

test("the window is transparent, so the page's radius is the silhouette", () => {
  assert.equal(windowMode().transparent, true);
});

test("the launcher asks for the transparent window in window mode", () => {
  const code = read("scripts/run.mjs").replace(/^\s*\/\/.*$/gm, "");
  assert.match(code, /mode === "window" \? \["--window-transparent"\]/);
});

test("the corner is the page's, not DWM's fixed 8px", () => {
  const ps = script();
  assert.match(ps, /\$DWMWCP_DONOTROUND\s*=\s*1/);
  assert.match(ps, /\$corner\s*=\s*\$DWMWCP_DONOTROUND/);
  // A window region would clip the anti-aliased arc the page draws. It is the
  // other half of the trade, not a spare knob.
  assert.doesNotMatch(ps, /SetWindowRgn/);
});

test("the radius is 16 and the shell uses it", () => {
  const css = styles();
  const declared = /--radius-window:\s*(\d+)px/.exec(css);
  assert.ok(declared, "--radius-window is not declared");
  assert.equal(Number(declared[1]), 16);
  assert.match(css, /\.shell\s*\{[^}]*border-radius:\s*var\(--radius-window\)/);
  const shadow = /const int Radius = (\d+);/.exec(read("scripts/win-shadow.cs"));
  assert.equal(shadow?.[1], declared[1], "the shadow follows the same radius");
});

test("the window has no outer ring, and no leftover variable for one", () => {
  const css = styles();
  assert.doesNotMatch(css, /\.shell::after/);
  assert.doesNotMatch(css, /--border-window/);
});
