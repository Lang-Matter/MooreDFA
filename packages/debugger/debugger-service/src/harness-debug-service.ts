import path from "node:path";
import type { AutomatonDebuggerStore, CompiledAutomaton } from "./nl-automaton-compiler.ts";
import { dispatchSymmetricCommand, STEALTH_BACKGROUND_WARNING, type ReverseDriverContext } from "./reverse-driver.ts";
import {
  buildHarnessSessionDefinition,
  findEventMapping,
  getHarnessDebugAdapter,
  sessionAutomatonName,
  type HarnessDebugAdapter,
} from "./harness-debug-adapters.ts";

export const DEBUGGER_REPO_ROOT = path.resolve(import.meta.dir, "..", "..", "..", "..");

export interface HarnessDebugEventInput {
  harnessId: string;
  sessionId?: string;
  event: string;
  toolName?: string;
  toolInput?: Record<string, unknown>;
  toolCallId?: string;
  blocking?: boolean;
  pause?: boolean;
  timeoutMs?: number;
  reason?: string;
  stepMode?: string;
  payload?: Record<string, unknown>;
}

export interface HarnessDebugSessionSummary {
  harnessId: string;
  sessionId: string;
  automatonId: string;
  name: string;
  currentState: string;
  stepCount: number;
  frozen: boolean;
  updatedAt: string;
}

function extractHarnessToolCallId(input: HarnessDebugEventInput): string | null {
  const root = input.payload && typeof input.payload === "object" ? input.payload : {};
  const nested =
    root.payload && typeof root.payload === "object" && !Array.isArray(root.payload)
      ? (root.payload as Record<string, unknown>)
      : {};
  const toolCall =
    root.toolCall && typeof root.toolCall === "object" ? (root.toolCall as Record<string, unknown>) : {};
  const candidates = [
    input.toolCallId,
    root.toolCallId,
    root.tool_call_id,
    root.tool_use_id,
    root.toolUseId,
    nested.toolCallId,
    nested.tool_call_id,
    nested.tool_use_id,
    toolCall.id,
    toolCall.toolCallId,
  ];
  for (const candidate of candidates) {
    if (typeof candidate === "string" && candidate.trim()) return candidate.trim().slice(0, 128);
  }
  return null;
}

function ensureSessionAutomaton(
  ctx: ReverseDriverContext,
  adapter: HarnessDebugAdapter,
  sessionId: string,
): { automaton: CompiledAutomaton; created: boolean } {
  const name = sessionAutomatonName(adapter.harnessId, sessionId);
  const existing = ctx.store.getAutomatonByName(name);
  if (existing) return { automaton: existing, created: false };
  const definition = buildHarnessSessionDefinition(adapter, name);
  try {
    return { automaton: ctx.store.compileStructuredAndSave(definition), created: true };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (/UNIQUE constraint failed/i.test(msg)) {
      const raced = ctx.store.getAutomatonByName(name);
      if (raced) return { automaton: raced, created: false };
    }
    throw err;
  }
}

export function listHarnessDebugSessions(store: AutomatonDebuggerStore): HarnessDebugSessionSummary[] {
  const sessions: HarnessDebugSessionSummary[] = [];
  for (const automaton of store.listAutomatons()) {
    const match = /^harness-session:([^:]+):(.+)$/.exec(automaton.name);
    if (!match) continue;
    sessions.push({
      harnessId: match[1]!,
      sessionId: match[2]!,
      automatonId: automaton.automatonId,
      name: automaton.name,
      currentState: automaton.currentState,
      stepCount: automaton.stepCount,
      frozen: automaton.frozen,
      updatedAt: automaton.updatedAt,
    });
  }
  return sessions;
}

export function attachHarnessDebugSession(
  ctx: ReverseDriverContext,
  input: { harnessId: string; sessionId?: string; repoRoot?: string },
) {
  const adapter = getHarnessDebugAdapter(input.harnessId, input.repoRoot ?? DEBUGGER_REPO_ROOT);
  if (!adapter) throw new Error(`Unsupported harness debug adapter: ${input.harnessId}`);
  const sessionId = input.sessionId?.trim() || "default";
  const ensured = ensureSessionAutomaton(ctx, adapter, sessionId);
  return {
    ok: true,
    harnessId: adapter.harnessId,
    family: adapter.family,
    sessionId,
    automatonId: ensured.automaton.automatonId,
    automaton: ensured.automaton,
    created: ensured.created,
    adapter,
  };
}

