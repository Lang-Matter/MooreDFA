import { Database } from "bun:sqlite";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  isValidUuid,
  redactSecrets,
  safeJsonParse,
  sha256Hex,
  toFileUri,
} from "./security.ts";
import type {
  AgentNode,
  AgentNodeKind,
  AgentStatus,
  LiveStatus,
  MetadataProofPacket,
  OmaAgentEntry,
  OmaAgentTypeProof,
  ParentLineageEntry,
  ProofReaderOptions,
  ProofWarning,
  SessionSummary,
  SessionTreeStats,
  StatusSource,
  TranscriptProofRef,
} from "./types.ts";

const MAX_TITLE_CHARS = 240;
const MAX_PARENT_WALK = 64;
const MAX_SPAWN_LOOKUP_ROWS = 50;
const ORCHESTRATOR_NAME_REGEX = /orchestrator/i;
const SQLITE_BUSY_TIMEOUT_MS = 3000;
const SQLITE_BUSY_PATTERN = /SQLITE_BUSY|SQLITE_LOCKED|database is locked|database table is locked/i;

// ---------------------------------------------------------------------------
// Source resolution & default paths
// ---------------------------------------------------------------------------

export interface ResolvedSessionSource {
  readonly source: "antigravity" | "opencode";
  readonly opencodeDbPath?: string;
}

/** Default OpenCode v2 database path: `$XDG_DATA_HOME/opencode/opencode.db` or `~/.local/share/opencode/opencode.db`. */
export function getDefaultOpencodeDbPath(): string {
  const xdg = process.env.XDG_DATA_HOME?.trim();
  if (xdg) {
    return path.join(xdg, "opencode", "opencode.db");
  }
  // Windows OpenCode v2 also stores data under %USERPROFILE%\.local\share\opencode.
  return path.join(os.homedir(), ".local", "share", "opencode", "opencode.db");
}

/** Default OpenCode data directory for backlog.json / review-settings.json / panel.json. */
export function getDefaultOpencodeDataDir(): string {
  const xdg = process.env.XDG_DATA_HOME?.trim();
  if (xdg) {
    return path.join(xdg, "opencode", "orchestrator-backlog");
  }
  return path.join(os.homedir(), ".local", "share", "opencode", "orchestrator-backlog");
}

/** Default host-local OpenCode agents directory (`~/.config/opencode/agents`), used as a secondary OMA registry root. */
export function getDefaultOpencodeAgentsRoot(): string {
  const xdgConfig = process.env.XDG_CONFIG_HOME?.trim();
  if (xdgConfig) {
    return path.join(xdgConfig, "opencode", "agents");
  }
  return path.join(os.homedir(), ".config", "opencode", "agents");
}

/**
 * Decide which session source to use. Precedence:
 * 1. explicit `sessionSource` option / `GOBP_SESSION_SOURCE` (`opencode` or `antigravity`)
 * 2. explicit `opencodeDbPath` option (forces OpenCode)
 * 3. explicit `brainRoot` option (keeps Antigravity, e.g. `--brain_dir`)
 * 4. `GOBP_OPENCODE_DB` env override (forces OpenCode)
 * 5. default: Antigravity (preserves existing behavior when no OpenCode flag is set)
 */
export function resolveSessionSource(options: ProofReaderOptions = {}): ResolvedSessionSource {
  const envSourceRaw = process.env.GOBP_SESSION_SOURCE?.trim().toLowerCase();
  const optionSource = options.sessionSource ?? (envSourceRaw === "antigravity" || envSourceRaw === "opencode" ? envSourceRaw : undefined);
  const explicitDb = options.opencodeDbPath?.trim();
  const envDb = process.env.GOBP_OPENCODE_DB?.trim();

  if (optionSource === "antigravity") {
    return { source: "antigravity" };
  }
  if (optionSource === "opencode") {
    return { source: "opencode", opencodeDbPath: explicitDb || envDb || getDefaultOpencodeDbPath() };
  }
  if (explicitDb) {
    return { source: "opencode", opencodeDbPath: explicitDb };
  }
  if (options.brainRoot !== undefined) {
    return { source: "antigravity" };
  }
  if (envDb) {
    return { source: "opencode", opencodeDbPath: envDb };
  }
  return { source: "antigravity" };
}

// ---------------------------------------------------------------------------
// Read-only SQLite helpers
// ---------------------------------------------------------------------------

