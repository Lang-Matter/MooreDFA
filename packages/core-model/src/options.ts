import {
  COMPUTATIONAL_MODELS,
  CORE_OBJECTS,
  CORE_OBJECTS_BY_ID,
  HARNESS_FAMILY_LABELS,
  HARNESS_KIND_DESCRIPTORS,
  compactShortLabel,
  enumeratedCatalogValues,
  harnessKindForFamily,
  type HarnessKind,
  type ModelId,
} from "./core-objects.ts";
import {
  HARNESS_CAPABILITY_PROFILES,
  capabilitySummaryForHarnessId,
  familyForHarnessId,
} from "./harness-capabilities.ts";

export interface OptionChoice {
  value: string;
  label: string;
  group?: string;
  source?: string;
}

export type QualDirection = "higher" | "lower";

export type WorkflowQualId = "objective-quality" | "time-to-delivery" | "cost";

export interface QualDefinition {
  id: WorkflowQualId;
  label: string;
  direction: QualDirection;
  description: string;
  shortLabel?: string;
  metricUnit?: string;
  defaultBudgetCap?: number;
}

export const DEFAULT_QUAL_ID: WorkflowQualId = "objective-quality";

export const QUAL_CATALOG: readonly QualDefinition[] = Object.freeze(
  (
    [
      {
        id: "objective-quality",
        label: "Objective quality",
        direction: "higher",
        description: "Maximize how well the delivered outcome meets the objective, acceptance criteria, and review gates.",
        shortLabel: "Quality",
        metricUnit: "score",
        defaultBudgetCap: 100,
      },
      {
        id: "time-to-delivery",
        label: "Time to delivery",
        direction: "lower",
        description: "Minimize elapsed time from request to verified delivery.",
        shortLabel: "Time",
        metricUnit: "ms",
        defaultBudgetCap: 300000,
      },
      {
        id: "cost",
        label: "Cost",
        direction: "lower",
        description: "Minimize token, compute, and monetary spend for the work.",
        shortLabel: "Cost",
        metricUnit: "usd",
        defaultBudgetCap: 2,
      },
    ] satisfies QualDefinition[]
  ).map((qual) => Object.freeze(qual)),
);

export const WORKFLOW_QUAL_CATALOG = QUAL_CATALOG;
export const WORKFLOW_QUAL_IDS: readonly WorkflowQualId[] = Object.freeze(
  QUAL_CATALOG.map((qual) => qual.id),
);

export interface QualTargets {
  activeQualId: WorkflowQualId;
  maxCostUsd?: number;
  maxDurationMs?: number;
  minQualityScore?: number;
}

export interface QualTargetsValidationResult {
  ok: boolean;
  errors: string[];
  targets?: QualTargets;
}

function isWorkflowQualId(value: unknown): value is WorkflowQualId {
  return typeof value === "string" && (WORKFLOW_QUAL_IDS as readonly string[]).includes(value);
}

function optionalFiniteNumber(
  value: unknown,
  field: string,
  errors: string[],
  bounds: { min?: number; max?: number } = {},
): number | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "number" || !Number.isFinite(value)) {
    errors.push(`${field} must be a finite number`);
    return undefined;
  }
  if (bounds.min !== undefined && value < bounds.min) {
    errors.push(`${field} must be >= ${bounds.min}`);
    return undefined;
  }
  if (bounds.max !== undefined && value > bounds.max) {
    errors.push(`${field} must be <= ${bounds.max}`);
    return undefined;
  }
  return value;
}

