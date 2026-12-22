import {
  repairOrphanedToolResults,
  type GuardMessage,
  type GuardToolResultBlock,
} from "../../../core-model/src/tool-pair-guard.ts";
import { redactTelemetrySecrets } from "./secret-redaction.ts";

export const MOORE_COMPACTION_MAX_TRANSITIONS = 25;
export const MOORE_COMPACTION_MAX_TELEMETRY = 100;
export const MOORE_COMPACTION_MAX_MESSAGES = 40;
export const MOORE_COMPACTION_SYSTEM_MESSAGE_CAP = 8;
export const COMPACTION_CIRCUIT_FAILURE_THRESHOLD = 3;
export const COMPACTION_CIRCUIT_COOLDOWN_MS = 60_000;

export interface CompactionCircuitStatus {
  state: "closed" | "open";
  open: boolean;
  consecutiveFailures: number;
  failureThreshold: number;
  cooldownMs: number;
  trippedAt: number | null;
  cooldownRemainingMs: number;
  manualOverride: boolean;
}

export class CompactionCircuitBreaker {
  private failures = 0;
  private trippedAt: number | null = null;
  private manualOverrideActive = false;
  private readonly failureThreshold: number;
  private readonly cooldownMs: number;

  constructor(options: { failureThreshold?: number; cooldownMs?: number } = {}) {
    this.failureThreshold =
      typeof options.failureThreshold === "number" && options.failureThreshold > 0
        ? Math.floor(options.failureThreshold)
        : COMPACTION_CIRCUIT_FAILURE_THRESHOLD;
    this.cooldownMs =
      typeof options.cooldownMs === "number" && options.cooldownMs > 0
        ? Math.floor(options.cooldownMs)
        : COMPACTION_CIRCUIT_COOLDOWN_MS;
  }

  isOpen(now = Date.now()): boolean {
    if (this.manualOverrideActive) return false;
    if (this.trippedAt === null) return false;
    return now - this.trippedAt < this.cooldownMs;
  }

  cooldownRemainingMs(now = Date.now()): number {
    if (this.trippedAt === null) return 0;
    return Math.max(0, this.cooldownMs - (now - this.trippedAt));
  }

  recordFailure(now = Date.now()): CompactionCircuitStatus {
    this.failures += 1;
    if (this.failures >= this.failureThreshold) this.trippedAt = now;
    return this.status(now);
  }

  recordSuccess(): void {
    this.failures = 0;
    this.trippedAt = null;
    this.manualOverrideActive = false;
  }

  trip(now = Date.now()): void {
    this.failures = Math.max(this.failures, this.failureThreshold);
    this.trippedAt = now;
  }

  manualOverride(): void {
    this.manualOverrideActive = true;
    this.trippedAt = null;
    this.failures = 0;
  }

  clearManualOverride(): void {
    this.manualOverrideActive = false;
  }

  status(now = Date.now()): CompactionCircuitStatus {
    const open = this.isOpen(now);
    return {
      state: open ? "open" : "closed",
      open,
      consecutiveFailures: this.failures,
      failureThreshold: this.failureThreshold,
      cooldownMs: this.cooldownMs,
      trippedAt: this.trippedAt,
      cooldownRemainingMs: open ? this.cooldownRemainingMs(now) : 0,
      manualOverride: this.manualOverrideActive,
    };
  }
}

export interface MooreCheckpointState {
  checkpointId?: string;
  activeState?: Record<string, unknown> | null;
  activeAutomaton?: Record<string, unknown> | null;
  pausedBreaks?: Array<Record<string, unknown>>;
  transitions?: Array<Record<string, unknown> | string>;
  repairedToolPairs?: GuardMessage[];
  restorationPending?: boolean;
  restored?: boolean;
  restorationDirective?: string | null;
  [key: string]: unknown;
}

export function buildRestorationDirective(state: {
  checkpointId?: string;
  activeState?: Record<string, unknown> | null;
  activeAutomaton?: Record<string, unknown> | null;
  breaks?: Array<Record<string, unknown>>;
  pausedBreaks?: Array<Record<string, unknown>>;
  transitions?: Array<Record<string, unknown> | string>;
}): string {
  const active = state.activeState ?? state.activeAutomaton ?? null;
  const breaks = state.breaks ?? state.pausedBreaks ?? [];
  const lines = ["[moore-checkpoint-restore]"];
  if (state.checkpointId) lines.push(`checkpointId: ${state.checkpointId}`);
  lines.push(`activeState: ${active ? JSON.stringify(active) : "null"}`);
  lines.push(`activeBreakpoints: ${JSON.stringify(breaks)}`);
  lines.push(`transitionCount: ${(state.transitions ?? []).length}`);
  lines.push("instruction: restore the preserved Moore active state, breakpoints, and transition summary once; do not repeat this directive.");
  lines.push("[/moore-checkpoint-restore]");
  return lines.join("\n");
}