interface OcSessionRow {
  readonly id: string;
  readonly parent_id: string | null;
  readonly directory: string | null;
  readonly title: string | null;
  readonly agent: string | null;
  readonly model: string | null;
  readonly time_created: number | null;
  readonly time_updated: number | null;
  readonly time_idle: number | null;
  readonly time_busy: number | null;
  readonly time_archived: number | null;
  readonly time_suspended: number | null;
}

interface OpenedDb {
  readonly db: Database;
  readonly canonicalPath: string;
  readonly uri: string;
  readonly mtimeIso?: string;
}

const OPTIONAL_SESSION_COLUMNS = [
  "parent_id",
  "directory",
  "title",
  "agent",
  "model",
  "time_created",
  "time_updated",
  "time_idle",
  "time_busy",
  "time_archived",
  "time_suspended",
] as const;

function canonicalize(rawPath: string): string {
  try {
    const fn = fs.realpathSync.native ?? fs.realpathSync;
    return fn(rawPath);
  } catch {
    return path.resolve(rawPath);
  }
}

function openReadonlyDb(rawPath: string | undefined): OpenedDb | null {
  if (!rawPath || rawPath.trim().length === 0 || /[\x00-\x1f\x7f]/.test(rawPath)) {
    return null;
  }
  try {
    if (!fs.existsSync(rawPath)) {
      return null;
    }
    const canonicalPath = canonicalize(rawPath);
    const stat = fs.statSync(canonicalPath);
    if (!stat.isFile() || stat.size === 0) {
      return null;
    }
    // bun:sqlite: create:false + readonly:true guarantees the host database is never mutated or created.
    const db = new Database(canonicalPath, { readonly: true, create: false });
    try {
      db.exec(`PRAGMA busy_timeout = ${SQLITE_BUSY_TIMEOUT_MS};`);
    } catch (error) {
      closeDb(db);
      throw error;
    }
    let uri = "";
    try {
      uri = toFileUri(canonicalPath);
    } catch {
      uri = "";
    }
    return {
      db,
      canonicalPath,
      uri,
      ...(Number.isFinite(stat.mtimeMs) ? { mtimeIso: stat.mtime.toISOString() } : {}),
    };
  } catch {
    return null;
  }
}

function closeDb(db: Database): void {
  try {
    db.close();
  } catch {
    // ignore
  }
}

function isSqliteBusyOrLockedError(error: unknown): boolean {
  const record = error as { code?: unknown; errno?: unknown } | null;
  if (record?.errno === 5 || record?.errno === 6) {
    return true;
  }
  const code = typeof record?.code === "string" ? record.code : "";
  const message = error instanceof Error ? error.message : String(error);
  return SQLITE_BUSY_PATTERN.test(`${code} ${message}`);
}

function hasSessionTable(db: Database): boolean {
  try {
    const row = db.query("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'session_v2' LIMIT 1").get() as
      | { name?: unknown }
      | null;
    return typeof row?.name === "string";
  } catch (error) {
    if (isSqliteBusyOrLockedError(error)) {
      throw error;
    }
    return false;
  }
}

function buildSessionSelect(db: Database): string {
  const present = new Set<string>();
  try {
    const cols = db.query("PRAGMA table_info(session_v2)").all() as Array<{ name?: unknown }>;
    for (const col of cols) {
      if (typeof col.name === "string") {
        present.add(col.name);
      }
    }
  } catch (error) {
    if (isSqliteBusyOrLockedError(error)) {
      throw error;
    }
  }
  if (!present.has("id")) {
    throw new Error("session_v2 table is missing the id column");
  }
  const parts = ["id", ...OPTIONAL_SESSION_COLUMNS].map((name) =>
    present.has(name) ? name : `NULL AS ${name}`,
  );
  return `SELECT ${parts.join(", ")} FROM session_v2`;
}

function likePatternFor(value: string): string {
  return `%${value.replace(/[\\%_]/g, (ch) => `\\${ch}`)}%`;
}

function isoFromMs(ms: unknown): string | undefined {
  if (typeof ms !== "number" || !Number.isFinite(ms) || ms <= 0) {
    return undefined;
  }
  try {
    return new Date(ms).toISOString();
  } catch {
    return undefined;
  }
}