export async function handleHarnessDebugEvent(
  ctx: ReverseDriverContext,
  input: HarnessDebugEventInput,
  repoRoot = DEBUGGER_REPO_ROOT,
) {
  const adapter = getHarnessDebugAdapter(input.harnessId, repoRoot);
  if (!adapter) throw new Error(`Unsupported harness debug adapter: ${input.harnessId}`);
  if (!input || typeof input.event !== "string" || !input.event.trim()) {
    throw new Error("event is required");
  }
  const sessionId = input.sessionId?.trim() || "default";
  const ensured = ensureSessionAutomaton(ctx, adapter, sessionId);
  const stealthState = ctx.store.getStealthMode();
  const stealth = stealthState.enabled;
  let automaton = ensured.automaton;
  const rawEvent = input.event.trim();
  const mapping = findEventMapping(adapter, rawEvent);

  let stepped = false;
  let stepResult: Awaited<ReturnType<typeof dispatchSymmetricCommand>> | null = null;
  if (mapping?.canonicalEvent && !automaton.frozen) {
    const canonical = mapping.canonicalEvent.toLowerCase();
    const outgoing = automaton.transitions.filter((transition) => transition.from === automaton.currentState);
    if (outgoing.some((transition) => transition.event.toLowerCase() === canonical)) {
      stepResult = await dispatchSymmetricCommand(ctx, {
        verb: "step",
        origin: "hook",
        args: {
          automatonId: automaton.automatonId,
          event: canonical,
          context: {
            harnessId: adapter.harnessId,
            sessionId,
            hookEvent: rawEvent,
            toolName: input.toolName ?? null,
          },
        },
      });
      automaton = (stepResult.automaton as CompiledAutomaton) ?? automaton;
      stepped = true;
    }
  }

  const isGate = mapping?.gate === true || adapter.gating.events.some((event) => event.toLowerCase() === rawEvent.toLowerCase());
  const toolName = input.toolName?.trim() || "Tool";
  const toolCallId = extractHarnessToolCallId(input);
  const toolInput = input.toolInput && typeof input.toolInput === "object" ? input.toolInput : {};
  const reason = input.reason?.trim() || `Harness ${adapter.harnessId} ${rawEvent}(${toolName})`;
  const matchedRule = toolName !== "Tool" ? ctx.stepDebugger.matchRule(toolName) : null;
  const ruleGate =
    Boolean(matchedRule) &&
    matchedRule?.action !== "allow" &&
    (isGate || Boolean(input.blocking) || Boolean(input.pause) || /pretool|before/i.test(rawEvent));
  const ruleReason = matchedRule ? `[debugger:bp:${matchedRule.ruleId}] ${matchedRule.reason}` : reason;

  let gateBreak: Record<string, unknown> | null = null;
  let decision: Record<string, unknown> | null = null;
  let clampedTimeoutMs: number | null = null;
  if (ruleGate && matchedRule && !stealth && matchedRule.action === "deny" && input.blocking) {
    decision = {
      continue: false,
      ruleId: matchedRule.ruleId,
      stopReason: ruleReason,
    };
  } else if (ruleGate && matchedRule && !stealth && matchedRule.action === "mutate" && input.blocking) {
    decision = {
      continue: true,
      ruleId: matchedRule.ruleId,
      updatedInput: { ...toolInput, ...(matchedRule.mutatedInput ?? {}) },
    };
  } else if ((isGate || ruleGate) && input.blocking) {
    const rawTimeout = Number(input.timeoutMs ?? adapter.gating.defaultTimeoutMs ?? 25000);
    const safeTimeout = Number.isFinite(rawTimeout) && rawTimeout > 0 ? rawTimeout : 25000;
    clampedTimeoutMs = Math.max(50, Math.min(safeTimeout, 240_000));
    const gate = await dispatchSymmetricCommand(ctx, {
      verb: "step.pauseAndWait",
      origin: "hook",
      args: {
        automatonId: automaton.automatonId,
        sessionId,
        toolName,
        ...(toolCallId ? { toolCallId } : {}),
        reason: ruleReason,
        toolInput,
        timeoutMs: clampedTimeoutMs,
        failClosedOnTimeout: true,
        ...(input.stepMode ? { stepMode: input.stepMode } : {}),
      },
    });
    const brk = gate.break as any;
    gateBreak = brk && typeof brk === "object" ? brk : null;
    if (stealth) {
      decision = { continue: true };
    } else if (brk?.status === "approved") {
      decision = { continue: true, breakId: brk.breakId, ...(matchedRule ? { ruleId: matchedRule.ruleId } : {}) };
    } else if (brk?.status === "mutated") {
      decision = {
        continue: true,
        breakId: brk.breakId,
        ...(matchedRule ? { ruleId: matchedRule.ruleId } : {}),
        updatedInput: brk.resolutionJson?.effectiveInput ?? toolInput,
      };
    } else {
      decision = {
        continue: false,
        breakId: brk?.breakId ?? null,
        ...(matchedRule ? { ruleId: matchedRule.ruleId } : {}),
        stopReason:
          brk?.resolutionJson?.note ??
          (gate.timedOut ? `Blocked by fail-closed timeout (${clampedTimeoutMs}ms)` : "Denied at interactive breakpoint"),
      };
    }
  } else if ((isGate || ruleGate) && (input.pause || ruleGate)) {
    const parked = await dispatchSymmetricCommand(ctx, {
      verb: "step.pause",
      origin: "hook",
      args: {
        automatonId: automaton.automatonId,
        sessionId,
        toolName,
        ...(toolCallId ? { toolCallId } : {}),
        reason: ruleReason,
        toolInput,
        ...(input.stepMode ? { stepMode: input.stepMode } : {}),
      },
    });
    const brk = parked.break as any;
    gateBreak = brk && typeof brk === "object" ? brk : null;
    decision = stealth
      ? { continue: true }
      : { continue: true, breakId: brk?.breakId ?? null, ...(matchedRule ? { ruleId: matchedRule.ruleId } : {}) };
  }

  return {
    ok: true,
    harnessId: adapter.harnessId,
    family: adapter.family,
    sessionId,
    automatonId: automaton.automatonId,
    automaton,
    created: ensured.created,
    event: rawEvent,
    mappedEvent: mapping?.canonicalEvent ?? null,
    stealth: stealthState,
    stepped,
    frozen: automaton.frozen,
    ...(stealth && (isGate || ruleGate) && decision
      ? { background: true, warning: STEALTH_BACKGROUND_WARNING }
      : {}),
    ...(clampedTimeoutMs !== null ? { timeoutMs: clampedTimeoutMs } : {}),
    frame: stepResult?.frame ?? null,
    gate: isGate || ruleGate,
    decision,
    break: gateBreak,
    rule: matchedRule,
    payload: input.payload ?? null,
  };
}
