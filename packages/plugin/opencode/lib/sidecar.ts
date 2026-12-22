import fs from "node:fs";
import path from "node:path";
import { loadConfig, VERSION, type BridgeConfig } from "./config.ts";
import {
  buildSessionAutomaton,
  compactTimestamp,
  mapOpenCodeEvent,
  normalizeOpenCodeEvent,
  sanitizeSessionId,
  slugify,
  type OpenCodeEventInput,
} from "./mapping.ts";
import { extractAutomatonSummary, MooreClient, type MooreClientLike } from "./moore-client.ts";
import { captureScreenshot, type CaptureFn } from "./screenshots.ts";
import { ScreenshotPublisher, type PublisherLike } from "./publisher.ts";
import { redactSecrets } from "./redact.ts";
import { ThreadWatchdog } from "./watchdog.ts";
import {
  repairOrphanedToolResults,
  type GuardMessage,
} from "./tool-pair-guard.ts";
import {
  appendEventLog,
  atomicWriteJson,
  ensureDir,
  listSessionStates,
  newSessionState,
  readSessionState,
  sha256File,
  writeSessionState,
  type MooreSummary,
  type ScreenshotRecord,
} from "./store.ts";

export interface SidecarDeps {
  moore?: MooreClientLike;
  capture?: CaptureFn;
  publisher?: PublisherLike;
  now?: () => Date;
  watchdog?: ThreadWatchdog;
}

export interface ProcessedEventResult {
  ok: boolean;
  accepted: boolean;
  reason?: string;
  eventId: string;
  sessionID?: string;
  sequence?: number;
  moore?: MooreSummary;
  screenshot?: ScreenshotRecord | null;
  captureError?: string | null;
  stealth?: boolean;
  skippedCapture?: boolean;
  repairedToolPairs?: GuardMessage[];
}

export interface SidecarHandle {
  server: ReturnType<typeof Bun.serve>;
  port: number;
  url: string;
  config: BridgeConfig;
  watchdog: ThreadWatchdog;
  processEvent: (input: OpenCodeEventInput & { captureMode?: string }) => Promise<ProcessedEventResult>;
  stop: () => void;
  queueDepth: () => number;
  queueMetrics: () => { queueDepth: number; pendingBySession: Record<string, number>; oldestPendingAgeMs: number | null };
  stats: () => Record<string, unknown>;
}

function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data, null, 2), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });
}

const LOOPBACK_ORIGIN_RE = /^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(?::[1-9]\d{0,4})?$/i;
const LOOPBACK_HOST_RE = /^(?:127\.0\.0\.1|localhost|\[::1\])(?::(\d{1,5}))?$/i;

export const MAX_SIDECAR_BODY_BYTES = 256 * 1024;

export function isLoopbackHostHeader(value: string | null): boolean {
  if (!value) return false;
  const match = value.trim().match(LOOPBACK_HOST_RE);
  if (!match) return false;
  if (match[1] !== undefined) {
    const port = Number(match[1]);
    if (!Number.isInteger(port) || port < 1 || port > 65535) return false;
  }
  return true;
}

function isLoopbackOrigin(origin: string): boolean {
  if (!LOOPBACK_ORIGIN_RE.test(origin)) return false;
  try {
    const parsed = new URL(origin);
    return parsed.pathname === "/" && !parsed.search && !parsed.hash && !parsed.username && !parsed.password;
  } catch {
    return false;
  }
}