function parseModelJson(raw: unknown): string | undefined {
  if (typeof raw !== "string" || raw.trim().length === 0) {
    return undefined;
  }
  try {
    const parsed = safeJsonParse<unknown>(raw);
    if (typeof parsed === "string" && parsed.trim().length > 0) {
      return parsed.trim();
    }
    if (parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)) {
      const obj = parsed as Record<string, unknown>;
      const id = typeof obj.id === "string" ? obj.id.trim() : "";
      if (id.length > 0) {
        return id;
      }
      const provider = typeof obj.providerID === "string" ? obj.providerID.trim() : "";
      if (provider.length > 0) {
        return provider;
      }
    }
  } catch {
    return undefined;
  }
  return undefined;
}

function cleanLabel(value: string | undefined, fallback: string): string {
  const raw = typeof value === "string" ? redactSecrets(value.replace(/[\x00-\x1f\x7f]/g, " ")).trim() : "";
  const chosen = raw.length > 0 ? raw : fallback;
  return chosen.length <= MAX_TITLE_CHARS ? chosen : `${chosen.slice(0, MAX_TITLE_CHARS - 1)}…`;
}

function makeDbProofRef(
  dbPath: string,
  dbUri: string,
  lineNumber: number,
  byteOffset: number,
  rawExcerpt: string,
  toolName: string,
  maxExcerptChars: number,
): TranscriptProofRef {
  // Hash the redacted excerpt (never the raw excerpt) so secrets cannot be recovered from proof material.
  const redacted = redactSecrets(rawExcerpt);
  const rawExcerptRedacted =
    redacted.length <= maxExcerptChars ? redacted : `${redacted.slice(0, Math.max(0, maxExcerptChars - 1))}…`;
  return {
    transcriptPath: dbPath,
    transcriptUri: dbUri,
    lineNumber,
    byteOffset,
    byteLength: Buffer.byteLength(rawExcerpt, "utf8"),
    sha256ExcerptHash: sha256Hex(Buffer.from(redacted, "utf8")),
    rawExcerptRedacted,
    toolName,
    ...(redacted.length > maxExcerptChars ? { truncatedFields: ["rawExcerptRedacted"] } : {}),
  };
}

// ---------------------------------------------------------------------------
// Live status derivation
// ---------------------------------------------------------------------------

interface DerivedStatus {
  readonly status: AgentStatus;
  readonly liveStatus: LiveStatus;
  readonly statusSource: StatusSource;
}

/**
 * OpenCode v2 session_v2 liveness:
 * - `time_archived` set => killed.
 * - `time_idle` null with busy/suspended activity (or recent update) => running.
 * - `time_suspended` newer than `time_idle` => a new turn is active => running.
 * - otherwise => idle.
 *
 * Note: OpenCode sets `time_suspended` alongside `time_busy` when a turn starts (observed on live sessions),
 * so `time_suspended` alone is NOT a kill signal; `time_archived` is.
 */
function deriveOcStatus(row: OcSessionRow, nowMs: number, runningThresholdMs: number): DerivedStatus {
  if (typeof row.time_archived === "number" && row.time_archived > 0) {
    return { status: "killed", liveStatus: "killed", statusSource: "kill-proof" };
  }
  const idle = typeof row.time_idle === "number" ? row.time_idle : undefined;
  const suspended = typeof row.time_suspended === "number" ? row.time_suspended : undefined;
  const busy = typeof row.time_busy === "number" ? row.time_busy : undefined;
  const updated = typeof row.time_updated === "number" ? row.time_updated : undefined;

  let running = false;
  if (idle === undefined) {
    if (busy !== undefined || suspended !== undefined) {
      running = true;
    } else if (updated !== undefined) {
      running = nowMs - updated <= runningThresholdMs;
    }
  } else if (suspended !== undefined && suspended > idle) {
    running = true;
  }

  return running
    ? { status: "active", liveStatus: "running", statusSource: "opencode-db" }
    : { status: "active", liveStatus: "idle", statusSource: "opencode-db" };
}

// ---------------------------------------------------------------------------
// Tree building
// ---------------------------------------------------------------------------

export interface OpencodeTreeBuildOptions {
  readonly maxDepth: number;
  readonly maxNodes: number;
  readonly maxExcerptChars: number;
  readonly runningThresholdMs: number;
  readonly nowMs: number;
}

interface OpencodeTreeBuildResult {
  readonly sessionId: string;
  readonly root: AgentNode;
  readonly index: Map<string, AgentNode>;
  readonly stats: SessionTreeStats;
}

interface SpawnHit {
  readonly toolName: string;
  readonly seq: number;
  readonly ordinal: number;
  readonly data: string;
  readonly description?: string;
}

