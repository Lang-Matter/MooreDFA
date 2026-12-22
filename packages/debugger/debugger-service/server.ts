import { Database } from "bun:sqlite";
import crypto from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import {
  cdpInspectUrl,
  type CdpInspectSnapshot,
  type InspectOptions,
} from "../plugins/omc-cdp-visual-debugger/src/cdp-xray-engine.ts";
import {
  auditHooksConfig,
  type HookAuditReport,
} from "../plugins/omc-hook-debugger/src/hook-debugger.ts";
import { probeAllHarnesses, type HarnessProbeResult } from "./src/harness-prober.ts";
import {
  attachHarness,
  clearDiscoveryCache,
  detachHarness,
  discoverHarnesses,
  getAttachedHarnessSync,
  loadAttachedHarness,
} from "./src/harness-discovery.ts";
import { ClaudeStepDebugger } from "./src/claude-step-debugger.ts";
import { runHookWithCausalCut, profileHookWithCausalCut, HookCommandPolicyError } from "./src/hook-breakpoint-bridge.ts";
import { runLiveCdpVisualDiff } from "./src/cdp-visual-diff.ts";
import { cloneAndScoreEffectFrame, inspectClaudeSessionMetadata } from "./src/effect-frame.ts";
import { translateBreakpointRule, type TargetHarness } from "./src/port-adapters.ts";
import { handleSlashBreakpointText } from "./src/slash-breakpoints.ts";
import { StateImageStore } from "./src/state-image-store.ts";
import { AutomatonDebuggerStore } from "./src/nl-automaton-compiler.ts";
import { AutomatonTimeMachine } from "./src/automaton-time-machine.ts";
import { InteractiveStepQueue } from "./src/step-queue.ts";
import { dispatchSymmetricCommand } from "./src/reverse-driver.ts";
import { handleAutomatonAndOmcRoutes, normalizeLocalLoopbackOrigin, parseLimitParam } from "./src/automaton-routes.ts";
import { handleMailboxRoutes } from "./src/mailbox-routes.ts";
import { MailboxStore, defaultMailboxDir } from "../../core-model/src/mailbox.ts";
import {
  HARNESS_KIND_CATALOG,
  LABEL_COMPACTNESS_BUDGETS,
  PLUGINS_ICON_CONTRACT,
  capabilitySummaryForHarnessId,
} from "../../core-model/src/index.ts";
import { UiLivestreamHub, renderLivestreamHtml } from "./src/livestream-hub.ts";
import { HealthSloProbe } from "./src/health-slo-probe.ts";
import { SessionQualLedger } from "./src/session-ledger.ts";
import { EvalRunnerBridge } from "./src/eval-runner-bridge.ts";
import { PiTelemetryEmitter, handlePiTelemetryRequest } from "./src/pi-telemetry.ts";

export interface DefectItem {
  id: string;
  severity: "info" | "warn" | "error" | "critical";
  source: string;
  message: string;
  remediation: string;
}

export interface HandoffTicketInput {
  handoffId?: string;
  loopId?: string;
  iteration?: number;
  fromService?: "service:ide" | "service:debugger";
  toService?: "service:ide" | "service:debugger";
  phase?: string;
  reason?: string;
  targetUrl?: string;
  runLiveCdp?: boolean;
  payload?: Record<string, unknown>;
  createdAt?: string;
}

export interface DebuggerProbeReport {
  probeId: string;
  service: "service:debugger";
  handoffId: string;
  loopId: string;
  iteration: number;
  targetUrl: string;
  harnessesDetected: string[];
  hookAuditSummary: {
    healthy: boolean;
    filesScanned: number;
    totalHooks: number;
    totalMods: number;
    errors: number;
    warnings: number;
    info: number;
  };
  cdpXraySummary: {
    executed: boolean;
    skippedReason?: string;
    snapshotId?: string;
    url?: string;
    title?: string;
    metrics?: {
      nodes: number;
      layoutCount: number;
      recalcStyleCount: number;
      jsHeapUsedMB: number;
      scriptDuration: number;
      taskDuration: number;
    };
    desktopAudit?: CdpInspectSnapshot["desktop"]["audit"];
    compactAudit?: CdpInspectSnapshot["desktop"]["audit"] | null;
    consoleErrorCount?: number;
    pageErrorCount?: number;
    networkRequestCount?: number;
    failedNetworkCount?: number;
    summary?: string;
    error?: string;
  };
  defects: DefectItem[];
  passed: boolean;
  probedAt: string;
}

export interface StoredHandoffRecord {
  handoffId: string;
  loopId: string;
  iteration: number;
  fromService: string;
  toService: string;
  phase: string;
  reason: string;
  targetUrl: string;
  probeId: string;
  passed: boolean;
  defectCount: number;
  createdAt: string;
  ticket: Record<string, unknown>;
  report: DebuggerProbeReport;
}

export interface DebuggerServerOptions {
  port?: number;
  hostname?: string;
  workspaceRoot?: string;
  dbPath?: string;
  publicDir?: string;
  tokenFile?: string;
  telemetryConsent?: boolean;
  /** Optional override for the orchestrators-backlog data directory containing `panel.json`. */
  gobpDataDir?: string;
  /** Optional override for the shared `mailbox_v1` root (default $LANGMATTER_MAILBOX_DIR or ~/.langmatter/mailbox). */
  mailboxDir?: string;
}

export interface RunningDebuggerServer {
  server: ReturnType<typeof Bun.serve>;
  port: number;
  hostname: string;
  url: string;
  sqlitePath: string;
  token: string;
  tokenFile: string;
  sessionCookie: string;
  authHeaders: Record<string, string>;
  telemetry: PiTelemetryEmitter;
  stop: () => void;
}

const SERVICE_ID = "service:debugger" as const;
const HARNESS_DEBUG_ADAPTER_ROUTE_RE = /^\/api\/harnesses\/[^/]+\/debug\/adapter$/;
const CSP_HEADER =
  "default-src 'self'; style-src 'self' 'unsafe-inline'; script-src 'self'; img-src 'self' data: blob:; connect-src 'self' http://127.0.0.1:* http://localhost:*; frame-src 'self' http://127.0.0.1:* http://localhost:*; object-src 'none'; base-uri 'self'; frame-ancestors 'self' http://127.0.0.1:* http://localhost:*";
const STREAM_TICKET_TTL_MS = 30_000;
const SESSION_TOKEN_RE = /^[0-9a-f]{64}$/i;
const SESSION_COOKIE_NAME = "moore_session";
export function assertLoopbackBindHost(hostname: string): string {
  const normalized = String(hostname ?? "").trim().toLowerCase();
  if (normalized === "127.0.0.1" || normalized === "::1") return normalized;
  const err = new Error(
    `Non-loopback bind host "${hostname}" rejected; only 127.0.0.1 or ::1 is permitted`,
  ) as Error & { code: string };
  err.code = "ERR_NON_LOOPBACK_BIND";
  throw err;
}

function cspHeaderForNonce(nonce?: string): string {
  if (!nonce) return CSP_HEADER;
  return CSP_HEADER.replace("script-src 'self'", `script-src 'self' 'nonce-${nonce}'`);
}

function generateSessionToken(): string {
  return crypto.randomBytes(32).toString("hex");
}

function sha256Digest(value: string): Buffer {
  return crypto.createHash("sha256").update(value, "utf8").digest();
}

function verifyBearerToken(req: Request, expectedToken: string): boolean {
  const header = req.headers.get("authorization");
  if (!header) return false;
  const match = /^Bearer\s+(\S+)\s*$/i.exec(header);
  if (!match) return false;
  const provided = match[1]!;
  if (!SESSION_TOKEN_RE.test(provided)) return false;
  return crypto.timingSafeEqual(sha256Digest(provided.toLowerCase()), sha256Digest(expectedToken));
}

function writeSessionTokenFile(tokenFile: string, token: string): void {
  mkdirSync(dirname(tokenFile), { recursive: true });
  writeFileSync(tokenFile, `${token}\n`, { encoding: "utf8", mode: 0o600 });
  chmodSync(tokenFile, 0o600);
}

function sessionCookieHeader(token: string): string {
  return `${SESSION_COOKIE_NAME}=${token}; HttpOnly; SameSite=Strict; Path=/`;
}

function sessionCookieValue(cookieHeader: string | null): string | null {
  if (!cookieHeader) return null;
  const values: string[] = [];
  for (const part of cookieHeader.split(";")) {
    const idx = part.indexOf("=");
    if (idx < 0) continue;
    if (part.slice(0, idx).trim() === SESSION_COOKIE_NAME) values.push(part.slice(idx + 1).trim());
  }
  return values.length === 1 ? values[0]! : null;
}

function isSameOriginLoopbackRequest(req: Request, hostHeader: string): boolean {
  const origin = req.headers.get("origin");
  if (!origin) return true;
  const canonical = normalizeLocalLoopbackOrigin(origin);
  const expected = normalizeLocalLoopbackOrigin(`http://${hostHeader}`);
  return canonical !== null && expected !== null && canonical === expected;
}

