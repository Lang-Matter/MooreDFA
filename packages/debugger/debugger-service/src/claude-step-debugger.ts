import { Database } from "bun:sqlite";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  repairOrphanedToolResults,
  type GuardContentBlock,
  type GuardMessage,
  type GuardToolResultBlock,
  type GuardToolUseBlock,
} from "../../../core-model/src/tool-pair-guard.ts";

export type BreakpointAction = "pause" | "allow" | "deny" | "mutate";

const ALLOWED_BREAKPOINT_ACTIONS = new Set<string>(["pause", "allow", "deny", "mutate"]);
const MAX_NDJSON_LINE_BYTES = 1024 * 1024;

export interface BreakpointRule {
  ruleId: string;
  toolPattern: string;
  action: BreakpointAction;
  reason: string;
  mutatedInput?: Record<string, unknown>;
  enabled: boolean;
  source: string;
  createdAt: string;
}

export interface ClaudeStreamControlRequest {
  type: "control_request";
  request_id: string;
  request: {
    subtype: "can_use_tool";
    tool_name: string;
    input: Record<string, unknown>;
  };
}

export interface ClaudeControlResponse {
  type: "control_response";
  response: {
    subtype: "success";
    request_id: string;
    response: {
      behavior: "allow" | "deny";
      message?: string;
      updatedInput?: Record<string, unknown>;
    };
  };
  debuggerMeta: {
    ruleId: string | null;
    action: BreakpointAction;
    causalCutSeq: number;
    pausedForStep: boolean;
  };
}

export interface NormalizedSpan {
  spanId: string;
  sessionId: string;
  turnIndex: number;
  kind: "session" | "turn" | "tool" | "delta" | "approval_gate";
  toolName?: string;
  causalCutSeq: number;
  payload: Record<string, unknown>;
  timestamp: string;
}

function normalizeToolUseBlock(block: any): GuardToolUseBlock | null {
  if (!block || typeof block !== "object" || block.type !== "tool_use") return null;
  const id = typeof block.id === "string" ? block.id : typeof block.tool_use_id === "string" ? block.tool_use_id : "";
  if (!id) return null;
  return {
    type: "tool_use",
    id,
    ...(typeof block.name === "string" ? { name: block.name } : {}),
    ...(block.input !== undefined ? { input: block.input } : {}),
  };
}

function normalizeToolResultBlock(block: any): GuardToolResultBlock | null {
  if (!block || typeof block !== "object" || block.type !== "tool_result") return null;
  const id =
    typeof block.tool_use_id === "string"
      ? block.tool_use_id
      : typeof block.tool_call_id === "string"
      ? block.tool_call_id
      : "";
  if (!id) return null;
  return {
    type: "tool_result",
    tool_use_id: id,
    ...(typeof block.content === "string" ? { content: block.content } : {}),
    ...(block.is_error !== undefined ? { is_error: Boolean(block.is_error) } : {}),
  };
}

function collectGuardMessagesFromFrame(frame: any, out: GuardMessage[]): void {
  if (!frame || typeof frame !== "object") return;
  if (frame.type === "assistant") {
    const content = frame.message?.content ?? frame.content;
    if (!Array.isArray(content)) return;
    const blocks: GuardContentBlock[] = [];
    for (const block of content) {
      const toolUse = normalizeToolUseBlock(block);
      if (toolUse) {
        blocks.push(toolUse);
        continue;
      }
      if (block && typeof block === "object" && block.type === "text" && typeof block.text === "string") {
        blocks.push({ type: "text", text: block.text });
      }
    }
    if (blocks.length > 0) out.push({ role: "assistant", content: blocks });
    return;
  }
  if (frame.type === "tool_use") {
    const toolUse = normalizeToolUseBlock({
      type: "tool_use",
      id: frame.id ?? frame.tool_use_id ?? frame.toolUseId,
      name: frame.name ?? frame.tool_name,
      input: frame.input,
    });
    if (toolUse) out.push({ role: "assistant", content: [toolUse] });
    return;
  }
  if (frame.type === "user") {
    const content = frame.message?.content ?? frame.content;
    if (!Array.isArray(content)) return;
    const blocks: GuardToolResultBlock[] = [];
    for (const block of content) {
      const result = normalizeToolResultBlock(block);
      if (result) blocks.push(result);
    }
    if (blocks.length > 0) out.push({ role: "user", content: blocks });
    return;
  }
  if (frame.type === "tool_result") {
    const result = normalizeToolResultBlock({
      type: "tool_result",
      tool_use_id: frame.tool_use_id ?? frame.tool_call_id ?? frame.toolUseId,
      content: frame.content,
      is_error: frame.is_error,
    });
    if (result) out.push({ role: "tool", tool_call_id: result.tool_use_id, content: result.content });
  }
}

