import type { AutomatonDebuggerStore } from "./nl-automaton-compiler.ts";
import type { InteractiveStepQueue } from "./step-queue.ts";
import { buildMooreOptions, validateStructuredDefinition, type StructuredDefinitionInput } from "../../../core-model/src/index.ts";
import type { NormalizedStructuredDefinition } from "../../../core-model/src/options.ts";
import { validateScxmlDefinition } from "./scxml-definition.ts";

export interface RedefineAtBreakpointContext {
  store: AutomatonDebuggerStore;
  stepQueue: InteractiveStepQueue;
}

export interface RedefineAtBreakpointArgs {
  breakId?: string;
  automatonId?: string;
  sessionId?: string;
  definition?: StructuredDefinitionInput;
  scxml?: string;
  entryState?: string;
  stateId?: string;
  reason?: string;
}

function buildOptionsFromStore(store: AutomatonDebuggerStore) {
  const automatons = store.listAutomatons();
  return buildMooreOptions({
    automatonNames: automatons.map((automaton) => automaton.name),
    stateNames: [...new Set(automatons.flatMap((automaton) => automaton.states.map((state) => state.id)))],
    stateKinds: [...new Set(automatons.flatMap((automaton) => automaton.states.map((state) => state.kind)))],
    events: [...new Set(automatons.flatMap((automaton) => automaton.transitions.map((transition) => transition.event)))],
    guards: [...new Set(automatons.flatMap((automaton) => automaton.transitions.map((transition) => transition.guard || "").filter(Boolean)))],
    outputs: [...new Set(automatons.flatMap((automaton) => automaton.states.map((state) => state.output)))],
  });
}

export function redefineAtBreakpoint(ctx: RedefineAtBreakpointContext, args: RedefineAtBreakpointArgs) {
  const pausedBreaks = ctx.stepQueue.listBreaks(true, 200);
  let activeBreak = null as ReturnType<InteractiveStepQueue["getBreak"]>;
  if (args.breakId) {
    activeBreak = ctx.stepQueue.getBreak(args.breakId);
    if (!activeBreak) throw new Error(`Break ${args.breakId} not found`);
    if (activeBreak.status !== "paused") {
      throw new Error(`Break ${args.breakId} is not paused (status: ${activeBreak.status})`);
    }
  } else {
    const exact =
      args.automatonId && args.sessionId
        ? pausedBreaks.find((entry) => entry.automatonId === args.automatonId && entry.sessionId === args.sessionId)
        : null;
    const byAutomaton = args.automatonId ? pausedBreaks.find((entry) => entry.automatonId === args.automatonId) : null;
    const bySession = args.sessionId ? pausedBreaks.find((entry) => entry.sessionId === args.sessionId) : null;
    activeBreak =
      exact ??
      byAutomaton ??
      bySession ??
      (args.automatonId || args.sessionId ? null : pausedBreaks[0] ?? null);
    if (!activeBreak) {
      throw new Error("No paused break found to redefine at; pause or suspend a break first");
    }
  }

  const automatonId = args.automatonId || activeBreak.automatonId || ctx.store.listAutomatons()[0]?.automatonId || "";
  if (!automatonId) throw new Error("automatonId required for breakpoint.redefine");
  if (!ctx.store.getAutomaton(automatonId)) throw new Error(`Automaton ${automatonId} not found`);

  let definition: NormalizedStructuredDefinition;
  if (args.definition && typeof args.definition === "object") {
    const validation = validateStructuredDefinition(args.definition, buildOptionsFromStore(ctx.store));
    if (!validation.ok || !validation.definition) {
      throw new Error(`Definition is not in the enumerated options: ${validation.errors.join("; ")}`);
    }
    definition = validation.definition;
  } else if (typeof args.scxml === "string" && args.scxml.trim()) {
    const validation = validateScxmlDefinition(args.scxml);
    if (!validation.ok || !validation.definition) {
      throw new Error(`Invalid SCXML: ${validation.errors.join("; ")}`);
    }
    definition = validation.definition;
  } else {
    throw new Error("definition or scxml is required for breakpoint.redefine");
  }

  const entryState = args.entryState?.trim() || args.stateId?.trim() || undefined;
  const redefined = ctx.store.redefineAutomaton(automatonId, definition, { entryState });
  if (!redefined) throw new Error(`Automaton ${automatonId} not found`);
  const updatedBreaks = ctx.stepQueue.updatePausedBreakStates(automatonId, redefined.entryState);
  const updatedBreak = ctx.stepQueue.getBreak(activeBreak.breakId) ?? activeBreak;

  return {
    ...redefined,
    definition,
    break: updatedBreak,
    updatedBreaks,
    reason: args.reason?.trim() || `Redefined at breakpoint ${activeBreak.breakId}`,
  };
}
