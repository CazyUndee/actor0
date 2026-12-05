import type { AgentCalls, AgentCallName, AgentNotification } from "./protocol";

/**
 * The UI's connection to the agent.
 *
 * One WebSocket, two channels: a call is a request with an id and a matching
 * reply, and a notification is a push that arrives whenever the agent has
 * something to say. Nothing polls — a turn streams its events as they happen,
 * which is the only way a token can appear on screen before the answer is done.
 *
 * The connection is *found*, not configured, and it is found in the one place
 * that works in all three environments the UI runs in:
 *
 *   - a launcher publishes the port, served in dev or read via native IPC
 *     in an installed app;
 *   - under `vite dev`, there is no shell, so the dev default is used and the
 *     agent is started by hand with the same port;
 *   - in a test, an explicit URL is passed in.
 *
 * Reconnection is deliberate rather than incidental: the agent survives a UI
 * reload (it is a separate process), so a window refresh must not orphan a turn
 * that is still streaming.
 */

export type ConnectionState = "connecting" | "open" | "closed";

export type AgentClientOptions = {
  /** An explicit URL skips discovery entirely (tests, and a host that knows). */
  url?: string;
  onNotification?: (notification: AgentNotification) => void;
  onState?: (state: ConnectionState) => void;
  /** How long to wait before reconnecting; 0 disables it. */
  reconnectDelayMs?: number;
};

type Pending = { resolve: (value: unknown) => void; reject: (error: Error) => void };


/**
 * The port the UI assumes when nothing told it one — `vite dev`, where there is
 * no shell to report the agent's port.
 *
 * Deliberately not 3000. That port is what Rails, Next, Express, Nuxt and every
 * `npm init` scaffold also want, so a UI that guesses it connects to an
 * unrelated dev server or to nothing, and the only thing the user sees is
 * "could not reach the agent at 127.0.0.1:3000" on a loop while a live agent
 * sits on an OS-assigned port. 0x41/0x43 is "AC", the first two letters of
 * actor0, which makes it greppable and unlikely to belong to anything else.
 */
export const DEV_DEFAULT_PORT = 4143;

type LauncherEndpoint = { port: number; token?: string };

function parseLauncherEndpoint(info: unknown): LauncherEndpoint | null {
  if (!info || typeof info !== "object" || !("port" in info)) return null;
  const { port } = info;
  if (typeof port !== "number" || !Number.isInteger(port) || port <= 0 || port > 65535) return null;
  const token = "token" in info && typeof info.token === "string" ? info.token : undefined;
  return { port, ...(token ? { token } : {}) };
}

/**
 * The launcher's record under the user's home directory.
 *
 * The POSIX launcher keeps runtime state outside the app: on macOS the app is
 * a signed bundle, often in /Applications, where writing a port file both
 * fails for a non-admin user and mutates the code signature. `$HOME/.actor0`
 * is writable everywhere and is derived the same way by the launcher and by
 * `os.getPath("home")` here. Windows keeps the record beside the executable
 * (see packaged-launcher.vbs) and is read from NL_PATH below.
 */
async function readHomeLauncherState(): Promise<LauncherEndpoint | null> {
  const api = typeof window !== "undefined" ? window.Neutralino : undefined;
  if (!api?.filesystem || !api.os?.getPath) return null;
  try {
    const home = await api.os.getPath("home");
    return parseLauncherEndpoint(JSON.parse(await api.filesystem.readFile(`${home}/.actor0/agent/port.json`)));
  } catch {
    return null;
  }
}

async function readServedEndpoint(signal: AbortSignal): Promise<LauncherEndpoint | null> {
  try {
    const res = await fetch("/agent-port.json", { cache: "no-store", signal });
    return res.ok ? parseLauncherEndpoint(await res.json()) : null;
  } catch {
    return null;
  }
}

async function readNativeEndpoint(): Promise<LauncherEndpoint | null> {
  const fromHome = window.NL_OS === "Windows" ? null : await readHomeLauncherState();
  if (fromHome) return fromHome;
  const filesystem = window.Neutralino?.filesystem;
  if (!filesystem || !window.NL_PATH) return null;
  try {
    return parseLauncherEndpoint(JSON.parse(await filesystem.readFile(`${window.NL_PATH}/agent/port.json`)));
  } catch {
    return null;
  }
}

// The native library queues IPC until its socket opens. Keep one read in flight
// so retries on a slow boot don't queue another pile of identical native calls.
let nativeRead: Promise<LauncherEndpoint | null> | undefined;

/** A served dev record or the OS-specific installed launcher's record. */
export async function readLauncherEndpoint(signal?: AbortSignal): Promise<LauncherEndpoint | null> {
  const deadline = AbortSignal.timeout(2_000);
  const attempt = signal ? AbortSignal.any([signal, deadline]) : deadline;
  if (attempt.aborted) return null;
  const served = readServedEndpoint(attempt);
  if (typeof window === "undefined" || !window.Neutralino?.filesystem) return served;

  const native = nativeRead ??= readNativeEndpoint().finally(() => { nativeRead = undefined; });
  return new Promise((resolve) => {
    let missing = 0;
    const finish = (endpoint: LauncherEndpoint | null) => {
      attempt.removeEventListener("abort", abort);
      resolve(endpoint);
    };
    const abort = () => finish(null);
    const accept = (endpoint: LauncherEndpoint | null) => {
      if (endpoint || ++missing === 2) finish(endpoint);
    };
    attempt.addEventListener("abort", abort, { once: true });
    void served.then(accept);
    void native.then(accept, () => accept(null));
  });
}

