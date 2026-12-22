import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import path from "node:path";
import type {
  NormalizedStructuredDefinition,
  NormalizedStructuredState,
  NormalizedStructuredTransition,
} from "../../../core-model/src/options.ts";
import type { TargetHarness } from "./port-adapters.ts";

export type HarnessDebugFamily = "opencode" | "claude" | "omc" | "oma" | "omx" | "codex" | "antigravity";
export type HarnessDebugKind = "tui" | "gui" | "engine" | "desktop";

export interface HarnessDebugEventMapping {
  hookEvent: string;
  canonicalEvent: string | null;
  gate?: boolean;
  aliases?: string[];
  notes?: string;
}

export interface HarnessDebugAdapter {
  harnessId: string;
  family: HarnessDebugFamily;
  title: string;
  kind: HarnessDebugKind;
  automatic: boolean;
  eventMappings: HarnessDebugEventMapping[];
  gating: {
    supported: boolean;
    events: string[];
    protocol: string;
    failClosed: boolean;
    defaultTimeoutMs: number;
    notes: string;
  };
  install: {
    settingsFile: string | null;
    snippet: string | null;
    steps: string[];
  };
  breakpointPort: { target: TargetHarness | null; note: string };
  capabilities: {
    steps: boolean;
    gates: boolean;
    mutate: boolean;
    sessions: boolean;
    perSessionAutomaton: boolean;
  };
  template: {
    machineKind: "moore";
    initialState: string;
    states: NormalizedStructuredState[];
    transitions: NormalizedStructuredTransition[];
  };
}

export const REQUIRED_HARNESS_DEBUG_IDS = [
  "opencode-tui",
  "opencode-gui",
  "claude-code-tui",
  "claude-gui",
  "oh-my-openagent",
  "oh-my-openagent-desktop",
  "codex-tui",
  "codex-gui",
  "antigravity-gui",
  "antigravity-tui",
] as const;

export const ALL_HARNESS_DEBUG_IDS = [
  ...REQUIRED_HARNESS_DEBUG_IDS,
  "opencode-server",
  "oh-my-claudecode",
  "oh-my-codex",
] as const;

export function eventKey(raw: string): string {
  return raw
    .trim()
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
}

export function findEventMapping(adapter: HarnessDebugAdapter, rawEvent: string): HarnessDebugEventMapping | null {
  const key = eventKey(rawEvent);
  if (!key) return null;
  for (const mapping of adapter.eventMappings) {
    const keys = [mapping.hookEvent, ...(mapping.aliases ?? [])].map(eventKey);
    if (keys.includes(key)) return mapping;
  }
  return null;
}

function st(
  id: string,
  kind: "initial" | "normal" | "gate" | "accept" | "error",
  output: string,
  description: string,
): NormalizedStructuredState {
  return { id, label: id, kind, output, description, breakpointTools: [] };
}

function tr(from: string, to: string, event: string): NormalizedStructuredTransition {
  return { from, to, event, breakpoint: false };
}

function lifecycleTemplate() {
  return {
    machineKind: "moore" as const,
    initialState: "IDLE",
    states: [
      st("IDLE", "initial", "0", "Harness session idle"),
      st("ACTIVE", "normal", "0", "Harness session active"),
      st("DONE", "accept", "1", "Harness session done"),
    ],
    transitions: [
      tr("IDLE", "ACTIVE", "start"),
      tr("IDLE", "ACTIVE", "prompt"),
      tr("ACTIVE", "ACTIVE", "prompt"),
      tr("ACTIVE", "ACTIVE", "tool"),
      tr("ACTIVE", "ACTIVE", "subagent"),
      tr("ACTIVE", "ACTIVE", "phase"),
      tr("ACTIVE", "IDLE", "idle"),
      tr("IDLE", "IDLE", "idle"),
      tr("ACTIVE", "DONE", "complete"),
      tr("IDLE", "DONE", "complete"),
    ],
  };
}

