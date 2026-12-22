import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { withFileLock } from "./file-lock.ts";
import {
  SecurityError,
  assertContainedPath,
  hasUnsafeWindowsSyntax,
  isUnsafeObjectKey,
  isValidIsoTimestamp,
  isValidSessionId,
  resolveExistingOrAncestor,
  safeJsonParse,
  stripExtendedLengthPrefix,
} from "./security.ts";
import type {
  BacklogReplyTarget,
  HarnessKind,
  MetaThread,
  ThreadCreateInput,
  ThreadFilter,
  ThreadMember,
  ThreadReconcileResult,
  ThreadUpdateInput,
} from "./types.ts";

export const HARNESS_KIND_VALUES: readonly HarnessKind[] = ["Google", "Anthropic", "Codex", "OpenCode", "Moore"];

export const THREAD_SCHEMA_VERSION = 1;
export const MAX_THREADS = 200;
export const MAX_THREAD_MEMBERS = 200;
export const MAX_THREAD_TITLE_CHARS = 240;
export const MAX_THREAD_ALIAS_CHARS = 120;
export const MAX_LINKED_PROJECTS = 50;
export const MAX_LINKED_PROJECT_CHARS = 240;
export const MAX_THREAD_FILE_BYTES = 4 * 1024 * 1024;

const CONTROL_CHAR_REGEX = /[\x00-\x1f\x7f]/;
const CONTROL_CHAR_STRIP_REGEX = /[\x00-\x1f\x7f]/g;
const THREAD_ID_REGEX =
  /^thread_(?:[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}|[A-Za-z0-9][A-Za-z0-9._-]{0,63})$/;
const RENAME_RETRY_CODES = new Set(["EPERM", "EBUSY", "EACCES"]);
const RENAME_RETRY_DELAYS_MS = [15, 30, 60, 90, 120];

/**
 * Context/transcript-shaped fields that must never appear on a Thread or its
 * members. The store drops/rejects any record carrying these fields so a
 * Thread can never become a hidden chat or model-context object.
 */
export const THREAD_FORBIDDEN_FIELDS: readonly string[] = [
  "messages",
  "turns",
  "context",
  "model",
  "models",
  "prompt",
  "prompts",
  "tokens",
  "tokenBudget",
  "memory",
  "compaction",
  "transcript",
  "transcriptPath",
  "transcriptUri",
  "history",
  "conversation",
  "conversations",
  "systemPrompt",
  "promptState",
  "attachments",
];

const FORBIDDEN_FIELD_SET = new Set(THREAD_FORBIDDEN_FIELDS.map((field) => field.toLowerCase()));

const THREAD_ALLOWED_FIELDS = new Set([
  "id",
  "title",
  "name",
  "linkedProjects",
  "harnessKind",
  "createdAt",
  "updatedAt",
  "order",
  "archived",
  "members",
]);
const MEMBER_ALLOWED_FIELDS = new Set([
  "sessionId",
  "addedAt",
  "order",
  "alias",
  "harnessKind",
  "depth",
  "isOrchestrator",
]);

interface PersistedThreadsFile {
  readonly schemaVersion: number;
  readonly updatedAt: string;
  readonly threads: MetaThread[];
}

export function isValidThreadId(id: unknown): id is string {
  return typeof id === "string" && THREAD_ID_REGEX.test(id);
}

export function normalizeThreadTitle(raw: unknown): string {
  if (typeof raw !== "string") {
    throw new Error("Thread title is required");
  }
  const cleaned = raw.replace(CONTROL_CHAR_STRIP_REGEX, "").trim().slice(0, MAX_THREAD_TITLE_CHARS);
  if (!cleaned) {
    throw new Error("Thread title is required");
  }
  return cleaned;
}

export function normalizeThreadAlias(raw: unknown): string | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw !== "string") {
    throw new Error("Invalid thread member alias: expected string");
  }
  const cleaned = raw.replace(CONTROL_CHAR_STRIP_REGEX, "").trim().slice(0, MAX_THREAD_ALIAS_CHARS);
  return cleaned.length > 0 ? cleaned : undefined;
}

/** Normalize a HarnessKind (`Google | Anthropic | Codex | OpenCode | Moore`), accepting lowercase input. */
export function normalizeHarnessKind(raw: unknown): HarnessKind | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw !== "string") {
    throw new Error("harnessKind must be a string");
  }
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  const exact = HARNESS_KIND_VALUES.find((kind) => kind === trimmed);
  if (exact) return exact;
  const insensitive = HARNESS_KIND_VALUES.find((kind) => kind.toLowerCase() === trimmed.toLowerCase());
  if (insensitive) return insensitive;
  throw new Error(
    `Invalid harnessKind: ${trimmed.slice(0, 48)} (expected Google|Anthropic|Codex|OpenCode|Moore)`,
  );
}

