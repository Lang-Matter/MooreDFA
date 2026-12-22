import crypto from "node:crypto";
import type { AutomatonDebuggerStore } from "./nl-automaton-compiler.ts";
import {
  buildMooreOptions,
  validateStructuredDefinition,
  type NormalizedStructuredDefinition,
  type StructuredDefinitionInput,
} from "../../../core-model/src/options.ts";
import { serializeScxml, validateScxmlDefinition, type MooreDefinition } from "./scxml-definition.ts";
import type { AutomatonTimeMachine } from "./automaton-time-machine.ts";
import type { InteractiveStepQueue, ResumeResolution, StepMode } from "./step-queue.ts";
import type { ClaudeStepDebugger, BreakpointAction } from "./claude-step-debugger.ts";
import { OMC_WORKFLOW_PRESETS, scanOmcFullCatalog } from "./omc-feature-bridge.ts";
import { OMC_COMBOS, runOmcCombo } from "./omc-combo-runner.ts";
import type { UiLivestreamHub } from "./livestream-hub.ts";
import type { StateImageStore } from "./state-image-store.ts";
import { runHookWithCausalCut } from "./hook-breakpoint-bridge.ts";
import { handleSlashBreakpointText } from "./slash-breakpoints.ts";
import { redefineAtBreakpoint } from "./redefine-automaton.ts";
import { C4_EXTENDED_LEVELS, C4_LEVELS, buildC4Tree, navigateC4, shallowNode } from "./c4-hierarchy.ts";
import { SM_VERSION, importSmDocument, importSmText } from "./sm-filetype.ts";
import { getSimpleModeView, runSimpleModeProof } from "./simple-mode.ts";
import { CONTROL_ICONS, getControlIconsStatus, runControlAction } from "./control-icons.ts";
import { cloneAndScoreEffectFrame, inspectClaudeSessionMetadata } from "./effect-frame.ts";
import { translateBreakpointRule, type TargetHarness } from "./port-adapters.ts";
import { probeAllHarnesses } from "./harness-prober.ts";
import { runLiveCdpVisualDiff } from "./cdp-visual-diff.ts";
import { cdpInspectUrl } from "../../plugins/omc-cdp-visual-debugger/src/cdp-xray-engine.ts";
import { auditHooksConfig } from "../../plugins/omc-hook-debugger/src/hook-debugger.ts";
import type { PiTelemetryEmitter } from "./pi-telemetry.ts";
import {
  COMMAND_ORIGINS,
  UI_COMMAND_VERB_LIST,
  evaluateIntentGate,
  type CommandOrigin,
  type UiCommandVerb,
} from "./intent-gate.ts";

export type { CommandOrigin, UiCommandVerb } from "./intent-gate.ts";
export { COMMAND_ORIGINS, UI_COMMAND_VERB_LIST };

export const STEALTH_BACKGROUND_WARNING =
  "Stealth mode active: breakpoints record in the background and do not suspend the tool; approve/deny/mutate cannot affect an already-continued call.";


export type SymmetricVerb =
  | "status"
  | "compile"
  | "compile.definition"
  | "compile.scxml"
  | "compile.sm"
  | "step"
  | "rewind"
  | "freeze"
  | "resume"
  | "snapshot"
  | "fork"
  | "fork.list"
  | "fork.select"
  | "fork.create"
  | "fork.step"
  | "fork.freeze"
  | "fork.snapshot"
  | "fork.resume"
  | "fork.rewind"
  | "fork.diff"
  | "fork.lineage"
  | "image.create"
  | "image.list"
  | "image.inspect"
  | "image.export"
  | "image.import"
  | "image.reload"
  | "c4.levels"
  | "c4.tree"
  | "c4.navigate"
  | "simpleMode.status"
  | "simpleMode.enable"
  | "simpleMode.disable"
  | "simpleMode.proof"
  | "control.icons"
  | "control.status"
  | "control.record"
  | "control.pause"
  | "control.debug"
  | "control.run"
  | "replay"
  | "branch.diff"
  | "breakpoint.add"
  | "breakpoint.toggle"
  | "breakpoint.slash"
  | "breakpoint.redefine"
  | "step.pause"
  | "step.pauseAndWait"
  | "step.wait"
  | "step.resolve"
  | "step.ingest"
  | "preset.load"
  | "combo.run"
  | "omc.catalog.rescan"
  | "hook.dryRun"
  | "effects.cloneAndScore"
  | "port.translate"
  | "claude.sessions"
  | "harnesses.probe"
  | "hooks.audit"
  | "cdp.xray"
  | "cdp.diff"
  | "stealth.status"
  | "stealth.enable"
  | "stealth.disable"
  | "ui.tab.set"
  | "ui.state.select"
  | "ui.theme.set"
  | "ui.cmdk.open"
  | "ui.cmdk.close"
  | "ui.toast"
  | "ui.focus"
  | "ui.omc.filter"
  | "canvas.style.set"
  | "canvas.layout.reset"
  | "canvas.node.move"
  | "canvas.connectMode.set";

export interface SymmetricCommand {
  verb: SymmetricVerb;
  origin?: CommandOrigin;
  args?: Record<string, unknown>;
}

