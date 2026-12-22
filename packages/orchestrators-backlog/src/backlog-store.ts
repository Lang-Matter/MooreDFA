import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { withFileLock } from "./file-lock.ts";
import {
  SecurityError,
  assertContainedPath,
  hasUnsafeWindowsSyntax,
  isValidIsoTimestamp,
  isValidSessionId,
  resolveExistingOrAncestor,
  safeJsonParse,
  stripExtendedLengthPrefix,
} from "./security.ts";
import {
  isValidThreadId,
  normalizeHarnessKind,
  normalizeLinkedProjects,
  normalizeReplyTarget,
} from "./thread-store.ts";
import type {
  BacklogFilter,
  BacklogItem,
  BacklogItemKind,
  BacklogItemStatus,
  BacklogRecipient,
  BacklogReplyTarget,
  BacklogUpsertInput,
  DispatchMode,
  HarnessKind,
  SpawnScope,
} from "./types.ts";

export const BACKLOG_SCHEMA_VERSION = 1;
export const MAX_BACKLOG_ITEMS = 500;
export const MAX_BODY_BYTES = 64 * 1024;
export const MAX_BACKLOG_FILE_BYTES = 36 * 1024 * 1024;
export const MAX_TITLE_CHARS = 240;
export const MAX_TAGS_PER_ITEM = 20;
export const MAX_TAG_CHARS = 48;
export const MAX_ROLE_CHARS = 120;
export const MAX_IMPORT_ITEMS = 2000;
const MAX_IMPORT_ERRORS = 50;
const MAX_ITEM_ID_CHARS = 128;

const CONTROL_CHAR_REGEX = /[\x00-\x1f\x7f]/;
const CONTROL_CHAR_STRIP_REGEX = /[\x00-\x1f\x7f]/g;
const RENAME_RETRY_CODES = new Set(["EPERM", "EBUSY", "EACCES"]);
const RENAME_RETRY_DELAYS_MS = [15, 30, 60, 90, 120];

interface PersistedBacklogFile {
  readonly schemaVersion: number;
  readonly updatedAt: string;
  readonly items: BacklogItem[];
}

const VALID_KINDS = new Set<BacklogItemKind>(["prompt", "note"]);
const VALID_STATUSES = new Set<BacklogItemStatus>(["draft", "held", "sent"]);
const VALID_DISPATCH_MODES = new Set<DispatchMode>(["existing", "spawn-new-orchestrator"]);
const VALID_SPAWN_SCOPES = new Set<SpawnScope>(["nested-sub-orchestrator", "new-session"]);

export function getDefaultDataDir(): string {
  const gobpDir = process.env.GOBP_DATA_DIR?.trim();
  if (gobpDir) {
    return gobpDir;
  }
  const envDir = process.env.PLUGIN_DATA?.trim();
  if (envDir) {
    return envDir;
  }
  if (process.env.GOBP_SURFACE?.trim().toLowerCase() === "opencode") {
    const xdg = process.env.XDG_DATA_HOME?.trim();
    if (xdg) {
      return path.join(xdg, "opencode", "orchestrator-backlog");
    }
    return path.join(os.homedir(), ".local", "share", "opencode", "orchestrator-backlog");
  }
  if (process.platform === "win32") {
    const base = process.env.LOCALAPPDATA?.trim() || path.join(os.homedir(), "AppData", "Local");
    return path.join(base, "orchestrator-backlog");
  }
  const xdg = process.env.XDG_DATA_HOME?.trim();
  if (xdg) {
    return path.join(xdg, "orchestrator-backlog");
  }
  return path.join(os.homedir(), ".local", "share", "orchestrator-backlog");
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
  // Resolve existing canonical ancestor BEFORE mkdirSync so dangling symlinks / UNC escapes fail closed.
  const canonicalAncestorCandidate = resolveExistingOrAncestor(resolved);
  if (allowedBaseRoots && allowedBaseRoots.length > 0) {
    assertContainedPath(canonicalAncestorCandidate, allowedBaseRoots);
  }
  fs.mkdirSync(canonicalAncestorCandidate, { recursive: true });
  return assertContainedPath(canonicalAncestorCandidate, allowedBaseRoots && allowedBaseRoots.length > 0 ? allowedBaseRoots : [canonicalAncestorCandidate]);
}

function normalizeTags(rawTags?: readonly string[]): string[] {
  if (!rawTags) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const tag of rawTags) {
    if (typeof tag !== "string") continue;
    const cleaned = tag.replace(CONTROL_CHAR_STRIP_REGEX, "").trim().slice(0, MAX_TAG_CHARS);
    if (!cleaned) continue;
    const key = cleaned.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(cleaned);
    if (out.length >= MAX_TAGS_PER_ITEM) break;
  }
  return out;
}