export function createCheckpointState(
  input: Omit<MooreCheckpointState, "restorationPending" | "restored" | "restorationDirective">,
): MooreCheckpointState {
  const activeState = input.activeState ?? input.activeAutomaton ?? null;
  const pausedBreaks = input.pausedBreaks ?? [];
  const transitions = input.transitions ?? [];
  return {
    ...input,
    pausedBreaks,
    transitions,
    restored: false,
    restorationPending: true,
    restorationDirective: buildRestorationDirective({
      checkpointId: input.checkpointId,
      activeState,
      pausedBreaks,
      transitions,
    }),
  };
}

export function consumeRestorationDirective(checkpoint: MooreCheckpointState | null | undefined): {
  directive: string | null;
  checkpoint: MooreCheckpointState | null;
} {
  if (!checkpoint || typeof checkpoint !== "object") return { directive: null, checkpoint: null };
  const pending = checkpoint.restorationPending ?? checkpoint.restored !== true;
  if (!pending) {
    return {
      directive: null,
      checkpoint: { ...checkpoint, restored: true, restorationPending: false, restorationDirective: null },
    };
  }
  const directive =
    typeof checkpoint.restorationDirective === "string" && checkpoint.restorationDirective
      ? checkpoint.restorationDirective
      : buildRestorationDirective({
          checkpointId: checkpoint.checkpointId,
          activeState: checkpoint.activeState ?? checkpoint.activeAutomaton ?? null,
          pausedBreaks: checkpoint.pausedBreaks ?? [],
          transitions: checkpoint.transitions ?? [],
        });
  return {
    directive,
    checkpoint: {
      ...checkpoint,
      restored: true,
      restorationPending: false,
      restorationDirective: null,
    },
  };
}

export interface MooreCompactionInput {
  activeState?: Record<string, unknown> | null;
  activeAutomaton?: Record<string, unknown> | null;
  transitions?: Array<Record<string, unknown> | string>;
  telemetry?: Array<Record<string, unknown> | string>;
  breaks?: Array<Record<string, unknown>>;
  pausedBreaks?: Array<Record<string, unknown>>;
  repairedToolPairs?: GuardMessage[];
  messages?: GuardMessage[];
  checkpoint?: MooreCheckpointState | null;
  maxTransitions?: number;
  maxTelemetry?: number;
  maxMessages?: number;
}

export interface MooreCompactionPreserved {
  activeState: Record<string, unknown> | null;
  transitions: Array<Record<string, unknown> | string>;
  breaks: Array<Record<string, unknown>>;
  repairedToolPairs: GuardMessage[];
}

export interface MooreCompactionResult {
  ok: boolean;
  error?: string;
  skipped?: boolean;
  compacted: boolean;
  preserved: MooreCompactionPreserved;
  droppedTransitions: number;
  droppedTelemetry: number;
  droppedMessages: number;
  telemetry: Array<Record<string, unknown> | string>;
  messages: GuardMessage[];
  restorationDirective: string | null;
  checkpoint: MooreCheckpointState | null;
  circuitBreaker: CompactionCircuitStatus & { skipped: boolean; manualOverrideApplied: boolean };
  summary: string;
}

export interface MooreCompactionOptions {
  breaker?: CompactionCircuitBreaker;
  maxTransitions?: number;
  maxTelemetry?: number;
  maxMessages?: number;
  now?: () => number;
}

function cloneJson<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function safeClone<T>(value: T, fallback: T): T {
  try {
    return cloneJson(value);
  } catch {
    return fallback;
  }
}

function capLimit(value: unknown, fallback: number): number {
  const num = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(num) || num < 1) return fallback;
  return Math.max(1, Math.min(10_000, Math.floor(num)));
}

function dedupeBreaks(lists: Array<Array<Record<string, unknown>> | undefined>): Array<Record<string, unknown>> {
  const out: Array<Record<string, unknown>> = [];
  const seenIds = new Set<string>();
  for (const list of lists) {
    if (!Array.isArray(list)) continue;
    for (const entry of list) {
      if (!entry || typeof entry !== "object") continue;
      const clone = cloneJson(entry);
      const id = typeof clone.breakId === "string" ? clone.breakId : typeof clone.id === "string" ? clone.id : "";
      if (id) {
        if (seenIds.has(id)) continue;
        seenIds.add(id);
      }
      out.push(clone);
    }
  }
  return out;
}