export function validateQualTargets(input: unknown): QualTargetsValidationResult {
  const errors: string[] = [];
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    return { ok: false, errors: ["qual targets must be an object"] };
  }
  const raw = input as Record<string, unknown>;
  const activeQualId = raw.activeQualId;
  if (!isWorkflowQualId(activeQualId)) {
    errors.push(
      `activeQualId must be one of: ${WORKFLOW_QUAL_IDS.join(", ")}`,
    );
  }
  const maxCostUsd = optionalFiniteNumber(raw.maxCostUsd, "maxCostUsd", errors, { min: 0 });
  const maxDurationMs = optionalFiniteNumber(raw.maxDurationMs, "maxDurationMs", errors, { min: 0 });
  const minQualityScore = optionalFiniteNumber(raw.minQualityScore, "minQualityScore", errors, { min: 0, max: 100 });
  if (errors.length > 0 || !isWorkflowQualId(activeQualId)) {
    return { ok: false, errors };
  }
  const targets: QualTargets = { activeQualId };
  if (maxCostUsd !== undefined) targets.maxCostUsd = maxCostUsd;
  if (maxDurationMs !== undefined) targets.maxDurationMs = maxDurationMs;
  if (minQualityScore !== undefined) targets.minQualityScore = minQualityScore;
  return { ok: true, errors, targets };
}

export interface DetectedHarnessInput {
  id: string;
  name?: string;
  supported?: boolean;
}

export interface HarnessOption {
  id: string;
  name: string;
  supported: boolean;
  detected: boolean;
  family: string | null;
  coreObjects: string[];
  summary: string;
  shortLabel: string;
  badgeCode: string;
  harnessKind?: HarnessKind;
}

export interface MooreOptions {
  generatedAt: string;
  machineKinds: OptionChoice[];
  stateKinds: OptionChoice[];
  events: OptionChoice[];
  guards: OptionChoice[];
  outputs: OptionChoice[];
  transitionActions: OptionChoice[];
  breakpointTools: OptionChoice[];
  roles: OptionChoice[];
  directions: OptionChoice[];
  messageKinds: OptionChoice[];
  stateNameCandidates: OptionChoice[];
  automatonNameCandidates: OptionChoice[];
  breakpointToolPatterns: OptionChoice[];
  breakpointReasons: OptionChoice[];
  hookEvents: OptionChoice[];
  hookCommands: OptionChoice[];
  hookPayloads: OptionChoice[];
  quals: OptionChoice[];
  harnesses: HarnessOption[];
  coreObjectIds: string[];
  catalogValues: Record<string, string[]>;
}

export interface BuildMooreOptionsInput {
  automatonNames?: string[];
  presetNames?: string[];
  stateNames?: string[];
  stateKinds?: string[];
  events?: string[];
  guards?: string[];
  outputs?: string[];
  detectedHarnesses?: DetectedHarnessInput[];
}

export interface StructuredStateInput {
  id: string;
  kind?: string;
  output?: string;
  breakpointTools?: string[];
  label?: string;
  description?: string;
}

export interface StructuredTransitionInput {
  from: string;
  to: string;
  event: string;
  guard?: string;
  action?: string;
  breakpoint?: boolean;
}

export interface StructuredDefinitionInput {
  name?: string;
  machineKind?: string;
  initialState?: string;
  states: StructuredStateInput[];
  transitions: StructuredTransitionInput[];
}

export interface NormalizedStructuredState {
  id: string;
  label: string;
  kind: string;
  output: string;
  description: string;
  breakpointTools: string[];
}

export interface NormalizedStructuredTransition {
  from: string;
  to: string;
  event: string;
  guard?: string;
  action?: string;
  breakpoint: boolean;
}

export interface SmDocumentMetadata {
  description?: string;
  events?: string[];
  images?: string[];
  extensions?: Record<string, Record<string, unknown>>;
  stateHasLabel?: string[];
  stateDescriptions?: Record<string, string>;
  transitionMeta?: Record<string, { label?: string; description?: string; action?: string }>;
}

export interface NormalizedStructuredDefinition {
  name: string;
  machineKind: ModelId;
  initialState: string;
  states: NormalizedStructuredState[];
  transitions: NormalizedStructuredTransition[];
  smMetadata?: SmDocumentMetadata;
}

export interface StructuredValidationResult {
  ok: boolean;
  errors: string[];
  definition?: NormalizedStructuredDefinition;
}

