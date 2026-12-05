import { strict as assert } from "node:assert";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { test } from "node:test";
import { claimDevWindow } from "./dev-instance.mjs";

test("another launch activates the owner and a dead owner no longer blocks launch", {
  skip: process.platform !== "win32",
  timeout: 30_000,
}, async () => {
  const root = join(tmpdir(), `actor0-test-${randomUUID()}`);
  // A separate process makes this the OS pipe's lifetime, not an in-memory lock.
  const owner = spawn(process.execPath, ["--input-type=module", "-e", `
    import { claimDevWindow } from ${JSON.stringify(new URL("./dev-instance.mjs", import.meta.url).href)};
    const owned = await claimDevWindow(process.argv[1], () => process.send("activate"));
    process.on("message", () => {});
    process.send(owned ? "owner" : "secondary");
  `, root], { stdio: ["ignore", "ignore", "inherit", "ipc"], windowsHide: true });
  try {
    const [ready] = await once(owner, "message");
    assert.equal(ready, "owner");
    const activated = once(owner, "message");
    assert.equal(await claimDevWindow(root.toUpperCase(), () => assert.fail("second owner")), false);
    const [request] = await activated;
    assert.equal(request, "activate");
  } finally {
    if (owner.exitCode === null && owner.signalCode === null) {
      const exited = once(owner, "exit");
      owner.kill();
      await exited;
    }
  }
  assert.equal(await claimDevWindow(root, () => {}), true);
});
