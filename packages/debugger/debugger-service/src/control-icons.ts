import type { AutomatonDebuggerStore } from "./nl-automaton-compiler.ts";
import type { InteractiveStepQueue } from "./step-queue.ts";
import type { ClaudeStepDebugger } from "./claude-step-debugger.ts";
import type { StateImageStore } from "./state-image-store.ts";

export interface ControlIconDescriptor {
  id: "record" | "pause" | "debug" | "run";
  label: string;
  glyph: string;
  icon: string;
  title: string;
  action: string;
  shortcut: string;
  description: string;
}

export const CONTROL_ICONS: ControlIconDescriptor[] = [
  {
    id: "record",
    label: "Record",
    glyph: "●",
    icon: "record",
    title: "Record / Stop Recording",
    action: "control.record",
    shortcut: "Ctrl+Shift+R",
    description: "Toggle recording; stopping creates a state-image checkpoint from the active automaton.",
  },
  {
    id: "pause",
    label: "Pause",
    glyph: "⏸",
    icon: "pause",
    title: "Pause (freeze active automaton)",
    action: "control.pause",
    shortcut: "Ctrl+Shift+P",
    description: "Freeze the active automaton so it cannot step until Run resumes it.",
  },
  {
    id: "debug",
    label: "Debug",
    glyph: "⚑",
    icon: "debug",
    title: "Open Debug Workbench",
    action: "control.debug",
    shortcut: "Ctrl+Shift+D",
    description: "Focus the debug tab and report breakpoint/pause counts.",
  },
  {
    id: "run",
    label: "Run",
    glyph: "▶",
    icon: "run",
    title: "Run / Resume",
    action: "control.run",
    shortcut: "Ctrl+Shift+Enter",
    description: "Resume a frozen automaton and approve the next paused break to continue execution.",
  },
];

export function getControlIconsStatus(ctx: {
  store: AutomatonDebuggerStore;
  stepQueue: InteractiveStepQueue;
  stepDebugger: ClaudeStepDebugger;
}) {
  const recording = ctx.store.getDebuggerSetting("recording_state").value ?? { active: false };
  const active = ctx.store.listAutomatons()[0] ?? null;
  const pausedBreaks = ctx.stepQueue.listBreaks(true, 50);
  return {
    icons: CONTROL_ICONS,
    recording: {
      active: Boolean(recording.active),
      startedAt: recording.startedAt ?? null,
      stoppedAt: recording.stoppedAt ?? null,
    },
    activeAutomaton: active
      ? { automatonId: active.automatonId, name: active.name, currentState: active.currentState, frozen: active.frozen, stepCount: active.stepCount }
      : null,
    pausedBreaks: pausedBreaks.length,
    breakpointRules: ctx.stepDebugger.listRules().length,
  };
}

export function runControlAction(
  ctx: {
    store: AutomatonDebuggerStore;
    stepQueue: InteractiveStepQueue;
    stepDebugger: ClaudeStepDebugger;
    stateImages?: StateImageStore;
  },
  action: string,
) {
  if (action === "status" || action === "icons") {
    return { ok: true, action: "status", ...getControlIconsStatus(ctx) };
  }
  if (action === "record") {
    const current = ctx.store.getDebuggerSetting("recording_state").value ?? { active: false };
    const activeAutomaton = ctx.store.listAutomatons()[0] ?? null;
    if (!current.active) {
      const startedAt = new Date().toISOString();
      ctx.store.setDebuggerSetting("recording_state", { active: true, startedAt, stoppedAt: null });
      return {
        ok: true,
        action: "record",
        recording: { active: true, startedAt, stoppedAt: null },
        message: `Recording started${activeAutomaton ? ` on ${activeAutomaton.name}` : ""}`,
        ...getControlIconsStatus(ctx),
      };
    }
    const stoppedAt = new Date().toISOString();
    let image = null;
    let imageWarning = null;
    if (ctx.stateImages && activeAutomaton) {
      try {
        image = ctx.stateImages.createImage(ctx.store, activeAutomaton.automatonId, {
          note: "Recording stopped",
          source: "record-icon",
        }).image;
      } catch (err) {
        imageWarning = err instanceof Error ? err.message : String(err);
      }
    }
    ctx.store.setDebuggerSetting("recording_state", { active: false, startedAt: current.startedAt ?? null, stoppedAt });
    return {
      ok: true,
      action: "record",
      recording: { active: false, startedAt: current.startedAt ?? null, stoppedAt },
      image,
      ...(imageWarning ? { imageWarning } : {}),
      message: image ? `Recording stopped; image ${image.imageId} created` : "Recording stopped",
      ...getControlIconsStatus(ctx),
    };
  }
  if (action === "pause") {
    const active = ctx.store.listAutomatons()[0];
    if (!active) throw new Error("No active automaton to pause");
    const automaton = ctx.store.setFrozen(active.automatonId, true);
    return {
      ok: true,
      action: "pause",
      paused: true,
      automaton,
      message: `Paused ${active.name}`,
      ...getControlIconsStatus(ctx),
    };
  }
  if (action === "run") {
    const active = ctx.store.listAutomatons()[0];
    if (!active) throw new Error("No active automaton to run");
    const automaton = active.frozen ? ctx.store.setFrozen(active.automatonId, false) : active;
    const firstPaused = ctx.stepQueue.listBreaks(true, 1)[0] ?? null;
    const resolvedBreak = firstPaused
      ? ctx.stepQueue.resolveBreak(firstPaused.breakId, "approve", { note: "Approved via Run icon" })
      : null;
    return {
      ok: true,
      action: "run",
      running: true,
      automaton,
      resolvedBreak,
      message: resolvedBreak ? `Running; approved break ${resolvedBreak.breakId}` : `Running ${automaton?.name ?? ""}`.trim(),
      ...getControlIconsStatus(ctx),
    };
  }
  if (action === "debug") {
    const status = getControlIconsStatus(ctx);
    return {
      ok: true,
      action: "debug",
      tab: "debug",
      breakpoints: status.breakpointRules,
      pausedBreaks: status.pausedBreaks,
      message: `Debug workbench focused (${status.breakpointRules} breakpoint rules, ${status.pausedBreaks} paused breaks)`,
      ...status,
    };
  }
  throw new Error(`Unsupported control icon action: ${action}`);
}