function omaTemplate() {
  return {
    machineKind: "moore" as const,
    initialState: "IDLE",
    states: [
      st("IDLE", "initial", "0", "Waiting for OMA session"),
      st("ACTIVE", "normal", "0", "OMA workflow active"),
      st("VERIFIED", "normal", "1", "OMA gate passed"),
      st("BLOCKED", "error", "0", "OMA gate failed or blocker raised"),
      st("DONE", "accept", "1", "OMA session ended"),
    ],
    transitions: [
      tr("IDLE", "ACTIVE", "session_created"),
      tr("IDLE", "ACTIVE", "workflow_phase"),
      tr("ACTIVE", "ACTIVE", "workflow_phase"),
      tr("VERIFIED", "ACTIVE", "workflow_phase"),
      tr("BLOCKED", "ACTIVE", "workflow_phase"),
      tr("ACTIVE", "ACTIVE", "decision_made"),
      tr("ACTIVE", "ACTIVE", "decision_missing"),
      tr("ACTIVE", "VERIFIED", "gate_passed"),
      tr("VERIFIED", "VERIFIED", "gate_passed"),
      tr("ACTIVE", "BLOCKED", "gate_failed"),
      tr("VERIFIED", "BLOCKED", "gate_failed"),
      tr("ACTIVE", "BLOCKED", "blocker_raised"),
      tr("VERIFIED", "BLOCKED", "blocker_raised"),
      tr("IDLE", "DONE", "session_ended"),
      tr("ACTIVE", "DONE", "session_ended"),
      tr("VERIFIED", "DONE", "session_ended"),
      tr("BLOCKED", "DONE", "session_ended"),
    ],
  };
}

const CLAUDE_MAPPINGS: HarnessDebugEventMapping[] = [
  { hookEvent: "SessionStart", canonicalEvent: "start" },
  { hookEvent: "UserPromptSubmit", canonicalEvent: "prompt", aliases: ["prompt"] },
  { hookEvent: "PreToolUse", canonicalEvent: null, gate: true },
  { hookEvent: "PostToolUse", canonicalEvent: "tool", aliases: ["tool"] },
  { hookEvent: "SubagentStart", canonicalEvent: "subagent" },
  { hookEvent: "SubagentStop", canonicalEvent: "subagent" },
  { hookEvent: "Stop", canonicalEvent: "idle" },
  { hookEvent: "SessionEnd", canonicalEvent: "complete", aliases: ["complete"] },
];

const CODEX_MAPPINGS: HarnessDebugEventMapping[] = [
  { hookEvent: "SessionStart", canonicalEvent: "start", aliases: ["start"] },
  { hookEvent: "UserPromptSubmit", canonicalEvent: "prompt", aliases: ["prompt"] },
  { hookEvent: "PreToolUse", canonicalEvent: null, gate: true },
  { hookEvent: "PostToolUse", canonicalEvent: "tool", aliases: ["tool"] },
  { hookEvent: "SubagentStart", canonicalEvent: "subagent" },
  { hookEvent: "SubagentStop", canonicalEvent: "subagent" },
  { hookEvent: "Stop", canonicalEvent: "idle", aliases: ["idle"] },
  { hookEvent: "complete", canonicalEvent: "complete" },
  { hookEvent: "PreCompact", canonicalEvent: null },
  { hookEvent: "PostCompact", canonicalEvent: null },
];

const ANTIGRAVITY_MAPPINGS: HarnessDebugEventMapping[] = [
  { hookEvent: "PreInvocation", canonicalEvent: "prompt", aliases: ["prompt"] },
  { hookEvent: "UserPromptSubmit", canonicalEvent: "prompt" },
  { hookEvent: "PreToolUse", canonicalEvent: null, gate: true },
  { hookEvent: "PostToolUse", canonicalEvent: "tool", aliases: ["tool"] },
  { hookEvent: "Stop", canonicalEvent: "idle", aliases: ["idle"] },
  { hookEvent: "complete", canonicalEvent: "complete" },
];

const OPENCODE_MAPPINGS: HarnessDebugEventMapping[] = [
  { hookEvent: "session.start", canonicalEvent: "start", aliases: ["start", "SessionStart"] },
  { hookEvent: "prompt", canonicalEvent: "prompt", aliases: ["UserPromptSubmit"] },
  { hookEvent: "tool", canonicalEvent: "tool", aliases: ["tool.execute.after", "PostToolUse"] },
  { hookEvent: "idle", canonicalEvent: "idle", aliases: ["session.idle", "Stop"] },
  { hookEvent: "complete", canonicalEvent: "complete", aliases: ["session.complete", "SessionEnd"] },
  { hookEvent: "PreToolUse", canonicalEvent: null, gate: true },
  { hookEvent: "tool.execute.before", canonicalEvent: null, gate: true },
  { hookEvent: "permission.ask", canonicalEvent: null, gate: true },
];