export const STATE_KIND_CATALOG: OptionChoice[] = [
  { value: "initial", label: "Initial State", group: "state kind" },
  { value: "normal", label: "Normal State", group: "state kind" },
  { value: "gate", label: "Gate (Pause) State", group: "state kind" },
  { value: "accept", label: "Accepting State", group: "state kind" },
  { value: "error", label: "Error State", group: "state kind" },
];

export const EVENT_CATALOG: string[] = [
  "0",
  "1",
  "start",
  "advance",
  "next",
  "prompt",
  "resume",
  "pause",
  "stop",
  "complete",
  "fail",
  "retry",
  "timeout",
  "error",
  "approved",
  "rejected",
  "needs_fix",
  "gate_passed",
  "gate_failed",
  "blocker_raised",
  "decision_made",
  "workflow_phase",
  "session_created",
  "session_ended",
  "charter_ready",
  "wip1_claimed",
  "slice_complete",
  "probe_green",
  "principal_pass",
  "tests_pass",
  "tests_fail",
  "tests_ok",
  "build_ok",
  "lint_ok",
  "plan_approved",
  "tool_execute_before",
  "tool_execute_after",
  "session_idle",
  "message_updated",
  "subagent_start",
  "subagent_stop",
  "pre_tool_use",
  "post_tool_use",
];

export const GUARD_CATALOG: string[] = [
  "tests_ok",
  "build_ok",
  "lint_ok",
  "qa_passed",
  "principal_pass",
  "user_approved",
  "plan_approved",
  "permission_granted",
  "tool_allowed",
  "no_error",
  "has_error",
  "within_budget",
  "retry_limit_reached",
  "role_is_orchestrator",
  "role_is_subagent",
  "direction_parent",
  "direction_child",
  "direction_sibling",
  "verdict_approved",
  "blocker_raised",
  "decision_made",
  "gate_passed",
  "gate_failed",
];

export const BASE_OUTPUT_CATALOG: string[] = [
  "0",
  "1",
  "true",
  "false",
  "idle",
  "active",
  "done",
  "complete",
  "failed",
  "blocked",
  "paused",
  "approved",
  "rejected",
  "needs_fix",
  "passing",
  "failing",
  "pending",
  "allow",
  "deny",
  "pause",
];

export const TRANSITION_ACTION_CATALOG: string[] = ["allow", "pause", "deny", "mutate", "block", "warn"];

export const BREAKPOINT_REASON_CATALOG: string[] = [
  "Live step inspection gate",
  "Permission approval gate",
  "Verification gate",
  "Steering review gate",
];

export const HOOK_EVENT_CATALOG: string[] = [
  "Stop",
  "PreToolUse",
  "PostToolUse",
  "SubagentStart",
  "SubagentStop",
  "SessionStart",
  "Notification",
];

export const HOOK_COMMAND_CATALOG: string[] = [
  "bun packages/debugger/debugger-service/hooks/claude-reverse-hook.mjs",
  "bun plugins/omc-automaton-ide/hooks/ralph-stop-gate.mjs",
];

export const HOOK_PAYLOAD_CATALOG: string[] = [
  JSON.stringify({ hook_event_name: "Stop", session_id: "dbg-live" }),
  JSON.stringify({
    hook_event_name: "PreToolUse",
    session_id: "dbg-live",
    tool_name: "Bash",
    tool_input: { command: "git status" },
  }),
  JSON.stringify({
    hook_event_name: "PostToolUse",
    session_id: "dbg-live",
    tool_name: "Edit",
    tool_input: { file_path: "src/app.ts" },
  }),
  JSON.stringify({ hook_event_name: "SubagentStop", session_id: "dbg-live" }),
];

export const BREAKPOINT_TOOL_CATALOG: string[] = [
  "Bash",
  "Edit",
  "Write",
  "Read",
  "MultiEdit",
  "Glob",
  "Grep",
  "Task",
  "WebFetch",
  "WebSearch",
  "Skill",
  "MCP",
];

