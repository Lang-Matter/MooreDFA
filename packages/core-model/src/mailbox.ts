/**
 * Session- and tool-agnostic `mailbox_v1` Inbox / Outbox store shared by Turing
 * (`crates/omo-core/src/mailbox.rs`) and MooreFSM byte-for-byte.
 */
import {
  closeSync,
  existsSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeSync,
  type Stats,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { redactSecrets } from "./redact-secrets.ts";

export const MAILBOX_VERSION = "mailbox_v1";
export const MAILBOX_DIR_ENV = "LANGMATTER_MAILBOX_DIR";
export const DEFAULT_TTL_SEC = 86_400;
const MAX_ID_LEN = 80;
const MAX_POINTERS = 32;
const MAX_ENVELOPE_BYTES = 1_048_576;
const MAX_TOPIC_CHARS = 512;
const MAX_BODY_CHARS = 65_536;
const MAX_POINTER_CHARS = 512;

export type MailboxKind = "task" | "event" | "reply" | "handoff" | "alert";
export type MailboxStatus = "queued" | "claimed" | "acked" | "failed";

export const MAILBOX_KINDS: readonly MailboxKind[] = ["task", "event", "reply", "handoff", "alert"];
export const MAILBOX_STATUSES: readonly MailboxStatus[] = ["queued", "claimed", "acked", "failed"];

export interface MailboxParty {
  harness: string;
  actor: string;
  session_id?: string;
  workspace?: string;
}

export interface MailboxTarget {
  harness?: string;
  actor?: string;
  channel?: string;
  session_id?: string;
}

export interface MailboxEnvelope {
  version: string;
  id: string;
  created_at: string;
  from: MailboxParty;
  to: MailboxTarget;
  kind: MailboxKind;
  topic: string;
  reply_to?: string;
  body: string;
  pointers: string[];
  status: MailboxStatus;
  ttl_sec: number;
  failure_reason?: string;
}

export interface MailboxSendInput {
  id?: string;
  created_at?: string;
  from?: Partial<MailboxParty>;
  to?: MailboxTarget;
  kind?: MailboxKind | string;
  topic?: string;
  reply_to?: string;
  body?: string;
  pointers?: string[];
  ttl_sec?: number;
}

export interface MailboxFilter {
  harness?: string;
  actor?: string;
  channel?: string;
  session_id?: string;
  status?: MailboxStatus;
  include_wildcards?: boolean;
}

const WINDOWS_RESERVED_STEMS = new Set([
  "CON",
  "PRN",
  "AUX",
  "NUL",
  "COM1",
  "COM2",
  "COM3",
  "COM4",
  "COM5",
  "COM6",
  "COM7",
  "COM8",
  "COM9",
  "LPT1",
  "LPT2",
  "LPT3",
  "LPT4",
  "LPT5",
  "LPT6",
  "LPT7",
  "LPT8",
  "LPT9",
]);

let uniqueSeq = 0;
let atomicSeq = 0;

export function formatUtcIso(secs: number): string {
  return new Date(Math.floor(secs) * 1000).toISOString().replace(/\.\d{3}Z$/, "Z");
}

export function uniqueMailboxId(prefix = "msg"): string {
  const seq = uniqueSeq++;
  return `${prefix}_${Date.now().toString(16)}_${process.pid.toString(16)}_${seq.toString(16)}`;
}

export function isValidMessageId(id: string): boolean {
  if (typeof id !== "string" || id.length === 0 || id.length > MAX_ID_LEN) return false;
  if (id === "." || id === ".." || id.includes("..")) return false;
  if (id.startsWith(".")) return false;
  if (id.endsWith(".") || id.endsWith(" ")) return false;
  if (!/^[A-Za-z0-9._-]+$/.test(id)) return false;
  const stem = id.split(".")[0]!.toUpperCase();
  return !WINDOWS_RESERVED_STEMS.has(stem);
}

export function defaultMailboxDir(env: NodeJS.ProcessEnv = process.env): string {
  const raw = env[MAILBOX_DIR_ENV];
  if (raw && raw.trim()) return raw.trim();
  const home = env.USERPROFILE || env.HOME || homedir();
  if (home && home.trim()) return join(home.trim(), ".langmatter", "mailbox");
  return join(tmpdir(), "langmatter-mailbox");
}

export function atomicWriteFile(path: string, bytes: Uint8Array | string): void {
  const parent = dirname(path);
  mkdirSync(parent, { recursive: true });
  const name = path.split(/[\\/]/).pop() || "file";
  const seq = atomicSeq++;
  const tmp = join(parent, `.${name}.${process.pid}.${Date.now()}.${seq}.tmp`);
  const fd = openSync(tmp, "wx");
  try {
    writeSync(fd, typeof bytes === "string" ? Buffer.from(bytes, "utf8") : bytes);
    fsyncSync(fd);
  } catch (err) {
    closeSync(fd);
    try {
      rmSync(tmp, { force: true });
    } catch {}
    throw err;
  }
  closeSync(fd);
  const backoffs = [2, 4, 8, 16, 25, 25, 25, 25];
  let lastErr: unknown = null;
  for (let attempt = 0; attempt <= backoffs.length; attempt += 1) {
    try {
      renameSync(tmp, path);
      return;
    } catch (err) {
      lastErr = err;
      if (attempt < backoffs.length) {
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, backoffs[attempt]!);
      }
    }
  }
  try {
    rmSync(tmp, { force: true });
  } catch {}
  throw lastErr instanceof Error ? lastErr : new Error(String(lastErr));
}