const OMC_MAPPINGS: HarnessDebugEventMapping[] = [
  { hookEvent: "SessionStart", canonicalEvent: "start", aliases: ["start"] },
  { hookEvent: "UserPromptSubmit", canonicalEvent: "prompt", aliases: ["prompt"] },
  { hookEvent: "PreToolUse", canonicalEvent: null, gate: true },
  { hookEvent: "PostToolUse", canonicalEvent: "tool", aliases: ["tool"] },
  { hookEvent: "workflow.phase", canonicalEvent: "phase", aliases: ["phase"] },
  { hookEvent: "Stop", canonicalEvent: "idle", aliases: ["idle"] },
  { hookEvent: "complete", canonicalEvent: "complete" },
];

const OMX_MAPPINGS: HarnessDebugEventMapping[] = [
  { hookEvent: "SessionStart", canonicalEvent: "start", aliases: ["start"] },
  { hookEvent: "UserPromptSubmit", canonicalEvent: "prompt", aliases: ["prompt"] },
  { hookEvent: "PreToolUse", canonicalEvent: null, gate: true },
  { hookEvent: "PostToolUse", canonicalEvent: "tool", aliases: ["tool"] },
  { hookEvent: "SubagentStart", canonicalEvent: "subagent" },
  { hookEvent: "SubagentStop", canonicalEvent: "subagent" },
  { hookEvent: "workflow.phase", canonicalEvent: "phase", aliases: ["phase"] },
  { hookEvent: "Stop", canonicalEvent: "idle", aliases: ["idle"] },
  { hookEvent: "complete", canonicalEvent: "complete" },
];

const OMA_MAPPINGS: HarnessDebugEventMapping[] = [
  { hookEvent: "session.created", canonicalEvent: "session_created" },
  { hookEvent: "workflow.phase", canonicalEvent: "workflow_phase" },
  { hookEvent: "gate.passed", canonicalEvent: "gate_passed" },
  { hookEvent: "gate.failed", canonicalEvent: "gate_failed" },
  { hookEvent: "blocker.raised", canonicalEvent: "blocker_raised" },
  { hookEvent: "decision.made", canonicalEvent: "decision_made" },
  { hookEvent: "decision.missing", canonicalEvent: "decision_missing" },
  { hookEvent: "session.ended", canonicalEvent: "session_ended" },
  { hookEvent: "gate.requested", canonicalEvent: null, gate: true, aliases: ["gate"] },
];

interface AdapterSpec {
  harnessId: string;
  family: HarnessDebugFamily;
  title: string;
  kind: HarnessDebugKind;
  automatic: boolean;
  mappings: HarnessDebugEventMapping[];
  template: "lifecycle" | "oma";
  gateEvents: string[];
  settingsFile: string | null;
  installKind: "claude" | "codex" | "antigravity" | "opencode" | "oma" | "omc" | "omx";
  portTarget: TargetHarness | null;
  portNote: string;
  extraSteps: string[];
}