interface BuildContext {
  readonly opened: OpenedDb;
  readonly opts: OpencodeTreeBuildOptions;
  readonly registry: Map<string, OmaAgentEntry>;
  readonly globalWarnings: ProofWarning[];
  readonly index: Map<string, AgentNode>;
  readonly visited: Set<string>;
  readonly state: { nodeCount: number; maxDepthReached: number; truncatedByLimits: boolean };
  readonly selectSql: string;
  readonly rowCache: Map<string, OcSessionRow | null>;
  readonly spawnCache: Map<string, SpawnHit | null>;
  readonly modelCache: Map<string, string | undefined>;
  readonly messageCountCache: Map<string, number>;
}

function fetchRow(ctx: BuildContext, id: string): OcSessionRow | null {
  const cached = ctx.rowCache.get(id);
  if (cached !== undefined) {
    return cached;
  }
  let row: OcSessionRow | null = null;
  try {
    row = (ctx.opened.db.query(`${ctx.selectSql} WHERE id = ? LIMIT 1`).get(id) as OcSessionRow | null) ?? null;
  } catch (error) {
    if (isSqliteBusyOrLockedError(error)) {
      throw error;
    }
    ctx.globalWarnings.push({
      code: "OPENCODE_DB_QUERY_FAILED",
      message: `Failed to read session ${id}: ${error instanceof Error ? error.message : String(error)}`,
      conversationId: id,
      transcriptPath: ctx.opened.canonicalPath,
    });
    row = null;
  }
  ctx.rowCache.set(id, row);
  return row;
}

function fetchChildrenRows(ctx: BuildContext, parentId: string): OcSessionRow[] {
  try {
    const limit = Math.max(1, Math.min(ctx.opts.maxNodes - ctx.state.nodeCount + 1, ctx.opts.maxNodes + 1));
    return ctx.opened.db
      .query(`${ctx.selectSql} WHERE parent_id = ? ORDER BY COALESCE(time_created, 0) ASC, id ASC LIMIT ?`)
      .all(parentId, limit) as OcSessionRow[];
  } catch (error) {
    if (isSqliteBusyOrLockedError(error)) {
      throw error;
    }
    ctx.globalWarnings.push({
      code: "OPENCODE_DB_QUERY_FAILED",
      message: `Failed to read child sessions: ${error instanceof Error ? error.message : String(error)}`,
      conversationId: parentId,
      transcriptPath: ctx.opened.canonicalPath,
    });
    return [];
  }
}

function latestAssistantModel(ctx: BuildContext, sessionId: string): string | undefined {
  if (ctx.modelCache.has(sessionId)) {
    return ctx.modelCache.get(sessionId);
  }
  let model: string | undefined;
  try {
    const row = ctx.opened.db
      .query(
        "SELECT data FROM session_message WHERE session_id = ? AND type = 'assistant' AND json_extract(data, '$.model.id') IS NOT NULL ORDER BY seq DESC LIMIT 1",
      )
      .get(sessionId) as { data?: unknown } | null;
    if (typeof row?.data === "string") {
      try {
        const parsed = safeJsonParse<{ model?: unknown }>(row.data);
        model = parseModelJson(parsed?.model !== undefined ? JSON.stringify(parsed.model) : undefined);
      } catch {
        model = undefined;
      }
    }
  } catch {
    model = undefined;
  }
  ctx.modelCache.set(sessionId, model);
  return model;
}

function countMessages(ctx: BuildContext, sessionId: string): number {
  if (ctx.messageCountCache.has(sessionId)) {
    return ctx.messageCountCache.get(sessionId)!;
  }
  let count = 0;
  try {
    const row = ctx.opened.db.query("SELECT COUNT(*) AS c FROM session_message WHERE session_id = ?").get(sessionId) as
      | { c?: unknown }
      | null;
    if (typeof row?.c === "number" && Number.isFinite(row.c)) {
      count = row.c;
    }
  } catch {
    count = 0;
  }
  ctx.messageCountCache.set(sessionId, count);
  return count;
}

