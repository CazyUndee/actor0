import { strict as assert } from "node:assert";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { after, before, it } from "node:test";
import { AgentClient, DEV_DEFAULT_PORT, discoverAgentUrl } from "./client";

/**
 * Can the UI actually reach an agent? This is the test that answers it.
 *
 * Every other test in this package either mocks the socket or drives a stub
 * server, which proves the client agrees with itself. The failure users hit is
 * the other half: an agent process that is up and a UI that cannot find it, so
 * the client code here talks to a *real* agent — spawned from its own entry
 * point, over a real WebSocket, on the port that process reported — and makes a
 * real call. The port is asked for from the OS (the agent runs with port 0) and
 * learned the way the app learns it: from the agent's stdout. Nothing about the
 * endpoint is assumed, which is exactly what the "could not reach the agent at
 * 127.0.0.1:3000" loop got wrong.
 */

const AGENT_ENTRY = fileURLToPath(new URL("../../agent/src/index.ts", import.meta.url));
/** The agent's dependencies (and tsx) resolve from the workspace root, not from here. */
const REPO_ROOT = fileURLToPath(new URL("../../../..", import.meta.url));
const TOKEN = "ui-connection-fixture";

/** How long to wait for the agent's listening line. */
const LISTEN_BOUND_MS = 30_000;
/** The hang-breaker sits well above the bound it guards: they are two timers. */
const SUITE_TIMEOUT_MS = 120_000;

type RunningAgent = { port: number; stop: () => Promise<void> };

let agent: RunningAgent | undefined;

function launchAgent(): Promise<RunningAgent> {
  const cwd = mkdtempSync(join(tmpdir(), "actor0-ui-agent-"));
  // Inherit the environment (tsx, PATH) but not a shell or a port somebody else
  // chose: this test wants the handshake, so the agent gets port 0 and no
  // launcher record to be tempted by.
  const env: Record<string, string | undefined> = {
    ...process.env,
    ACTOR0_AGENT_PORT: "0",
    ACTOR0_AGENT_TOKEN: TOKEN,
    ACTOR0_AGENT_CWD: cwd,
  };
  for (const key of ["ACTOR0_AGENT_PORT_FILE", "NL_PATH", "NL_PORT", "NL_TOKEN"]) delete env[key];

  const child = spawn(process.execPath, ["--import", "tsx", AGENT_ENTRY], {
    cwd: REPO_ROOT,
    env,
    stdio: ["ignore", "pipe", "pipe"],
  });

  let stdout = "";
  let stderr = "";
  child.stderr?.on("data", (chunk) => {
    stderr += String(chunk);
  });

  const stop = async (): Promise<void> => {
    if (child.exitCode === null && child.signalCode === null) child.kill();
    await new Promise<void>((done) => {
      if (child.exitCode !== null || child.signalCode !== null) {
        done();
        return;
      }
      const timer = setTimeout(done, 5_000);
      timer.unref();
      child.once("exit", () => {
        clearTimeout(timer);
        done();
      });
    });
    rmSync(cwd, { recursive: true, force: true });
  };

  return new Promise<RunningAgent>((resolve, reject) => {
    const timer = setTimeout(() => {
      void stop().then(() =>
        reject(new Error(`the agent never reported a port within ${LISTEN_BOUND_MS}ms\n${stderr.slice(-2_000)}`)),
      );
    }, LISTEN_BOUND_MS);

    child.stdout?.on("data", (chunk) => {
      stdout += String(chunk);
      // The one machine-readable line the server writes: `{"actor0":"listening","port":N}`.
      const found = /"port"\s*:\s*(\d+)/.exec(stdout);
      if (!found) return;
      clearTimeout(timer);
      resolve({ port: Number(found[1]), stop });
    });

    child.once("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.once("exit", (code) => {
      clearTimeout(timer);
      reject(new Error(`the agent exited (${code}) before it listened\n${stderr.slice(-2_000)}`));
    });
  });
}

before(async () => {
  agent = await launchAgent();
}, { timeout: SUITE_TIMEOUT_MS });

after(async () => {
  await agent?.stop();
}, { timeout: SUITE_TIMEOUT_MS });

it("the dev default is an uncommon port, so a fresh checkout cannot meet someone else's server", () => {
  assert.equal(DEV_DEFAULT_PORT, 4143);
  // 3000 is Rails/Next/Express/Nuxt; the rest are the usual scaffolds, plus the
  // UI's own vite port — the agent must not contend for the one the window uses.
  for (const crowded of [3000, 3001, 4000, 4200, 5000, 5173, 5174, 8000, 8080, 8081, 9000, 1337]) {
    assert.notEqual(DEV_DEFAULT_PORT, crowded, `the dev default must not be ${crowded}`);
  }
});

it("reaches a live agent on the port it reported, and makes a real call", { timeout: SUITE_TIMEOUT_MS }, async (t) => {
  assert.ok(agent, "the agent started");
  const record = { port: agent.port, token: TOKEN };
  t.mock.method(globalThis, "fetch", async () => Response.json(record));
  assert.deepEqual(await discoverAgentUrl(), { url: `ws://127.0.0.1:${agent.port}`, token: TOKEN });

  const states: string[] = [];
  const client = new AgentClient({ reconnectDelayMs: 0, onState: (state) => states.push(state) });
  await client.connect();
  try {
    assert.deepEqual(states, ["connecting", "open"], "the banner must leave Connecting and settle on open");
    const hello = await client.call("agent.hello");
    assert.match(hello.version, /^\d+\.\d+\.\d+$/);
    assert.equal(hello.bridge, "node", "a headless agent uses its own filesystem bridge");
    assert.equal(hello.platform, process.platform);
  } finally {
    client.close();
  }
});

it("connects on retry when a packaged launch publishes its record late", { timeout: 15_000 }, async (t) => {
  assert.ok(agent);
  const port = agent.port;
  let recordReady = false;
  t.mock.method(globalThis, "fetch", async () => new Response(null, { status: 404 }));
  Object.defineProperty(globalThis, "window", { configurable: true, value: {
    NL_MODE: "window",
    NL_OS: "Windows",
    NL_PATH: "fixture",
    Neutralino: { filesystem: { readFile: async () => {
      if (!recordReady) throw new Error("not ready");
      return JSON.stringify({ port, token: TOKEN });
    } } },
  } });
  t.after(() => Reflect.deleteProperty(globalThis, "window"));
  let resolve!: () => void;
  const ready = new Promise<void>((done) => { resolve = done; });
  const client = new AgentClient({ reconnectDelayMs: 10, onState: (state) => {
    if (state === "open") resolve();
  } });
  try {
    await assert.rejects(client.connect(), /Waiting for the local agent/);
    recordReady = true;
    await ready;
    const info = await client.call("agent.hello", { includeShell: false });
    assert.match(info.version, /^\d+\.\d+\.\d+$/);
    assert.equal(info.shell, undefined);
  } finally {
    client.close();
  }
});

it("refuses a socket the agent's token did not sign, and names the address it tried", { timeout: SUITE_TIMEOUT_MS }, async () => {
  assert.ok(agent, "the agent started");
  const client = new AgentClient({
    url: `ws://127.0.0.1:${agent.port}?token=not-the-launch-token`,
    reconnectDelayMs: 0,
  });
  await assert.rejects(client.connect(), { message: `could not reach the agent at 127.0.0.1:${agent.port}` });
  client.close();
});