const SPECS: AdapterSpec[] = [
  ...(["opencode-tui", "opencode-gui", "opencode-server"] as const).map((harnessId) => ({
    harnessId,
    family: "opencode" as const,
    title: harnessId === "opencode-gui" ? "OpenCode (GUI)" : harnessId === "opencode-tui" ? "OpenCode (TUI)" : "OpenCode Server",
    kind: (harnessId === "opencode-tui" ? "tui" : harnessId === "opencode-gui" ? "gui" : "engine") as HarnessDebugKind,
    automatic: true,
    mappings: OPENCODE_MAPPINGS,
    template: "lifecycle" as const,
    gateEvents: ["PreToolUse", "tool.execute.before", "permission.ask"],
    settingsFile: null,
    installKind: "opencode" as const,
    portTarget: "opencode" as TargetHarness,
    portNote: "OpenCode plugin hooks: permission.ask / tool.execute.before; port.translate target opencode.",
    extraSteps: [
      "Installed by scripts/deploy-windows.ps1: OpenCode plugin ~/.config/opencode/plugins/moore-automaton + sidecar :4139.",
      "OpenCode sessions are modeled automatically as harness-session:opencode-tui:<sessionID>; no hook config needed.",
      "For manual forwarding use the bridge command with --harness opencode-tui (or drive POST :4139/api/opencode/drive).",
    ],
  })),
  ...(["claude-code-tui", "claude-gui"] as const).map((harnessId) => ({
    harnessId,
    family: "claude" as const,
    title: harnessId === "claude-code-tui" ? "Claude Code (TUI)" : "Claude (GUI)",
    kind: (harnessId === "claude-code-tui" ? "tui" : "gui") as HarnessDebugKind,
    automatic: false,
    mappings: CLAUDE_MAPPINGS,
    template: "lifecycle" as const,
    gateEvents: ["PreToolUse"],
    settingsFile: ".claude/settings.json",
    installKind: "claude" as const,
    portTarget: null,
    portNote: "Claude Code uses stream-json control_request(can_use_tool) and stream-json step debugger rules.",
    extraSteps: [
      "Merge the hooks snippet into .claude/settings.json (project) or ~/.claude/settings.json (user); restart Claude Code.",
      "PreToolUse uses --blocking so the tool call pauses for approve/deny/mutate via /api/step/queue + /api/step/resume.",
    ],
  })),
  ...(["oh-my-openagent", "oh-my-openagent-desktop"] as const).map((harnessId) => ({
    harnessId,
    family: "oma" as const,
    title: harnessId === "oh-my-openagent" ? "Oh My OpenAgent" : "Oh My OpenAgent Desktop",
    kind: (harnessId === "oh-my-openagent" ? "engine" : "desktop") as HarnessDebugKind,
    automatic: false,
    mappings: OMA_MAPPINGS,
    template: "oma" as const,
    gateEvents: ["gate.requested"],
    settingsFile: null,
    installKind: "oma" as const,
    portTarget: null,
    portNote: "OMA semantic event kinds map directly to automaton transitions; gate.passed/gate.failed are events.",
    extraSteps:
      harnessId === "oh-my-openagent-desktop"
        ? [
            "Open the Moore Automata side panel in OpenCode Desktop (Moore Automata plugin installed by deploy).",
            "Forward OMA semantic events (session.created, workflow.phase, gate.passed, gate.failed, blocker.raised, decision.*, session.ended) to POST /api/harnesses/debug/event or via the bridge command.",
          ]
        : [
            "Call the bridge command from OMA hook/scripts with the event envelope {kind, sid, payload}; the bridge maps kind -> event and sid -> sessionId.",
            "Or POST /api/harnesses/debug/event {harnessId, sessionId, event: 'workflow.phase'|'gate.passed'|..., payload} directly.",
          ],
  })),
  ...(["codex-tui", "codex-gui"] as const).map((harnessId) => ({
    harnessId,
    family: "codex" as const,
    title: harnessId === "codex-tui" ? "Codex (TUI)" : "Codex (GUI)",
    kind: (harnessId === "codex-tui" ? "tui" : "gui") as HarnessDebugKind,
    automatic: false,
    mappings: CODEX_MAPPINGS,
    template: "lifecycle" as const,
    gateEvents: ["PreToolUse"],
    settingsFile: ".codex/hooks.json",
    installKind: "codex" as const,
    portTarget: "codex-cli" as TargetHarness,
    portNote: "port.translate target codex-cli returns app-server JSON-RPC approval methods (item/commandExecution/requestApproval, item/fileChange/requestApproval).",
    extraSteps: [
      "Write the hooks snippet to .codex/hooks.json (or plugin-scoped hooks.json) and enable [features] hooks = true in .codex/config.toml.",
      "PreToolUse uses --blocking for approve/deny/mutate; port.translate gives the app-server JSON-RPC decision shape.",
    ],
  })),
  ...(["antigravity-gui", "antigravity-tui"] as const).map((harnessId) => ({
    harnessId,
    family: "antigravity" as const,
    title: harnessId === "antigravity-gui" ? "Antigravity (GUI)" : "Antigravity (TUI)",
    kind: (harnessId === "antigravity-gui" ? "gui" : "tui") as HarnessDebugKind,
    automatic: false,
    mappings: ANTIGRAVITY_MAPPINGS,
    template: "lifecycle" as const,
    gateEvents: ["PreToolUse"],
    settingsFile: "~/.agents/hooks.json",
    installKind: "antigravity" as const,
    portTarget: "antigravity" as TargetHarness,
    portNote: "port.translate target antigravity returns the MCP app resource shape (ui://cdp-visual-debugger/app.html).",
    extraSteps: [
      "Write the hooks snippet to ~/.agents/hooks.json (Antigravity hook variants also support project .agents/hooks.json).",
      "Tool matchers use Antigravity names such as run_command, write_file, edit_file, replace_file_content.",
    ],
  })),
  {
    harnessId: "oh-my-claudecode",
    family: "omc",
    title: "Oh My Open Claude (OMC)",
    kind: "engine",
    automatic: false,
    mappings: OMC_MAPPINGS,
    template: "lifecycle",
    gateEvents: ["PreToolUse"],
    settingsFile: ".claude/settings.json",
    installKind: "omc",
    portTarget: null,
    portNote: "OMC runs on Claude Code hooks; use the Claude-style hook snippet with --harness oh-my-claudecode plus OMC presets/combos.",
    extraSteps: [
      "Merge the hooks snippet into .claude/settings.json alongside OMC hooks; OMC workflow.phase events map to the phase self-loop.",
      "Load OMC presets/combos from the OMC Parity tab or /api/omc/load-preset, /api/omc/combos/run.",
    ],
  },
  {
    harnessId: "oh-my-codex",
    family: "omx",
    title: "Oh My Codex (OMX)",
    kind: "engine",
    automatic: false,
    mappings: OMX_MAPPINGS,
    template: "lifecycle",
    gateEvents: ["PreToolUse"],
    settingsFile: ".codex/hooks.json",
    installKind: "omx",
    portTarget: "codex-cli",
    portNote: "OMX state model (mode files, current_phase, lifecycle outcomes) maps to events; port.translate target codex-cli for gates.",
    extraSteps: [
      "Write the Codex-style hooks snippet to .codex/hooks.json with --harness oh-my-codex and enable [features] hooks = true.",
      "Link OMX mode state files/team mailbox events from OMX hooks or scripts to the bridge command.",
    ],
  },
];

