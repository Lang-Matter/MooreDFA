import type { HarnessFamilyId } from "./core-objects.ts";
import { CORE_OBJECTS_BY_ID } from "./core-objects.ts";

export interface HarnessFeatureSet {
  roles: string[];
  gates: string[];
  conditions: string[];
  input: string[];
  output: string[];
  sessions: string[];
  agents: string[];
  subagents: string[];
  parentChild: string[];
  siblings: string[];
  messaging: string[];
  direction: string[];
}

export interface HarnessCapabilityProfile {
  family: HarnessFamilyId;
  label: string;
  harnessIds: string[];
  supported: boolean;
  summary: string;
  /** Core object ids available to this harness, with the harness's own terms. */
  objects: Record<string, string[]>;
  features: HarnessFeatureSet;
  sources: string[];
}

const OPENCODE_OBJECTS: Record<string, string[]> = {
  session: ["session", "parentID"],
  agent: ["agent (build/plan/custom)", "mode"],
  subagent: ["task tool subagent", "child session"],
  "parent-child-relation": ["parentID", "parent session"],
  "sibling-relation": ["sibling session"],
  role: ["agent name", "mode"],
  thread: ["session"],
  message: ["message", "message parts"],
  direction: ["parent", "child"],
  gate: ["permission (allow/deny/ask)", "tool.execute.before"],
  condition: ["permission pattern"],
  breakpoint: ["tool.execute.before pause"],
  state: ["session status", "agent mode"],
  "input-symbol": ["session events", "tool.execute.before", "tool.execute.after"],
  event: ["session.idle", "session.error", "message.updated"],
  hook: ["plugin hook", "tool.execute.before/after", "event"],
  tool: ["bash", "edit", "read", "task", "mcp"],
  skill: ["skill"],
  task: ["todo"],
  workspace: ["directory", "project"],
  input: ["prompt parts"],
  output: ["assistant message", "tool result"],
  "iteration-loop": ["retry loop"],
  "state-output": ["session status"],
  configuration: ["session snapshot"],
  run: ["message run"],
  mailbox: ["session inbox"],
};

const OPENCODE_FEATURES: HarnessFeatureSet = {
  roles: ["build", "plan", "custom agent"],
  gates: ["permission allow/deny/ask", "tool.execute.before/after hooks"],
  conditions: ["permission pattern", "plugin hook predicate"],
  input: ["prompt parts", "session events", "tool results"],
  output: ["assistant messages", "tool results", "session status"],
  sessions: ["session", "parentID child sessions", "session.idle/session.error events"],
  agents: ["agent (build/plan/custom)"],
  subagents: ["task tool subagent", "child session"],
  parentChild: ["parentID"],
  siblings: ["sibling sessions"],
  messaging: ["messages", "plugin hooks"],
  direction: ["parent", "child"],
};

const CLAUDE_OBJECTS: Record<string, string[]> = {
  session: ["session_id", "--resume", "transcript"],
  agent: ["main agent"],
  subagent: ["subagent", "Task tool"],
  "parent-child-relation": ["parent session -> subagent"],
  role: ["main agent", "subagent role"],
  thread: ["session transcript"],
  message: ["user message", "assistant message", "control_request"],
  gate: ["permission allow/deny/ask", "PreToolUse hook gate"],
  condition: ["permission rule", "hook matcher"],
  breakpoint: ["PreToolUse pause"],
  state: ["hook state"],
  "input-symbol": ["hook events", "stream-json input"],
  event: ["PreToolUse", "PostToolUse", "SubagentStart", "SubagentStop", "Stop", "SessionStart"],
  hook: ["PreToolUse", "PostToolUse", "SubagentStart", "SubagentStop", "Stop", "SessionStart"],
  tool: ["Bash", "Edit", "Write", "Read", "Task", "MCP tool"],
  skill: ["skill"],
  task: ["todo", "Task"],
  workspace: ["cwd", "project dir"],
  input: ["user prompt", "hook input JSON"],
  output: ["assistant message", "result"],
  "iteration-loop": ["retry loop"],
  "state-output": ["Stop reason", "result"],
  configuration: ["session state"],
  run: ["turn"],
};

