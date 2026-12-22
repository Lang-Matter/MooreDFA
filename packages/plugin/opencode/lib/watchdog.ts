import fs from "node:fs";
import path from "node:path";
import { atomicWriteJson, ensureDir } from "./store.ts";

export type SupportRole = "debugger" | "troubleshooter" | "prod-support";
export type SupportAlertStatus = "recommended" | "resolved";

export interface ThreadTrigger {
  id: string;
  type: string;
  source: string;
  sessionID: string | null;
  at: string;
  detail?: Record<string, unknown>;
}

export interface SupportAlert {
  id: string;
  kind: SupportRole;
  status: SupportAlertStatus;
  reason: string;
  sessionID: string | null;
  evidence: Record<string, unknown>;
  createdAt: string;
  lastSeenAt: string;
  resolvedAt: string | null;
  resolution: string | null;
  auto: boolean;
}

export interface ThreadTriggerState {
  schemaVersion: 1;
  threadId: string;
  mode: "trigger-primary-poll-failsafe";
  updatedAt: string;
  lastTrigger: ThreadTrigger | null;
  triggers: ThreadTrigger[];
  alerts: SupportAlert[];
  watchdog: {
    pollIntervalMs: number;
    stallThresholdMs: number;
    lastPollAt: string | null;
    lastPollResult: Record<string, unknown> | null;
    pollCount: number;
  };
}

export interface WatchdogOptions {
  dataDir: string;
  threadId?: string;
  pollIntervalMs?: number;
  stallThresholdMs?: number;
  now?: () => number;
  maxTriggers?: number;
}

export interface FailsafeHealth {
  mooreOk: boolean;
  oldestPendingAgeMs: number;
  queueDepth?: number;
  detail?: Record<string, unknown>;
}

export class ThreadWatchdog {
  private readonly dataDir: string;
  private readonly now: () => number;
  private readonly maxTriggers: number;
  private readonly stallThresholdMs: number;
  private readonly pollIntervalMs: number;
  private state: ThreadTriggerState;
  private timer: ReturnType<typeof setInterval> | null = null;
  private polling = false;

  constructor(options: WatchdogOptions) {
    this.dataDir = options.dataDir;
    this.now = options.now ?? (() => Date.now());
    this.maxTriggers = options.maxTriggers ?? 50;
    this.pollIntervalMs = options.pollIntervalMs ?? 30_000;
    this.stallThresholdMs = options.stallThresholdMs ?? 60_000;
    this.state = this.load(options.threadId ?? "opencode-thread");
  }

  private statePath(): string {
    return path.join(this.dataDir, "thread-state.json");
  }

  private load(threadId: string): ThreadTriggerState {
    try {
      const file = this.statePath();
      if (fs.existsSync(file)) {
        const parsed = JSON.parse(fs.readFileSync(file, "utf8")) as ThreadTriggerState;
        if (parsed && parsed.schemaVersion === 1 && Array.isArray(parsed.triggers) && Array.isArray(parsed.alerts)) {
          const prevPollCount = Number(parsed.watchdog?.pollCount ?? 0);
          parsed.watchdog = {
            ...parsed.watchdog,
            pollIntervalMs: this.pollIntervalMs,
            stallThresholdMs: this.stallThresholdMs,
            pollCount: Number.isFinite(prevPollCount) ? prevPollCount : 0,
          };
          return parsed;
        }
      }
    } catch {}
    const nowIso = new Date(this.now()).toISOString();
    return {
      schemaVersion: 1,
      threadId,
      mode: "trigger-primary-poll-failsafe",
      updatedAt: nowIso,
      lastTrigger: null,
      triggers: [],
      alerts: [],
      watchdog: {
        pollIntervalMs: this.pollIntervalMs,
        stallThresholdMs: this.stallThresholdMs,
        lastPollAt: null,
        lastPollResult: null,
        pollCount: 0,
      },
    };
  }

  private persist(): void {
    try {
      ensureDir(this.dataDir);
      atomicWriteJson(this.statePath(), this.state);
    } catch {
      // fail-open; in-memory state still served
    }
  }

  private roleForTriggerType(type: string): SupportRole | null {
    const t = type.toLowerCase();
    if (t.startsWith("deploy.") || t.startsWith("prod.")) return "prod-support";
    if (t.startsWith("service.") || t.startsWith("health.") || t.startsWith("infra.")) return "troubleshooter";
    if (t.startsWith("session.stalled") || t.startsWith("tool.error") || t.startsWith("debug.")) return "debugger";
    return null;
  }