/** Normalize and validate relative `linked_projects` entries (deduped case-insensitively). */
export function normalizeLinkedProjects(raw: unknown): string[] {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) {
    throw new Error("linkedProjects must be an array of relative project paths");
  }
  if (raw.length > MAX_LINKED_PROJECTS) {
    throw new Error(`linkedProjects exceeds max ${MAX_LINKED_PROJECTS} entries`);
  }
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (typeof item !== "string") {
      throw new Error("linkedProjects entries must be strings");
    }
    if (CONTROL_CHAR_REGEX.test(item)) {
      throw new SecurityError("INVALID_PROJECT_PATH", "linkedProjects entry contains control characters");
    }
    const cleaned = item.trim();
    if (!cleaned) continue;
    if (cleaned.length > MAX_LINKED_PROJECT_CHARS) {
      throw new Error(`linkedProjects entry exceeds ${MAX_LINKED_PROJECT_CHARS} characters`);
    }
    if (cleaned.startsWith("/") || cleaned.startsWith("\\")) {
      throw new SecurityError("UNSAFE_PROJECT_PATH", "linkedProjects must be relative paths without leading slashes");
    }
    if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(cleaned)) {
      throw new SecurityError("UNSAFE_PROJECT_PATH", "linkedProjects cannot contain URL schemes or drive letters");
    }
    const segments = cleaned.split(/[\\/]+/);
    if (segments.some((segment) => segment === "..")) {
      throw new SecurityError("UNSAFE_PROJECT_PATH", "linkedProjects cannot contain parent traversal segments");
    }
    const key = cleaned.replace(/\\/g, "/").toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(cleaned);
  }
  return out;
}

export function normalizeReplyTarget(raw: unknown): BacklogReplyTarget | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw === "string") {
    if (CONTROL_CHAR_REGEX.test(raw)) {
      throw new SecurityError("INVALID_REPLY_TARGET", "replyTarget contains control characters");
    }
    const cleaned = raw.trim().slice(0, MAX_THREAD_TITLE_CHARS);
    return cleaned.length > 0 ? cleaned : undefined;
  }
  if (typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error("replyTarget must be a string or object");
  }
  const record = raw as Record<string, unknown>;
  for (const key of Object.keys(record)) {
    if (isUnsafeObjectKey(key)) {
      throw new SecurityError("UNSAFE_OBJECT_KEY", `Rejected unsafe replyTarget key: ${key}`);
    }
  }
  const out: { threadId?: string; sessionId?: string; agentId?: string; label?: string } = {};
  for (const key of ["threadId", "sessionId", "agentId", "label"] as const) {
    const value = record[key];
    if (value === undefined || value === null) continue;
    if (typeof value !== "string") {
      throw new Error(`replyTarget.${key} must be a string`);
    }
    if (CONTROL_CHAR_REGEX.test(value)) {
      throw new SecurityError("INVALID_REPLY_TARGET", `replyTarget.${key} contains control characters`);
    }
    const cleaned = value.trim().slice(0, MAX_THREAD_TITLE_CHARS);
    if (cleaned) out[key] = cleaned;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

function validateSessionIdField(raw: unknown, label: string): string {
  if (typeof raw !== "string" || CONTROL_CHAR_REGEX.test(raw) || !isValidSessionId(raw.trim())) {
    throw new Error(`${label} must be a valid session ID (UUID or OpenCode ses_...)`);
  }
  return raw.trim();
}

function hasForbiddenField(obj: Record<string, unknown>, allowed: ReadonlySet<string>): boolean {
  for (const key of Object.keys(obj)) {
    if (isUnsafeObjectKey(key)) return true;
    if (FORBIDDEN_FIELD_SET.has(key.toLowerCase())) return true;
    if (!allowed.has(key)) return true;
  }
  return false;
}

function parsePersistedMember(raw: unknown, fallbackOrder: number, fallbackAddedAt: string): ThreadMember | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  if (hasForbiddenField(obj, MEMBER_ALLOWED_FIELDS)) return null;
  let sessionId: string;
  try {
    sessionId = validateSessionIdField(obj.sessionId, "sessionId");
  } catch {
    return null;
  }
  if (obj.depth !== undefined && obj.depth !== 0) return null;
  if (obj.isOrchestrator !== undefined && obj.isOrchestrator !== true) return null;
  const addedAt = isValidIsoTimestamp(obj.addedAt) ? obj.addedAt : fallbackAddedAt;
  const order = typeof obj.order === "number" && Number.isFinite(obj.order) ? obj.order : fallbackOrder;
  let alias: string | undefined;
  if (obj.alias !== undefined && obj.alias !== null) {
    try {
      alias = normalizeThreadAlias(obj.alias);
    } catch {
      alias = undefined;
    }
  }
  let harnessKind: HarnessKind | undefined;
  if (obj.harnessKind !== undefined && obj.harnessKind !== null) {
    try {
      harnessKind = normalizeHarnessKind(obj.harnessKind);
    } catch {
      harnessKind = undefined;
    }
  }
  return {
    sessionId,
    addedAt,
    order,
    ...(alias !== undefined ? { alias } : {}),
    ...(harnessKind !== undefined ? { harnessKind } : {}),
    depth: 0,
    isOrchestrator: true,
  };
}