function formatInvalidValue(value: unknown): string {
  let raw: string;
  if (typeof value === "string") {
    raw = value;
  } else {
    try {
      raw = String(value);
    } catch {
      raw = "[unserializable]";
    }
  }
  const cleaned = raw.replace(CONTROL_CHAR_STRIP_REGEX, "").trim();
  return cleaned.length <= 48 ? cleaned : `${cleaned.slice(0, 47)}…`;
}

function validateRecipient(raw: unknown, strict = false): BacklogRecipient {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    if (strict && raw !== undefined && raw !== null) {
      throw new Error("Invalid recipient object");
    }
    return { mode: "general" };
  }
  const rec = raw as Record<string, unknown>;
  if (rec.mode === "target") {
    const conversationId = typeof rec.conversationId === "string" ? rec.conversationId.trim() : "";
    const role =
      typeof rec.role === "string" ? rec.role.replace(CONTROL_CHAR_STRIP_REGEX, "").trim().slice(0, MAX_ROLE_CHARS) : "";
    const typeName =
      typeof rec.typeName === "string"
        ? rec.typeName.replace(CONTROL_CHAR_STRIP_REGEX, "").trim().slice(0, MAX_ROLE_CHARS) || "agent"
        : "agent";
    const cleanedSyntax =
      typeof rec.syntaxToken === "string"
        ? rec.syntaxToken.replace(CONTROL_CHAR_STRIP_REGEX, "").trim().slice(0, MAX_ROLE_CHARS + 4)
        : "";
    const syntaxToken = cleanedSyntax || `[${role || conversationId.slice(0, 8)}]`;
    if (!conversationId) {
      throw new Error("Target recipient requires a non-empty conversationId");
    }
    if (CONTROL_CHAR_REGEX.test(conversationId)) {
      throw new SecurityError("INVALID_RECIPIENT_ID", "Target conversationId contains control characters");
    }
    if (conversationId.length > MAX_ITEM_ID_CHARS || !isValidSessionId(conversationId)) {
      throw new Error("Target conversationId must be a valid session ID (UUID or OpenCode ses_..., <= 128 chars)");
    }
    return {
      mode: "target",
      conversationId,
      role: role || typeName,
      typeName,
      syntaxToken,
    };
  }
  if (rec.mode === "general") {
    return { mode: "general" };
  }
  throw new Error(`Invalid recipient mode: ${formatInvalidValue(rec.mode)}`);
}

function assertValidEnum<T extends string>(value: unknown, validSet: Set<T>, fieldName: string): T {
  if (typeof value !== "string" || !validSet.has(value as T)) {
    throw new Error(`Invalid ${fieldName}: ${formatInvalidValue(value)}`);
  }
  return value as T;
}

interface OptionalSchemaFields {
  threadId?: string;
  linkedProjects?: readonly string[];
  harnessKind?: HarnessKind;
  replyTarget?: BacklogReplyTarget;
  depth?: number;
  isOrchestrator?: boolean;
}

function parseOptionalSchemaFields(
  raw: Record<string, unknown>,
  strict: boolean,
): { fields: OptionalSchemaFields; error?: string } {
  const fields: OptionalSchemaFields = {};
  if (raw.threadId !== undefined && raw.threadId !== null) {
    if (typeof raw.threadId !== "string" || !isValidThreadId(raw.threadId.trim())) {
      if (strict) return { fields, error: `invalid threadId: ${formatInvalidValue(raw.threadId)}` };
    } else {
      fields.threadId = raw.threadId.trim();
    }
  }
  if (raw.linkedProjects !== undefined && raw.linkedProjects !== null) {
    try {
      fields.linkedProjects = normalizeLinkedProjects(raw.linkedProjects);
    } catch (error) {
      if (strict) {
        return { fields, error: error instanceof Error ? error.message : "invalid linkedProjects" };
      }
    }
  }
  if (raw.harnessKind !== undefined && raw.harnessKind !== null) {
    try {
      const harnessKind = normalizeHarnessKind(raw.harnessKind);
      if (harnessKind !== undefined) fields.harnessKind = harnessKind;
    } catch (error) {
      if (strict) {
        return { fields, error: error instanceof Error ? error.message : "invalid harnessKind" };
      }
    }
  }
  if (raw.replyTarget !== undefined && raw.replyTarget !== null) {
    try {
      const replyTarget = normalizeReplyTarget(raw.replyTarget);
      if (replyTarget !== undefined) fields.replyTarget = replyTarget;
    } catch (error) {
      if (strict) {
        return { fields, error: error instanceof Error ? error.message : "invalid replyTarget" };
      }
    }
  }
  let depth: number | undefined;
  if (raw.depth !== undefined && raw.depth !== null) {
    if (typeof raw.depth !== "number" || !Number.isInteger(raw.depth) || raw.depth < 0 || raw.depth > 64) {
      if (strict) return { fields, error: `invalid depth: ${formatInvalidValue(raw.depth)}` };
    } else {
      depth = raw.depth;
    }
  }
  let isOrchestrator: boolean | undefined;
  if (raw.isOrchestrator !== undefined && raw.isOrchestrator !== null) {
    if (typeof raw.isOrchestrator !== "boolean") {
      if (strict) return { fields, error: `invalid isOrchestrator: ${formatInvalidValue(raw.isOrchestrator)}` };
    } else {
      isOrchestrator = raw.isOrchestrator;
    }
  }
  if (depth === 0 && isOrchestrator === false) {
    if (strict) return { fields, error: "depth 0 sessions must be orchestrators" };
    isOrchestrator = true;
  }
  if (depth === 0 && isOrchestrator === undefined) isOrchestrator = true;
  if (isOrchestrator === true && depth === undefined) depth = 0;
  if (depth !== undefined) fields.depth = depth;
  if (isOrchestrator !== undefined) fields.isOrchestrator = isOrchestrator;
  return { fields };
}