export function resolveDebuggerRepoRoot(candidate?: string): string {
  const defaultRoot = path.resolve(import.meta.dir, "..", "..", "..", "..");
  if (!candidate) return defaultRoot;
  const resolved = path.resolve(candidate);
  const rel = path.join("packages", "debugger", "debugger-service", "hooks", "harness-debug-bridge.mjs");
  if (existsSync(path.join(resolved, rel))) return resolved;
  if (existsSync(path.join(resolved, "debugger-service", "hooks", "harness-debug-bridge.mjs"))) {
    return path.resolve(resolved, "..", "..");
  }
  if (existsSync(path.join(resolved, "hooks", "harness-debug-bridge.mjs"))) {
    return path.resolve(resolved, "..", "..", "..");
  }
  const posix = resolved.replace(/\\/g, "/").replace(/\/+$/, "");
  if (posix.endsWith("/packages/debugger/debugger-service")) {
    return path.resolve(resolved, "..", "..", "..");
  }
  if (posix.endsWith("/packages/debugger")) {
    return path.resolve(resolved, "..", "..");
  }
  return resolved;
}

function bridgeScriptPath(repoRoot: string): string {
  return path.join(resolveDebuggerRepoRoot(repoRoot), "packages", "debugger", "debugger-service", "hooks", "harness-debug-bridge.mjs").replace(/\\/g, "/");
}

function bridgeCommand(repoRoot: string, harnessId: string, blocking = false): string {
  const script = bridgeScriptPath(repoRoot);
  const tail = blocking ? " --blocking --timeout 25000" : "";
  return `bun "${script}" --harness ${harnessId}${tail}`;
}

function claudeStyleSnippet(repoRoot: string, harnessId: string, events: string[], pretoolMatcher?: string): string {
  const plain = bridgeCommand(repoRoot, harnessId, false);
  const blocking = bridgeCommand(repoRoot, harnessId, true);
  const hooks: Record<string, unknown[]> = {};
  for (const event of events) {
    const isGate = event === "PreToolUse";
    const group: Record<string, unknown> = {
      hooks: [{ type: "command", command: isGate ? blocking : plain }],
    };
    if (isGate && pretoolMatcher) group.matcher = pretoolMatcher;
    hooks[event] = [group];
  }
  return JSON.stringify({ hooks }, null, 2);
}