function findSpawnPart(ctx: BuildContext, parentId: string, childId: string): SpawnHit | null {
  const key = `${parentId}::${childId}`;
  if (ctx.spawnCache.has(key)) {
    return ctx.spawnCache.get(key) ?? null;
  }
  let found: SpawnHit | null = null;
  try {
    const rows = ctx.opened.db
      .query(
        "SELECT p.data AS data, p.ordinal AS ordinal, m.seq AS seq, json_extract(p.data, '$.name') AS tool_name " +
          "FROM session_part p JOIN session_message m ON m.id = p.message_id " +
          "WHERE p.session_id = ? AND p.type = 'tool' AND p.data LIKE ? ESCAPE '\\' " +
          "ORDER BY m.seq ASC, p.ordinal ASC LIMIT ?",
      )
      .all(parentId, likePatternFor(childId), MAX_SPAWN_LOOKUP_ROWS) as Array<{
      data?: unknown;
      ordinal?: unknown;
      seq?: unknown;
      tool_name?: unknown;
    }>;
    let fallback: SpawnHit | null = null;
    for (const row of rows) {
      if (typeof row.data !== "string") {
        continue;
      }
      let parsed: unknown;
      try {
        parsed = safeJsonParse<unknown>(row.data);
      } catch {
        continue;
      }
      if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
        continue;
      }
      const obj = parsed as Record<string, unknown>;
      const state = obj.state !== null && typeof obj.state === "object" ? (obj.state as Record<string, unknown>) : undefined;
      const input =
        state?.input !== null && typeof state?.input === "object" && !Array.isArray(state.input)
          ? (state.input as Record<string, unknown>)
          : obj.input !== null && typeof obj.input === "object" && !Array.isArray(obj.input)
            ? (obj.input as Record<string, unknown>)
            : undefined;
      const toolName =
        typeof obj.name === "string" && obj.name.trim().length > 0
          ? obj.name.trim()
          : typeof row.tool_name === "string" && row.tool_name.trim().length > 0
            ? row.tool_name.trim()
            : "tool";
      const description =
        typeof input?.description === "string" && input.description.trim().length > 0
          ? cleanLabel(input.description, "")
          : undefined;
      const hit: SpawnHit = {
        toolName,
        seq: typeof row.seq === "number" && Number.isFinite(row.seq) ? row.seq : 0,
        ordinal: typeof row.ordinal === "number" && Number.isFinite(row.ordinal) ? row.ordinal : 0,
        data: row.data,
        ...(description !== undefined && description.length > 0 ? { description } : {}),
      };
      if (fallback === null) {
        fallback = hit;
      }
      const inputSessionId = typeof input?.sessionID === "string" ? input.sessionID : undefined;
      // Original spawn call has no sessionID input; follow-up nudges pass sessionID == childId.
      if ((toolName === "subagent" || toolName === "task") && inputSessionId !== childId) {
        found = hit;
        break;
      }
    }
    if (found === null) {
      found = fallback;
    }
  } catch {
    found = null;
  }
  ctx.spawnCache.set(key, found);
  return found;
}

function resolveOmaProof(typeName: string, registry: Map<string, OmaAgentEntry>): OmaAgentTypeProof {
  const registered = registry.get(typeName);
  if (registered !== undefined) {
    const status =
      registered.source === "oma-host"
        ? "oma-registered"
        : registered.source === "workspace"
          ? "workspace-registered"
          : "plugin-registered";
    return {
      typeName,
      status,
      definitionPath: registered.filePath,
      definitionUri: registered.fileUri,
      description: registered.description,
      definitionHash: registered.sha256FileHash,
    };
  }
  return { typeName, status: "unregistered" };
}

function workspaceUriForDirectory(directory: string | null): string[] {
  if (typeof directory !== "string" || directory.trim().length === 0) {
    return [];
  }
  try {
    return [redactSecrets(toFileUri(directory.trim()))];
  } catch {
    return [];
  }
}

