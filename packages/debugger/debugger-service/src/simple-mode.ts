import crypto from "node:crypto";
import type { AutomatonDebuggerStore } from "./nl-automaton-compiler.ts";
import type { InteractiveStepQueue } from "./step-queue.ts";
import type { ReverseDriverContext } from "./reverse-driver.ts";
import { handleHarnessDebugEvent } from "./harness-debug-service.ts";

export const SIMPLE_MODE_CORE_FEATURES = [
  "status",
  "compile-definition",
  "step",
  "freeze-resume",
  "rewind",
  "step-queue",
  "snapshots",
  "stealth",
  "simple-mode",
  "simple-mode-proof",
] as const;

export const SIMPLE_MODE_HIDDEN_FEATURES = [
  "forks",
  "state-images",
  "c4-levels",
  "omc-combos",
  "cdp-xray",
  "batch-omc",
] as const;

export function getSimpleModeView(store: AutomatonDebuggerStore) {
  const simpleMode = store.getSimpleMode();
  const stealth = store.getStealthMode();
  return {
    simpleMode,
    stealth,
    viewMenu: {
      id: "view.simple-mode",
      label: "Simple Mode",
      type: "toggle",
      checked: simpleMode.enabled,
      command: "POST /api/simple-mode",
      stealthByDefault: true,
    },
    coreFeatures: [...SIMPLE_MODE_CORE_FEATURES],
    hiddenFeatures: [...SIMPLE_MODE_HIDDEN_FEATURES],
    quickActions: [
      { id: "status", label: "Show status", command: "status" },
      { id: "step", label: "Step machine", command: "step" },
      { id: "pause", label: "Pause / break", command: "step.pause" },
      { id: "proof", label: "Verify stealth non-detection", command: "simpleMode.proof" },
    ],
  };
}

export function projectProviderHookOutput(eventResult: {
  stealth?: { enabled?: boolean };
  decision?: Record<string, unknown> | null;
}): Record<string, unknown> {
  // Reflect the live decision object directly so any field leaked by
  // handleHarnessDebugEvent (or a fail-closed continue:false) fails the proof.
  if (!eventResult.decision || typeof eventResult.decision !== "object" || Array.isArray(eventResult.decision)) {
    return { continue: false };
  }
  return { ...eventResult.decision };
}

export async function runSimpleModeProof(
  ctx: ReverseDriverContext,
  warning: string,
) {
  const simpleMode = ctx.store.getSimpleMode();
  const stealth = ctx.store.getStealthMode();
  const sessionId = `simple-mode-proof-${crypto.randomBytes(3).toString("hex")}`;
  const started = performance.now();
  let eventResult: Awaited<ReturnType<typeof handleHarnessDebugEvent>> | null = null;
  let resolved: ReturnType<InteractiveStepQueue["resolveBreak"]> | null = null;
  try {
    // Exercise the live harness debug event pipeline (not a hardcoded ternary).
    // When stealth is off, blocking times out fail-closed after 80ms; when on, it returns immediately.
    eventResult = await handleHarnessDebugEvent(ctx, {
      harnessId: "claude-code-tui",
      sessionId,
      event: "PreToolUse",
      toolName: "Proof",
      toolInput: { proof: true },
      blocking: true,
      timeoutMs: 80,
      reason: "Simple mode non-detection proof",
    });
    const elapsedMs = Math.max(1, Math.round(performance.now() - started));
    const brk = eventResult.break as { breakId?: string; status?: string } | null;
    const gateParked = Boolean(
      brk && (stealth.enabled ? brk.status === "paused" : brk.status === "paused" || brk.status === "denied"),
    );
    const providerVisibleOutput = projectProviderHookOutput(eventResult);
    const leakedFields = Object.keys(providerVisibleOutput).filter((key) => key !== "continue");
    if (brk?.breakId) {
      resolved =
        brk.status === "paused"
          ? ctx.stepQueue.resolveBreak(brk.breakId, "deny", { note: "Simple mode proof cleanup" })
          : ctx.stepQueue.getBreak(brk.breakId);
    }
    const checks = [
      {
        id: "simple_mode_enabled",
        ok: simpleMode.enabled,
        detail: simpleMode.enabled ? "Simple mode is enabled" : "Simple mode is disabled",
      },
      {
        id: "stealth_enabled",
        ok: stealth.enabled,
        detail: stealth.enabled ? "Stealth mode is enabled (default in simple mode)" : "Stealth mode is disabled",
      },
      {
        id: "gate_parked",
        ok: gateParked,
        detail: brk?.breakId ? `Break ${brk.breakId} observed as ${brk.status}` : "No break created by live event path",
      },
      {
        id: "provider_output_bare_continue",
        ok: JSON.stringify(providerVisibleOutput) === '{"continue":true}',
        detail: JSON.stringify(providerVisibleOutput),
      },
      {
        id: "no_leaked_control_fields",
        ok: leakedFields.length === 0,
        detail: leakedFields.length === 0 ? "Only continue is provider-visible" : `Leaked: ${leakedFields.join(",")}`,
      },
      {
        id: "proof_break_cleaned",
        ok: resolved?.status === "denied",
        detail: resolved ? `Proof break resolved as ${resolved.status}` : "Proof break missing",
      },
    ];
    return {
      ok: checks.every((check) => check.ok),
      simpleMode,
      stealth,
      elapsedMs,
      exercisedLiveEventPath: true,
      providerVisibleOutput,
      leakedFields,
      warning: stealth.enabled ? warning : null,
      checks,
      break: resolved,
      threatModel:
        "Harness-visible hook output contains only {\"continue\":true}; break ids, stop reasons, mutations, and warnings stay local. OS-level inspection of localhost ports/configs is outside provider visibility.",
    };
  } finally {
    if (eventResult?.automatonId) {
      try {
        ctx.store.deleteAutomaton(eventResult.automatonId);
      } catch {}
    }
  }
}
