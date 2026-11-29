import { strict as assert } from "node:assert";
import { test } from "node:test";
import { versionLabel } from "./version";

test("the title bar names the build number, not just the version", () => {
  assert.equal(versionLabel({ version: "0.5.7", build: 172 }), "v0.5.7 (build number: 172)");
});

test("a zero build number is a real build — HEAD on the tag — not a missing one", () => {
  assert.equal(versionLabel({ version: "0.5.7", build: 0 }), "v0.5.7 (build number: 0)");
});

test("with no build number, or no agent yet, the label stays truthful", () => {
  assert.equal(versionLabel({ version: "0.5.7" }), "v0.5.7");
  assert.equal(versionLabel(undefined), "v—");
});
