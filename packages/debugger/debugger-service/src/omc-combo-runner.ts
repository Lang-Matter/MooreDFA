import crypto from "node:crypto";
import type { AutomatonDebuggerStore, CompiledAutomaton } from "./nl-automaton-compiler.ts";
import { scanOmcFullCatalog } from "./omc-feature-bridge.ts";

export interface OmcComboDefinition {
  comboId: string;
  name: string;
  components: string[];
  description: string;
  naturalLanguage: string;
}

export const OMC_COMBOS: OmcComboDefinition[] = [
  {
    comboId: "ralph+cdp+hooks",
    name: "OMC Ralph + Live CDP X-Ray + Hook Gate",
    components: ["omc:ralphthon", "omc:hooks", "debugger:cdp-xray", "debugger:step-queue"],
    description: "Chains OMC Ralph verification with live Chrome CDP visual assertions and PreToolUse/Stop hook breakpoints.",
    naturalLanguage: [
      "Start at RALPH_SPEC.",
      "Output of RALPH_SPEC is spec_0.",
      "Output of BUILD_SLICE is pause:Edit.",
      "Output of HOOK_GATE is hook_ok.",
      "Output of CDP_XRAY is xray_ok.",
      "Output of VERIFIED is 1.",
      "RALPH_SPEC -> BUILD_SLICE on spec_locked.",
      "When entering BUILD_SLICE, pause Edit and Bash.",
      "BUILD_SLICE -> HOOK_GATE on tests_pass.",
      "If HOOK_GATE fails, loop back to BUILD_SLICE.",
      "HOOK_GATE -> CDP_XRAY on hooks_green.",
      "If CDP_XRAY fails, loop back to BUILD_SLICE.",
      "CDP_XRAY -> VERIFIED on zero_visual_defects.",
      "Accept at VERIFIED.",
    ].join("\n"),
  },
  {
    comboId: "team+omx-interop+fork",
    name: "OMC Team + OMX Interop + Speculative Branch Fork",
    components: ["omc:team/runtime-v2", "omc:interop/omx-team-state", "debugger:time-machine"],
    description: "Coordinates OMC staged team workers with .omx/state/team/ v2 handoffs and SQLite branch forking.",
    naturalLanguage: [
      "Start at TEAM_PLAN.",
      "Output of TEAM_PLAN is plan.",
      "Output of FORK_WORKERS is fork_2x.",
      "Output of OMX_SYNC is omx_v2.",
      "Output of MERGE_WINNER is 1.",
      "TEAM_PLAN -> FORK_WORKERS on tasks_sharded.",
      "When entering FORK_WORKERS, pause Bash.",
      "FORK_WORKERS -> OMX_SYNC on branches_scored.",
      "If OMX_SYNC fails, loop back to FORK_WORKERS.",
      "OMX_SYNC -> MERGE_WINNER on pareto_winner.",
      "Accept at MERGE_WINNER.",
    ].join("\n"),
  },
  {
    comboId: "factory+effect-cloner+watchdog",
    name: "OMC Factory Map-Frontier + Effect-Frame Cloner + Watchdog",
    components: ["omc:factory/map-frontier", "omc:factory/watchdog", "debugger:effect-frame"],
    description: "Ingests frontier tasks, clones risky tool calls into dry-run effect frames, and verifies $0 leak watchdog.",
    naturalLanguage: [
      "Start at MAP_INGEST.",
      "Output of MAP_INGEST is queue.",
      "Output of EFFECT_CLONE is pause:Bash.",
      "Output of WATCHDOG is $0_clean.",
      "Output of ARCHIVE is 1.",
      "MAP_INGEST -> EFFECT_CLONE on batch_ready.",
      "When entering EFFECT_CLONE, pause Bash.",
      "EFFECT_CLONE -> WATCHDOG on safe_winner.",
      "If WATCHDOG fails, loop back to EFFECT_CLONE.",
      "WATCHDOG -> ARCHIVE on zero_leaks.",
      "Accept at ARCHIVE.",
    ].join("\n"),
  },
  {
    comboId: "claude-first+codex-opencode-port",
    name: "Claude-Code-First Core + Codex/OpenCode/AGY Port Pipeline",
    components: ["claude:stream-json", "omc:providers", "debugger:port-adapters"],
    description: "Builds & verifies natively on Claude Code, then emits thin <150-LOC port payloads for Codex CLI, OpenCode & Antigravity.",
    naturalLanguage: [
      "Start at CLAUDE_BUILD.",
      "Output of CLAUDE_BUILD is cc_2.1.",
      "Output of STRICT_VALIDATE is 0_err.",
      "Output of PORT_TRANSLATE is 3_targets.",
      "Output of RELEASE is 1.",
      "CLAUDE_BUILD -> STRICT_VALIDATE on unit_green.",
      "If STRICT_VALIDATE fails, loop back to CLAUDE_BUILD.",
      "STRICT_VALIDATE -> PORT_TRANSLATE on strict_ok.",
      "PORT_TRANSLATE -> RELEASE on adapters_verified.",
      "Accept at RELEASE.",
    ].join("\n"),
  },
];

export function runOmcCombo(
  store: AutomatonDebuggerStore,
  workspaceRoot: string,
  comboId: string,
): {
  ok: true;
  runId: string;
  combo: OmcComboDefinition;
  automaton: CompiledAutomaton;
  omcCoveragePct: number;
  stepsExecuted: number;
  breakpointsEncountered: number;
} {
  const combo = OMC_COMBOS.find((c) => c.comboId === comboId) ?? OMC_COMBOS[0]!;
  const catalog = scanOmcFullCatalog(workspaceRoot);
  const aut = store.compileAndSave(combo.name, combo.naturalLanguage);

  // Execute a clean deterministic happy-path walkthrough (avoiding on_fail loops)
  let current = aut;
  let stepsExecuted = 0;
  let breakpointsEncountered = 0;
  const visited = new Set<string>([current.currentState]);

  for (let i = 0; i < 12; i++) {
    if (current.acceptStates.includes(current.currentState)) break;
    const outgoing = current.transitions.filter((t) => t.from === current.currentState);
    const forward = outgoing.find((t) => t.event !== "on_fail" && !visited.has(t.to)) ?? outgoing[0];
    if (!forward) break;
    const stepRes = store.step(current.automatonId, { event: forward.event, targetState: forward.to });
    current = stepRes.automaton;
    stepsExecuted++;
    if (stepRes.frame.breakpointHit) breakpointsEncountered++;
    visited.add(current.currentState);
  }

  return {
    ok: true,
    runId: `combo-${crypto.randomBytes(4).toString("hex")}`,
    combo,
    automaton: current,
    omcCoveragePct: catalog.coveragePct,
    stepsExecuted,
    breakpointsEncountered,
  };
}