export const STATE_NAME_CATALOG: OptionChoice[] = [
  ...Array.from({ length: 12 }, (_, i) => ({
    value: `Q${i + 1}`,
    label: `Q${i + 1}`,
    group: "formal automaton",
  })),
  ...["IDLE", "INIT", "READY", "PLAN", "IDEATE", "SPEC_LOCK", "IMPLEMENT", "BUILD", "TEST", "VERIFY", "DEBUG_VERIFY", "QA_TRINITY", "DELIVER", "EXECUTING", "VERIFYING", "RUNNING", "WAITING", "REVIEW", "PAUSED", "BLOCKED", "DONE", "FAILED", "ERROR", "ACCEPTED", "REJECTED"].map(
    (value) => ({ value, label: value, group: "agentic workflow" }),
  ),
];

export const BASE_AUTOMATON_NAME_CATALOG: OptionChoice[] = [
  { value: "Structured Moore Machine", label: "Structured Moore Machine", group: "structured" },
  { value: "SCXML Moore Machine", label: "SCXML Moore Machine", group: "scxml" },
  { value: "Moore Machine B (Classic 1956)", label: "Moore Machine B (Classic 1956)", group: "preset" },
];

function dedupeChoices(choices: OptionChoice[]): OptionChoice[] {
  const seen = new Set<string>();
  const out: OptionChoice[] = [];
  for (const choice of choices) {
    if (!choice || typeof choice.value !== "string" || choice.value.length === 0) continue;
    if (seen.has(choice.value)) continue;
    seen.add(choice.value);
    out.push(choice);
  }
  return out;
}

function stringChoices(values: string[], group: string, source?: string): OptionChoice[] {
  return values.map((value) => ({ value, label: value, group, ...(source ? { source } : {}) }));
}