function parsePersistedItem(
  raw: unknown,
  fallbackOrder: number,
  strict = false,
): { item: BacklogItem | null; error?: string } {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { item: null, error: "must be a JSON object" };
  }
  const obj = raw as Record<string, unknown>;
  if (typeof obj.id !== "string" || CONTROL_CHAR_REGEX.test(obj.id)) {
    return { item: null, error: "invalid or control-char id" };
  }
  const id = obj.id.trim();
  if (id.length < 1 || id.length > MAX_ITEM_ID_CHARS) {
    return { item: null, error: `id length must be 1..${MAX_ITEM_ID_CHARS}` };
  }

  let kind: BacklogItemKind = "prompt";
  if (obj.kind !== undefined) {
    if (typeof obj.kind === "string" && VALID_KINDS.has(obj.kind as BacklogItemKind)) {
      kind = obj.kind as BacklogItemKind;
    } else if (strict) {
      return { item: null, error: `invalid kind: ${formatInvalidValue(obj.kind)}` };
    }
  }

  let status: BacklogItemStatus = "draft";
  if (obj.status !== undefined) {
    if (typeof obj.status === "string" && VALID_STATUSES.has(obj.status as BacklogItemStatus)) {
      status = obj.status as BacklogItemStatus;
    } else if (strict) {
      return { item: null, error: `invalid status: ${formatInvalidValue(obj.status)}` };
    }
  }

  let dispatchMode: DispatchMode = "existing";
  if (obj.dispatchMode !== undefined) {
    if (typeof obj.dispatchMode === "string" && VALID_DISPATCH_MODES.has(obj.dispatchMode as DispatchMode)) {
      dispatchMode = obj.dispatchMode as DispatchMode;
    } else if (strict) {
      return { item: null, error: `invalid dispatchMode: ${formatInvalidValue(obj.dispatchMode)}` };
    }
  }

  let spawnScope: SpawnScope | undefined;
  if (obj.spawnScope !== undefined) {
    if (typeof obj.spawnScope === "string" && VALID_SPAWN_SCOPES.has(obj.spawnScope as SpawnScope)) {
      spawnScope = obj.spawnScope as SpawnScope;
    } else if (strict) {
      return { item: null, error: `invalid spawnScope: ${formatInvalidValue(obj.spawnScope)}` };
    }
  }
  if (spawnScope === undefined && dispatchMode === "spawn-new-orchestrator") {
    spawnScope = "nested-sub-orchestrator";
  }

  const newOrchestratorRole =
    typeof obj.newOrchestratorRole === "string" && obj.newOrchestratorRole.trim().length > 0
      ? obj.newOrchestratorRole.replace(CONTROL_CHAR_STRIP_REGEX, "").trim().slice(0, MAX_ROLE_CHARS)
      : undefined;

  const title =
    typeof obj.title === "string"
      ? obj.title.replace(CONTROL_CHAR_STRIP_REGEX, "").trim().slice(0, MAX_TITLE_CHARS) || "Untitled"
      : "Untitled";
  const body = typeof obj.body === "string" ? obj.body : "";
  if (Buffer.byteLength(body, "utf8") > MAX_BODY_BYTES) {
    return { item: null, error: `body exceeds ${MAX_BODY_BYTES} bytes` };
  }
  const tags = Array.isArray(obj.tags) ? normalizeTags(obj.tags as string[]) : [];
  const order = typeof obj.order === "number" && Number.isFinite(obj.order) ? obj.order : fallbackOrder;

  let createdAt = new Date(0).toISOString();
  if (obj.createdAt !== undefined) {
    if (isValidIsoTimestamp(obj.createdAt)) {
      createdAt = obj.createdAt;
    } else if (strict) {
      return { item: null, error: "invalid createdAt timestamp" };
    }
  }

  let updatedAt = createdAt;
  if (obj.updatedAt !== undefined) {
    if (isValidIsoTimestamp(obj.updatedAt)) {
      updatedAt = obj.updatedAt;
    } else if (strict) {
      return { item: null, error: "invalid updatedAt timestamp" };
    }
  }

  let sentAt: string | undefined;
  if (obj.sentAt !== undefined) {
    if (isValidIsoTimestamp(obj.sentAt)) {
      sentAt = obj.sentAt;
    } else if (strict) {
      return { item: null, error: "invalid sentAt timestamp" };
    }
  }

  let recipient: BacklogRecipient = { mode: "general" };
  try {
    recipient = validateRecipient(obj.recipient, strict);
  } catch (err) {
    if (strict) {
      return { item: null, error: err instanceof Error ? err.message : "invalid recipient" };
    }
    recipient = { mode: "general" };
  }
  const optionalSchema = parseOptionalSchemaFields(obj, strict);
  if (optionalSchema.error) {
    return { item: null, error: optionalSchema.error };
  }

  return {
    item: {
      id,
      kind,
      title,
      body,
      status,
      tags,
      order,
      dispatchMode,
      ...(newOrchestratorRole !== undefined ? { newOrchestratorRole } : {}),
      ...(spawnScope !== undefined ? { spawnScope } : {}),
      recipient,
      ...optionalSchema.fields,
      createdAt,
      updatedAt,
      ...(sentAt !== undefined ? { sentAt } : {}),
    },
  };
}