function buildInstall(spec: AdapterSpec, repoRoot: string): HarnessDebugAdapter["install"] {
  const steps = [...spec.extraSteps];
  let snippet: string | null = null;
  switch (spec.installKind) {
    case "claude":
    case "omc":
      snippet = claudeStyleSnippet(repoRoot, spec.harnessId, [
        "SessionStart",
        "UserPromptSubmit",
        "PreToolUse",
        "PostToolUse",
        "SubagentStart",
        "SubagentStop",
        "Stop",
      ], "Bash|Edit|Write|Task");
      break;
    case "codex":
    case "omx":
      snippet = claudeStyleSnippet(repoRoot, spec.harnessId, [
        "SessionStart",
        "UserPromptSubmit",
        "PreToolUse",
        "PostToolUse",
        "SubagentStart",
        "SubagentStop",
        "Stop",
      ]);
      break;
    case "antigravity":
      snippet = claudeStyleSnippet(
        repoRoot,
        spec.harnessId,
        ["PreInvocation", "PreToolUse", "PostToolUse", "Stop"],
        "run_command|write_file|edit_file|write_to_file|replace_file_content|notebook_edit",
      );
      break;
    case "opencode":
      snippet = null;
      break;
    case "oma":
      snippet = null;
      break;
  }
  return { settingsFile: spec.settingsFile, snippet, steps };
}

function buildAdapter(spec: AdapterSpec, repoRoot: string): HarnessDebugAdapter {
  const template = spec.template === "oma" ? omaTemplate() : lifecycleTemplate();
  return {
    harnessId: spec.harnessId,
    family: spec.family,
    title: spec.title,
    kind: spec.kind,
    automatic: spec.automatic,
    eventMappings: spec.mappings,
    gating: {
      supported: spec.gateEvents.length > 0,
      events: spec.gateEvents,
      protocol: "harness-debug-event+step-queue",
      failClosed: true,
      defaultTimeoutMs: 25000,
      notes:
        spec.gateEvents.length > 0
          ? "Gate events pause the call via step.pauseAndWait when blocking:true; approve continues, deny/timeout stops (fail-closed), mutate returns updatedInput."
          : "No pre-tool gate event for this harness; events advance the automaton only.",
    },
    install: buildInstall(spec, repoRoot),
    breakpointPort: { target: spec.portTarget, note: spec.portNote },
    capabilities: {
      steps: true,
      gates: spec.gateEvents.length > 0,
      mutate: spec.gateEvents.length > 0,
      sessions: true,
      perSessionAutomaton: true,
    },
    template,
  };
}

export function listHarnessDebugAdapters(repoRoot: string): HarnessDebugAdapter[] {
  return SPECS.map((spec) => buildAdapter(spec, repoRoot));
}

export function getHarnessDebugAdapter(harnessId: string, repoRoot: string): HarnessDebugAdapter | null {
  const spec = SPECS.find((entry) => entry.harnessId === harnessId);
  return spec ? buildAdapter(spec, repoRoot) : null;
}

export function buildHarnessSessionDefinition(
  adapter: HarnessDebugAdapter,
  name: string,
): NormalizedStructuredDefinition {
  const template = adapter.template;
  return {
    name,
    machineKind: template.machineKind,
    initialState: template.initialState,
    states: template.states.map((state) => ({ ...state, breakpointTools: [...state.breakpointTools] })),
    transitions: template.transitions.map((transition) => ({ ...transition })),
  };
}

export function sessionAutomatonName(harnessId: string, sessionId: string): string {
  const raw = sessionId.trim();
  if (!raw) return `harness-session:${harnessId}:default`;
  const sanitized = raw.replace(/[^A-Za-z0-9_-]/g, "_");
  const base = sanitized.slice(0, 64) || "default";
  if (sanitized !== raw || raw.length > 64) {
    const hash = createHash("sha256").update(raw).digest("hex").slice(0, 8);
    return `harness-session:${harnessId}:${base}-${hash}`;
  }
  return `harness-session:${harnessId}:${base}`;
}
