import { createHash } from "node:crypto";
import type { AutomatonDebuggerStore } from "./nl-automaton-compiler.ts";
import { scanOmcFullCatalog } from "./omc-feature-bridge.ts";
import type { ClaudeStepDebugger } from "./claude-step-debugger.ts";
import type { AutomatonTimeMachine } from "./automaton-time-machine.ts";
import type { StateImageStore } from "./state-image-store.ts";
import type { InteractiveStepQueue } from "./step-queue.ts";
import { OMC_COMBOS } from "./omc-combo-runner.ts";
import { dispatchSymmetricCommand, buildOptionsFromStore, type SymmetricCommand } from "./reverse-driver.ts";
import { buildMooreObjectManifest } from "./moore-object-manifest.ts";
import type { UiLivestreamHub } from "./livestream-hub.ts";
import {
  MAX_SM_BYTES,
  SM_MEDIA_TYPE,
  SM_VERSION,
  canonicalSmText,
  importSmDocument,
  importSmText,
  parseSmImportRequestBody,
  smDocumentFromAutomaton,
  smIdentity,
  validateSmDocument,
} from "./sm-filetype.ts";
import {
  COMPUTATIONAL_MODELS,
  CORE_OBJECTS,
  DEFAULT_QUAL_ID,
  HARNESS_FAMILY_LABELS,
  QUAL_CATALOG,
  validateQualTargets,
  capabilitySummaryForHarnessId,
  listHarnessCapabilities,
  unsupportedHarnessIds,
  validateStructuredDefinition,
  type StructuredDefinitionInput,
} from "../../../core-model/src/index.ts";
import {
  definitionFormatsPayload,
  definitionFromAutomaton,
  serializeScxml,
  validateScxmlDefinition,
} from "./scxml-definition.ts";
import {
  ALL_HARNESS_DEBUG_IDS,
  REQUIRED_HARNESS_DEBUG_IDS,
  getHarnessDebugAdapter,
  listHarnessDebugAdapters,
  resolveDebuggerRepoRoot,
} from "./harness-debug-adapters.ts";
import {
  DEBUGGER_REPO_ROOT,
  attachHarnessDebugSession,
  handleHarnessDebugEvent,
  listHarnessDebugSessions,
  type HarnessDebugEventInput,
} from "./harness-debug-service.ts";
import type { SessionQualLedger } from "./session-ledger.ts";
import {
  EvalRunnerBridge,
  EvalRunnerBusyError,
  EvalRunnerValidationError,
  extractEvalUsage,
  resolveMooreRepoRoot,
} from "./eval-runner-bridge.ts";
import { buildDockedPanelFeed } from "./docked-panel-feed.ts";
import {
  HarnessProgramError,
  applyHarnessProgram,
  planHarnessProgram,
  type ProgramFormat,
  type ProgramTargetOption,
  type TargetHarnessFamily,
} from "./harness-program-loader.ts";
import { handlePiTelemetryRequest, type PiTelemetryEmitter } from "./pi-telemetry.ts";
import { IntentGateError } from "./intent-gate.ts";

function safeDecodeURIComponent(value: string): string | null {
  try {
    return decodeURIComponent(value);
  } catch {
    return null;
  }
}

const STRICT_LOOPBACK_ORIGIN_RE =
  /^(https?):\/\/(127\.0\.0\.1|localhost|\[::1\])(?::([1-9]\d{0,4}))?$/i;
const QUOTED_ETAG_RE = /^"[\x21\x23-\x7E]*"$/;

function splitEtagList(header: string): string[] {
  const parts: string[] = [];
  let current = "";
  let inQuotes = false;
  for (let i = 0; i < header.length; i++) {
    const ch = header[i];
    if (ch === '"') {
      inQuotes = !inQuotes;
      current += ch;
    } else if (ch === "," && !inQuotes) {
      parts.push(current);
      current = "";
    } else {
      current += ch;
    }
  }
  if (current.length > 0) parts.push(current);
  return parts;
}

export function normalizeLocalLoopbackOrigin(origin: string): string | null {
  if (!origin || typeof origin !== "string") return null;
  const match = STRICT_LOOPBACK_ORIGIN_RE.exec(origin);
  if (!match) return null;
  if (match[3] !== undefined) {
    const portNum = Number(match[3]);
    if (!Number.isInteger(portNum) || portNum < 1 || portNum > 65535) return null;
  }
  try {
    const parsed = new URL(origin);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    if (parsed.username || parsed.password) return null;
    if (parsed.pathname !== "/" || parsed.search || parsed.hash) return null;
    return parsed.origin;
  } catch {
    return null;
  }
}

const MAX_IMAGE_IMPORT_BYTES = 16 * 1024 * 1024;

export function parseLimitParam(raw: string | null, defaultValue = 100, max = 500): number {
  if (raw === null || raw.trim() === "") return defaultValue;
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) {
    throw new Error(`Invalid limit "${raw}" (expected an integer between 1 and ${max})`);
  }
  const num = Number(trimmed);
  if (!Number.isSafeInteger(num) || num < 1 || num > max) {
    throw new Error(`Invalid limit "${raw}" (expected an integer between 1 and ${max})`);
  }
  return num;
}

export function isLocalLoopbackOrigin(origin: string): boolean {
  return normalizeLocalLoopbackOrigin(origin) !== null;
}

export function ifNoneMatchMatches(header: string | null, etag: string): boolean {
  if (!header) return false;
  const trimmed = header.trim();
  if (trimmed === "*") return true;
  const parseWeakComparable = (rawTag: string): string | null => {
    const t = rawTag.trim();
    const opaque = t.startsWith("W/") ? t.slice(2) : t;
    return QUOTED_ETAG_RE.test(opaque) ? opaque : null;
  };
  const target = parseWeakComparable(etag);
  if (!target) return false;
  return splitEtagList(trimmed)
    .map((part) => parseWeakComparable(part))
    .some((tag) => tag !== null && tag === target);
}

function corsFor(req: Request): Record<string, string> {
  const origin = req.headers.get("origin");
  const canonicalOrigin = origin ? normalizeLocalLoopbackOrigin(origin) : null;
  if (!origin || canonicalOrigin) {
    return {
      "Access-Control-Allow-Origin": canonicalOrigin || "http://127.0.0.1:4129",
      "Access-Control-Allow-Methods": "GET, HEAD, POST, OPTIONS",
      "Access-Control-Allow-Headers": "content-type, authorization, if-none-match",
      "Access-Control-Expose-Headers": "etag, x-causal-cut-seq, x-omf-schema-version",
      "Vary": "Origin",
    };
  }
  return { "Vary": "Origin" };
}

function makeJson(cors: Record<string, string>) {
  return (data: unknown, status = 200, extraHeaders?: Record<string, string>) =>
    new Response(JSON.stringify(data, null, 2), {
      status,
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        "X-Content-Type-Options": "nosniff",
        "Vary": "Origin",
        ...cors,
        ...(extraHeaders ?? {}),
      },
    });
}

/**
 * Modular route handler for Classic State Machine Automaton + Full OMC Feature Bridge.
 * All mutating UI routes collapse through `await dispatchSymmetricCommand(..., { origin: "ui" })`
 * so UI, CLI, MCP, and Hooks share one transition path and SSE broadcast contract.
 */