function verifySessionCookie(req: Request, expectedToken: string, hostHeader: string): boolean {
  if (!isAllowedHostHeader(hostHeader) || !isSameOriginLoopbackRequest(req, hostHeader)) return false;
  const provided = sessionCookieValue(req.headers.get("cookie"));
  if (!provided || !SESSION_TOKEN_RE.test(provided)) return false;
  return crypto.timingSafeEqual(sha256Digest(provided.toLowerCase()), sha256Digest(expectedToken));
}

function isLoopbackOrigin(req: Request): boolean {
  const origin = req.headers.get("origin");
  if (!origin) return true;
  return normalizeLocalLoopbackOrigin(origin) !== null;
}

const LOOPBACK_HOST_RE = /^(127\.0\.0\.1|localhost|\[::1\])(?::([1-9]\d{0,4}))?$/i;

function isAllowedHostHeader(hostHeader: string): boolean {
  const trimmed = hostHeader.trim();
  const loopMatch = LOOPBACK_HOST_RE.exec(trimmed);
  if (!loopMatch) return false;
  if (loopMatch[2] !== undefined) {
    const portNum = Number(loopMatch[2]);
    return Number.isInteger(portNum) && portNum >= 1 && portNum <= 65535;
  }
  return true;
}

function strictCorsHeaders(req: Request): Record<string, string> {
  const origin = req.headers.get("origin");
  const canonicalOrigin = origin ? normalizeLocalLoopbackOrigin(origin) : null;
  if (canonicalOrigin) {
    return {
      "Access-Control-Allow-Origin": canonicalOrigin,
      "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
      "Access-Control-Allow-Headers": "content-type, authorization",
      "Vary": "Origin",
    };
  }
  return {
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "content-type, authorization",
    "Vary": "Origin",
  };
}

function clampCdpTimeoutMs(raw: unknown, fallback = 15_000): number {
  const num = typeof raw === "number" ? raw : Number(raw);
  if (!Number.isFinite(num)) return fallback;
  return Math.max(1_000, Math.min(60_000, Math.round(num)));
}

const FAVICON_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">
  <rect width="64" height="64" rx="14" fill="#161513"/>
  <circle cx="32" cy="32" r="21" fill="none" stroke="#D47A58" stroke-width="3.5"/>
  <circle cx="32" cy="32" r="10" fill="none" stroke="#6EB292" stroke-width="3"/>
  <circle cx="32" cy="32" r="3.5" fill="#E2B474"/>
  <line x1="32" y1="6" x2="32" y2="16" stroke="#D47A58" stroke-width="3" stroke-linecap="round"/>
  <line x1="32" y1="48" x2="32" y2="58" stroke="#D47A58" stroke-width="3" stroke-linecap="round"/>
  <line x1="6" y1="32" x2="16" y2="32" stroke="#D47A58" stroke-width="3" stroke-linecap="round"/>
  <line x1="48" y1="32" x2="58" y2="32" stroke="#D47A58" stroke-width="3" stroke-linecap="round"/>
</svg>`;

function normalizePosix(p: string): string {
  return p.replace(/\\/g, "/");
}

function isPathInside(parent: string, child: string): boolean {
  const rel = relative(parent, child);
  return rel !== "" && !rel.startsWith("..") && !isAbsolute(rel);
}

function makeId(prefix: string): string {
  const ts = Date.now().toString(36);
  const rand = Math.random().toString(36).slice(2, 8);
  return `${prefix}-${ts}-${rand}`;
}

function strictJsonResponse(
  req: Request,
  data: unknown,
  status = 200,
  extraHeaders?: Record<string, string>,
): Response {
  return new Response(JSON.stringify(data, null, 2), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      ...strictCorsHeaders(req),
      ...(extraHeaders ?? {}),
    },
  });
}

// Domain adapters wrapping the debugger plugins directly
export function auditWorkspaceHooks(workspaceRoot: string): HookAuditReport {
  return auditHooksConfig(workspaceRoot);
}

export async function captureCdpXray(
  url: string,
  options: {
    viewport?: { width: number; height: number };
    includeCompact?: boolean;
    timeoutMs?: number;
    dbPath?: string;
  } = {},
): Promise<CdpInspectSnapshot> {
  const inspectOpts: InspectOptions = {
    desktopViewport: options.viewport ?? { width: 1280, height: 800 },
    includeCompact: options.includeCompact ?? true,
    timeoutMs: options.timeoutMs ?? 15_000,
    persist: false,
    dbPath: options.dbPath,
  };
  return await cdpInspectUrl(url, inspectOpts);
}

class DebuggerRepository {
  private readonly db: Database;
  private readonly ownsDb: boolean;
  public readonly dbPath: string;

  constructor(dbPath: string, sharedDb?: Database) {
    this.dbPath = resolve(dbPath);
    if (sharedDb) {
      this.ownsDb = false;
      this.db = sharedDb;
    } else {
      this.ownsDb = true;
      const dir = dirname(this.dbPath);
      if (!existsSync(dir)) {
        mkdirSync(dir, { recursive: true });
      }
      this.db = new Database(this.dbPath);
      this.db.exec("PRAGMA busy_timeout = 5000;");
      this.db.exec("PRAGMA journal_mode = WAL;");
      this.db.exec("PRAGMA synchronous = NORMAL;");
      this.db.exec("PRAGMA foreign_keys = ON;");
    }
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS probe_runs (
        id TEXT PRIMARY KEY,
        probed_at TEXT NOT NULL,
        duration_ms REAL NOT NULL DEFAULT 0,
        detected_count INTEGER NOT NULL DEFAULT 0,
        harnesses_json TEXT NOT NULL,
        payload_json TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_probe_runs_probed_at ON probe_runs(probed_at DESC);

      CREATE TABLE IF NOT EXISTS handoff_tickets (
        handoff_id TEXT PRIMARY KEY,
        loop_id TEXT NOT NULL,
        iteration INTEGER NOT NULL,
        from_service TEXT NOT NULL,
        to_service TEXT NOT NULL,
        phase TEXT NOT NULL,
        reason TEXT NOT NULL,
        target_url TEXT NOT NULL,
        probe_id TEXT NOT NULL,
        passed INTEGER NOT NULL,
        defect_count INTEGER NOT NULL,
        ticket_json TEXT NOT NULL,
        report_json TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_handoff_tickets_created_at ON handoff_tickets(created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_handoff_tickets_loop ON handoff_tickets(loop_id, iteration DESC);
    `);
  }

  saveProbeRun(probe: HarnessProbeResult): string {
    const id = makeId("probe");
    const stmt = this.db.query(`
      INSERT INTO probe_runs (id, probed_at, duration_ms, detected_count, harnesses_json, payload_json)
      VALUES ($id, $probed_at, $duration_ms, $detected_count, $harnesses_json, $payload_json)
    `);
    stmt.run({
      $id: id,
      $probed_at: probe.probedAt,
      $duration_ms: probe.durationMs,
      $detected_count: probe.harnessesDetected.length,
      $harnesses_json: JSON.stringify(probe.harnessesDetected),
      $payload_json: JSON.stringify(probe),
    });
    return id;
  }

  saveHandoffAndReport(
    ticket: Record<string, unknown>,
    report: DebuggerProbeReport,
    probeRun: HarnessProbeResult,
  ): void {
    const tx = this.db.transaction(() => {
      const insertProbe = this.db.query(`
        INSERT OR REPLACE INTO probe_runs (id, probed_at, duration_ms, detected_count, harnesses_json, payload_json)
        VALUES ($id, $probed_at, $duration_ms, $detected_count, $harnesses_json, $payload_json)
      `);
      insertProbe.run({
        $id: report.probeId,
        $probed_at: report.probedAt,
        $duration_ms: probeRun.durationMs,
        $detected_count: probeRun.harnessesDetected.length,
        $harnesses_json: JSON.stringify(probeRun.harnessesDetected),
        $payload_json: JSON.stringify(probeRun),
      });

      const insertHandoff = this.db.query(`
        INSERT OR REPLACE INTO handoff_tickets (
          handoff_id, loop_id, iteration, from_service, to_service,
          phase, reason, target_url, probe_id, passed, defect_count,
          ticket_json, report_json, created_at
        ) VALUES (
          $handoff_id, $loop_id, $iteration, $from_service, $to_service,
          $phase, $reason, $target_url, $probe_id, $passed, $defect_count,
          $ticket_json, $report_json, $created_at
        )
      `);
      insertHandoff.run({
        $handoff_id: report.handoffId,
        $loop_id: report.loopId,
        $iteration: report.iteration,
        $from_service: String(ticket.fromService || "service:ide"),
        $to_service: String(ticket.toService || SERVICE_ID),
        $phase: String(ticket.phase || "DEBUGGER_PROBE"),
        $reason: String(ticket.reason || "Automated dev-loop verification probe"),
        $target_url: report.targetUrl,
        $probe_id: report.probeId,
        $passed: report.passed ? 1 : 0,
        $defect_count: report.defects.length,
        $ticket_json: JSON.stringify(ticket),
        $report_json: JSON.stringify(report),
        $created_at: String(ticket.createdAt || report.probedAt),
      });
    });
    tx();
  }

  listHandoffs(limit = 50): StoredHandoffRecord[] {
    const safeLimit = Math.max(1, Math.min(200, Math.floor(limit)));
    const rows = this.db
      .query(
        `SELECT handoff_id, loop_id, iteration, from_service, to_service,
                phase, reason, target_url, probe_id, passed, defect_count,
                ticket_json, report_json, created_at
         FROM handoff_tickets
         ORDER BY rowid DESC
         LIMIT $limit`,
      )
      .all({ $limit: safeLimit }) as Array<Record<string, unknown>>;

    return rows.map((row) => ({
      handoffId: String(row.handoff_id),
      loopId: String(row.loop_id),
      iteration: Number(row.iteration),
      fromService: String(row.from_service),
      toService: String(row.to_service),
      phase: String(row.phase),
      reason: String(row.reason),
      targetUrl: String(row.target_url),
      probeId: String(row.probe_id),
      passed: Number(row.passed) === 1,
      defectCount: Number(row.defect_count),
      createdAt: String(row.created_at),
      ticket: JSON.parse(String(row.ticket_json)) as Record<string, unknown>,
      report: JSON.parse(String(row.report_json)) as DebuggerProbeReport,
    }));
  }

  close(): void {
    if (this.ownsDb) this.db.close();
  }
}