function buildNode(
  ctx: BuildContext,
  row: OcSessionRow,
  parentRow: OcSessionRow | undefined,
  depth: number,
  ancestors: readonly ParentLineageEntry[],
): AgentNode {
  ctx.visited.add(row.id);
  ctx.state.nodeCount++;
  if (depth > ctx.state.maxDepthReached) {
    ctx.state.maxDepthReached = depth;
  }

  const isRoot = parentRow === undefined;
  const childRows = fetchChildrenRows(ctx, row.id);

  const agentLabel = typeof row.agent === "string" && row.agent.trim().length > 0 ? row.agent.trim() : undefined;
  const typeName = isRoot ? "orchestrator" : (agentLabel ?? "subagent");
  const kind: AgentNodeKind = isRoot
    ? "orchestrator"
    : childRows.length > 0 || ORCHESTRATOR_NAME_REGEX.test(typeName)
      ? "sub-orchestrator"
      : "subagent";

  const spawn = parentRow !== undefined ? findSpawnPart(ctx, parentRow.id, row.id) : null;
  const defaultRole = isRoot ? "Root Orchestrator" : (spawn?.description ?? typeName);
  const role = cleanLabel(row.title ?? undefined, defaultRole);

  const selfLineageEntry: ParentLineageEntry = {
    conversationId: row.id,
    kind,
    typeName,
    role,
  };
  const parentLineage: readonly ParentLineageEntry[] = [...ancestors, selfLineageEntry];

  const children: AgentNode[] = [];
  for (const childRow of childRows) {
    if (ctx.visited.has(childRow.id)) {
      ctx.globalWarnings.push({
        code: "CYCLE_DETECTED",
        message: `Skipped cyclic reference to session ${childRow.id}`,
        conversationId: row.id,
        transcriptPath: ctx.opened.canonicalPath,
      });
      continue;
    }
    if (depth + 1 > ctx.opts.maxDepth) {
      ctx.state.truncatedByLimits = true;
      ctx.globalWarnings.push({
        code: "MAX_DEPTH_REACHED",
        message: `Stopped recursion at depth ${depth} (maxDepth=${ctx.opts.maxDepth}) for ${childRow.id}`,
        conversationId: childRow.id,
        transcriptPath: ctx.opened.canonicalPath,
      });
      continue;
    }
    if (ctx.state.nodeCount >= ctx.opts.maxNodes) {
      ctx.state.truncatedByLimits = true;
      ctx.globalWarnings.push({
        code: "MAX_NODES_REACHED",
        message: `Stopped recursion at ${ctx.state.nodeCount} nodes (maxNodes=${ctx.opts.maxNodes})`,
        conversationId: childRow.id,
        transcriptPath: ctx.opened.canonicalPath,
      });
      break;
    }
    children.push(buildNode(ctx, childRow, row, depth + 1, parentLineage));
  }

  const derived = deriveOcStatus(row, ctx.opts.nowMs, ctx.opts.runningThresholdMs);
  const resolvedModel = parseModelJson(row.model) ?? latestAssistantModel(ctx, row.id);
  const parentResolvedModel = parentRow ? (parseModelJson(parentRow.model) ?? latestAssistantModel(ctx, parentRow.id)) : undefined;
  const createdAt = isoFromMs(row.time_created);
  const lastSeenAt = isoFromMs(row.time_updated) ?? createdAt;
  const workspaceUris = workspaceUriForDirectory(row.directory);
  const lineCount = countMessages(ctx, row.id);
  const nodeWarnings: ProofWarning[] = [];

  const omaProof: OmaAgentTypeProof = isRoot
    ? { typeName, status: "custom-defined" }
    : resolveOmaProof(typeName, ctx.registry);

  let invocationProof: TranscriptProofRef | undefined;
  if (!isRoot && parentRow !== undefined) {
    if (spawn !== null) {
      invocationProof = makeDbProofRef(
        ctx.opened.canonicalPath,
        ctx.opened.uri,
        spawn.seq + 1,
        spawn.ordinal,
        spawn.data,
        spawn.toolName,
        ctx.opts.maxExcerptChars,
      );
    } else {
      // Fallback anchored in the child's own session row so every OpenCode child still carries a verifiable proof ref.
      const excerpt = JSON.stringify({
        id: row.id,
        parent_id: row.parent_id,
        agent: row.agent,
        title: row.title,
        time_created: row.time_created,
      });
      invocationProof = makeDbProofRef(
        ctx.opened.canonicalPath,
        ctx.opened.uri,
        1,
        0,
        excerpt,
        "session_v2",
        ctx.opts.maxExcerptChars,
      );
    }
  }

  let killProof: TranscriptProofRef | undefined;
  if (derived.liveStatus === "killed") {
    const excerpt = JSON.stringify({
      id: row.id,
      parent_id: row.parent_id,
      time_archived: row.time_archived,
      time_suspended: row.time_suspended,
      time_idle: row.time_idle,
    });
    killProof = makeDbProofRef(
      ctx.opened.canonicalPath,
      ctx.opened.uri,
      1,
      0,
      excerpt,
      "session_v2.archive",
      ctx.opts.maxExcerptChars,
    );
  }

  const statusSource: StatusSource = derived.liveStatus === "killed" ? "kill-proof" : "opencode-db";

  const proof: MetadataProofPacket = {
    conversationId: row.id,
    parentLineage,
    kind,
    status: derived.status,
    liveStatus: derived.liveStatus,
    statusSource,
    typeName,
    role,
    workspaceUris,
    transcriptPath: ctx.opened.canonicalPath,
    transcriptUri: ctx.opened.uri,
    ...(ctx.opened.mtimeIso !== undefined ? { transcriptMtime: ctx.opened.mtimeIso } : {}),
    lineCount,
    depth,
    omaProof,
    warnings: nodeWarnings,
    ...(!isRoot && parentRow !== undefined ? { parentConversationId: parentRow.id } : {}),
    ...(invocationProof !== undefined ? { invocationProof } : {}),
    ...(killProof !== undefined ? { killProof } : {}),
    ...(resolvedModel !== undefined ? { resolvedModel } : {}),
    ...(!isRoot && parentResolvedModel !== undefined ? { parentModel: parentResolvedModel } : {}),
    ...(createdAt !== undefined ? { createdAt } : {}),
    ...(lastSeenAt !== undefined ? { lastSeenAt } : {}),
  };

  const node: AgentNode = {
    conversationId: row.id,
    parentLineage,
    kind,
    status: derived.status,
    liveStatus: derived.liveStatus,
    statusSource,
    typeName,
    role,
    workspaceUris,
    omaProof,
    proof,
    children,
    ...(!isRoot && parentRow !== undefined ? { parentConversationId: parentRow.id } : {}),
    ...(resolvedModel !== undefined ? { resolvedModel } : {}),
    ...(createdAt !== undefined ? { createdAt } : {}),
    ...(lastSeenAt !== undefined ? { lastSeenAt } : {}),
  };

  ctx.index.set(row.id, node);
  return node;
}