export function serializeMailboxEnvelope(env: MailboxEnvelope): string {
  const from: Record<string, unknown> = { harness: env.from.harness, actor: env.from.actor };
  if (env.from.session_id !== undefined) from.session_id = env.from.session_id;
  if (env.from.workspace !== undefined) from.workspace = env.from.workspace;
  const to: Record<string, unknown> = {};
  if (env.to.harness !== undefined) to.harness = env.to.harness;
  if (env.to.actor !== undefined) to.actor = env.to.actor;
  if (env.to.channel !== undefined) to.channel = env.to.channel;
  if (env.to.session_id !== undefined) to.session_id = env.to.session_id;
  const ordered: Record<string, unknown> = {
    version: env.version,
    id: env.id,
    created_at: env.created_at,
    from,
    to,
    kind: env.kind,
    topic: env.topic,
  };
  if (env.reply_to !== undefined) ordered.reply_to = env.reply_to;
  ordered.body = env.body;
  ordered.pointers = env.pointers;
  ordered.status = env.status;
  ordered.ttl_sec = env.ttl_sec;
  if (env.failure_reason !== undefined) ordered.failure_reason = env.failure_reason;
  return JSON.stringify(ordered, null, 2);
}

function normalizeKind(raw: unknown): MailboxKind {
  const value = typeof raw === "string" ? raw.trim().toLowerCase() : "";
  return (MAILBOX_KINDS as readonly string[]).includes(value) ? (value as MailboxKind) : "task";
}

export function mailboxFilterMatches(env: MailboxEnvelope, filter: MailboxFilter): boolean {
  if (filter.status && env.status !== filter.status) return false;
  const allowWild = filter.include_wildcards === true;
  const fieldMatches = (want: string | undefined, actual: string | undefined): boolean => {
    const w = want?.trim();
    if (!w || w === "*") return true;
    const a = actual?.trim();
    if (!a || a === "*") return allowWild;
    return a.toLowerCase() === w.toLowerCase();
  };
  return (
    fieldMatches(filter.harness, env.to.harness) &&
    fieldMatches(filter.actor, env.to.actor) &&
    fieldMatches(filter.channel, env.to.channel) &&
    fieldMatches(filter.session_id, env.to.session_id)
  );
}

export function mailboxFilterAll(): MailboxFilter {
  return { include_wildcards: true };
}

export function mailboxFilterForHarness(harness: string): MailboxFilter {
  return { harness, include_wildcards: true };
}

export function createMailboxEnvelope(input: MailboxSendInput = {}): MailboxEnvelope {
  const nowSec = Math.floor(Date.now() / 1000);
  const from: MailboxParty = {
    harness: input.from?.harness ?? "",
    actor: input.from?.actor ?? "",
  };
  if (input.from?.session_id !== undefined) from.session_id = input.from.session_id;
  if (input.from?.workspace !== undefined) from.workspace = input.from.workspace;
  const to: MailboxTarget = {};
  if (input.to?.harness !== undefined) to.harness = input.to.harness;
  if (input.to?.actor !== undefined) to.actor = input.to.actor;
  if (input.to?.channel !== undefined) to.channel = input.to.channel;
  if (input.to?.session_id !== undefined) to.session_id = input.to.session_id;
  const env: MailboxEnvelope = {
    version: MAILBOX_VERSION,
    id: input.id?.trim() ? input.id : uniqueMailboxId("msg"),
    created_at: input.created_at?.trim() ? input.created_at : formatUtcIso(nowSec),
    from,
    to,
    kind: normalizeKind(input.kind),
    topic: input.topic ?? "",
    body: input.body ?? "",
    pointers: Array.isArray(input.pointers) ? input.pointers.slice() : [],
    status: "queued",
    ttl_sec: input.ttl_sec ?? DEFAULT_TTL_SEC,
  };
  if (input.reply_to !== undefined) env.reply_to = input.reply_to;
  return env;
}