export function buildMooreOptions(input: BuildMooreOptionsInput = {}): MooreOptions {
  const eventChoices = dedupeChoices([
    ...stringChoices(input.events ?? [], "current automaton", "automaton"),
    ...stringChoices(EVENT_CATALOG, "event catalog", "core-model"),
  ]);

  const outputValues = [
    ...(input.outputs ?? []),
    ...BASE_OUTPUT_CATALOG,
    ...BREAKPOINT_TOOL_CATALOG.map((tool) => `pause:${tool}`),
  ];
  const outputChoices = dedupeChoices([
    ...stringChoices(input.outputs ?? [], "current automaton", "automaton"),
    ...stringChoices(outputValues, "output catalog", "core-model"),
  ]);

  const stateNameChoices = dedupeChoices([
    ...stringChoices(input.stateNames ?? [], "current automaton", "automaton"),
    ...STATE_NAME_CATALOG,
  ]);

  const automatonNames = dedupeChoices([
    ...stringChoices(input.automatonNames ?? [], "existing automaton", "automaton"),
    ...stringChoices(input.presetNames ?? [], "preset", "preset"),
    ...BASE_AUTOMATON_NAME_CATALOG,
  ]);

  const stateKindChoices = dedupeChoices([
    ...STATE_KIND_CATALOG,
    ...stringChoices(input.stateKinds ?? [], "current automaton", "automaton"),
  ]);

  const detected = input.detectedHarnesses && input.detectedHarnesses.length > 0
    ? input.detectedHarnesses
    : HARNESS_CAPABILITY_PROFILES.map((profile) => ({
        id: profile.harnessIds[0]!,
        name: profile.label,
        supported: profile.supported,
      }));

  const harnesses: HarnessOption[] = detected.map((harness) => {
    const supported = harness.supported !== false;
    const summary = capabilitySummaryForHarnessId(harness.id, supported);
    const family = familyForHarnessId(harness.id);
    const harnessKind = harnessKindForFamily(family);
    const descriptor = harnessKind ? HARNESS_KIND_DESCRIPTORS.find((entry) => entry.kind === harnessKind) : null;
    const displayName = harness.name || harness.id;
    return {
      id: harness.id,
      name: displayName,
      supported,
      detected: true,
      family,
      coreObjects: summary.coreObjects,
      summary: "summary" in summary && summary.summary ? summary.summary : "reason" in summary ? summary.reason : "",
      shortLabel: compactShortLabel(displayName, 14),
      badgeCode: descriptor ? descriptor.badgeLetter : compactShortLabel(displayName, 2).toUpperCase(),
      ...(harnessKind ? { harnessKind } : {}),
    };
  });

  return {
    generatedAt: new Date().toISOString(),
    machineKinds: COMPUTATIONAL_MODELS.map((model) => ({
      value: model.id,
      label: model.name,
      group: "computational model",
    })),
    stateKinds: stateKindChoices,
    events: eventChoices,
    guards: dedupeChoices([
      ...stringChoices(input.guards ?? [], "current automaton", "automaton"),
      ...stringChoices(GUARD_CATALOG, "guard catalog", "core-model"),
    ]),
    outputs: outputChoices,
    transitionActions: stringChoices(TRANSITION_ACTION_CATALOG, "action catalog", "core-model"),
    breakpointTools: stringChoices(BREAKPOINT_TOOL_CATALOG, "tool catalog", "core-model"),
    roles: stringChoices(CORE_OBJECTS_BY_ID.role?.values ?? [], "role catalog", "core-model"),
    directions: stringChoices(CORE_OBJECTS_BY_ID.direction?.values ?? [], "direction catalog", "core-model"),
    messageKinds: stringChoices(CORE_OBJECTS_BY_ID.message?.values ?? [], "message catalog", "core-model"),
    stateNameCandidates: stateNameChoices,
    automatonNameCandidates: automatonNames,
    breakpointToolPatterns: stringChoices(
      [...BREAKPOINT_TOOL_CATALOG.map((tool) => `^${tool}$`), "^mcp__", "^.*"],
      "breakpoint pattern catalog",
      "core-model",
    ),
    breakpointReasons: stringChoices(BREAKPOINT_REASON_CATALOG, "breakpoint reason catalog", "core-model"),
    hookEvents: stringChoices(HOOK_EVENT_CATALOG, "hook event catalog", "core-model"),
    hookCommands: stringChoices(HOOK_COMMAND_CATALOG, "hook command catalog", "core-model"),
    hookPayloads: stringChoices(HOOK_PAYLOAD_CATALOG, "hook payload catalog", "core-model"),
    quals: QUAL_CATALOG.map((qual) => ({
      value: qual.id,
      label: qual.label,
      group: "qual",
      source: "core-model",
    })),
    harnesses,
    coreObjectIds: CORE_OBJECTS.map((object) => object.id),
    catalogValues: enumeratedCatalogValues(),
  };
}

function slugStateId(raw: string): string {
  return raw
    .trim()
    .replace(/[^a-zA-Z0-9_\s-]/g, "")
    .replace(/[\s-]+/g, "_")
    .toUpperCase();
}

function titleLabel(id: string): string {
  return id
    .split("_")
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1).toLowerCase())
    .join(" ");
}