function computeStats(root: AgentNode, maxDepthReached: number, truncatedByLimits: boolean): SessionTreeStats {
  let nodeCount = 0;
  let orchestratorCount = 0;
  let subOrchestratorCount = 0;
  let subagentCount = 0;
  let runningCount = 0;
  let idleCount = 0;
  let killedCount = 0;

  const visit = (node: AgentNode): void => {
    nodeCount++;
    if (node.kind === "orchestrator") orchestratorCount++;
    else if (node.kind === "sub-orchestrator") subOrchestratorCount++;
    else subagentCount++;

    if (node.liveStatus === "running") runningCount++;
    else if (node.liveStatus === "killed") killedCount++;
    else idleCount++;

    for (const child of node.children) {
      visit(child);
    }
  };
  visit(root);

  return {
    nodeCount,
    orchestratorCount,
    subOrchestratorCount,
    subagentCount,
    runningCount,
    idleCount,
    killedCount,
    maxDepthReached,
    truncatedByLimits,
  };
}

/**
 * Build the orchestrator tree from the read-only OpenCode SQLite database. A child session ID resolves to its
 * top-level root (walking `parent_id`) while every node in the tree stays addressable in `index`.
 */
export function buildOpencodeTree(
  sessionId: string,
  opencodeDbPath: string,
  opts: OpencodeTreeBuildOptions,
  registry: Map<string, OmaAgentEntry>,
  globalWarnings: ProofWarning[],
): OpencodeTreeBuildResult {
  const opened = openReadonlyDb(opencodeDbPath);
  if (opened === null) {
    throw new Error(`OpenCode database not found or unreadable: ${opencodeDbPath}`);
  }
  try {
    const { db } = opened;
    if (!hasSessionTable(db)) {
      throw new Error("OpenCode database has no session_v2 table");
    }
    const selectSql = buildSessionSelect(db);
    const ctx: BuildContext = {
      opened,
      opts,
      registry,
      globalWarnings,
      index: new Map(),
      visited: new Set(),
      state: { nodeCount: 0, maxDepthReached: 0, truncatedByLimits: false },
      selectSql,
      rowCache: new Map(),
      spawnCache: new Map(),
      modelCache: new Map(),
      messageCountCache: new Map(),
    };

    let requested = fetchRow(ctx, sessionId);
    if (requested === null) {
      throw new Error(`OpenCode session not found: ${sessionId}`);
    }

    // Walk parent_id to the top-level root with cycle protection.
    const walked = new Set<string>([requested.id]);
    let guard = 0;
    while (typeof requested.parent_id === "string" && requested.parent_id.length > 0 && guard < MAX_PARENT_WALK) {
      if (walked.has(requested.parent_id)) {
        globalWarnings.push({
          code: "CYCLE_DETECTED",
          message: `Stopped parent walk at cyclic session ${requested.parent_id}`,
          conversationId: requested.id,
          transcriptPath: opened.canonicalPath,
        });
        break;
      }
      const parent = fetchRow(ctx, requested.parent_id);
      if (parent === null) {
        break;
      }
      walked.add(parent.id);
      requested = parent;
      guard++;
    }

    const rootRow = requested;
    const root = buildNode(ctx, rootRow, undefined, 0, []);
    const stats = computeStats(root, ctx.state.maxDepthReached, ctx.state.truncatedByLimits);
    return { sessionId: rootRow.id, root, index: ctx.index, stats };
  } finally {
    closeDb(opened.db);
  }
}