function lstatIfExists(path: string): Stats | null {
  try {
    return lstatSync(path);
  } catch {
    return null;
  }
}

function isSafeRegularFile(path: string): boolean {
  const st = lstatIfExists(path);
  return Boolean(st && !st.isSymbolicLink() && st.isFile() && st.size <= MAX_ENVELOPE_BYTES);
}

function sanitizeOpt(value: string | undefined): string | undefined {
  if (typeof value !== "string") return undefined;
  const cleaned = redactSecrets(value.trim());
  return cleaned.length > 0 ? cleaned : undefined;
}

function workspaceBasename(value: string | undefined): string | undefined {
  const cleaned = sanitizeOpt(value);
  if (cleaned === undefined) return undefined;
  const parts = cleaned.split(/[\\/]+/).filter((part) => part.length > 0);
  const base = parts.length > 0 ? redactSecrets(parts[parts.length - 1]!) : cleaned;
  return base.length > 0 ? base : cleaned;
}

function sanitizeEnvelope(env: MailboxEnvelope): MailboxEnvelope {
  const id = env.id.trim() ? env.id : uniqueMailboxId("msg");
  if (!isValidMessageId(id)) {
    throw new Error(`invalid mailbox message id '${id}'`);
  }
  const from: MailboxParty = {
    harness: redactSecrets(env.from.harness.trim()) || "custom",
    actor: redactSecrets(env.from.actor.trim()) || "anonymous",
  };
  const fromSession = sanitizeOpt(env.from.session_id);
  if (fromSession !== undefined) from.session_id = fromSession;
  const fromWorkspace = workspaceBasename(env.from.workspace);
  if (fromWorkspace !== undefined) from.workspace = fromWorkspace;
  const to: MailboxTarget = {};
  for (const key of ["harness", "actor", "channel", "session_id"] as const) {
    const value = sanitizeOpt(env.to[key]);
    if (value !== undefined) to[key] = value;
  }
  const next: MailboxEnvelope = {
    version: MAILBOX_VERSION,
    id,
    created_at: env.created_at.trim() ? env.created_at : formatUtcIso(Math.floor(Date.now() / 1000)),
    from,
    to,
    kind: normalizeKind(env.kind),
    topic: redactSecrets(env.topic.trim()),
    body: redactSecrets(env.body.trim()),
    pointers: env.pointers
      .slice(0, MAX_POINTERS)
      .map((pointer) => redactSecrets(String(pointer).trim()))
      .filter((pointer) => pointer.length > 0),
    status: env.status,
    ttl_sec: Number.isInteger(env.ttl_sec) && env.ttl_sec > 0 ? env.ttl_sec : DEFAULT_TTL_SEC,
  };
  const replyTo = env.reply_to?.trim();
  if (replyTo && isValidMessageId(replyTo)) next.reply_to = replyTo;
  const failure = sanitizeOpt(env.failure_reason);
  if (failure !== undefined) next.failure_reason = failure;
  if (next.topic.length > MAX_TOPIC_CHARS) throw new Error(`mailbox topic exceeds ${MAX_TOPIC_CHARS} chars`);
  if (next.body.length > MAX_BODY_CHARS) throw new Error(`mailbox body exceeds ${MAX_BODY_CHARS} chars`);
  if (next.pointers.some((pointer) => pointer.length > MAX_POINTER_CHARS)) {
    throw new Error(`mailbox pointer exceeds ${MAX_POINTER_CHARS} chars`);
  }
  return next;
}