export function validateStructuredDefinition(
  input: StructuredDefinitionInput,
  options: MooreOptions,
): StructuredValidationResult {
  const errors: string[] = [];

  if (!input || typeof input !== "object") {
    return { ok: false, errors: ["definition body is required"] };
  }
  if (!Array.isArray(input.states) || input.states.length === 0) {
    errors.push("states must be a non-empty array");
  }
  if (Array.isArray(input.states) && input.states.length > 256) {
    errors.push("states must contain at most 256 entries");
  }
  if (input.transitions !== undefined && !Array.isArray(input.transitions)) {
    errors.push("transitions must be an array");
  }
  if (errors.length > 0) return { ok: false, errors };

  const machineKindValues = new Set(options.machineKinds.map((choice) => choice.value));
  const machineKindRaw = input.machineKind ?? "moore";
  if (!machineKindValues.has(machineKindRaw)) {
    errors.push(`machineKind "${String(machineKindRaw)}" is not in the enumerated machineKinds`);
  }

  const automatonNameValues = new Set(options.automatonNameCandidates.map((choice) => choice.value));
  let name = input.name;
  if (name === undefined || name === null || name === "") {
    name = options.automatonNameCandidates[0]?.value ?? "Structured Moore Machine";
  } else if (!automatonNameValues.has(name)) {
    errors.push(`name "${String(name)}" is not in the enumerated automatonNameCandidates`);
  }

  const stateKindValues = new Set(options.stateKinds.map((choice) => choice.value));
  const outputValues = new Set(options.outputs.map((choice) => choice.value));
  const toolValues = new Set(options.breakpointTools.map((choice) => choice.value));
  const eventValues = new Set(options.events.map((choice) => choice.value));
  const guardValues = new Set(options.guards.map((choice) => choice.value));
  const actionValues = new Set(options.transitionActions.map((choice) => choice.value));
  const stateNameValues = new Set(options.stateNameCandidates.map((choice) => choice.value));

  const normalizedStates: NormalizedStructuredState[] = [];
  const seenIds = new Set<string>();

  for (const state of input.states) {
    if (!state || typeof state !== "object") {
      errors.push("each state must be an object");
      continue;
    }
    const rawId = typeof state.id === "string" ? state.id : "";
    const id = slugStateId(rawId);
    if (!id || id !== rawId) {
      errors.push(`state id "${String(state.id)}" must be an uppercase slug (A-Z, 0-9, _)`);
      continue;
    }
    if (seenIds.has(id)) {
      errors.push(`duplicate state id "${id}"`);
      continue;
    }
    seenIds.add(id);
    if (!stateNameValues.has(id)) {
      errors.push(`state id "${id}" is not in the enumerated stateNameCandidates`);
    }
    const rawKind = state.kind ?? (normalizedStates.length === 0 ? "initial" : "normal");
    if (typeof rawKind !== "string" || !stateKindValues.has(rawKind)) {
      errors.push(`state "${id}" kind "${String(rawKind)}" is not in the enumerated stateKinds`);
      continue;
    }
    const defaultOutput = rawKind === "accept" ? "1" : "0";
    const output = state.output === undefined || state.output === "" ? defaultOutput : String(state.output);
    if (!outputValues.has(output)) {
      errors.push(`state "${id}" output "${output}" is not in the enumerated outputs`);
    }
    const tools = Array.isArray(state.breakpointTools) ? state.breakpointTools.map((tool) => String(tool)) : [];
    for (const tool of tools) {
      if (!toolValues.has(tool)) {
        errors.push(`state "${id}" breakpoint tool "${tool}" is not in the enumerated breakpointTools`);
      }
    }
    normalizedStates.push({
      id,
      label: typeof state.label === "string" && state.label.trim() ? state.label.trim() : titleLabel(id),
      kind: rawKind,
      output,
      description:
        typeof state.description === "string" && state.description.trim()
          ? state.description.trim()
          : `Automaton state ${titleLabel(id)}`,
      breakpointTools: [...new Set(tools)],
    });
  }

  const deterministicKind =
    machineKindRaw === "moore" || machineKindRaw === "mealy" || machineKindRaw === "dfa";
  const normalizedTransitions: NormalizedStructuredTransition[] = [];
  const seenTransitionTriples = new Set<string>();
  const seenFromEventGuards = new Map<string, string>();
  const transitions = Array.isArray(input.transitions) ? input.transitions : [];
  for (const transition of transitions) {
    if (!transition || typeof transition !== "object") {
      errors.push("each transition must be an object");
      continue;
    }
    const from = slugStateId(String(transition.from ?? ""));
    const to = slugStateId(String(transition.to ?? ""));
    const event = String(transition.event ?? "").trim().toLowerCase();
    if (!from || !to) {
      errors.push("transition requires from and to state ids");
      continue;
    }
    if (!seenIds.has(from)) errors.push(`transition from "${from}" does not reference an existing state`);
    if (!seenIds.has(to)) errors.push(`transition to "${to}" does not reference an existing state`);
    if (!event) {
      errors.push(`transition ${from} -> ${to} requires an event`);
      continue;
    }
    if (!eventValues.has(event)) {
      errors.push(`transition event "${event}" is not in the enumerated events`);
    }
    const guardRaw = transition.guard === undefined || transition.guard === null ? "" : String(transition.guard).trim();
    if (guardRaw && !guardValues.has(guardRaw)) {
      errors.push(`transition guard "${guardRaw}" is not in the enumerated guards`);
    }
    const actionRaw = transition.action === undefined || transition.action === null ? "" : String(transition.action).trim();
    if (actionRaw && !actionValues.has(actionRaw)) {
      errors.push(`transition action "${actionRaw}" is not in the enumerated transitionActions`);
    }
    if (deterministicKind) {
      const fromEventKey = `${from}\u0000${event}`;
      const tripleKey = `${fromEventKey}\u0000${guardRaw}`;
      const previousGuard = seenFromEventGuards.get(fromEventKey);
      if (seenTransitionTriples.has(tripleKey)) {
        errors.push(
          `duplicate deterministic transition (${from}, ${event}${guardRaw ? `, ${guardRaw}` : ""}) for ${machineKindRaw}; identical (from, event, guard) triples are not allowed`,
        );
      } else if (previousGuard !== undefined && (previousGuard === "" || guardRaw === "")) {
        errors.push(
          `duplicate deterministic transition (${from}, ${event}) for ${machineKindRaw}; duplicate (from, event) keys need distinct guards`,
        );
      }
      if (previousGuard === undefined) seenFromEventGuards.set(fromEventKey, guardRaw);
      seenTransitionTriples.add(tripleKey);
    }
    normalizedTransitions.push({
      from,
      to,
      event,
      ...(guardRaw ? { guard: guardRaw } : {}),
      ...(actionRaw ? { action: actionRaw } : {}),
      breakpoint: Boolean(transition.breakpoint) || actionRaw === "pause",
    });
  }

  let initialState = input.initialState ? slugStateId(String(input.initialState)) : "";
  if (initialState) {
    if (!seenIds.has(initialState)) errors.push(`initialState "${initialState}" is not a defined state`);
  } else {
    initialState = normalizedStates.find((state) => state.kind === "initial")?.id ?? normalizedStates[0]?.id ?? "";
  }

  if (errors.length > 0 || !name) {
    return { ok: false, errors: errors.length > 0 ? errors : ["definition could not be normalized"] };
  }

  return {
    ok: true,
    errors: [],
    definition: {
      name,
      machineKind: machineKindRaw as ModelId,
      initialState,
      states: normalizedStates,
      transitions: normalizedTransitions,
    },
  };
}