const CLAUDE_FEATURES: HarnessFeatureSet = {
  roles: ["main agent", "subagent"],
  gates: ["permission allow/deny/ask", "PreToolUse/PostToolUse hooks", "canUseTool control_request"],
  conditions: ["permission rules", "hook matcher"],
  input: ["user prompt", "stream-json control_request", "hook input JSON"],
  output: ["assistant messages", "stream-json result", "hook decision JSON"],
  sessions: ["session_id", "--resume", "~/.claude projects transcripts"],
  agents: ["main agent"],
  subagents: ["subagent", "Task tool"],
  parentChild: ["parent session -> subagent"],
  siblings: ["parallel subagent tasks"],
  messaging: ["control_request/control_response", "hook JSON"],
  direction: ["parent", "child", "sibling"],
};

const OMC_OBJECTS: Record<string, string[]> = {
  session: ["session-scoped state", "state root"],
  agent: ["agent (architect/analyst/executor/qa/validator)"],
  subagent: ["subagent", "team teammate"],
  "parent-child-relation": ["orchestrator -> subagent"],
  "sibling-relation": ["team teammate"],
  role: ["architect", "analyst", "executor", "qa", "validator", "orchestrator"],
  thread: ["team thread"],
  message: ["team message", "mailbox message"],
  mailbox: ["team mailbox"],
  direction: ["upward", "downward", "lateral", "broadcast"],
  gate: ["validation verdict", "QA gate", "approval gate"],
  condition: ["gating rule", "verification criterion"],
  breakpoint: ["pause Bash", "pause Edit"],
  state: ["autopilot phase", "mode phase", "current_phase"],
  "input-symbol": ["hook event", "autopilot event"],
  event: ["phase transition events", "hook events"],
  transition: ["phase transition", "handoff"],
  hook: ["hook", "enforcement"],
  tool: ["Bash", "Edit", "Task", "Skill", "MCP"],
  skill: ["skill", "statechart skill"],
  task: ["task", "team task", "todo"],
  workspace: ["workspace root", "omc state root"],
  input: ["prompt", "command argument"],
  output: ["verdict", "report", "summary"],
  "state-output": ["verdict", "QAStatus", "ValidationVerdict"],
  "iteration-loop": ["ralph persistence loop", "loop back"],
  configuration: ["state file", "omc state json"],
  run: ["execution run", "ralph iteration"],
};

const OMC_FEATURES: HarnessFeatureSet = {
  roles: ["orchestrator", "architect", "analyst", "executor", "qa", "validator"],
  gates: ["validation verdict APPROVED/REJECTED/NEEDS_FIX", "QA gate", "permission gate"],
  conditions: ["verification criterion", "gating rule", "phase predicates"],
  input: ["prompt", "command arguments", "hook event payloads"],
  output: ["verdict", "report", "summary"],
  sessions: ["session-scoped state", "state root", "autopilot state"],
  agents: ["agent", "autopilot phases"],
  subagents: ["subagent", "team teammate"],
  parentChild: ["orchestrator -> subagent"],
  siblings: ["team teammates"],
  messaging: ["team mailbox", "team messages", "handoffs"],
  direction: ["upward", "downward", "lateral", "broadcast"],
};

const OMA_OBJECTS: Record<string, string[]> = {
  session: ["session.created", "session.ended", "session storage"],
  agent: ["agent"],
  subagent: ["subagent"],
  "parent-child-relation": ["parent", "child"],
  "sibling-relation": ["sibling"],
  role: ["orchestrator", "worker", "reviewer"],
  thread: ["thread"],
  message: ["prompt", "report"],
  direction: ["parent", "child", "sibling"],
  gate: ["gate.passed", "gate.failed", "gate"],
  condition: ["gate condition", "acceptance criterion"],
  breakpoint: ["hook breakpoint"],
  state: ["phase", "workflow.phase"],
  "input-symbol": ["event kind", "gate.passed", "gate.failed"],
  event: ["semantic event kinds", "workflow.phase", "gate.passed", "gate.failed", "blocker.raised"],
  transition: ["workflow transition", "handoff"],
  hook: ["hook", "event contract"],
  tool: ["Bash", "Edit", "Read", "Skill", "MCP"],
  skill: ["skill"],
  task: ["task"],
  workspace: ["workspace"],
  input: ["prompt", "event payload"],
  output: ["output contract", "report"],
  "state-output": ["verdict", "gate outcome", "lifecycle outcome"],
  "iteration-loop": ["workflow loop", "retry"],
  configuration: ["session state snapshot", "state index"],
  run: ["session run", "trace"],
  mailbox: ["session inbox"],
};