function parseStoredEnvelope(raw: string): MailboxEnvelope | null {
  try {
    const data = JSON.parse(raw) as Partial<MailboxEnvelope> | null;
    if (!data || typeof data !== "object") return null;
    if (typeof data.id !== "string" || !isValidMessageId(data.id)) return null;
    const fromRaw = (data.from ?? {}) as Partial<MailboxParty>;
    const toRaw = (data.to ?? {}) as Partial<MailboxTarget>;
    const env: MailboxEnvelope = {
      version: typeof data.version === "string" ? data.version : MAILBOX_VERSION,
      id: data.id,
      created_at: typeof data.created_at === "string" ? data.created_at : "",
      from: {
        harness: typeof fromRaw.harness === "string" ? fromRaw.harness : "custom",
        actor: typeof fromRaw.actor === "string" ? fromRaw.actor : "anonymous",
      },
      to: {},
      kind: normalizeKind(data.kind),
      topic: typeof data.topic === "string" ? data.topic : "",
      body: typeof data.body === "string" ? data.body : "",
      pointers: Array.isArray(data.pointers) ? data.pointers.filter((p): p is string => typeof p === "string") : [],
      status: (MAILBOX_STATUSES as readonly string[]).includes(String(data.status))
        ? (data.status as MailboxStatus)
        : "queued",
      ttl_sec: typeof data.ttl_sec === "number" ? data.ttl_sec : DEFAULT_TTL_SEC,
    };
    if (typeof fromRaw.session_id === "string") env.from.session_id = fromRaw.session_id;
    if (typeof fromRaw.workspace === "string") env.from.workspace = fromRaw.workspace;
    if (typeof toRaw.harness === "string") env.to.harness = toRaw.harness;
    if (typeof toRaw.actor === "string") env.to.actor = toRaw.actor;
    if (typeof toRaw.channel === "string") env.to.channel = toRaw.channel;
    if (typeof toRaw.session_id === "string") env.to.session_id = toRaw.session_id;
    if (typeof data.reply_to === "string") env.reply_to = data.reply_to;
    if (typeof data.failure_reason === "string") env.failure_reason = data.failure_reason;
    return env;
  } catch {
    return null;
  }
}

export class MailboxStore {
  private readonly root: string;

  constructor(root: string = defaultMailboxDir()) {
    this.root = root;
  }

  static open(root: string = defaultMailboxDir()): MailboxStore {
    return new MailboxStore(root);
  }

  rootDir(): string {
    return this.root;
  }

  inboxDir(): string {
    return join(this.root, "inbox");
  }

  outboxDir(): string {
    return join(this.root, "outbox");
  }

  archiveDir(): string {
    return join(this.root, "archive");
  }

  deadletterDir(): string {
    return join(this.root, "deadletter");
  }

  ensureDirs(): void {
    for (const dir of [this.root, this.inboxDir(), this.outboxDir(), this.archiveDir(), this.deadletterDir()]) {
      const existing = lstatIfExists(dir);
      if (existing) {
        if (existing.isSymbolicLink() || !existing.isDirectory()) {
          throw new Error(`mailbox directory ${dir} is a symlink, reparse point, or non-directory`);
        }
      } else {
        mkdirSync(dir, { recursive: true });
      }
    }
  }

  private writeEnvelope(path: string, env: MailboxEnvelope): void {
    const existing = lstatIfExists(path);
    if (existing?.isSymbolicLink()) {
      throw new Error(`refusing to write through symlink ${path}`);
    }
    atomicWriteFile(path, serializeMailboxEnvelope(env));
  }