async function readBodyWithCap(req: Request, maxBytes: number): Promise<Uint8Array | null> {
  if (!req.body) return new Uint8Array(0);
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        try {
          await reader.cancel();
        } catch {}
        return null;
      }
      chunks.push(value);
    }
  } finally {
    try {
      reader.releaseLock();
    } catch {}
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

async function findExistingSessionAutomaton(
  moore: MooreClientLike,
  name: string,
): Promise<{ automatonId: string; state: string | null; stepCount: number | null } | null> {
  try {
    const listed = (await moore.listAutomatons()) as Record<string, any>;
    const list = Array.isArray(listed?.automatons)
      ? listed.automatons
      : Array.isArray(listed?.automata)
        ? listed.automata
        : [];
    const match = list.find(
      (item: any) => item && item.name === name && typeof item.automatonId === "string" && item.automatonId.trim(),
    );
    if (!match) return null;
    return {
      automatonId: match.automatonId.trim(),
      state: typeof match.currentState === "string" ? match.currentState : typeof match.state === "string" ? match.state : null,
      stepCount: typeof match.stepCount === "number" ? match.stepCount : null,
    };
  } catch {
    return null;
  }
}

export function createSidecarServer(config: BridgeConfig, deps: SidecarDeps = {}): SidecarHandle {
  ensureDir(config.dataDir);
  ensureDir(path.join(config.dataDir, "sessions"));
  ensureDir(path.join(config.dataDir, "screenshots"));

  const moore = deps.moore ?? new MooreClient(config.mooreBaseUrl, config.mooreTimeoutMs);
  const capture = deps.capture ?? captureScreenshot;
  const publisher = deps.publisher ?? new ScreenshotPublisher(config);
  const now = deps.now ?? (() => new Date());
  const watchdog =
    deps.watchdog ??
    new ThreadWatchdog({
      dataDir: config.dataDir,
      pollIntervalMs: config.watchdogPollMs,
      stallThresholdMs: config.watchdogStallMs,
      now: () => now().getTime(),
    });

  const stats = {
    startedAt: new Date().toISOString(),
    eventsSeen: 0,
    processed: 0,
    errors: 0,
    repairedToolCalls: 0,
    inFlightToolCalls: 0,
    lastEventAt: null as string | null,
    lastError: null as string | null,
  };

  interface InFlightToolCall {
    toolCallId: string;
    tool: string;
    input?: Record<string, unknown>;
    startedAt: string;
  }
  const inFlightTools = new Map<string, Map<string, InFlightToolCall>>();

  function extractToolCallId(input: Record<string, unknown>): string | null {
    const payload = input.payload && typeof input.payload === "object" ? (input.payload as Record<string, unknown>) : {};
    const properties =
      input.properties && typeof input.properties === "object" ? (input.properties as Record<string, unknown>) : {};
    const info = input.info && typeof input.info === "object" ? (input.info as Record<string, unknown>) : {};
    const toolCall =
      input.toolCall && typeof input.toolCall === "object" ? (input.toolCall as Record<string, unknown>) : {};
    const candidates = [
      input.toolCallId,
      input.tool_call_id,
      input.callID,
      input.callId,
      payload.toolCallId,
      payload.tool_call_id,
      payload.callID,
      payload.callId,
      properties.toolCallId,
      properties.tool_call_id,
      properties.callID,
      properties.callId,
      info.toolCallId,
      info.tool_call_id,
      info.callID,
      info.callId,
      toolCall.id,
      toolCall.toolCallId,
      toolCall.callID,
    ];
    for (const candidate of candidates) {
      if (typeof candidate === "string" && candidate.trim()) return candidate.trim().slice(0, 128);
    }
    return null;
  }

  function refreshInFlightStat(): void {
    let total = 0;
    for (const calls of inFlightTools.values()) total += calls.size;
    stats.inFlightToolCalls = total;
  }

  function trackToolCallStart(sid: string, toolCallId: string, tool: string, input: Record<string, unknown>, at: string): void {
    const calls = inFlightTools.get(sid) ?? new Map<string, InFlightToolCall>();
    calls.set(toolCallId, {
      toolCallId,
      tool,
      ...(Object.keys(input).length > 0 ? { input } : {}),
      startedAt: at,
    });
    inFlightTools.set(sid, calls);
    refreshInFlightStat();
  }

  function trackToolCallEnd(sid: string, toolCallId: string): void {
    const calls = inFlightTools.get(sid);
    if (!calls) return;
    calls.delete(toolCallId);
    if (calls.size === 0) inFlightTools.delete(sid);
    refreshInFlightStat();
  }

  function flushOrphanedToolCalls(sid: string, reason: string): GuardMessage[] {
    const calls = inFlightTools.get(sid);
    if (!calls || calls.size === 0) return [];
    inFlightTools.delete(sid);
    refreshInFlightStat();
    const messages: GuardMessage[] = [];
    for (const call of calls.values()) {
      messages.push({
        role: "assistant",
        content: [
          {
            type: "tool_use",
            id: call.toolCallId,
            name: call.tool,
            ...(call.input ? { input: call.input } : {}),
          },
        ],
      });
    }
    const repaired = repairOrphanedToolResults(messages, { reason });
    stats.repairedToolCalls += repaired.synthesized.length;
    if (repaired.synthesized.length > 0) {
      appendEventLog(config.dataDir, {
        kind: "tool-pair-repaired",
        sessionID: sid,
        reason,
        synthesized: repaired.synthesized,
        at: now().toISOString(),
      });
    }
    return repaired.messages;
  }

  // Per-session ordered queues: each session stays strictly ordered, while different sessions
  // proceed concurrently and never block each other (no global serial chain).
  const sessionChains = new Map<string, Promise<unknown>>();
  const pendingBySession = new Map<string, number>();
  const pendingSince = new Map<string, number>();
  let pending = 0;

  function enqueueSession<T>(sid: string, fn: () => Promise<T>): Promise<T> {
    pending++;
    const count = (pendingBySession.get(sid) || 0) + 1;
    pendingBySession.set(sid, count);
    if (count === 1) pendingSince.set(sid, Date.now());
    const prev = sessionChains.get(sid) ?? Promise.resolve();
    const run = prev.then(fn, fn);
    const cleanup = run
      .then(
        () => undefined,
        () => undefined,
      )
      .finally(() => {
        pending--;
        const left = (pendingBySession.get(sid) || 1) - 1;
        if (left <= 0) {
          pendingBySession.delete(sid);
          pendingSince.delete(sid);
        } else {
          pendingBySession.set(sid, left);
        }
      });
    sessionChains.set(sid, cleanup);
    void cleanup.then(() => {
      if (sessionChains.get(sid) === cleanup) sessionChains.delete(sid);
    });
    return run;
  }

  function queueMetrics(): { queueDepth: number; pendingBySession: Record<string, number>; oldestPendingAgeMs: number | null } {
    const t = Date.now();
    let oldest: number | null = null;
    for (const started of pendingSince.values()) {
      const age = t - started;
      // Oldest pending age = max age across sessions (a fresh event must not mask an old pending one).
      oldest = oldest === null ? age : Math.max(oldest, age);
    }
    return {
      queueDepth: pending,
      pendingBySession: Object.fromEntries(pendingBySession.entries()),
      oldestPendingAgeMs: oldest,
    };
  }

  let stealthCache = { at: 0, enabled: false };
  async function isStealthMode(): Promise<boolean> {
    if (Date.now() - stealthCache.at < 2500) return stealthCache.enabled;
    try {
      const res = await fetch(`${config.mooreBaseUrl}/api/stealth`, { signal: AbortSignal.timeout(1000) });
      if (res.ok) {
        const data = (await res.json()) as any;
        stealthCache = { at: Date.now(), enabled: Boolean(data?.stealth?.enabled ?? data?.enabled) };
      } else if (res.status === 404 && !stealthCache.enabled) {
        stealthCache = { at: Date.now(), enabled: false };
      } else {
        stealthCache = { at: Date.now(), enabled: stealthCache.enabled };
      }
    } catch {
      stealthCache = { at: Date.now(), enabled: stealthCache.enabled };
    }
    return stealthCache.enabled;
  }

  async function forwardSlashBreakpointCommand(text: string | null): Promise<void> {
    if (!text || !/(?:^|\s)\/(?:breakpoints?|break|bp)(?:\s|$)/i.test(text)) return;
    try {
      await fetch(`${config.mooreBaseUrl}/api/breakpoints/command`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ command: text, prompt: text, origin: "opencode" }),
        signal: AbortSignal.timeout(1500),
      });
    } catch {}
  }

  async function processEvent(
    input: OpenCodeEventInput & { captureMode?: string; toolCallId?: unknown; callID?: unknown; callId?: unknown },
  ): Promise<ProcessedEventResult> {
    const ev = normalizeOpenCodeEvent(input, now());
    stats.eventsSeen++;
    stats.lastEventAt = ev.timestamp;
    const eventSid = ev.sessionID;
    const toolCallId = extractToolCallId(input as unknown as Record<string, unknown>);
    const rawPayload =
      input.payload && typeof input.payload === "object" ? (input.payload as Record<string, unknown>) : {};
    const inputRecord = input as unknown as Record<string, unknown>;
    const rawToolInputRaw =
      rawPayload.input ?? rawPayload.args ?? inputRecord.input ?? inputRecord.args ?? rawPayload.tool_input;
    const rawToolInput =
      rawToolInputRaw && typeof rawToolInputRaw === "object" && !Array.isArray(rawToolInputRaw)
        ? (rawToolInputRaw as Record<string, unknown>)
        : {};
    if (toolCallId) {
      if (ev.type === "tool.execute.before" || ev.type === "tool.call" || ev.type === "tool.before") {
        trackToolCallStart(eventSid, toolCallId, ev.tool || "unknown", rawToolInput, ev.timestamp);
      } else if (ev.type === "tool.execute.after" || ev.type === "tool") {
        trackToolCallEnd(eventSid, toolCallId);
      }
    }
    let repairedToolPairs: GuardMessage[] = [];
    const terminalReason =
      ev.type === "session.idle" || ev.type === "idle"
        ? "session_idle"
        : ev.type === "session.complete" || ev.type === "complete"
        ? "session_complete"
        : ev.type === "session.aborted" || ev.type === "session.abort" || ev.type === "session.error"
        ? "aborted"
        : ev.type === "session.forked" || ev.type === "forked"
        ? "forked"
        : ev.type === "tool.timeout"
        ? "timeout"
        : null;
    if (terminalReason) {
      repairedToolPairs = flushOrphanedToolCalls(eventSid, terminalReason);
    }
    const withRepair = <T extends ProcessedEventResult>(result: T): T =>
      repairedToolPairs.length > 0
        ? ({ ...result, repairedToolPairs } as T)
        : result;
    // Primary path: event trigger updates thread state immediately.
    watchdog.noteTrigger({
      type: ev.type,
      source: "opencode-hook",
      sessionID: ev.sessionID,
      detail: { eventId: ev.eventId, tool: ev.tool },
      at: ev.timestamp,
    });
    const mapping = mapOpenCodeEvent(ev);
    if (!mapping) {
      appendEventLog(config.dataDir, { kind: "ignored", eventId: ev.eventId, sessionID: ev.sessionID, type: ev.type, at: ev.timestamp });
      return withRepair({ ok: true, accepted: false, reason: `unmapped event type: ${ev.type}`, eventId: ev.eventId, sessionID: ev.sessionID });
    }

    const sid = ev.sessionID;
    await forwardSlashBreakpointCommand(ev.type === "prompt" ? (ev.textRaw ?? ev.textPreview) : null);
    const model = buildSessionAutomaton(sid);
    const state = readSessionState(config.dataDir, sid, model.name) ?? newSessionState(sid, model.name, ev.timestamp);
    state.automatonName = model.name;

    const mooreSummary: MooreSummary = {
      ok: false,
      error: null,
      skipped: mapping.stepEvent === null,
      verb: mapping.stepEvent ? "step" : null,
      event: mapping.stepEvent,
      automatonId: state.automatonId,
      automatonName: model.name,
      state: state.state,
      stepCount: state.stepCount,
    };

    if (mapping.stepEvent) {
      try {
        if (!state.automatonId) {
          const existing = await findExistingSessionAutomaton(moore, model.name);
          if (existing) {
            state.automatonId = existing.automatonId;
            if (existing.state) state.state = existing.state;
            if (existing.stepCount !== null) state.stepCount = existing.stepCount;
          } else {
            const compiled = await moore.dispatch(
              "compile",
              { name: model.name, naturalLanguage: model.naturalLanguage },
              "opencode",
            );
            const summary = extractAutomatonSummary(compiled);
            if (!summary.automatonId) {
              throw new Error("Moore compile returned no automatonId; refusing to step the default automaton");
            }
            state.automatonId = summary.automatonId;
            if (summary.state) state.state = summary.state;
            if (summary.stepCount !== null) state.stepCount = summary.stepCount;
            mooreSummary.compileOk = true;
          }
        }
        const stepped = await moore.dispatch(
          "step",
          {
            automatonId: state.automatonId,
            event: mapping.stepEvent,
            context: {
              origin: "opencode",
              sessionID: sid,
              eventId: ev.eventId,
              eventType: ev.type,
              tool: ev.tool,
            },
          },
          "opencode",
        );
        const summary = extractAutomatonSummary(stepped);
        if (summary.automatonId) state.automatonId = summary.automatonId;
        if (summary.state) state.state = summary.state;
        if (summary.stepCount !== null) state.stepCount = summary.stepCount;
        mooreSummary.ok = true;
        mooreSummary.error = null;
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        if (/not found/i.test(message) && state.automatonId) {
          state.automatonId = null;
        }
        mooreSummary.ok = false;
        mooreSummary.error = message;
        stats.lastError = message;
      }
      mooreSummary.automatonId = state.automatonId;
      mooreSummary.state = state.state;
      mooreSummary.stepCount = state.stepCount;
    }

    const nextSeq = state.sequence + 1;
    const capturedAt = now().toISOString();
    if (await isStealthMode()) {
      state.sequence = nextSeq;
      state.updatedAt = capturedAt;
      writeSessionState(config.dataDir, state);
      stats.processed++;
      appendEventLog(config.dataDir, {
        kind: "stealth-skip",
        eventId: ev.eventId,
        sessionID: sid,
        type: ev.type,
        tool: ev.tool,
        moore: mooreSummary,
        at: capturedAt,
      });
      return withRepair({
        ok: true,
        accepted: true,
        eventId: ev.eventId,
        sessionID: sid,
        sequence: nextSeq,
        moore: mooreSummary,
        screenshot: null,
        captureError: null,
        stealth: true,
        skippedCapture: true,
      });
    }
    const eventSlug = slugify(ev.tool || ev.reason || ev.type.replace(/^session\./, ""), "event");
    const baseName = `${String(nextSeq).padStart(3, "0")}-${eventSlug}-${compactTimestamp(capturedAt)}.png`;
    const localFile = path.join(config.dataDir, "screenshots", sid, baseName);

    // Per-call override lets an agent/user force a PC (desktop) screenshot via POST /api/capture.
    const requestedMode = input.captureMode;
    const captureMode =
      requestedMode === "desktop" || requestedMode === "both" || requestedMode === "moore"
        ? requestedMode
        : config.captureMode;

    try {
      if (config.screenshotsDisabled) {
        throw new Error("screenshot capture disabled (MOORE_SCREENSHOTS_DISABLED)");
      }
      const cap = await capture({ mode: captureMode, url: config.mooreScreenshotUrl, outPath: localFile, config });
      const sha256 = sha256File(localFile);
      const record: ScreenshotRecord = {
        id: `shot-${sha256.slice(0, 16)}`,
        sequence: nextSeq,
        eventId: ev.eventId,
        capturedAt,
        eventType: ev.type,
        tool: ev.tool,
        reason: ev.reason ?? mapping.label,
        file: null,
        localFile,
        sha256,
        bytes: fs.statSync(localFile).size,
        targetUrl: cap.targetUrl,
        method: cap.method,
        extraFiles: cap.extraFiles || [],
        moore: mooreSummary,
      };
      const published = await publisher.publish({ sessionID: sid, record, localFile });
      record.file = published.relativeFile || null;
      record.repo = {
        name: published.repo,
        branch: published.branch,
        commit: published.commit,
        pushed: published.pushed,
        error: published.error ?? null,
      };
      state.sequence = nextSeq;
      state.captures.push(record);
      state.updatedAt = capturedAt;
      writeSessionState(config.dataDir, state);
      stats.processed++;
      appendEventLog(config.dataDir, {
        kind: "processed",
        eventId: ev.eventId,
        sessionID: sid,
        type: ev.type,
        tool: ev.tool,
        textPreview: ev.textPreview ? redactSecrets(ev.textPreview) : null,
        moore: mooreSummary,
        screenshot: {
          file: record.file,
          localFile,
          sha256,
          method: record.method,
          bytes: record.bytes,
        },
        repo: record.repo,
        at: capturedAt,
      });
      return withRepair({
        ok: true,
        accepted: true,
        eventId: ev.eventId,
        sessionID: sid,
        sequence: nextSeq,
        moore: mooreSummary,
        screenshot: record,
        captureError: null,
      });
    } catch (err) {
      const captureError = err instanceof Error ? err.message : String(err);
      stats.errors++;
      stats.lastError = captureError;
      appendEventLog(config.dataDir, {
        kind: config.screenshotsDisabled ? "capture-blocked" : "capture-failed",
        eventId: ev.eventId,
        sessionID: sid,
        type: ev.type,
        tool: ev.tool,
        moore: mooreSummary,
        error: captureError,
        at: capturedAt,
      });
      state.updatedAt = capturedAt;
      writeSessionState(config.dataDir, state);
      return withRepair({
        ok: false,
        accepted: true,
        eventId: ev.eventId,
        sessionID: sid,
        sequence: state.sequence,
        moore: mooreSummary,
        screenshot: null,
        captureError,
      });
    }
  }

  const server = Bun.serve({
    hostname: config.sidecarHost,
    port: config.sidecarPort,
    async fetch(req: Request): Promise<Response> {
      const url = new URL(req.url);
      const pathname = url.pathname;
      if (!isLoopbackHostHeader(req.headers.get("host"))) {
        return jsonResponse({ ok: false, error: "Forbidden host" }, 403);
      }
      if (req.method === "POST" || req.method === "PUT" || req.method === "PATCH" || req.method === "DELETE") {
        const declared = req.headers.get("content-length");
        if (declared !== null && Number.isFinite(Number(declared)) && Number(declared) > MAX_SIDECAR_BODY_BYTES) {
          return jsonResponse({ ok: false, error: "Request body too large" }, 413);
        }
        const bodyBytes = await readBodyWithCap(req, MAX_SIDECAR_BODY_BYTES);
        if (bodyBytes === null) {
          return jsonResponse({ ok: false, error: "Request body too large" }, 413);
        }
        req = new Request(req.url, {
          method: req.method,
          headers: req.headers,
          body: bodyBytes.byteLength > 0 ? bodyBytes : undefined,
        });
      }
      if (req.method === "OPTIONS") return new Response(null, { status: 204 });
      if (req.method === "POST") {
        const origin = req.headers.get("origin");
        if (origin && !isLoopbackOrigin(origin)) {
          return jsonResponse({ ok: false, error: "Forbidden cross-origin POST" }, 403);
        }
        const contentType = (req.headers.get("content-type") || "").toLowerCase();
        if (!contentType.startsWith("application/json")) {
          return jsonResponse({ ok: false, error: "content-type must be application/json" }, 415);
        }
      }
      try {
        if (req.method === "GET" && (pathname === "/health" || pathname === "/")) {
          const q = queueMetrics();
          return jsonResponse({
            ok: true,
            service: "moore-automaton-opencode-sidecar",
            version: VERSION,
            pid: process.pid,
            mooreBaseUrl: config.mooreBaseUrl,
            screenshotRepo: config.screenshotRepo,
            screenshotBranch: config.screenshotBranch,
            publishMode: config.publishMode,
            captureMode: config.captureMode,
            screenshotsDisabled: config.screenshotsDisabled,
            dataDir: config.dataDir,
            queueDepth: q.queueDepth,
            pendingBySession: q.pendingBySession,
            oldestPendingAgeMs: q.oldestPendingAgeMs,
            watchdogMode: "trigger-primary-poll-failsafe",
            startedAt: stats.startedAt,
            inFlightToolCalls: stats.inFlightToolCalls,
            repairedToolCalls: stats.repairedToolCalls,
          });
        }
        if (req.method === "GET" && pathname === "/api/status") {
          const q = queueMetrics();
          const sessions = listSessionStates(config.dataDir).map((s) => ({
            sessionID: s.sessionID,
            automatonId: s.automatonId,
            automatonName: s.automatonName,
            state: s.state,
            stepCount: s.stepCount,
            sequence: s.sequence,
            captures: s.captures.length,
            updatedAt: s.updatedAt,
          }));
          const thread = watchdog.snapshot();
          return jsonResponse({
            ok: true,
            screenshotsDisabled: config.screenshotsDisabled,
            stats,
            inFlightToolCalls: stats.inFlightToolCalls,
            repairedToolCalls: stats.repairedToolCalls,
            queueDepth: q.queueDepth,
            pendingBySession: q.pendingBySession,
            oldestPendingAgeMs: q.oldestPendingAgeMs,
            sessions,
            threadState: {
              mode: thread.mode,
              updatedAt: thread.updatedAt,
              lastTrigger: thread.lastTrigger,
              openAlerts: thread.alerts.filter((a) => a.status === "recommended"),
              watchdog: thread.watchdog,
            },
          });
        }
        if (req.method === "GET" && pathname === "/api/thread/state") {
          return jsonResponse({ ok: true, state: watchdog.snapshot() });
        }
        if (req.method === "POST" && pathname === "/api/thread/trigger") {
          const body = (await req.json().catch(() => null)) as Record<string, any> | null;
          if (!body || typeof body.type !== "string" || !body.type.trim()) {
            return jsonResponse({ ok: false, error: "type is required" }, 400);
          }
          const trigger = watchdog.noteTrigger({
            type: body.type.trim(),
            source: typeof body.source === "string" ? body.source : "external-trigger",
            sessionID: typeof body.sessionID === "string" ? sanitizeSessionId(body.sessionID) : null,
            detail: body.detail && typeof body.detail === "object" ? body.detail : undefined,
            at: typeof body.at === "string" ? body.at : undefined,
          });
          return jsonResponse({ ok: true, trigger, state: watchdog.snapshot() }, 201);
        }
        if (req.method === "POST" && pathname === "/api/thread/alert/resolve") {
          const body = (await req.json().catch(() => null)) as Record<string, any> | null;
          if (!body?.alertId || typeof body.alertId !== "string") {
            return jsonResponse({ ok: false, error: "alertId is required" }, 400);
          }
          const alert = watchdog.resolveAlert(body.alertId, typeof body.resolution === "string" ? body.resolution : "resolved");
          if (!alert) return jsonResponse({ ok: false, error: "alert not found" }, 404);
          return jsonResponse({ ok: true, alert, state: watchdog.snapshot() });
        }
        if (req.method === "POST" && pathname === "/api/opencode/event") {
          let body: Record<string, unknown>;
          try {
            body = (await req.json()) as Record<string, unknown>;
          } catch {
            return jsonResponse({ ok: false, error: "invalid JSON body" }, 400);
          }
          if (!body || typeof body !== "object") return jsonResponse({ ok: false, error: "JSON object body required" }, 400);
          const eventId =
            typeof body.eventId === "string" && body.eventId.trim()
              ? body.eventId.trim()
              : `evt-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
          const sid = sanitizeSessionId(body.sessionID);
          const payload = { ...body, eventId };
          void enqueueSession(sid, () =>
            processEvent(payload).catch((err) => {
              stats.errors++;
              stats.lastError = err instanceof Error ? err.message : String(err);
              appendEventLog(config.dataDir, { kind: "processing-error", eventId, error: stats.lastError });
              return {
                ok: false,
                accepted: true,
                eventId,
                captureError: stats.lastError,
              } as ProcessedEventResult;
            }),
          );
          return jsonResponse({ ok: true, accepted: true, queued: true, eventId, sessionID: sid }, 202);
        }
        if (req.method === "POST" && pathname === "/api/capture") {
          if (config.screenshotsDisabled) {
            return jsonResponse({ ok: false, error: "screenshots disabled" }, 403);
          }
          let body: Record<string, unknown>;
          try {
            body = (await req.json()) as Record<string, unknown>;
          } catch {
            return jsonResponse({ ok: false, error: "invalid JSON body" }, 400);
          }
          const eventId = `cap-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
          const sid = sanitizeSessionId(body.sessionID ?? "unknown");
          const result = await enqueueSession(sid, () =>
            processEvent({
              type: "manual.capture",
              sessionID: sid,
              reason: (body.reason as string) || "manual",
              eventId,
              captureMode: typeof body.mode === "string" ? body.mode : undefined,
            }),
          );
          return jsonResponse(result, result.ok ? 200 : 502);
        }
        if (req.method === "POST" && pathname === "/api/moore/dispatch") {
          const body = (await req.json().catch(() => null)) as Record<string, any> | null;
          if (!body?.verb) return jsonResponse({ ok: false, error: "verb is required" }, 400);
          try {
            const out = await moore.dispatch(String(body.verb), (body.args as Record<string, unknown>) || {}, String(body.origin || "opencode"));
            return jsonResponse(out);
          } catch (err) {
            return jsonResponse({ ok: false, error: err instanceof Error ? err.message : String(err) }, 502);
          }
        }
        if (req.method === "POST" && pathname === "/api/opencode/drive") {
          const body = (await req.json().catch(() => null)) as Record<string, any> | null;
          if (!body?.verb) return jsonResponse({ ok: false, error: "verb is required" }, 400);
          if (body.args !== undefined && (typeof body.args !== "object" || body.args === null || Array.isArray(body.args))) {
            return jsonResponse({ ok: false, error: "args must be a JSON object" }, 400);
          }
          const sessionID = sanitizeSessionId(body.sessionID);
          const state = readSessionState(config.dataDir, sessionID, buildSessionAutomaton(sessionID).name);
          const args: Record<string, unknown> = { ...(body.args as Record<string, unknown> | undefined) };
          if (state?.automatonId && args.automatonId === undefined) args.automatonId = state.automatonId;
          try {
            const out = await moore.dispatch(String(body.verb), args, "opencode");
            return jsonResponse(out);
          } catch (err) {
            return jsonResponse({ ok: false, error: err instanceof Error ? err.message : String(err) }, 502);
          }
        }
        return jsonResponse({ ok: false, error: `Not Found: ${req.method} ${pathname}` }, 404);
      } catch (err) {
        stats.errors++;
        stats.lastError = err instanceof Error ? err.message : String(err);
        return jsonResponse({ ok: false, error: stats.lastError }, 500);
      }
    },
  });

  // Polling failsafe only: low-frequency health/queue check used solely to raise specialist
  // alerts (debugger/troubleshooter/prod-support) when triggers are silent or services fail.
  watchdog.startPolling(async () => {
    let mooreOk = true;
    try {
      await moore.listAutomatons();
    } catch {
      mooreOk = false;
    }
    const q = queueMetrics();
    return { mooreOk, oldestPendingAgeMs: q.oldestPendingAgeMs ?? 0, queueDepth: q.queueDepth };
  });

  const port = server.port ?? config.sidecarPort;
  const url = `http://${config.sidecarHost}:${port}`;
  return {
    server,
    port,
    url,
    config,
    watchdog,
    processEvent,
    stop() {
      try {
        watchdog.stop();
      } catch {}
      try {
        server.stop(true);
      } catch {}
    },
    queueDepth: () => pending,
    queueMetrics,
    stats: () => ({ ...stats, ...queueMetrics() }),
  };
}

export function startSidecarServer(config: BridgeConfig = loadConfig(), deps: SidecarDeps = {}): SidecarHandle {
  const handle = createSidecarServer(config, deps);
  try {
    if (config.sidecarPort !== 0) {
      atomicWriteJson(path.join(config.dataDir, "sidecar.json"), {
        service: "moore-automaton-opencode-sidecar",
        version: VERSION,
        pid: process.pid,
        url: handle.url,
        host: config.sidecarHost,
        port: handle.port,
        startedAt: new Date().toISOString(),
      });
    }
  } catch {}
  return handle;
}