export async function handleAutomatonAndOmcRoutes(
  req: Request,
  url: URL,
  ctx: {
    store: AutomatonDebuggerStore;
    timeMachine: AutomatonTimeMachine;
    stepQueue: InteractiveStepQueue;
    stepDebugger: ClaudeStepDebugger;
    livestreamHub?: UiLivestreamHub;
    stateImages?: StateImageStore;
    sessionLedger?: SessionQualLedger;
    evalRunnerBridge?: EvalRunnerBridge;
    telemetry?: PiTelemetryEmitter;
    workspaceRoot: string;
    baseUrl: string;
  },
): Promise<Response | null> {
  const path = url.pathname;
  const method = req.method;
  const cors = corsFor(req);
  const json = makeJson(cors);
  const reqOrigin = req.headers.get("origin");
  if (method === "OPTIONS") {
    const preflightHeaders: Record<string, string> = {
      ...cors,
      "Vary": "Origin, Access-Control-Request-Method, Access-Control-Request-Headers",
    };
    if (reqOrigin && !isLocalLoopbackOrigin(reqOrigin)) {
      return new Response(null, { status: 403, headers: preflightHeaders });
    }
    return new Response(null, { status: 204, headers: preflightHeaders });
  }
  if (method === "POST" && reqOrigin && !isLocalLoopbackOrigin(reqOrigin)) {
    return json({ ok: false, error: "Forbidden cross-origin POST" }, 403);
  }

  if ((method === "GET" || method === "HEAD") && path.startsWith("/api/telemetry/")) {
    const handled = handlePiTelemetryRequest(req, url, ctx.telemetry, {
      isLoopbackOrigin: (r) => {
        const origin = r.headers.get("origin");
        return !origin || isLocalLoopbackOrigin(origin);
      },
      corsHeaders: () => cors,
    });
    if (handled) return handled;
  }

  if (method === "POST" && path === "/api/reverse/dispatch") {
    try {
      const body = (await req.json()) as SymmetricCommand;
      if (!body?.verb) return json({ ok: false, error: "verb is required" }, 400);
      const out = await dispatchSymmetricCommand({ ...ctx, signal: req.signal }, body);
      return json(out, 200, { "x-causal-cut-seq": String(out.causalCutSeq) });
    } catch (err) {
      const status = err instanceof IntentGateError ? 403 : 400;
      return json({ ok: false, error: err instanceof Error ? err.message : String(err) }, status);
    }
  }

  if ((method === "GET" || method === "HEAD") && path === "/api/moore/object-manifest") {
    const manifest = buildMooreObjectManifest(ctx.baseUrl);
    const bodyText = JSON.stringify(manifest, null, 2);
    const etag = `"${createHash("sha256").update(bodyText).digest("hex").slice(0, 24)}"`;
    const commonHeaders: Record<string, string> = {
      ...cors,
      "Vary": "Origin",
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": "no-cache",
      "ETag": etag,
      "X-OMF-Schema-Version": manifest.schemaVersion,
    };
    if (ifNoneMatchMatches(req.headers.get("if-none-match"), etag)) {
      return new Response(null, { status: 304, headers: commonHeaders });
    }
    return new Response(method === "HEAD" ? null : bodyText, {
      status: 200,
      headers: {
        ...commonHeaders,
        "Content-Type": "application/json; charset=utf-8",
        "Content-Length": String(Buffer.byteLength(bodyText)),
      },
    });
  }

  if ((method === "GET" || method === "HEAD") && path === "/api/automaton/list") {
    const automatons = ctx.store.listAutomatons();
    const requestedId = (url.searchParams.get("automatonId") || "").trim();
    const requested = requestedId ? ctx.store.getAutomaton(requestedId) : null;
    if (requestedId && !requested) {
      return json({ ok: false, error: `Automaton ${requestedId} not found` }, 404);
    }
    const active = requested ?? automatons[0] ?? null;
    const frames = active ? ctx.store.listFrames(active.automatonId, 5000) : [];
    const causalCutSeq = ctx.stepDebugger.getCurrentCausalCutSeq();
    const bodyText = JSON.stringify({ ok: true, causalCutSeq, automatons, active, frames }, null, 2);
    return new Response(method === "HEAD" ? null : bodyText, {
      status: 200,
      headers: {
        ...cors,
        "Content-Type": "application/json; charset=utf-8",
        "Content-Length": String(Buffer.byteLength(bodyText)),
        "x-causal-cut-seq": String(causalCutSeq),
        "Cache-Control": "no-store",
        "Vary": "Origin",
        "X-Content-Type-Options": "nosniff",
      },
    });
  }

  if (method === "GET" && path === "/api/moore/core-objects") {
    return json({
      ok: true,
      namingPriority: ["computational-theory", "oh-my-x", "most-used-across-tools"],
      models: COMPUTATIONAL_MODELS,
      objects: CORE_OBJECTS,
      harnessFamilies: HARNESS_FAMILY_LABELS,
    });
  }

  if (method === "GET" && path === "/api/moore/harness-capabilities") {
    return json({
      ok: true,
      profiles: listHarnessCapabilities(),
      unsupported: unsupportedHarnessIds().map((harnessId) => ({
        harnessId,
        ...capabilitySummaryForHarnessId(harnessId, false),
      })),
    });
  }

  if (method === "GET" && path === "/api/moore/options") {
    const automatonId = url.searchParams.get("automatonId");
    const options = buildOptionsFromStore(ctx.store);
    return json({ ok: true, options, ...(automatonId ? { automatonId } : {}) });
  }

  if (method === "GET" && path === "/api/quals") {
    return json({
      ok: true,
      default: DEFAULT_QUAL_ID,
      quals: QUAL_CATALOG,
    });
  }

  if (method === "POST" && path === "/api/quals/select") {
    if (reqOrigin && !isLocalLoopbackOrigin(reqOrigin)) {
      return json({ ok: false, error: "Loopback origin required" }, 403);
    }
    if (!ctx.sessionLedger) {
      return json({ ok: false, error: "Session qual ledger unavailable" }, 503);
    }
    try {
      const body = (await req.json()) as Record<string, unknown>;
      const sessionId = typeof body?.sessionId === "string" ? body.sessionId.trim() : "";
      if (!sessionId) return json({ ok: false, error: "sessionId is required" }, 400);
      const nested =
        body?.targets && typeof body.targets === "object" && !Array.isArray(body.targets)
          ? (body.targets as Record<string, unknown>)
          : {};
      const pick = (key: string): unknown => (nested[key] !== undefined ? nested[key] : body[key]);
      const candidate: Record<string, unknown> = {
        activeQualId: pick("activeQualId") ?? pick("qualId") ?? pick("qual") ?? DEFAULT_QUAL_ID,
      };
      for (const key of ["maxCostUsd", "maxDurationMs", "minQualityScore"]) {
        const value = pick(key);
        if (value !== undefined) candidate[key] = value;
      }
      const validation = validateQualTargets(candidate);
      if (!validation.ok || !validation.targets) {
        return json({ ok: false, error: validation.errors.join("; ") || "invalid qual targets" }, 400);
      }
      const selection = ctx.sessionLedger.selectQual(sessionId, validation.targets);
      const summary = ctx.sessionLedger.getSessionSummary(sessionId);
      const causalCutSeq = ctx.stepDebugger.nextCausalCutSeq();
      ctx.livestreamHub?.broadcast("state-sync", {
        verb: "qual.select",
        origin: "ui",
        sessionId,
        activeQualId: selection.activeQualId,
        targets: selection.targets,
        causalCutSeq,
        at: new Date().toISOString(),
      });
      return json(
        {
          ok: true,
          sessionId,
          selection,
          targets: selection.targets,
          activeQual: summary.activeQual,
          summary,
          causalCutSeq,
        },
        200,
        { "x-causal-cut-seq": String(causalCutSeq) },
      );
    } catch (err) {
      return json({ ok: false, error: err instanceof Error ? err.message : String(err) }, 400);
    }
  }

  const sessionLedgerMatch = /^\/api\/sessions\/([^/]+)\/ledger$/.exec(path);
  if (method === "GET" && sessionLedgerMatch) {
    if (reqOrigin && !isLocalLoopbackOrigin(reqOrigin)) {
      return json({ ok: false, error: "Loopback origin required" }, 403);
    }
    if (!ctx.sessionLedger) {
      return json({ ok: false, error: "Session qual ledger unavailable" }, 503);
    }
    const sessionId = safeDecodeURIComponent(sessionLedgerMatch[1]!);
    if (sessionId === null || !sessionId.trim()) {
      return json({ ok: false, error: "Invalid session id" }, 400);
    }
    const summary = ctx.sessionLedger.getSessionSummary(sessionId.trim());
    return json({ ok: true, ...summary, summary });
  }

  if (method === "POST" && path === "/api/evals/run") {
    if (reqOrigin && !isLocalLoopbackOrigin(reqOrigin)) {
      return json({ ok: false, error: "Loopback origin required" }, 403);
    }
    if (!ctx.evalRunnerBridge) {
      return json({ ok: false, error: "Eval runner bridge unavailable" }, 503);
    }
    try {
      const body = (await req.json()) as Record<string, unknown>;
      const sessionId =
        typeof body?.sessionId === "string" && body.sessionId.trim() ? body.sessionId.trim() : "default";
      const automatonId =
        typeof body?.automatonId === "string" && body.automatonId.trim()
          ? body.automatonId.trim()
          : ctx.store.listAutomatons()[0]?.automatonId ?? null;
      const rawBaseUrl = body?.baseUrl;
      const baseUrl = rawBaseUrl === undefined ? ctx.baseUrl : (rawBaseUrl as string);
      const run = await ctx.evalRunnerBridge.run({
        sessionId,
        dir: typeof body?.dir === "string" ? body.dir : "",
        qual: typeof body?.qual === "string" ? body.qual : undefined,
        baseUrl,
        automatonId,
        mooreDir: typeof body?.mooreDir === "string" ? body.mooreDir : resolveMooreRepoRoot(ctx.workspaceRoot),
        timeoutMs: typeof body?.timeoutMs === "number" ? body.timeoutMs : undefined,
      });
      if (run.spawnError) {
        return json({ ok: false, error: `eval runner failed to spawn: ${run.spawnError}`, ...run }, 500);
      }
      let ledgerEntry = null;
      if (ctx.sessionLedger) {
        const usage = extractEvalUsage(run.scorecard, {
          qual: run.qual,
          fallbackDurationMs: run.durationMs,
          exitCode: run.exitCode,
          timedOut: run.timedOut,
        });
        ledgerEntry = ctx.sessionLedger.recordUsage({
          ...usage,
          sessionId,
          automatonId,
        });
      }
      if (run.timedOut) {
        return json(
          {
            ok: false,
            error: "eval run timed out",
            sessionId,
            ...run,
            ledgerEntry,
            summary: ctx.sessionLedger?.getSessionSummary(sessionId) ?? null,
          },
          504,
        );
      }
      const causalCutSeq = ctx.stepDebugger.nextCausalCutSeq();
      ctx.livestreamHub?.broadcast("state-sync", {
        verb: "eval.run",
        origin: "ui",
        sessionId,
        exitCode: run.exitCode,
        causalCutSeq,
        at: new Date().toISOString(),
      });
      return json(
        {
          ok: true,
          sessionId,
          passed: run.exitCode === 0,
          ...run,
          ledgerEntry,
          summary: ctx.sessionLedger?.getSessionSummary(sessionId) ?? null,
          causalCutSeq,
        },
        200,
        { "x-causal-cut-seq": String(causalCutSeq) },
      );
    } catch (err) {
      if (err instanceof EvalRunnerBusyError) {
        return json({ ok: false, error: err.message, code: err.code }, 409);
      }
      if (err instanceof EvalRunnerValidationError) {
        return json({ ok: false, error: err.message, code: err.code }, 400);
      }
      return json({ ok: false, error: err instanceof Error ? err.message : String(err) }, 500);
    }
  }

  if (method === "GET" && path === "/api/panels/docked") {
    if (reqOrigin && !isLocalLoopbackOrigin(reqOrigin)) {
      return json({ ok: false, error: "Loopback origin required" }, 403);
    }
    if (!ctx.sessionLedger) {
      return json({ ok: false, error: "Session qual ledger unavailable" }, 503);
    }
    const sessionId = (url.searchParams.get("sessionId") ?? "").trim();
    if (!sessionId) return json({ ok: false, error: "sessionId query parameter is required" }, 400);
    return json(
      buildDockedPanelFeed({
        sessionId,
        store: ctx.store,
        stepQueue: ctx.stepQueue,
        stepDebugger: ctx.stepDebugger,
        sessionLedger: ctx.sessionLedger,
        baseUrl: ctx.baseUrl,
      }),
    );
  }

  if (method === "GET" && path === "/api/moore/definition-formats") {
    return json(definitionFormatsPayload());
  }

  if (method === "GET" && path === "/api/stealth") {
    return json({ ok: true, stealth: ctx.store.getStealthMode() });
  }

  if (method === "POST" && path === "/api/stealth") {
    try {
      const body = (await req.json()) as { enabled?: unknown };
      if (typeof body?.enabled !== "boolean") {
        return json({ ok: false, error: "enabled boolean is required" }, 400);
      }
      const out = await dispatchSymmetricCommand(ctx, {
        verb: body.enabled ? "stealth.enable" : "stealth.disable",
        origin: "ui",
        args: {},
      });
      return json(out, 200, { "x-causal-cut-seq": String(out.causalCutSeq) });
    } catch (err) {
      return json({ ok: false, error: err instanceof Error ? err.message : String(err) }, 400);
    }
  }

  if (method === "GET" && path === "/api/harnesses/debug/adapters") {
    const adapters = listHarnessDebugAdapters(DEBUGGER_REPO_ROOT);
    return json({
      ok: true,
      requiredHarnessIds: [...REQUIRED_HARNESS_DEBUG_IDS],
      allHarnessIds: [...ALL_HARNESS_DEBUG_IDS],
      automaticHarnesses: adapters.filter((adapter) => adapter.automatic).map((adapter) => adapter.harnessId),
      adapters,
    });
  }

  const harnessDebugAdapterMatch = /^\/api\/harnesses\/([^/]+)\/debug\/adapter$/.exec(path);
  if (method === "GET" && harnessDebugAdapterMatch) {
    const requestedId = safeDecodeURIComponent(harnessDebugAdapterMatch[1]!);
    if (requestedId === null) {
      return json({ ok: false, error: "Malformed percent-encoding in harness id" }, 400);
    }
    const adapter = getHarnessDebugAdapter(requestedId, DEBUGGER_REPO_ROOT);
    if (!adapter) return json({ ok: false, error: `No debug adapter for ${requestedId}` }, 404);
    return json({ ok: true, adapter });
  }

  if (method === "GET" && path === "/api/harnesses/debug/sessions") {
    const sessions = listHarnessDebugSessions(ctx.store);
    return json({ ok: true, count: sessions.length, sessions });
  }

  if (method === "POST" && path === "/api/harnesses/debug/attach") {
    try {
      const body = (await req.json()) as { harnessId?: string; sessionId?: string };
      if (!body?.harnessId || typeof body.harnessId !== "string") {
        return json({ ok: false, error: "harnessId is required" }, 400);
      }
      const out = attachHarnessDebugSession(ctx, {
        harnessId: body.harnessId,
        sessionId: typeof body.sessionId === "string" ? body.sessionId : undefined,
      });
      return json(out, 200);
    } catch (err) {
      return json({ ok: false, error: err instanceof Error ? err.message : String(err) }, 400);
    }
  }

  if (method === "POST" && path === "/api/harnesses/debug/event") {
    try {
      const body = (await req.json()) as HarnessDebugEventInput;
      const out = await handleHarnessDebugEvent(ctx, body);
      return json(out, 200);
    } catch (err) {
      return json({ ok: false, error: err instanceof Error ? err.message : String(err) }, 400);
    }
  }

  if (method === "POST" && path === "/api/automaton/compile-definition") {
    try {
      const body = (await req.json()) as StructuredDefinitionInput;
      const options = buildOptionsFromStore(ctx.store);
      const validation = validateStructuredDefinition(body, options);
      if (!validation.ok || !validation.definition) {
        return json(
          { ok: false, error: "Definition is not in the enumerated options", errors: validation.errors },
          400,
        );
      }
      const out = await dispatchSymmetricCommand(ctx, {
        verb: "compile.definition",
        origin: "ui",
        args: { definition: validation.definition },
      });
      return json(out, 201, { "x-causal-cut-seq": String(out.causalCutSeq) });
    } catch (err) {
      return json({ ok: false, error: err instanceof Error ? err.message : String(err) }, 400);
    }
  }

  if (method === "POST" && path === "/api/automaton/compile-scxml") {
    try {
      const body = (await req.json()) as { scxml?: string; xml?: string; name?: unknown; dryRun?: boolean };
      const xml = typeof body?.scxml === "string" ? body.scxml : typeof body?.xml === "string" ? body.xml : "";
      if (!xml.trim()) return json({ ok: false, error: "scxml is required" }, 400);
      if (body.name !== undefined) {
        if (typeof body.name !== "string" || !body.name.trim() || body.name.trim().length > 200) {
          return json({ ok: false, error: "name must be a non-empty string (<= 200 chars)" }, 400);
        }
      }
      const validation = validateScxmlDefinition(xml);
      if (!validation.ok || !validation.definition) {
        return json({ ok: false, error: validation.errors.join("; "), errors: validation.errors }, 400);
      }
      const definition =
        typeof body.name === "string" && body.name.trim()
          ? { ...validation.definition, name: body.name.trim() }
          : validation.definition;
      if (body.dryRun) {
        return json({ ok: true, dryRun: true, definition, scxml: serializeScxml(definition) });
      }
      const out = await dispatchSymmetricCommand(ctx, {
        verb: "compile.scxml",
        origin: "ui",
        args: { definition },
      });
      return json(out, 201, { "x-causal-cut-seq": String(out.causalCutSeq) });
    } catch (err) {
      return json({ ok: false, error: err instanceof Error ? err.message : String(err) }, 400);
    }
  }

  if (method === "POST" && path === "/api/automaton/import-sm") {
    try {
      const contentLength = Number(req.headers.get("content-length"));
      if (Number.isFinite(contentLength) && contentLength > MAX_SM_BYTES) {
        return json(
          {
            ok: false,
            error: `.sm payload exceeds maximum of ${MAX_SM_BYTES} bytes`,
            code: "SIZE_LIMIT_EXCEEDED",
            errors: [
              {
                code: "SIZE_LIMIT_EXCEEDED",
                path: "$",
                message: `.sm payload exceeds maximum of ${MAX_SM_BYTES} bytes.`,
              },
            ],
          },
          400,
        );
      }
      let rawBody = "";
      if (req.body) {
        const reader = req.body.getReader();
        const chunks: Uint8Array[] = [];
        let totalBytes = 0;
        try {
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            if (value) {
              totalBytes += value.byteLength;
              if (totalBytes > MAX_SM_BYTES) {
                try {
                  await reader.cancel();
                } catch {}
                return json(
                  {
                    ok: false,
                    error: `.sm payload exceeds maximum of ${MAX_SM_BYTES} bytes`,
                    code: "SIZE_LIMIT_EXCEEDED",
                    errors: [
                      {
                        code: "SIZE_LIMIT_EXCEEDED",
                        path: "$",
                        message: `.sm payload exceeds maximum of ${MAX_SM_BYTES} bytes.`,
                      },
                    ],
                  },
                  400,
                );
              }
              chunks.push(value);
            }
          }
        } finally {
          reader.releaseLock();
        }
        rawBody = Buffer.concat(chunks, totalBytes).toString("utf8");
      } else {
        rawBody = await req.text();
      }
      const parsedRequest = parseSmImportRequestBody(rawBody);
      if (!parsedRequest.ok) {
        return json(
          {
            ok: false,
            error: parsedRequest.errors[0]?.message ?? "Invalid .sm import payload",
            code: parsedRequest.errors[0]?.code ?? "INVALID_SM",
            errors: parsedRequest.errors,
          },
          400,
        );
      }
      const imported =
        parsedRequest.request.kind === "text"
          ? importSmText(parsedRequest.request.text ?? "")
          : importSmDocument(parsedRequest.request.document);
      if (!imported.ok) {
        return json(
          {
            ok: false,
            error: imported.errors[0]?.message ?? "Invalid .sm document",
            code: imported.errors[0]?.code ?? "INVALID_SM",
            errors: imported.errors,
          },
          400,
        );
      }
      const base = {
        ok: true,
        format: "sm",
        version: SM_VERSION,
        source: "sm",
        origin: "ui",
        document: imported.document,
        definition: imported.definition,
        canonicalSm: imported.canonicalSm,
        identity: imported.identity,
      };
      if (parsedRequest.request.dryRun) {
        return json({ ...base, dryRun: true }, 200);
      }
      const out = await dispatchSymmetricCommand(ctx, {
        verb: "compile.sm",
        origin: "ui",
        args:
          parsedRequest.request.kind === "text"
            ? { text: parsedRequest.request.text ?? "" }
            : { document: parsedRequest.request.document },
      });
      return json({ ...out, ...base, automaton: out.automaton, frames: [] }, 201, {
        "x-causal-cut-seq": String(out.causalCutSeq),
      });
    } catch (err) {
      return json({ ok: false, error: err instanceof Error ? err.message : String(err) }, 400);
    }
  }

  const exportSmMatch = /^\/api\/automaton\/([^/]+)\/export\.sm$/.exec(path);
  if (method === "GET" && exportSmMatch) {
    const automatonId = safeDecodeURIComponent(exportSmMatch[1]!);
    if (automatonId === null) {
      return json({ ok: false, error: "Malformed percent-encoding in automaton id" }, 400);
    }
    const automaton = ctx.store.getAutomaton(automatonId);
    if (!automaton) return json({ ok: false, error: "Automaton not found" }, 404);
    const document = smDocumentFromAutomaton(automaton);
    const validation = validateSmDocument(document);
    if (!validation.valid) {
      return json(
        {
          ok: false,
          error: "Automaton cannot be serialized as a valid .sm v0 document",
          errors: validation.errors,
        },
        400,
      );
    }
    const sm = canonicalSmText(document);
    const identity = smIdentity(document);
    if (url.searchParams.get("raw") === "1") {
      const safeFilename = automaton.automatonId.replace(/[^A-Za-z0-9._-]/g, "_");
      return new Response(sm, {
        status: 200,
        headers: {
          ...cors,
          "content-type": `${SM_MEDIA_TYPE}; charset=utf-8`,
          "content-disposition": `attachment; filename="${safeFilename}.sm"`,
          "x-content-type-options": "nosniff",
        },
      });
    }
    return json({ ok: true, format: "sm", version: SM_VERSION, sm, document, identity });
  }

  const exportScxmlMatch = /^\/api\/automaton\/([^/]+)\/export\.scxml$/.exec(path);
  if (method === "GET" && exportScxmlMatch) {
    const automatonId = safeDecodeURIComponent(exportScxmlMatch[1]!);
    if (automatonId === null) {
      return json({ ok: false, error: "Malformed percent-encoding in automaton id" }, 400);
    }
    const automaton = ctx.store.getAutomaton(automatonId);
    if (!automaton) return json({ ok: false, error: "Automaton not found" }, 404);
    const definition = definitionFromAutomaton(automaton);
    const scxml = serializeScxml(definition);
    if (url.searchParams.get("raw") === "1") {
      const safeFilename = automaton.automatonId.replace(/[^A-Za-z0-9._-]/g, "_");
      return new Response(scxml, {
        status: 200,
        headers: {
          ...cors,
          "content-type": "application/scxml+xml; charset=utf-8",
          "content-disposition": `attachment; filename="${safeFilename}.scxml"`,
        },
      });
    }
    return json({ ok: true, format: "scxml", scxml, definition });
  }

  if (method === "GET" && path === "/api/automaton/agent-manifest") {
    const active = ctx.store.listAutomatons()[0] ?? null;
    return json({
      ok: true,
      agentFriendly: true,
      baseUrl: ctx.baseUrl,
      activeAutomatonId: active?.automatonId ?? null,
      activeState: active?.currentState ?? null,
      quickCommands: {
        compileNaturalLanguage: `POST ${ctx.baseUrl}/api/automaton/compile {"name":"My Flow","naturalLanguage":"Start at PLAN. PLAN -> BUILD on ready. When entering BUILD, pause Bash. BUILD -> DONE on pass."}`,
        stepNext: active ? `POST ${ctx.baseUrl}/api/automaton/step {"automatonId":"${active.automatonId}"}` : null,
        timeTravelReset: active ? `POST ${ctx.baseUrl}/api/automaton/time-travel {"automatonId":"${active.automatonId}","stepIndex":0}` : null,
        loadOmcPreset: `POST ${ctx.baseUrl}/api/omc/load-preset {"presetId":"omc-ralph-classic"}`,
        omcFullCatalog: `GET ${ctx.baseUrl}/api/omc/catalog`,
        coreObjects: `GET ${ctx.baseUrl}/api/moore/core-objects`,
        harnessCapabilities: `GET ${ctx.baseUrl}/api/moore/harness-capabilities`,
        enumeratedOptions: `GET ${ctx.baseUrl}/api/moore/options`,
        definitionFormats: `GET ${ctx.baseUrl}/api/moore/definition-formats`,
        stealthStatus: `GET ${ctx.baseUrl}/api/stealth`,
        stealthEnable: `POST ${ctx.baseUrl}/api/stealth {"enabled":true}`,
        stealthDisable: `POST ${ctx.baseUrl}/api/stealth {"enabled":false}`,
        harnessDebugAdapters: `GET ${ctx.baseUrl}/api/harnesses/debug/adapters`,
        harnessDebugSessions: `GET ${ctx.baseUrl}/api/harnesses/debug/sessions`,
        harnessDebugAttach: `POST ${ctx.baseUrl}/api/harnesses/debug/attach {"harnessId":"claude-code-tui","sessionId":"ses-1"}`,
        harnessDebugEvent: `POST ${ctx.baseUrl}/api/harnesses/debug/event {"harnessId":"claude-code-tui","sessionId":"ses-1","event":"UserPromptSubmit"}`,
        breakpointSlash: `POST ${ctx.baseUrl}/api/breakpoints/command {"command":"/breakpoint Bash pause before running shell"}`,
        breakpointSlashList: `POST ${ctx.baseUrl}/api/breakpoints/command {"command":"/breakpoint list"}`,
        breakpointSlashClear: `POST ${ctx.baseUrl}/api/breakpoints/command {"command":"/breakpoint clear"}`,
        breakpointRedefine: `POST ${ctx.baseUrl}/api/breakpoints/redefine {"breakId":"brk-...","definition":{"name":"Redefined Moore Machine","machineKind":"moore","states":[{"id":"IDLE","kind":"initial","output":"0"},{"id":"DONE","kind":"accept","output":"1"}],"transitions":[{"from":"IDLE","to":"DONE","event":"complete"}]}}` ,
        forkList: `GET ${ctx.baseUrl}/api/forks`,
        forkCreate: `POST ${ctx.baseUrl}/api/forks {"snapshotId":"frz-...","branchName":"alt"}`,
        forkOperate: `POST ${ctx.baseUrl}/api/forks/operate {"forkId":"fork-...","action":"step","event":"complete"}`,
        forkDiff: `POST ${ctx.baseUrl}/api/forks/diff {"forkA":"alt","forkB":"main"}`,
        imageCreate: `POST ${ctx.baseUrl}/api/images {"automatonId":"aut-...","note":"base image"}`,
        imageList: `GET ${ctx.baseUrl}/api/images`,
        imageReload: `POST ${ctx.baseUrl}/api/images/reload {"imageId":"img-...","mode":"in-place"}`,
        c4Levels: `GET ${ctx.baseUrl}/api/c4/levels`,
        c4Tree: `GET ${ctx.baseUrl}/api/c4/tree`,
        c4Navigate: `POST ${ctx.baseUrl}/api/c4/navigate {"nodeId":"c4:context:opencode","direction":"down"}`,
        c4McpServer: `bun ${resolveDebuggerRepoRoot(ctx.workspaceRoot).replace(/\\/g, "/")}/packages/debugger/debugger-service/hooks/moore-c4-mcp.mjs`,
        simpleModeStatus: `GET ${ctx.baseUrl}/api/simple-mode`,
        simpleModeEnable: `POST ${ctx.baseUrl}/api/simple-mode {"enabled":true}`,
        simpleModeDisable: `POST ${ctx.baseUrl}/api/simple-mode {"enabled":false}`,
        simpleModeProof: `POST ${ctx.baseUrl}/api/simple-mode/proof`,
        controlIcons: `GET ${ctx.baseUrl}/api/control-icons`,
        controlRecord: `POST ${ctx.baseUrl}/api/control-icons/action {"action":"record"}`,
        controlPause: `POST ${ctx.baseUrl}/api/control-icons/action {"action":"pause"}`,
        controlDebug: `POST ${ctx.baseUrl}/api/control-icons/action {"action":"debug"}`,
        controlRun: `POST ${ctx.baseUrl}/api/control-icons/action {"action":"run"}`,
        compileDefinition: `POST ${ctx.baseUrl}/api/automaton/compile-definition {"name":"Structured Moore Machine","machineKind":"moore","states":[{"id":"IDLE","kind":"initial","output":"0"},{"id":"DONE","kind":"accept","output":"1"}],"transitions":[{"from":"IDLE","to":"DONE","event":"complete"}]}`,
        compileScxml: `POST ${ctx.baseUrl}/api/automaton/compile-scxml {"scxml":"<scxml ...>...</scxml>"}`,
        exportScxml: active ? `GET ${ctx.baseUrl}/api/automaton/${active.automatonId}/export.scxml` : null,
        smImport: `POST ${ctx.baseUrl}/api/automaton/import-sm {"sm":"<.sm v0 JSON text>","dryRun":false}`,
        smExport: active ? `GET ${ctx.baseUrl}/api/automaton/${active.automatonId}/export.sm` : null,
        programPlan: `POST ${ctx.baseUrl}/api/program/plan {"source":"<.sm|.scxml|.co text>","target":"auto"}`,
        programLoad: `POST ${ctx.baseUrl}/api/program/load {"source":"<.sm|.scxml|.co text>","target":"auto","apply":false}`,
      },
      mcpServerAlias: "svc-vis-b (kit-vis-b@dev-kit-local)",
    });
  }

  if (method === "POST" && path === "/api/automaton/compile") {
    try {
      const body = (await req.json()) as { name?: string; naturalLanguage?: string };
      if (!body?.naturalLanguage || !body.naturalLanguage.trim()) {
        return json({ ok: false, error: "naturalLanguage is required" }, 400);
      }
      const out = await dispatchSymmetricCommand(ctx, {
        verb: "compile",
        origin: "ui",
        args: { name: body.name || "Custom NL Automaton", naturalLanguage: body.naturalLanguage },
      });
      return json(out, 201, { "x-causal-cut-seq": String(out.causalCutSeq) });
    } catch (err) {
      return json({ ok: false, error: err instanceof Error ? err.message : String(err) }, 400);
    }
  }

  if (method === "POST" && path === "/api/automaton/step") {
    try {
      const body = (await req.json()) as Record<string, unknown>;
      const out = await dispatchSymmetricCommand(ctx, { verb: "step", origin: "ui", args: body });
      return json(out, 200, { "x-causal-cut-seq": String(out.causalCutSeq) });
    } catch (err) {
      return json({ ok: false, error: err instanceof Error ? err.message : String(err) }, 400);
    }
  }

  if (method === "POST" && path === "/api/automaton/time-travel") {
    try {
      const body = (await req.json()) as Record<string, unknown>;
      const out = await dispatchSymmetricCommand(ctx, { verb: "rewind", origin: "ui", args: body });
      return json(out, 200, { "x-causal-cut-seq": String(out.causalCutSeq) });
    } catch (err) {
      return json({ ok: false, error: err instanceof Error ? err.message : String(err) }, 400);
    }
  }

  if (method === "POST" && path === "/api/automaton/toggle-breakpoint") {
    try {
      const body = (await req.json()) as { automatonId?: string; transitionId?: string };
      const out = await dispatchSymmetricCommand(ctx, { verb: "breakpoint.toggle", origin: "ui", args: body });
      if (!out.automaton) return json({ ok: false, error: "Automaton not found" }, 404);
      return json(out, 200, { "x-causal-cut-seq": String(out.causalCutSeq) });
    } catch (err) {
      return json({ ok: false, error: err instanceof Error ? err.message : String(err) }, 400);
    }
  }

  if (method === "POST" && path === "/api/automaton/freeze") {
    try {
      const body = (await req.json()) as { automatonId?: string; frozen?: boolean };
      const verb = body?.frozen ? "freeze" : "resume";
      const out = await dispatchSymmetricCommand(ctx, { verb, origin: "ui", args: body });
      return json(out, 200, { "x-causal-cut-seq": String(out.causalCutSeq) });
    } catch (err) {
      return json({ ok: false, error: err instanceof Error ? err.message : String(err) }, 400);
    }
  }

  if (method === "GET" && path === "/api/omc/catalog") {
    const refresh = url.searchParams.get("refresh") === "1";
    const catalog = scanOmcFullCatalog(ctx.workspaceRoot, refresh);
    return json({ ok: true, ...catalog });
  }

  if (method === "POST" && path === "/api/omc/load-preset") {
    try {
      const body = (await req.json()) as { presetId?: string };
      const out = await dispatchSymmetricCommand(ctx, { verb: "preset.load", origin: "ui", args: body });
      return json(out, 201, { "x-causal-cut-seq": String(out.causalCutSeq) });
    } catch (err) {
      return json({ ok: false, error: err instanceof Error ? err.message : String(err) }, 400);
    }
  }

  // Track 2: Freeze / Fork / Replay / Branch Diff Time-Machine routes
  if (method === "GET" && path === "/api/automaton/branches") {
    return json({ ok: true, snapshots: ctx.timeMachine.listSnapshots(40) });
  }

  if (method === "POST" && path === "/api/automaton/snapshot") {
    try {
      const body = (await req.json()) as Record<string, unknown>;
      const out = await dispatchSymmetricCommand(ctx, { verb: "snapshot", origin: "ui", args: body });
      return json(out, 201, { "x-causal-cut-seq": String(out.causalCutSeq) });
    } catch (err) {
      return json({ ok: false, error: err instanceof Error ? err.message : String(err) }, 400);
    }
  }

  if (method === "POST" && path === "/api/automaton/fork") {
    try {
      const body = (await req.json()) as Record<string, unknown>;
      const out = await dispatchSymmetricCommand(ctx, { verb: "fork", origin: "ui", args: body });
      return json(out, 201, { "x-causal-cut-seq": String(out.causalCutSeq) });
    } catch (err) {
      return json({ ok: false, error: err instanceof Error ? err.message : String(err) }, 400);
    }
  }

  if (method === "POST" && path === "/api/automaton/replay") {
    try {
      const body = (await req.json()) as Record<string, unknown>;
      const out = await dispatchSymmetricCommand(ctx, { verb: "replay", origin: "ui", args: body });
      return json(out.replay, 200, { "x-causal-cut-seq": String(out.causalCutSeq) });
    } catch (err) {
      return json({ ok: false, error: err instanceof Error ? err.message : String(err) }, 400);
    }
  }

  if (method === "POST" && path === "/api/automaton/diff-branches") {
    try {
      const body = (await req.json()) as { snapshotA?: string; snapshotB?: string };
      const out = await dispatchSymmetricCommand(ctx, { verb: "branch.diff", origin: "ui", args: body });
      return json(out, 200, { "x-causal-cut-seq": String(out.causalCutSeq) });
    } catch (err) {
      return json({ ok: false, error: err instanceof Error ? err.message : String(err) }, 400);
    }
  }

  if (method === "POST" && path === "/api/breakpoints/redefine") {
    try {
      const body = (await req.json()) as Record<string, unknown>;
      const out = await dispatchSymmetricCommand(ctx, { verb: "breakpoint.redefine", origin: "ui", args: body });
      return json(out, 200, { "x-causal-cut-seq": String(out.causalCutSeq) });
    } catch (err) {
      return json({ ok: false, error: err instanceof Error ? err.message : String(err) }, 400);
    }
  }

  if (method === "GET" && path === "/api/forks") {
    try {
      const limit = parseLimitParam(url.searchParams.get("limit"), 100, 500);
      const out = await dispatchSymmetricCommand(ctx, { verb: "fork.list", origin: "ui", args: { limit } });
      return json(out, 200, { "x-causal-cut-seq": String(out.causalCutSeq) });
    } catch (err) {
      return json({ ok: false, error: err instanceof Error ? err.message : String(err) }, 400);
    }
  }

  if (method === "POST" && path === "/api/forks") {
    try {
      const body = (await req.json()) as Record<string, unknown>;
      const out = await dispatchSymmetricCommand(ctx, { verb: "fork.create", origin: "ui", args: body });
      return json(out, 201, { "x-causal-cut-seq": String(out.causalCutSeq) });
    } catch (err) {
      return json({ ok: false, error: err instanceof Error ? err.message : String(err) }, 400);
    }
  }

  if (method === "POST" && path === "/api/forks/select") {
    try {
      const body = (await req.json()) as Record<string, unknown>;
      const out = await dispatchSymmetricCommand(ctx, { verb: "fork.select", origin: "ui", args: body });
      return json(out, 200, { "x-causal-cut-seq": String(out.causalCutSeq) });
    } catch (err) {
      return json({ ok: false, error: err instanceof Error ? err.message : String(err) }, 400);
    }
  }

  if (method === "POST" && path === "/api/forks/lineage") {
    try {
      const body = (await req.json()) as Record<string, unknown>;
      const out = await dispatchSymmetricCommand(ctx, { verb: "fork.lineage", origin: "ui", args: body });
      return json(out, 200, { "x-causal-cut-seq": String(out.causalCutSeq) });
    } catch (err) {
      return json({ ok: false, error: err instanceof Error ? err.message : String(err) }, 400);
    }
  }

  if (method === "POST" && path === "/api/forks/operate") {
    try {
      const body = (await req.json()) as Record<string, unknown>;
      const action = String(body.action || "step");
      const allowed = new Set(["step", "freeze", "snapshot", "resume", "rewind"]);
      if (!allowed.has(action)) {
        return json({ ok: false, error: `Unsupported fork action: ${action}` }, 400);
      }
      const out = await dispatchSymmetricCommand(ctx, {
        verb: `fork.${action}` as SymmetricCommand["verb"],
        origin: "ui",
        args: body,
      });
      return json(out, 200, { "x-causal-cut-seq": String(out.causalCutSeq) });
    } catch (err) {
      return json({ ok: false, error: err instanceof Error ? err.message : String(err) }, 400);
    }
  }

  if (method === "POST" && path === "/api/forks/diff") {
    try {
      const body = (await req.json()) as Record<string, unknown>;
      const out = await dispatchSymmetricCommand(ctx, { verb: "fork.diff", origin: "ui", args: body });
      return json(out, 200, { "x-causal-cut-seq": String(out.causalCutSeq) });
    } catch (err) {
      return json({ ok: false, error: err instanceof Error ? err.message : String(err) }, 400);
    }
  }

  if (method === "GET" && path === "/api/images") {
    try {
      const limit = parseLimitParam(url.searchParams.get("limit"), 100, 500);
      const out = await dispatchSymmetricCommand(ctx, { verb: "image.list", origin: "ui", args: { limit } });
      return json(out, 200, { "x-causal-cut-seq": String(out.causalCutSeq) });
    } catch (err) {
      return json({ ok: false, error: err instanceof Error ? err.message : String(err) }, 400);
    }
  }

  if (method === "POST" && path === "/api/images") {
    try {
      const body = (await req.json()) as Record<string, unknown>;
      const out = await dispatchSymmetricCommand(ctx, { verb: "image.create", origin: "ui", args: body });
      return json(out, 201, { "x-causal-cut-seq": String(out.causalCutSeq) });
    } catch (err) {
      return json({ ok: false, error: err instanceof Error ? err.message : String(err) }, 400);
    }
  }

  if (method === "POST" && path === "/api/images/inspect") {
    try {
      const body = (await req.json()) as Record<string, unknown>;
      const out = await dispatchSymmetricCommand(ctx, { verb: "image.inspect", origin: "ui", args: body });
      return json(out, 200, { "x-causal-cut-seq": String(out.causalCutSeq) });
    } catch (err) {
      return json({ ok: false, error: err instanceof Error ? err.message : String(err) }, 400);
    }
  }

  if (method === "POST" && path === "/api/images/export") {
    try {
      const body = (await req.json()) as Record<string, unknown>;
      const out = await dispatchSymmetricCommand(ctx, { verb: "image.export", origin: "ui", args: body });
      return json(out, 200, { "x-causal-cut-seq": String(out.causalCutSeq) });
    } catch (err) {
      return json({ ok: false, error: err instanceof Error ? err.message : String(err) }, 400);
    }
  }

  if (method === "POST" && path === "/api/images/import") {
    try {
      const contentLength = Number(req.headers.get("content-length"));
      if (Number.isFinite(contentLength) && contentLength > MAX_IMAGE_IMPORT_BYTES) {
        return json(
          {
            ok: false,
            code: "SIZE_LIMIT_EXCEEDED",
            error: `Image payload exceeds maximum of ${MAX_IMAGE_IMPORT_BYTES} bytes`,
          },
          413,
        );
      }
      let rawBody = "";
      if (req.body) {
        const reader = req.body.getReader();
        const chunks: Uint8Array[] = [];
        let totalBytes = 0;
        try {
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            if (value) {
              totalBytes += value.byteLength;
              if (totalBytes > MAX_IMAGE_IMPORT_BYTES) {
                try {
                  await reader.cancel();
                } catch {}
                return json(
                  {
                    ok: false,
                    code: "SIZE_LIMIT_EXCEEDED",
                    error: `Image payload exceeds maximum of ${MAX_IMAGE_IMPORT_BYTES} bytes`,
                  },
                  413,
                );
              }
              chunks.push(value);
            }
          }
        } finally {
          reader.releaseLock();
        }
        rawBody = Buffer.concat(chunks, totalBytes).toString("utf8");
      } else {
        rawBody = await req.text();
        if (Buffer.byteLength(rawBody, "utf8") > MAX_IMAGE_IMPORT_BYTES) {
          return json(
            {
              ok: false,
              code: "SIZE_LIMIT_EXCEEDED",
              error: `Image payload exceeds maximum of ${MAX_IMAGE_IMPORT_BYTES} bytes`,
            },
            413,
          );
        }
      }
      const body = JSON.parse(rawBody) as Record<string, unknown>;
      const out = await dispatchSymmetricCommand(ctx, { verb: "image.import", origin: "ui", args: body });
      return json(out, 200, { "x-causal-cut-seq": String(out.causalCutSeq) });
    } catch (err) {
      return json({ ok: false, error: err instanceof Error ? err.message : String(err) }, 400);
    }
  }

  if (method === "POST" && path === "/api/images/reload") {
    try {
      const body = (await req.json()) as Record<string, unknown>;
      const out = await dispatchSymmetricCommand(ctx, { verb: "image.reload", origin: "ui", args: body });
      return json(out, 200, { "x-causal-cut-seq": String(out.causalCutSeq) });
    } catch (err) {
      return json({ ok: false, error: err instanceof Error ? err.message : String(err) }, 400);
    }
  }

  if (method === "GET" && path === "/api/c4/levels") {
    try {
      const out = await dispatchSymmetricCommand(ctx, { verb: "c4.levels", origin: "ui", args: {} });
      return json(out, 200, { "x-causal-cut-seq": String(out.causalCutSeq) });
    } catch (err) {
      return json({ ok: false, error: err instanceof Error ? err.message : String(err) }, 400);
    }
  }

  if (method === "GET" && path === "/api/c4/tree") {
    try {
      const nodeId = url.searchParams.get("nodeId") || url.searchParams.get("focusId") || undefined;
      const mode = url.searchParams.get("mode") || undefined;
      const args: Record<string, unknown> = {};
      if (nodeId) args.nodeId = nodeId;
      if (mode) args.mode = mode;
      const out = await dispatchSymmetricCommand(ctx, { verb: "c4.tree", origin: "ui", args });
      return json(out, 200, { "x-causal-cut-seq": String(out.causalCutSeq) });
    } catch (err) {
      return json({ ok: false, error: err instanceof Error ? err.message : String(err) }, 400);
    }
  }

  if (method === "POST" && path === "/api/c4/navigate") {
    try {
      const body = (await req.json()) as Record<string, unknown>;
      const out = await dispatchSymmetricCommand(ctx, { verb: "c4.navigate", origin: "ui", args: body });
      return json(out, 200, { "x-causal-cut-seq": String(out.causalCutSeq) });
    } catch (err) {
      return json({ ok: false, error: err instanceof Error ? err.message : String(err) }, 400);
    }
  }

  if (method === "GET" && path === "/api/simple-mode") {
    try {
      const out = await dispatchSymmetricCommand(ctx, { verb: "simpleMode.status", origin: "ui", args: {} });
      return json(out, 200, { "x-causal-cut-seq": String(out.causalCutSeq) });
    } catch (err) {
      return json({ ok: false, error: err instanceof Error ? err.message : String(err) }, 400);
    }
  }

  if (method === "POST" && path === "/api/simple-mode") {
    try {
      const body = (await req.json()) as { enabled?: boolean };
      const out = await dispatchSymmetricCommand(ctx, {
        verb: body?.enabled ? "simpleMode.enable" : "simpleMode.disable",
        origin: "ui",
        args: {},
      });
      return json(out, 200, { "x-causal-cut-seq": String(out.causalCutSeq) });
    } catch (err) {
      return json({ ok: false, error: err instanceof Error ? err.message : String(err) }, 400);
    }
  }

  if (method === "POST" && path === "/api/simple-mode/proof") {
    try {
      const out = await dispatchSymmetricCommand(ctx, { verb: "simpleMode.proof", origin: "ui", args: {} });
      return json(out, 200, { "x-causal-cut-seq": String(out.causalCutSeq) });
    } catch (err) {
      return json({ ok: false, error: err instanceof Error ? err.message : String(err) }, 400);
    }
  }

  if (method === "GET" && path === "/api/control-icons") {
    try {
      const out = await dispatchSymmetricCommand(ctx, { verb: "control.icons", origin: "ui", args: {} });
      return json(out, 200, { "x-causal-cut-seq": String(out.causalCutSeq) });
    } catch (err) {
      return json({ ok: false, error: err instanceof Error ? err.message : String(err) }, 400);
    }
  }

  if (method === "POST" && path === "/api/control-icons/action") {
    try {
      const body = (await req.json()) as { action?: string };
      const action = String(body?.action || "status");
      const allowed = new Set(["status", "record", "pause", "debug", "run"]);
      if (!allowed.has(action)) {
        return json({ ok: false, error: `Unsupported control icon action: ${action}` }, 400);
      }
      const verb = action === "status" ? "control.status" : (`control.${action}` as SymmetricCommand["verb"]);
      const out = await dispatchSymmetricCommand(ctx, { verb, origin: "ui", args: {} });
      return json(out, 200, { "x-causal-cut-seq": String(out.causalCutSeq) });
    } catch (err) {
      return json({ ok: false, error: err instanceof Error ? err.message : String(err) }, 400);
    }
  }

  // Track 3: Interactive Live Step-Pause Queue routes
  if (method === "GET" && path === "/api/step/queue") {
    const onlyPaused = url.searchParams.get("paused") === "1";
    return json({ ok: true, breaks: ctx.stepQueue.listBreaks(onlyPaused, 40) });
  }

  if (method === "POST" && path === "/api/step/pause") {
    try {
      const body = (await req.json()) as Record<string, unknown>;
      const out = await dispatchSymmetricCommand(ctx, { verb: "step.pause", origin: "ui", args: body });
      return json(out, 201, { "x-causal-cut-seq": String(out.causalCutSeq) });
    } catch (err) {
      return json({ ok: false, error: err instanceof Error ? err.message : String(err) }, 400);
    }
  }

  if (method === "POST" && path === "/api/step/resume") {
    try {
      const body = (await req.json()) as Record<string, unknown>;
      const breakId = (body?.breakId as string) || ctx.stepQueue.listBreaks(true, 1)[0]?.breakId;
      if (!breakId) return json({ ok: false, error: "No paused breakId found" }, 404);
      const out = await dispatchSymmetricCommand(ctx, {
        verb: "step.resolve",
        origin: "ui",
        args: { ...body, breakId },
      });
      return json(out, 200, { "x-causal-cut-seq": String(out.causalCutSeq) });
    } catch (err) {
      return json({ ok: false, error: err instanceof Error ? err.message : String(err) }, 400);
    }
  }

  if (method === "POST" && (path === "/api/program/plan" || path === "/api/program/load")) {
    const contentLength = Number(req.headers.get("content-length"));
    if (Number.isFinite(contentLength) && contentLength > MAX_SM_BYTES) {
      return json(
        {
          ok: false,
          code: "SIZE_LIMIT_EXCEEDED",
          error: `Program payload exceeds maximum of ${MAX_SM_BYTES} bytes`,
        },
        413,
      );
    }
    let rawBody = "";
    try {
      if (req.body) {
        const reader = req.body.getReader();
        const chunks: Uint8Array[] = [];
        let totalBytes = 0;
        try {
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            if (value) {
              totalBytes += value.byteLength;
              if (totalBytes > MAX_SM_BYTES) {
                try {
                  await reader.cancel();
                } catch {}
                return json(
                  {
                    ok: false,
                    code: "SIZE_LIMIT_EXCEEDED",
                    error: `Program payload exceeds maximum of ${MAX_SM_BYTES} bytes`,
                  },
                  413,
                );
              }
              chunks.push(value);
            }
          }
        } finally {
          reader.releaseLock();
        }
        rawBody = Buffer.concat(chunks, totalBytes).toString("utf8");
      } else {
        rawBody = await req.text();
      }
    } catch (err) {
      return json({ ok: false, error: err instanceof Error ? err.message : String(err) }, 400);
    }

    let body: Record<string, unknown>;
    try {
      const parsed = JSON.parse(rawBody);
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        return json({ ok: false, code: "ROOT_NOT_OBJECT", error: "Request body must be a JSON object" }, 400);
      }
      body = parsed as Record<string, unknown>;
    } catch (err) {
      return json({ ok: false, code: "INVALID_JSON", error: err instanceof Error ? err.message : String(err) }, 400);
    }

    const source =
      body.source !== undefined
        ? body.source
        : body.program !== undefined
        ? body.program
        : body.text !== undefined
        ? body.text
        : null;
    if (source === null || (typeof source !== "string" && (typeof source !== "object" || Array.isArray(source)))) {
      return json({ ok: false, code: "MISSING_SOURCE", error: "Field 'source' (string or .sm object) is required" }, 400);
    }

    const format = (typeof body.format === "string" ? body.format : "auto") as ProgramFormat | "auto";
    const fileHint = typeof body.fileHint === "string" ? body.fileHint : undefined;
    const target = (
      Array.isArray(body.target)
        ? body.target.map(String)
        : typeof body.target === "string"
        ? body.target
        : "auto"
    ) as ProgramTargetOption | TargetHarnessFamily[];
    const stealth = typeof body.stealth === "boolean" ? body.stealth : undefined;
    const workspaceDir = typeof body.workspaceDir === "string" && body.workspaceDir.trim() ? body.workspaceDir.trim() : undefined;

    try {
      if (path === "/api/program/plan" || body.dryRun === true) {
        const planned = planHarnessProgram(source as string | Record<string, unknown>, {
          format,
          fileHint,
          target,
          stealth,
          workspaceDir,
          repoRoot: DEBUGGER_REPO_ROOT,
          debuggerBaseUrl: ctx.baseUrl,
        });
        return json(planned, 200);
      }

      const applied = applyHarnessProgram(source as string | Record<string, unknown>, {
        store: ctx.store,
        stepDebugger: ctx.stepDebugger,
        stepQueue: ctx.stepQueue,
        format,
        fileHint,
        target,
        stealth,
        workspaceDir,
        applyPlugins: body.apply === true,
        repoRoot: DEBUGGER_REPO_ROOT,
        debuggerBaseUrl: ctx.baseUrl,
      });
      const causalCutSeq = ctx.stepDebugger.nextCausalCutSeq();
      if (ctx.livestreamHub) {
        ctx.livestreamHub.broadcast("state-sync", {
          verb: "program.load",
          origin: "ui",
          causalCutSeq,
          automatonId: applied.spawned.primaryAutomaton.automatonId,
          currentState: applied.spawned.primaryAutomaton.currentState,
          stepCount: applied.spawned.primaryAutomaton.stepCount,
          at: new Date().toISOString(),
        });
      }
      return json({ ...applied, causalCutSeq }, 201, { "x-causal-cut-seq": String(causalCutSeq) });
    } catch (err) {
      if (err instanceof HarnessProgramError) {
        return json({ ok: false, code: err.code, error: err.message, issues: err.issues }, 400);
      }
      return json({ ok: false, error: err instanceof Error ? err.message : String(err) }, 400);
    }
  }

  // Track 4: OMC Combo Execution Engine routes
  if (method === "GET" && path === "/api/omc/combos") {
    return json({ ok: true, combos: OMC_COMBOS });
  }

  if (method === "POST" && path === "/api/omc/combos/run") {
    try {
      const body = (await req.json()) as { comboId?: string };
      const out = await dispatchSymmetricCommand(ctx, { verb: "combo.run", origin: "ui", args: body });
      return json(out, 200, { "x-causal-cut-seq": String(out.causalCutSeq) });
    } catch (err) {
      return json({ ok: false, error: err instanceof Error ? err.message : String(err) }, 400);
    }
  }

  return null;
}