  private readDirFiltered(dir: string, filter: MailboxFilter): MailboxEnvelope[] {
    const dirStat = lstatIfExists(dir);
    if (!dirStat || dirStat.isSymbolicLink() || !dirStat.isDirectory()) return [];
    const items: MailboxEnvelope[] = [];
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isFile() || !entry.name.endsWith(".json")) continue;
      const fullPath = join(dir, entry.name);
      if (!isSafeRegularFile(fullPath)) continue;
      let raw: string;
      try {
        raw = readFileSync(fullPath, "utf8");
      } catch {
        continue;
      }
      const env = parseStoredEnvelope(raw);
      const stem = entry.name.slice(0, -5);
      if (env && env.id === stem && mailboxFilterMatches(env, filter)) items.push(env);
    }
    items.sort((a, b) => {
      if (b.created_at !== a.created_at) return b.created_at < a.created_at ? -1 : 1;
      if (b.id !== a.id) return b.id < a.id ? -1 : 1;
      return 0;
    });
    return items;
  }

  send(env: MailboxEnvelope | MailboxSendInput): MailboxEnvelope {
    this.ensureDirs();
    const prepared = "status" in env && Array.isArray((env as MailboxEnvelope).pointers)
      ? (env as MailboxEnvelope)
      : createMailboxEnvelope(env as MailboxSendInput);
    const clean = sanitizeEnvelope(prepared);
    const name = `${clean.id}.json`;
    const outboxPath = join(this.outboxDir(), name);
    const inboxPath = join(this.inboxDir(), name);
    if (existsSync(outboxPath) || existsSync(inboxPath)) {
      throw new Error(`mailbox message id '${clean.id}' already exists`);
    }
    this.writeEnvelope(outboxPath, clean);
    try {
      this.writeEnvelope(inboxPath, clean);
    } catch (err) {
      try {
        rmSync(outboxPath, { force: true });
      } catch {}
      throw err;
    }
    return clean;
  }

  listInbox(filter: MailboxFilter = mailboxFilterAll()): MailboxEnvelope[] {
    return this.readDirFiltered(this.inboxDir(), filter);
  }

  listOutbox(filter: MailboxFilter = mailboxFilterAll()): MailboxEnvelope[] {
    return this.readDirFiltered(this.outboxDir(), filter);
  }

  listArchive(filter: MailboxFilter = mailboxFilterAll()): MailboxEnvelope[] {
    return this.readDirFiltered(this.archiveDir(), filter);
  }

  listDeadletter(filter: MailboxFilter = mailboxFilterAll()): MailboxEnvelope[] {
    return this.readDirFiltered(this.deadletterDir(), filter);
  }

  unreadCount(filter: MailboxFilter = mailboxFilterAll()): number {
    return this.listInbox(filter).filter((m) => m.status === "queued" || m.status === "claimed").length;
  }

  private loadInboxById(id: string): { path: string; env: MailboxEnvelope } {
    if (!isValidMessageId(id)) throw new Error(`invalid mailbox message id '${id}'`);
    const path = join(this.inboxDir(), `${id}.json`);
    const st = lstatIfExists(path);
    if (!st) throw new Error(`message '${id}' not found in inbox`);
    if (st.isSymbolicLink() || !st.isFile() || st.size > MAX_ENVELOPE_BYTES) {
      throw new Error(`message '${id}' rejected (symlink, non-file, or oversized)`);
    }
    let raw: string;
    try {
      raw = readFileSync(path, "utf8");
    } catch (err) {
      throw new Error(`message '${id}' not found in inbox: ${err instanceof Error ? err.message : String(err)}`);
    }
    const env = parseStoredEnvelope(raw);
    if (!env) throw new Error(`corrupt message '${id}'`);
    if (env.id !== id) {
      throw new Error(`mailbox envelope id '${env.id}' does not match filename '${id}'`);
    }
    return { path, env };
  }

  private syncOutboxStatus(id: string, status: MailboxStatus, failureReason?: string): void {
    const outPath = join(this.outboxDir(), `${id}.json`);
    if (!isSafeRegularFile(outPath)) return;
    try {
      const outEnv = parseStoredEnvelope(readFileSync(outPath, "utf8"));
      if (!outEnv || outEnv.id !== id) return;
      outEnv.status = status;
      if (failureReason !== undefined) outEnv.failure_reason = redactSecrets(failureReason);
      this.writeEnvelope(outPath, outEnv);
    } catch {}
  }

  claim(id: string): MailboxEnvelope {
    this.ensureDirs();
    if (!isValidMessageId(id)) throw new Error(`invalid mailbox message id '${id}'`);
    const lockPath = join(this.inboxDir(), `.${id}.claim.lock`);
    let lockFd: number;
    try {
      lockFd = openSync(lockPath, "wx");
    } catch {
      throw new Error(`message '${id}' is currently locked by another claimer`);
    }
    try {
      closeSync(lockFd);
      const { path, env } = this.loadInboxById(id);
      if (env.status !== "queued") {
        throw new Error(`message '${id}' is already ${env.status} and cannot be claimed`);
      }
      env.status = "claimed";
      this.writeEnvelope(path, env);
      this.syncOutboxStatus(id, "claimed");
      return env;
    } finally {
      try {
        rmSync(lockPath, { force: true });
      } catch {}
    }
  }

  ack(id: string): MailboxEnvelope {
    this.ensureDirs();
    const { path, env } = this.loadInboxById(id);
    env.status = "acked";
    this.writeEnvelope(join(this.archiveDir(), `${id}.json`), env);
    try {
      rmSync(path);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "ENOENT") {
        throw new Error(`remove inbox file ${path}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    this.syncOutboxStatus(id, "acked");
    return env;
  }

  fail(id: string, reason: string): MailboxEnvelope {
    this.ensureDirs();
    const { path, env } = this.loadInboxById(id);
    const cleaned = redactSecrets((reason ?? "").trim());
    env.status = "failed";
    if (cleaned) env.failure_reason = cleaned;
    else delete env.failure_reason;
    this.writeEnvelope(join(this.deadletterDir(), `${id}.json`), env);
    try {
      rmSync(path);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "ENOENT") {
        throw new Error(`remove inbox file ${path}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    this.syncOutboxStatus(id, "failed", env.failure_reason);
    return env;
  }
}