// ---------------------------------------------------------------------------
// Session listing
// ---------------------------------------------------------------------------

export interface OpencodeListOptions {
  readonly opencodeDbPath?: string;
  readonly maxSessions: number;
  readonly nowMs: number;
  readonly runningThresholdMs: number;
}

/** List OpenCode sessions mapped to SessionSummary (top-level newest first; children flagged `isLikelySubagent`). */
export function listOpencodeSessions(opts: OpencodeListOptions): SessionSummary[] {
  const opened = openReadonlyDb(opts.opencodeDbPath ?? getDefaultOpencodeDbPath());
  if (opened === null) {
    return [];
  }
  try {
    const { db } = opened;
    if (!hasSessionTable(db)) {
      return [];
    }
    const selectSql = buildSessionSelect(db);
    const rows = db.query(`${selectSql} ORDER BY COALESCE(time_updated, time_created, 0) DESC, id ASC`).all() as OcSessionRow[];
    if (rows.length === 0) {
      return [];
    }
    const ids = new Set(rows.map((r) => r.id));
    const childCounts = new Map<string, number>();
    for (const r of rows) {
      if (typeof r.parent_id === "string" && ids.has(r.parent_id)) {
        childCounts.set(r.parent_id, (childCounts.get(r.parent_id) ?? 0) + 1);
      }
    }

    let sizeById = new Map<string, number>();
    try {
      const sizes = db
        .query(
          "SELECT session_id, SUM(bytes) AS bytes FROM (" +
            "SELECT session_id, SUM(LENGTH(data)) AS bytes FROM session_message GROUP BY session_id " +
            "UNION ALL " +
            "SELECT session_id, SUM(LENGTH(data)) AS bytes FROM session_part GROUP BY session_id" +
            ") GROUP BY session_id",
        )
        .all() as Array<{ session_id?: unknown; bytes?: unknown }>;
      sizeById = new Map(
        sizes
          .filter((s): s is { session_id: string; bytes: number } => typeof s.session_id === "string" && typeof s.bytes === "number")
          .map((s) => [s.session_id, s.bytes]),
      );
    } catch {
      sizeById = new Map();
    }

    const isChild = (r: OcSessionRow): boolean =>
      typeof r.parent_id === "string" && r.parent_id.length > 0 && ids.has(r.parent_id);

    rows.sort((a, b) => {
      const aChild = isChild(a);
      const bChild = isChild(b);
      if (aChild !== bChild) {
        return aChild ? 1 : -1;
      }
      const aTime = a.time_updated ?? a.time_created ?? 0;
      const bTime = b.time_updated ?? b.time_created ?? 0;
      if (bTime !== aTime) {
        return bTime - aTime;
      }
      return a.id.localeCompare(b.id);
    });

    const limited = rows.slice(0, Math.max(0, opts.maxSessions));
    return limited.map((r) => {
      const derived = deriveOcStatus(r, opts.nowMs, opts.runningThresholdMs);
      const childCount = childCounts.get(r.id) ?? 0;
      return {
        sessionId: r.id,
        transcriptPath: opened.canonicalPath,
        transcriptUri: opened.uri,
        sizeBytes: sizeById.get(r.id) ?? 0,
        modifiedAt: isoFromMs(r.time_updated) ?? isoFromMs(r.time_created) ?? new Date(0).toISOString(),
        hasChildren: childCount > 0,
        childCount,
        isLikelySubagent: isChild(r),
        liveStatus: derived.liveStatus === "running" ? "running" : "idle",
      };
    });
  } finally {
    closeDb(opened.db);
  }
}

/** Exposed for tests: whether an id is a syntactically valid legacy UUID (helper alias). */
export function isLegacyUuidSession(id: unknown): boolean {
  return isValidUuid(id);
}
