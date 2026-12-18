import { strict as assert } from "node:assert";
import { test } from "node:test";
import { AgentClient, discoverAgentUrl, readLauncherEndpoint } from "./client";

test("the packaged launcher hands its own port and token to the client together", async (t) => {
  t.mock.method(globalThis, "fetch", async () => new Response(null, { status: 404 }));
  const record = { port: 49152, token: "launcher-issued-fixture" };
  const previous = Object.getOwnPropertyDescriptor(globalThis, "window");
  Object.defineProperty(globalThis, "window", { configurable: true, value: {
    NL_PATH: "app",
    Neutralino: { filesystem: { readFile: async (path: string) => {
      assert.equal(path, "app/agent/port.json");
      return JSON.stringify(record);
    } } },
  } });
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, "window", previous);
    else Reflect.deleteProperty(globalThis, "window");
  });
  const endpoint = await readLauncherEndpoint();
  assert.ok(endpoint);
  assert.deepEqual(await discoverAgentUrl(), { url: "ws://127.0.0.1:49152", token: record.token });
});

test("a macOS .app takes the launcher's record from $HOME, not from the signed bundle", async (t) => {
  t.mock.method(globalThis, "fetch", async () => new Response(null, { status: 404 }));
  const record = { port: 49154, token: "home-file-fixture" };
  const portFile = "/Users/fixture/.actor0/agent/port.json";
  const bundleFile = "/Applications/actor0.app/Contents/MacOS/agent/port.json";
  const reads: string[] = [];
  const previous = Object.getOwnPropertyDescriptor(globalThis, "window");
  Object.defineProperty(globalThis, "window", { configurable: true, value: {
    NL_PATH: "/Applications/actor0.app/Contents/MacOS",
    Neutralino: {
      os: { getPath: async (name: string) => {
        assert.equal(name, "home");
        return "/Users/fixture";
      } },
      filesystem: { readFile: async (path: string) => {
        reads.push(path);
        if (path === portFile) return JSON.stringify(record);
        // A stale record inside the bundle, which must lose to $HOME's.
        if (path === bundleFile) return JSON.stringify({ port: 49199, token: "bundle-fixture" });
        throw new Error("ENOENT");
      } },
    },
  } });
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, "window", previous);
    else Reflect.deleteProperty(globalThis, "window");
  });
  assert.deepEqual(await readLauncherEndpoint(), record);
  assert.deepEqual(reads, [portFile]);
});

test("a port-only dev launcher record does not acquire an unrelated token", async (t) => {
  t.mock.method(globalThis, "fetch", async () => Response.json({ port: 49153 }));
  assert.deepEqual(await readLauncherEndpoint(), { port: 49153 });
});

test("a served dev record is not gated by the native bridge", { timeout: 10_000 }, async (t) => {
  const record = { port: 49156 };
  let resolve!: (text: string) => void;
  const promise = new Promise<string>((done) => { resolve = done; });
  t.mock.method(globalThis, "fetch", async () => Response.json(record));
  Object.defineProperty(globalThis, "window", { configurable: true, value: {
    NL_OS: "Windows", NL_PATH: "fixture",
    Neutralino: { filesystem: { readFile: () => promise } },
  } });
  try {
    assert.deepEqual(await readLauncherEndpoint(), record);
  } finally {
    resolve("{}");
    Reflect.deleteProperty(globalThis, "window");
  }
});

test("a failed socket handshake reports the address, not the query credential", async () => {
  // Port 1 is blocked by the WHATWG WebSocket client, so this needs no server.
  const client = new AgentClient({ url: "ws://127.0.0.1:1?token=private-fixture", reconnectDelayMs: 0 });
  await assert.rejects(client.connect(), { message: "could not reach the agent at 127.0.0.1:1" });
});

/** A minimal WHATWG-shaped socket: enough to drive AgentClient without a server. */
class FakeSocket {
  static OPEN = 1;
  static CLOSED = 3;
  static all: FakeSocket[] = [];
  readyState = 0;
  sent: string[] = [];
  onopen: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onclose: (() => void) | null = null;
  onmessage: ((event: { data: string }) => void) | null = null;
  constructor(readonly url: string) {
    FakeSocket.all.push(this);
    queueMicrotask(() => {
      this.readyState = FakeSocket.OPEN;
      this.onopen?.();
    });
  }
  send(data: string): void {
    this.sent.push(data);
  }
  close(): void {
    this.readyState = FakeSocket.CLOSED;
    this.onclose?.();
  }
  raw(data: string): void {
    this.onmessage?.({ data });
  }
  reply(id: string, result: unknown): void {
    this.raw(JSON.stringify({ id, result }));
  }
}

function withFakeSocket(t: { after: (fn: () => void) => void }): void {
  const previous = Object.getOwnPropertyDescriptor(globalThis, "WebSocket");
  FakeSocket.all = [];
  Object.defineProperty(globalThis, "WebSocket", { configurable: true, writable: true, value: FakeSocket });
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, "WebSocket", previous);
    else Reflect.deleteProperty(globalThis, "WebSocket");
  });
}

test("a frame that is valid JSON but not a message does not throw or break the socket", async (t) => {
  withFakeSocket(t);
  const notifications: unknown[] = [];
  const client = new AgentClient({ url: "ws://fake", reconnectDelayMs: 0, callTimeoutMs: 500, onNotification: (n) => notifications.push(n) });
  await client.connect();
  try {
    const pending = client.call("agent.hello", { includeShell: false });
    const socket = FakeSocket.all[0]!;
    const { id } = JSON.parse(socket.sent[0]!) as { id: string };
    // `JSON.parse` succeeds for all of these; reading `.event` off null or a
    // number used to throw inside the socket handler.
    for (const bad of ["null", "42", "\"hello\"", "[]", "{not json"]) {
      assert.doesNotThrow(() => socket.raw(bad), `frame ${bad} must be ignored`);
    }
    socket.reply(id, { version: "1.2.3", platform: "win32", bridge: "node", cwd: "x" });
    assert.equal((await pending).version, "1.2.3", "the connection still delivers the real reply");
    assert.deepEqual(notifications, []);
  } finally {
    client.close();
  }
});

test("a call the agent never answers rejects instead of waiting forever", async (t) => {
  withFakeSocket(t);
  const client = new AgentClient({ url: "ws://fake", reconnectDelayMs: 0, callTimeoutMs: 30 });
  await client.connect();
  try {
    const pending = client.call("agent.hello", { includeShell: false });
    const socket = FakeSocket.all[0]!;
    const { id } = JSON.parse(socket.sent[0]!) as { id: string };
    await assert.rejects(pending, /the agent did not answer agent\.hello within 0s/);
    // A reply arriving after the watchdog must be ignored, not resolve a
    // promise whose caller has already moved on.
    assert.doesNotThrow(() => socket.reply(id, { version: "late" }));
    const next = client.call("agent.hello", { includeShell: false });
    const second = JSON.parse(socket.sent[1]!) as { id: string };
    socket.reply(second.id, { version: "2.0.0", platform: "win32", bridge: "node", cwd: "x" });
    assert.equal((await next).version, "2.0.0");
  } finally {
    client.close();
  }
});

test("closing the client rejects every in-flight call, not only the socket", async (t) => {
  withFakeSocket(t);
  const client = new AgentClient({ url: "ws://fake", reconnectDelayMs: 0, callTimeoutMs: 0 });
  await client.connect();
  const pending = client.call("agent.hello", { includeShell: false });
  client.close();
  await assert.rejects(pending, { message: "the agent connection closed" });
});