const OMA_FEATURES: HarnessFeatureSet = {
  roles: ["orchestrator", "worker", "reviewer"],
  gates: ["gate.passed/gate.failed", "hooks"],
  conditions: ["gate condition", "acceptance criterion"],
  input: ["prompt", "event payloads"],
  output: ["output contract", "report", "lifecycle outcome"],
  sessions: ["session.created", "session.ended", "session storage"],
  agents: ["agent"],
  subagents: ["subagent"],
  parentChild: ["parent", "child"],
  siblings: ["sibling"],
  messaging: ["thread messages", "handoffs"],
  direction: ["parent", "child", "sibling"],
};

const OMC_DESKTOP_OBJECTS: Record<string, string[]> = {
  session: ["thread"],
  agent: ["orchestrator agent"],
  subagent: ["subagent thread"],
  "parent-child-relation": ["parent thread", "child thread"],
  role: ["orchestrator", "subagent", "reviewer"],
  thread: ["thread"],
  message: ["thread message"],
  direction: ["parent", "child", "sibling"],
  gate: ["review gate"],
  state: ["phase label"],
  "input-symbol": ["panel action", "thread event"],
  hook: ["panel hook"],
  skill: ["skill"],
  task: ["work item"],
  input: ["panel input"],
  output: ["panel render", "status pill"],
  "state-output": ["status pill"],
  configuration: ["thread state"],
};

const OMC_DESKTOP_FEATURES: HarnessFeatureSet = {
  roles: ["orchestrator", "subagent", "reviewer"],
  gates: ["review gate", "attach confirmation"],
  conditions: ["review policy"],
  input: ["panel input", "thread messages"],
  output: ["panel render", "status"],
  sessions: ["threads"],
  agents: ["orchestrator agent"],
  subagents: ["subagent thread"],
  parentChild: ["parent thread", "child thread"],
  siblings: ["sibling threads"],
  messaging: ["thread messages"],
  direction: ["parent", "child", "sibling"],
};

const OMX_OBJECTS: Record<string, string[]> = {
  session: ["session-scoped mode state", "sessions/<session_id>"],
  agent: ["mode"],
  subagent: ["worker", "team member"],
  "parent-child-relation": ["orchestrator -> worker"],
  "sibling-relation": ["team member"],
  role: ["orchestrator", "worker", "reviewer"],
  thread: ["team thread"],
  message: ["team message"],
  mailbox: ["team mailbox"],
  direction: ["parent", "child", "sibling", "broadcast"],
  gate: ["approval policy", "review gate"],
  condition: ["transition rule", "allowlisted handoff"],
  state: ["mode phase", "current_phase"],
  "input-symbol": ["state transition event"],
  transition: ["workflow transition", "handoff"],
  hook: ["native hook"],
  skill: ["skill"],
  task: ["task"],
  workspace: ["cwd"],
  input: ["prompt"],
  output: ["report"],
  "state-output": ["lifecycle_outcome", "run_outcome"],
  "iteration-loop": ["ralph", "team DAG loop"],
  configuration: ["mode state json", "state snapshot"],
  run: ["run"],
};

const OMX_FEATURES: HarnessFeatureSet = {
  roles: ["orchestrator", "worker", "reviewer"],
  gates: ["approval policy", "review gate", "state transition rules"],
  conditions: ["transition policy", "handoff rules"],
  input: ["prompt", "state events"],
  output: ["report", "lifecycle outcome"],
  sessions: ["session-scoped mode state"],
  agents: ["mode"],
  subagents: ["worker", "team member"],
  parentChild: ["orchestrator -> worker"],
  siblings: ["team members"],
  messaging: ["team mailbox", "team messages"],
  direction: ["parent", "child", "sibling", "broadcast"],
};

const CODEX_OBJECTS: Record<string, string[]> = {
  session: ["thread", "rollout JSONL session"],
  agent: ["agent"],
  subagent: ["subagent"],
  "parent-child-relation": ["parent thread"],
  role: ["agent role"],
  thread: ["thread"],
  message: ["response item", "user message"],
  direction: ["team broadcast"],
  gate: ["approval_policy", "sandbox_mode"],
  condition: ["approval condition"],
  breakpoint: ["approval pause"],
  state: ["turn state", "mode"],
  "input-symbol": ["event", "notification"],
  event: ["event", "notification"],
  hook: ["native hook", "codex-native-hooks"],
  tool: ["command_execution", "MCP tool"],
  skill: ["skill"],
  task: ["task"],
  workspace: ["cwd"],
  input: ["user input item"],
  output: ["response item", "agent message"],
  "state-output": ["turn status"],
  "iteration-loop": ["ralph", "loop"],
  configuration: ["rollout state"],
  run: ["turn", "rollout"],
};