function normalizeMembers(rawMembers: unknown, fallbackAddedAt: string): ThreadMember[] | null {
  if (!Array.isArray(rawMembers)) return null;
  const seen = new Set<string>();
  const out: ThreadMember[] = [];
  for (let i = 0; i < rawMembers.length; i++) {
    const member = parsePersistedMember(rawMembers[i], i, fallbackAddedAt);
    if (!member) continue;
    const key = member.sessionId.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(member);
    if (out.length >= MAX_THREAD_MEMBERS) break;
  }
  out.sort((a, b) => a.order - b.order || a.addedAt.localeCompare(b.addedAt));
  return out.map((member, idx) => ({ ...member, order: idx }));
}

export interface ParsedThreadRecord {
  readonly thread: MetaThread | null;
  readonly error?: string;
}

/** Strictly validate one persisted Thread record; rejects context/forbidden fields. */
export function parsePersistedThread(raw: unknown, fallbackOrder = 0): ParsedThreadRecord {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { thread: null, error: "must be a JSON object" };
  }
  const obj = raw as Record<string, unknown>;
  if (hasForbiddenField(obj, THREAD_ALLOWED_FIELDS)) {
    return { thread: null, error: "contains forbidden or unknown fields (Threads have no context/message fields)" };
  }
  if (typeof obj.id !== "string" || !isValidThreadId(obj.id.trim())) {
    return { thread: null, error: "invalid Thread id (expected thread_<uuid>)" };
  }
  const id = obj.id.trim();
  if (!isValidIsoTimestamp(obj.createdAt)) {
    return { thread: null, error: "invalid createdAt timestamp" };
  }
  const createdAt = obj.createdAt;
  let updatedAt = createdAt;
  if (obj.updatedAt !== undefined) {
    if (!isValidIsoTimestamp(obj.updatedAt)) {
      return { thread: null, error: "invalid updatedAt timestamp" };
    }
    updatedAt = obj.updatedAt;
  }
  let title: string;
  try {
    title = normalizeThreadTitle(obj.title ?? obj.name);
  } catch {
    return { thread: null, error: "invalid or empty title" };
  }
  let linkedProjects: string[];
  try {
    linkedProjects = normalizeLinkedProjects(obj.linkedProjects);
  } catch (error) {
    return { thread: null, error: error instanceof Error ? error.message : "invalid linkedProjects" };
  }
  let harnessKind: HarnessKind | undefined;
  if (obj.harnessKind !== undefined && obj.harnessKind !== null) {
    try {
      harnessKind = normalizeHarnessKind(obj.harnessKind);
    } catch {
      return { thread: null, error: "invalid harnessKind" };
    }
  }
  let archived = false;
  if (obj.archived !== undefined) {
    if (typeof obj.archived !== "boolean") {
      return { thread: null, error: "archived must be a boolean" };
    }
    archived = obj.archived;
  }
  const order = typeof obj.order === "number" && Number.isFinite(obj.order) ? obj.order : fallbackOrder;
  const members = normalizeMembers(obj.members, createdAt);
  if (members === null) {
    return { thread: null, error: "members must be an array" };
  }
  return {
    thread: {
      id,
      title,
      name: title,
      linkedProjects,
      ...(harnessKind !== undefined ? { harnessKind } : {}),
      createdAt,
      updatedAt,
      order,
      archived,
      members,
    },
  };
}