function sleepSync(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

export class BacklogStore {
  public readonly dataDir: string;
  public readonly filePath: string;
  private readonly lockPath: string;
  private writeQueue: Promise<unknown> = Promise.resolve();

  public constructor(dataDir?: string, allowedBaseRoots?: readonly string[]) {
    this.dataDir = validateAndEnsureDataDir(dataDir ?? getDefaultDataDir(), allowedBaseRoots);
    this.filePath = assertContainedPath(path.join(this.dataDir, "backlog.json"), [this.dataDir]);
    this.lockPath = assertContainedPath(path.join(this.dataDir, ".backlog.json.lock"), [this.dataDir]);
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

  private readItemsSync(): BacklogItem[] {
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
        throw new Error("backlog.json is not a regular file");
      }
      if (stat.size > MAX_BACKLOG_FILE_BYTES) {
        throw new Error(`backlog.json exceeds max allowed size (${stat.size} > ${MAX_BACKLOG_FILE_BYTES} bytes)`);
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

    if (raw.trim().length === 0) {
      return [];
    }
    const parsed = safeJsonParse<unknown>(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error("backlog.json root must be a JSON object");
    }
    const doc = parsed as Partial<PersistedBacklogFile> & { schemaVersion?: unknown };
    if (doc.schemaVersion !== undefined) {
      if (
        typeof doc.schemaVersion !== "number" ||
        !Number.isInteger(doc.schemaVersion) ||
        doc.schemaVersion < 1 ||
        doc.schemaVersion > BACKLOG_SCHEMA_VERSION
      ) {
        throw new Error(
          `Unsupported backlog.json schemaVersion ${JSON.stringify(doc.schemaVersion)} (expected integer 1..${BACKLOG_SCHEMA_VERSION}).`,
        );
      }
    }
    if (!Array.isArray(doc.items)) {
      throw new Error("backlog.json is missing an items array");
    }
    const items: BacklogItem[] = [];
    for (let i = 0; i < doc.items.length; i++) {
      const { item } = parsePersistedItem(doc.items[i], i, false);
      if (item !== null) {
        items.push(item);
      }
    }
    items.sort((a, b) => a.order - b.order || a.createdAt.localeCompare(b.createdAt));
    return items;
  }

  private writeItemsAtomicSync(items: readonly BacklogItem[]): void {
    const sorted = [...items].sort((a, b) => a.order - b.order || a.createdAt.localeCompare(b.createdAt));
    const normalized = sorted.map((item, idx) => ({ ...item, order: idx }));
    const payload: PersistedBacklogFile = {
      schemaVersion: BACKLOG_SCHEMA_VERSION,
      updatedAt: new Date().toISOString(),
      items: normalized,
    };
    const jsonBuf = Buffer.from(`${JSON.stringify(payload, null, 2)}\n`, "utf8");
    if (jsonBuf.length > MAX_BACKLOG_FILE_BYTES) {
      throw new Error(
        `Serialized backlog.json exceeds max allowed size (${jsonBuf.length} > ${MAX_BACKLOG_FILE_BYTES} bytes)`,
      );
    }
    const tmpName = `.tmp-backlog-${process.pid}-${Date.now()}-${randomUUID().slice(0, 8)}.json`;
    const tmpPath = assertContainedPath(path.join(this.dataDir, tmpName), [this.dataDir]);
    const targetPath = assertContainedPath(this.filePath, [this.dataDir]);

    let fd: number | undefined;
    try {
      // Exclusive create prevents symlink/collision overwrite on temp path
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
      if (lastError !== undefined) {
        throw lastError;
      }
    } catch (error) {
      if (fd !== undefined) {
        try {
          fs.closeSync(fd);
        } catch {
          // ignore close errors during unwind
        }
      }
      try {
        if (fs.existsSync(tmpPath)) {
          fs.unlinkSync(tmpPath);
        }
      } catch {
        // Best-effort temp cleanup.
      }
      throw error;
    }
  }

  public async list(filter?: BacklogFilter): Promise<BacklogItem[]> {
    // Run inside the serialized queue so reads never observe torn/in-flight state
    return this.enqueue(() => {
      const items = this.readItemsSync();
      if (!filter) {
        return items;
      }
      const tagLower = filter.tag?.trim().toLowerCase();
      const queryLower = filter.query?.trim().toLowerCase();
      return items.filter((item) => {
        if (filter.status && item.status !== filter.status) return false;
        if (filter.kind && item.kind !== filter.kind) return false;
        if (filter.dispatchMode && item.dispatchMode !== filter.dispatchMode) return false;
        if (filter.threadId && item.threadId !== filter.threadId) return false;
        if (filter.harnessKind && item.harnessKind !== normalizeHarnessKind(filter.harnessKind)) return false;
        if (filter.depth !== undefined && item.depth !== filter.depth) return false;
        if (filter.isOrchestrator !== undefined && item.isOrchestrator !== filter.isOrchestrator) return false;
        if (filter.linkedProject) {
          const projectKey = filter.linkedProject.replace(/\\/g, "/").toLowerCase();
          if (!(item.linkedProjects ?? []).some((project) => project.replace(/\\/g, "/").toLowerCase() === projectKey)) {
            return false;
          }
        }
        if (tagLower && !item.tags.some((t) => t.toLowerCase() === tagLower)) return false;
        if (filter.conversationId) {
          if (item.recipient.mode !== "target" || item.recipient.conversationId !== filter.conversationId) {
            return false;
          }
        }
        if (queryLower) {
          const hay = `${item.title}\n${item.body}\n${item.tags.join(" ")}\n${item.recipient.mode === "target" ? `${item.recipient.role} ${item.recipient.typeName}` : "general"}`.toLowerCase();
          if (!hay.includes(queryLower)) return false;
        }
        return true;
      });
    });
  }

  public async upsert(input: BacklogUpsertInput): Promise<BacklogItem> {
    return this.enqueue(() => {
      const items = this.readItemsSync();
      const now = new Date().toISOString();

      const body = typeof input.body === "string" ? input.body : "";
      const bodyBytes = Buffer.byteLength(body, "utf8");
      if (bodyBytes > MAX_BODY_BYTES) {
        throw new Error(`Backlog item body exceeds ${MAX_BODY_BYTES} bytes (${bodyBytes} bytes)`);
      }

      const title = (
        typeof input.title === "string" ? input.title.replace(CONTROL_CHAR_STRIP_REGEX, "").trim() : ""
      ).slice(0, MAX_TITLE_CHARS);
      if (!title) {
        throw new Error("Backlog item title is required");
      }

      if (input.kind !== undefined) {
        assertValidEnum(input.kind, VALID_KINDS, "kind");
      }
      if (input.status !== undefined) {
        assertValidEnum(input.status, VALID_STATUSES, "status");
      }
      if (input.dispatchMode !== undefined) {
        assertValidEnum(input.dispatchMode, VALID_DISPATCH_MODES, "dispatchMode");
      }
      if (input.spawnScope !== undefined) {
        assertValidEnum(input.spawnScope, VALID_SPAWN_SCOPES, "spawnScope");
      }
      if (input.sentAt !== undefined && !isValidIsoTimestamp(input.sentAt)) {
        throw new Error(`Invalid sentAt timestamp: ${formatInvalidValue(input.sentAt)}`);
      }
      if (input.createdAt !== undefined && !isValidIsoTimestamp(input.createdAt)) {
        throw new Error(`Invalid createdAt timestamp: ${formatInvalidValue(input.createdAt)}`);
      }
      const inputSchema = parseOptionalSchemaFields(input as unknown as Record<string, unknown>, true);
      if (inputSchema.error) {
        throw new Error(inputSchema.error);
      }
      const schemaInput = inputSchema.fields;

      let requestedId: string | undefined;
      if (input.id !== undefined) {
        if (typeof input.id !== "string" || CONTROL_CHAR_REGEX.test(input.id)) {
          throw new SecurityError("INVALID_ITEM_ID", "Backlog item id contains control characters or is invalid");
        }
        const trimmedId = input.id.trim();
        if (trimmedId.length > MAX_ITEM_ID_CHARS) {
          throw new SecurityError("INVALID_ITEM_ID", `Backlog item id exceeds ${MAX_ITEM_ID_CHARS} characters`);
        }
        requestedId = trimmedId || undefined;
      }

      const existingIdx = requestedId ? items.findIndex((i) => i.id === requestedId) : -1;

      if (existingIdx !== -1) {
        const existing = items[existingIdx]!;
        const kind = input.kind ?? existing.kind;
        const status = input.status ?? existing.status;
        const dispatchMode = input.dispatchMode ?? existing.dispatchMode;
        const spawnScope: SpawnScope | undefined =
          dispatchMode === "spawn-new-orchestrator"
            ? input.spawnScope ?? existing.spawnScope ?? "nested-sub-orchestrator"
            : undefined;
        const newOrchestratorRole =
          dispatchMode === "spawn-new-orchestrator"
            ? input.newOrchestratorRole !== undefined
              ? input.newOrchestratorRole.replace(CONTROL_CHAR_STRIP_REGEX, "").trim().slice(0, MAX_ROLE_CHARS) || undefined
              : existing.newOrchestratorRole
            : undefined;
        const tags = input.tags !== undefined ? normalizeTags(input.tags) : [...existing.tags];
        // Preserve existing recipient on partial updates unless explicitly provided
        const recipient = input.recipient !== undefined ? validateRecipient(input.recipient) : existing.recipient;
        const sentAt =
          status === "sent"
            ? input.sentAt ?? existing.sentAt ?? now
            : input.sentAt !== undefined
              ? input.sentAt
              : undefined;
        const threadId = schemaInput.threadId !== undefined ? schemaInput.threadId : existing.threadId;
        const linkedProjects =
          schemaInput.linkedProjects !== undefined ? schemaInput.linkedProjects : existing.linkedProjects;
        const harnessKind = schemaInput.harnessKind !== undefined ? schemaInput.harnessKind : existing.harnessKind;
        const replyTarget = schemaInput.replyTarget !== undefined ? schemaInput.replyTarget : existing.replyTarget;
        let depth = schemaInput.depth !== undefined ? schemaInput.depth : existing.depth;
        let isOrchestrator =
          schemaInput.isOrchestrator !== undefined ? schemaInput.isOrchestrator : existing.isOrchestrator;
        if (depth === 0 && isOrchestrator === false) {
          throw new Error("depth 0 sessions must be orchestrators");
        }
        if (depth === 0 && isOrchestrator === undefined) isOrchestrator = true;
        if (isOrchestrator === true && depth === undefined) depth = 0;

        const updated: BacklogItem = {
          id: existing.id,
          kind,
          title,
          body,
          status,
          tags,
          order: typeof input.order === "number" && Number.isFinite(input.order) ? input.order : existing.order,
          dispatchMode,
          ...(newOrchestratorRole !== undefined ? { newOrchestratorRole } : {}),
          ...(spawnScope !== undefined ? { spawnScope } : {}),
          recipient,
          ...(threadId !== undefined ? { threadId } : {}),
          ...(linkedProjects !== undefined ? { linkedProjects } : {}),
          ...(harnessKind !== undefined ? { harnessKind } : {}),
          ...(replyTarget !== undefined ? { replyTarget } : {}),
          ...(depth !== undefined ? { depth } : {}),
          ...(isOrchestrator !== undefined ? { isOrchestrator } : {}),
          createdAt: existing.createdAt,
          updatedAt: now,
          ...(sentAt !== undefined ? { sentAt } : {}),
        };
        items[existingIdx] = updated;
        this.writeItemsAtomicSync(items);
        return updated;
      }

      if (items.length >= MAX_BACKLOG_ITEMS) {
        throw new Error(`Backlog capacity reached (max ${MAX_BACKLOG_ITEMS} items)`);
      }

      const kind: BacklogItemKind = input.kind ?? "prompt";
      const status: BacklogItemStatus = input.status ?? "draft";
      const dispatchMode: DispatchMode = input.dispatchMode ?? "existing";
      const spawnScope: SpawnScope | undefined =
        dispatchMode === "spawn-new-orchestrator" ? input.spawnScope ?? "nested-sub-orchestrator" : undefined;
      const newOrchestratorRole =
        dispatchMode === "spawn-new-orchestrator" && typeof input.newOrchestratorRole === "string"
          ? input.newOrchestratorRole.replace(CONTROL_CHAR_STRIP_REGEX, "").trim().slice(0, MAX_ROLE_CHARS) || undefined
          : undefined;
      const tags = normalizeTags(input.tags);
      const recipient = input.recipient !== undefined ? validateRecipient(input.recipient) : { mode: "general" as const };

      const maxOrder = items.reduce((acc, item) => Math.max(acc, item.order), -1);
      const createdAt = isValidIsoTimestamp(input.createdAt) ? input.createdAt : now;
      const created: BacklogItem = {
        id: requestedId ?? randomUUID(),
        kind,
        title,
        body,
        status,
        tags,
        order: typeof input.order === "number" && Number.isFinite(input.order) ? input.order : maxOrder + 1,
        dispatchMode,
        ...(newOrchestratorRole !== undefined ? { newOrchestratorRole } : {}),
        ...(spawnScope !== undefined ? { spawnScope } : {}),
        recipient,
        ...schemaInput,
        createdAt,
        updatedAt: now,
        ...(status === "sent" ? { sentAt: input.sentAt ?? now } : {}),
      };
      items.push(created);
      this.writeItemsAtomicSync(items);
      return created;
    });
  }

  public async delete(id: string): Promise<boolean> {
    return this.enqueue(() => {
      if (typeof id !== "string" || id.trim().length === 0 || CONTROL_CHAR_REGEX.test(id)) {
        return false;
      }
      const items = this.readItemsSync();
      const filtered = items.filter((item) => item.id !== id.trim());
      if (filtered.length === items.length) {
        return false;
      }
      this.writeItemsAtomicSync(filtered);
      return true;
    });
  }

  public async reorder(orderedIds: readonly string[]): Promise<BacklogItem[]> {
    return this.enqueue(() => {
      const items = this.readItemsSync();
      const byId = new Map(items.map((item) => [item.id, item]));
      const seen = new Set<string>();
      const reordered: BacklogItem[] = [];

      for (const id of orderedIds) {
        const found = byId.get(id);
        if (found && !seen.has(id)) {
          seen.add(id);
          reordered.push(found);
        }
      }
      for (const item of items) {
        if (!seen.has(item.id)) {
          reordered.push(item);
        }
      }
      const indexed = reordered.map((item, idx) => ({ ...item, order: idx }));
      this.writeItemsAtomicSync(indexed);
      return indexed;
    });
  }

  public async exportBackup(): Promise<{
    schemaVersion: number;
    exportedAt: string;
    itemCount: number;
    json: string;
  }> {
    return this.enqueue(() => {
      const items = this.readItemsSync();
      const exportedAt = new Date().toISOString();
      const payload = {
        schemaVersion: BACKLOG_SCHEMA_VERSION,
        exportedAt,
        items,
      };
      const json = `${JSON.stringify(payload, null, 2)}\n`;
      const byteLen = Buffer.byteLength(json, "utf8");
      if (byteLen > MAX_BACKLOG_FILE_BYTES) {
        throw new Error(`Exported backup exceeds max allowed size (${byteLen} > ${MAX_BACKLOG_FILE_BYTES} bytes)`);
      }
      return {
        schemaVersion: BACKLOG_SCHEMA_VERSION,
        exportedAt,
        itemCount: items.length,
        json,
      };
    });
  }

  public async importBackup(
    rawJson: string,
    mode: "preview" | "merge",
  ): Promise<{
    ok: boolean;
    validCount: number;
    skippedCount: number;
    duplicateIds: string[];
    newIds: string[];
    errors: string[];
    applied: boolean;
    totalAfter: number;
  }> {
    return this.enqueue(() => {
      const errors: string[] = [];
      if (typeof rawJson !== "string" || rawJson.trim().length === 0) {
        return {
          ok: false,
          validCount: 0,
          skippedCount: 0,
          duplicateIds: [],
          newIds: [],
          errors: ["Backup JSON is empty."],
          applied: false,
          totalAfter: 0,
        };
      }
      if (Buffer.byteLength(rawJson, "utf8") > MAX_BACKLOG_FILE_BYTES) {
        return {
          ok: false,
          validCount: 0,
          skippedCount: 0,
          duplicateIds: [],
          newIds: [],
          errors: [`Backup JSON exceeds max allowed size (${MAX_BACKLOG_FILE_BYTES} bytes).`],
          applied: false,
          totalAfter: 0,
        };
      }

      let parsed: unknown;
      try {
        parsed = safeJsonParse<unknown>(rawJson.replace(/^\uFEFF/, ""));
      } catch (err) {
        return {
          ok: false,
          validCount: 0,
          skippedCount: 0,
          duplicateIds: [],
          newIds: [],
          errors: [err instanceof Error ? err.message : "Invalid JSON"],
          applied: false,
          totalAfter: 0,
        };
      }

      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        return {
          ok: false,
          validCount: 0,
          skippedCount: 0,
          duplicateIds: [],
          newIds: [],
          errors: ["Backup root must be a JSON object."],
          applied: false,
          totalAfter: 0,
        };
      }

      const doc = parsed as { schemaVersion?: unknown; items?: unknown };
      if (
        typeof doc.schemaVersion !== "number" ||
        !Number.isInteger(doc.schemaVersion) ||
        doc.schemaVersion !== BACKLOG_SCHEMA_VERSION
      ) {
        return {
          ok: false,
          validCount: 0,
          skippedCount: 0,
          duplicateIds: [],
          newIds: [],
          errors: [`Backup schemaVersion must equal ${BACKLOG_SCHEMA_VERSION} (got ${JSON.stringify(doc.schemaVersion)}).`],
          applied: false,
          totalAfter: 0,
        };
      }

      if (!Array.isArray(doc.items)) {
        return {
          ok: false,
          validCount: 0,
          skippedCount: 0,
          duplicateIds: [],
          newIds: [],
          errors: ["Backup is missing an items array."],
          applied: false,
          totalAfter: 0,
        };
      }
      if (doc.items.length > MAX_IMPORT_ITEMS) {
        return {
          ok: false,
          validCount: 0,
          skippedCount: doc.items.length,
          duplicateIds: [],
          newIds: [],
          errors: [`Backup contains ${doc.items.length} items, exceeding max import batch limit (${MAX_IMPORT_ITEMS}).`],
          applied: false,
          totalAfter: 0,
        };
      }

      const existing = this.readItemsSync();
      const existingIds = new Set(existing.map((i) => i.id));
      const seenBatchIds = new Set<string>();
      const duplicateIdSet = new Set<string>();
      const newItems: BacklogItem[] = [];
      const newIds: string[] = [];
      let duplicateCount = 0;
      let skippedCount = 0;
      let omittedErrors = 0;
      const pushError = (msg: string): void => {
        if (errors.length < MAX_IMPORT_ERRORS) {
          errors.push(msg);
        } else {
          omittedErrors++;
        }
      };

      let nextOrder = existing.reduce((acc, i) => Math.max(acc, i.order), -1) + 1;

      for (let i = 0; i < doc.items.length; i++) {
        const { item: parsedItem, error } = parsePersistedItem(doc.items[i], nextOrder, true);
        if (!parsedItem) {
          skippedCount++;
          pushError(`Item[${i}] skipped (${error ?? "invalid item"}).`);
          continue;
        }
        if (existingIds.has(parsedItem.id) || seenBatchIds.has(parsedItem.id)) {
          duplicateIdSet.add(parsedItem.id);
          duplicateCount++;
          skippedCount++;
          continue;
        }
        if (existing.length + newItems.length >= MAX_BACKLOG_ITEMS) {
          pushError(`Capacity limit reached (max ${MAX_BACKLOG_ITEMS} items); remaining items skipped.`);
          skippedCount += doc.items.length - i;
          break;
        }
        seenBatchIds.add(parsedItem.id);
        newItems.push({ ...parsedItem, order: nextOrder++ });
        newIds.push(parsedItem.id);
      }

      if (omittedErrors > 0) {
        errors.push(`...and ${omittedErrors} more error(s) omitted.`);
      }

      const applied = mode === "merge" && newItems.length > 0;
      if (applied) {
        this.writeItemsAtomicSync([...existing, ...newItems]);
      }

      return {
        ok: true,
        validCount: newItems.length + duplicateCount,
        skippedCount,
        duplicateIds: Array.from(duplicateIdSet).slice(0, MAX_BACKLOG_ITEMS),
        newIds,
        errors,
        applied,
        totalAfter: existing.length + newItems.length,
      };
    });
  }
}
