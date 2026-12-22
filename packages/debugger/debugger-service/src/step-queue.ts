import { Database } from "bun:sqlite";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  synthesizeCancelledToolResult,
  type GuardToolResultBlock,
} from "../../../core-model/src/tool-pair-guard.ts";

export type StepMode = "step-over" | "step-into" | "step-out" | "continue";
export type ResumeResolution = "approve" | "deny" | "mutate";

const ALLOWED_RESOLUTIONS = new Set<string>(["approve", "deny", "mutate"]);
const ALLOWED_STEP_MODES = new Set<string>(["step-over", "step-into", "step-out", "continue"]);

export interface PendingStepBreak {
  breakId: string;
  sessionId: string;
  toolName: string;
  toolCallId: string | null;
  stateId: string;
  automatonId: string | null;
  reason: string;
  inputJson: Record<string, unknown>;
  status: "paused" | "approved" | "denied" | "mutated";
  stepMode: StepMode;
  resolutionJson: Record<string, unknown> | null;
  createdAt: string;
  resolvedAt: string | null;
}

export interface StepWaitResult {
  timedOut: boolean;
  break: PendingStepBreak;
  repairedToolResult?: GuardToolResultBlock;
}

/**
 * Track 3: Interactive Live Step-Pause Queue for Humans & Agents.
 * Parks live breakpoint hits in SQLite WAL and supports fail-closed blocking waiters.
 */