const CODEX_FEATURES: HarnessFeatureSet = {
  roles: ["agent"],
  gates: ["approval_policy (untrusted/on-request/never)", "sandbox_mode", "native hooks"],
  conditions: ["approval condition", "hook predicate"],
  input: ["user input items", "notifications"],
  output: ["response items", "agent messages"],
  sessions: ["thread", "rollout JSONL"],
  agents: ["agent"],
  subagents: ["subagent"],
  parentChild: ["parent thread"],
  siblings: ["parallel threads"],
  messaging: ["app-server JSON-RPC"],
  direction: ["parent", "child", "broadcast"],
};

const ANTIGRAVITY_OBJECTS: Record<string, string[]> = {
  session: ["conversation", "cascade"],
  agent: ["agent"],
  subagent: ["subagent"],
  "parent-child-relation": ["parent orchestrator", "child"],
  "sibling-relation": ["peer agent"],
  role: ["orchestrator", "subagent", "validator"],
  message: ["message"],
  gate: ["permission", "review gate"],
  state: ["workflow state"],
  "input-symbol": ["event", "hook event"],
  event: ["event", "hook event"],
  hook: ["hook"],
  tool: ["run_command", "MCP tool"],
  skill: ["skill"],
  task: ["task"],
  workspace: ["workspace"],
  input: ["user message"],
  output: ["response"],
  "state-output": ["status"],
};

const ANTIGRAVITY_FEATURES: HarnessFeatureSet = {
  roles: ["orchestrator", "subagent", "validator"],
  gates: ["permission", "review gate"],
  conditions: ["review policy"],
  input: ["user messages", "hook events"],
  output: ["responses", "status"],
  sessions: ["conversation", "cascade"],
  agents: ["agent"],
  subagents: ["subagent"],
  parentChild: ["parent orchestrator -> child"],
  siblings: ["peer agents"],
  messaging: ["orchestrator messages"],
  direction: ["parent", "child", "sibling"],
};

const UNSUPPORTED_FEATURES: HarnessFeatureSet = {
  roles: [],
  gates: [],
  conditions: [],
  input: [],
  output: [],
  sessions: [],
  agents: [],
  subagents: [],
  parentChild: [],
  siblings: [],
  messaging: [],
  direction: [],
};

export const HARNESS_CAPABILITY_PROFILES: HarnessCapabilityProfile[] = [
  {
    family: "claude",
    label: "Claude Code",
    harnessIds: ["claude-code-tui", "claude-gui"],
    supported: true,
    summary: "Sessions, subagents, Pre/PostToolUse + subagent/stop/session hooks, permission gates (allow/deny/ask).",
    objects: CLAUDE_OBJECTS,
    features: CLAUDE_FEATURES,
    sources: ["claude-code hooks/permissions/session docs", "Claude Code stream-json control protocol"],
  },
  {
    family: "omc",
    label: "Oh My Open Claude",
    harnessIds: ["oh-my-claudecode"],
    supported: true,
    summary: "Autopilot phase machine (expansion/planning/execution/ralplan/ralph/qa/validation/complete/failed), agents, team mailbox, verdict gates, statechart skill.",
    objects: OMC_OBJECTS,
    features: OMC_FEATURES,
    sources: [
      "omc-private-fork src/hooks/autopilot/types.ts",
      "omc-private-fork skills/statechart/SKILL.md",
      "omc-private-fork agents/ + skills/",
    ],
  },
  {
    family: "oma",
    label: "Oh My Open Agent",
    harnessIds: ["oh-my-openagent"],
    supported: true,
    summary: "Semantic event kinds (workflow.phase, gate.passed/failed, blocker.raised, decision.*, skill.evolution.*), session state reducers, hooks, subagents.",
    objects: OMA_OBJECTS,
    features: OMA_FEATURES,
    sources: [
      "oma-private-fork .agents/hooks/core/state-core.ts (SEMANTIC_EVENT_KINDS)",
      "oma-private-fork .agents/skills/",
    ],
  },
  {
    family: "omc-desktop",
    label: "Oh My Open Claude Desktop",
    harnessIds: ["oh-my-openagent-desktop"],
    supported: true,
    summary: "Desktop panel/thread surface: threads, orchestrator/subagent/reviewer roles, review gates, parent/child/sibling message direction.",
    objects: OMC_DESKTOP_OBJECTS,
    features: OMC_DESKTOP_FEATURES,
    sources: ["Rune desktop panel contract (packages/desktop-panel)", "panel Layout.OpenPanel / thread model"],
  },
  {
    family: "omx",
    label: "Oh My Codex",
    harnessIds: ["oh-my-codex"],
    supported: true,
    summary: "Per-mode state files, transition policy + reconciliation, terminal lifecycle outcomes, team mailbox, approval policies.",
    objects: OMX_OBJECTS,
    features: OMX_FEATURES,
    sources: ["omx-private-fork docs/STATE_MODEL.md", "omx-private-fork docs/contracts/team-delivery-state-contract.md"],
  },
  {
    family: "codex",
    label: "Codex",
    harnessIds: ["codex-tui", "codex-gui"],
    supported: true,
    summary: "Threads/rollout sessions, turns, response items, native hooks, approval policies and sandbox modes.",
    objects: CODEX_OBJECTS,
    features: CODEX_FEATURES,
    sources: ["Codex CLI/app-server docs", "codex-native-hooks docs"],
  },
  {
    family: "opencode",
    label: "OpenCode",
    harnessIds: ["opencode-tui", "opencode-gui", "opencode-server"],
    supported: true,
    summary: "Sessions with parentID, agents/modes, task subagents, messages, plugin hooks (tool.execute.before/after, events), permissions, skills.",
    objects: OPENCODE_OBJECTS,
    features: OPENCODE_FEATURES,
    sources: ["OpenCode plugin/event API", "harness-discovery catalog"],
  },
  {
    family: "antigravity",
    label: "Antigravity",
    harnessIds: ["antigravity-gui", "antigravity-tui"],
    supported: true,
    summary: "Conversations/cascades, agents and subagents, hooks, permissions, skills and MCP tools.",
    objects: ANTIGRAVITY_OBJECTS,
    features: ANTIGRAVITY_FEATURES,
    sources: ["Antigravity CLI/IDE docs", "harness-discovery catalog"],
  },
];

