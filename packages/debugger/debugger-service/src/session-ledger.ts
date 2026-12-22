import { Database } from "bun:sqlite";
import { existsSync, mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import {
  DEFAULT_QUAL_ID,
  QUAL_CATALOG,
  WORKFLOW_QUAL_IDS,
  validateQualTargets,
  type QualDefinition,
  type QualTargets,
  type WorkflowQualId,
} from "../../../core-model/src/index.ts";

export interface QualUsageEntry {
  sessionId: string;
  automatonId?: string | null;
  qualId?: string;
  tokensIn?: number;
  tokensOut?: number;
  costUsd?: number;
  durationMs?: number;
  qualityScore?: number | null;
  status?: string;
  createdAt?: string;
}

export interface QualUsageRecord {
  id: number;
  sessionId: string;
  automatonId: string | null;
  qualId: string;
  tokensIn: number;
  tokensOut: number;
  costUsd: number;
  durationMs: number;
  qualityScore: number | null;
  status: string;
  createdAt: string;
}

export interface QualPill {
  id: string;
  label: string;
  shortLabel: string;
  direction: QualDefinition["direction"];
  metricUnit: string;
  active: boolean;
  metricValue: number | null;
  budgetCap: number | null;
}

export interface SessionQualSummary {
  sessionId: string;
  activeQualId: WorkflowQualId;
  activeQual: QualDefinition;
  targets: QualTargets;
  totals: {
    entries: number;
    tokensIn: number;
    tokensOut: number;
    costUsd: number;
    durationMs: number;
    qualityScore: number | null;
  };
  budgetRemaining: {
    maxCostUsd: number | null;
    maxDurationMs: number | null;
    minQualityScore: number | null;
  };
  ceilingBreached: boolean;
  breaches: string[];
  pills: QualPill[];
  entries: QualUsageRecord[];
  recentEntries: QualUsageRecord[];
}

export interface QualSelectionRecord {
  sessionId: string;
  activeQualId: WorkflowQualId;
  targets: QualTargets;
  updatedAt: string;
}

interface LedgerRow {
  id: number;
  session_id: string;
  automaton_id: string | null;
  qual_id: string;
  tokens_in: number;
  tokens_out: number;
  cost_usd: number;
  duration_ms: number;
  quality_score: number | null;
  status: string;
  created_at: string;
}

interface SelectionRow {
  session_id: string;
  active_qual_id: string;
  max_cost_usd: number | null;
  max_duration_ms: number | null;
  min_quality_score: number | null;
  updated_at: string;
}

function qualById(id: string): QualDefinition {
  return QUAL_CATALOG.find((qual) => qual.id === id) ?? QUAL_CATALOG[0]!;
}

function roundMoney(value: number): number {
  return Number(value.toFixed(6));
}

function safeNonNegative(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0;
}

function rowToRecord(row: LedgerRow): QualUsageRecord {
  return {
    id: Number(row.id),
    sessionId: row.session_id,
    automatonId: row.automaton_id,
    qualId: row.qual_id,
    tokensIn: Number(row.tokens_in),
    tokensOut: Number(row.tokens_out),
    costUsd: Number(row.cost_usd),
    durationMs: Number(row.duration_ms),
    qualityScore: row.quality_score === null ? null : Number(row.quality_score),
    status: row.status,
    createdAt: row.created_at,
  };
}

/**
 * SQLite WAL per-session qual selection and budget/cost ledger.
 * Accepts a shared Database handle so the debugger service keeps a single connection.
 */
export class SessionQualLedger {
  private readonly db: Database;
  private readonly ownsDb: boolean;

  constructor(source: Database | string) {
    this.ownsDb = typeof source === "string";
    if (this.ownsDb) {
      const dbPath = resolve(source);
      if (!existsSync(dirname(dbPath))) mkdirSync(dirname(dbPath), { recursive: true });
      this.db = new Database(dbPath);
      this.db.exec("PRAGMA busy_timeout = 250;");
      this.db.exec("PRAGMA journal_mode = WAL;");
      this.db.exec("PRAGMA synchronous = NORMAL;");
      this.db.exec("PRAGMA wal_autocheckpoint = 256;");
    } else {
      this.db = source;
    }
    this.migrate();
  }

  private migrate(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS session_qual_ledger (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        session_id TEXT NOT NULL,
        automaton_id TEXT,
        qual_id TEXT NOT NULL,
        tokens_in INTEGER NOT NULL DEFAULT 0,
        tokens_out INTEGER NOT NULL DEFAULT 0,
        cost_usd REAL NOT NULL DEFAULT 0,
        duration_ms INTEGER NOT NULL DEFAULT 0,
        quality_score REAL,
        status TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_session_qual_ledger_session_created
        ON session_qual_ledger (session_id, created_at DESC);
      CREATE TABLE IF NOT EXISTS session_qual_selection (
        session_id TEXT PRIMARY KEY,
        active_qual_id TEXT NOT NULL,
        max_cost_usd REAL,
        max_duration_ms REAL,
        min_quality_score REAL,
        updated_at TEXT NOT NULL
      );
    `);
  }

  selectQual(sessionId: string, targets: QualTargets): QualSelectionRecord {
    const trimmedSession = typeof sessionId === "string" ? sessionId.trim() : "";
    if (!trimmedSession) throw new Error("sessionId is required");
    const validation = validateQualTargets(targets);
    if (!validation.ok || !validation.targets) {
      throw new Error(validation.errors.join("; ") || "invalid qual targets");
    }
    const normalized = validation.targets;
    const updatedAt = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO session_qual_selection
          (session_id, active_qual_id, max_cost_usd, max_duration_ms, min_quality_score, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(session_id) DO UPDATE SET
           active_qual_id = excluded.active_qual_id,
           max_cost_usd = excluded.max_cost_usd,
           max_duration_ms = excluded.max_duration_ms,
           min_quality_score = excluded.min_quality_score,
           updated_at = excluded.updated_at`,
      )
      .run(
        trimmedSession,
        normalized.activeQualId,
        normalized.maxCostUsd ?? null,
        normalized.maxDurationMs ?? null,
        normalized.minQualityScore ?? null,
        updatedAt,
      );
    return {
      sessionId: trimmedSession,
      activeQualId: normalized.activeQualId,
      targets: normalized,
      updatedAt,
    };
  }

  private readSelection(sessionId: string): QualSelectionRecord | null {
    const row = this.db
      .prepare("SELECT * FROM session_qual_selection WHERE session_id = ?")
      .get(sessionId) as SelectionRow | null;
    if (!row) return null;
    const activeQualId = (WORKFLOW_QUAL_IDS as readonly string[]).includes(row.active_qual_id)
      ? (row.active_qual_id as WorkflowQualId)
      : DEFAULT_QUAL_ID;
    const targets: QualTargets = { activeQualId };
    if (row.max_cost_usd !== null) targets.maxCostUsd = Number(row.max_cost_usd);
    if (row.max_duration_ms !== null) targets.maxDurationMs = Number(row.max_duration_ms);
    if (row.min_quality_score !== null) targets.minQualityScore = Number(row.min_quality_score);
    return {
      sessionId,
      activeQualId,
      targets,
      updatedAt: row.updated_at,
    };
  }

  recordUsage(entry: QualUsageEntry): QualUsageRecord {
    const sessionId = typeof entry?.sessionId === "string" ? entry.sessionId.trim() : "";
    if (!sessionId) throw new Error("sessionId is required");
    const selection = this.readSelection(sessionId);
    const qualId = (entry.qualId ?? selection?.activeQualId ?? DEFAULT_QUAL_ID) as string;
    if (!(WORKFLOW_QUAL_IDS as readonly string[]).includes(qualId)) {
      throw new Error(`unknown qual "${qualId}"; expected one of: ${WORKFLOW_QUAL_IDS.join(", ")}`);
    }
    const createdAt =
      typeof entry.createdAt === "string" && entry.createdAt.trim()
        ? entry.createdAt
        : new Date().toISOString();
    const qualityScore =
      typeof entry.qualityScore === "number" && Number.isFinite(entry.qualityScore)
        ? entry.qualityScore
        : null;
    const result = this.db
      .prepare(
        `INSERT INTO session_qual_ledger
          (session_id, automaton_id, qual_id, tokens_in, tokens_out, cost_usd, duration_ms, quality_score, status, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        sessionId,
        typeof entry.automatonId === "string" && entry.automatonId ? entry.automatonId : null,
        qualId,
        Math.round(safeNonNegative(entry.tokensIn)),
        Math.round(safeNonNegative(entry.tokensOut)),
        safeNonNegative(entry.costUsd),
        Math.round(safeNonNegative(entry.durationMs)),
        qualityScore,
        typeof entry.status === "string" && entry.status.trim() ? entry.status.trim() : "completed",
        createdAt,
      );
    const row = this.db
      .prepare("SELECT * FROM session_qual_ledger WHERE id = ?")
      .get(Number(result.lastInsertRowid)) as LedgerRow;
    return rowToRecord(row);
  }

  listUsage(sessionId: string, limit = 50): QualUsageRecord[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM session_qual_ledger
         WHERE session_id = ?
         ORDER BY created_at DESC, id DESC
         LIMIT ?`,
      )
      .all(sessionId, Math.max(1, Math.min(500, Math.floor(limit)))) as LedgerRow[];
    return rows.map(rowToRecord);
  }

  getSessionSummary(sessionId: string): SessionQualSummary {
    const trimmedSession = typeof sessionId === "string" ? sessionId.trim() : "";
    const selection = trimmedSession ? this.readSelection(trimmedSession) : null;
    const activeQualId = selection?.activeQualId ?? DEFAULT_QUAL_ID;
    const targets: QualTargets = selection?.targets ?? { activeQualId };
    const activeQual = qualById(activeQualId);
    const entries = trimmedSession ? this.listUsage(trimmedSession, 50) : [];
    const totalsRow = trimmedSession
      ? (this.db
          .prepare(
            `SELECT
               COUNT(*) AS entry_count,
               COALESCE(SUM(tokens_in), 0) AS tokens_in,
               COALESCE(SUM(tokens_out), 0) AS tokens_out,
               COALESCE(SUM(cost_usd), 0) AS cost_usd,
               COALESCE(SUM(duration_ms), 0) AS duration_ms
             FROM session_qual_ledger WHERE session_id = ?`,
          )
          .get(trimmedSession) as {
          entry_count: number;
          tokens_in: number;
          tokens_out: number;
          cost_usd: number;
          duration_ms: number;
        })
      : { entry_count: 0, tokens_in: 0, tokens_out: 0, cost_usd: 0, duration_ms: 0 };
    const latestQuality = trimmedSession
      ? (this.db
          .prepare(
            `SELECT quality_score FROM session_qual_ledger
             WHERE session_id = ? AND quality_score IS NOT NULL
             ORDER BY created_at DESC, id DESC LIMIT 1`,
          )
          .get(trimmedSession) as { quality_score: number } | null)
      : null;
    const qualityScore = latestQuality ? Number(latestQuality.quality_score) : null;
    const totalCostUsd = roundMoney(Number(totalsRow.cost_usd));
    const totalDurationMs = Number(totalsRow.duration_ms);

    const breaches: string[] = [];
    if (targets.maxCostUsd !== undefined && totalCostUsd > targets.maxCostUsd) {
      breaches.push("maxCostUsd");
    }
    if (targets.maxDurationMs !== undefined && totalDurationMs > targets.maxDurationMs) {
      breaches.push("maxDurationMs");
    }
    if (
      targets.minQualityScore !== undefined &&
      qualityScore !== null &&
      qualityScore < targets.minQualityScore
    ) {
      breaches.push("minQualityScore");
    }
    const budgetRemaining = {
      maxCostUsd:
        targets.maxCostUsd === undefined ? null : roundMoney(targets.maxCostUsd - totalCostUsd),
      maxDurationMs:
        targets.maxDurationMs === undefined ? null : targets.maxDurationMs - totalDurationMs,
      minQualityScore:
        targets.minQualityScore === undefined
          ? null
          : qualityScore === null
            ? null
            : roundMoney(qualityScore - targets.minQualityScore),
    };
    const pills: QualPill[] = QUAL_CATALOG.map((qual) => {
      const metricValue =
        qual.id === "objective-quality"
          ? qualityScore
          : qual.id === "time-to-delivery"
            ? totalDurationMs
            : totalCostUsd;
      const budgetCap =
        qual.id === "objective-quality"
          ? targets.minQualityScore ?? qual.defaultBudgetCap ?? null
          : qual.id === "time-to-delivery"
            ? targets.maxDurationMs ?? qual.defaultBudgetCap ?? null
            : targets.maxCostUsd ?? qual.defaultBudgetCap ?? null;
      return {
        id: qual.id,
        label: qual.label,
        shortLabel: qual.shortLabel ?? qual.label,
        direction: qual.direction,
        metricUnit: qual.metricUnit ?? "value",
        active: qual.id === activeQualId,
        metricValue,
        budgetCap,
      };
    });

    return {
      sessionId: trimmedSession,
      activeQualId,
      activeQual,
      targets,
      totals: {
        entries: Number(totalsRow.entry_count),
        tokensIn: Number(totalsRow.tokens_in),
        tokensOut: Number(totalsRow.tokens_out),
        costUsd: totalCostUsd,
        durationMs: totalDurationMs,
        qualityScore,
      },
      budgetRemaining,
      ceilingBreached: breaches.length > 0,
      breaches,
      pills,
      entries,
      recentEntries: entries,
    };
  }

  close(): void {
    if (!this.ownsDb) return;
    this.db.close(false);
  }
}
