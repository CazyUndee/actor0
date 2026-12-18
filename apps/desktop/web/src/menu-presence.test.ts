import { strict as assert } from "node:assert";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { MENU_EXIT_MS } from "./components/useMenuPresence";

/**
 * The exit timer and the CSS animation are two halves of one gesture. If the
 * animation gets longer, the timer unmounts the menu mid-collapse; if the timer
 * gets longer, a collapsed panel lingers invisibly. They are written in two
 * files because one is JS and one is CSS, so this pins them together.
 */
test("the menu exit timer matches the push-close animation duration", () => {
  const css = readFileSync(new URL("./styles.css", import.meta.url), "utf8");
  const duration = /\.session-menu\.closing,\s*\.menu-outline\.closing\s*\{[^}]*animation:\s*push-close\s+([\d.]+)s/.exec(css);
  assert.ok(duration, "the closing rule plays push-close");
  assert.equal(MENU_EXIT_MS, Math.round(Number(duration[1]) * 1000));
});