export interface ReverseDriverContext {
  store: AutomatonDebuggerStore;
  timeMachine: AutomatonTimeMachine;
  stepQueue: InteractiveStepQueue;
  stepDebugger: ClaudeStepDebugger;
  livestreamHub?: UiLivestreamHub;
  stateImages?: StateImageStore;
  telemetry?: PiTelemetryEmitter;
  workspaceRoot: string;
  signal?: AbortSignal;
}

const UI_COMMAND_VERBS = new Set<SymmetricVerb>(UI_COMMAND_VERB_LIST);

const READ_ONLY_VERBS = new Set<SymmetricVerb>([
  "status",
  "fork.list",
  "fork.lineage",
  "fork.diff",
  "branch.diff",
  "image.list",
  "image.inspect",
  "image.export",
  "c4.levels",
  "c4.tree",
  "c4.navigate",
  "simpleMode.status",
  "control.icons",
  "control.status",
  "stealth.status",
  "claude.sessions",
  "harnesses.probe",
  "hooks.audit",
  "port.translate",
]);

export function buildOptionsFromStore(store: AutomatonDebuggerStore) {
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

function parseArgLimit(rawLimit: unknown, fallback = 100, max = 500): number {
  if (rawLimit === undefined || rawLimit === null || rawLimit === "") return fallback;
  if (typeof rawLimit !== "number" && typeof rawLimit !== "string") {
    throw new Error(`Invalid limit "${String(rawLimit)}" (expected an integer between 1 and ${max})`);
  }
  const parsed = typeof rawLimit === "number" ? rawLimit : /^\d+$/.test(rawLimit.trim()) ? Number(rawLimit.trim()) : NaN;
  if (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > max) {
    throw new Error(`Invalid limit "${String(rawLimit)}" (expected an integer between 1 and ${max})`);
  }
  return parsed;
}

function clampCdpTimeoutMs(raw: unknown, fallback = 15_000): number {
  const num = typeof raw === "number" ? raw : Number(raw);
  if (!Number.isFinite(num)) return fallback;
  return Math.max(1_000, Math.min(60_000, Math.round(num)));
}

function extractToolCallIdFromArgs(args: Record<string, unknown>): string | null {
  for (const candidate of [args.toolCallId, args.tool_call_id, args.toolUseId, args.tool_use_id]) {
    if (typeof candidate === "string" && candidate.trim()) return candidate.trim().slice(0, 128);
  }
  return null;
}

function mirrorBreakpointTools(
  stepDebugger: ClaudeStepDebugger,
  automaton: { name: string; states: Array<{ id: string; breakpointTools: string[] }> },
) {
  const existing = stepDebugger.listRules();
  const seen = new Set(
    existing
      .filter((r) => r.enabled && r.action === "pause")
      .map((r) => `${r.toolPattern}::${r.reason}`),
  );
  for (const st of automaton.states) {
    for (const tool of st.breakpointTools) {
      const toolPattern = `^${tool.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`;
      const reason = `Automaton ${automaton.name} @ state ${st.id}`;
      const key = `${toolPattern}::${reason}`;
      if (seen.has(key)) continue;
      seen.add(key);
      try {
        stepDebugger.addRule({
          toolPattern,
          action: "pause",
          reason,
        });
      } catch {}
    }
  }
}

/**
 * Async Symmetric Bidirectional Command Dispatcher (UI <-> Claude Code CLI / MCP / Hooks).
 *
 * Guarantees identical state transitions, persistence, and SSE broadcasts (`state-sync` &
 * `ui-command`) regardless of whether a command originates from the browser UI (`origin: "ui"`)
 * or in reverse from CLI / MCP / Hooks (`origin: "cli" | "mcp" | "hook"`).
 */
export async function dispatchSymmetricCommand(ctx: ReverseDriverContext, cmd: SymmetricCommand) {
  const gate = evaluateIntentGate({ verb: cmd.verb, origin: cmd.origin, args: cmd.args ?? {} });
  const origin: CommandOrigin = gate.origin;
  const args = gate.args;
  const commandId = `cmd-${crypto.randomBytes(4).toString("hex")}`;
  const defaultAutId = () =>
    (typeof args.automatonId === "string" && args.automatonId) ||
    ctx.store.listAutomatons()[0]?.automatonId ||
    "";
  const pauseAutomaton = () => {
    const explicit = typeof args.automatonId === "string" && args.automatonId.trim() ? args.automatonId.trim() : "";
    if (explicit) return ctx.store.getAutomaton(explicit);
    return ctx.store.listAutomatons()[0] ?? null;
  };
  const resolveFork = () => {
    const forkId = typeof args.forkId === "string" && args.forkId ? args.forkId : undefined;
    const automatonId = typeof args.automatonId === "string" && args.automatonId ? args.automatonId : undefined;
    const branchName = typeof args.branchName === "string" && args.branchName ? args.branchName : undefined;
    if (forkId || automatonId || branchName) return ctx.timeMachine.findFork({ forkId, automatonId, branchName });
    return ctx.timeMachine.getActiveFork();
  };
  const imageStore = () => {
    if (!ctx.stateImages) throw new Error("State image store is not available");
    return ctx.stateImages;
  };

  let result: Record<string, unknown>;
  let isUiCommand = false;

  switch (cmd.verb) {
    case "status": {
      const active = ctx.store.listAutomatons()[0] ?? null;
      result = {
        active,
        frames: active ? ctx.store.listFrames(active.automatonId, 5000) : [],
        snapshots: ctx.timeMachine.listSnapshots(10),
        pausedBreaks: ctx.stepQueue.listBreaks(true, 10),
      };
      break;
    }
    case "compile": {
      const nl = String(args.naturalLanguage || "").trim();
      if (!nl) throw new Error("naturalLanguage is required for compile");
      const automaton = ctx.store.compileAndSave(String(args.name || "CLI Automaton"), nl);
      mirrorBreakpointTools(ctx.stepDebugger, automaton);
      result = { automaton, frames: [] };
      break;
    }
    case "compile.definition": {
      const rawDef = args.definition as StructuredDefinitionInput | undefined;
      if (!rawDef || typeof rawDef !== "object" || !Array.isArray(rawDef.states)) {
        throw new Error("definition is required for compile.definition");
      }
      const options = buildOptionsFromStore(ctx.store);
      const validation = validateStructuredDefinition(rawDef, options);
      if (!validation.ok || !validation.definition) {
        throw new Error(`Definition is not in the enumerated options: ${validation.errors.join("; ")}`);
      }
      const definition: NormalizedStructuredDefinition = validation.definition;
      const automaton = ctx.store.compileStructuredAndSave(definition);
      mirrorBreakpointTools(ctx.stepDebugger, automaton);
      result = { source: "structured-definition", definition, automaton, frames: [] };
      break;
    }
    case "compile.scxml": {
      const rawXml =
        typeof args.scxml === "string"
          ? args.scxml
          : typeof args.xml === "string"
          ? args.xml
          : null;
      let validated: MooreDefinition;
      if (rawXml !== null) {
        if (!rawXml.trim()) throw new Error("scxml is required for compile.scxml");
        if (args.name !== undefined) {
          if (typeof args.name !== "string" || !args.name.trim() || args.name.trim().length > 200) {
            throw new Error("name must be a non-empty string (<= 200 chars)");
          }
        }
        const validation = validateScxmlDefinition(rawXml);
        if (!validation.ok || !validation.definition) {
          throw new Error(`Invalid SCXML definition: ${validation.errors.join("; ")}`);
        }
        validated =
          typeof args.name === "string" && args.name.trim()
            ? { ...validation.definition, name: args.name.trim() }
            : validation.definition;
      } else {
        const rawDef = args.definition as Partial<MooreDefinition> | undefined;
        if (!rawDef || typeof rawDef !== "object" || !rawDef.name || !Array.isArray(rawDef.states)) {
          throw new Error("scxml or definition is required for compile.scxml");
        }
        const normalizedCandidate: MooreDefinition = {
          format: "moore-scxml",
          version: "1.0",
          name: String(rawDef.name).trim(),
          machineKind: (rawDef.machineKind || "moore") as MooreDefinition["machineKind"],
          initialState: String(rawDef.initialState || rawDef.states[0]?.id || ""),
          states: rawDef.states.map((s) => ({
            id: String(s?.id ?? ""),
            kind: (s?.kind || "normal") as MooreDefinition["states"][number]["kind"],
            output: String(s?.output ?? "0"),
            ...(typeof s?.label === "string" ? { label: s.label } : {}),
            ...(typeof s?.description === "string" ? { description: s.description } : {}),
            breakpointTools: Array.isArray(s?.breakpointTools) ? s.breakpointTools.map(String) : [],
          })),
          transitions: Array.isArray(rawDef.transitions)
            ? rawDef.transitions.map((t) => ({
                from: String(t?.from ?? ""),
                to: String(t?.to ?? ""),
                event: String(t?.event ?? ""),
                ...(typeof t?.guard === "string" && t.guard ? { guard: t.guard } : {}),
                ...(typeof t?.action === "string" && t.action ? { action: t.action } : {}),
                ...(t?.breakpoint ? { breakpoint: true } : {}),
              }))
            : [],
        };
        const validation = validateScxmlDefinition(serializeScxml(normalizedCandidate));
        if (!validation.ok || !validation.definition) {
          throw new Error(`Invalid SCXML definition: ${validation.errors.join("; ")}`);
        }
        validated = validation.definition;
      }
      const automaton = ctx.store.compileStructuredAndSave(validated);
      mirrorBreakpointTools(ctx.stepDebugger, automaton);
      result = { source: "scxml", definition: validated, automaton, frames: [] };
      break;
    }
    case "compile.sm": {
      const imported =
        typeof args.text === "string"
          ? importSmText(args.text)
          : typeof args.sm === "string"
          ? importSmText(args.sm)
          : args.document !== undefined
          ? importSmDocument(args.document)
          : null;
      if (!imported) {
        throw new Error("text, sm, or document is required for compile.sm");
      }
      if (!imported.ok) {
        throw new Error(imported.errors[0]?.message ?? "Invalid .sm document");
      }
      const automaton = ctx.store.compileStructuredAndSave(imported.definition);
      mirrorBreakpointTools(ctx.stepDebugger, automaton);
      result = {
        format: "sm",
        version: SM_VERSION,
        source: "sm",
        document: imported.document,
        definition: imported.definition,
        canonicalSm: imported.canonicalSm,
        identity: imported.identity,
        automaton,
        frames: [],
      };
      break;
    }
    case "step": {
      const id = defaultAutId();
      if (!id) throw new Error("No active automaton to step");
      const stepRes = ctx.store.step(id, {
        event: args.event !== undefined && args.event !== null ? String(args.event) : undefined,
        targetState: typeof args.targetState === "string" ? args.targetState : undefined,
        context: (args.context as Record<string, unknown>) ?? { origin },
        background: origin === "opencode",
      });
      result = { ...stepRes, frames: ctx.store.listFrames(id, 5000) };
      break;
    }
    case "rewind": {
      const id = defaultAutId();
      if (!id) throw new Error("No active automaton to rewind");
      const automaton = ctx.store.timeTravel(id, Number(args.stepIndex ?? 0));
      result = { automaton, frames: ctx.store.listFrames(id, 5000) };
      break;
    }
    case "freeze": {
      const id = defaultAutId();
      if (!id) throw new Error("No active automaton to freeze");
      const automaton = ctx.store.setFrozen(id, true);
      result = { automaton, frames: ctx.store.listFrames(id, 5000) };
      break;
    }
    case "resume": {
      const id = defaultAutId();
      if (!id) throw new Error("No active automaton to resume");
      const automaton = ctx.store.setFrozen(id, false);
      result = { automaton, frames: ctx.store.listFrames(id, 5000) };
      break;
    }
    case "snapshot": {
      const id = defaultAutId();
      if (!id) throw new Error("No active automaton to snapshot");
      const snapshot = ctx.timeMachine.freezeSnapshot(ctx.store, id, {
        branchName: typeof args.branchName === "string" ? args.branchName : "main",
        note: typeof args.note === "string" ? args.note : `Snapshot via ${origin}`,
      });
      result = { snapshot, automaton: ctx.store.getAutomaton(id) };
      break;
    }
    case "fork": {
      const sid =
        (typeof args.snapshotId === "string" && args.snapshotId) ||
        ctx.timeMachine.listSnapshots(1)[0]?.snapshotId ||
        "";
      if (!sid) throw new Error("snapshotId required (freeze a snapshot first)");
      const forked = ctx.timeMachine.forkFromSnapshot(
        ctx.store,
        sid,
        String(args.branchName || `fork-${origin}-${Date.now().toString(36)}`),
      );
      const fork = ctx.timeMachine.findFork({ automatonId: forked.forkedAutomaton.automatonId });
      if (fork && args.activate !== false) ctx.timeMachine.setActiveFork({ forkId: fork.forkId });
      result = { ...forked, fork, automaton: forked.forkedAutomaton };
      break;
    }
    case "fork.create": {
      const sid =
        (typeof args.snapshotId === "string" && args.snapshotId) ||
        ctx.timeMachine.listSnapshots(1)[0]?.snapshotId ||
        "";
      if (!sid) throw new Error("snapshotId required (freeze a snapshot first)");
      const branchName = String(args.branchName || `fork-${origin}-${Date.now().toString(36)}`);
      const forked = ctx.timeMachine.forkFromSnapshot(ctx.store, sid, branchName);
      const created = ctx.timeMachine.findFork({ automatonId: forked.forkedAutomaton.automatonId });
      if (!created) throw new Error("Fork was created but not registered");
      const active = args.activate === false ? created : ctx.timeMachine.setActiveFork({ forkId: created.forkId });
      result = {
        fork: active,
        activeFork: ctx.timeMachine.getActiveFork(),
        forkedAutomaton: forked.forkedAutomaton,
        automaton: forked.forkedAutomaton,
        branchSnapshot: forked.branchSnapshot,
        lineage: ctx.timeMachine.getForkLineage({ forkId: created.forkId }),
      };
      break;
    }
    case "fork.list": {
      const limit = parseArgLimit(args.limit, 100, 500);
      result = {
        activeFork: ctx.timeMachine.getActiveFork(),
        forks: ctx.timeMachine.summarizeForks(ctx.store, limit),
      };
      break;
    }
    case "fork.select": {
      const fork = ctx.timeMachine.findFork({
        forkId: typeof args.forkId === "string" ? args.forkId : undefined,
        automatonId: typeof args.automatonId === "string" ? args.automatonId : undefined,
        branchName: typeof args.branchName === "string" ? args.branchName : undefined,
      });
      if (!fork) throw new Error("Fork not found");
      const selected = ctx.timeMachine.setActiveFork({ forkId: fork.forkId });
      result = {
        fork: selected,
        activeFork: selected,
        automaton: ctx.store.getAutomaton(selected.automatonId),
        forks: ctx.timeMachine.summarizeForks(ctx.store, 100),
      };
      break;
    }
    case "fork.lineage": {
      const lineage = ctx.timeMachine.getForkLineage({
        forkId: typeof args.forkId === "string" ? args.forkId : undefined,
        automatonId: typeof args.automatonId === "string" ? args.automatonId : undefined,
        branchName: typeof args.branchName === "string" ? args.branchName : undefined,
      });
      result = { lineage };
      break;
    }
    case "fork.step": {
      const fork = resolveFork();
      if (!fork) throw new Error("Fork not found; pass forkId, automatonId, branchName, or select an active fork");
      const stepped = ctx.store.step(fork.automatonId, {
        event: typeof args.event === "string" ? args.event : undefined,
        targetState: typeof args.targetState === "string" ? args.targetState : undefined,
        context: args.context as Record<string, unknown> | undefined,
      });
      const touched = ctx.timeMachine.touchForkByAutomaton(fork.automatonId) ?? fork;
      result = { fork: touched, automaton: stepped.automaton, frame: stepped.frame };
      break;
    }
    case "fork.freeze":
    case "fork.snapshot": {
      const fork = resolveFork();
      if (!fork) throw new Error("Fork not found; pass forkId, automatonId, branchName, or select an active fork");
      const previous = ctx.timeMachine.latestSnapshotForAutomaton(fork.automatonId);
      const snapshot = ctx.timeMachine.freezeSnapshot(ctx.store, fork.automatonId, {
        branchName: typeof args.snapshotBranchName === "string" ? args.snapshotBranchName : fork.branchName,
        note: typeof args.note === "string" ? args.note : `Snapshot of fork ${fork.branchName} via ${origin}`,
        parentSnapshotId: previous?.snapshotId ?? fork.parentSnapshotId,
        keepFrozen: cmd.verb === "fork.freeze",
      });
      const touched = ctx.timeMachine.touchForkByAutomaton(fork.automatonId) ?? fork;
      result = { fork: touched, snapshot, automaton: ctx.store.getAutomaton(fork.automatonId) };
      break;
    }
    case "fork.resume": {
      const fork = resolveFork();
      if (!fork) throw new Error("Fork not found; pass forkId, automatonId, branchName, or select an active fork");
      const automaton = ctx.store.setFrozen(fork.automatonId, false);
      const touched = ctx.timeMachine.touchForkByAutomaton(fork.automatonId) ?? fork;
      result = { fork: touched, automaton, frames: ctx.store.listFrames(fork.automatonId, 5000) };
      break;
    }
    case "fork.rewind": {
      const fork = resolveFork();
      if (!fork) throw new Error("Fork not found; pass forkId, automatonId, branchName, or select an active fork");
      const automaton = ctx.store.timeTravel(fork.automatonId, Number(args.stepIndex ?? 0));
      const touched = ctx.timeMachine.touchForkByAutomaton(fork.automatonId) ?? fork;
      result = { fork: touched, automaton, frames: ctx.store.listFrames(fork.automatonId, 5000) };
      break;
    }
    case "fork.diff": {
      const toRef = (value: unknown, fallback: { forkId?: string; automatonId?: string; branchName?: string; snapshotId?: string }) => {
        if (typeof value === "string" && value.trim()) return { forkId: value.trim(), branchName: value.trim() };
        if (value && typeof value === "object") return value as { forkId?: string; automatonId?: string; branchName?: string; snapshotId?: string };
        return fallback;
      };
      const refA = toRef(args.forkA, {
        forkId: typeof args.forkIdA === "string" ? args.forkIdA : undefined,
        automatonId: typeof args.automatonIdA === "string" ? args.automatonIdA : undefined,
        branchName: typeof args.branchNameA === "string" ? args.branchNameA : undefined,
        snapshotId: typeof args.snapshotIdA === "string" ? args.snapshotIdA : undefined,
      });
      const refB = toRef(args.forkB, {
        forkId: typeof args.forkIdB === "string" ? args.forkIdB : undefined,
        automatonId: typeof args.automatonIdB === "string" ? args.automatonIdB : undefined,
        branchName: typeof args.branchNameB === "string" ? args.branchNameB : undefined,
        snapshotId: typeof args.snapshotIdB === "string" ? args.snapshotIdB : undefined,
      });
      if (typeof args.snapshotA === "string" || typeof args.snapshotB === "string") {
        const snapshotA = String(args.snapshotA || refA.snapshotId || "");
        const snapshotB = String(args.snapshotB || refB.snapshotId || "");
        if (!snapshotA || !snapshotB) throw new Error("snapshotA and snapshotB (or forkA/forkB) are required");
        result = { diff: ctx.timeMachine.diffBranches(snapshotA, snapshotB), forkA: null, forkB: null };
      } else {
        const diff = ctx.timeMachine.diffForks(refA, refB, ctx.store);
        result = { ...diff, diff };
      }
      break;
    }
    case "image.create": {
      const id = typeof args.automatonId === "string" && args.automatonId ? args.automatonId : defaultAutId();
      if (!id) throw new Error("automatonId required for image.create");
      const created = imageStore().createImage(ctx.store, id, {
        note: typeof args.note === "string" ? args.note : undefined,
        parentImageId: typeof args.parentImageId === "string" ? args.parentImageId : undefined,
        source: typeof args.source === "string" ? args.source : undefined,
      });
      result = created as unknown as Record<string, unknown>;
      break;
    }
    case "image.list": {
      const limit = parseArgLimit(args.limit, 100, 500);
      result = { images: imageStore().listImages(limit) };
      break;
    }
    case "image.inspect": {
      const ref = String(args.imageId || args.digest || args.ref || "");
      if (!ref) throw new Error("imageId or digest required for image.inspect");
      result = imageStore().inspectImage(ref) as unknown as Record<string, unknown>;
      break;
    }
    case "image.export": {
      const ref = String(args.imageId || args.digest || args.ref || "");
      if (!ref) throw new Error("imageId or digest required for image.export");
      result = { image: imageStore().exportImage(ref) };
      break;
    }
    case "image.import": {
      const payload = (args.image && typeof args.image === "object" ? args.image : args) as Record<string, unknown>;
      const imported = imageStore().importImage(payload as any);
      result = imported as unknown as Record<string, unknown>;
      break;
    }
    case "image.reload": {
      const ref = String(args.imageId || args.digest || args.ref || (args.image as any)?.imageId || "");
      if (!ref) throw new Error("imageId or digest required for image.reload");
      const reloaded = imageStore().reloadImage(ctx.store, ref, {
        mode: args.mode === "new" ? "new" : args.mode === "in-place" ? "in-place" : undefined,
        automatonId: typeof args.automatonId === "string" ? args.automatonId : undefined,
        preserveFrozen: args.preserveFrozen === true,
      });
      result = reloaded as unknown as Record<string, unknown>;
      break;
    }
    case "c4.levels": {
      result = { levels: C4_LEVELS, extendedLevels: C4_EXTENDED_LEVELS };
      break;
    }
    case "c4.tree": {
      const mode = args.mode === "full" ? "full" : "default";
      const built = buildC4Tree(ctx.store, ctx.workspaceRoot, { mode });
      const focusId = typeof args.nodeId === "string" ? args.nodeId : typeof args.focusId === "string" ? args.focusId : "";
      const focus = focusId ? built.index.get(focusId) : undefined;
      if (focusId && !focus) throw new Error(`C4 node ${focusId} not found`);
      result = {
        mode: built.mode,
        root: focus
          ? { ...shallowNode(focus), children: focus.children.map((child) => shallowNode(child)) }
          : built.root,
        levels: C4_LEVELS,
        extendedLevels: C4_EXTENDED_LEVELS,
        counts: built.counts,
        contexts: built.root.children.map((context) => shallowNode(context)),
      };
      break;
    }
    case "c4.navigate": {
      result = navigateC4(ctx.store, args as any, ctx.workspaceRoot) as unknown as Record<string, unknown>;
      break;
    }
    case "simpleMode.status": {
      result = getSimpleModeView(ctx.store);
      break;
    }
    case "simpleMode.enable": {
      const changed = ctx.store.setSimpleMode(true);
      result = { ...changed, ...getSimpleModeView(ctx.store), warning: STEALTH_BACKGROUND_WARNING };
      break;
    }
    case "simpleMode.disable": {
      const changed = ctx.store.setSimpleMode(false);
      result = { ...changed, ...getSimpleModeView(ctx.store) };
      break;
    }
    case "simpleMode.proof": {
      result = await runSimpleModeProof(ctx, STEALTH_BACKGROUND_WARNING);
      break;
    }
    case "control.icons": {
      result = { icons: CONTROL_ICONS, ...getControlIconsStatus(ctx) };
      break;
    }
    case "control.status": {
      result = runControlAction(ctx, "status");
      break;
    }
    case "control.record":
    case "control.pause":
    case "control.debug":
    case "control.run": {
      result = runControlAction(ctx, String(cmd.verb).slice("control.".length));
      break;
    }
    case "replay": {
      const sid =
        (typeof args.snapshotId === "string" && args.snapshotId) ||
        ctx.timeMachine.listSnapshots(1)[0]?.snapshotId ||
        "";
      if (!sid) throw new Error("snapshotId required for replay");
      result = { replay: ctx.timeMachine.replayVerify(ctx.store, sid) };
      break;
    }
    case "branch.diff": {
      const a = String(args.snapshotA || "");
      const b = String(args.snapshotB || "");
      if (!a || !b) throw new Error("snapshotA and snapshotB required");
      result = { diff: ctx.timeMachine.diffBranches(a, b) };
      break;
    }
    case "breakpoint.add": {
      const rule = ctx.stepDebugger.addRule({
        toolPattern: String(args.toolPattern || "^Bash$"),
        action: (args.action as BreakpointAction) || "pause",
        reason: String(args.reason || `Added via ${origin}`),
        mutatedInput: args.mutatedInput as Record<string, unknown> | undefined,
        enabled: args.enabled !== false,
      });
      result = { rule };
      break;
    }
    case "breakpoint.toggle": {
      const id = defaultAutId();
      const transitionId = String(args.transitionId || "");
      if (!id || !transitionId) throw new Error("automatonId and transitionId required");
      const automaton = ctx.store.toggleTransitionBreakpoint(id, transitionId);
      result = { automaton, frames: ctx.store.listFrames(id, 5000) };
      break;
    }
    case "breakpoint.slash": {
      const text = String(args.command || args.prompt || args.text || "");
      const slash = handleSlashBreakpointText(ctx, text, origin);
      if (slash.results.length === 0) throw new Error("No /breakpoint command found");
      result = { slash, rules: ctx.stepDebugger.listRules() };
      break;
    }
    case "breakpoint.redefine": {
      result = redefineAtBreakpoint(ctx, args as any) as unknown as Record<string, unknown>;
      break;
    }
    case "step.pause": {
      const active = pauseAutomaton();
      const brk = ctx.stepQueue.enqueuePause({
        sessionId: String(args.sessionId || `${origin}-session`),
        toolName: String(args.toolName || "Bash"),
        toolCallId: extractToolCallIdFromArgs(args),
        stateId: String(args.stateId || active?.currentState || "INIT"),
        automatonId: active?.automatonId ?? null,
        reason: String(args.reason || `Paused from ${origin}`),
        toolInput: (args.toolInput as Record<string, unknown>) || {},
        stepMode: (args.stepMode as StepMode) || "step-over",
      });
      const stealth = ctx.store.getStealthMode().enabled;
      result = {
        break: brk,
        ...(stealth ? { background: true, warning: STEALTH_BACKGROUND_WARNING } : {}),
      };
      break;
    }
    case "step.pauseAndWait": {
      const active = pauseAutomaton();
      const brk = ctx.stepQueue.enqueuePause({
        sessionId: String(args.sessionId || `${origin}-session`),
        toolName: String(args.toolName || "Bash"),
        toolCallId: extractToolCallIdFromArgs(args),
        stateId: String(args.stateId || active?.currentState || "INIT"),
        automatonId: active?.automatonId ?? null,
        reason: String(args.reason || `Blocking pause from ${origin}`),
        toolInput: (args.toolInput as Record<string, unknown>) || {},
        stepMode: (args.stepMode as StepMode) || "step-over",
      });
      // Immediately notify UI/SSE listeners before blocking so humans/agents see the parked break
      if (ctx.livestreamHub) {
        ctx.livestreamHub.broadcast("state-sync", {
          commandId,
          verb: "step.pause",
          origin,
          causalCutSeq: ctx.stepDebugger.getCurrentCausalCutSeq(),
          breakId: brk.breakId,
          automatonId: active?.automatonId ?? null,
          currentState: active?.currentState ?? null,
          stepCount: active?.stepCount ?? 0,
          pausedCount: ctx.stepQueue.listBreaks(true, 50).length,
          at: new Date().toISOString(),
        });
      }
      if (ctx.store.getStealthMode().enabled) {
        result = {
          break: brk,
          timedOut: false,
          background: true,
          warning: STEALTH_BACKGROUND_WARNING,
        };
        break;
      }
      const timeoutMs = Number(args.timeoutMs ?? 25_000);
      const failClosed = args.failClosedOnTimeout !== false;
      const waited = await ctx.stepQueue.waitForResolution(brk.breakId, timeoutMs, failClosed, ctx.signal);
      result = {
        break: waited.break,
        timedOut: waited.timedOut,
        ...(waited.repairedToolResult ? { repairedToolResult: waited.repairedToolResult } : {}),
      };
      break;
    }
    case "step.wait": {
      const breakId =
        (typeof args.breakId === "string" && args.breakId) ||
        ctx.stepQueue.listBreaks(true, 1)[0]?.breakId ||
        "";
      if (!breakId) throw new Error("breakId required for step.wait");
      if (ctx.store.getStealthMode().enabled) {
        const parked = ctx.stepQueue.listBreaks(false, 100).find((entry) => entry.breakId === breakId);
        if (!parked) throw new Error(`Break ${breakId} not found`);
        result = {
          break: parked,
          timedOut: false,
          background: true,
          warning: STEALTH_BACKGROUND_WARNING,
        };
        break;
      }
      const timeoutMs = Number(args.timeoutMs ?? 25_000);
      const failClosed = args.failClosedOnTimeout !== false;
      const waited = await ctx.stepQueue.waitForResolution(breakId, timeoutMs, failClosed, ctx.signal);
      result = {
        break: waited.break,
        timedOut: waited.timedOut,
        ...(waited.repairedToolResult ? { repairedToolResult: waited.repairedToolResult } : {}),
      };
      break;
    }
    case "step.resolve": {
      const breakId =
        (typeof args.breakId === "string" && args.breakId) ||
        ctx.stepQueue.listBreaks(true, 1)[0]?.breakId ||
        "";
      if (!breakId) throw new Error("No paused breakId to resolve");
      const brk = ctx.stepQueue.resolveBreak(
        breakId,
        (args.resolution as ResumeResolution) || "approve",
        {
          stepMode: args.stepMode as StepMode | undefined,
          mutatedInput: args.mutatedInput as Record<string, unknown> | undefined,
          note: typeof args.note === "string" ? args.note : `Resolved from ${origin}`,
        },
      );
      result = { break: brk };
      break;
    }
    case "step.ingest": {
      const sessionId = String(args.sessionId || `${origin}-stream`);
      const lines = Array.isArray(args.lines) ? args.lines.map(String) : [];
      result = ctx.stepDebugger.ingestNdjsonStream(sessionId, lines, {
        stealth: ctx.store.getStealthMode().enabled,
      }) as unknown as Record<string, unknown>;
      break;
    }
    case "preset.load": {
      const rawPresetId = String(args.presetId || "");
      const normalizedId = rawPresetId === "moore-machine-b-1956" ? "moore-machine-b" : rawPresetId;
      const preset = OMC_WORKFLOW_PRESETS.find((p) => p.id === normalizedId) ?? OMC_WORKFLOW_PRESETS[0]!;
      const automaton = ctx.store.compileAndSave(preset.name, preset.naturalLanguage);
      mirrorBreakpointTools(ctx.stepDebugger, automaton);
      result = { preset, automaton, frames: [] };
      break;
    }
    case "combo.run": {
      const comboId = String(args.comboId || OMC_COMBOS[0]!.comboId);
      result = runOmcCombo(ctx.store, ctx.workspaceRoot, comboId) as unknown as Record<string, unknown>;
      break;
    }
    case "omc.catalog.rescan": {
      result = { catalog: scanOmcFullCatalog(ctx.workspaceRoot, args.refresh !== false) };
      break;
    }
    case "hook.dryRun": {
      const command = String(args.command || "").trim();
      if (!command) throw new Error("command is required for hook.dryRun");
      result = (await runHookWithCausalCut(ctx.stepDebugger, ctx.workspaceRoot, {
        command,
        event: typeof args.event === "string" ? args.event : "PreToolUse",
        payload: args.payload as Record<string, unknown> | undefined,
        sessionId: typeof args.sessionId === "string" ? args.sessionId : `${origin}-hook`,
      })) as unknown as Record<string, unknown>;
      break;
    }
    case "effects.cloneAndScore": {
      result = cloneAndScoreEffectFrame(
        ctx.stepDebugger,
        {
          sessionId: String(args.sessionId || `${origin}-eff`),
          turnIndex: Number(args.turnIndex ?? 1),
          toolName: String(args.toolName || "Bash"),
          baseInput: (args.baseInput as Record<string, unknown>) || {},
        },
        Array.isArray(args.candidates) ? (args.candidates as any) : [],
      ) as unknown as Record<string, unknown>;
      break;
    }
    case "port.translate": {
      const target = (String(args.target || "codex-cli") as TargetHarness);
      const rules = ctx.stepDebugger.listRules();
      result = { target, translated: rules.map((r) => translateBreakpointRule(target, r)) };
      break;
    }
    case "claude.sessions": {
      result = inspectClaudeSessionMetadata() as unknown as Record<string, unknown>;
      break;
    }
    case "harnesses.probe": {
      result = { probe: await probeAllHarnesses(ctx.workspaceRoot, args.refresh === true) };
      break;
    }
    case "hooks.audit": {
      result = { audit: auditHooksConfig(ctx.workspaceRoot) };
      break;
    }
    case "cdp.xray": {
      const url = String(args.url || "http://127.0.0.1:4129/");
      const snap = await cdpInspectUrl(url, {
        includeCompact: args.includeCompact === true,
        timeoutMs: clampCdpTimeoutMs(args.timeoutMs, 15_000),
      });
      result = { snapshot: snap };
      break;
    }
    case "cdp.diff": {
      const baselineUrl = String(args.baselineUrl || "http://127.0.0.1:4129/");
      const candidateUrl = String(args.candidateUrl || "http://127.0.0.1:4129/");
      result = { diff: await runLiveCdpVisualDiff(baselineUrl, candidateUrl, clampCdpTimeoutMs(args.timeoutMs, 15_000)) };
      break;
    }
    case "stealth.status": {
      result = { stealth: ctx.store.getStealthMode() };
      break;
    }
    case "stealth.enable": {
      const stealthState = ctx.store.setStealthMode(true);
      result = { stealth: stealthState, warning: STEALTH_BACKGROUND_WARNING };
      break;
    }
    case "stealth.disable": {
      const stealthState = ctx.store.setStealthMode(false);
      result = { stealth: stealthState };
      break;
    }
    default: {
      if (UI_COMMAND_VERBS.has(cmd.verb)) {
        isUiCommand = true;
        result = { uiCommand: { verb: cmd.verb, args } };
        break;
      }
      throw new Error(`Unsupported symmetric verb: ${String(cmd.verb)}`);
    }
  }

  const isReadOnly = READ_ONLY_VERBS.has(cmd.verb);
  const seq = isReadOnly ? ctx.stepDebugger.getCurrentCausalCutSeq() : ctx.stepDebugger.nextCausalCutSeq();
  const explicitAutomatonId =
    typeof args.automatonId === "string" && args.automatonId.trim() ? args.automatonId.trim() : "";
  const resultAutomatonId =
    (typeof (result.automaton as { automatonId?: unknown } | undefined)?.automatonId === "string"
      ? ((result.automaton as { automatonId: string }).automatonId)
      : "") ||
    (typeof (result.fork as { automatonId?: unknown } | undefined)?.automatonId === "string"
      ? ((result.fork as { automatonId: string }).automatonId)
      : "");
  const targetAutomatonId = explicitAutomatonId || resultAutomatonId;
  const activeNow = targetAutomatonId
    ? ctx.store.getAutomaton(targetAutomatonId)
    : ctx.store.listAutomatons()[0] ?? null;
  const syncEvent = {
    commandId,
    verb: cmd.verb,
    origin,
    causalCutSeq: seq,
    automatonId: activeNow?.automatonId ?? null,
    currentState: activeNow?.currentState ?? null,
    stepCount: activeNow?.stepCount ?? 0,
    pausedCount: ctx.stepQueue.listBreaks(true, 50).length,
    at: new Date().toISOString(),
  };

  if (ctx.livestreamHub) {
    if (isUiCommand) {
      ctx.livestreamHub.broadcast("ui-command", { ...syncEvent, args });
    } else if (!isReadOnly) {
      ctx.livestreamHub.broadcast("state-sync", syncEvent);
    }
  }

  ctx.telemetry?.record({
    type: "command",
    verb: cmd.verb,
    origin,
    intent: (gate as { intent?: string }).intent ?? null,
    causalCutSeq: seq,
    readOnly: isReadOnly,
    automatonId: activeNow?.automatonId ?? null,
  });

  return {
    ok: true,
    intent: gate.intent,
    ...syncEvent,
    stealth: ctx.store.getStealthMode(),
    simpleMode: ctx.store.getSimpleMode(),
    ...result,
  };
}