const UNSUPPORTED_HARNESS_IDS = [
  "cursor",
  "gemini-cli",
  "aider",
  "goose",
  "cline",
  "windsurf",
  "copilot-cli",
  "qwen-code",
  "openhands",
  "crush",
  "amp",
  "devin",
  "continue-cli",
  "kilo",
  "roo",
];

const HARNESS_ID_TO_FAMILY: Record<string, HarnessFamilyId> = Object.fromEntries(
  HARNESS_CAPABILITY_PROFILES.flatMap((profile) => profile.harnessIds.map((id) => [id, profile.family])),
) as Record<string, HarnessFamilyId>;

export function familyForHarnessId(harnessId: string): HarnessFamilyId | null {
  return HARNESS_ID_TO_FAMILY[harnessId] ?? null;
}

export function capabilityProfileForHarnessId(harnessId: string): HarnessCapabilityProfile | null {
  const family = familyForHarnessId(harnessId);
  if (!family) return null;
  return HARNESS_CAPABILITY_PROFILES.find((profile) => profile.family === family) ?? null;
}

export function availableCoreObjectIds(profile: HarnessCapabilityProfile | null): string[] {
  if (!profile) return [];
  return Object.keys(profile.objects).filter((id) => Boolean(CORE_OBJECTS_BY_ID[id]));
}

export function unsupportedCapabilitySummary(harnessId: string): {
  family: null;
  supported: false;
  coreObjects: string[];
  features: HarnessFeatureSet;
  reason: string;
} {
  return {
    family: null,
    supported: false,
    coreObjects: [],
    features: { ...UNSUPPORTED_FEATURES },
    reason: `No Moore Automata adapter for ${harnessId}; capability mapping is unavailable.`,
  };
}

export function capabilitySummaryForHarnessId(harnessId: string, supported: boolean) {
  const profile = capabilityProfileForHarnessId(harnessId);
  if (!supported || !profile) {
    return { ...unsupportedCapabilitySummary(harnessId), supported: false };
  }
  return {
    family: profile.family,
    supported: true,
    label: profile.label,
    coreObjects: availableCoreObjectIds(profile),
    features: profile.features,
    summary: profile.summary,
  };
}

export function listHarnessCapabilities(): HarnessCapabilityProfile[] {
  return HARNESS_CAPABILITY_PROFILES;
}

export function unsupportedHarnessIds(): string[] {
  return [...UNSUPPORTED_HARNESS_IDS];
}