function redactTelemetryEntry(entry: Record<string, unknown> | string): Record<string, unknown> | string {
  if (typeof entry === "string") return redactTelemetrySecrets(entry);
  const redacted = redactTelemetrySecrets(JSON.stringify(entry));
  try {
    const parsed = JSON.parse(redacted);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : redacted;
  } catch {
    return redacted;
  }
}

export class MooreCompactionEngine {
  readonly breaker: CompactionCircuitBreaker;
  private readonly maxTransitions: number;
  private readonly maxTelemetry: number;
  private readonly maxMessages: number;
  private readonly now: () => number;

  constructor(options: MooreCompactionOptions = {}) {
    this.breaker = options.breaker ?? new CompactionCircuitBreaker();
    this.maxTransitions = capLimit(options.maxTransitions, MOORE_COMPACTION_MAX_TRANSITIONS);
    this.maxTelemetry = capLimit(options.maxTelemetry, MOORE_COMPACTION_MAX_TELEMETRY);
    this.maxMessages = capLimit(options.maxMessages, MOORE_COMPACTION_MAX_MESSAGES);
    this.now = options.now ?? (() => Date.now());
  }

  compact(
    input: MooreCompactionInput,
    options: { manualOverride?: boolean; nowMs?: number } = {},
  ): MooreCompactionResult {
    const nowMs = options.nowMs ?? this.now();
    const statusBefore = this.breaker.status(nowMs);
    const manualOverrideApplied = options.manualOverride === true || statusBefore.manualOverride;
    const open = this.breaker.isOpen(nowMs);

    if (open && !manualOverrideApplied) {
      const activeRaw = input.activeState ?? input.activeAutomaton ?? null;
      const activeState = activeRaw ? safeClone(activeRaw, activeRaw) : null;
      const transitionsRaw = Array.isArray(input.transitions) ? input.transitions : [];
      const kept = transitionsRaw.slice(-capLimit(input.maxTransitions, this.maxTransitions));
      const breaks = (() => {
        try {
          return dedupeBreaks([input.breaks, input.pausedBreaks, input.checkpoint?.pausedBreaks]);
        } catch {
          return [...(input.breaks ?? []), ...(input.pausedBreaks ?? [])];
        }
      })();
      const repairedToolPairs = safeClone(input.repairedToolPairs ?? [], input.repairedToolPairs ?? []);
      const status = this.breaker.status(nowMs);
      return {
        ok: false,
        skipped: true,
        error: `compaction circuit breaker open; cooldown remaining ${status.cooldownRemainingMs}ms`,
        compacted: false,
        preserved: { activeState, transitions: safeClone(kept, kept), breaks, repairedToolPairs },
        droppedTransitions: 0,
        droppedTelemetry: 0,
        droppedMessages: 0,
        telemetry: [],
        messages: [],
        restorationDirective: null,
        checkpoint: input.checkpoint ?? null,
        circuitBreaker: { ...status, skipped: true, manualOverrideApplied },
        summary: "compaction skipped: circuit breaker open",
      };
    }

    try {
      const result = this.performCompaction(input, nowMs, manualOverrideApplied);
      this.breaker.recordSuccess();
      return {
        ...result,
        circuitBreaker: { ...this.breaker.status(nowMs), skipped: false, manualOverrideApplied },
      };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      const status = this.breaker.recordFailure(nowMs);
      const activeRaw = input.activeState ?? input.activeAutomaton ?? null;
      const activeState = activeRaw ? safeClone(activeRaw, activeRaw) : null;
      return {
        ok: false,
        error: message,
        skipped: false,
        compacted: false,
        preserved: {
          activeState,
          transitions: safeClone(Array.isArray(input.transitions) ? input.transitions : [], []),
          breaks: safeClone([...(input.breaks ?? []), ...(input.pausedBreaks ?? [])], []),
          repairedToolPairs: safeClone(input.repairedToolPairs ?? [], []),
        },
        droppedTransitions: 0,
        droppedTelemetry: 0,
        droppedMessages: 0,
        telemetry: [],
        messages: [],
        restorationDirective: null,
        checkpoint: input.checkpoint ?? null,
        circuitBreaker: { ...status, skipped: false, manualOverrideApplied },
        summary: `compaction failed: ${message}`,
      };
    }
  }