export async function discoverAgentUrl(signal?: AbortSignal): Promise<{ url: string; token?: string }> {
  signal?.throwIfAborted();
  const endpoint = await readLauncherEndpoint(signal);
  signal?.throwIfAborted();
  if (endpoint) {
    return { url: `ws://127.0.0.1:${endpoint.port}`, ...(endpoint.token ? { token: endpoint.token } : {}) };
  }
  if (typeof window !== "undefined" && window.NL_MODE === "window") {
    // A native app must use its launcher's record, not a guessed port that
    // could be another instance. The client retries discovery on its own.
    throw new Error("Waiting for the local agent's launcher record…");
  }
  const envPort = typeof import.meta !== "undefined" ? import.meta.env?.VITE_AGENT_PORT : undefined;
  return { url: `ws://127.0.0.1:${envPort ? Number(envPort) : DEV_DEFAULT_PORT}` };
}

export class AgentClient {
  private socket: WebSocket | undefined;
  private readonly pending = new Map<string, Pending>();
  private nextId = 1;
  private state: ConnectionState = "closed";
  private readonly lifetime = new AbortController();
  private reconnectTimer: ReturnType<typeof setTimeout> | undefined;
  private readonly options: AgentClientOptions;

  constructor(options: AgentClientOptions = {}) {
    this.options = options;
  }

  /** Open the connection, discovering the endpoint when none was given. */
  async connect(): Promise<void> {
    // Discovery runs on every *retry*, not only the first attempt: a desktop
    // relaunch can find a port file left by the previous agent (which died
    // with the previous window), so the endpoint the first attempt picked can
    // simply be dead. Re-discovering lets a later attempt pick up the agent
    // that the new launch spawned — pinning the first URL forever is what
    // kept the UI retrying a stale port while a live agent sat elsewhere.
    const signal = this.lifetime.signal;
    signal.throwIfAborted();
    this.setState("connecting");
    let endpoint: { url: string; token?: string };
    try {
      endpoint = this.options.url ? { url: this.options.url } : await discoverAgentUrl(signal);
      signal.throwIfAborted();
    } catch (error) {
      this.setState("closed");
      this.scheduleReconnect();
      throw error;
    }
    const url = endpoint.token ? `${endpoint.url}?token=${encodeURIComponent(endpoint.token)}` : endpoint.url;
    // Report only host and port: query parameters may contain the launch credential.
    let address = "the local WebSocket endpoint";
    try {
      address = new URL(url).host;
    } catch {
      /* even a malformed URL should not escape through the error message */
    }
    const failure = () => new Error(`could not reach the agent at ${address}`);
    await new Promise<void>((resolve, reject) => {
      let socket: WebSocket;
      try {
        socket = new WebSocket(url);
      } catch {
        this.setState("closed");
        this.scheduleReconnect();
        reject(failure());
        return;
      }
      this.socket = socket;
      const handshake = setTimeout(() => {
        reject(failure());
        socket.close();
      }, 5_000);
      socket.onopen = () => {
        clearTimeout(handshake);
        if (signal.aborted) return;
        this.setState("open");
        resolve();
      };
      socket.onerror = () => {
        // A socket error is followed by close, where the retry is scheduled.
        clearTimeout(handshake);
        reject(failure());
      };
      socket.onclose = () => {
        clearTimeout(handshake);
        reject(failure());
        this.failPending(new Error("the agent connection closed"));
        this.setState("closed");
        this.scheduleReconnect();
      };
      socket.onmessage = (event) => this.receive(String(event.data));
    });
  }

  private scheduleReconnect(): void {
    const delay = this.options.reconnectDelayMs ?? 500;
    if (delay <= 0 || this.lifetime.signal.aborted || this.reconnectTimer !== undefined) return;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = undefined;
      if (this.lifetime.signal.aborted || this.state !== "closed") return;
      void this.connect().catch(() => { /* connect and onclose own retries */ });
    }, delay);
  }

  private setState(state: ConnectionState): void {
    if (this.state === state) return;
    this.state = state;
    this.options.onState?.(state);
  }

  private failPending(error: Error): void {
    for (const { reject } of this.pending.values()) reject(error);
    this.pending.clear();
  }

  private receive(raw: string): void {
    let message: { id?: string; result?: unknown; error?: { message?: string }; event?: AgentNotification };
    try {
      message = JSON.parse(raw);
    } catch {
      return;
    }
    if (message.event) {
      this.options.onNotification?.(message.event);
      return;
    }
    if (typeof message.id !== "string") return;
    const entry = this.pending.get(message.id);
    if (!entry) return;
    this.pending.delete(message.id);
    if (message.error) entry.reject(new Error(message.error.message ?? "the agent refused the call"));
    else entry.resolve(message.result);
  }

  /** Make one call. Rejects when the socket is not open, rather than queueing. */
  call<K extends AgentCallName>(method: K, params?: Parameters<AgentCalls[K]>[0]): Promise<ReturnType<AgentCalls[K]>> {
    if (!this.socket || this.socket.readyState !== WebSocket.OPEN) {
      return Promise.reject(new Error("the agent is not connected"));
    }
    const id = `c${this.nextId++}`;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve: resolve as (value: unknown) => void, reject });
      this.socket!.send(JSON.stringify({ id, method, params }));
    });
  }

  close(): void {
    this.lifetime.abort();
    clearTimeout(this.reconnectTimer);
    this.socket?.close();
    this.socket = undefined;
    this.setState("closed");
  }
}