  private raiseAlert(
    kind: SupportRole,
    reason: string,
    sessionID: string | null,
    evidence: Record<string, unknown>,
    auto: boolean,
  ): SupportAlert {
    const nowIso = new Date(this.now()).toISOString();
    const key = `${kind}:${auto ? "auto" : "trigger"}:${reason}`;
    const existing = this.state.alerts.find((a) => a.status === "recommended" && `${a.kind}:${a.auto ? "auto" : "trigger"}:${a.reason}` === key);
    if (existing) {
      existing.lastSeenAt = nowIso;
      existing.evidence = { ...existing.evidence, ...evidence };
      if (sessionID) existing.sessionID = sessionID;
      return existing;
    }
    const alert: SupportAlert = {
      id: `alert-${this.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
      kind,
      status: "recommended",
      reason,
      sessionID,
      evidence,
      createdAt: nowIso,
      lastSeenAt: nowIso,
      resolvedAt: null,
      resolution: null,
      auto,
    };
    this.state.alerts.push(alert);
    if (this.state.alerts.length > 100) this.state.alerts = this.state.alerts.slice(-100);
    return alert;
  }

  /** Primary path: record an event trigger (OpenCode hook, external trigger endpoint). */
  noteTrigger(input: { type: string; source?: string; sessionID?: string | null; detail?: Record<string, unknown>; at?: string }): ThreadTrigger {
    const at = input.at && !Number.isNaN(Date.parse(input.at)) ? new Date(input.at).toISOString() : new Date(this.now()).toISOString();
    const trigger: ThreadTrigger = {
      id: `trg-${this.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
      type: input.type,
      source: input.source || "opencode-hook",
      sessionID: input.sessionID ?? null,
      at,
      ...(input.detail ? { detail: input.detail } : {}),
    };
    this.state.triggers.push(trigger);
    if (this.state.triggers.length > this.maxTriggers) this.state.triggers = this.state.triggers.slice(-this.maxTriggers);
    this.state.lastTrigger = trigger;
    this.state.updatedAt = at;
    const role = this.roleForTriggerType(input.type);
    if (role) {
      this.raiseAlert(role, `trigger ${input.type}`, input.sessionID ?? null, { triggerId: trigger.id, ...(input.detail || {}) }, false);
    }
    this.persist();
    return trigger;
  }

  /**
   * Failsafe only: low-frequency poll of service/queue health. Never used as the primary
   * coordination mechanism. Creates recommended specialist alerts when stalled/unhealthy and
   * resolves auto alerts once healthy again.
   */
  pollFailsafe(health: FailsafeHealth): Record<string, unknown> {
    const nowMs = this.now();
    const nowIso = new Date(nowMs).toISOString();
    const beforeIds = new Set(this.state.alerts.map((a) => a.id));
    const resolved: string[] = [];
    this.state.watchdog.lastPollAt = nowIso;
    this.state.watchdog.pollCount = (Number(this.state.watchdog.pollCount) || 0) + 1;

    const autoResolve = (kind: SupportRole) => {
      for (const alert of this.state.alerts) {
        if (alert.auto && alert.status === "recommended" && alert.kind === kind) {
          alert.status = "resolved";
          alert.resolvedAt = nowIso;
          alert.resolution = "failsafe poll healthy";
          resolved.push(alert.id);
        }
      }
    };

    if (!health.mooreOk) {
      this.raiseAlert("troubleshooter", "Moore debugger service unreachable", null, { ...(health.detail || {}) }, true);
    } else {
      autoResolve("troubleshooter");
    }

    if (Number(health.oldestPendingAgeMs) > this.stallThresholdMs) {
      // Stable reason keeps dedup key stable across polls; changing age stays in evidence.
      this.raiseAlert("debugger", "Sidecar queue stalled", null, {
        queueDepth: health.queueDepth ?? null,
        oldestPendingAgeMs: health.oldestPendingAgeMs,
        stallThresholdMs: this.stallThresholdMs,
      }, true);
    } else {
      autoResolve("debugger");
    }

    const created = this.state.alerts.filter((a) => !beforeIds.has(a.id)).map((a) => a.id);
    const result = {
      at: nowIso,
      mooreOk: Boolean(health.mooreOk),
      oldestPendingAgeMs: Number(health.oldestPendingAgeMs),
      queueDepth: health.queueDepth ?? null,
      created,
      resolved,
    };
    this.state.watchdog.lastPollResult = result;
    this.state.updatedAt = nowIso;
    this.persist();
    return result;
  }

  /** Starts the low-frequency failsafe timer; disabled when pollIntervalMs <= 0. */
  startPolling(check: () => Promise<FailsafeHealth>): void {
    if (this.timer || this.pollIntervalMs <= 0) return;
    const tick = async () => {
      if (this.polling) return;
      this.polling = true;
      try {
        const health = await check();
        this.pollFailsafe(health);
      } catch (err) {
        this.pollFailsafe({ mooreOk: false, oldestPendingAgeMs: 0, detail: { error: err instanceof Error ? err.message : String(err) } });
      } finally {
        this.polling = false;
      }
    };
    this.timer = setInterval(() => {
      void tick();
    }, this.pollIntervalMs);
    try {
      (this.timer as any).unref?.();
    } catch {}
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  snapshot(): ThreadTriggerState {
    return JSON.parse(JSON.stringify(this.state)) as ThreadTriggerState;
  }

  resolveAlert(alertId: string, resolution = "resolved by operator"): SupportAlert | null {
    const alert = this.state.alerts.find((a) => a.id === alertId);
    if (!alert) return null;
    if (alert.status !== "resolved") {
      alert.status = "resolved";
      alert.resolvedAt = new Date(this.now()).toISOString();
      alert.resolution = resolution;
      this.persist();
    }
    return alert;
  }
}