function sleepSync(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function validateAndEnsureDataDir(rawDataDir: string, allowedBaseRoots?: readonly string[]): string {
  if (typeof rawDataDir !== "string" || rawDataDir.trim().length === 0) {
    throw new SecurityError("INVALID_DATA_DIR", "dataDir must be a non-empty string");
  }
  if (CONTROL_CHAR_REGEX.test(rawDataDir)) {
    throw new SecurityError("INVALID_DATA_DIR", "dataDir contains control characters");
  }
  const syntaxIssue = hasUnsafeWindowsSyntax(rawDataDir);
  if (syntaxIssue !== null) {
    throw new SecurityError("UNSAFE_DATA_DIR", syntaxIssue);
  }
  const resolved = path.resolve(stripExtendedLengthPrefix(rawDataDir));
  const canonicalAncestor = resolveExistingOrAncestor(resolved);
  if (allowedBaseRoots && allowedBaseRoots.length > 0) {
    assertContainedPath(canonicalAncestor, allowedBaseRoots);
  }
  fs.mkdirSync(canonicalAncestor, { recursive: true });
  return assertContainedPath(
    canonicalAncestor,
    allowedBaseRoots && allowedBaseRoots.length > 0 ? allowedBaseRoots : [canonicalAncestor],
  );
}

function cloneMember(member: ThreadMember): ThreadMember {
  return { ...member };
}

function cloneThread(thread: MetaThread): MetaThread {
  return {
    ...thread,
    linkedProjects: [...thread.linkedProjects],
    members: thread.members.map(cloneMember),
  };
}

export class ThreadStore {
  public readonly dataDir: string;
  public readonly filePath: string;
  private readonly lockPath: string;
  private writeQueue: Promise<unknown> = Promise.resolve();

  public constructor(dataDir: string, allowedBaseRoots?: readonly string[]) {
    this.dataDir = validateAndEnsureDataDir(dataDir, allowedBaseRoots);
    this.filePath = assertContainedPath(path.join(this.dataDir, "threads.json"), [this.dataDir]);
    this.lockPath = assertContainedPath(path.join(this.dataDir, ".threads.json.lock"), [this.dataDir]);
  }

  private enqueue<T>(op: () => T | Promise<T>): Promise<T> {
    const run = (): Promise<T> => withFileLock(this.lockPath, op);
    const next = this.writeQueue.then(run, run);
    this.writeQueue = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  private readThreadsSync(): MetaThread[] {
    const canonical = assertContainedPath(this.filePath, [this.dataDir]);
    let fd: number | undefined;
    try {
      fd = fs.openSync(canonical, "r");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        return [];
      }
      throw error;
    }
    let raw: string;
    try {
      const stat = fs.fstatSync(fd);
      if (!stat.isFile()) {
        throw new Error("threads.json is not a regular file");
      }
      if (stat.size > MAX_THREAD_FILE_BYTES) {
        throw new Error(`threads.json exceeds max allowed size (${stat.size} > ${MAX_THREAD_FILE_BYTES} bytes)`);
      }
      const buf = Buffer.alloc(stat.size);
      let readTotal = 0;
      while (readTotal < stat.size) {
        const n = fs.readSync(fd, buf, readTotal, stat.size - readTotal, readTotal);
        if (n === 0) break;
        readTotal += n;
      }
      raw = (readTotal === buf.length ? buf : buf.subarray(0, readTotal)).toString("utf8").replace(/^\uFEFF/, "");
    } finally {
      fs.closeSync(fd);
    }

    if (raw.trim().length === 0) return [];
    const parsed = safeJsonParse<unknown>(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error("threads.json root must be a JSON object");
    }
    const doc = parsed as Partial<PersistedThreadsFile> & { schemaVersion?: unknown };
    if (doc.schemaVersion !== undefined) {
      if (
        typeof doc.schemaVersion !== "number" ||
        !Number.isInteger(doc.schemaVersion) ||
        doc.schemaVersion < 1 ||
        doc.schemaVersion > THREAD_SCHEMA_VERSION
      ) {
        throw new Error(
          `Unsupported threads.json schemaVersion ${JSON.stringify(doc.schemaVersion)} (expected integer 1..${THREAD_SCHEMA_VERSION}).`,
        );
      }
    }
    if (!Array.isArray(doc.threads)) {
      throw new Error("threads.json is missing a threads array");
    }
    const threads: MetaThread[] = [];
    const seenIds = new Set<string>();
    for (let i = 0; i < doc.threads.length; i++) {
      const { thread } = parsePersistedThread(doc.threads[i], i);
      if (!thread) continue;
      const key = thread.id.toLowerCase();
      if (seenIds.has(key)) continue;
      seenIds.add(key);
      threads.push(thread);
    }
    threads.sort((a, b) => a.order - b.order || a.createdAt.localeCompare(b.createdAt));
    return threads.map((thread, idx) => ({ ...thread, order: idx }));
  }

  private writeThreadsAtomicSync(threads: readonly MetaThread[]): void {
    const sorted = [...threads].sort((a, b) => a.order - b.order || a.createdAt.localeCompare(b.createdAt));
    const normalized = sorted.map((thread, idx) => ({
      id: thread.id,
      title: thread.title,
      name: thread.title,
      linkedProjects: [...thread.linkedProjects],
      ...(thread.harnessKind !== undefined ? { harnessKind: thread.harnessKind } : {}),
      createdAt: thread.createdAt,
      updatedAt: thread.updatedAt,
      order: idx,
      archived: thread.archived,
      members: thread.members
        .slice()
        .sort((a, b) => a.order - b.order || a.addedAt.localeCompare(b.addedAt))
        .map((member, memberIdx) => ({
          sessionId: member.sessionId,
          addedAt: member.addedAt,
          order: memberIdx,
          ...(member.alias !== undefined ? { alias: member.alias } : {}),
          ...(member.harnessKind !== undefined ? { harnessKind: member.harnessKind } : {}),
          depth: 0 as const,
          isOrchestrator: true as const,
        })),
    }));
    const payload: PersistedThreadsFile = {
      schemaVersion: THREAD_SCHEMA_VERSION,
      updatedAt: new Date().toISOString(),
      threads: normalized,
    };
    const jsonBuf = Buffer.from(`${JSON.stringify(payload, null, 2)}\n`, "utf8");
    if (jsonBuf.length > MAX_THREAD_FILE_BYTES) {
      throw new Error(
        `Serialized threads.json exceeds max allowed size (${jsonBuf.length} > ${MAX_THREAD_FILE_BYTES} bytes)`,
      );
    }
    const tmpName = `.tmp-threads-${process.pid}-${Date.now()}-${randomUUID().slice(0, 8)}.json`;
    const tmpPath = assertContainedPath(path.join(this.dataDir, tmpName), [this.dataDir]);
    const targetPath = assertContainedPath(this.filePath, [this.dataDir]);

    let fd: number | undefined;
    try {
      fd = fs.openSync(tmpPath, "wx", 0o600);
      let written = 0;
      while (written < jsonBuf.length) {
        written += fs.writeSync(fd, jsonBuf, written, jsonBuf.length - written);
      }
      fs.fsyncSync(fd);
      fs.closeSync(fd);
      fd = undefined;
      let lastError: unknown;
      for (let attempt = 0; attempt <= RENAME_RETRY_DELAYS_MS.length; attempt++) {
        try {
          fs.renameSync(tmpPath, targetPath);
          lastError = undefined;
          break;
        } catch (error) {
          lastError = error;
          const code = (error as NodeJS.ErrnoException).code ?? "";
          if (!RENAME_RETRY_CODES.has(code) || attempt === RENAME_RETRY_DELAYS_MS.length) {
            throw error;
          }
          sleepSync(RENAME_RETRY_DELAYS_MS[attempt]!);
        }
      }
      if (lastError !== undefined) throw lastError;
    } catch (error) {
      if (fd !== undefined) {
        try {
          fs.closeSync(fd);
        } catch {}
      }
      try {
        if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
      } catch {}
      throw error;
    }
  }

  public async list(filter?: ThreadFilter): Promise<MetaThread[]> {
    return this.enqueue(() => {
      const threads = this.readThreadsSync();
      const f = filter ?? {};
      const queryLower = f.query?.trim().toLowerCase();
      const sessionLower = f.sessionId?.trim().toLowerCase();
      const projectLower = f.project?.trim().replace(/\\/g, "/").toLowerCase();
      return threads
        .filter((thread) => {
          if (f.archived !== undefined && thread.archived !== f.archived) return false;
          if (f.archived === undefined && !f.includeArchived && thread.archived) return false;
          if (f.harnessKind && thread.harnessKind !== normalizeHarnessKind(f.harnessKind)) return false;
          if (sessionLower) {
            if (!thread.members.some((member) => member.sessionId.toLowerCase() === sessionLower)) return false;
          }
          if (projectLower) {
            const hasProject = thread.linkedProjects.some(
              (project) => project.replace(/\\/g, "/").toLowerCase() === projectLower,
            );
            if (!hasProject) return false;
          }
          if (queryLower) {
            const hay = `${thread.title}\n${thread.name}\n${thread.id}\n${thread.linkedProjects.join(" ")}\n${thread.members
              .map((member) => `${member.sessionId} ${member.alias ?? ""}`)
              .join("\n")}`.toLowerCase();
            if (!hay.includes(queryLower)) return false;
          }
          return true;
        })
        .map(cloneThread);
    });
  }

  public async get(id: string): Promise<MetaThread | null> {
    return this.enqueue(() => {
      if (!isValidThreadId(id)) return null;
      const threads = this.readThreadsSync();
      const found = threads.find((thread) => thread.id === id);
      return found ? cloneThread(found) : null;
    });
  }

  public async create(input: ThreadCreateInput): Promise<MetaThread> {
    return this.enqueue(() => {
      const threads = this.readThreadsSync();
      if (threads.length >= MAX_THREADS) {
        throw new Error(`Thread capacity reached (max ${MAX_THREADS} threads)`);
      }
      const title = normalizeThreadTitle(input.title ?? input.name);
      const linkedProjects = normalizeLinkedProjects(input.linkedProjects);
      const harnessKind = normalizeHarnessKind(input.harnessKind);
      let id: string;
      if (input.id !== undefined) {
        if (typeof input.id !== "string" || !isValidThreadId(input.id.trim())) {
          throw new SecurityError("INVALID_THREAD_ID", "Thread id must match thread_<uuid> or thread_<slug>");
        }
        id = input.id.trim();
        if (threads.some((thread) => thread.id.toLowerCase() === id.toLowerCase())) {
          throw new Error(`Thread already exists: ${id}`);
        }
      } else {
        id = `thread_${randomUUID()}`;
      }
      const now = new Date().toISOString();
      const members: ThreadMember[] = [];
      const seen = new Set<string>();
      if (input.memberSessionIds !== undefined) {
        if (!Array.isArray(input.memberSessionIds)) {
          throw new Error("memberSessionIds must be an array of session IDs");
        }
        if (input.memberSessionIds.length > MAX_THREAD_MEMBERS) {
          throw new Error(`Thread member limit exceeded (max ${MAX_THREAD_MEMBERS})`);
        }
        for (const rawSessionId of input.memberSessionIds) {
          const sessionId = validateSessionIdField(rawSessionId, "sessionId");
          const key = sessionId.toLowerCase();
          if (seen.has(key)) continue;
          seen.add(key);
          members.push({
            sessionId,
            addedAt: now,
            order: members.length,
            ...(harnessKind !== undefined ? { harnessKind } : {}),
            depth: 0,
            isOrchestrator: true,
          });
        }
      }
      const maxOrder = threads.reduce((acc, thread) => Math.max(acc, thread.order), -1);
      const created: MetaThread = {
        id,
        title,
        name: title,
        linkedProjects,
        ...(harnessKind !== undefined ? { harnessKind } : {}),
        createdAt: now,
        updatedAt: now,
        order: maxOrder + 1,
        archived: input.archived === true,
        members,
      };
      threads.push(created);
      this.writeThreadsAtomicSync(threads);
      return cloneThread(created);
    });
  }

  public async update(id: string, patch: ThreadUpdateInput): Promise<MetaThread> {
    return this.enqueue(() => {
      if (!isValidThreadId(id)) {
        throw new Error(`Invalid Thread id: ${id}`);
      }
      const threads = this.readThreadsSync();
      const idx = threads.findIndex((thread) => thread.id === id);
      if (idx === -1) {
        throw new Error(`Thread not found: ${id}`);
      }
      const existing = threads[idx]!;
      const rawTitle = patch.title !== undefined ? patch.title : patch.name;
      const title = rawTitle !== undefined ? normalizeThreadTitle(rawTitle) : existing.title;
      const linkedProjects =
        patch.linkedProjects !== undefined
          ? normalizeLinkedProjects(patch.linkedProjects)
          : [...existing.linkedProjects];
      const harnessKind =
        patch.harnessKind !== undefined ? normalizeHarnessKind(patch.harnessKind) : existing.harnessKind;
      if (patch.archived !== undefined && typeof patch.archived !== "boolean") {
        throw new Error("archived must be a boolean");
      }
      const archived = patch.archived !== undefined ? patch.archived : existing.archived;
      let order = existing.order;
      if (patch.order !== undefined) {
        if (typeof patch.order !== "number" || !Number.isFinite(patch.order)) {
          throw new Error("order must be a finite number");
        }
        order = patch.order;
      }
      const updated: MetaThread = {
        ...existing,
        title,
        name: title,
        linkedProjects,
        ...(harnessKind !== undefined ? { harnessKind } : {}),
        archived,
        order,
        updatedAt: new Date().toISOString(),
      };
      threads[idx] = updated;
      this.writeThreadsAtomicSync(threads);
      const saved = this.readThreadsSync().find((thread) => thread.id === id) ?? updated;
      return cloneThread(saved);
    });
  }

  public async delete(id: string): Promise<boolean> {
    return this.enqueue(() => {
      if (!isValidThreadId(id)) return false;
      const threads = this.readThreadsSync();
      const filtered = threads.filter((thread) => thread.id !== id);
      if (filtered.length === threads.length) return false;
      this.writeThreadsAtomicSync(filtered);
      return true;
    });
  }

  public async reorder(orderedIds: readonly string[]): Promise<MetaThread[]> {
    return this.enqueue(() => {
      const threads = this.readThreadsSync();
      const byId = new Map(threads.map((thread) => [thread.id, thread] as const));
      const seen = new Set<string>();
      const reordered: MetaThread[] = [];
      for (const id of orderedIds) {
        const found = byId.get(id);
        if (found && !seen.has(id)) {
          seen.add(id);
          reordered.push(found);
        }
      }
      for (const thread of threads) {
        if (!seen.has(thread.id)) reordered.push(thread);
      }
      const indexed = reordered.map((thread, idx) => ({ ...thread, order: idx }));
      this.writeThreadsAtomicSync(indexed);
      return indexed.map(cloneThread);
    });
  }

  public async addMember(
    threadId: string,
    rawSessionId: string,
    rawAlias?: string,
    rawHarnessKind?: HarnessKind | string,
  ): Promise<{ thread: MetaThread; added: boolean }> {
    return this.enqueue(() => {
      if (!isValidThreadId(threadId)) {
        throw new Error(`Invalid Thread id: ${threadId}`);
      }
      const sessionId = validateSessionIdField(rawSessionId, "sessionId");
      const alias = rawAlias !== undefined ? normalizeThreadAlias(rawAlias) : undefined;
      const explicitHarnessKind = normalizeHarnessKind(rawHarnessKind);
      const threads = this.readThreadsSync();
      const idx = threads.findIndex((thread) => thread.id === threadId);
      if (idx === -1) {
        throw new Error(`Thread not found: ${threadId}`);
      }
      const existing = threads[idx]!;
      const harnessKind = explicitHarnessKind ?? existing.harnessKind;
      const existingIdx = existing.members.findIndex(
        (member) => member.sessionId.toLowerCase() === sessionId.toLowerCase(),
      );
      if (existingIdx !== -1) {
        const current = existing.members[existingIdx]!;
        const aliasChanged = alias !== undefined && alias !== current.alias;
        const harnessChanged = harnessKind !== undefined && harnessKind !== current.harnessKind;
        if (aliasChanged || harnessChanged) {
          const members = existing.members.map((member, i) =>
            i === existingIdx
              ? {
                  ...member,
                  ...(alias !== undefined ? { alias } : {}),
                  ...(harnessKind !== undefined ? { harnessKind } : {}),
                }
              : { ...member },
          );
          const updated: MetaThread = {
            ...existing,
            members,
            updatedAt: new Date().toISOString(),
          };
          threads[idx] = updated;
          this.writeThreadsAtomicSync(threads);
          return { thread: cloneThread(updated), added: false };
        }
        return { thread: cloneThread(existing), added: false };
      }
      if (existing.members.length >= MAX_THREAD_MEMBERS) {
        throw new Error(`Thread member limit reached (max ${MAX_THREAD_MEMBERS} members)`);
      }
      const now = new Date().toISOString();
      const nextOrder = existing.members.reduce((acc, member) => Math.max(acc, member.order), -1) + 1;
      const member: ThreadMember = {
        sessionId,
        addedAt: now,
        order: nextOrder,
        ...(alias !== undefined ? { alias } : {}),
        ...(harnessKind !== undefined ? { harnessKind } : {}),
        depth: 0,
        isOrchestrator: true,
      };
      const updated: MetaThread = {
        ...existing,
        members: [...existing.members, member],
        updatedAt: now,
      };
      threads[idx] = updated;
      this.writeThreadsAtomicSync(threads);
      return { thread: cloneThread(updated), added: true };
    });
  }

  public async removeMember(
    threadId: string,
    rawSessionId: string,
  ): Promise<{ thread: MetaThread; removed: boolean }> {
    return this.enqueue(() => {
      if (!isValidThreadId(threadId)) {
        throw new Error(`Invalid Thread id: ${threadId}`);
      }
      const sessionId = validateSessionIdField(rawSessionId, "sessionId");
      const threads = this.readThreadsSync();
      const idx = threads.findIndex((thread) => thread.id === threadId);
      if (idx === -1) {
        throw new Error(`Thread not found: ${threadId}`);
      }
      const existing = threads[idx]!;
      const lower = sessionId.toLowerCase();
      const nextMembers = existing.members
        .filter((member) => member.sessionId.toLowerCase() !== lower)
        .map((member, memberIdx) => ({ ...member, order: memberIdx }));
      if (nextMembers.length === existing.members.length) {
        return { thread: cloneThread(existing), removed: false };
      }
      const updated: MetaThread = {
        ...existing,
        members: nextMembers,
        updatedAt: new Date().toISOString(),
      };
      threads[idx] = updated;
      this.writeThreadsAtomicSync(threads);
      return { thread: cloneThread(updated), removed: true };
    });
  }

  public async reorderMembers(threadId: string, orderedSessionIds: readonly string[]): Promise<MetaThread> {
    return this.enqueue(() => {
      if (!isValidThreadId(threadId)) {
        throw new Error(`Invalid Thread id: ${threadId}`);
      }
      const threads = this.readThreadsSync();
      const idx = threads.findIndex((thread) => thread.id === threadId);
      if (idx === -1) {
        throw new Error(`Thread not found: ${threadId}`);
      }
      const existing = threads[idx]!;
      const byLower = new Map(existing.members.map((member) => [member.sessionId.toLowerCase(), member] as const));
      const seen = new Set<string>();
      const reordered: ThreadMember[] = [];
      for (const raw of orderedSessionIds) {
        if (typeof raw !== "string") continue;
        const key = raw.toLowerCase();
        const found = byLower.get(key);
        if (found && !seen.has(key)) {
          seen.add(key);
          reordered.push(found);
        }
      }
      for (const member of existing.members) {
        const key = member.sessionId.toLowerCase();
        if (!seen.has(key)) reordered.push(member);
      }
      const updated: MetaThread = {
        ...existing,
        members: reordered.map((member, memberIdx) => ({ ...member, order: memberIdx })),
        updatedAt: new Date().toISOString(),
      };
      threads[idx] = updated;
      this.writeThreadsAtomicSync(threads);
      return cloneThread(updated);
    });
  }

  /**
   * Remove member references whose session no longer exists in the local
   * session list. The Thread itself is preserved (even if it becomes empty),
   * and sessions are never modified.
   */
  public async reconcileSessions(liveSessionIds: Iterable<string>): Promise<ThreadReconcileResult> {
    return this.enqueue(() => {
      const liveLower = new Set<string>();
      for (const id of liveSessionIds) {
        if (typeof id === "string" && id.trim().length > 0) {
          liveLower.add(id.trim().toLowerCase());
        }
      }
      const threads = this.readThreadsSync();
      let removedCount = 0;
      const affectedThreadIds: string[] = [];
      const now = new Date().toISOString();
      const next = threads.map((thread) => {
        const kept = thread.members.filter((member) => liveLower.has(member.sessionId.toLowerCase()));
        const removedHere = thread.members.length - kept.length;
        if (removedHere === 0) return thread;
        removedCount += removedHere;
        affectedThreadIds.push(thread.id);
        return {
          ...thread,
          members: kept.map((member, memberIdx) => ({ ...member, order: memberIdx })),
          updatedAt: now,
        };
      });
      if (removedCount > 0) {
        this.writeThreadsAtomicSync(next);
      }
      return {
        threads: next.map(cloneThread),
        removedCount,
        affectedThreadIds,
      };
    });
  }

  public async findThreadsBySession(sessionId: string): Promise<MetaThread[]> {
    return this.enqueue(() => {
      if (!isValidSessionId(sessionId)) return [];
      const lower = sessionId.toLowerCase();
      return this.readThreadsSync()
        .filter((thread) => thread.members.some((member) => member.sessionId.toLowerCase() === lower))
        .map(cloneThread);
    });
  }
}