export function structuredDefinitionToNaturalLanguage(definition: NormalizedStructuredDefinition): string {
  const lines: string[] = [];
  lines.push(`Start at ${definition.initialState}.`);
  for (const transition of definition.transitions) {
    const guard = transition.guard ? ` if ${transition.guard}` : "";
    const action = transition.action ? ` action ${transition.action}` : "";
    const breakpoint = transition.breakpoint ? " breakpoint" : "";
    lines.push(`${transition.from} -> ${transition.to} on ${transition.event}${guard}${action}${breakpoint}.`);
  }
  for (const state of definition.states) {
    if (state.kind === "accept" && !lines.some((line) => line.startsWith(`Accept at ${state.id}`))) {
      lines.push(`Accept at ${state.id}.`);
    }
    if (state.breakpointTools.length > 0) {
      lines.push(`When entering ${state.id}, pause ${state.breakpointTools.join(" and ")}.`);
    }
    lines.push(`State ${state.id} outputs ${state.output}.`);
    if (state.kind !== "accept") {
      lines.push(`State ${state.id} has kind ${state.kind}.`);
    }
  }
  return lines.join("\n");
}

export function familyLabelForHarness(harnessId: string): string {
  const family = familyForHarnessId(harnessId);
  return family ? HARNESS_FAMILY_LABELS[family] : harnessId;
}