export class InteractiveStepQueue {
  private db: Database;
  private ownsDb: boolean;
  private waiters = new Map<
    string,
    Array<{
      resolve: (res: StepWaitResult) => void;
      timer: ReturnType<typeof setTimeout>;
      cleanup?: () => void;
    }>
  >();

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
      CREATE TABLE IF NOT EXISTS pending_step_breaks (
        break_id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL,
        tool_name TEXT NOT NULL,
        tool_call_id TEXT,
        state_id TEXT NOT NULL,
        automaton_id TEXT,
        reason TEXT NOT NULL,
        input_json TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'paused',
        step_mode TEXT NOT NULL DEFAULT 'step-over',
        resolution_json TEXT,
        created_at TEXT NOT NULL,
        resolved_at TEXT
      );
    `);
    const breakColumns = this.db.query("PRAGMA table_info(pending_step_breaks)").all() as Array<{ name: string }>;
    if (!breakColumns.some((column) => column.name === "automaton_id")) {
      this.db.exec("ALTER TABLE pending_step_breaks ADD COLUMN automaton_id TEXT");
    }
    if (!breakColumns.some((column) => column.name === "tool_call_id")) {
      this.db.exec("ALTER TABLE pending_step_breaks ADD COLUMN tool_call_id TEXT");
    }
  }

  private toRow(r: any): PendingStepBreak {
    return {
      breakId: r.break_id,
      sessionId: r.session_id,
      toolName: r.tool_name,
      toolCallId: r.tool_call_id ?? null,
      stateId: r.state_id,
      automatonId: r.automaton_id ?? null,
      reason: r.reason,
      inputJson: JSON.parse(r.input_json),
      status: r.status,
      stepMode: r.step_mode,
      resolutionJson: r.resolution_json ? JSON.parse(r.resolution_json) : null,
      createdAt: r.created_at,
      resolvedAt: r.resolved_at ?? null,
    };
  }

  enqueuePause(input: {
    sessionId: string;
    toolName: string;
    toolCallId?: string | null;
    stateId: string;
    automatonId?: string | null;
    reason: string;
    toolInput: Record<string, unknown>;
    stepMode?: StepMode;
  }): PendingStepBreak {
    const stepMode = input.stepMode ?? "step-over";
    if (!ALLOWED_STEP_MODES.has(String(stepMode))) {
      throw new Error(`Invalid stepMode "${String(stepMode)}" (expected step-over | step-into | step-out | continue)`);
    }
    const breakId = `brk-${crypto.randomBytes(4).toString("hex")}`;
    const now = new Date().toISOString();
    this.db
      .query(
        `INSERT INTO pending_step_breaks
         (break_id, session_id, tool_name, tool_call_id, state_id, automaton_id, reason, input_json, status, step_mode, resolution_json, created_at, resolved_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, 'paused', ?9, NULL, ?10, NULL)`,
      )
      .run(
        breakId,
        input.sessionId,
        input.toolName,
        input.toolCallId ?? null,
        input.stateId,
        input.automatonId ?? null,
        input.reason,
        JSON.stringify(input.toolInput),
        stepMode,
        now,
      );
    return this.getBreak(breakId)!;
  }

  resolveBreak(
    breakId: string,
    resolution: ResumeResolution,
    opts?: { stepMode?: StepMode; mutatedInput?: Record<string, unknown>; note?: string },
  ): PendingStepBreak {
    if (!ALLOWED_RESOLUTIONS.has(String(resolution))) {
      throw new Error(`Invalid resolution "${String(resolution)}" (expected approve | deny | mutate)`);
    }
    const existing = this.getBreak(breakId);
    if (!existing) throw new Error(`Step break ${breakId} not found`);
    if (existing.status !== "paused") {
      throw new Error(`Step break ${breakId} is already resolved (${existing.status})`);
    }
    if (resolution === "mutate" && opts?.mutatedInput !== undefined) {
      if (typeof opts.mutatedInput !== "object" || opts.mutatedInput === null || Array.isArray(opts.mutatedInput)) {
        throw new Error("mutatedInput must be a plain object");
      }
    }
    const now = new Date().toISOString();
    const status = resolution === "approve" ? "approved" : resolution === "deny" ? "denied" : "mutated";
    const stepMode = opts?.stepMode ?? existing.stepMode;
    if (!ALLOWED_STEP_MODES.has(String(stepMode))) {
      throw new Error(`Invalid stepMode "${String(stepMode)}" (expected step-over | step-into | step-out | continue)`);
    }
    const resolutionPayload = {
      resolution,
      stepMode,
      effectiveInput: resolution === "mutate" ? { ...existing.inputJson, ...(opts?.mutatedInput ?? {}) } : existing.inputJson,
      note: opts?.note ?? `${resolution} via ${stepMode}`,
    };

    const update = this.db
      .query(
        `UPDATE pending_step_breaks
         SET status = ?1, step_mode = ?2, resolution_json = ?3, resolved_at = ?4
         WHERE break_id = ?5 AND status = 'paused'`,
      )
      .run(status, stepMode, JSON.stringify(resolutionPayload), now, breakId);
    if (update.changes !== 1) {
      throw new Error(`Step break ${breakId} is already resolved or missing`);
    }

    const resolved = this.getBreak(breakId)!;
    const pending = this.waiters.get(breakId);
    if (pending) {
      this.waiters.delete(breakId);
      for (const w of pending) {
        clearTimeout(w.timer);
        w.cleanup?.();
        w.resolve({ timedOut: false, break: resolved });
      }
    }
    return resolved;
  }

  private synthesizeBreakToolResult(brk: PendingStepBreak, reason: string): GuardToolResultBlock {
    return synthesizeCancelledToolResult(brk.toolCallId || brk.breakId, brk.toolName, reason, brk.inputJson);
  }

  private attachRepairedToolResult(breakId: string, toolResult: GuardToolResultBlock): PendingStepBreak | null {
    const current = this.getBreak(breakId);
    if (!current) return null;
    const resolutionJson = { ...(current.resolutionJson ?? {}), toolResult };
    this.db
      .query("UPDATE pending_step_breaks SET resolution_json = ?1 WHERE break_id = ?2")
      .run(JSON.stringify(resolutionJson), breakId);
    return this.getBreak(breakId);
  }

  waitForResolution(
    breakId: string,
    timeoutMs = 30_000,
    failClosedOnTimeout = true,
    signal?: AbortSignal,
  ): Promise<StepWaitResult> {
    const current = this.getBreak(breakId);
    if (!current) return Promise.reject(new Error(`Step break ${breakId} not found`));
    if (current.status !== "paused") {
      return Promise.resolve({ timedOut: false, break: current });
    }
    const safeTimeout = Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : 30_000;
    const clampedMs = Math.max(50, Math.min(safeTimeout, 240_000));
    return new Promise((resolve) => {
      let settled = false;
      let onAbortHandler: (() => void) | null = null;
      const entry: {
        resolve: (res: StepWaitResult) => void;
        timer: ReturnType<typeof setTimeout>;
        cleanup?: () => void;
      } = {
        resolve,
        timer: setTimeout(() => {
          if (settled) return;
          settled = true;
          entry.cleanup?.();
          const list = this.waiters.get(breakId) ?? [];
          const next = list.filter((x) => x !== entry);
          if (next.length > 0) this.waiters.set(breakId, next);
          else this.waiters.delete(breakId);

          let latest = this.getBreak(breakId) ?? current;
          let repairedToolResult: GuardToolResultBlock | undefined;
          if (failClosedOnTimeout && latest.status === "paused") {
            try {
              latest = this.resolveBreak(breakId, "deny", {
                note: `Fail-closed timeout after ${clampedMs}ms`,
              });
              repairedToolResult = this.synthesizeBreakToolResult(latest, "timeout");
              latest = this.attachRepairedToolResult(breakId, repairedToolResult) ?? latest;
            } catch {
              latest = this.getBreak(breakId) ?? latest;
            }
          }
          resolve({ timedOut: true, break: latest, ...(repairedToolResult ? { repairedToolResult } : {}) });
        }, clampedMs),
      };
      entry.cleanup = () => {
        if (signal && onAbortHandler) {
          signal.removeEventListener("abort", onAbortHandler);
          onAbortHandler = null;
        }
      };
      const onAbort = () => {
        if (settled) return;
        settled = true;
        clearTimeout(entry.timer);
        entry.cleanup?.();
        const list = this.waiters.get(breakId) ?? [];
        const next = list.filter((x) => x !== entry);
        if (next.length > 0) this.waiters.set(breakId, next);
        else this.waiters.delete(breakId);

        let latest = this.getBreak(breakId) ?? current;
        let repairedToolResult: GuardToolResultBlock | undefined;
        if (latest.status === "paused") {
          try {
            latest = this.resolveBreak(breakId, "deny", {
              note: "Caller aborted (fail-closed)",
            });
            repairedToolResult = this.synthesizeBreakToolResult(latest, "aborted");
            latest = this.attachRepairedToolResult(breakId, repairedToolResult) ?? latest;
          } catch {
            latest = this.getBreak(breakId) ?? latest;
          }
        }
        resolve({ timedOut: true, break: latest, ...(repairedToolResult ? { repairedToolResult } : {}) });
      };
      if (signal) {
        if (signal.aborted) {
          onAbort();
          return;
        }
        onAbortHandler = onAbort;
        signal.addEventListener("abort", onAbort, { once: true });
      }
      const list = this.waiters.get(breakId) ?? [];
      list.push(entry);
      this.waiters.set(breakId, list);
    });
  }

  updatePausedBreakStates(automatonId: string, stateId: string): number {
    const result = this.db
      .query("UPDATE pending_step_breaks SET state_id = ?1 WHERE status = 'paused' AND automaton_id = ?2")
      .run(stateId, automatonId);
    return Number(result.changes ?? 0);
  }

  getBreak(breakId: string): PendingStepBreak | null {
    const row = this.db.query("SELECT * FROM pending_step_breaks WHERE break_id = ?1").get(breakId) as any;
    return row ? this.toRow(row) : null;
  }

  listBreaks(onlyPaused = false, limit = 40): PendingStepBreak[] {
    const rows = (
      onlyPaused
        ? this.db
            .query("SELECT * FROM pending_step_breaks WHERE status = 'paused' ORDER BY created_at DESC LIMIT ?1")
            .all(limit)
        : this.db.query("SELECT * FROM pending_step_breaks ORDER BY created_at DESC LIMIT ?1").all(limit)
    ) as any[];
    return rows.map((r) => this.toRow(r));
  }

  close() {
    for (const [breakId, list] of this.waiters) {
      const current = this.getBreak(breakId);
      let repairedToolResult: GuardToolResultBlock | undefined;
      if (current && current.status === "paused") {
        try {
          repairedToolResult = this.synthesizeBreakToolResult(current, "aborted");
        } catch {
          repairedToolResult = undefined;
        }
      }
      const closedBreak = current
        ? {
            ...current,
            status: "denied" as const,
            resolutionJson: {
              resolution: "deny",
              note: "Queue closed (fail-closed)",
              ...(repairedToolResult ? { toolResult: repairedToolResult } : {}),
            },
          }
        : ({ breakId, status: "denied" } as PendingStepBreak);
      for (const w of list) {
        clearTimeout(w.timer);
        w.cleanup?.();
        w.resolve({
          timedOut: true,
          break: closedBreak,
          ...(repairedToolResult ? { repairedToolResult } : {}),
        });
      }
    }
    this.waiters.clear();
    if (this.ownsDb) this.db.close(false);
  }
}