function loadFederationMetadata(workspaceRoot: string, port: number): Record<string, unknown> {
  const registryPath = join(workspaceRoot, "federation", "registry.json");
  const schemaPath = join(workspaceRoot, "federation", "wire-contract.schema.json");

  let registry: Record<string, unknown> | null = null;
  let schemaId = "https://workflow-automaton-studio.local/schemas/wire-contract.v1.json";

  if (existsSync(registryPath)) {
    try {
      registry = JSON.parse(readFileSync(registryPath, "utf8")) as Record<string, unknown>;
    } catch {
      registry = null;
    }
  }
  if (existsSync(schemaPath)) {
    try {
      const schema = JSON.parse(readFileSync(schemaPath, "utf8")) as Record<string, unknown>;
      if (typeof schema.$id === "string") schemaId = schema.$id;
    } catch {
      // keep default schemaId
    }
  }

  const services = Array.isArray(registry?.services)
    ? (registry!.services as Array<Record<string, unknown>>)
    : [];
  const selfEntry = services.find((s) => s.id === SERVICE_ID) ?? null;
  const peers = services.filter((s) => s.id !== SERVICE_ID);

  return {
    id: SERVICE_ID,
    name: selfEntry?.name ?? "Multi-Harness Agentic Debugger",
    role: selfEntry?.role ?? "cdp-visual-xray-hook-and-harness-debugger",
    schemaVersion: registry?.schemaVersion ?? "1.0.0",
    architecture: registry?.architecture ?? "strict-microservices-soft-linked",
    wireContractId: schemaId,
    port,
    baseUrl: `http://127.0.0.1:${port}`,
    couplingPolicy: registry?.couplingPolicy ?? {
      allowCrossServiceCodeImports: false,
      transport: ["http-json", "sse", "mcp-stdio", "fs-state-read-only"],
      independentCodebases: true,
    },
    endpoints: {
      cockpit: "GET /",
      health: "GET /api/health",
      manifest: "GET /api/federation/manifest",
      harnessesProbe: "GET /api/harnesses/probe",
      harnessesDiscover: "GET /api/harnesses/discover",
      harnessAttach: "POST /api/harnesses/attach",
      harnessDetach: "POST /api/harnesses/detach",
      hooksAudit: "GET /api/hooks/audit",
      cdpXray: "POST /api/cdp/xray",
      devLoopInspect: "POST /api/probe/dev-loop",
      handoffHistory: "GET /api/handoffs",
    },
    traceHierarchy: ["session", "turn", "item/tool", "delta"],
    peers: peers.map((p) => ({
      id: p.id,
      name: p.name,
      baseUrl: p.baseUrl,
      healthPath: p.healthPath,
    })),
  };
}

function summarizeCdpSnapshot(snapshot: CdpInspectSnapshot): DebuggerProbeReport["cdpXraySummary"] {
  const failedNetworkCount = snapshot.networkRequests.filter(
    (r) => r.failed || (typeof r.status === "number" && r.status >= 400),
  ).length;
  return {
    executed: true,
    snapshotId: snapshot.id,
    url: snapshot.url,
    title: snapshot.title,
    metrics: {
      nodes: snapshot.metrics.nodes,
      layoutCount: snapshot.metrics.layoutCount,
      recalcStyleCount: snapshot.metrics.recalcStyleCount,
      jsHeapUsedMB: Number((snapshot.metrics.jsHeapUsedSize / 1048576).toFixed(2)),
      scriptDuration: snapshot.metrics.scriptDuration,
      taskDuration: snapshot.metrics.taskDuration,
    },
    desktopAudit: snapshot.desktop.audit,
    compactAudit: snapshot.compact?.audit ?? null,
    consoleErrorCount: snapshot.consoleErrors.length,
    pageErrorCount: snapshot.pageErrors.length,
    networkRequestCount: snapshot.networkRequests.length,
    failedNetworkCount,
    summary: snapshot.summary,
  };
}

function collectDefects(
  harnessProbe: HarnessProbeResult,
  hookAudit: HookAuditReport,
  cdpSnapshot: CdpInspectSnapshot | null,
  cdpError: string | null,
): DefectItem[] {
  const defects: DefectItem[] = [];
  let seq = 1;
  const nextId = (prefix: string) => `${prefix}-${seq++}`;

  for (const finding of hookAudit.findings) {
    defects.push({
      id: nextId("hook"),
      severity: finding.severity === "error" ? "error" : finding.severity === "warning" ? "warn" : "info",
      source: "hook-debugger",
      message: `[${finding.code}] ${finding.file} (${finding.location}): ${finding.message}`,
      remediation:
        finding.code === "MISSING_HOOK_SCRIPT"
          ? "Create or restore the referenced hook script path, or remove the stale hook entry."
          : finding.code === "MOD_MISSING_CATCH_HANDLER"
            ? "Add a fail-closed .catch(...) handler to every gating Mod hook."
            : "Review hook configuration in .claude/settings.json or plugins/*/hooks/hooks.json.",
    });
  }

  for (const coreId of ["claude", "codex"] as const) {
    if (!harnessProbe.harnesses[coreId].detected) {
      defects.push({
        id: nextId("harness"),
        severity: "warn",
        source: "harness-prober",
        message: `Core harness "${coreId}" was not detected on PATH.`,
        remediation: `Verify "${coreId}" CLI installation and PATH availability before running multi-harness loops.`,
      });
    }
  }

  if (cdpError) {
    defects.push({
      id: nextId("cdp"),
      severity: "error",
      source: "cdp-xray",
      message: `Live CDP Visual X-Ray failed: ${cdpError}`,
      remediation: "Confirm targetUrl is reachable and Chromium/Playwright is available for CDP inspection.",
    });
  } else if (cdpSnapshot) {
    if (cdpSnapshot.pageErrors.length > 0) {
      defects.push({
        id: nextId("cdp-pageerr"),
        severity: "error",
        source: "cdp-xray",
        message: `Detected ${cdpSnapshot.pageErrors.length} uncaught page error(s): ${cdpSnapshot.pageErrors.slice(0, 2).join("; ")}`,
        remediation: "Fix uncaught runtime exceptions on the target page and re-run CDP X-Ray.",
      });
    }

    const consoleHardErrors = cdpSnapshot.consoleErrors.filter(
      (e) => e.level === "error" || e.level === "exception",
    );
    if (consoleHardErrors.length > 0) {
      defects.push({
        id: nextId("cdp-console"),
        severity: "error",
        source: "cdp-xray",
        message: `Detected ${consoleHardErrors.length} console/runtime error(s): ${consoleHardErrors[0]?.text.slice(0, 120)}`,
        remediation: "Resolve browser console errors and failed asset/API requests.",
      });
    }

    if (cdpSnapshot.desktop.audit.overflowOffenders > 0) {
      defects.push({
        id: nextId("cdp-overflow-desktop"),
        severity: "warn",
        source: "cdp-xray",
        message: `Desktop viewport (1280x800) reported ${cdpSnapshot.desktop.audit.overflowOffenders} horizontal overflow offender(s).`,
        remediation: "Constrain container widths and apply min-width: 0 / overflow wrapping.",
      });
    }

    if (cdpSnapshot.compact && cdpSnapshot.compact.audit.overflowOffenders > 0) {
      defects.push({
        id: nextId("cdp-overflow-compact"),
        severity: "warn",
        source: "cdp-xray",
        message: `Compact viewport (420x720) reported ${cdpSnapshot.compact.audit.overflowOffenders} horizontal overflow offender(s).`,
        remediation: "Stack grid columns responsively below 640px so there is zero horizontal overflow.",
      });
    }

    if (cdpSnapshot.desktop.audit.lowContrastRisks > 0) {
      defects.push({
        id: nextId("cdp-contrast"),
        severity: "warn",
        source: "cdp-xray",
        message: `Desktop viewport flagged ${cdpSnapshot.desktop.audit.lowContrastRisks} WCAG low-contrast text element(s).`,
        remediation: "Increase foreground/background luminance contrast to >= 4.5:1 for normal text.",
      });
    }

    if (cdpSnapshot.desktop.audit.smallHitTargets > 0) {
      defects.push({
        id: nextId("cdp-hits"),
        severity: "info",
        source: "cdp-xray",
        message: `Detected ${cdpSnapshot.desktop.audit.smallHitTargets} interactive control(s) smaller than 24x24px.`,
        remediation: "Increase button/link padding to ensure comfortable >= 24px (ideally 32px+) hit targets.",
      });
    }
  }

  return defects;
}