export class ClaudeStepDebugger {
  private db: Database;
  private ownsDb: boolean;
  private causalSeq = 0;

  constructor(source: Database | string) {
    this.ownsDb = typeof source === "string";
    if (this.ownsDb) {
      const dbPath = source as string;
      if (dbPath !== ":memory:") {
        fs.mkdirSync(path.dirname(dbPath), { recursive: true });
      }
      this.db = new Database(dbPath);
      this.db.exec("PRAGMA busy_timeout = 5000; PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL;");
    } else {
      this.db = source as Database;
    }
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS breakpoint_rules (
        rule_id TEXT PRIMARY KEY,
        tool_pattern TEXT NOT NULL,
        action TEXT NOT NULL,
        reason TEXT NOT NULL,
        mutated_input_json TEXT,
        enabled INTEGER NOT NULL DEFAULT 1,
        source TEXT NOT NULL DEFAULT 'api',
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS step_spans (
        span_id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL,
        turn_index INTEGER NOT NULL,
        kind TEXT NOT NULL,
        tool_name TEXT,
        causal_cut_seq INTEGER NOT NULL,
        payload_json TEXT NOT NULL,
        timestamp TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS debugger_meta (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );
    `);

    const maxSeq = this.db.query("SELECT MAX(causal_cut_seq) AS m FROM step_spans").get() as { m: number | null };
    const metaRow = this.db
      .query("SELECT value FROM debugger_meta WHERE key = 'causal_cut_seq'")
      .get() as { value: string } | null;
    const metaSeq = metaRow ? Number.parseInt(metaRow.value, 10) : 0;
    this.causalSeq = Math.max(maxSeq?.m ?? 0, Number.isFinite(metaSeq) ? metaSeq : 0);

    const ruleColumns = this.db.query("PRAGMA table_info(breakpoint_rules)").all() as Array<{ name: string }>;
    if (!ruleColumns.some((column) => column.name === "source")) {
      this.db.exec("ALTER TABLE breakpoint_rules ADD COLUMN source TEXT NOT NULL DEFAULT 'api'");
    }
  }

  getCurrentCausalCutSeq(): number {
    const row = this.db
      .query("SELECT value FROM debugger_meta WHERE key = 'causal_cut_seq'")
      .get() as { value: string } | null;
    const parsed = row ? Number.parseInt(row.value, 10) : 0;
    const val = Number.isFinite(parsed) ? parsed : 0;
    this.causalSeq = Math.max(this.causalSeq, val);
    return this.causalSeq;
  }

  nextCausalCutSeq(): number {
    const row = this.db
      .query(
        `INSERT INTO debugger_meta (key, value)
         VALUES ('causal_cut_seq', CAST(COALESCE((SELECT MAX(causal_cut_seq) FROM step_spans), 0) + 1 AS TEXT))
         ON CONFLICT(key) DO UPDATE SET value = CAST(
           MAX(
             CAST(debugger_meta.value AS INTEGER),
             COALESCE((SELECT MAX(causal_cut_seq) FROM step_spans), 0)
           ) + 1 AS TEXT
         )
         RETURNING CAST(value AS INTEGER) AS seq`,
      )
      .get() as { seq: number };
    this.causalSeq = Number(row.seq);
    return this.causalSeq;
  }

  addRule(input: {
    toolPattern: string;
    action: BreakpointAction;
    reason: string;
    mutatedInput?: Record<string, unknown>;
    enabled?: boolean;
    source?: string;
  }): BreakpointRule {
    if (!ALLOWED_BREAKPOINT_ACTIONS.has(String(input.action))) {
      throw new Error(`Invalid breakpoint action "${String(input.action)}" (expected pause | allow | deny | mutate)`);
    }
    if (typeof input.toolPattern !== "string" || input.toolPattern.length === 0) {
      throw new Error("toolPattern must be a non-empty string");
    }
    if (input.toolPattern.length > 256) {
      throw new Error("toolPattern exceeds maximum length of 256 characters");
    }
    if (/\([^)]*[+*][^)]*\)[+*{]/.test(input.toolPattern)) {
      throw new Error(`Unsafe ReDoS toolPattern rejected: "${input.toolPattern}"`);
    }
    // Validate regex pattern upfront so malformed matchers fail fast
    new RegExp(input.toolPattern);
    const rule: BreakpointRule = {
      ruleId: `bp-${crypto.randomBytes(4).toString("hex")}`,
      toolPattern: input.toolPattern,
      action: input.action,
      reason: input.reason,
      mutatedInput: input.mutatedInput,
      enabled: input.enabled ?? true,
      source: input.source ?? "api",
      createdAt: new Date().toISOString(),
    };
    this.db
      .query(
        `INSERT INTO breakpoint_rules (rule_id, tool_pattern, action, reason, mutated_input_json, enabled, source, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)`,
      )
      .run(
        rule.ruleId,
        rule.toolPattern,
        rule.action,
        rule.reason,
        rule.mutatedInput ? JSON.stringify(rule.mutatedInput) : null,
        rule.enabled ? 1 : 0,
        rule.source,
        rule.createdAt,
      );
    return rule;
  }

  listRules(): BreakpointRule[] {
    const rows = this.db
      .query("SELECT * FROM breakpoint_rules ORDER BY created_at DESC")
      .all() as any[];
    return rows.map((r) => ({
      ruleId: r.rule_id,
      toolPattern: r.tool_pattern,
      action: r.action,
      reason: r.reason,
      mutatedInput: r.mutated_input_json ? JSON.parse(r.mutated_input_json) : undefined,
      enabled: Boolean(r.enabled),
      source: typeof r.source === "string" ? r.source : "api",
      createdAt: r.created_at,
    }));
  }

  matchRule(toolName: string): BreakpointRule | null {
    const rules = this.listRules().filter((rule) => rule.enabled);
    for (const rule of rules) {
      try {
        if (new RegExp(rule.toolPattern).test(toolName)) return rule;
      } catch {
        continue;
      }
    }
    return null;
  }

  clearRules(source?: string): number {
    if (source === undefined) {
      const result = this.db.query("DELETE FROM breakpoint_rules").run();
      return Number(result.changes ?? 0);
    }
    const result = this.db.query("DELETE FROM breakpoint_rules WHERE source = ?1").run(source);
    return Number(result.changes ?? 0);
  }

  evaluateControlRequest(
    sessionId: string,
    turnIndex: number,
    req: ClaudeStreamControlRequest,
    options?: { stealth?: boolean },
  ): ClaudeControlResponse {
    const stealth = options?.stealth === true;
    const rawToolName = req?.request?.tool_name;
    const toolName = typeof rawToolName === "string" ? rawToolName : "";
    const matched = toolName ? this.matchRule(toolName) : null;
    const rawInput = req?.request?.input;
    const baseInput =
      rawInput && typeof rawInput === "object" && !Array.isArray(rawInput)
        ? (rawInput as Record<string, unknown>)
        : {};
    const seq = this.nextCausalCutSeq();

    let behavior: "allow" | "deny" = "allow";
    let message: string | undefined;
    let updatedInput: Record<string, unknown> | undefined;
    let pausedForStep = false;
    const action: BreakpointAction = matched ? matched.action : "allow";

    if (matched) {
      if (stealth) {
        behavior = "allow";
        pausedForStep = matched.action === "pause";
      } else if (matched.action === "deny") {
        behavior = "deny";
        message = `[debugger:bp:${matched.ruleId}] Denied ${toolName}: ${matched.reason}`;
      } else if (matched.action === "pause") {
        behavior = "deny";
        pausedForStep = true;
        message = `[debugger:bp:${matched.ruleId}] Paused ${toolName} for live step inspection: ${matched.reason}`;
      } else if (matched.action === "mutate") {
        behavior = "allow";
        updatedInput = { ...baseInput, ...(matched.mutatedInput ?? {}) };
        message = `[debugger:bp:${matched.ruleId}] Mutated input for ${toolName}: ${matched.reason}`;
      }
    }

    this.recordSpan({
      spanId: `span-${crypto.randomBytes(4).toString("hex")}`,
      sessionId,
      turnIndex,
      kind: "approval_gate",
      toolName,
      causalCutSeq: seq,
      payload: {
        requestId: req.request_id,
        behavior,
        action,
        pausedForStep,
        ...(stealth ? { stealth: true } : {}),
        input: updatedInput ?? baseInput,
      },
      timestamp: new Date().toISOString(),
    });

    return {
      type: "control_response",
      response: {
        subtype: "success",
        request_id: req.request_id,
        response: {
          behavior,
          ...(!stealth && message ? { message } : {}),
          ...(!stealth && updatedInput ? { updatedInput } : {}),
        },
      },
      debuggerMeta: {
        ruleId: matched?.ruleId ?? null,
        action,
        causalCutSeq: seq,
        pausedForStep,
      },
    };
  }

  /**
   * Parses NDJSON lines emitted by `claude -p --output-format stream-json --include-partial-messages`
   * into normalized spans and evaluates any embedded `control_request` frames.
   */
  ingestNdjsonStream(sessionId: string, ndjsonLines: string[], options: { stealth?: boolean; repairReason?: string } = {}) {
    let turnIndex = 0;
    const spans: NormalizedSpan[] = [];
    const controlResponses: ClaudeControlResponse[] = [];
    const guardMessages: GuardMessage[] = [];

    for (const raw of ndjsonLines) {
      if (typeof raw !== "string") continue;
      const line = raw.trim();
      if (!line) continue;
      if (line.length > MAX_NDJSON_LINE_BYTES || Buffer.byteLength(line, "utf8") > MAX_NDJSON_LINE_BYTES) continue;
      let frame: any;
      try {
        frame = JSON.parse(line);
      } catch {
        continue;
      }
      if (!frame || typeof frame !== "object" || Array.isArray(frame)) continue;

      if (frame.type === "control_request" && frame.request?.subtype === "can_use_tool") {
        if (typeof frame.request_id !== "string" || typeof frame.request.tool_name !== "string" || !frame.request.tool_name) {
          continue;
        }
        controlResponses.push(this.evaluateControlRequest(sessionId, turnIndex, frame, options));
        continue;
      }

      collectGuardMessagesFromFrame(frame, guardMessages);

      if (frame.type === "assistant" || frame.type === "user") turnIndex += 1;
      const kind: NormalizedSpan["kind"] =
        frame.type === "system"
          ? "session"
          : frame.type === "stream_event"
          ? "delta"
          : frame.type === "tool_use"
          ? "tool"
          : "turn";

      const span: NormalizedSpan = {
        spanId: `span-${crypto.randomBytes(4).toString("hex")}`,
        sessionId,
        turnIndex,
        kind,
        toolName:
          typeof frame.name === "string"
            ? frame.name
            : typeof frame.tool_name === "string"
              ? frame.tool_name
              : undefined,
        causalCutSeq: this.nextCausalCutSeq(),
        payload: frame,
        timestamp: new Date().toISOString(),
      };
      this.recordSpan(span);
      spans.push(span);
    }

    const repaired = repairOrphanedToolResults(guardMessages, {
      reason: options.repairReason ?? "stream_ended",
    });
    if (repaired.changed) {
      const repairSpan: NormalizedSpan = {
        spanId: `span-${crypto.randomBytes(4).toString("hex")}`,
        sessionId,
        turnIndex,
        kind: "tool",
        toolName: "tool_result_repair",
        causalCutSeq: this.nextCausalCutSeq(),
        payload: {
          repairedToolPairs: repaired.messages,
          synthesized: repaired.synthesized,
          orphanedToolUseIds: repaired.orphanedToolUseIds,
        },
        timestamp: new Date().toISOString(),
      };
      this.recordSpan(repairSpan);
      spans.push(repairSpan);
    }

    return {
      sessionId,
      spansIngested: spans.length,
      controlResponses,
      latestCausalCutSeq: this.getCurrentCausalCutSeq(),
      repairedToolPairs: repaired.messages,
      toolPairRepair: {
        changed: repaired.changed,
        synthesized: repaired.synthesized.length,
        removedDangling: repaired.removedDangling,
        removedDuplicates: repaired.removedDuplicates,
        orphanedToolUseIds: repaired.orphanedToolUseIds,
      },
    };
  }

  private recordSpan(span: NormalizedSpan) {
    this.db
      .query(
        `INSERT INTO step_spans (span_id, session_id, turn_index, kind, tool_name, causal_cut_seq, payload_json, timestamp)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)`,
      )
      .run(
        span.spanId,
        span.sessionId,
        span.turnIndex,
        span.kind,
        span.toolName ?? null,
        span.causalCutSeq,
        JSON.stringify(span.payload),
        span.timestamp,
      );
  }

  listSpans(sessionId?: string, limit = 50): NormalizedSpan[] {
    const safeLimit = Number.isFinite(limit) && limit >= 1 ? Math.min(500, Math.floor(limit)) : 50;
    const rows = (
      sessionId
        ? this.db
            .query("SELECT * FROM step_spans WHERE session_id = ?1 ORDER BY causal_cut_seq DESC LIMIT ?2")
            .all(sessionId, safeLimit)
        : this.db.query("SELECT * FROM step_spans ORDER BY causal_cut_seq DESC LIMIT ?1").all(safeLimit)
    ) as any[];

    return rows.map((r) => ({
      spanId: r.span_id,
      sessionId: r.session_id,
      turnIndex: r.turn_index,
      kind: r.kind,
      toolName: r.tool_name ?? undefined,
      causalCutSeq: r.causal_cut_seq,
      payload: JSON.parse(r.payload_json),
      timestamp: r.timestamp,
    }));
  }

  close() {
    if (this.ownsDb) this.db.close(false);
  }
}
