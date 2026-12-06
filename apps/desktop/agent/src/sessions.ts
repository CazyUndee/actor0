import type { ChatMessage } from "@actor0/harness";
import { closeSync, fsyncSync, mkdirSync, openSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { compactHistory, KEEP_RECENT, repairHistory } from "./history.js";
import { sessionsDir } from "./paths.js";

/**
 * Conversation persistence, in the CLI's own `StoredSession` format.
 *
 * A session is the harness's `ChatMessage[]` plus enough metadata to show a
 * resume banner — nothing else, and in particular no credential, which lives
 * only in the config file or the environment. Because the format matches the
 * CLI's, a conversation started in one host is resumable in the other; that
 * interoperation is the whole reason this file exists rather than reusing some
 * host-private store.
 *
 * History is compacted on save (payloads cleared, messages untouched) and
 * repaired on load, so the two ends of a file's life are symmetric and a file
 * that predates a schema change still opens.
 */

export const SESSION_VERSION = 1;

export type StoredSession = {
  version?: number;
  id: string;
  createdAt: string;
  updatedAt: string;
  model: string;
  messages: ChatMessage[];
  /** The working directory the conversation was had in, for grouping. */
  cwd?: string;
  /** A short natural-language title the model set on the first turn. */
  title?: string;
};

/** A session as the picker shows it, without the transcript. */
export type SessionSummary = {
  id: string;
  createdAt: string;
  updatedAt: string;
  model: string;
  messageCount: number;
  cwd?: string;
  title?: string;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const MESSAGE_ROLES = new Set(["system", "user", "assistant", "tool"]);

function isChatMessage(value: unknown): value is ChatMessage {
  // Role-gated like history.ts's isChatMessage: a hand-edited session can carry
  // any string, and an unknown role previously loaded silently only to fail at
  // the provider on every future turn of the resumed session.
  return isRecord(value) && typeof value.role === "string" && MESSAGE_ROLES.has(value.role) && typeof value.content === "string";
}

export function newSessionId(now = new Date()): string {
  // Sortable, filesystem-safe, readable: 2026-09-27T12-34-56-789Z
  //
  // A millisecond is not a session: `/clear` followed by a branch, or three
  // branches of one conversation, can land in the same millisecond (a CI runner
  // does). Two ids that are equal are one file, so the second session silently
  // *overwrote* the first — CI caught it as a branched conversation's source
  // wearing the branch's title, which is the signature of two writes to one
  // path. The counter keeps the format sortable while making the value unique
  // within this process; a collision across processes would need two hosts
  // starting a session in the same millisecond, and the rename below is atomic
  // either way.
  const base = now.toISOString().replace(/[:.]/g, "-");
  if (base === lastSessionIdBase) {
    sessionIdCounter += 1;
    return `${base}-${sessionIdCounter}`;
  }
  lastSessionIdBase = base;
  sessionIdCounter = 0;
  return base;
}

let lastSessionIdBase = "";
let sessionIdCounter = 0;

export function sessionFile(id: string): string {
  return join(sessionsDir(), `${id}.json`);
}

/**
 * Reject an id that is not a plain session name.
 *
 * Ids come from `newSessionId` normally, but `/session <id>` is typed by a
 * human, and `join` will happily resolve `../../whatever` into a path outside
 * the sessions directory. Nothing here writes through that path — a load is a
 * read — but a flag that silently reads elsewhere is the kind of thing that
 * becomes a write the next time someone extends this.
 */
function assertSessionId(id: string): void {
  if (!id || id === "." || id === ".." || /[\\/]/.test(id) || id.includes("..")) {
    throw new Error(`invalid session id: ${JSON.stringify(id)}`);
  }
}

export function saveSession(session: StoredSession): void {
  assertSessionId(session.id);
  mkdirSync(sessionsDir(), { recursive: true });
  const payload: StoredSession = {
    ...session,
    version: SESSION_VERSION,
    messages: compactHistory(session.messages, { keepRecent: KEEP_RECENT }),
  };
  const target = sessionFile(session.id);

  // Write to a sibling, then rename: rename is atomic on Windows and POSIX, so
  // a reader sees the old file or the new one and never half of each. A direct
  // write that filled the disk mid-way once destroyed a whole conversation and
  // reported nothing, because an unparseable file reads as "no such session".
  const staging = `${target}.${process.pid}.tmp`;
  try {
    const handle = openSync(staging, "w");
    try {
      writeFileSync(handle, `${JSON.stringify(payload, null, 2)}\n`, "utf8");
      fsyncSync(handle);
    } finally {
      closeSync(handle);
    }
    renameSync(staging, target);
    rememberSummary(payload);
  } catch (error) {
    try {
      rmSync(staging, { force: true });
    } catch {
      /* the write already failed; the temp file is the lesser problem */
    }
    throw error;
  }
}

/** Load one session, or undefined if it is missing or unreadable. */
export function loadSession(id: string): StoredSession | undefined {
  try {
    assertSessionId(id);
  } catch {
    return undefined;
  }
  let raw: string;
  try {
    raw = readFileSync(sessionFile(id), "utf8");
  } catch {
    return undefined;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return undefined;
  }
  if (!isRecord(parsed) || typeof parsed.id !== "string" || !Array.isArray(parsed.messages)) return undefined;
  return {
    version: typeof parsed.version === "number" ? parsed.version : 0,
    id: parsed.id,
    createdAt: typeof parsed.createdAt === "string" ? parsed.createdAt : "",
    updatedAt: typeof parsed.updatedAt === "string" ? parsed.updatedAt : "",
    model: typeof parsed.model === "string" ? parsed.model : "",
    ...(typeof parsed.cwd === "string" && parsed.cwd ? { cwd: parsed.cwd } : {}),
    ...(typeof parsed.title === "string" && parsed.title ? { title: parsed.title } : {}),
    messages: repairHistory(parsed.messages.filter(isChatMessage)),
  };
}

/** Every stored session, most recently updated first. */
export function listSessions(): StoredSession[] {
  let files: string[];
  try {
    files = readdirSync(sessionsDir());
  } catch {
    return [];
  }
  return files
    .filter((file) => file.endsWith(".json"))
    .map((file) => loadSession(file.slice(0, -".json".length)))
    .filter((session): session is StoredSession => session !== undefined)
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

/** Just the metadata, for the picker — the transcripts are not read for this. */
export function listSessionSummaries(): SessionSummary[] {
  return readSummaries().sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

/**
 * A small on-disk index so the picker does not parse every transcript.
 *
 * Listing used to read and JSON.parse every saved conversation just to show its
 * title: 329 sessions here is 3MB and ~100ms of synchronous work in the agent
 * process, repeated on every open. That is not just slow — it blocks the event
 * loop, so a turn streaming at the time froze with it. The index stores one
 * summary per file with the size and mtime it was derived from; a stat is the
 * whole refresh when nothing changed, and a file written by the CLI (or an
 * older build without an index) is reparsed and added.
 *
 * It is a cache, never the source of truth: a missing, corrupt or disagreeing
 * index only costs one re-read. Entries for deleted files are dropped.
 */
const INDEX_FILE = ".summary-index";
const INDEX_VERSION = 1;
// External writers (the CLI shares this directory) are noticed within a couple
// of seconds. The app's own saves patch the caches immediately, so the common
// path — finish a turn, open the picker — never waits for this.
const SUMMARY_TTL_MS = 2_000;

let memory: { at: number; dirMtimeMs: number; summaries: SessionSummary[]; entries: Record<string, IndexedSummary> } | undefined;

type IndexedSummary = { size: number; mtimeMs: number; summary: SessionSummary };
type SummaryIndex = { version: number; entries: Record<string, IndexedSummary> };

function summaryOf(session: StoredSession): SessionSummary {
  return {
    id: session.id,
    createdAt: session.createdAt,
    updatedAt: session.updatedAt,
    model: session.model,
    messageCount: session.messages.length,
    ...(session.cwd ? { cwd: session.cwd } : {}),
    ...(session.title ? { title: session.title } : {}),
  };
}

/** A cache row is trusted only if it still describes the file it names. */
function validSummary(id: string, value: unknown): value is IndexedSummary {
  if (!isRecord(value) || typeof value.size !== "number" || typeof value.mtimeMs !== "number") return false;
  const summary = value.summary;
  if (!isRecord(summary) || summary.id !== id) return false;
  return (
    typeof summary.createdAt === "string" &&
    typeof summary.updatedAt === "string" &&
    typeof summary.model === "string" &&
    typeof summary.messageCount === "number" &&
    (summary.cwd === undefined || typeof summary.cwd === "string") &&
    (summary.title === undefined || typeof summary.title === "string")
  );
}

function readIndex(): SummaryIndex {
  try {
    const parsed = JSON.parse(readFileSync(join(sessionsDir(), INDEX_FILE), "utf8")) as unknown;
    if (isRecord(parsed) && parsed.version === INDEX_VERSION && isRecord(parsed.entries)) {
      return { version: INDEX_VERSION, entries: parsed.entries as Record<string, IndexedSummary> };
    }
  } catch {
    /* first run, or a torn/corrupt index: rebuild it below */
  }
  return { version: INDEX_VERSION, entries: {} };
}

function writeIndex(entries: Record<string, IndexedSummary>): void {
  // The index is an optimisation; a read-only data directory must still list.
  const target = join(sessionsDir(), INDEX_FILE);
  const staging = `${target}.${process.pid}.tmp`;
  try {
    writeFileSync(staging, `${JSON.stringify({ version: INDEX_VERSION, entries }, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
    renameSync(staging, target);
  } catch {
    try {
      rmSync(staging, { force: true });
    } catch {
      /* nothing to clean up that matters */
    }
  }
}

function readSummaries(): SessionSummary[] {
  const dirMtimeMs = directoryMtime();
  if (memory && Date.now() - memory.at < SUMMARY_TTL_MS && memory.dirMtimeMs === dirMtimeMs) return memory.summaries;
  const built = scanSummaries();
  memory = { at: Date.now(), dirMtimeMs, summaries: built.summaries, entries: built.entries };
  return built.summaries;
}

/** One stat: the cheap signal that a session was added or removed. */
function directoryMtime(): number {
  try {
    return statSync(sessionsDir()).mtimeMs;
  } catch {
    return 0;
  }
}

function scanSummaries(): { summaries: SessionSummary[]; entries: Record<string, IndexedSummary> } {
  let files: string[];
  try {
    files = readdirSync(sessionsDir());
  } catch {
    return { summaries: [], entries: {} };
  }
  const previous = readIndex();
  const entries: Record<string, IndexedSummary> = {};
  let dirty = false;
  const summaries: SessionSummary[] = [];

  for (const file of files) {
    if (!file.endsWith(".json")) continue;
    const id = file.slice(0, -".json".length);
    let stat;
    try {
      stat = statSync(join(sessionsDir(), file));
    } catch {
      continue;
    }
    if (!stat.isFile()) continue;
    const cached = previous.entries[id];
    if (cached && validSummary(id, cached) && cached.size === stat.size && cached.mtimeMs === stat.mtimeMs) {
      entries[id] = cached;
      summaries.push(cached.summary);
      continue;
    }
    const session = loadSession(id);
    if (!session) continue;
    const summary = summaryOf(session);
    entries[id] = { size: stat.size, mtimeMs: stat.mtimeMs, summary };
    summaries.push(summary);
    dirty = true;
  }

  // Deletions are the other half of the cache: an entry whose file is gone
  // would otherwise linger forever, and the index would grow with every
  // conversation ever removed.
  if (Object.keys(previous.entries).length !== Object.keys(entries).length) dirty = true;
  if (dirty) writeIndex(entries);
  return { summaries, entries };
}

/** Keep the caches current with a session this process just wrote. */
function rememberSummary(session: StoredSession): void {
  const summary = summaryOf(session);
  let stat;
  try {
    stat = statSync(sessionFile(session.id));
  } catch {
    return;
  }
  const entry: IndexedSummary = { size: stat.size, mtimeMs: stat.mtimeMs, summary };
  if (memory) {
    const summaries = memory.summaries.filter((item) => item.id !== session.id);
    summaries.push(summary);
    summaries.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    memory = { at: Date.now(), dirMtimeMs: directoryMtime(), summaries, entries: { ...memory.entries, [session.id]: entry } };
  }
  const previous = readIndex();
  previous.entries[session.id] = entry;
  writeIndex(previous.entries);
}

/** Drop a session this process just deleted from both caches. */
function forgetSummary(id: string): void {
  if (memory) {
    const entries = { ...memory.entries };
    delete entries[id];
    memory = {
      at: Date.now(),
      dirMtimeMs: directoryMtime(),
      entries,
      summaries: memory.summaries.filter((summary) => summary.id !== id),
    };
  }
  const previous = readIndex();
  if (previous.entries[id]) {
    delete previous.entries[id];
    writeIndex(previous.entries);
  }
}

/** Delete a session file. Returns false when it did not exist. */
export function deleteSession(id: string): boolean {
  assertSessionId(id);
  try {
    rmSync(sessionFile(id), { force: false });
    forgetSummary(id);
    return true;
  } catch {
    return false;
  }
}

/** A short, human label for a session id. */
export function sessionLabel(id: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2})-(\d{2})-(\d{2})/.exec(id);
  if (!match) return id;
  const [, y, mo, d, h, mi] = match;
  return `${y}-${mo}-${d} ${h}:${mi}`;
}