export function startDebuggerServer(options: DebuggerServerOptions = {}): RunningDebuggerServer {
  const workspaceRoot = resolve(options.workspaceRoot ?? join(import.meta.dir, ".."));
  const publicDir = resolve(options.publicDir ?? join(import.meta.dir, "public"));
  const dbPath = resolve(
    options.dbPath ?? process.env.DEBUGGER_DB_PATH ?? join(import.meta.dir, "data", "debugger.sqlite"),
  );
  const dataDir = dirname(dbPath);
  const requestedPort =
    options.port !== undefined ? options.port : Number(process.env.DEBUGGER_PORT || 4129);
  const hostname = assertLoopbackBindHost(options.hostname ?? process.env.DEBUGGER_HOST ?? "127.0.0.1");
  const bindHostLabel = hostname === "::1" ? "[::1]" : hostname;

  const dbDir = dirname(dbPath);
  if (!existsSync(dbDir)) {
    mkdirSync(dbDir, { recursive: true });
  }
  const sessionToken = generateSessionToken();
  const tokenFile = resolve(
    options.tokenFile ?? process.env.DEBUGGER_TOKEN_FILE ?? join(dataDir, "session-token"),
  );
  writeSessionTokenFile(tokenFile, sessionToken);
  const authHeaders: Record<string, string> = { Authorization: `Bearer ${sessionToken}` };
  const telemetry = new PiTelemetryEmitter({
    filePath: join(dataDir, "pi-telemetry.jsonl"),
    ...(options.telemetryConsent !== undefined ? { consent: options.telemetryConsent } : {}),
  });
  const streamTickets = new Map<string, number>();
  const issueStreamTicket = (): { ticket: string; expiresAt: number } => {
    const now = Date.now();
    for (const [key, expiresAt] of streamTickets) {
      if (expiresAt <= now) streamTickets.delete(key);
    }
    if (streamTickets.size >= 128) {
      const oldest = streamTickets.keys().next().value;
      if (oldest) streamTickets.delete(oldest);
    }
    const ticket = crypto.randomBytes(32).toString("base64url");
    const expiresAt = now + STREAM_TICKET_TTL_MS;
    streamTickets.set(ticket, expiresAt);
    return { ticket, expiresAt };
  };
  const consumeStreamTicket = (ticket: string): boolean => {
    if (!ticket) return false;
    const expiresAt = streamTickets.get(ticket);
    if (expiresAt === undefined) return false;
    streamTickets.delete(ticket);
    return expiresAt > Date.now();
  };
  // One shared connection for every store in this process (avoids 5 handles and
  // uncheckpointed WAL buildup on the same SQLite file).
  const sharedDb = new Database(dbPath);
  sharedDb.exec("PRAGMA busy_timeout = 250;");
  sharedDb.exec("PRAGMA journal_mode = WAL;");
  sharedDb.exec("PRAGMA synchronous = NORMAL;");
  sharedDb.exec("PRAGMA wal_autocheckpoint = 256;");
  sharedDb.exec("PRAGMA foreign_keys = ON;");
  const repo = new DebuggerRepository(dbPath, sharedDb);
  const stepDebugger = new ClaudeStepDebugger(sharedDb);
  const automatonStore = new AutomatonDebuggerStore(sharedDb);
  const mailboxStore = MailboxStore.open(options.mailboxDir ?? defaultMailboxDir());
  const timeMachine = new AutomatonTimeMachine(sharedDb);
  const stepQueue = new InteractiveStepQueue(sharedDb);
  const stateImages = new StateImageStore(sharedDb);
  const sessionLedger = new SessionQualLedger(sharedDb);
  const evalRunnerBridge = new EvalRunnerBridge();
  const livestreamHub = new UiLivestreamHub(publicDir);
  const sloProbe = new HealthSloProbe(() => ({
    sseClients: livestreamHub.clientCount,
    sseEvictions: livestreamHub.evictionCount,
  }));
  const startedAtMs = Date.now();

  let actualPort = requestedPort;

  type GobpToolResult = {
    readonly isError?: boolean;
    readonly content?: Array<{ readonly type: string; readonly text?: string }>;
    readonly structuredContent?: Record<string, unknown>;
    readonly [key: string]: unknown;
  };
  let gobpCallTool: ((name: string, args?: Record<string, unknown>) => Promise<GobpToolResult>) | null = null;
  let gobpInitPromise: Promise<(name: string, args?: Record<string, unknown>) => Promise<GobpToolResult>> | null = null;
  const getGobpCallTool = () => {
    if (gobpCallTool) return Promise.resolve(gobpCallTool);
    if (!gobpInitPromise) {
      gobpInitPromise = (async () => {
        const mod = await import("../../orchestrators-backlog/src/server.ts");
        const created = mod.createGobpServer({
          ...(options.gobpDataDir ? { dataDir: options.gobpDataDir } : {}),
        });
        gobpCallTool = created.callTool;
        return created.callTool;
      })().catch((err) => {
        gobpInitPromise = null;
        throw err;
      });
    }
    return gobpInitPromise;
  };

  const server = Bun.serve({
    port: requestedPort,
    hostname,
    idleTimeout: 255,
    async fetch(req: Request): Promise<Response> {
      const hostHeader = req.headers.get("host");
      if (!hostHeader || !isAllowedHostHeader(hostHeader)) {
        sloProbe.recordZeroToleranceViolation();
        return strictJsonResponse(req, { ok: false, error: "Loopback Host header required" }, 403);
      }

      const url = new URL(req.url);
      const path = url.pathname;

      const isMooreApiPreflight =
        path.startsWith("/api/automaton/") ||
        path.startsWith("/api/program/") ||
        path.startsWith("/api/moore/") ||
        path.startsWith("/api/reverse/") ||
        path.startsWith("/api/omc/") ||
        path === "/api/stealth" ||
        path.startsWith("/api/quals") ||
        path.startsWith("/api/sessions/") ||
        path.startsWith("/api/panels/") ||
        path.startsWith("/api/evals/") ||
        path.startsWith("/api/forks") ||
        path.startsWith("/api/images") ||
        path.startsWith("/api/c4") ||
        path.startsWith("/api/simple-mode") ||
        path.startsWith("/api/control-icons") ||
        path.startsWith("/api/harnesses/debug/") ||
        path.startsWith("/api/telemetry/") ||
        path.startsWith("/api/mailbox") ||
        HARNESS_DEBUG_ADAPTER_ROUTE_RE.test(path) ||
        path.startsWith("/api/step/");

      if (req.method === "OPTIONS" && !isMooreApiPreflight) {
        const preflightHeaders: Record<string, string> = {
          ...strictCorsHeaders(req),
          "Vary": "Origin, Access-Control-Request-Method, Access-Control-Request-Headers",
        };
        if (!isLoopbackOrigin(req)) {
          return new Response(null, { status: 403, headers: preflightHeaders });
        }
        return new Response(null, { status: 204, headers: preflightHeaders });
      }

      if (req.method !== "GET" && req.method !== "HEAD" && req.method !== "OPTIONS" && !isLoopbackOrigin(req)) {
        sloProbe.recordZeroToleranceViolation();
        return strictJsonResponse(req, { ok: false, error: "Loopback origin required" }, 403);
      }
      if (req.method === "POST" && path === "/api/ui/watch/ticket") {
        const origin = req.headers.get("origin");
        if (!origin || normalizeLocalLoopbackOrigin(origin) === null) {
          return strictJsonResponse(req, { ok: false, error: "Loopback origin required" }, 403, {
            "Referrer-Policy": "no-referrer",
          });
        }
        const issued = issueStreamTicket();
        return strictJsonResponse(
          req,
          {
            ok: true,
            ticket: issued.ticket,
            expiresAt: new Date(issued.expiresAt).toISOString(),
            ttlMs: STREAM_TICKET_TTL_MS,
          },
          200,
          { "Referrer-Policy": "no-referrer" },
        );
      }
      const requiresAuth = req.method !== "GET" && req.method !== "HEAD" && req.method !== "OPTIONS";
      if (
        requiresAuth &&
        !verifyBearerToken(req, sessionToken) &&
        !verifySessionCookie(req, sessionToken, hostHeader)
      ) {
        sloProbe.recordZeroToleranceViolation();
        return strictJsonResponse(
          req,
          { ok: false, error: "Authorization: Bearer <256-bit session token> required" },
          401,
          { "WWW-Authenticate": 'Bearer realm="service:debugger"' },
        );
      }

      if (path.startsWith("/api/telemetry/") && req.method !== "OPTIONS") {
        const handled = handlePiTelemetryRequest(req, url, telemetry, {
          isLoopbackOrigin,
          corsHeaders: strictCorsHeaders,
        });
        if (handled) return handled;
        return strictJsonResponse(req, { ok: false, error: `Method Not Allowed: ${req.method} ${path}` }, 405);
      }

      if (req.method === "GET" && path === "/favicon.ico") {
        return new Response(FAVICON_SVG, {
          status: 200,
          headers: {
            "Content-Type": "image/svg+xml; charset=utf-8",
            "Cache-Control": "public, max-age=3600",
            ...strictCorsHeaders(req),
          },
        });
      }

      if (req.method === "GET" && path.startsWith("/assets/")) {
        const rawRel = path.slice("/assets/".length);
        if (!rawRel || /[^a-zA-Z0-9._/-]/.test(rawRel) || rawRel.includes("..")) {
          return strictJsonResponse(req, { ok: false, error: "Asset not found" }, 404);
        }
        const rel = rawRel;
        const resolvedPublicDir = resolve(publicDir);
        let realPublicDir = resolvedPublicDir;
        try {
          realPublicDir = realpathSync(resolvedPublicDir);
        } catch {
          realPublicDir = resolvedPublicDir;
        }
        const assetPath = resolve(resolvedPublicDir, rel);
        if (
          !rel ||
          rel.includes("..") ||
          !assetPath.startsWith(resolvedPublicDir + sep) ||
          !existsSync(assetPath)
        ) {
          return strictJsonResponse(req, { ok: false, error: "Asset not found" }, 404);
        }
        let realAssetPath: string;
        try {
          realAssetPath = realpathSync(assetPath);
        } catch {
          return strictJsonResponse(req, { ok: false, error: "Asset not found" }, 404);
        }
        if (!isPathInside(realPublicDir, realAssetPath)) {
          return strictJsonResponse(req, { ok: false, error: "Asset not found" }, 404);
        }
        let isFile = false;
        try {
          isFile = statSync(realAssetPath).isFile();
        } catch {
          isFile = false;
        }
        if (!isFile) {
          return strictJsonResponse(req, { ok: false, error: "Asset not found" }, 404);
        }
        const ct = rel.endsWith(".css")
          ? "text/css; charset=utf-8"
          : rel.endsWith(".js")
          ? "application/javascript; charset=utf-8"
          : rel.endsWith(".svg")
          ? "image/svg+xml; charset=utf-8"
          : rel.endsWith(".json") || rel.endsWith(".map")
          ? "application/json; charset=utf-8"
          : rel.endsWith(".png")
          ? "image/png"
          : rel.endsWith(".woff2")
          ? "font/woff2"
          : rel.endsWith(".wasm")
          ? "application/wasm"
          : "application/octet-stream";
        return new Response(readFileSync(realAssetPath), {
          status: 200,
          headers: {
            "Content-Type": ct,
            "Cache-Control": "no-store",
            "X-Content-Type-Options": "nosniff",
            ...strictCorsHeaders(req),
          },
        });
      }

      if (req.method === "GET" && path === "/api/ui/watch") {
        if (!isLoopbackOrigin(req)) {
          return strictJsonResponse(req, { ok: false, error: "Loopback origin required" }, 403, {
            "Referrer-Policy": "no-referrer",
          });
        }
        const ticket = url.searchParams.get("ticket") || "";
        if (!ticket || !consumeStreamTicket(ticket)) {
          return strictJsonResponse(req, { ok: false, error: "Valid single-use stream ticket required" }, 401, {
            "Referrer-Policy": "no-referrer",
          });
        }
        return livestreamHub.createSseResponse(
          { ...strictCorsHeaders(req), "Referrer-Policy": "no-referrer" },
          req.signal,
        );
      }

      if (req.method === "GET" && path === "/livestream") {
        const nonce = crypto.randomBytes(16).toString("base64");
        return new Response(renderLivestreamHtml(`http://${bindHostLabel}:${actualPort}`, nonce), {
          status: 200,
          headers: {
            "Content-Type": "text/html; charset=utf-8",
            "Cache-Control": "no-store",
            "Content-Security-Policy": cspHeaderForNonce(nonce),
            "Referrer-Policy": "no-referrer",
            "X-Content-Type-Options": "nosniff",
            ...strictCorsHeaders(req),
          },
        });
      }

      if (req.method === "GET" && (path === "/" || path === "/index.html")) {
        const uiStart = performance.now();
        const legacy = url.searchParams.get("legacy") === "1";
        const shellPath = join(publicDir, "shell.html");
        const indexPath = join(publicDir, "index.html");
        const useShell = path === "/" && !legacy && existsSync(shellPath);
        const htmlPath = useShell ? shellPath : indexPath;
        if (!existsSync(htmlPath)) {
          return strictJsonResponse(req, { ok: false, error: "Cockpit UI not found." }, 404);
        }
        const headers: Record<string, string> = {
          "Content-Type": "text/html; charset=utf-8",
          "Cache-Control": "no-store",
          "Content-Security-Policy": CSP_HEADER,
          "Referrer-Policy": "no-referrer",
          "X-Content-Type-Options": "nosniff",
          ...strictCorsHeaders(req),
        };
        if (isSameOriginLoopbackRequest(req, hostHeader)) {
          headers["Set-Cookie"] = sessionCookieHeader(sessionToken);
        }
        const response = new Response(readFileSync(htmlPath, "utf8"), { status: 200, headers });
        sloProbe.record("ui_frame", performance.now() - uiStart);
        return response;
      }

      if (req.method === "GET" && path === "/api/health") {
        const wantsSlo = url.searchParams.get("slo") === "1";
        if (wantsSlo) {
          if (!isLoopbackOrigin(req)) {
            sloProbe.recordZeroToleranceViolation();
            return strictJsonResponse(req, { ok: false, error: "Loopback origin required" }, 403);
          }
          if (
            !verifyBearerToken(req, sessionToken) &&
            !verifySessionCookie(req, sessionToken, hostHeader)
          ) {
            sloProbe.recordZeroToleranceViolation();
            return strictJsonResponse(
              req,
              { ok: false, error: "Authorization: Bearer <256-bit session token> or loopback session cookie required" },
              401,
              { "WWW-Authenticate": 'Bearer realm="service:debugger"' },
            );
          }
        }
        const healthStart = performance.now();
        let dbHealthy = true;
        const dbStart = performance.now();
        try {
          sharedDb.query("SELECT 1").get();
        } catch {
          dbHealthy = false;
        }
        sloProbe.record("sqlite_ro", performance.now() - dbStart);
        sloProbe.record("health", performance.now() - healthStart);
        if (wantsSlo) {
          return strictJsonResponse(req, {
            ok: true,
            service: SERVICE_ID,
            port: actualPort,
            dbHealthy,
            ...sloProbe.snapshot(),
          });
        }
        return strictJsonResponse(req, {
          ok: true,
          service: SERVICE_ID,
          port: actualPort,
          uptimeMs: Date.now() - startedAtMs,
          dbHealthy,
        });
      }


      if (path === "/api/gobp/tool" && req.method !== "POST") {
        if (!isLoopbackOrigin(req)) {
          return strictJsonResponse(req, { ok: false, error: "Loopback origin required" }, 403);
        }
        return strictJsonResponse(
          req,
          { ok: false, error: `Method Not Allowed: ${req.method} ${path}` },
          405,
          { Allow: "POST, OPTIONS" },
        );
      }

      if (req.method === "POST" && path === "/api/gobp/tool") {
        if (!isLoopbackOrigin(req)) {
          return strictJsonResponse(req, { ok: false, error: "Loopback origin required" }, 403);
        }
        const MAX_GOBP_BODY_BYTES = 256 * 1024;
        const FORBIDDEN_PROTO_KEYS = new Set(["__proto__", "constructor", "prototype"]);
        const hasUnsafeObject = (value: unknown, depth = 0): boolean => {
          if (depth > 32) return true;
          if (!value || typeof value !== "object") return false;
          if (Array.isArray(value)) {
            return value.some((item) => hasUnsafeObject(item, depth + 1));
          }
          for (const key of Object.keys(value as Record<string, unknown>)) {
            if (FORBIDDEN_PROTO_KEYS.has(key)) return true;
            if (hasUnsafeObject((value as Record<string, unknown>)[key], depth + 1)) return true;
          }
          return false;
        };
        const contentLength = Number(req.headers.get("content-length"));
        if (Number.isFinite(contentLength) && contentLength > MAX_GOBP_BODY_BYTES) {
          return strictJsonResponse(
            req,
            { ok: false, error: `Request body exceeds maximum of ${MAX_GOBP_BODY_BYTES} bytes` },
            413,
          );
        }
        let rawBody: string;
        try {
          rawBody = await req.text();
        } catch {
          return strictJsonResponse(req, { ok: false, error: "Unable to read request body" }, 400);
        }
        if (Buffer.byteLength(rawBody, "utf8") > MAX_GOBP_BODY_BYTES) {
          return strictJsonResponse(
            req,
            { ok: false, error: `Request body exceeds maximum of ${MAX_GOBP_BODY_BYTES} bytes` },
            413,
          );
        }
        let parsed: unknown;
        try {
          parsed = JSON.parse(rawBody);
        } catch {
          return strictJsonResponse(req, { ok: false, error: "Invalid JSON body" }, 400);
        }
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
          return strictJsonResponse(req, { ok: false, error: "JSON body must be an object" }, 400);
        }
        const body = parsed as { name?: unknown; tool?: unknown; args?: unknown };
        const name = typeof body.name === "string" && body.name.trim()
          ? body.name.trim()
          : typeof body.tool === "string" && body.tool.trim()
            ? body.tool.trim()
            : "";
        if (!name) {
          return strictJsonResponse(req, { ok: false, error: "name (or tool) is required" }, 400);
        }
        if (name.length > 128 || /[\x00-\x1f\x7f\\/]|(?:^|\.)\.(?:$|\.)/.test(name)) {
          return strictJsonResponse(req, { ok: false, error: "Invalid tool name" }, 400);
        }
        let args: Record<string, unknown> = {};
        if (body.args !== undefined) {
          if (body.args === null || typeof body.args !== "object" || Array.isArray(body.args)) {
            return strictJsonResponse(req, { ok: false, error: "args must be a JSON object" }, 400);
          }
          if (hasUnsafeObject(body.args)) {
            return strictJsonResponse(req, { ok: false, error: "args contains forbidden or deeply nested keys" }, 400);
          }
          args = body.args as Record<string, unknown>;
        }
        try {
          const callTool = await getGobpCallTool();
          const result = await callTool(name, args);
          return strictJsonResponse(req, { ok: result.isError !== true, tool: name, ...result }, 200);
        } catch (err) {
          return strictJsonResponse(
            req,
            { ok: false, error: err instanceof Error ? err.message : String(err) },
            500,
          );
        }
      }

      if (req.method === "GET" && path === "/api/federation/manifest") {
        if (!isLoopbackOrigin(req)) {
          return strictJsonResponse(req, { ok: false, error: "Loopback origin required" }, 403);
        }
        return strictJsonResponse(req, loadFederationMetadata(workspaceRoot, actualPort));
      }

      if (req.method === "GET" && path === "/api/harnesses/discover") {
        if (!isLoopbackOrigin(req)) {
          return strictJsonResponse(req, { ok: false, error: "Loopback origin required" }, 403);
        }
        try {
          const refresh = url.searchParams.get("refresh") === "1" || url.searchParams.get("refresh") === "true";
          const includeVersions = url.searchParams.get("versions") !== "0";
          if (refresh) clearDiscoveryCache();
          const result = await discoverHarnesses({ refresh, includeVersions });
          const attached = (await loadAttachedHarness(dataDir)) ?? getAttachedHarnessSync();
          const harnesses = result.harnesses.map((harness) => ({
            ...harness,
            capabilities: capabilitySummaryForHarnessId(harness.id, harness.supported),
          }));
          return strictJsonResponse(req, { ...result, harnesses, attached });
        } catch (err) {
          return strictJsonResponse(
            req,
            { ok: false, error: err instanceof Error ? err.message : String(err) },
            500,
          );
        }
      }

      if (req.method === "GET" && path === "/api/harnesses/attach") {
        if (!isLoopbackOrigin(req)) {
          return strictJsonResponse(req, { ok: false, error: "Loopback origin required" }, 403);
        }
        const attached = await loadAttachedHarness(dataDir);
        return strictJsonResponse(req, { ok: true, attached });
      }

      if (req.method === "POST" && path === "/api/harnesses/attach") {
        if (!isLoopbackOrigin(req)) {
          return strictJsonResponse(req, { ok: false, error: "Loopback origin required" }, 403);
        }
        try {
          const body = (await req.json()) as { harnessId?: unknown; surface?: unknown; note?: unknown };
          const harnessId = typeof body?.harnessId === "string" ? body.harnessId.trim() : "";
          if (!harnessId) {
            return strictJsonResponse(req, { ok: false, error: "harnessId is required" }, 400);
          }
          const result = await attachHarness(dataDir, {
            harnessId,
            surface: typeof body?.surface === "string" ? (body.surface as any) : undefined,
            note: typeof body?.note === "string" ? body.note : undefined,
          });
          if (!result.ok) {
            return strictJsonResponse(req, result, result.reason === "unsupported" ? 400 : 404);
          }
          return strictJsonResponse(req, result);
        } catch (err) {
          return strictJsonResponse(
            req,
            { ok: false, error: err instanceof Error ? err.message : String(err) },
            400,
          );
        }
      }

      if (req.method === "POST" && path === "/api/harnesses/detach") {
        if (!isLoopbackOrigin(req)) {
          return strictJsonResponse(req, { ok: false, error: "Loopback origin required" }, 403);
        }
        await detachHarness(dataDir);
        return strictJsonResponse(req, { ok: true, attached: null });
      }

      if (req.method === "GET" && path === "/api/harnesses/probe") {
        if (!isLoopbackOrigin(req)) {
          return strictJsonResponse(req, { ok: false, error: "Loopback origin required" }, 403);
        }
        try {
          const refresh =
            url.searchParams.get("refresh") === "1" || url.searchParams.get("refresh") === "true";
          const result = await probeAllHarnesses(workspaceRoot, refresh);
          if (!result.cached) {
            repo.saveProbeRun(result);
          }
          return strictJsonResponse(req, result);
        } catch (err) {
          return strictJsonResponse(
            req,
            { ok: false, error: err instanceof Error ? err.message : String(err) },
            500,
          );
        }
      }

      if (req.method === "GET" && path === "/api/hooks/audit") {
        if (!isLoopbackOrigin(req)) {
          return strictJsonResponse(req, { ok: false, error: "Loopback origin required" }, 403);
        }
        try {
          const report = auditWorkspaceHooks(workspaceRoot);
          return strictJsonResponse(req, report);
        } catch (err) {
          return strictJsonResponse(
            req,
            { ok: false, error: err instanceof Error ? err.message : String(err) },
            500,
          );
        }
      }

      if (req.method === "POST" && path === "/api/cdp/xray") {
        if (!isLoopbackOrigin(req)) {
          return strictJsonResponse(req, { ok: false, error: "Loopback origin required" }, 403);
        }
        let body: Record<string, unknown>;
        try {
          body = (await req.json()) as Record<string, unknown>;
        } catch {
          return strictJsonResponse(req, { ok: false, error: "Invalid JSON body" }, 400);
        }

        const targetUrl = typeof body.url === "string" ? body.url.trim() : "";
        if (!targetUrl) {
          return strictJsonResponse(req, { ok: false, error: "Field `url` is required." }, 400);
        }

        const rawVp = body.viewport as Record<string, unknown> | undefined;
        const viewport =
          rawVp && typeof rawVp.width === "number" && typeof rawVp.height === "number"
            ? {
                width: Math.max(320, Math.min(3840, Math.round(rawVp.width))),
                height: Math.max(320, Math.min(2160, Math.round(rawVp.height))),
              }
            : { width: 1280, height: 800 };

        const includeCompact = body.includeCompact !== false;
        const includeScreenshots = body.includeScreenshots === true;
        const timeoutMs = clampCdpTimeoutMs(body.timeoutMs, 15_000);

        try {
          const snapshot = await captureCdpXray(targetUrl, {
            viewport,
            includeCompact,
            timeoutMs,
          });

          const summary = summarizeCdpSnapshot(snapshot);
          const lowContrastElements = snapshot.desktop.xRayBoxes
            .filter((b) => b.lowContrast)
            .slice(0, 15)
            .map((b) => ({
              selector: b.selector,
              text: b.text,
              contrastRatio: b.contrastRatio,
              color: b.color,
              backgroundColor: b.backgroundColor,
            }));
          const overflowElements = snapshot.desktop.xRayBoxes
            .filter((b) => b.overflowX)
            .slice(0, 15)
            .map((b) => ({
              selector: b.selector,
              text: b.text,
              x: b.x,
              width: b.width,
            }));

          return strictJsonResponse(req, {
            ok: true,
            snapshotId: snapshot.id,
            url: snapshot.url,
            title: snapshot.title,
            createdAt: snapshot.createdAt,
            summary: snapshot.summary,
            metrics: snapshot.metrics,
            desktop: {
              width: snapshot.desktop.width,
              height: snapshot.desktop.height,
              screenshotBytes: snapshot.desktop.screenshotBytes,
              audit: snapshot.desktop.audit,
              ...(includeScreenshots ? { screenshotBase64: snapshot.desktop.screenshotBase64 } : {}),
            },
            compact: snapshot.compact
              ? {
                  width: snapshot.compact.width,
                  height: snapshot.compact.height,
                  screenshotBytes: snapshot.compact.screenshotBytes,
                  audit: snapshot.compact.audit,
                  ...(includeScreenshots ? { screenshotBase64: snapshot.compact.screenshotBase64 } : {}),
                }
              : null,
            findings: {
              lowContrastElements,
              overflowElements,
              consoleErrors: snapshot.consoleErrors.slice(0, 25),
              pageErrors: snapshot.pageErrors.slice(0, 25),
              networkRequestsCount: snapshot.networkRequests.length,
              failedNetworkRequests: snapshot.networkRequests
                .filter((r) => r.failed || (typeof r.status === "number" && r.status >= 400))
                .slice(0, 25),
            },
            cdpXraySummary: summary,
          });
        } catch (err) {
          return strictJsonResponse(
            req,
            { ok: false, error: err instanceof Error ? err.message : String(err) },
            502,
          );
        }
      }

      if (req.method === "POST" && path === "/api/probe/dev-loop") {
        if (!isLoopbackOrigin(req)) {
          return strictJsonResponse(req, { ok: false, error: "Loopback origin required" }, 403);
        }
        let input: HandoffTicketInput & { timeoutMs?: unknown };
        try {
          input = (await req.json()) as HandoffTicketInput & { timeoutMs?: unknown };
        } catch {
          return strictJsonResponse(req, { ok: false, error: "Invalid JSON body" }, 400);
        }

        const nowIso = new Date().toISOString();
        const handoffId =
          typeof input.handoffId === "string" && input.handoffId.trim()
            ? input.handoffId.trim()
            : makeId("handoff");
        const loopId =
          typeof input.loopId === "string" && input.loopId.trim()
            ? input.loopId.trim()
            : makeId("loop");
        const iteration =
          typeof input.iteration === "number" && Number.isInteger(input.iteration) && input.iteration >= 1
            ? input.iteration
            : 1;
        const targetUrl =
          typeof input.targetUrl === "string" && input.targetUrl.trim()
            ? input.targetUrl.trim()
            : "http://127.0.0.1:4128/";
        const runLiveCdp = input.runLiveCdp === true;
        const cdpTimeoutMs = clampCdpTimeoutMs(input.timeoutMs, 15_000);

        const normalizedTicket: Record<string, unknown> = {
          handoffId,
          loopId,
          iteration,
          fromService: input.fromService === "service:debugger" ? "service:debugger" : "service:ide",
          toService: input.toService === "service:ide" ? "service:ide" : SERVICE_ID,
          phase: typeof input.phase === "string" && input.phase.trim() ? input.phase.trim() : "DEBUGGER_PROBE",
          reason:
            typeof input.reason === "string" && input.reason.trim()
              ? input.reason.trim()
              : "Dev-loop verification probe requested",
          targetUrl,
          runLiveCdp,
          payload: input.payload && typeof input.payload === "object" ? input.payload : {},
          createdAt: typeof input.createdAt === "string" && input.createdAt.trim() ? input.createdAt : nowIso,
        };

        try {
          const [harnessProbe, hookAudit] = await Promise.all([
            probeAllHarnesses(workspaceRoot, false),
            Promise.resolve(auditWorkspaceHooks(workspaceRoot)),
          ]);

          let cdpSnapshot: CdpInspectSnapshot | null = null;
          let cdpError: string | null = null;
          let cdpXraySummary: DebuggerProbeReport["cdpXraySummary"];

          if (runLiveCdp && targetUrl) {
            try {
              cdpSnapshot = await captureCdpXray(targetUrl, {
                includeCompact: true,
                timeoutMs: cdpTimeoutMs,
              });
              cdpXraySummary = summarizeCdpSnapshot(cdpSnapshot);
            } catch (err) {
              cdpError = err instanceof Error ? err.message : String(err);
              cdpXraySummary = {
                executed: false,
                url: targetUrl,
                error: cdpError,
              };
            }
          } else {
            cdpXraySummary = {
              executed: false,
              url: targetUrl,
              skippedReason: runLiveCdp ? "No targetUrl provided" : "runLiveCdp=false",
            };
          }

          const defects = collectDefects(harnessProbe, hookAudit, cdpSnapshot, cdpError);
          const passed = defects.every((d) => d.severity !== "error" && d.severity !== "critical");

          const report: DebuggerProbeReport = {
            probeId: makeId("probe"),
            service: SERVICE_ID,
            handoffId,
            loopId,
            iteration,
            targetUrl,
            harnessesDetected: harnessProbe.harnessesDetected,
            hookAuditSummary: {
              healthy: hookAudit.healthy,
              filesScanned: hookAudit.filesScanned,
              totalHooks: hookAudit.totalHooks,
              totalMods: hookAudit.totalMods,
              errors: hookAudit.summary.errors,
              warnings: hookAudit.summary.warnings,
              info: hookAudit.summary.info,
            },
            cdpXraySummary,
            defects,
            passed,
            probedAt: new Date().toISOString(),
          };

          repo.saveHandoffAndReport(normalizedTicket, report, harnessProbe);
          return strictJsonResponse(req, report, 200);
        } catch (err) {
          return strictJsonResponse(
            req,
            { ok: false, error: err instanceof Error ? err.message : String(err) },
            500,
          );
        }
      }

      if (req.method === "GET" && path === "/api/handoffs") {
        if (!isLoopbackOrigin(req)) {
          return strictJsonResponse(req, { ok: false, error: "Loopback origin required" }, 403);
        }
        let limitParam: number;
        try {
          limitParam = parseLimitParam(url.searchParams.get("limit"), 50, 200);
        } catch (err) {
          return strictJsonResponse(req, { ok: false, error: err instanceof Error ? err.message : String(err) }, 400);
        }
        const handoffs = repo.listHandoffs(limitParam);
        return strictJsonResponse(req, {
          ok: true,
          service: SERVICE_ID,
          count: handoffs.length,
          handoffs,
        });
      }

      if (req.method === "GET" && path === "/api/breakpoints") {
        if (!isLoopbackOrigin(req)) {
          return strictJsonResponse(req, { ok: false, error: "Loopback origin required" }, 403);
        }
        return strictJsonResponse(req, { ok: true, rules: stepDebugger.listRules() });
      }

      if (req.method === "POST" && path === "/api/breakpoints/command") {
        if (!isLoopbackOrigin(req)) {
          return strictJsonResponse(req, { ok: false, error: "Loopback origin required" }, 403);
        }
        try {
          const body = (await req.json()) as { command?: string; prompt?: string; text?: string; origin?: string };
          const text = String(body?.command ?? body?.prompt ?? body?.text ?? "");
          const slash = handleSlashBreakpointText({ stepDebugger }, text, "slash");
          if (slash.results.length === 0) {
            return strictJsonResponse(req, { ok: false, error: "No /breakpoint command found" }, 400);
          }
          let causalCutSeq = stepDebugger.getCurrentCausalCutSeq();
          if (slash.results.some((result) => result.handled && (result.kind === "add" || result.kind === "clear"))) {
            causalCutSeq = stepDebugger.nextCausalCutSeq();
            livestreamHub.broadcast("state-sync", {
              verb: "breakpoint.slash",
              origin: "slash",
              causalCutSeq,
              at: new Date().toISOString(),
            });
          }
          return strictJsonResponse(
            req,
            {
              ok: true,
              handled: slash.handled,
              results: slash.results,
              rules: stepDebugger.listRules(),
              stealth: automatonStore.getStealthMode(),
              causalCutSeq,
            },
            200,
            { "x-causal-cut-seq": String(causalCutSeq) },
          );
        } catch (err) {
          return strictJsonResponse(req, { ok: false, error: err instanceof Error ? err.message : String(err) }, 400);
        }
      }

      if (req.method === "POST" && path === "/api/breakpoints") {
        if (!isLoopbackOrigin(req)) {
          return strictJsonResponse(req, { ok: false, error: "Loopback origin required" }, 403);
        }
        try {
          const body = (await req.json()) as any;
          if (!body?.toolPattern || !body?.action) {
            return strictJsonResponse(req, { ok: false, error: "toolPattern and action are required" }, 400);
          }
          const out = await dispatchSymmetricCommand(
            { store: automatonStore, timeMachine, stepQueue, stepDebugger, livestreamHub, workspaceRoot, telemetry },
            {
              verb: "breakpoint.add",
              origin: "ui",
              args: {
                toolPattern: String(body.toolPattern),
                action: body.action,
                reason: String(body.reason || "Live debugger breakpoint"),
                mutatedInput: body.mutatedInput,
                enabled: body.enabled ?? true,
              },
            },
          );
          return strictJsonResponse(req, { ok: true, rule: out.rule, causalCutSeq: out.causalCutSeq }, 201, {
            "x-causal-cut-seq": String(out.causalCutSeq),
          });
        } catch (err) {
          return strictJsonResponse(req, { ok: false, error: err instanceof Error ? err.message : String(err) }, 400);
        }
      }

      if (req.method === "POST" && path === "/api/step/ingest") {
        if (!isLoopbackOrigin(req)) {
          return strictJsonResponse(req, { ok: false, error: "Loopback origin required" }, 403);
        }
        try {
          const body = (await req.json()) as { sessionId?: string; lines?: string[] };
          const sessionId = String(body?.sessionId || "claude-live");
          const lines = Array.isArray(body?.lines) ? body.lines : [];
          const result = stepDebugger.ingestNdjsonStream(sessionId, lines, {
            stealth: automatonStore.getStealthMode().enabled,
          });
          return strictJsonResponse(req, { ok: true, ...result }, 200, {
            "x-causal-cut-seq": String(result.latestCausalCutSeq),
          });
        } catch (err) {
          return strictJsonResponse(req, { ok: false, error: err instanceof Error ? err.message : String(err) }, 400);
        }
      }

      if (req.method === "GET" && path === "/api/step/spans") {
        if (!isLoopbackOrigin(req)) {
          return strictJsonResponse(req, { ok: false, error: "Loopback origin required" }, 403);
        }
        const sessionId = url.searchParams.get("sessionId") || undefined;
        let limit: number;
        try {
          limit = parseLimitParam(url.searchParams.get("limit"), 50, 500);
        } catch (err) {
          return strictJsonResponse(req, { ok: false, error: err instanceof Error ? err.message : String(err) }, 400);
        }
        return strictJsonResponse(req, { ok: true, spans: stepDebugger.listSpans(sessionId, limit) });
      }

      if (req.method === "POST" && path === "/api/hooks/dry-run") {
        if (!isLoopbackOrigin(req)) {
          return strictJsonResponse(req, { ok: false, error: "Loopback origin required" }, 403);
        }
        try {
          const body = (await req.json()) as any;
          if (!body?.command) return strictJsonResponse(req, { ok: false, error: "command is required" }, 400);
          const result = await runHookWithCausalCut(stepDebugger, workspaceRoot, body);
          return strictJsonResponse(req, result, 200, {
            "x-causal-cut-seq": String(result.causalCutSeq),
          });
        } catch (err) {
          const status = err instanceof HookCommandPolicyError ? 403 : 500;
          return strictJsonResponse(req, { ok: false, error: err instanceof Error ? err.message : String(err) }, status);
        }
      }

      if (req.method === "POST" && path === "/api/hooks/profile") {
        if (!isLoopbackOrigin(req)) {
          return strictJsonResponse(req, { ok: false, error: "Loopback origin required" }, 403);
        }
        try {
          const body = (await req.json()) as any;
          if (!body?.command) return strictJsonResponse(req, { ok: false, error: "command is required" }, 400);
          const result = await profileHookWithCausalCut(stepDebugger, workspaceRoot, body);
          return strictJsonResponse(req, result, 200, {
            "x-causal-cut-seq": String(result.causalCutSeq),
          });
        } catch (err) {
          const status = err instanceof HookCommandPolicyError ? 403 : 500;
          return strictJsonResponse(req, { ok: false, error: err instanceof Error ? err.message : String(err) }, status);
        }
      }

      if (req.method === "POST" && path === "/api/cdp/diff") {
        if (!isLoopbackOrigin(req)) {
          return strictJsonResponse(req, { ok: false, error: "Loopback origin required" }, 403);
        }
        try {
          const body = (await req.json()) as { baselineUrl?: string; candidateUrl?: string; timeoutMs?: number };
          if (!body?.baselineUrl || !body?.candidateUrl) {
            return strictJsonResponse(req, { ok: false, error: "baselineUrl and candidateUrl are required" }, 400);
          }
          const report = await runLiveCdpVisualDiff(
            body.baselineUrl,
            body.candidateUrl,
            clampCdpTimeoutMs(body.timeoutMs, 15_000),
          );
          const seq = stepDebugger.nextCausalCutSeq();
          return strictJsonResponse(req, { ok: true, causalCutSeq: seq, ...report }, 200, {
            "x-causal-cut-seq": String(seq),
          });
        } catch (err) {
          return strictJsonResponse(req, { ok: false, error: err instanceof Error ? err.message : String(err) }, 500);
        }
      }

      if (req.method === "POST" && path === "/api/effects/clone-and-score") {
        if (!isLoopbackOrigin(req)) {
          return strictJsonResponse(req, { ok: false, error: "Loopback origin required" }, 403);
        }
        try {
          const body = (await req.json()) as any;
          if (!body?.toolName || !Array.isArray(body?.candidates)) {
            return strictJsonResponse(req, { ok: false, error: "toolName and candidates[] are required" }, 400);
          }
          const result = cloneAndScoreEffectFrame(
            stepDebugger,
            {
              sessionId: String(body.sessionId || "effect-live"),
              turnIndex: Number(body.turnIndex || 1),
              toolName: String(body.toolName),
              baseInput: body.baseInput || {},
            },
            body.candidates,
          );
          return strictJsonResponse(req, result, 200);
        } catch (err) {
          return strictJsonResponse(req, { ok: false, error: err instanceof Error ? err.message : String(err) }, 400);
        }
      }

      if (req.method === "GET" && path === "/api/claude/sessions") {
        if (!isLoopbackOrigin(req)) {
          return strictJsonResponse(req, { ok: false, error: "Loopback origin required" }, 403);
        }
        return strictJsonResponse(req, inspectClaudeSessionMetadata(), 200);
      }

      if (req.method === "POST" && path === "/api/port/translate") {
        if (!isLoopbackOrigin(req)) {
          return strictJsonResponse(req, { ok: false, error: "Loopback origin required" }, 403);
        }
        try {
          const body = (await req.json()) as { target?: TargetHarness; rule?: any };
          const target: TargetHarness = body?.target || "codex-cli";
          const rule = body?.rule || stepDebugger.listRules()[0];
          if (!rule) return strictJsonResponse(req, { ok: false, error: "rule is required (or add a breakpoint first)" }, 400);
          return strictJsonResponse(req, { ok: true, translated: translateBreakpointRule(target, rule) }, 200);
        } catch (err) {
          return strictJsonResponse(req, { ok: false, error: err instanceof Error ? err.message : String(err) }, 400);
        }
      }

      if (
        path.startsWith("/api/automaton/") ||
        path.startsWith("/api/program/") ||
        path.startsWith("/api/omc/") ||
        path.startsWith("/api/reverse/") ||
        path.startsWith("/api/step/queue") ||
        path.startsWith("/api/step/pause") ||
        path.startsWith("/api/step/resume") ||
        path.startsWith("/api/moore/") ||
        path.startsWith("/api/quals") ||
        path.startsWith("/api/sessions/") ||
        path.startsWith("/api/panels/") ||
        path.startsWith("/api/evals/") ||
        path === "/api/stealth" ||
        path === "/api/breakpoints/redefine" ||
        path.startsWith("/api/forks") ||
        path.startsWith("/api/images") ||
        path.startsWith("/api/c4") ||
        path.startsWith("/api/simple-mode") ||
        path.startsWith("/api/control-icons") ||
        path.startsWith("/api/harnesses/debug/") ||
        path.startsWith("/api/telemetry/") ||
        HARNESS_DEBUG_ADAPTER_ROUTE_RE.test(path) ||
        (req.method === "OPTIONS" && path.startsWith("/api/step/"))
      ) {
        const stepC4Start = performance.now();
        const handled = await handleAutomatonAndOmcRoutes(req, url, {
          store: automatonStore,
          timeMachine,
          stepQueue,
          stateImages,
          stepDebugger,
          livestreamHub,
          sessionLedger,
          evalRunnerBridge,
          telemetry,
          workspaceRoot,
          baseUrl: `http://${bindHostLabel}:${actualPort}`,
        });
        if (handled) {
          if (
            path.startsWith("/api/c4") ||
            path.startsWith("/api/step") ||
            path.startsWith("/api/automaton")
          ) {
            sloProbe.record("step_c4", performance.now() - stepC4Start);
          }
          return handled;
        }
      }

      if (path === "/api/mailbox" || path.startsWith("/api/mailbox/")) {
        const handled = await handleMailboxRoutes(req, url, { store: mailboxStore });
        if (handled) return handled;
      }

      if (!isLoopbackOrigin(req)) {
        return strictJsonResponse(req, { ok: false, error: "Loopback origin required" }, 403);
      }
      return strictJsonResponse(req, { ok: false, error: `Not Found: ${req.method} ${path}` }, 404);
    },
  });

  actualPort = server.port ?? requestedPort;
  const baseUrl = `http://${bindHostLabel}:${actualPort}`;

  let stopped = false;
  return {
    server,
    port: actualPort,
    hostname,
    url: baseUrl,
    sqlitePath: normalizePosix(repo.dbPath),
    token: sessionToken,
    tokenFile,
    sessionCookie: `${SESSION_COOKIE_NAME}=${sessionToken}`,
    authHeaders: { ...authHeaders },
    telemetry,
    stop() {
      if (stopped) return;
      stopped = true;
      server.stop(true);
      streamTickets.clear();
      telemetry.close();
      try {
        if (readFileSync(tokenFile, "utf8").trim() === sessionToken) unlinkSync(tokenFile);
      } catch {}
      livestreamHub.close();
      stepQueue.close();
      stateImages.close();
      timeMachine.close();
      automatonStore.close();
      stepDebugger.close();
      repo.close();
      evalRunnerBridge.dispose();
      sessionLedger.close();
      sharedDb.close(false);
    },
  };
}

if (import.meta.main) {
  const running = startDebuggerServer();
  console.log(
    `[service:debugger] Standalone Agentic Harness Debugger listening at ${running.url} (sqlite: ${running.sqlitePath})`,
  );
  const shutdown = () => {
    running.stop();
    process.exit(0);
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}
