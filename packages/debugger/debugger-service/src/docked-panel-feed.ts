import type { AutomatonDebuggerStore } from "./nl-automaton-compiler.ts";
import type { InteractiveStepQueue } from "./step-queue.ts";
import type { ClaudeStepDebugger } from "./claude-step-debugger.ts";
import type { SessionQualLedger } from "./session-ledger.ts";
import { getControlIconsStatus } from "./control-icons.ts";

export interface DockedPanelFeedContext {
  sessionId: string;
  store: AutomatonDebuggerStore;
  stepQueue: InteractiveStepQueue;
  stepDebugger: ClaudeStepDebugger;
  sessionLedger: SessionQualLedger;
  baseUrl?: string;
}

export function buildDockedPanelFeed(ctx: DockedPanelFeedContext) {
  const summary = ctx.sessionLedger.getSessionSummary(ctx.sessionId);
  const active = ctx.store.listAutomatons()[0] ?? null;
  const controls = getControlIconsStatus(ctx);
  const pausedBreaks = ctx.stepQueue.listBreaks(true, 40);
  const recentBreaks = ctx.stepQueue.listBreaks(false, 40);
  const frames = active ? ctx.store.listFrames(active.automatonId, 40) : [];

  const panel1 = {
    id: "panel1",
    title: "Panel 1",
    thread: {
      sessionId: ctx.sessionId,
      causalCutSeq: ctx.stepDebugger.getCurrentCausalCutSeq(),
    },
    orchestrator: active
      ? {
          automatonId: active.automatonId,
          name: active.name,
          currentState: active.currentState,
          stepCount: active.stepCount,
          frozen: active.frozen,
        }
      : null,
    controls,
    queue: {
      pausedCount: pausedBreaks.length,
      pausedBreaks,
      recentBreaks,
    },
    qualBudget: {
      activeQual: summary.activeQual,
      targets: summary.targets,
      budgetRemaining: summary.budgetRemaining,
      ceilingBreached: summary.ceilingBreached,
      breaches: summary.breaches,
      totals: summary.totals,
      pills: summary.pills,
    },
  };

  const panel2 = {
    id: "panel2",
    title: "Panel 2",
    canvas: active
      ? {
          automatonId: active.automatonId,
          name: active.name,
          initialState: active.initialState,
          currentState: active.currentState,
          acceptStates: active.acceptStates,
          stateCount: active.states.length,
          transitionCount: active.transitions.length,
          states: active.states,
          transitions: active.transitions,
          liveness: active.liveness,
          stepCount: active.stepCount,
          frozen: active.frozen,
          createdAt: active.createdAt,
          updatedAt: active.updatedAt,
          mermaid: active.mermaid,
        }
      : null,
    transitionLedger: {
      frames,
      entries: summary.entries,
      totals: summary.totals,
      activeQual: summary.activeQual,
      budgetRemaining: summary.budgetRemaining,
      ceilingBreached: summary.ceilingBreached,
      breaches: summary.breaches,
      pills: summary.pills,
    },
  };

  return {
    ok: true,
    generatedAt: new Date().toISOString(),
    sessionId: ctx.sessionId,
    ...(ctx.baseUrl ? { baseUrl: ctx.baseUrl } : {}),
    panels: { panel1, panel2 },
    panel1,
    panel2,
  };
}