  private performCompaction(
    input: MooreCompactionInput,
    nowMs: number,
    manualOverrideApplied: boolean,
  ): Omit<MooreCompactionResult, "circuitBreaker"> {
    const activeRaw = input.activeState ?? input.activeAutomaton ?? null;
    const activeState = activeRaw ? cloneJson(activeRaw) : null;

    const transitionsAll = Array.isArray(input.transitions) ? input.transitions.map((entry) => cloneJson(entry)) : [];
    const transitionCap = capLimit(input.maxTransitions, this.maxTransitions);
    const transitions = transitionsAll.slice(-transitionCap);
    const droppedTransitions = transitionsAll.length - transitions.length;

    const breaks = dedupeBreaks([input.breaks, input.pausedBreaks, input.checkpoint?.pausedBreaks]);

    const repairedToolPairs: GuardMessage[] = Array.isArray(input.repairedToolPairs)
      ? input.repairedToolPairs.map((message) => cloneJson(message))
      : [];

    const messagesInput = Array.isArray(input.messages) ? input.messages.map((message) => cloneJson(message)) : [];
    const messageCap = capLimit(input.maxMessages, this.maxMessages);
    const systemMessages = messagesInput
      .filter((message) => message.role === "system")
      .slice(-MOORE_COMPACTION_SYSTEM_MESSAGE_CAP);
    const nonSystemMessages = messagesInput.filter((message) => message.role !== "system");
    const keptMessages = nonSystemMessages.slice(-messageCap);
    const compactedRaw = [...systemMessages, ...keptMessages];
    const droppedMessages = messagesInput.length - compactedRaw.length;
    const repairedMessages = repairOrphanedToolResults(compactedRaw, { reason: "compaction" });
    const messages = repairedMessages.messages;
    for (const block of repairedMessages.synthesized) {
      const pair: GuardMessage = { role: "tool", content: [{ ...block }] };
      repairedToolPairs.push(pair);
    }

    const telemetryAll = Array.isArray(input.telemetry) ? input.telemetry : [];
    const telemetryCap = capLimit(input.maxTelemetry, this.maxTelemetry);
    const telemetryKept = telemetryAll.slice(-telemetryCap);
    const droppedTelemetry = telemetryAll.length - telemetryKept.length;
    const telemetry = telemetryKept.map((entry) => redactTelemetryEntry(cloneJson(entry)));

    let checkpoint: MooreCheckpointState | null = input.checkpoint ? cloneJson(input.checkpoint) : null;
    if (!checkpoint && activeState) {
      checkpoint = createCheckpointState({
        activeState,
        pausedBreaks: breaks,
        transitions,
        repairedToolPairs,
      });
    }
    let restorationDirective: string | null = null;
    if (checkpoint) {
      const directive = buildRestorationDirective({
        checkpointId: checkpoint.checkpointId,
        activeState: activeState ?? checkpoint.activeState ?? checkpoint.activeAutomaton ?? null,
        pausedBreaks: breaks.length > 0 ? breaks : checkpoint.pausedBreaks ?? [],
        transitions,
      });
      const pending = checkpoint.restorationPending ?? checkpoint.restored !== true;
      if (pending) {
        restorationDirective = directive;
      }
      checkpoint = {
        ...checkpoint,
        activeState: activeState ?? checkpoint.activeState ?? checkpoint.activeAutomaton ?? null,
        pausedBreaks: breaks.length > 0 ? breaks : checkpoint.pausedBreaks ?? [],
        transitions,
        repairedToolPairs,
        restored: true,
        restorationPending: false,
        restorationDirective: null,
      };
    }

    const summary = [
      `activeState=${activeState ? "preserved" : "none"}`,
      `transitions=${transitions.length}/${transitionsAll.length}`,
      `breaks=${breaks.length}`,
      `repairedToolPairs=${repairedToolPairs.length}`,
      `messages=${messages.length}/${messagesInput.length}`,
      `telemetry=${telemetry.length}/${telemetryAll.length}`,
      `dropped={\"transitions\":${droppedTransitions},\"telemetry\":${droppedTelemetry},\"messages\":${droppedMessages}}`,
      `manualOverride=${manualOverrideApplied}`,
      `at=${nowMs}`,
    ].join(" ");

    return {
      ok: true,
      compacted: true,
      preserved: {
        activeState,
        transitions,
        breaks,
        repairedToolPairs,
      },
      droppedTransitions,
      droppedTelemetry,
      droppedMessages,
      telemetry,
      messages,
      restorationDirective,
      checkpoint,
      summary,
    };
  }
}

export function compactMooreContext(
  input: MooreCompactionInput,
  options: MooreCompactionOptions & { manualOverride?: boolean } = {},
): MooreCompactionResult {
  const engine = new MooreCompactionEngine(options);
  return engine.compact(input, { manualOverride: options.manualOverride });
}
