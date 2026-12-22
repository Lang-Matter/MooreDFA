import type {
  HostBridge,
  HostCapabilitiesLike,
  HostContextLike,
  HostHandlers,
  HostRequestResultLike,
} from "./host-bridge.ts";
import { AutocompleteController, type AutocompleteOption } from "./autocomplete.ts";
import { escapeBracketToken, formatTargetedPrompt } from "./prompt-format.ts";
import { svgIcon, type IconName } from "./icons.ts";
import {
  resolvePanelRoute,
  tabForView,
  type PanelRoute,
  type PanelView,
} from "./panel-view-routing.ts";
import { connectErrorBanner } from "./offline-preview.ts";
import { RequestGuardGroup } from "./request-guard.ts";
import { createSingleFlightLock, type SingleFlightLock } from "./single-flight-lock.ts";
import {
  computeTrapFocusTarget,
  FOCUSABLE_SELECTOR,
  resolveRestoreTarget,
} from "./focus-trap.ts";
import { reconcileStallSummary } from "./stall-summary-state.ts";
import {
  HARNESS_ICON_MAP,
  HARNESS_LABELS,
  createDefaultWorkspaceState,
  getActiveThread,
  setReplyTarget,
  submitComposer,
  switchThread,
  toggleSessionExpanded,
  toggleSubagentExpanded,
  type NestedSubagentNode,
  type SessionOrchestratorNode,
  type WorkspaceModelState,
} from "./threads-sessions-model.ts";

let workspaceModel: WorkspaceModelState = createDefaultWorkspaceState();
let topStripSlot: HTMLElement | null = null;

function renderHollowTopStrip(): HTMLElement {
  const activeThread = getActiveThread(workspaceModel);
  const navBtn = (icon: IconName, label: string, title: string, onClick: () => void): HTMLButtonElement => {
    const b = el("button", { type: "button", class: "gobp-hollow-btn", title, "aria-label": label }, [
      svgIcon(icon, 13),
      el("span", {}, [label]),
    ]);
    b.addEventListener("click", onClick);
    return b;
  };

  const homeBtn = navBtn("home", "Home", "Return to active Thread overview", () => {
    switchTab("orchestrators");
    renderHeader();
    renderMain();
  });
  const searchBtn = navBtn("search", "Search", "Focus agent search", () => {
    switchTab("orchestrators");
    const input = document.querySelector<HTMLInputElement>(".gobp-search-input");
    input?.focus();
  });
  const newBtn = navBtn("plus", "New", `New Depth-0 Orchestrator Session in ${activeThread.name}`, () => {
    const created = submitComposer(
      setReplyTarget(workspaceModel, null),
      `Orchestrator Session in ${activeThread.name}`,
      "google",
    );
    workspaceModel = created.state;
    switchTab("orchestrators");
    renderHeader();
    renderMain();
  });
  const pluginsBtn = navBtn("plugins", "Plugins", "Plugins & Bridges", () => {
    const nextNote = `Plugins active: orchestrators-backlog, moore-c4-mcp, harness-debug-bridge`;
    setBanner("info", nextNote);
  });

  const threadTabs = workspaceModel.threads.map((t) => {
    const selected = t.id === workspaceModel.activeThreadId;
    const btn = el(
      "button",
      {
        type: "button",
        role: "tab",
        class: "gobp-thread-tab",
        "aria-selected": selected ? "true" : "false",
        title: `Thread (Channel) ${t.name} — projects: ${t.linkedProjects.join(", ")}`,
      },
      [
        el("span", {}, [t.name]),
        el("span", { class: "gobp-thread-count" }, [`${t.linkedProjects.length} proj`]),
      ],
    );
    btn.addEventListener("click", () => {
      workspaceModel = switchThread(workspaceModel, t.id);
      renderHeader();
      renderMain();
    });
    return btn;
  });

  return el("div", { class: "gobp-hollow-strip", role: "region", "aria-label": "Hollow OpenCode workspace strip" }, [
    el("div", { class: "gobp-hollow-nav" }, [homeBtn, searchBtn, newBtn]),
    el("div", { class: "gobp-threads-bar", role: "tablist", "aria-label": "Threads (Slack channels)" }, [
      el("span", { class: "gobp-threads-kicker" }, ["Threads"]),
      ...threadTabs,
    ]),
    el("div", { class: "gobp-hollow-nav" }, [pluginsBtn]),
  ]);
}

function bindReplyTargetToComposer(threadId: string, sessionId: string, agentId: string, label: string): void {
  workspaceModel = setReplyTarget(workspaceModel, { threadId, sessionId, agentId, label });
  state.composer.dispatchMode = "existing";
  state.composer.recipient = {
    mode: "target",
    conversationId: agentId,
    role: label,
    typeName: "orchestrator",
    syntaxToken: `[${label}]`,
  };
  renderHeader();
  renderMain();
  renderComposerHeaderControls();
  renderComposerTargetChip();
  composerTextarea?.focus();
}

function clearReplyTargetEverywhere(): void {
  workspaceModel = setReplyTarget(workspaceModel, null);
  if (state.composer.recipient.mode === "target") state.composer.recipient = { mode: "general" };
  renderComposerTargetChip();
  renderMain();
}

function renderSlackSubagentNode(sub: NestedSubagentNode, session: SessionOrchestratorNode, threadId: string): HTMLElement {
  const replyBtn = el(
    "button",
    { type: "button", class: "gobp-hollow-btn", "aria-label": `Reply to ${sub.role}` },
    [svgIcon("reply", 11), el("span", {}, ["Reply"])],
  );
  replyBtn.addEventListener("click", () => {
    bindReplyTargetToComposer(threadId, session.id, sub.id, sub.role);
  });

  const toggleBtn = el(
    "button",
    { type: "button", class: "gobp-hollow-btn", "aria-expanded": sub.expanded ? "true" : "false" },
    [svgIcon(sub.expanded ? "chevronDown" : "chevronRight", 11), el("span", {}, [`${sub.role} · d${sub.depth}`])],
  );
  toggleBtn.addEventListener("click", () => {
    workspaceModel = toggleSubagentExpanded(workspaceModel, threadId, session.id, sub.id);
    renderMain();
  });

  const kids: HTMLElement[] = [
    el("div", { class: "gobp-d0-row" }, [
      svgIcon(HARNESS_ICON_MAP[sub.harness], 12),
      toggleBtn,
      replyBtn,
    ]),
  ];

  if (sub.expanded) {
    for (const entry of sub.entries) {
      kids.push(
        el("div", { class: "gobp-slack-stream" }, [
          el("span", { class: "gobp-slack-kind" }, [entry.kind]),
          el("span", {}, [entry.text]),
        ]),
      );
    }
    if (sub.children.length > 0) {
      kids.push(
        el(
          "div",
          { class: "gobp-slack-chain" },
          sub.children.map((ch) => renderSlackSubagentNode(ch, session, threadId)),
        ),
      );
    }
  }

  return el("div", { class: "gobp-slack-node" }, kids);
}

function renderDepthZeroSessionsSection(): HTMLElement {
  const thread = getActiveThread(workspaceModel);
  const cards = thread.sessions.map((session) => {
    const toggleBtn = el(
      "button",
      { type: "button", class: "gobp-hollow-btn", "aria-expanded": session.expanded ? "true" : "false" },
      [
        svgIcon(session.expanded ? "chevronDown" : "chevronRight", 11),
        el("span", {}, [`${session.subagents.length} subagent${session.subagents.length === 1 ? "" : "s"}`]),
      ],
    );
    toggleBtn.addEventListener("click", () => {
      workspaceModel = toggleSessionExpanded(workspaceModel, thread.id, session.id);
      renderMain();
    });

    const replyBtn = el(
      "button",
      { type: "button", class: "gobp-hollow-btn", "aria-label": `Reply to ${session.title}` },
      [svgIcon("reply", 11), el("span", {}, ["Reply"])],
    );
    replyBtn.addEventListener("click", () => {
      bindReplyTargetToComposer(thread.id, session.id, session.id, session.title);
    });

    const parts: HTMLElement[] = [
      el("div", { class: "gobp-d0-row", title: HARNESS_LABELS[session.harness] }, [
        svgIcon(HARNESS_ICON_MAP[session.harness], 13),
        el("span", { class: "gobp-d0-title" }, [session.title]),
      ]),
      el("div", { class: "gobp-d0-actions" }, [toggleBtn, replyBtn]),
    ];

    if (session.expanded && session.subagents.length > 0) {
      parts.push(
        el(
          "div",
          { class: "gobp-slack-chain" },
          session.subagents.map((sub) => renderSlackSubagentNode(sub, session, thread.id)),
        ),
      );
    }

    return el("article", { class: "gobp-d0-card" }, parts);
  });

  return el("section", { class: "gobp-orch-sessions-section", "aria-label": "Slack-Thread Sessions" }, [
    el("div", { class: "gobp-orch-sessions-head" }, [
      el("span", { class: "gobp-orch-sessions-title" }, [`Sessions · #${thread.name}`]),
      el("span", { class: "gobp-orch-sessions-note" }, [
        `Expandable Slack threads (prompts/responses, agents, or orchestrators) · ${thread.linkedProjects.length} linked project(s) · Start Session / Reply in the bottom composer`,
      ]),
    ]),
    ...cards,
  ]);
}

// ---------------------------------------------------------------------------
// Local view-side types matching compact server payloads
// ---------------------------------------------------------------------------

interface ParentLineageEntry {
  conversationId: string;
  kind: "orchestrator" | "sub-orchestrator" | "subagent";
  typeName: string;
  role?: string;
}

interface CompactNode {
  conversationId: string;
  parentConversationId?: string;
  parentLineage: ParentLineageEntry[];
  kind: "orchestrator" | "sub-orchestrator" | "subagent";
  status: "active" | "killed" | "unknown";
  liveStatus: "running" | "idle" | "killed";
  statusSource: "transcript-mtime" | "kill-proof" | "missing" | "opencode-db";
  typeName: string;
  role?: string;
  requestedModel?: string;
  resolvedModel?: string;
  createdAt?: string;
  lastSeenAt?: string;
  transcriptUri: string;
  lineCount: number;
  omaProof: {
    typeName: string;
    status: "oma-registered" | "workspace-registered" | "plugin-registered" | "custom-defined" | "unregistered";
    definitionHash?: string;
    definitionUri?: string;
    definedAtLine?: number;
  };
  hasKillProof: boolean;
  hasInvocationProof: boolean;
  warningCount: number;
  warningCodes: string[];
  excerptPreview?: string;
  children: CompactNode[];
}

interface TranscriptProofRef {
  transcriptPath: string;
  transcriptUri: string;
  lineNumber: number;
  byteOffset: number;
  byteLength: number;
  sha256ExcerptHash: string;
  rawExcerptRedacted: string;
  toolName: string;
  truncatedFields?: string[];
}

interface MetadataProofPacket {
  conversationId: string;
  parentConversationId?: string;
  parentLineage: ParentLineageEntry[];
  kind: string;
  status: string;
  liveStatus: "running" | "idle" | "killed";
  statusSource: string;
  typeName: string;
  role?: string;
  requestedModel?: string;
  resolvedModel?: string;
  parentModel?: string;
  createdAt?: string;
  lastSeenAt?: string;
  transcriptMtime?: string;
  transcriptPath: string;
  transcriptUri: string;
  lineCount: number;
  depth: number;
  omaProof: {
    typeName: string;
    status: string;
    definitionPath?: string;
    definitionUri?: string;
    description?: string;
    definitionHash?: string;
    definedAtLine?: number;
    definedInTranscriptPath?: string;
    definedInTranscriptUri?: string;
  };
  invocationProof?: TranscriptProofRef;
  killProof?: TranscriptProofRef;
  warnings: Array<{ code: string; message: string; lineNumber?: number }>;
}

interface SessionSummary {
  sessionId: string;
  transcriptUri: string;
  sizeBytes: number;
  modifiedAt: string;
  hasChildren: boolean;
  childCount: number;
  isLikelySubagent: boolean;
  liveStatus: "running" | "idle";
}

interface SessionTreePayload {
  sessionId: string;
  root: CompactNode;
  stats: {
    nodeCount: number;
    orchestratorCount: number;
    subOrchestratorCount: number;
    subagentCount: number;
    runningCount: number;
    idleCount: number;
    killedCount: number;
    maxDepthReached: number;
    truncatedByLimits: boolean;
  };
  compliance: {
    compliant: boolean;
    unregisteredCount: number;
    ownedAgentCount: number;
  };
  warningCount: number;
  loadedAt: string;
}

type BacklogRecipient =
  | { mode: "general" }
  | {
      mode: "target";
      conversationId: string;
      role: string;
      typeName: string;
      syntaxToken: string;
    };

interface BacklogItem {
  id: string;
  kind: "prompt" | "note";
  title: string;
  body: string;
  status: "draft" | "held" | "sent";
  tags: string[];
  order: number;
  dispatchMode: "existing" | "spawn-new-orchestrator";
  newOrchestratorRole?: string;
  spawnScope?: "nested-sub-orchestrator" | "new-session";
  recipient: BacklogRecipient;
  createdAt: string;
  updatedAt: string;
  sentAt?: string;
}

type TabId = "orchestrators" | "backlog";
type StatusFilter = "all" | "running" | "idle" | "killed" | "warnings" | "stalled";
type BacklogFilterPill = "all" | "draft" | "held" | "sent" | "prompt" | "note" | "spawn";
type InspectorTab = "proof" | "policy" | "stalls";

// Scoped review / pipeline / spawn-policy shapes (mirrors src/types.ts)
type ReviewScopeType = "session" | "orchestrator" | "subagent";
type ReviewPipelinePreset = "fast-3-pass" | "custom";
type PresetName = Exclude<ReviewPipelinePreset, "custom">;
type AllowedModelsPolicy = "gemini-only" | "inherit-session" | "custom";
type SpawnHandoffRule = "auto" | "parent-relay-only" | "human-gate-required" | "deny";
type CustomPropValue = string | number | boolean;

interface ReviewRalphLoopPolicy {
  enabled: boolean;
  minRounds: number;
  currentRound: number;
  maxIterations: number;
  requireUnanimousPass: boolean;
}

interface ReviewQaPipelinePolicy {
  preset: ReviewPipelinePreset;
  reviewers: string[];
  allowedModels: AllowedModelsPolicy;
  requireInlinePrReviews: boolean;
  requireVisualGate: boolean;
  requireTestsGreen: boolean;
  requireDesignerOnDevTeam: boolean;
  requireFrontendOnDevTeam: boolean;
}

interface ReviewGatesPolicy {
  failClosed: boolean;
  closeReopenLastCatch: boolean;
  minPassingScore: number;
  goldenUiFreeze: boolean;
  autoSpawnStallDebugger: boolean;
}

interface SpawnPolicyConfig {
  allowSpawnSubagents: boolean;
  allowSpawnSubOrchestrators: boolean;
  maxChildSubagents: number;
  maxNestingDepth: number;
  allowedAgentTypes: string[];
  handoffRule: SpawnHandoffRule;
  requirePolicyInheritance: boolean;
}

interface ReviewPolicyProperties {
  enabled: boolean;
  ralphLoop: ReviewRalphLoopPolicy;
  qaPipeline: ReviewQaPipelinePolicy;
  gates: ReviewGatesPolicy;
  spawnPolicy: SpawnPolicyConfig;
  customProperties: Record<string, CustomPropValue>;
  notes: string;
}

interface ReviewPolicyPatch {
  enabled?: boolean;
  ralphLoop?: Partial<ReviewRalphLoopPolicy>;
  qaPipeline?: Partial<ReviewQaPipelinePolicy>;
  gates?: Partial<ReviewGatesPolicy>;
  spawnPolicy?: Partial<SpawnPolicyConfig>;
  customProperties?: Record<string, CustomPropValue>;
  notes?: string;
}

interface ReviewSettingsRecord {
  scopeType: ReviewScopeType;
  scopeId: string;
  presetApplied?: PresetName;
  overrides: ReviewPolicyPatch;
  updatedAt: string;
}

interface ResolvedReviewSettings {
  scopeType: ReviewScopeType;
  scopeId: string;
  hasOwnOverride: boolean;
  ownOverrides: ReviewPolicyPatch;
  effective: ReviewPolicyProperties;
}

interface ReviewPolicyData {
  sessionId: string | null;
  presets: Record<string, ReviewPolicyProperties>;
  defaults: ReviewPolicyProperties;
  scopes: Record<string, ReviewSettingsRecord>;
  effectiveByScopeId: Record<string, ResolvedReviewSettings>;
  truncated: boolean;
}

interface CustomPropDraftRow {
  key: string;
  type: "string" | "number" | "boolean";
  value: string;
}

interface PolicyDraft {
  enabled: boolean;
  ralphLoop: ReviewRalphLoopPolicy;
  qaPipeline: ReviewQaPipelinePolicy;
  gates: ReviewGatesPolicy;
  spawnPolicy: SpawnPolicyConfig;
  customProps: CustomPropDraftRow[];
  notes: string;
}

type PolicyGroupKey = "ralph" | "qa" | "gates" | "spawn" | "custom" | "notes";

interface PolicyTarget {
  scopeType: ReviewScopeType;
  scopeId: string | null;
  nodeId: string | null;
}

const FALLBACK_REVIEW_PRESETS: Record<PresetName, ReviewPolicyProperties> = {
  "fast-3-pass": {
    enabled: true,
    ralphLoop: { enabled: true, minRounds: 3, currentRound: 0, maxIterations: 25, requireUnanimousPass: true },
    qaPipeline: {
      preset: "fast-3-pass",
      reviewers: ["qa-reviewer", "design-reviewer", "frontend-engineer"],
      allowedModels: "gemini-only",
      requireInlinePrReviews: false,
      requireVisualGate: false,
      requireTestsGreen: true,
      requireDesignerOnDevTeam: true,
      requireFrontendOnDevTeam: true,
    },
    gates: {
      failClosed: true,
      closeReopenLastCatch: false,
      minPassingScore: 8.5,
      goldenUiFreeze: true,
      autoSpawnStallDebugger: false,
    },
    spawnPolicy: {
      allowSpawnSubagents: true,
      allowSpawnSubOrchestrators: true,
      maxChildSubagents: 6,
      maxNestingDepth: 3,
      allowedAgentTypes: [],
      handoffRule: "auto",
      requirePolicyInheritance: true,
    },
    customProperties: {},
    notes: "",
  },
};

const FALLBACK_REVIEW_POLICY: ReviewPolicyProperties = {
  enabled: true,
  ralphLoop: {
    enabled: false,
    minRounds: 0,
    currentRound: 0,
    maxIterations: 1,
    requireUnanimousPass: false,
  },
  qaPipeline: {
    preset: "custom",
    reviewers: [],
    allowedModels: "inherit-session",
    requireInlinePrReviews: false,
    requireVisualGate: false,
    requireTestsGreen: false,
    requireDesignerOnDevTeam: false,
    requireFrontendOnDevTeam: false,
  },
  gates: {
    failClosed: false,
    closeReopenLastCatch: false,
    minPassingScore: 0,
    goldenUiFreeze: false,
    autoSpawnStallDebugger: false,
  },
  spawnPolicy: {
    allowSpawnSubagents: true,
    allowSpawnSubOrchestrators: true,
    maxChildSubagents: 50,
    maxNestingDepth: 6,
    allowedAgentTypes: [],
    handoffRule: "auto",
    requirePolicyInheritance: true,
  },
  customProperties: {},
  notes: "",
};

const PRESET_LABELS: Record<ReviewPipelinePreset, string> = {
  "fast-3-pass": "Fast 3-Pass",
  custom: "Custom",
};

const KNOWN_REVIEWERS = [
  "qa-reviewer",
  "design-reviewer",
  "frontend-engineer",
  "debug-investigator",
];

const CUSTOM_PROP_KEY_RE = /^[a-zA-Z0-9._-]{1,48}$/;

interface StallNodeBadgeSummary {
  severity: "critical" | "high" | "medium" | "human_gate";
  autoRecoverable: boolean;
  codes: string[];
  headline: string;
}

interface StallSummary {
  stalledCount: number;
  autoRecoverableCount: number;
  humanGateCount: number;
  waitingOnChildrenCount: number;
  stalledByNodeId: Record<string, StallNodeBadgeSummary>;
}

interface StallModeDefinition {
  code: string;
  label: string;
  category: string;
  severity: "critical" | "high" | "medium" | "human_gate";
  autoRecoverable: boolean;
  detectionSignature: string;
  falsePositiveGuard: string;
  resolutionPlaybook: string;
}

interface StallFinding {
  code: string;
  label: string;
  severity: "critical" | "high" | "medium" | "human_gate";
  category: string;
  autoRecoverable: boolean;
  conversationId: string;
  shortId: string;
  role: string;
  typeName: string;
  kind: string;
  transcriptPath: string;
  lineNumber?: number;
  evidenceSummary: string;
  falsePositiveGuard: string;
  resolutionPlaybook: string;
  detectedAt: string;
}

interface StallAuditReport {
  sessionId: string;
  auditedAt: string;
  totalNodes: number;
  healthyCount: number;
  waitingOnChildrenCount: number;
  killedCount: number;
  stalledNodeCount: number;
  autoRecoverableCount: number;
  humanGateCount: number;
  findings: StallFinding[];
  humanEscalations: StallFinding[];
  summary: StallSummary;
  taxonomy?: StallModeDefinition[];
}

const toggleAuxPaneResultSchema = {
  "~standard": {
    version: 1,
    vendor: "gobp",
    validate: (value: unknown) => {
      if (value && typeof value === "object" && !Array.isArray(value)) {
        return { value: value as { isError?: boolean; [key: string]: unknown } };
      }
      return { value: {} };
    },
  },
};

// ---------------------------------------------------------------------------
// Strict XSS-safe DOM helpers (DOM nodes only, zero external assets)
// ---------------------------------------------------------------------------

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attrs?: Record<string, string | boolean | number | undefined | null>,
  children?: Array<Node | string | number | null | undefined | false>,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (attrs) {
    for (const [key, value] of Object.entries(attrs)) {
      if (value === undefined || value === null || value === false) continue;
      if (value === true) {
        node.setAttribute(key, "");
      } else {
        node.setAttribute(key, String(value));
      }
    }
  }
  if (children) {
    for (const child of children) {
      if (child === null || child === undefined || child === false) continue;
      node.appendChild(
        typeof child === "string" || typeof child === "number" ? document.createTextNode(String(child)) : child,
      );
    }
  }
  return node;
}

function makeIconBtn(opts: {
  icon: IconName;
  label: string;
  title?: string;
  focusKey?: string;
  className?: string;
  iconSize?: number;
  disabled?: boolean;
  pressed?: boolean;
  id?: string;
  onClick: (btn: HTMLButtonElement, ev: MouseEvent) => void;
}): HTMLButtonElement {
  const btn = el(
    "button",
    {
      class: `gobp-icon-btn${opts.className ? ` ${opts.className}` : ""}`,
      type: "button",
      id: opts.id,
      "aria-label": opts.label,
      title: opts.title ?? opts.label,
      "data-focus-key": opts.focusKey,
      disabled: opts.disabled,
      "aria-pressed": opts.pressed === undefined ? undefined : opts.pressed ? "true" : "false",
    },
    [svgIcon(opts.icon, opts.iconSize ?? 16)],
  );
  btn.addEventListener("click", (ev) => opts.onClick(btn, ev));
  return btn;
}

function makeBtn(
  label: string,
  opts: {
    className?: string;
    icon?: IconName;
    iconSize?: number;
    title?: string;
    focusKey?: string;
    disabled?: boolean;
    ariaDisabled?: boolean;
    pressed?: boolean;
    type?: "button" | "submit";
    onClick?: (btn: HTMLButtonElement, ev: MouseEvent) => void;
  } = {},
): HTMLButtonElement {
  const btn = el(
    "button",
    {
      class: `gobp-btn${opts.className ? ` ${opts.className}` : ""}`,
      type: opts.type ?? "button",
      title: opts.title,
      "data-focus-key": opts.focusKey,
      disabled: opts.disabled,
      "aria-disabled": opts.ariaDisabled ? "true" : undefined,
      "aria-pressed": opts.pressed === undefined ? undefined : opts.pressed ? "true" : "false",
    },
    [opts.icon ? svgIcon(opts.icon, opts.iconSize ?? 14) : null, label],
  );
  if (opts.onClick) {
    btn.addEventListener("click", (ev) => opts.onClick!(btn, ev));
  }
  return btn;
}

// ---------------------------------------------------------------------------
// Custom accessible select (host-menu popover grammar; zero native <select> chrome)
// ---------------------------------------------------------------------------

interface SelectMenuSession {
  trigger: HTMLButtonElement;
  popup: HTMLElement;
  cleanup: () => void;
}

let selectMenuSession: SelectMenuSession | null = null;
let selectMenuSeq = 0;

function closeSelectMenu(restoreFocus = false): void {
  const session = selectMenuSession;
  if (!session) return;
  selectMenuSession = null;
  session.cleanup();
  session.popup.remove();
  session.trigger.setAttribute("aria-expanded", "false");
  session.trigger.removeAttribute("aria-controls");
  if (restoreFocus && session.trigger.isConnected) session.trigger.focus();
}

function makeSelectBox(
  select: HTMLSelectElement,
  opts: { full?: boolean; sm?: boolean; className?: string } = {},
): HTMLElement {
  select.classList.add("gobp-select", "gobp-select-native");
  const focusKey = select.getAttribute("data-focus-key");
  const ariaLabel = select.getAttribute("aria-label");
  const fixedTitle = select.getAttribute("title");
  if (focusKey) select.removeAttribute("data-focus-key");
  select.setAttribute("tabindex", "-1");
  select.setAttribute("aria-hidden", "true");
  select.hidden = true;

  const labelEl = el("span", { class: "gobp-select-label" });
  const trigger = el(
    "button",
    {
      type: "button",
      class: "gobp-select gobp-select-trigger",
      role: "combobox",
      "aria-haspopup": "listbox",
      "aria-expanded": "false",
      "aria-label": ariaLabel ?? undefined,
      title: fixedTitle ?? ariaLabel ?? undefined,
      "data-focus-key": focusKey ?? undefined,
      disabled: select.disabled || undefined,
    },
    [labelEl, svgIcon("chevronDown", 12, "gobp-select-chevron")],
  ) as HTMLButtonElement;

  const sync = (): void => {
    const opt = select.options[select.selectedIndex] ?? select.options[0];
    labelEl.textContent = opt ? opt.textContent ?? "" : "";
    const title = opt?.title || fixedTitle || ariaLabel;
    if (title) trigger.title = title;
    trigger.disabled = select.disabled;
  };
  sync();
  select.addEventListener("change", sync);

  const open = (direction: 1 | -1 = 1): void => {
    if (trigger.disabled || !trigger.isConnected) return;
    if (selectMenuSession && selectMenuSession.trigger === trigger) {
      closeSelectMenu(true);
      return;
    }
    closeSelectMenu(false);
    closeRowMenu(false);
    const options = Array.from(select.options);
    if (options.length === 0) return;

    const popupId = `gobp-select-listbox-${++selectMenuSeq}`;
    const popup = el("div", {
      id: popupId,
      class: "gobp-menu gobp-select-menu",
      role: "listbox",
      tabindex: "-1",
      "aria-label": ariaLabel ?? undefined,
    });
    const rows: HTMLButtonElement[] = [];
    let activeIndex = select.selectedIndex >= 0 ? select.selectedIndex : 0;

    const enabledIdx = (): number[] => rows.map((row, i) => (row.disabled ? -1 : i)).filter((i) => i >= 0);
    const focusRow = (idx: number): void => {
      const row = rows[idx];
      if (!row || row.disabled) return;
      activeIndex = idx;
      row.focus();
    };
    const choose = (idx: number): void => {
      const opt = options[idx];
      if (!opt || opt.disabled) return;
      const changed = select.selectedIndex !== idx;
      select.selectedIndex = idx;
      sync();
      closeSelectMenu(true);
      if (changed) {
        select.dispatchEvent(new Event("change", { bubbles: true }));
      }
    };

    options.forEach((opt, idx) => {
      const selected = idx === select.selectedIndex;
      const row = el(
        "button",
        {
          type: "button",
          class: `gobp-menu-item gobp-select-option${selected ? " selected" : ""}`,
          role: "option",
          tabindex: "-1",
          "aria-selected": selected ? "true" : "false",
          disabled: opt.disabled || undefined,
          "data-index": String(idx),
        },
        [
          el("span", { class: "gobp-menu-label" }, [opt.textContent ?? ""]),
          selected ? el("span", { class: "gobp-select-check" }, [svgIcon("check", 14)]) : null,
        ],
      ) as HTMLButtonElement;
      if (opt.title) row.title = opt.title;
      row.addEventListener("click", () => choose(idx));
      row.addEventListener("mouseenter", () => {
        if (!row.disabled && activeIndex !== idx) focusRow(idx);
      });
      rows.push(row);
      popup.appendChild(row);
    });

    popup.addEventListener("focusin", (ev) => {
      const target = ev.target as HTMLElement | null;
      const idx = Number(target?.dataset?.index ?? "-1");
      if (idx >= 0) activeIndex = idx;
    });
    popup.addEventListener("keydown", (ev) => {
      const enabled = enabledIdx();
      if (ev.key === "ArrowDown" || ev.key === "ArrowUp") {
        ev.preventDefault();
        if (enabled.length === 0) return;
        const delta = ev.key === "ArrowDown" ? 1 : -1;
        const pos = enabled.indexOf(activeIndex);
        const next = pos === -1 ? (delta > 0 ? 0 : enabled.length - 1) : (pos + delta + enabled.length) % enabled.length;
        const nextIdx = enabled[next];
        if (nextIdx !== undefined) focusRow(nextIdx);
      } else if (ev.key === "Home" || ev.key === "End") {
        ev.preventDefault();
        const edge = ev.key === "Home" ? enabled[0] : enabled[enabled.length - 1];
        if (edge !== undefined) focusRow(edge);
      } else if (ev.key === "Enter" || ev.key === " ") {
        ev.preventDefault();
        choose(activeIndex);
      } else if (ev.key === "Escape") {
        ev.preventDefault();
        ev.stopPropagation();
        closeSelectMenu(true);
      } else if (ev.key === "Tab") {
        closeSelectMenu(true);
      } else if (ev.key.length === 1 && /\S/.test(ev.key)) {
        const ch = ev.key.toLowerCase();
        const startPos = enabled.indexOf(activeIndex);
        for (let step = 1; step <= enabled.length; step++) {
          const idx = enabled[(startPos + step + enabled.length) % enabled.length];
          if (idx === undefined) continue;
          const opt = options[idx];
          if (opt && (opt.textContent ?? "").trim().toLowerCase().startsWith(ch)) {
            ev.preventDefault();
            focusRow(idx);
            break;
          }
        }
      }
    });

    document.body.appendChild(popup);

    const margin = 8;
    const tr = trigger.getBoundingClientRect();
    const width = popup.offsetWidth || 180;
    const height = popup.offsetHeight || 160;
    const left = Math.min(Math.max(margin, tr.left), Math.max(margin, window.innerWidth - width - margin));
    let top = tr.bottom + 4;
    if (top + height > window.innerHeight - margin) {
      const above = tr.top - height - 4;
      top = above >= margin ? above : Math.max(margin, window.innerHeight - height - margin);
    }
    popup.style.left = `${Math.round(left)}px`;
    popup.style.top = `${Math.round(top)}px`;
    popup.style.minWidth = `${Math.round(Math.min(Math.max(tr.width, 140), 260))}px`;

    const onPointerDown = (ev: PointerEvent): void => {
      const target = ev.target as Node | null;
      if (!target) return;
      if (popup.contains(target) || trigger.contains(target)) return;
      closeSelectMenu(false);
    };
    const onResize = (): void => closeSelectMenu(false);
    const onBlur = (): void => closeSelectMenu(false);
    const onScroll = (ev: Event): void => {
      const target = ev.target as Node | null;
      if (target && popup.contains(target)) return;
      closeSelectMenu(false);
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("resize", onResize);
    window.addEventListener("blur", onBlur);
    document.addEventListener("scroll", onScroll, true);
    selectMenuSession = {
      trigger,
      popup,
      cleanup: () => {
        document.removeEventListener("pointerdown", onPointerDown, true);
        window.removeEventListener("resize", onResize);
        window.removeEventListener("blur", onBlur);
        document.removeEventListener("scroll", onScroll, true);
      },
    };
    trigger.setAttribute("aria-expanded", "true");
    trigger.setAttribute("aria-controls", popupId);

    const enabled = enabledIdx();
    let initial = activeIndex;
    if (direction < 0 && enabled.length > 0) {
      const pos = enabled.indexOf(activeIndex);
      const picked = pos >= 0 ? enabled[(pos - 1 + enabled.length) % enabled.length] : enabled[enabled.length - 1];
      if (picked !== undefined) initial = picked;
    } else if (!enabled.includes(initial) && enabled.length > 0) {
      const first = enabled[0];
      if (first !== undefined) initial = first;
    }
    focusRow(initial);
  };

  trigger.addEventListener("click", () => open(1));
  trigger.addEventListener("keydown", (ev) => {
    if (ev.key === "ArrowDown" || ev.key === "ArrowUp") {
      ev.preventDefault();
      open(ev.key === "ArrowUp" ? -1 : 1);
    }
  });

  return el(
    "div",
    {
      class: `gobp-select-wrap${opts.full ? " full" : ""}${opts.sm ? " sm" : ""}${opts.className ? ` ${opts.className}` : ""}`,
    },
    [select, trigger],
  );
}

function makeTag(text: string, tone: "neutral" | "info" | "danger" | "warning" | "success"): HTMLElement {
  return el("span", { class: `gobp-tag ${tone}` }, [text]);
}

function escapeAttrValue(raw: string): string {
  return raw.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
}

function captureFocusKey(container: HTMLElement | null): string | null {
  if (!container) return null;
  const active = document.activeElement as HTMLElement | null;
  if (!active || !container.contains(active)) return null;
  const key = active.dataset?.focusKey;
  return typeof key === "string" && key.length > 0 ? key : null;
}

function restoreFocusKey(container: HTMLElement | null, key: string | null): boolean {
  if (!container || !key) return false;
  const target = container.querySelector<HTMLElement>(`[data-focus-key="${escapeAttrValue(key)}"]`);
  if (!target) return false;
  if (target.hasAttribute("disabled")) return false;
  target.focus();
  return true;
}

function isWideLayout(): boolean {
  return typeof window.matchMedia === "function" && window.matchMedia("(min-width: 860px)").matches;
}

function shortId(id: string): string {
  return id.length > 8 ? id.slice(0, 8) : id;
}

function nodeRole(node: CompactNode): string {
  return node.role ?? (node.kind === "orchestrator" ? "Root Orchestrator" : node.typeName);
}

function scopeTypeForNode(node: CompactNode): ReviewScopeType {
  if (node.kind === "orchestrator") return "session";
  if (node.kind === "sub-orchestrator") return "orchestrator";
  return "subagent";
}

const RESERVED_ROLE_TOKENS = new Set(["general", "general session", "session", "all", "root"]);

function isReservedRoleToken(raw: string): boolean {
  const lower = raw.trim().toLowerCase();
  return RESERVED_ROLE_TOKENS.has(lower) || /^spawn-new\s*:/i.test(lower);
}

function isSafeFileUri(uri?: string): boolean {
  if (!uri || !uri.startsWith("file:///")) return false;
  if (/[\x00-\x1f\x7f?#]/.test(uri)) return false;
  const lower = uri.toLowerCase();
  if (lower.includes("/../") || lower.endsWith("/..") || lower.includes("%2e%2e")) return false;
  return true;
}

function formatTime(iso?: string): string {
  if (!iso) return "—";
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return iso;
  try {
    return new Date(ms).toLocaleTimeString([], {
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      timeZoneName: "short",
    });
  } catch {
    return `${new Date(ms).toISOString().slice(11, 19)} UTC`;
  }
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KiB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MiB`;
}

function formatNumber(n: number): string {
  return Number.isInteger(n) ? String(n) : String(Math.round(n * 100) / 100);
}

function stripKnownTargetPrefix(text: string, currentTargetToken?: string): string {
  const trimmed = text.trimStart();
  // Always strip explicit slash-command + bracket
  if (/^\/(?:oma-orchestration|reply-agent)\s+[\[{]/i.test(trimmed)) {
    const withoutCmd = trimmed.replace(/^\/(?:oma-orchestration|reply-agent)\s+/i, "");
    return stripLeadingBracketToken(withoutCmd);
  }
  // Only strip bare leading bracket if it matches the currently bound target token
  if (currentTargetToken && trimmed.startsWith(currentTargetToken)) {
    return trimmed.slice(currentTargetToken.length).trimStart();
  }
  // Never strip user priority tags like `[P0]` when no slash command precedes them!
  return text.trimStart();
}

function stripLeadingBracketToken(rem: string): string {
  const first = rem[0];
  if (first === "[" || first === "{") {
    const close = first === "[" ? "]" : "}";
    let depth = 0;
    let escaped = false;
    for (let i = 0; i < rem.length; i++) {
      const ch = rem[i]!;
      if (escaped) {
        escaped = false;
        continue;
      }
      if (ch === "\\") {
        escaped = true;
        continue;
      }
      if (ch === first) depth++;
      else if (ch === close) {
        depth--;
        if (depth === 0) {
          return rem.slice(i + 1).trimStart();
        }
      }
    }
  }
  return rem;
}

async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fall through to execCommand fallback
  }
  const prevFocused = document.activeElement as HTMLElement | null;
  let ta: HTMLTextAreaElement | null = null;
  try {
    ta = document.createElement("textarea");
    ta.value = text;
    ta.setAttribute("readonly", "true");
    ta.style.position = "fixed";
    ta.style.top = "-9999px";
    ta.style.left = "-9999px";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    return document.execCommand("copy");
  } catch {
    return false;
  } finally {
    ta?.remove();
    prevFocused?.focus?.();
  }
}

// ---------------------------------------------------------------------------
// Application State
// ---------------------------------------------------------------------------

const state = {
  connected: false,
  hydratedFromToolResult: false,
  capabilities: {} as HostCapabilitiesLike,
  tab: "orchestrators" as TabId,
  lastRouteView: null as PanelView | null,
  sessions: [] as SessionSummary[],
  activeSessionId: null as string | null,
  tree: null as SessionTreePayload | null,
  nodeIndex: new Map<string, CompactNode>(),
  collapsedNodes: new Set<string>(),
  selectedNodeId: null as string | null,
  focusedTreeNodeId: null as string | null,
  showShortcuts: false,
  toolInputReceived: false,
  undoDeleted: null as { item: BacklogItem; timer: ReturnType<typeof setTimeout> } | null,

  treeRequestId: 0,
  inFlightBacklogIds: new Set<string>(),
  reviewSummaryByScopeId: {} as Record<string, { hasOwnOverride?: boolean; preset?: string }>,

  // Filters
  treeSearch: "",
  treeStatusFilter: "all" as StatusFilter,
  backlogFilter: "all" as BacklogFilterPill,
  backlogTagFilter: "",
  backlogSearch: "",
  expandedBacklogActionsId: null as string | null,

  // Backlog data
  backlogItems: [] as BacklogItem[],
  allTags: [] as string[],
  pendingDeleteId: null as string | null,
  pendingDeleteTimer: undefined as ReturnType<typeof setTimeout> | undefined,
  pendingResendId: null as string | null,
  pendingResendTimer: undefined as ReturnType<typeof setTimeout> | undefined,
  backupPanelOpen: false,
  backupTab: "export" as "export" | "import",
  backupRequestId: 0,
  backupInFlight: false,
  backupMerging: false,
  backupExportText: "",
  backupImportText: "",
  backupPreviewSummary: "",
  backupPreviewErrors: [] as string[],
  backupCanMerge: false,

  // Stall diagnostics
  stallSummary: null as StallSummary | null,
  stallAudit: null as StallAuditReport | null,
  stallAuditSessionId: null as string | null,
  stallAuditLoading: false,
  stallAuditError: null as string | null,
  stallSpawnScope: "nested-sub-orchestrator" as "nested-sub-orchestrator" | "new-session",
  stallTaxonomyOpen: false,
  stallRecoveryInFlight: false,
  lastStallTriggerId: null as string | null,

  // Unified Inspector
  inspector: {
    open: false,
    tab: "proof" as InspectorTab,
    nodeId: null as string | null,
    focusStallNodeId: null as string | null,
  },
  proofLoading: false,
  proofPacket: null as MetadataProofPacket | null,
  proofNodeId: null as string | null,
  proofError: null as string | null,

  // Policy editor
  policyTarget: null as PolicyTarget | null,
  policyData: null as ReviewPolicyData | null,
  policySessionId: null as string | null,
  policyLoading: false,
  policyError: null as string | null,
  policyEditingKey: null as string | null,
  policyDraft: null as PolicyDraft | null,
  policyDirty: false,
  policyOwnOverride: false,
  policySaving: false,
  policyResetting: false,
  policyAllowedTypesText: "",
  policyGroups: {
    ralph: true,
    qa: true,
    gates: false,
    spawn: false,
    custom: false,
    notes: false,
  } as Record<PolicyGroupKey, boolean>,

  // Backlog editor
  editingBacklogOpen: false,
  editor: {
    id: undefined as string | undefined,
    kind: "prompt" as "prompt" | "note",
    status: "draft" as "draft" | "held" | "sent",
    sentAt: undefined as string | undefined,
    title: "",
    body: "",
    tagsText: "",
    dispatchMode: "existing" as "existing" | "spawn-new-orchestrator",
    newOrchestratorRole: "",
    spawnScope: "nested-sub-orchestrator" as "nested-sub-orchestrator" | "new-session",
    recipient: { mode: "general" } as BacklogRecipient,
  },

  // Bottom quick-composer
  composer: {
    slashPrefix: "/oma-orchestration" as "/oma-orchestration" | "/reply-agent" | "",
    dispatchMode: "existing" as "existing" | "spawn-new-orchestrator",
    newOrchestratorRole: "",
    spawnScope: "nested-sub-orchestrator" as "nested-sub-orchestrator" | "new-session",
    spawnPolicyPreset: "" as "" | PresetName,
    recipient: { mode: "general" } as BacklogRecipient,
    text: "",
  },

  banner: null as {
    tone: "info" | "success" | "warning" | "danger";
    text: string;
    actionLabel?: string;
    onAction?: () => void;
  } | null,
  bannerTimer: undefined as ReturnType<typeof setTimeout> | undefined,
};

let hostBridge: HostBridge | null = null;

function requireBridge(): HostBridge {
  if (!hostBridge) {
    throw new Error("Host bridge is not connected.");
  }
  return hostBridge;
}

let rootShell: HTMLElement | null = null;
let headerSlot: HTMLElement | null = null;
let shortcutsSlot: HTMLElement | null = null;
let bannerSlot: HTMLElement | null = null;
let mainSlot: HTMLElement | null = null;
let composerSlot: HTMLElement | null = null;
let inspectorSlot: HTMLElement | null = null;

let composerTextarea: HTMLTextAreaElement | null = null;
let composerTargetChipEl: HTMLElement | null = null;
let composerModeSlot: HTMLElement | null = null;
let composerSpawnSlot: HTMLElement | null = null;
let composerSendBtn: HTMLButtonElement | null = null;
let composerAttachBtn: HTMLButtonElement | null = null;
let composerCopyBtn: HTMLButtonElement | null = null;
let composerAc: AutocompleteController | null = null;
let editorBodyAc: AutocompleteController | null = null;
let editorRecipientAc: AutocompleteController | null = null;
let editorRecipientLabelEl: HTMLElement | null = null;
let editorClearRecBtn: HTMLButtonElement | null = null;
let backlogListSlot: HTMLElement | null = null;
let fallbackRefreshTimer: ReturnType<typeof setTimeout> | undefined;
let inspectorOpener: HTMLElement | null = null;

/** Request-ID guards for every async inspector loader (proof / policy / stalls). */
const inspectorGuards = new RequestGuardGroup<"proof" | "policy" | "stalls">(["proof", "policy", "stalls"]);

// ---------------------------------------------------------------------------
// Banner & capabilities
// ---------------------------------------------------------------------------

function setBanner(
  tone: "info" | "success" | "warning" | "danger",
  text: string,
  ttlMs = 4500,
  action?: { label: string; onAction: () => void },
): void {
  if (state.bannerTimer) {
    clearTimeout(state.bannerTimer);
    state.bannerTimer = undefined;
  }
  state.banner = {
    tone,
    text,
    ...(action ? { actionLabel: action.label, onAction: action.onAction } : {}),
  };
  renderBanner();
  if (ttlMs > 0) {
    state.bannerTimer = setTimeout(() => {
      state.banner = null;
      renderBanner();
    }, ttlMs);
  }
}

async function copyWithBanner(text: string, successMessage: string): Promise<void> {
  const ok = await copyText(text);
  setBanner(ok ? "success" : "danger", ok ? successMessage : "Copy failed.", 2400);
}

function canMessage(): boolean {
  return Boolean(state.capabilities?.message);
}

function canUpdateContext(): boolean {
  return Boolean(state.capabilities?.updateModelContext);
}

function canCallTools(): boolean {
  // Default true if connected and host didn't explicitly omit serverTools (some hosts pass `{}`)
  if (!state.connected) return false;
  return state.capabilities?.serverTools !== undefined || Object.keys(state.capabilities).length === 0;
}

// ---------------------------------------------------------------------------
// Single-flight lock for stall recovery / queue (blocks double clicks)
// ---------------------------------------------------------------------------

const stallRecoveryLock: SingleFlightLock = createSingleFlightLock((inFlight: boolean) => {
  state.stallRecoveryInFlight = inFlight;
  syncStallActionButtons();
});

function syncStallActionButtons(): void {
  const buttons = document.querySelectorAll<HTMLButtonElement>("[data-stall-action]");
  if (buttons.length === 0) return;
  const autoCount = state.stallAudit?.autoRecoverableCount ?? state.stallSummary?.autoRecoverableCount ?? 0;
  buttons.forEach((btn) => {
    const action = btn.dataset.stallAction;
    if (action === "spawn" || action === "queue") {
      btn.disabled = autoCount === 0 || state.stallRecoveryInFlight;
    } else {
      btn.disabled = state.stallRecoveryInFlight;
    }
    if (state.stallRecoveryInFlight) {
      btn.setAttribute("aria-busy", "true");
    } else {
      btn.removeAttribute("aria-busy");
    }
    if (action === "spawn") {
      const label = state.stallRecoveryInFlight
        ? "Working…"
        : canMessage()
          ? "Spawn Recovery + Debugger"
          : "Copy Recovery Directive";
      setBtnLabel(btn, label);
    } else if (action === "queue") {
      setBtnLabel(btn, state.stallRecoveryInFlight ? "Queueing…" : "Queue in Backlog");
    } else if (action === "spawn-one") {
      setBtnLabel(
        btn,
        state.stallRecoveryInFlight ? "Working…" : canMessage() ? "Debug & Resolve" : "Copy Recovery Directive",
      );
    }
  });
}

function setBtnLabel(btn: HTMLButtonElement, label: string): void {
  const span = btn.querySelector<HTMLElement>(".gobp-btn-label");
  if (span) {
    span.textContent = label;
  } else {
    btn.textContent = label;
  }
}

// ---------------------------------------------------------------------------
// Node index & autocomplete option helpers
// ---------------------------------------------------------------------------

function rebuildNodeIndex(root: CompactNode | null | undefined): void {
  state.nodeIndex.clear();
  if (!root) return;
  const visit = (node: CompactNode): void => {
    state.nodeIndex.set(node.conversationId, node);
    for (const child of node.children) {
      visit(child);
    }
  };
  visit(root);
}

function getNode(id: string | null | undefined): CompactNode | undefined {
  if (!id) return undefined;
  const exact = state.nodeIndex.get(id);
  if (exact) return exact;
  const lower = id.toLowerCase();
  for (const [key, node] of state.nodeIndex) {
    if (key.toLowerCase() === lower) return node;
  }
  return undefined;
}

function computeUniqueInsertLabel(node: CompactNode): string {
  const baseRole = node.role ?? (node.kind === "orchestrator" ? "Root Orchestrator" : node.typeName);
  let dupCount = 0;
  for (const other of state.nodeIndex.values()) {
    const otherRole = other.role ?? (other.kind === "orchestrator" ? "Root Orchestrator" : other.typeName);
    if (otherRole.toLowerCase() === baseRole.toLowerCase()) {
      dupCount++;
    }
  }
  // Disambiguate duplicate OR reserved roles (e.g. "general", "all", "spawn-new:...") using exact shortId
  if (dupCount > 1 || isReservedRoleToken(baseRole)) {
    return shortId(node.conversationId);
  }
  return escapeBracketToken(baseRole);
}

function getAutocompleteOptions(): AutocompleteOption[] {
  const options: AutocompleteOption[] = [];
  const roleCounts = new Map<string, number>();
  for (const node of state.nodeIndex.values()) {
    const baseRole = node.role ?? (node.kind === "orchestrator" ? "Root Orchestrator" : node.typeName);
    const key = baseRole.toLowerCase();
    roleCounts.set(key, (roleCounts.get(key) ?? 0) + 1);
  }

  for (const node of state.nodeIndex.values()) {
    const parent = node.parentConversationId ? state.nodeIndex.get(node.parentConversationId) : undefined;
    const baseRole = node.role ?? (node.kind === "orchestrator" ? "Root Orchestrator" : node.typeName);
    const needsShortId = (roleCounts.get(baseRole.toLowerCase()) ?? 0) > 1 || isReservedRoleToken(baseRole);
    const sId = shortId(node.conversationId);
    options.push({
      id: node.conversationId,
      insertLabel: needsShortId ? sId : escapeBracketToken(baseRole),
      role: needsShortId ? `${baseRole} #${sId}` : baseRole,
      typeName: node.typeName,
      shortId: sId,
      omaStatus: node.omaProof.status,
      liveStatus: node.liveStatus,
      ...(parent ? { parentRole: parent.role ?? parent.typeName } : {}),
    });
  }
  options.push({
    id: "__spawn_new__",
    insertLabel: "spawn-new: Sub-Orchestrator",
    role: "Spawn New Sub-Orchestrator",
    typeName: "spawn-new",
    shortId: "new",
    omaStatus: "workspace-registered",
    liveStatus: "idle",
    isSpecial: true,
    description: "Start a fresh nested sub-orchestrator",
  });
  options.push({
    id: "__general__",
    insertLabel: "general",
    role: "General Session",
    typeName: "session",
    shortId: "root",
    omaStatus: "custom-defined",
    liveStatus: "idle",
    isSpecial: true,
    description: "Route to the general root session",
  });
  return options;
}

function collectTags(items: readonly BacklogItem[]): string[] {
  const set = new Set<string>();
  for (const item of items) {
    for (const tag of item.tags) set.add(tag);
  }
  return Array.from(set).sort((a, b) => a.localeCompare(b));
}

// ---------------------------------------------------------------------------
// Policy helpers
// ---------------------------------------------------------------------------

function isPipelinePreset(value: unknown): value is ReviewPipelinePreset {
  return value === "fast-3-pass" || value === "custom";
}

function isPresetName(value: unknown): value is PresetName {
  return value === "fast-3-pass";
}

function normalizePolicy(raw: Partial<ReviewPolicyProperties> | null | undefined): ReviewPolicyProperties {
  const base = FALLBACK_REVIEW_POLICY;
  const p = raw ?? {};
  const r = p.ralphLoop ?? ({} as Partial<ReviewRalphLoopPolicy>);
  const q = p.qaPipeline ?? ({} as Partial<ReviewQaPipelinePolicy>);
  const g = p.gates ?? ({} as Partial<ReviewGatesPolicy>);
  const s = p.spawnPolicy ?? ({} as Partial<SpawnPolicyConfig>);
  const num = (v: unknown, fallback: number): number => (typeof v === "number" && Number.isFinite(v) ? v : fallback);
  const bool = (v: unknown, fallback: boolean): boolean => (typeof v === "boolean" ? v : fallback);
  const allowedModels: AllowedModelsPolicy =
    q.allowedModels === "gemini-only" || q.allowedModels === "inherit-session" || q.allowedModels === "custom"
      ? q.allowedModels
      : base.qaPipeline.allowedModels;
  const handoffRule: SpawnHandoffRule =
    s.handoffRule === "auto" ||
    s.handoffRule === "parent-relay-only" ||
    s.handoffRule === "human-gate-required" ||
    s.handoffRule === "deny"
      ? s.handoffRule
      : base.spawnPolicy.handoffRule;
  const custom: Record<string, CustomPropValue> = {};
  if (p.customProperties && typeof p.customProperties === "object") {
    for (const [k, v] of Object.entries(p.customProperties)) {
      if (typeof v === "string" || typeof v === "number" || typeof v === "boolean") custom[k] = v;
    }
  }
  return {
    enabled: bool(p.enabled, base.enabled),
    ralphLoop: {
      enabled: bool(r.enabled, base.ralphLoop.enabled),
      minRounds: num(r.minRounds, base.ralphLoop.minRounds),
      currentRound: num(r.currentRound, base.ralphLoop.currentRound),
      maxIterations: num(r.maxIterations, base.ralphLoop.maxIterations),
      requireUnanimousPass: bool(r.requireUnanimousPass, base.ralphLoop.requireUnanimousPass),
    },
    qaPipeline: {
      preset: isPipelinePreset(q.preset) ? q.preset : base.qaPipeline.preset,
      reviewers: Array.isArray(q.reviewers)
        ? q.reviewers.filter((x): x is string => typeof x === "string")
        : [...base.qaPipeline.reviewers],
      allowedModels,
      requireInlinePrReviews: bool(q.requireInlinePrReviews, base.qaPipeline.requireInlinePrReviews),
      requireVisualGate: bool(q.requireVisualGate, base.qaPipeline.requireVisualGate),
      requireTestsGreen: bool(q.requireTestsGreen, base.qaPipeline.requireTestsGreen),
      requireDesignerOnDevTeam: bool(q.requireDesignerOnDevTeam, base.qaPipeline.requireDesignerOnDevTeam),
      requireFrontendOnDevTeam: bool(q.requireFrontendOnDevTeam, base.qaPipeline.requireFrontendOnDevTeam),
    },
    gates: {
      failClosed: bool(g.failClosed, base.gates.failClosed),
      closeReopenLastCatch: bool(g.closeReopenLastCatch, base.gates.closeReopenLastCatch),
      minPassingScore: num(g.minPassingScore, base.gates.minPassingScore),
      goldenUiFreeze: bool(g.goldenUiFreeze, base.gates.goldenUiFreeze),
      autoSpawnStallDebugger: bool(g.autoSpawnStallDebugger, base.gates.autoSpawnStallDebugger),
    },
    spawnPolicy: {
      allowSpawnSubagents: bool(s.allowSpawnSubagents, base.spawnPolicy.allowSpawnSubagents),
      allowSpawnSubOrchestrators: bool(s.allowSpawnSubOrchestrators, base.spawnPolicy.allowSpawnSubOrchestrators),
      maxChildSubagents: num(s.maxChildSubagents, base.spawnPolicy.maxChildSubagents),
      maxNestingDepth: num(s.maxNestingDepth, base.spawnPolicy.maxNestingDepth),
      allowedAgentTypes: Array.isArray(s.allowedAgentTypes)
        ? s.allowedAgentTypes.filter((x): x is string => typeof x === "string")
        : [...base.spawnPolicy.allowedAgentTypes],
      handoffRule,
      requirePolicyInheritance: bool(s.requirePolicyInheritance, base.spawnPolicy.requirePolicyInheritance),
    },
    customProperties: custom,
    notes: typeof p.notes === "string" ? p.notes : "",
  };
}

function mergePolicyPatch(base: ReviewPolicyProperties, patch: ReviewPolicyPatch | undefined): ReviewPolicyProperties {
  if (!patch) return normalizePolicy(base);
  return normalizePolicy({
    enabled: patch.enabled ?? base.enabled,
    ralphLoop: { ...base.ralphLoop, ...(patch.ralphLoop ?? {}) },
    qaPipeline: { ...base.qaPipeline, ...(patch.qaPipeline ?? {}) },
    gates: { ...base.gates, ...(patch.gates ?? {}) },
    spawnPolicy: { ...base.spawnPolicy, ...(patch.spawnPolicy ?? {}) },
    customProperties: patch.customProperties ? { ...patch.customProperties } : base.customProperties,
    notes: patch.notes ?? base.notes,
  });
}

function normalizePolicyData(raw: Record<string, unknown>): ReviewPolicyData {
  const presetsRaw = raw.presets && typeof raw.presets === "object" ? (raw.presets as Record<string, unknown>) : {};
  const presets: Record<string, ReviewPolicyProperties> = {};
  for (const [k, v] of Object.entries(presetsRaw)) {
    if (v && typeof v === "object") presets[k] = normalizePolicy(v as Partial<ReviewPolicyProperties>);
  }
  const defaults = normalizePolicy(
    (raw.defaults && typeof raw.defaults === "object"
      ? raw.defaults
      : FALLBACK_REVIEW_POLICY) as Partial<ReviewPolicyProperties>,
  );
  const scopes =
    raw.scopes && typeof raw.scopes === "object" ? (raw.scopes as Record<string, ReviewSettingsRecord>) : {};
  const effectiveByScopeId =
    raw.effectiveByScopeId && typeof raw.effectiveByScopeId === "object"
      ? (raw.effectiveByScopeId as Record<string, ResolvedReviewSettings>)
      : {};
  return {
    sessionId: typeof raw.sessionId === "string" ? raw.sessionId : null,
    presets,
    defaults,
    scopes,
    effectiveByScopeId,
    truncated: Boolean(raw.truncated),
  };
}

function policyToDraft(p: ReviewPolicyProperties): PolicyDraft {
  return {
    enabled: p.enabled,
    ralphLoop: { ...p.ralphLoop },
    qaPipeline: { ...p.qaPipeline, reviewers: [...p.qaPipeline.reviewers] },
    gates: { ...p.gates },
    spawnPolicy: { ...p.spawnPolicy, allowedAgentTypes: [...p.spawnPolicy.allowedAgentTypes] },
    customProps: Object.entries(p.customProperties).map(([key, value]) => ({
      key,
      type: typeof value === "boolean" ? "boolean" : typeof value === "number" ? "number" : "string",
      value: typeof value === "boolean" ? (value ? "true" : "false") : String(value),
    })),
    notes: p.notes,
  };
}

function draftToPolicy(
  draft: PolicyDraft,
  allowedTypesText: string,
): { ok: true; policy: ReviewPolicyProperties } | { ok: false; error: string } {
  const intInRange = (raw: number, min: number, max: number, label: string): number | string => {
    if (!Number.isFinite(raw)) return `${label} must be a number.`;
    const rounded = Math.round(raw);
    if (rounded < min || rounded > max) return `${label} must be between ${min} and ${max}.`;
    return rounded;
  };
  const minRounds = intInRange(draft.ralphLoop.minRounds, 0, 50, "Min rounds");
  if (typeof minRounds === "string") return { ok: false, error: minRounds };
  const maxIterations = intInRange(draft.ralphLoop.maxIterations, 1, 500, "Max rounds");
  if (typeof maxIterations === "string") return { ok: false, error: maxIterations };
  if (minRounds > maxIterations) return { ok: false, error: "Min rounds cannot exceed Max rounds." };
  const currentRound = intInRange(draft.ralphLoop.currentRound, 0, 500, "Current round");
  if (typeof currentRound === "string") return { ok: false, error: currentRound };
  const maxChildSubagents = intInRange(draft.spawnPolicy.maxChildSubagents, 0, 50, "Max child subagents");
  if (typeof maxChildSubagents === "string") return { ok: false, error: maxChildSubagents };
  const maxNestingDepth = intInRange(draft.spawnPolicy.maxNestingDepth, 1, 6, "Max nesting depth");
  if (typeof maxNestingDepth === "string") return { ok: false, error: maxNestingDepth };
  if (!Number.isFinite(draft.gates.minPassingScore) || draft.gates.minPassingScore < 0 || draft.gates.minPassingScore > 10) {
    return { ok: false, error: "Minimum passing score must be between 0 and 10." };
  }
  const minPassingScore = Math.round(draft.gates.minPassingScore * 100) / 100;

  const reviewers: string[] = [];
  const seenReviewers = new Set<string>();
  for (const raw of draft.qaPipeline.reviewers) {
    const cleaned = raw.replace(/[\x00-\x1f\x7f]/g, "").trim().slice(0, 80);
    if (!cleaned) continue;
    const lower = cleaned.toLowerCase();
    if (seenReviewers.has(lower)) continue;
    seenReviewers.add(lower);
    reviewers.push(cleaned);
    if (reviewers.length >= 16) break;
  }

  const allowedAgentTypes: string[] = [];
  const seenTypes = new Set<string>();
  for (const raw of allowedTypesText.split(/[,\n]/)) {
    const cleaned = raw.replace(/[\x00-\x1f\x7f]/g, "").trim().slice(0, 80);
    if (!cleaned) continue;
    const lower = cleaned.toLowerCase();
    if (seenTypes.has(lower)) continue;
    seenTypes.add(lower);
    allowedAgentTypes.push(cleaned);
    if (allowedAgentTypes.length >= 32) break;
  }

  const customProperties: Record<string, CustomPropValue> = {};
  let propCount = 0;
  for (const row of draft.customProps) {
    const key = row.key.trim();
    const rawVal = row.value.trim();
    if (!key && !rawVal) continue;
    if (!key) return { ok: false, error: "Every custom property needs a key." };
    if (!CUSTOM_PROP_KEY_RE.test(key)) {
      return { ok: false, error: `Invalid custom property key "${key.slice(0, 24)}" (use letters, digits, ., _, -).` };
    }
    if (key === "__proto__" || key === "constructor" || key === "prototype") {
      return { ok: false, error: `Custom property key "${key}" is reserved.` };
    }
    if (Object.prototype.hasOwnProperty.call(customProperties, key)) {
      return { ok: false, error: `Duplicate custom property key "${key}".` };
    }
    propCount += 1;
    if (propCount > 32) return { ok: false, error: "Maximum 32 custom properties." };
    if (row.type === "boolean") {
      customProperties[key] = row.value === "false" ? false : true;
    } else if (row.type === "number") {
      const n = Number(rawVal);
      if (rawVal === "" || !Number.isFinite(n)) {
        return { ok: false, error: `Custom property "${key}" must be a finite number.` };
      }
      customProperties[key] = n;
    } else {
      customProperties[key] = row.value.replace(/[\x00-\x1f\x7f]/g, "").slice(0, 256);
    }
  }

  const preset: ReviewPipelinePreset = isPipelinePreset(draft.qaPipeline.preset) ? draft.qaPipeline.preset : "custom";
  const policy = normalizePolicy({
    enabled: draft.enabled,
    ralphLoop: {
      enabled: draft.ralphLoop.enabled,
      minRounds,
      currentRound,
      maxIterations,
      requireUnanimousPass: draft.ralphLoop.requireUnanimousPass,
    },
    qaPipeline: {
      ...draft.qaPipeline,
      preset,
      reviewers,
    },
    gates: {
      failClosed: draft.gates.failClosed,
      closeReopenLastCatch: draft.gates.closeReopenLastCatch,
      minPassingScore,
      goldenUiFreeze: draft.gates.goldenUiFreeze,
      autoSpawnStallDebugger: draft.gates.autoSpawnStallDebugger,
    },
    spawnPolicy: {
      ...draft.spawnPolicy,
      maxChildSubagents,
      maxNestingDepth,
      allowedAgentTypes,
    },
    customProperties,
    notes: draft.notes.replace(/[\x00-\x08\x0b-\x1f\x7f]/g, "").slice(0, 4096),
  });
  return { ok: true, policy };
}

function policyTargetForNode(nodeId: string | null): PolicyTarget {
  if (nodeId) {
    const node = getNode(nodeId);
    if (node) {
      return { scopeType: scopeTypeForNode(node), scopeId: node.conversationId, nodeId: node.conversationId };
    }
    return { scopeType: "session", scopeId: nodeId, nodeId: null };
  }
  const sessionScopeId = state.tree?.root.conversationId ?? state.activeSessionId;
  return { scopeType: "session", scopeId: sessionScopeId, nodeId: null };
}

function resolvePolicyForTarget(target: PolicyTarget): { effective: ReviewPolicyProperties; hasOwnOverride: boolean } {
  const data = state.policyData;
  if (!data || !target.scopeId) {
    return { effective: normalizePolicy(data?.defaults), hasOwnOverride: false };
  }
  const resolved = data.effectiveByScopeId?.[target.scopeId];
  if (resolved && resolved.effective) {
    return { effective: normalizePolicy(resolved.effective), hasOwnOverride: Boolean(resolved.hasOwnOverride) };
  }
  const own = data.scopes?.[`${target.scopeType}:${target.scopeId.toLowerCase()}`];
  return {
    effective: mergePolicyPatch(normalizePolicy(data.defaults), own?.overrides),
    hasOwnOverride: Boolean(own),
  };
}

function ensurePolicyDraftForTarget(opts: { force?: boolean } = {}): void {
  const target = state.policyTarget ?? policyTargetForNode(state.inspector.nodeId);
  if (!state.policyTarget) state.policyTarget = target;
  const key = `${target.scopeType}:${target.scopeId ?? ""}`;
  if (!opts.force && state.policyEditingKey === key && state.policyDraft) return;
  const resolved = resolvePolicyForTarget(target);
  state.policyEditingKey = key;
  state.policyOwnOverride = resolved.hasOwnOverride;
  state.policyDraft = policyToDraft(resolved.effective);
  state.policyAllowedTypesText = resolved.effective.spawnPolicy.allowedAgentTypes.join(", ");
  state.policyDirty = false;
}

function policyScopeSummary(target: PolicyTarget): string {
  if (target.nodeId) {
    const node = getNode(target.nodeId);
    if (node) return `${target.scopeType} · ${nodeRole(node)} (${shortId(node.conversationId)})`;
  }
  return target.scopeId ? `${target.scopeType} · ${shortId(target.scopeId)}` : target.scopeType;
}

function countPresetReviewersLabel(n: number): string {
  return `${n} reviewer${n === 1 ? "" : "s"}`;
}

// ---------------------------------------------------------------------------
// Server Tool Calls
// ---------------------------------------------------------------------------

async function callServerJson(name: string, args: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
  const res = await requireBridge().callServerTool({ name, arguments: args });
  if (res.isError) {
    const errText = res.content?.map((c) => c.text ?? "").join(" ").trim() || `${name} failed`;
    throw new Error(errText);
  }
  return (res.structuredContent ?? {}) as Record<string, unknown>;
}

// ---------------------------------------------------------------------------
// Inspector data reset / loaders (request-ID guarded)
// ---------------------------------------------------------------------------

function resetInspectorDataForSessionSwitch(): void {
  inspectorGuards.invalidateAll();
  state.proofLoading = false;
  state.proofPacket = null;
  state.proofNodeId = null;
  state.proofError = null;
  state.policyData = null;
  state.policySessionId = null;
  state.policyLoading = false;
  state.policyError = null;
  state.policyEditingKey = null;
  state.policyDraft = null;
  state.policyDirty = false;
  state.policyOwnOverride = false;
  state.policySaving = false;
  state.policyResetting = false;
  state.stallAudit = null;
  state.stallAuditSessionId = null;
  state.stallAuditLoading = false;
  state.stallAuditError = null;
  state.inspector.focusStallNodeId = null;
  if (state.inspector.nodeId && !state.nodeIndex.has(state.inspector.nodeId)) {
    state.inspector.nodeId = null;
    state.selectedNodeId = null;
  }
  state.policyTarget = policyTargetForNode(state.inspector.open ? state.inspector.nodeId : null);
  state.reviewSummaryByScopeId = {};
}

function syncInspectorDataForTab(tab: InspectorTab, force = false): void {
  if (!canCallTools()) return;
  if (tab === "proof") {
    if (state.inspector.open && state.inspector.nodeId) {
      const id = state.inspector.nodeId;
      if (state.proofNodeId !== id) {
        void loadProofForNode(id);
      }
    }
    return;
  }
  if (tab === "policy") {
    if (force || !state.policyData || state.policySessionId !== state.activeSessionId) {
      void loadPolicyData();
    }
    return;
  }
  if (tab === "stalls") {
    if (
      state.activeSessionId &&
      (force || state.stallAuditSessionId !== state.activeSessionId) &&
      !state.stallAuditLoading
    ) {
      void loadStallAudit();
    }
  }
}

async function loadProofForNode(nodeId: string): Promise<void> {
  const guard = inspectorGuards.get("proof");
  const reqId = guard.next();
  state.proofNodeId = nodeId;
  state.proofLoading = true;
  state.proofError = null;
  state.proofPacket = null;
  renderInspector(false);
  const sessionId = state.activeSessionId;
  if (!sessionId) {
    if (guard.isCurrent(reqId)) {
      state.proofLoading = false;
      state.proofError = "No active session selected.";
      renderInspector(false);
    }
    return;
  }
  try {
    const data = await callServerJson("app_get_agent_proof", {
      sessionId,
      conversationId: nodeId,
    });
    if (!guard.isCurrent(reqId)) return;
    state.proofPacket = (data.proof as MetadataProofPacket) ?? null;
    if (!state.proofPacket) {
      state.proofError = "Proof packet not found for this node.";
    }
  } catch (error) {
    if (!guard.isCurrent(reqId)) return;
    state.proofError = error instanceof Error ? error.message : "Failed to load proof packet";
  } finally {
    if (guard.isCurrent(reqId)) {
      state.proofLoading = false;
      renderInspector(false);
    }
  }
}

async function loadPolicyData(preferredFocusKey: string | null = null): Promise<void> {
  const guard = inspectorGuards.get("policy");
  const reqId = guard.next();
  const sessionIdAtRequest = state.activeSessionId;
  state.policyLoading = true;
  state.policyError = null;
  renderInspector(false);
  if (!sessionIdAtRequest) {
    if (guard.isCurrent(reqId)) {
      state.policyLoading = false;
      state.policyData = null;
      state.policySessionId = null;
      state.policyEditingKey = null;
      state.policyDraft = null;
      state.policyDirty = false;
      state.policyOwnOverride = false;
      state.policyTarget = policyTargetForNode(null);
      renderInspector(false, preferredFocusKey);
    }
    return;
  }
  try {
    const data = await callServerJson("app_get_review_settings", { sessionId: sessionIdAtRequest });
    if (!guard.isCurrent(reqId)) return;
    state.policyData = normalizePolicyData(data);
    state.policySessionId = sessionIdAtRequest;
    if (!state.policyTarget) state.policyTarget = policyTargetForNode(state.inspector.nodeId);
    ensurePolicyDraftForTarget({ force: true });
  } catch (error) {
    if (!guard.isCurrent(reqId)) return;
    state.policyError = error instanceof Error ? error.message : "Failed to load review settings";
  } finally {
    if (guard.isCurrent(reqId)) {
      state.policyLoading = false;
      renderInspector(false, preferredFocusKey);
    }
  }
}

async function loadStallAudit(preferredFocusKey: string | null = null): Promise<void> {
  const guard = inspectorGuards.get("stalls");
  const reqId = guard.next();
  const sessionId = state.activeSessionId;
  state.stallAuditLoading = true;
  state.stallAuditError = null;
  renderInspector(false);
  if (!sessionId) {
    if (guard.isCurrent(reqId)) {
      state.stallAuditLoading = false;
      state.stallAudit = null;
      state.stallAuditSessionId = null;
      state.stallAuditError = "No active session selected.";
      renderInspector(false, preferredFocusKey);
    }
    return;
  }
  try {
    const data = await callServerJson("app_detect_stalls", {
      sessionId,
      includeTaxonomy: true,
    });
    if (!guard.isCurrent(reqId)) return;
    const report = data as unknown as StallAuditReport;
    state.stallAudit = report;
    state.stallAuditSessionId = sessionId;
    if (report.summary) {
      state.stallSummary = report.summary;
    }
    renderHeader();
    renderMain();
  } catch (error) {
    if (!guard.isCurrent(reqId)) return;
    state.stallAuditError = error instanceof Error ? error.message : "Failed to run stall audit";
  } finally {
    if (guard.isCurrent(reqId)) {
      state.stallAuditLoading = false;
      renderInspector(false, preferredFocusKey);
    }
  }
}

// ---------------------------------------------------------------------------
// Payload application + entrypoint view routing
// ---------------------------------------------------------------------------

function applyToolPayload(sc: Record<string, unknown> | undefined): PanelRoute | null {
  if (!sc) return null;
  const route = resolvePanelRoute(sc);
  const prevSessionId = state.activeSessionId;

  if (Array.isArray(sc.sessions)) {
    state.sessions = sc.sessions as SessionSummary[];
  }
  if (typeof sc.activeSessionId === "string") {
    state.activeSessionId = sc.activeSessionId;
  } else if (sc.activeSessionId === null) {
    state.activeSessionId = null;
  }
  if (Array.isArray(sc.backlogItems)) {
    state.backlogItems = sc.backlogItems as BacklogItem[];
    state.allTags = collectTags(state.backlogItems);
  }
  if (sc.reviewSummaryByScopeId && typeof sc.reviewSummaryByScopeId === "object") {
    state.reviewSummaryByScopeId = sc.reviewSummaryByScopeId as Record<
      string,
      { hasOwnOverride?: boolean; preset?: string }
    >;
  }

  let treeReplaced = false;
  if (sc.tree === null) {
    state.tree = null;
    state.nodeIndex.clear();
    treeReplaced = true;
  } else if (sc.tree && typeof sc.tree === "object") {
    state.tree = sc.tree as SessionTreePayload;
    rebuildNodeIndex(state.tree.root);
    treeReplaced = true;
  }

  let incomingStall: StallSummary | null | undefined = undefined;
  if (Object.prototype.hasOwnProperty.call(sc, "stallSummary")) {
    const raw = sc.stallSummary;
    incomingStall = raw && typeof raw === "object" ? (raw as StallSummary) : null;
  }
  state.stallSummary = reconcileStallSummary({
    previousSessionId: prevSessionId,
    nextSessionId: state.activeSessionId,
    currentSummary: state.stallSummary,
    incomingSummary: incomingStall,
    treeReplaced,
  });

  if (prevSessionId !== state.activeSessionId) {
    state.collapsedNodes.clear();
    resetInspectorDataForSessionSwitch();
  }
  return route;
}

function handlePanelRoute(route: PanelRoute | null): void {
  if (!route) return;
  state.lastRouteView = route.view;
  state.tab = tabForView(route.view);
  renderHeader();
  renderMain();

  if (route.view === "review-policy") {
    let target: PolicyTarget;
    if (route.focusScopeId) {
      const node = getNode(route.focusScopeId);
      if (node) {
        target = { scopeType: scopeTypeForNode(node), scopeId: node.conversationId, nodeId: node.conversationId };
      } else if (state.tree?.root.conversationId === route.focusScopeId || state.activeSessionId === route.focusScopeId) {
        target = { scopeType: "session", scopeId: route.focusScopeId, nodeId: null };
      } else {
        setBanner(
          "info",
          `Scope ${shortId(route.focusScopeId)} is not in the active session; showing session policy.`,
          4500,
        );
        target = policyTargetForNode(null);
      }
    } else {
      target = policyTargetForNode(null);
    }
    openInspector({ tab: "policy", nodeId: target.nodeId, policyTarget: target, forceReload: true });
    return;
  }

  if (route.view === "stalled") {
    openInspector({ tab: "stalls", nodeId: null, focusStallNodeId: null, forceReload: true });
    return;
  }

  // agents | backlog -> show the list; slide-over inspector closes, docked inspector shows session overview
  if (state.inspector.open) {
    closeInspector({ restoreFocus: false });
  } else {
    if (isWideLayout()) {
      state.policyTarget = policyTargetForNode(null);
      ensurePolicyDraftForTarget({ force: true });
      syncInspectorDataForTab(state.inspector.tab);
    }
    renderInspector(false);
  }
}

// ---------------------------------------------------------------------------
// Session tree refresh
// ---------------------------------------------------------------------------

async function refreshSessionsAndTree(requestedSessionId?: string): Promise<void> {
  if (!canCallTools()) return;
  const reqId = ++state.treeRequestId;
  try {
    const sessData = await callServerJson("app_list_sessions", { limit: 100 });
    if (reqId !== state.treeRequestId) return;
    if (Array.isArray(sessData.sessions)) {
      state.sessions = sessData.sessions as SessionSummary[];
    }
    const targetSessionId = requestedSessionId ?? state.activeSessionId ?? state.sessions[0]?.sessionId ?? undefined;
    const prevSessionId = state.activeSessionId;
    if (targetSessionId) {
      const treeData = await callServerJson("app_get_session_tree", { sessionId: targetSessionId });
      if (reqId !== state.treeRequestId) return;
      state.activeSessionId = (treeData.activeSessionId as string | null) ?? targetSessionId;
      state.tree = (treeData.tree as SessionTreePayload | null) ?? null;
      rebuildNodeIndex(state.tree?.root);
      let incoming: StallSummary | null | undefined = undefined;
      if (Object.prototype.hasOwnProperty.call(treeData, "stallSummary")) {
        const raw = treeData.stallSummary;
        incoming = raw && typeof raw === "object" ? (raw as StallSummary) : null;
      }
      state.stallSummary = reconcileStallSummary({
        previousSessionId: prevSessionId,
        nextSessionId: state.activeSessionId,
        currentSummary: state.stallSummary,
        incomingSummary: incoming,
        treeReplaced: true,
      });
      if (treeData.reviewSummaryByScopeId && typeof treeData.reviewSummaryByScopeId === "object") {
        state.reviewSummaryByScopeId = treeData.reviewSummaryByScopeId as Record<
          string,
          { hasOwnOverride?: boolean; preset?: string }
        >;
      }
      if (prevSessionId !== state.activeSessionId) {
        state.collapsedNodes.clear();
        resetInspectorDataForSessionSwitch();
        state.policyTarget = policyTargetForNode(state.inspector.open ? state.inspector.nodeId : null);
        ensurePolicyDraftForTarget({ force: true });
      }
      renderHeader();
      renderMain();
      renderComposerTargetChip();
      if (state.inspector.open || isWideLayout()) {
        syncInspectorDataForTab(state.inspector.tab);
        renderInspector(false);
      } else {
        renderInspector(false);
      }
    } else {
      state.activeSessionId = null;
      state.tree = null;
      state.stallSummary = null;
      state.nodeIndex.clear();
      resetInspectorDataForSessionSwitch();
      renderHeader();
      renderMain();
      renderComposerTargetChip();
      renderInspector(false);
    }
  } catch (error) {
    if (reqId !== state.treeRequestId) return;
    setBanner("danger", error instanceof Error ? error.message : "Failed to load sessions");
  }
}

async function refreshBacklog(): Promise<void> {
  if (!canCallTools()) return;
  try {
    const data = await callServerJson("app_list_backlog");
    if (Array.isArray(data.items)) {
      state.backlogItems = data.items as BacklogItem[];
    }
    state.allTags = Array.isArray(data.allTags) ? (data.allTags as string[]) : collectTags(state.backlogItems);
    renderHeader();
    if (state.tab === "backlog") {
      if (state.editingBacklogOpen && backlogListSlot) {
        renderBacklogListOnly();
      } else {
        renderMain();
      }
    }
  } catch (error) {
    setBanner("danger", error instanceof Error ? error.message : "Failed to load backlog");
  }
}

// ---------------------------------------------------------------------------
// Unified Inspector open / close / tab switching
// ---------------------------------------------------------------------------

interface OpenInspectorOptions {
  tab?: InspectorTab;
  nodeId?: string | null;
  focusStallNodeId?: string | null;
  policyTarget?: PolicyTarget;
  triggerId?: string;
  opener?: HTMLElement | null;
  focusKey?: string | null;
  forceReload?: boolean;
}

function normalizePolicyTarget(target: PolicyTarget): PolicyTarget {
  return { scopeType: target.scopeType, scopeId: target.scopeId ?? null, nodeId: target.nodeId ?? null };
}

function openInspector(opts: OpenInspectorOptions = {}): void {
  const wasOpen = state.inspector.open;
  const active = document.activeElement as HTMLElement | null;
  if (!wasOpen) {
    if (opts.opener && opts.opener.isConnected) inspectorOpener = opts.opener;
    else if (opts.triggerId) {
      inspectorOpener = document.getElementById(opts.triggerId) ?? (active && active !== document.body ? active : null);
    } else if (active && active !== document.body && !inspectorSlot?.contains(active)) {
      inspectorOpener = active;
    } else {
      inspectorOpener = null;
    }
  }
  state.inspector.open = true;
  const nextTab = opts.tab ?? state.inspector.tab;
  state.inspector.tab = nextTab;
  if (opts.nodeId !== undefined) {
    state.inspector.nodeId = opts.nodeId;
    state.selectedNodeId = opts.nodeId;
  }
  if (opts.focusStallNodeId !== undefined) {
    state.inspector.focusStallNodeId = opts.focusStallNodeId;
  }
  if (opts.triggerId) state.lastStallTriggerId = opts.triggerId;
  if (opts.policyTarget) {
    state.policyTarget = normalizePolicyTarget(opts.policyTarget);
    if (state.policyTarget.nodeId) state.selectedNodeId = state.policyTarget.nodeId;
  }
  if (nextTab === "policy") {
    if (!opts.policyTarget && (!state.policyTarget || state.policyTarget.nodeId !== state.inspector.nodeId)) {
      state.policyTarget = policyTargetForNode(state.inspector.nodeId);
    }
    ensurePolicyDraftForTarget();
  }
  syncInspectorDataForTab(nextTab, opts.forceReload === true);
  renderMain();
  renderInspector(true, opts.focusKey ?? null);
}

function openProofForNode(nodeId: string, opener?: HTMLElement | null, focusKey?: string | null): void {
  openInspector({ tab: "proof", nodeId, opener: opener ?? null, focusKey: focusKey ?? null });
}

function openPolicyForNode(nodeId: string | null, opener?: HTMLElement | null): void {
  const target = policyTargetForNode(nodeId);
  openInspector({
    tab: "policy",
    nodeId: target.nodeId,
    policyTarget: target,
    opener: opener ?? null,
  });
}

function openPolicyForSession(opener?: HTMLElement | null): void {
  const target = policyTargetForNode(null);
  openInspector({
    tab: "policy",
    nodeId: null,
    policyTarget: target,
    opener: opener ?? null,
    focusKey: isWideLayout() ? "inspector-tab-policy" : null,
  });
}

function openStallInspector(opts: { nodeId?: string | null; focusStallNodeId?: string | null; triggerId?: string; opener?: HTMLElement | null } = {}): void {
  openInspector({
    tab: "stalls",
    ...(opts.nodeId !== undefined ? { nodeId: opts.nodeId } : {}),
    focusStallNodeId: opts.focusStallNodeId ?? null,
    ...(opts.triggerId ? { triggerId: opts.triggerId } : {}),
    opener: opts.opener ?? null,
  });
}

function switchInspectorTab(tab: InspectorTab, viaKeyboard = false): void {
  if (!state.inspector.open) {
    openInspector({ tab, focusKey: viaKeyboard ? `inspector-tab-${tab}` : null });
    return;
  }
  if (state.inspector.tab === tab) return;
  state.inspector.tab = tab;
  if (tab === "policy") {
    state.policyTarget = policyTargetForNode(state.inspector.nodeId);
    ensurePolicyDraftForTarget();
  }
  if (tab !== "stalls") state.inspector.focusStallNodeId = null;
  const force = tab === "stalls" || (tab === "policy" && !state.policyDirty);
  syncInspectorDataForTab(tab, force);
  if (tab === "policy" && force) ensurePolicyDraftForTarget();
  renderInspector(false, viaKeyboard ? `inspector-tab-${tab}` : null);
}

function closeInspector(opts: { restoreFocus?: boolean } = {}): void {
  const restore = opts.restoreFocus !== false;
  const wasOpen = state.inspector.open;
  if (!wasOpen && !state.selectedNodeId) return;
  const prevNodeId = state.inspector.nodeId;
  const prevTrigger = state.lastStallTriggerId;
  inspectorGuards.invalidateAll();
  state.inspector.open = false;
  state.inspector.nodeId = null;
  state.inspector.focusStallNodeId = null;
  state.selectedNodeId = null;
  state.lastStallTriggerId = null;
  state.proofLoading = false;
  state.stallAuditLoading = false;
  state.policyTarget = policyTargetForNode(null);
  if (isWideLayout()) {
    ensurePolicyDraftForTarget({ force: true });
    syncInspectorDataForTab(state.inspector.tab);
  }
  renderMain();
  renderInspector(false);
  if (restore && !isWideLayout()) {
    const wideTarget = resolveRestoreTarget<HTMLElement>(inspectorOpener, [
      () =>
        prevNodeId
          ? (mainSlot?.querySelector<HTMLElement>(`[data-node-id="${escapeAttrValue(prevNodeId)}"]`) ?? null)
          : null,
      () => (prevTrigger ? document.getElementById(prevTrigger) : null),
      () => document.getElementById("gobp-inspector-policy-btn"),
      () => mainSlot?.querySelector<HTMLElement>('[role="treeitem"]') ?? null,
    ]);
    wideTarget?.focus();
  }
  inspectorOpener = null;
}

// ---------------------------------------------------------------------------
// Dispatch (`existing` vs `spawn-new-orchestrator`) + spawn policy binding
// ---------------------------------------------------------------------------

function presetLabel(preset: string): string {
  return isPipelinePreset(preset) ? PRESET_LABELS[preset] : preset;
}

async function bindSpawnPolicyToConversation(conversationId: string, preset: string): Promise<boolean> {
  if (!preset || !canCallTools()) return false;
  try {
    await callServerJson("app_upsert_review_settings", {
      scopeType: "session",
      scopeId: conversationId,
      preset,
    });
    state.reviewSummaryByScopeId[conversationId] = { hasOwnOverride: true, preset };
    return true;
  } catch (error) {
    setBanner(
      "warning",
      `Spawned, but could not bind ${presetLabel(preset)} policy: ${error instanceof Error ? error.message : String(error)}`,
      6000,
    );
    return false;
  }
}

async function dispatchMessage(opts: {
  text: string;
  spawnNewSession?: boolean;
  label: string;
  spawnPolicyPreset?: string;
}): Promise<{ ok: boolean; newConversationId?: string }> {
  if (!canMessage()) {
    const copied = await copyText(opts.text);
    setBanner(
      "warning",
      copied
        ? "Messaging is unavailable in this view (global sidebar). Copied prompt to clipboard."
        : "Messaging is unavailable in this view (global sidebar). Use Copy instead.",
      6000,
    );
    return { ok: false };
  }
  try {
    const params: {
      role: "user";
      content: Array<{ type: "text"; text: string }>;
      _meta?: Record<string, unknown>;
    } = {
      role: "user",
      content: [{ type: "text", text: opts.text }],
    };
    if (opts.spawnNewSession) {
      params._meta = { "com.google.antigravity/message": { target: "new" } };
    }
    const res = await requireBridge().sendMessage(params);
    if (res?.isError) {
      setBanner("danger", `Host rejected sending ${opts.label}.`);
      return { ok: false };
    }
    const meta = res?._meta?.["com.google.antigravity/message"] as { conversationId?: string } | undefined;
    const newId = typeof meta?.conversationId === "string" ? meta.conversationId : undefined;
    if (opts.spawnNewSession) {
      let policyNote = "";
      if (opts.spawnPolicyPreset && newId) {
        const bound = await bindSpawnPolicyToConversation(newId, opts.spawnPolicyPreset);
        if (bound) policyNote = ` with ${presetLabel(opts.spawnPolicyPreset)} policy`;
      }
      setBanner(
        "success",
        newId
          ? `Spawned new orchestrator conversation (${shortId(newId)})${policyNote}.`
          : "Spawned new orchestrator conversation.",
      );
    } else {
      setBanner("success", `Sent ${opts.label}.`);
    }
    return { ok: true, ...(newId ? { newConversationId: newId } : {}) };
  } catch (error) {
    setBanner("danger", error instanceof Error ? error.message : "Failed to send message");
    return { ok: false };
  }
}

async function attachToContext(label: string, text: string): Promise<void> {
  if (!canUpdateContext()) {
    setBanner("warning", "Context attachment is unavailable in this view (global sidebar).");
    return;
  }
  try {
    await requireBridge().updateModelContext({
      content: [
        {
          type: "text",
          text,
          _meta: { "com.google.antigravity/ui": { label } },
        },
      ],
    });
    setBanner("success", `Attached "${label}" to your next message.`);
  } catch (error) {
    setBanner("danger", error instanceof Error ? error.message : "Failed to attach context");
  }
}

// ---------------------------------------------------------------------------
// Actions binding tree nodes -> composer / backlog / inspector
// ---------------------------------------------------------------------------

function targetNodeInComposer(node: CompactNode): void {
  const role = nodeRole(node);
  const insertLabel = computeUniqueInsertLabel(node);
  const syntaxToken = `[${insertLabel}]`;
  const previousToken = state.composer.recipient.mode === "target" ? state.composer.recipient.syntaxToken : undefined;
  state.composer.dispatchMode = "existing";
  state.composer.recipient = {
    mode: "target",
    conversationId: node.conversationId,
    role,
    typeName: node.typeName,
    syntaxToken,
  };
  const prefix = state.composer.slashPrefix || "/oma-orchestration";
  state.composer.slashPrefix = prefix as "/oma-orchestration" | "/reply-agent";
  if (composerTextarea) {
    const existingBody = stripKnownTargetPrefix(composerTextarea.value, previousToken);
    composerTextarea.value = `${prefix} ${syntaxToken} ${existingBody}`;
    state.composer.text = composerTextarea.value;
    autoresizeComposer();
    composerTextarea.focus();
    const len = composerTextarea.value.length;
    composerTextarea.setSelectionRange(len, len);
  }
  renderComposerHeaderControls();
  renderComposerTargetChip();
  setBanner("info", `Targeting ${role} (${shortId(node.conversationId)}).`, 2600);
}

function openNewBacklogForNode(node: CompactNode, kind: "prompt" | "note"): void {
  const role = nodeRole(node);
  const insertLabel = computeUniqueInsertLabel(node);
  state.tab = "backlog";
  state.editingBacklogOpen = true;
  state.expandedBacklogActionsId = null;
  state.editor = {
    id: undefined,
    kind,
    status: kind === "note" ? "held" : "draft",
    sentAt: undefined,
    title: kind === "note" ? `Note for ${role}` : `Prompt for ${role}`,
    body: "",
    tagsText: kind === "note" ? node.typeName : "",
    dispatchMode: "existing",
    newOrchestratorRole: "",
    spawnScope: "nested-sub-orchestrator",
    recipient: {
      mode: "target",
      conversationId: node.conversationId,
      role,
      typeName: node.typeName,
      syntaxToken: `[${insertLabel}]`,
    },
  };
  renderHeader();
  renderMain();
}

function openNewNoteForNode(node: CompactNode): void {
  openNewBacklogForNode(node, "note");
}

function startEditBacklogItem(item: BacklogItem): void {
  state.tab = "backlog";
  state.editingBacklogOpen = true;
  state.expandedBacklogActionsId = null;
  state.editor = {
    id: item.id,
    kind: item.kind,
    status: item.status, // preserve sent status cleanly!
    sentAt: item.sentAt,
    title: item.title,
    body: item.body,
    tagsText: item.tags.join(", "),
    dispatchMode: item.dispatchMode,
    newOrchestratorRole: item.newOrchestratorRole ?? "",
    spawnScope: item.spawnScope ?? "nested-sub-orchestrator",
    recipient: item.recipient,
  };
  renderHeader();
  renderMain();
}

async function openTranscriptInAuxPane(uri: string): Promise<void> {
  if (!isSafeFileUri(uri)) {
    setBanner("warning", "Transcript URI is missing or invalid; cannot open in fileView.");
    return;
  }
  try {
    const result: HostRequestResultLike | undefined = await requireBridge().request(
      {
        method: "com.google.antigravity/toggle-aux-pane",
        params: { tabType: "fileView", uri },
      },
      toggleAuxPaneResultSchema,
    );
    if (result?.isError) {
      setBanner("warning", "Host could not open fileView here (global view or restricted path). Use Copy URI.");
    } else {
      setBanner("success", "Opened transcript in side pane.");
    }
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    if (msg.includes("-32601") || /method not found/i.test(msg)) {
      setBanner("warning", "Host does not support toggle-aux-pane. Use Copy URI to open manually.");
    } else {
      setBanner("warning", `Could not open transcript: ${msg}`);
    }
  }
}

// ---------------------------------------------------------------------------
// Per-row overflow menu (modeled on the native Antigravity context menu)
// ---------------------------------------------------------------------------

interface MenuEntry {
  label?: string;
  icon?: IconName;
  danger?: boolean;
  warning?: boolean;
  disabled?: boolean;
  separator?: boolean;
  children?: MenuEntry[];
  onSelect?: (anchor: HTMLElement) => void;
}

interface RowMenuSession {
  anchor: HTMLElement;
  popups: HTMLElement[];
  levels: MenuEntry[][];
  parentItems: HTMLElement[];
  listeners: Array<() => void>;
}

let rowMenuSession: RowMenuSession | null = null;

function getMenuItems(popup: HTMLElement): HTMLButtonElement[] {
  return Array.from(popup.querySelectorAll<HTMLButtonElement>(".gobp-menu-item:not(:disabled)"));
}

function removeRowMenu(restoreFocus: boolean): void {
  const session = rowMenuSession;
  if (!session) return;
  rowMenuSession = null;
  for (const popup of session.popups) popup.remove();
  for (const off of session.listeners) off();
  session.anchor.setAttribute("aria-expanded", "false");
  if (restoreFocus && session.anchor.isConnected) session.anchor.focus();
}

function closeRowMenu(restoreFocus = true): void {
  removeRowMenu(restoreFocus);
}

function closeMenusFromLevel(session: RowMenuSession, fromLevel: number): void {
  while (session.popups.length > fromLevel) {
    session.popups.pop()?.remove();
  }
  session.levels.length = Math.min(session.levels.length, fromLevel);
  session.parentItems.length = Math.min(session.parentItems.length, Math.max(0, fromLevel - 1));
  for (const popup of session.popups) popup.hidden = false;
  const top = session.popups[session.popups.length - 1];
  if (top) {
    for (const item of Array.from(top.querySelectorAll<HTMLElement>('[aria-expanded="true"]'))) {
      item.setAttribute("aria-expanded", "false");
    }
  }
}

function positionMenuPopup(
  popup: HTMLElement,
  anchorRect: DOMRect,
  isSubmenu: boolean,
  session: RowMenuSession,
): boolean {
  const margin = 8;
  const width = popup.offsetWidth || 200;
  const height = popup.offsetHeight || 200;
  const maxLeft = Math.max(margin, window.innerWidth - width - margin);
  let left: number;
  let top: number;
  if (!isSubmenu) {
    left = Math.min(Math.max(margin, anchorRect.right - width), maxLeft);
    top = anchorRect.bottom + 4;
    if (top + height > window.innerHeight - margin) {
      const above = anchorRect.top - height - 4;
      top = above >= margin ? above : Math.max(margin, window.innerHeight - height - margin);
    }
    popup.style.left = `${Math.round(left)}px`;
    popup.style.top = `${Math.round(top)}px`;
    return true;
  }
  const parentPopup = session.popups[session.popups.length - 2];
  const rightLeft = anchorRect.right + 2;
  const leftLeft = anchorRect.left - width - 2;
  let placedSideways = true;
  if (rightLeft + width <= window.innerWidth - margin) {
    left = rightLeft;
  } else if (leftLeft >= margin) {
    left = leftLeft;
  } else {
    placedSideways = false;
    const baseLeft = parentPopup ? parentPopup.getBoundingClientRect().left : anchorRect.left;
    left = Math.min(Math.max(margin, baseLeft), maxLeft);
  }
  top = Math.min(Math.max(margin, anchorRect.top - 4), Math.max(margin, window.innerHeight - height - margin));
  popup.style.left = `${Math.round(left)}px`;
  popup.style.top = `${Math.round(top)}px`;
  return placedSideways;
}

function openSubmenu(session: RowMenuSession, parentItem: HTMLElement, entry: MenuEntry, level: number): void {
  if (!entry.children || entry.children.length === 0) return;
  if (session.popups[level + 1] && session.parentItems[level] === parentItem) return;
  closeMenusFromLevel(session, level + 1);
  const popup = buildMenuPopup(session, entry.children, level + 1);
  document.body.appendChild(popup);
  session.popups.push(popup);
  session.levels.push(entry.children);
  session.parentItems[level] = parentItem;
  parentItem.setAttribute("aria-expanded", "true");
  const parentPopup = session.popups[level];
  const parentRect = parentPopup ? parentPopup.getBoundingClientRect() : null;
  const placedSideways = positionMenuPopup(popup, parentItem.getBoundingClientRect(), true, session);
  if (!placedSideways && parentPopup && parentRect) {
    // Narrow viewport (<= ~420px side pane): no room for a side-by-side submenu.
    // Drill into the submenu in place of the parent sheet, with a Back row for pointer users.
    parentPopup.hidden = true;
    const backItem = el(
      "button",
      { class: "gobp-menu-item gobp-menu-back", type: "button", role: "menuitem", tabindex: "-1" },
      [
        el("span", { class: "gobp-menu-icon" }, [svgIcon("chevronRight", 16)]),
        el("span", { class: "gobp-menu-label" }, ["Back"]),
      ],
    );
    backItem.addEventListener("click", (ev) => {
      ev.stopPropagation();
      parentItem.setAttribute("aria-expanded", "false");
      closeMenusFromLevel(session, level + 1);
      parentItem.focus();
    });
    popup.insertBefore(el("div", { class: "gobp-menu-sep", role: "separator" }), popup.firstChild);
    popup.insertBefore(backItem, popup.firstChild);
    const margin = 8;
    const width = popup.offsetWidth || 200;
    const height = popup.offsetHeight || 200;
    const left = Math.min(Math.max(margin, parentRect.left), Math.max(margin, window.innerWidth - width - margin));
    const top = Math.min(Math.max(margin, parentRect.top), Math.max(margin, window.innerHeight - height - margin));
    popup.style.left = `${Math.round(left)}px`;
    popup.style.top = `${Math.round(top)}px`;
  }
  popup.addEventListener("keydown", (ev) => handleMenuKeydown(ev, session, level + 1));
  const items = getMenuItems(popup);
  (placedSideways ? items[0] : items[1] ?? items[0])?.focus();
}

function buildMenuPopup(session: RowMenuSession, entries: MenuEntry[], level: number): HTMLElement {
  const popup = el("div", { class: "gobp-menu", role: "menu", tabindex: "-1" });
  entries.forEach((entry, entryIndex) => {
    if (entry.separator) {
      popup.appendChild(el("div", { class: "gobp-menu-sep", role: "separator" }));
      return;
    }
    const hasChildren = Boolean(entry.children && entry.children.length > 0);
    const cls = `gobp-menu-item${entry.danger ? " danger" : ""}${entry.warning ? " warning" : ""}`;
    const item = el(
      "button",
      {
        class: cls,
        type: "button",
        role: "menuitem",
        tabindex: "-1",
        disabled: entry.disabled,
        "data-entry-index": String(entryIndex),
        "aria-haspopup": hasChildren ? "menu" : undefined,
        "aria-expanded": hasChildren ? "false" : undefined,
      },
      [
        el("span", { class: "gobp-menu-icon" }, [entry.icon ? svgIcon(entry.icon, 16) : null]),
        el("span", { class: "gobp-menu-label" }, [entry.label ?? ""]),
        hasChildren ? el("span", { class: "gobp-menu-chevron" }, [svgIcon("chevronRight", 14)]) : null,
      ],
    );
    item.addEventListener("click", (ev) => {
      ev.stopPropagation();
      if (entry.disabled) return;
      if (hasChildren) {
        openSubmenu(session, item, entry, level);
        return;
      }
      const anchor = session.anchor;
      removeRowMenu(false);
      entry.onSelect?.(anchor);
    });
    if (hasChildren) {
      item.addEventListener("mouseenter", () => openSubmenu(session, item, entry, level));
    } else {
      item.addEventListener("mouseenter", () => {
        closeMenusFromLevel(session, level + 1);
        const stale = popup.querySelector<HTMLElement>('[aria-expanded="true"]');
        stale?.setAttribute("aria-expanded", "false");
      });
    }
    popup.appendChild(item);
  });
  return popup;
}

function handleMenuKeydown(ev: KeyboardEvent, session: RowMenuSession, level: number): void {
  const popup = session.popups[level];
  if (!popup) return;
  const items = getMenuItems(popup);
  if (items.length === 0) {
    if (ev.key === "Escape") {
      ev.preventDefault();
      ev.stopPropagation();
      removeRowMenu(true);
    }
    return;
  }
  const current = document.activeElement as HTMLElement | null;
  const idx = current ? items.indexOf(current as HTMLButtonElement) : -1;
  if (ev.key === "ArrowDown") {
    ev.preventDefault();
    items[(idx + 1 + items.length) % items.length]?.focus();
  } else if (ev.key === "ArrowUp") {
    ev.preventDefault();
    items[(idx - 1 + items.length) % items.length]?.focus();
  } else if (ev.key === "Home") {
    ev.preventDefault();
    items[0]?.focus();
  } else if (ev.key === "End") {
    ev.preventDefault();
    items[items.length - 1]?.focus();
  } else if (ev.key === "ArrowRight") {
    const item = idx >= 0 ? items[idx] : undefined;
    if (item && item.getAttribute("aria-haspopup") === "menu") {
      ev.preventDefault();
      const entryIdx = Number(item.dataset.entryIndex ?? "-1");
      const entry = session.levels[level]?.[entryIdx];
      if (entry) {
        openSubmenu(session, item, entry, level);
      }
    }
  } else if (ev.key === "ArrowLeft") {
    if (level > 0) {
      ev.preventDefault();
      const parentItem = session.parentItems[level - 1];
      parentItem?.setAttribute("aria-expanded", "false");
      closeMenusFromLevel(session, level);
      parentItem?.focus();
    }
  } else if (ev.key === "Escape") {
    ev.preventDefault();
    ev.stopPropagation();
    removeRowMenu(true);
  } else if (ev.key === "Tab") {
    ev.preventDefault();
    removeRowMenu(false);
  }
}

function openRowMenu(anchor: HTMLElement, entries: MenuEntry[]): void {
  removeRowMenu(false);
  anchor.setAttribute("aria-expanded", "true");
  const session: RowMenuSession = {
    anchor,
    popups: [],
    levels: [],
    parentItems: [],
    listeners: [],
  };
  rowMenuSession = session;
  const onPointerDown = (ev: PointerEvent): void => {
    const target = ev.target as Node | null;
    if (!target) return;
    if (session.popups.some((p) => p.contains(target)) || anchor.contains(target)) return;
    if (rowMenuSession === session) removeRowMenu(false);
  };
  const onResize = (): void => {
    if (rowMenuSession === session) removeRowMenu(false);
  };
  const onBlur = (): void => {
    if (rowMenuSession === session) removeRowMenu(false);
  };
  document.addEventListener("pointerdown", onPointerDown, true);
  window.addEventListener("resize", onResize);
  window.addEventListener("blur", onBlur);
  session.listeners.push(
    () => document.removeEventListener("pointerdown", onPointerDown, true),
    () => window.removeEventListener("resize", onResize),
    () => window.removeEventListener("blur", onBlur),
  );
  const popup = buildMenuPopup(session, entries, 0);
  document.body.appendChild(popup);
  session.popups.push(popup);
  session.levels.push(entries);
  positionMenuPopup(popup, anchor.getBoundingClientRect(), false, session);
  popup.addEventListener("keydown", (ev) => handleMenuKeydown(ev, session, 0));
  getMenuItems(popup)[0]?.focus();
}

async function copyNodeEffectivePolicy(node: CompactNode): Promise<void> {
  if (canCallTools() && (!state.policyData || state.policySessionId !== state.activeSessionId)) {
    await loadPolicyData();
  }
  const resolved = resolvePolicyForTarget(policyTargetForNode(node.conversationId));
  const ok = await copyText(JSON.stringify(resolved.effective, null, 2));
  setBanner(
    ok ? "success" : "danger",
    ok ? `Copied effective policy for ${shortId(node.conversationId)}.` : "Copy failed.",
    2600,
  );
}

function buildNodeMenuEntries(node: CompactNode): MenuEntry[] {
  const insertLabel = computeUniqueInsertLabel(node);
  const validUri = isSafeFileUri(node.transcriptUri);
  const stallInfo = state.stallSummary?.stalledByNodeId[node.conversationId];
  const entries: MenuEntry[] = [
    {
      label: "Reply",
      icon: "reply",
      onSelect: () => targetNodeInComposer(node),
    },
    {
      label: "Add Note",
      icon: "note",
      onSelect: () => openNewNoteForNode(node),
    },
    {
      label: "Open Transcript",
      icon: "fileText",
      disabled: !validUri,
      onSelect: () => void openTranscriptInAuxPane(node.transcriptUri),
    },
    { separator: true },
    {
      label: "Copy ID",
      icon: "copy",
      onSelect: () => void copyWithBanner(node.conversationId, `Copied ${shortId(node.conversationId)}.`),
    },
    {
      label: "Policy",
      icon: "sliders",
      children: [
        {
          label: "Edit Policy for this Agent",
          icon: "pencil",
          onSelect: (anchor) => openPolicyForNode(node.conversationId, anchor),
        },
        {
          label: "Session Policy",
          icon: "orchestrator",
          onSelect: (anchor) => openPolicyForSession(anchor),
        },
        {
          label: "Copy Effective Policy JSON",
          icon: "copy",
          onSelect: () => void copyNodeEffectivePolicy(node),
        },
      ],
    },
    {
      label: "Route",
      icon: "route",
      children: [
        {
          label: "Target in Composer",
          icon: "reply",
          onSelect: () => targetNodeInComposer(node),
        },
        {
          label: "Copy [Recipient] Token",
          icon: "copy",
          onSelect: () => void copyWithBanner(`[${insertLabel}]`, "Copied recipient token."),
        },
        {
          label: "New Backlog Prompt for Agent",
          icon: "note",
          onSelect: () => openNewBacklogForNode(node, "prompt"),
        },
      ],
    },
    { separator: true },
  ];
  if (stallInfo) {
    if (stallInfo.autoRecoverable) {
      entries.push({
        label: "Debug Stall",
        icon: "bug",
        danger: true,
        onSelect: () => void triggerStallRecovery(node.conversationId),
      });
    } else {
      entries.push({
        label: "Inspect Gate",
        icon: "shield",
        warning: true,
        onSelect: (anchor) =>
          openStallInspector({
            nodeId: node.conversationId,
            focusStallNodeId: node.conversationId,
            opener: anchor,
          }),
      });
    }
  } else {
    entries.push({
      label: "Debug Stall",
      icon: "bug",
      disabled: true,
      onSelect: () => void triggerStallRecovery(node.conversationId),
    });
  }
  entries.push({
    label: "Inspect",
    icon: "eye",
    onSelect: (anchor) => openProofForNode(node.conversationId, anchor),
  });
  return entries;
}

// ---------------------------------------------------------------------------
// Stall recovery actions (single-flight locked)
// ---------------------------------------------------------------------------

async function triggerStallRecovery(targetConversationId?: string): Promise<void> {
  if (!state.activeSessionId) {
    setBanner("warning", "Select a session before spawning stall recovery.");
    return;
  }
  await stallRecoveryLock.run(async () => {
    try {
      const sessionId = state.activeSessionId;
      if (!sessionId) return;
      const plan = await callServerJson("app_build_stall_recovery_plan", {
        sessionId,
        spawnScope: state.stallSpawnScope,
        ...(targetConversationId ? { targetConversationId } : {}),
      });
      const directive = typeof plan.directive === "string" ? plan.directive : "";
      const targets = Array.isArray(plan.targetNodes) ? plan.targetNodes : [];
      if (targets.length === 0) {
        setBanner("info", "No auto-recoverable stalls matched (human gates are never auto-bypassed).", 4000);
        return;
      }
      await dispatchMessage({
        text: directive,
        spawnNewSession: state.stallSpawnScope === "new-session",
        label: "Stall Recovery Orchestrator",
      });
    } catch (err) {
      setBanner("danger", err instanceof Error ? err.message : "Failed to build stall recovery plan");
    }
  });
}

async function queueStallRecoveryInBacklog(targetConversationId?: string): Promise<void> {
  if (!state.activeSessionId) {
    setBanner("warning", "Select a session first.");
    return;
  }
  await stallRecoveryLock.run(async () => {
    try {
      const sessionId = state.activeSessionId;
      if (!sessionId) return;
      const plan = await callServerJson("app_build_stall_recovery_plan", {
        sessionId,
        spawnScope: state.stallSpawnScope,
        ...(targetConversationId ? { targetConversationId } : {}),
      });
      const directive = typeof plan.directive === "string" ? plan.directive : "";
      const targets = Array.isArray(plan.targetNodes) ? plan.targetNodes : [];
      if (targets.length === 0) {
        setBanner("info", "No auto-recoverable stalls to queue.", 3500);
        return;
      }
      await callServerJson("app_upsert_backlog_item", {
        kind: "prompt",
        status: "draft",
        title: `Stall Recovery (${targets.length} agent${targets.length === 1 ? "" : "s"})`,
        body: directive,
        tags: ["stall-recovery", "debug"],
        dispatchMode: "spawn-new-orchestrator",
        newOrchestratorRole: "Stall Recovery Orchestrator",
        spawnScope: state.stallSpawnScope,
      });
      await refreshBacklog();
      setBanner("success", `Queued Stall Recovery directive for ${targets.length} agent(s) in Backlog.`, 4000);
    } catch (err) {
      setBanner("danger", err instanceof Error ? err.message : "Failed to queue recovery directive");
    }
  });
}

// ---------------------------------------------------------------------------
// Header rendering (2 compact rows: session bar + underline tabs)
// ---------------------------------------------------------------------------

function switchTab(nextTab: TabId, focusTabEl = false): void {
  state.tab = nextTab;
  renderHeader();
  renderMain();
  if (focusTabEl || document.activeElement === document.body || document.activeElement === null) {
    const targetId = nextTab === "orchestrators" ? "gobp-tab-orchestrators" : "gobp-tab-backlog";
    document.getElementById(targetId)?.focus();
  }
}

function renderHeader(): void {
  if (!headerSlot) return;
  closeSelectMenu(false);
  const headerFocusKey = captureFocusKey(headerSlot);

  const sessionSelect = el(
    "select",
    {
      "aria-label": "Select session transcript",
      "data-focus-key": "session-select",
    },
    state.sessions.length === 0
      ? [el("option", { value: "" }, ["No sessions found"])]
      : state.sessions.map((s) => {
          const sub = s.childCount > 0 ? `${s.childCount} agent${s.childCount === 1 ? "" : "s"}` : s.liveStatus;
          const prefix = s.isLikelySubagent ? "↳ " : "";
          const label = `${prefix}${shortId(s.sessionId)} · ${sub}`;
          const title = `${s.sessionId} — ${s.liveStatus}, ${formatBytes(s.sizeBytes)}, modified ${formatTime(s.modifiedAt)}`;
          return el("option", { value: s.sessionId, selected: s.sessionId === state.activeSessionId, title }, [label]);
        }),
  );
  sessionSelect.addEventListener("change", () => {
    const val = sessionSelect.value;
    if (val) {
      void refreshSessionsAndTree(val);
    }
  });
  const sessionWrap = makeSelectBox(sessionSelect, { className: "gobp-session-select-box" });

  let dotClass = "gobp-status-dot muted";
  let dotTitle = "Not connected to host";
  if (state.connected) {
    const tree = state.tree;
    if (tree && !tree.compliance.compliant) {
      dotClass = "gobp-status-dot warn";
      dotTitle = `${tree.compliance.unregisteredCount} unregistered agent type(s) · offline-only CSP`;
    } else {
      dotClass = "gobp-status-dot";
      dotTitle = "Offline-only CSP · OMA Compliant · zero telemetry";
    }
  }
  const statusDot = el("span", {
    class: dotClass,
    role: "img",
    "aria-label": dotTitle,
    title: dotTitle,
  });

  const refreshBtn = makeIconBtn({
    icon: "refresh",
    label: "Refresh sessions, tree, and backlog",
    title: "Refresh live session tree and backlog",
    focusKey: "header-refresh",
    onClick: () => {
      void refreshSessionsAndTree();
      void refreshBacklog();
      if (canCallTools()) {
        if (state.inspector.tab === "proof" && state.inspector.open && state.inspector.nodeId) {
          void loadProofForNode(state.inspector.nodeId);
        } else if (state.inspector.tab === "policy") {
          void loadPolicyData("header-refresh");
        } else if (state.inspector.tab === "stalls") {
          void loadStallAudit("header-refresh");
        }
      }
    },
  });

  const policyBtn = makeIconBtn({
    id: "gobp-inspector-policy-btn",
    icon: "sliders",
    label: "Open session Review Policy",
    title: "Review Policy (Session)",
    focusKey: "header-policy",
    onClick: (btn) => openPolicyForSession(btn),
  });

  const shortcutsBtn = makeIconBtn({
    id: "gobp-shortcuts-toggle",
    icon: "help",
    label: "Toggle keyboard shortcuts legend",
    title: "Keyboard shortcuts",
    focusKey: "shortcuts-toggle",
    pressed: state.showShortcuts,
    onClick: (btn) => {
      state.showShortcuts = !state.showShortcuts;
      btn.setAttribute("aria-pressed", state.showShortcuts ? "true" : "false");
      renderShortcuts();
    },
  });

  const makeTab = (id: TabId, label: string, count: number): HTMLButtonElement => {
    const selected = state.tab === id;
    const btn = el(
      "button",
      {
        id: `gobp-tab-${id}`,
        class: "gobp-tab",
        type: "button",
        role: "tab",
        "aria-selected": selected ? "true" : "false",
        "aria-controls": "gobp-main-panel",
        tabindex: selected ? 0 : -1,
        "data-focus-key": `tab-${id}`,
      },
      [label, el("span", { class: "gobp-tab-count" }, [String(count)])],
    );
    btn.addEventListener("click", () => switchTab(id));
    btn.addEventListener("keydown", (ev) => {
      if (ev.key === "ArrowRight" || ev.key === "ArrowLeft") {
        ev.preventDefault();
        switchTab(id === "orchestrators" ? "backlog" : "orchestrators", true);
      }
    });
    return btn;
  };

  if (topStripSlot) {
    topStripSlot.replaceChildren(renderHollowTopStrip());
  }
  headerSlot.replaceChildren(
    el("div", { class: "gobp-header-top" }, [
      sessionWrap,
      statusDot,
      el("div", { class: "gobp-header-actions" }, [refreshBtn, policyBtn, shortcutsBtn]),
    ]),
    el("div", { class: "gobp-tabbar", role: "tablist", "aria-label": "Panel views" }, [
      makeTab("orchestrators", "Agents", state.tree?.stats.nodeCount ?? 0),
      makeTab("backlog", "Backlog", state.backlogItems.length),
    ]),
  );

  if (mainSlot) {
    mainSlot.setAttribute("aria-labelledby", `gobp-tab-${state.tab}`);
  }
  restoreFocusKey(headerSlot, headerFocusKey);
}

function renderShortcuts(): void {
  if (!shortcutsSlot) return;
  if (!state.showShortcuts) {
    shortcutsSlot.replaceChildren();
    return;
  }
  const items: Array<[string, string]> = [
    ["[ or {", "Open live recipient picker"],
    ["↑ / ↓", "Move in picker, tree, or menu"],
    ["← / →", "Collapse/expand tree or switch tabs"],
    ["Home / End", "Jump first/last item"],
    ["Enter / Tab", "Select picker match"],
    ["Ctrl+Enter", "Send targeted prompt"],
    ["Esc", "Close menu, inspector, picker, or clear search"],
  ];
  shortcutsSlot.replaceChildren(
    el(
      "div",
      { class: "gobp-shortcuts-panel", role: "region", "aria-label": "Keyboard shortcuts" },
      items.map(([key, desc]) => el("span", {}, [el("kbd", { class: "gobp-kbd" }, [key]), desc])),
    ),
  );
}

function renderBanner(): void {
  if (!bannerSlot) return;
  if (!state.banner) {
    bannerSlot.replaceChildren();
    return;
  }
  const actionBtn =
    state.banner.actionLabel && state.banner.onAction
      ? makeBtn(state.banner.actionLabel, {
          className: "tonal xs",
          onClick: () => {
            const fn = state.banner?.onAction;
            fn?.();
          },
        })
      : null;
  const dismiss = makeIconBtn({
    icon: "close",
    label: "Dismiss notification",
    className: "sm",
    iconSize: 14,
    onClick: () => {
      if (state.bannerTimer) {
        clearTimeout(state.bannerTimer);
        state.bannerTimer = undefined;
      }
      if (state.undoDeleted?.timer) {
        clearTimeout(state.undoDeleted.timer);
        state.undoDeleted = null;
      }
      state.banner = null;
      renderBanner();
    },
  });
  bannerSlot.replaceChildren(
    el(
      "div",
      {
        class: `gobp-banner ${state.banner.tone}`,
        role: "status",
        "aria-live": "polite",
        title: state.banner.text,
      },
      [
        el("span", { class: "gobp-banner-text" }, [state.banner.text]),
        el("span", { class: "gobp-banner-actions" }, [actionBtn, dismiss]),
      ],
    ),
  );
}

// ---------------------------------------------------------------------------
// Agents view: calm Stalled section, search, quiet filter chips, borderless rows
// ---------------------------------------------------------------------------

function nodeMatchesFilter(node: CompactNode, queryLower: string, statusFilter: StatusFilter): boolean {
  const stallInfo = state.stallSummary?.stalledByNodeId[node.conversationId];
  const selfStatusOk =
    statusFilter === "all"
      ? true
      : statusFilter === "warnings"
        ? node.warningCount > 0
        : statusFilter === "stalled"
          ? Boolean(stallInfo)
          : node.liveStatus === statusFilter;
  const role = (node.role ?? "").toLowerCase();
  const type = node.typeName.toLowerCase();
  const id = node.conversationId.toLowerCase();
  const selfQueryOk = !queryLower || role.includes(queryLower) || type.includes(queryLower) || id.includes(queryLower);
  if (selfStatusOk && selfQueryOk) {
    return true;
  }
  return node.children.some((c) => nodeMatchesFilter(c, queryLower, statusFilter));
}

function statusDotClassForNode(node: CompactNode): string {
  const stallInfo = state.stallSummary?.stalledByNodeId[node.conversationId];
  if (stallInfo) return stallInfo.autoRecoverable ? "danger" : "warning";
  return node.liveStatus;
}

function renderTreeNode(node: CompactNode, queryLower: string, statusFilter: StatusFilter): HTMLElement | null {
  if (!nodeMatchesFilter(node, queryLower, statusFilter)) {
    return null;
  }

  const hasChildren = node.children.length > 0;
  const isCollapsed = state.collapsedNodes.has(node.conversationId);
  const displayRole = nodeRole(node);
  const isSelected = state.inspector.nodeId === node.conversationId;
  const stallInfo = state.stallSummary?.stalledByNodeId[node.conversationId];
  const policySummary = state.reviewSummaryByScopeId[node.conversationId];

  const toggleBtn = hasChildren
    ? el(
        "button",
        {
          class: "gobp-disclosure",
          type: "button",
          "aria-label": isCollapsed ? `Expand ${displayRole}` : `Collapse ${displayRole}`,
          "aria-expanded": isCollapsed ? "false" : "true",
          "data-focus-key": `disclosure-${node.conversationId}`,
        },
        [svgIcon(isCollapsed ? "chevronRight" : "chevronDown", 16)],
      )
    : el("span", { class: "gobp-disclosure-spacer", "aria-hidden": "true" });

  if (hasChildren) {
    toggleBtn.addEventListener("click", (ev) => {
      ev.stopPropagation();
      if (state.collapsedNodes.has(node.conversationId)) {
        state.collapsedNodes.delete(node.conversationId);
      } else {
        state.collapsedNodes.add(node.conversationId);
      }
      state.focusedTreeNodeId = node.conversationId;
      renderMain();
    });
  }

  const dotClass = `status-dot ${statusDotClassForNode(node)}`;
  const dotTitle = stallInfo
    ? `${stallInfo.autoRecoverable ? "Stalled" : "Human gate"} · ${stallInfo.headline} (${stallInfo.codes.join(", ")})`
    : `${node.liveStatus} · ${node.statusSource}`;

  const line1 = el("div", { class: "gobp-row-line1" }, [
    el("span", {
      class: dotClass,
      role: "img",
      "aria-label": `Status: ${node.liveStatus} (${node.statusSource})`,
      title: dotTitle,
    }),
    el("span", { class: "gobp-row-title" }, [displayRole]),
    stallInfo
      ? el(
          "span",
          {
            class: `gobp-row-tag ${stallInfo.autoRecoverable ? "danger" : "warning"}`,
            title: `${stallInfo.codes.join(", ")} — ${stallInfo.headline}`,
          },
          [stallInfo.autoRecoverable ? "Stalled" : "Gate"],
        )
      : null,
    node.warningCount > 0
      ? el(
          "span",
          {
            class: "gobp-row-tag warning",
            title: `Transcript warning(s): ${node.warningCodes.join(", ")}`,
          },
          [node.warningCodes.includes("FILE_TOO_LARGE") ? "Large" : "Warn"],
        )
      : null,
  ]);

  const metaParts: Array<Node | string> = [
    el("span", { class: "gobp-row-meta-text" }, [node.typeName]),
  ];
  if (hasChildren) {
    metaParts.push(el("span", { class: "gobp-row-meta-sep", "aria-hidden": "true" }, ["·"]));
    metaParts.push(el("span", { class: "gobp-row-meta-text" }, [`${node.children.length} sub`]));
  }
  metaParts.push(el("span", { class: "gobp-row-meta-sep", "aria-hidden": "true" }, ["·"]));
  metaParts.push(el("span", { class: "gobp-row-meta-text gobp-mono" }, [shortId(node.conversationId)]));
  if (policySummary?.hasOwnOverride) {
    metaParts.push(el("span", { class: "gobp-row-meta-sep", "aria-hidden": "true" }, ["·"]));
    metaParts.push(el("span", { class: "gobp-row-meta-text" }, ["Custom policy"]));
  }

  const line2 = el("div", { class: "gobp-row-meta" }, metaParts);

  const moreBtn = el(
    "button",
    {
      class: "gobp-row-more",
      type: "button",
      "aria-haspopup": "menu",
      "aria-expanded": "false",
      "aria-label": `More actions for ${displayRole}`,
      title: "More actions",
      "data-focus-key": `row-more-${node.conversationId}`,
    },
    [svgIcon("more", 16)],
  );
  moreBtn.addEventListener("click", (ev) => {
    ev.stopPropagation();
    if (moreBtn.getAttribute("aria-expanded") === "true" && rowMenuSession?.anchor === moreBtn) {
      closeRowMenu(false);
      return;
    }
    openRowMenu(moreBtn, buildNodeMenuEntries(node));
  });

  const isRovingFocus = state.focusedTreeNodeId === node.conversationId;
  const row = el(
    "div",
    {
      class: `gobp-row gobp-tree-row${isSelected ? " selected" : ""}${node.liveStatus === "killed" ? " killed" : ""}${node.kind === "orchestrator" ? " orchestrator" : ""}${stallInfo ? " urgent" : ""}`,
      role: "treeitem",
      "data-node-id": node.conversationId,
      "data-focus-key": `treeitem-${node.conversationId}`,
      ...(node.parentConversationId ? { "data-parent-id": node.parentConversationId } : {}),
      "data-has-children": hasChildren ? "true" : "false",
      tabindex: isRovingFocus ? 0 : -1,
      "aria-expanded": hasChildren ? (isCollapsed ? "false" : "true") : undefined,
      "aria-selected": isSelected ? "true" : "false",
    },
    [
      toggleBtn,
      el("span", { class: "gobp-row-icon", "aria-hidden": "true" }, [
        svgIcon(node.kind === "subagent" ? "agent" : "orchestrator", 16),
      ]),
      el("div", { class: "gobp-row-body" }, [line1, line2]),
      el("div", { class: "gobp-row-actions" }, [moreBtn]),
    ],
  );
  row.addEventListener("click", (ev) => {
    const target = ev.target as HTMLElement | null;
    if (target?.closest("button")) return;
    openProofForNode(node.conversationId);
  });
  row.addEventListener("focus", () => {
    state.focusedTreeNodeId = node.conversationId;
  });

  const childrenEls =
    hasChildren && !isCollapsed
      ? node.children
          .map((c) => renderTreeNode(c, queryLower, statusFilter))
          .filter((x): x is HTMLElement => x !== null)
      : [];

  return el("div", { class: "gobp-tree-group", role: "none" }, [
    row,
    childrenEls.length > 0 ? el("div", { class: "gobp-tree-children", role: "group" }, childrenEls) : null,
  ]);
}

function renderStalledSection(summary: StallSummary): HTMLElement {
  const section = el("section", { class: "gobp-section", "aria-label": "Stalled agents" });

  const inspectBtn = el(
    "button",
    {
      id: "gobp-stall-banner-inspect",
      class: "gobp-text-btn accent",
      type: "button",
      title: "Open the Stalls tab in the Inspector",
      "data-focus-key": "stall-inspect",
    },
    ["Inspect"],
  );
  inspectBtn.addEventListener("click", () => openStallInspector({ nodeId: null, triggerId: "gobp-stall-banner-inspect" }));

  const notice = el(
    "div",
    {
      id: "gobp-stall-notice",
      class: "gobp-section-head gobp-stall-notice",
      role: "status",
      "aria-live": "polite",
    },
    [
      el("span", { class: "status-dot danger", "aria-hidden": "true" }),
      el("span", { class: "gobp-section-title" }, ["Stalled"]),
      el("span", { class: "gobp-count-badge" }, [String(summary.stalledCount)]),
      el("span", { class: "gobp-section-meta" }, [
        `${summary.autoRecoverableCount} auto · ${summary.humanGateCount} gate`,
      ]),
    ],
  );
  section.appendChild(el("div", { class: "gobp-section-head-row" }, [notice, inspectBtn]));

  for (const [nodeId, info] of Object.entries(summary.stalledByNodeId)) {
    const node = getNode(nodeId);
    if (!node) continue;
    const displayRole = nodeRole(node);
    const canonicalId = node.conversationId;
    const bodyBtn = el(
      "button",
      {
        class: "gobp-row-body",
        type: "button",
        "data-stalled-node": canonicalId,
        "data-focus-key": `stalled-row-${canonicalId}`,
        "aria-label": `Inspect stall on ${displayRole} (${shortId(canonicalId)})`,
      },
      [
        el("span", { class: "gobp-row-line1" }, [
          el("span", { class: `status-dot ${info.autoRecoverable ? "danger" : "warning"}` }),
          el("span", { class: "gobp-row-title" }, [displayRole]),
          el("span", { class: `gobp-row-tag ${info.autoRecoverable ? "danger" : "warning"}` }, [
            info.autoRecoverable ? "Auto" : "Gate",
          ]),
        ]),
        el("span", { class: "gobp-row-meta" }, [
          el("span", { class: "gobp-row-meta-text gobp-mono" }, [shortId(canonicalId)]),
          el("span", { class: "gobp-row-meta-sep", "aria-hidden": "true" }, ["·"]),
          el("span", { class: "gobp-row-meta-text" }, [info.headline || info.codes.join(", ")]),
        ]),
      ],
    );
    bodyBtn.addEventListener("click", () =>
      openStallInspector({ nodeId: canonicalId, focusStallNodeId: canonicalId, opener: bodyBtn }),
    );
    const moreBtn = el(
      "button",
      {
        class: "gobp-row-more",
        type: "button",
        "aria-haspopup": "menu",
        "aria-expanded": "false",
        "aria-label": `More actions for ${displayRole}`,
        title: "More actions",
        "data-focus-key": `stalled-more-${canonicalId}`,
      },
      [svgIcon("more", 16)],
    );
    moreBtn.addEventListener("click", (ev) => {
      ev.stopPropagation();
      if (moreBtn.getAttribute("aria-expanded") === "true" && rowMenuSession?.anchor === moreBtn) {
        closeRowMenu(false);
        return;
      }
      openRowMenu(moreBtn, buildNodeMenuEntries(node));
    });
    const row = el("div", { class: "gobp-row gobp-stalled-row urgent" }, [
      el("span", { class: "gobp-row-icon", "aria-hidden": "true" }, [svgIcon("bug", 16)]),
      bodyBtn,
      el("div", { class: "gobp-row-actions" }, [moreBtn]),
    ]);
    section.appendChild(row);
  }
  return section;
}

function renderOrchestratorsView(): HTMLElement[] {
  const tree = state.tree;

  const searchInput = el("input", {
    class: "gobp-search-input",
    type: "search",
    placeholder: "Search agents or IDs…",
    value: state.treeSearch,
    "aria-label": "Filter orchestrators and subagents",
    "data-focus-key": "tree-search",
  });
  const clearSearchBtn = el(
    "button",
    {
      class: "gobp-icon-btn sm",
      type: "button",
      "aria-label": "Clear agent search",
      hidden: !state.treeSearch,
      "data-focus-key": "tree-search-clear",
    },
    [svgIcon("close", 14)],
  );
  const applyTreeSearch = (val: string): void => {
    state.treeSearch = val;
    clearSearchBtn.hidden = !val;
    renderTreeListOnly();
  };
  searchInput.addEventListener("input", () => applyTreeSearch(searchInput.value));
  searchInput.addEventListener("keydown", (ev) => {
    if (ev.key === "Escape" && searchInput.value) {
      ev.preventDefault();
      ev.stopPropagation();
      searchInput.value = "";
      applyTreeSearch("");
    }
  });
  clearSearchBtn.addEventListener("click", () => {
    searchInput.value = "";
    applyTreeSearch("");
    searchInput.focus();
  });
  const searchWrap = el("div", { class: "gobp-search-box" }, [
    el("span", { class: "gobp-search-icon", "aria-hidden": "true" }, [svgIcon("search", 14)]),
    searchInput,
    clearSearchBtn,
  ]);

  let warningNodeCount = 0;
  for (const n of state.nodeIndex.values()) {
    if (n.warningCount > 0) warningNodeCount++;
  }
  const stalledCount = state.stallSummary?.stalledCount ?? 0;
  const statusDefs: Array<{ id: StatusFilter; label: string; count: number; danger?: boolean }> = [
    { id: "all", label: "All", count: tree?.stats.nodeCount ?? 0 },
    { id: "running", label: "Running", count: tree?.stats.runningCount ?? 0 },
    { id: "idle", label: "Idle", count: tree?.stats.idleCount ?? 0 },
    { id: "killed", label: "Killed", count: tree?.stats.killedCount ?? 0 },
    ...(stalledCount > 0 || state.treeStatusFilter === "stalled"
      ? [{ id: "stalled" as StatusFilter, label: "Stalled", count: stalledCount, danger: true }]
      : []),
    ...(warningNodeCount > 0 || state.treeStatusFilter === "warnings"
      ? [{ id: "warnings" as StatusFilter, label: "Warnings", count: warningNodeCount }]
      : []),
  ];

  const filterStrip = el(
    "div",
    { class: "gobp-filter-strip", role: "group", "aria-label": "Filter by live status" },
    statusDefs.map((p) => {
      const active = state.treeStatusFilter === p.id;
      const b = el(
        "button",
        {
          class: `gobp-chip${p.danger ? " danger" : ""}${p.count === 0 && p.id !== "all" && !active ? " dim" : ""}`,
          type: "button",
          "aria-pressed": active ? "true" : "false",
          "data-focus-key": `status-filter-${p.id}`,
        },
        [p.label, el("span", { class: "gobp-chip-count" }, [String(p.count)])],
      );
      b.addEventListener("click", () => {
        state.treeStatusFilter = p.id;
        renderMain();
      });
      return b;
    }),
  );

  const treeContainer = el("div", {
    id: "gobp-tree-container",
    class: "gobp-tree",
    role: "tree",
    "aria-label": "Orchestrator hierarchy",
  });

  // Roving keyboard navigation inside role="tree" (ArrowUp/Down/Left/Right/Home/End/Enter/Space)
  const focusTreeNodeById = (targetId: string): void => {
    const freshTree = mainSlot?.querySelector<HTMLElement>("#gobp-tree-container");
    const target = freshTree?.querySelector<HTMLElement>(`[role="treeitem"][data-node-id="${escapeAttrValue(targetId)}"]`);
    if (target) {
      for (const it of freshTree!.querySelectorAll<HTMLElement>('[role="treeitem"]')) {
        it.tabIndex = -1;
      }
      target.tabIndex = 0;
      state.focusedTreeNodeId = targetId;
      target.focus();
    }
  };

  treeContainer.addEventListener("keydown", (ev) => {
    const active = document.activeElement as HTMLElement | null;
    if (!active || !treeContainer.contains(active)) {
      return;
    }
    const treeItem = active.closest<HTMLElement>('[role="treeitem"]');
    if (!treeItem || !treeContainer.contains(treeItem)) {
      return;
    }
    const items = Array.from(treeContainer.querySelectorAll<HTMLElement>('[role="treeitem"]'));
    const idx = items.indexOf(treeItem);
    if (idx === -1) return;
    const nodeId = treeItem.dataset.nodeId;
    const hasChildren = treeItem.dataset.hasChildren === "true";
    const expanded = treeItem.getAttribute("aria-expanded") === "true";

    const focusItem = (target: HTMLElement | undefined): void => {
      if (!target) return;
      for (const it of items) it.tabIndex = -1;
      target.tabIndex = 0;
      state.focusedTreeNodeId = target.dataset.nodeId ?? null;
      target.focus();
    };

    if (ev.key === "ArrowDown") {
      ev.preventDefault();
      focusItem(items[Math.min(items.length - 1, idx + 1)]);
    } else if (ev.key === "ArrowUp") {
      ev.preventDefault();
      focusItem(items[Math.max(0, idx - 1)]);
    } else if (ev.key === "Home") {
      ev.preventDefault();
      focusItem(items[0]);
    } else if (ev.key === "End") {
      ev.preventDefault();
      focusItem(items[items.length - 1]);
    } else if (ev.key === "ArrowRight" && nodeId) {
      if (hasChildren && !expanded) {
        ev.preventDefault();
        state.collapsedNodes.delete(nodeId);
        state.focusedTreeNodeId = nodeId;
        renderMain();
        focusTreeNodeById(nodeId);
      } else if (hasChildren && expanded) {
        ev.preventDefault();
        focusItem(items[idx + 1]);
      }
    } else if (ev.key === "ArrowLeft" && nodeId) {
      if (hasChildren && expanded) {
        ev.preventDefault();
        state.collapsedNodes.add(nodeId);
        state.focusedTreeNodeId = nodeId;
        renderMain();
        focusTreeNodeById(nodeId);
      } else if (treeItem.dataset.parentId) {
        ev.preventDefault();
        const parentEl = items.find((it) => it.dataset.nodeId === treeItem.dataset.parentId);
        focusItem(parentEl);
      }
    } else if ((ev.key === "Enter" || ev.key === " ") && active === treeItem && nodeId) {
      ev.preventDefault();
      openProofForNode(nodeId);
    }
  });

  function renderTreeListOnly(): void {
    if (!tree) {
      treeContainer.replaceChildren(
        el("div", { class: "gobp-empty" }, [
          "No local Antigravity transcripts found yet. Open the Backlog tab to draft prompts or notes offline.",
        ]),
      );
      return;
    }
    const rendered = renderTreeNode(tree.root, state.treeSearch.trim().toLowerCase(), state.treeStatusFilter);
    if (!rendered) {
      treeContainer.replaceChildren(
        el("div", { class: "gobp-empty" }, ["No orchestrators or subagents match the current filter."]),
      );
    } else {
      treeContainer.replaceChildren(rendered);
      // Guarantee exactly one visible treeitem participates in tab order
      const visibleItems = Array.from(treeContainer.querySelectorAll<HTMLElement>('[role="treeitem"]'));
      const current = visibleItems.find((it) => it.dataset.nodeId === state.focusedTreeNodeId) ?? visibleItems[0];
      if (current) {
        for (const it of visibleItems) it.tabIndex = -1;
        current.tabIndex = 0;
        state.focusedTreeNodeId = current.dataset.nodeId ?? null;
      }
    }
  }

  renderTreeListOnly();

  const view = el("div", { class: "gobp-view gobp-agents-view" });
  const summary = state.stallSummary;
  if (summary && summary.stalledCount > 0) {
    view.appendChild(renderStalledSection(summary));
  }
  view.appendChild(searchWrap);
  view.appendChild(filterStrip);

  const stats = tree?.stats;
  if (tree) {
    const agentsHead = el("div", { class: "gobp-section-head-row" }, [
      el("div", { class: "gobp-section-head" }, [
        el("span", { class: "gobp-section-title" }, ["Live Transcripts"]),
        el("span", { class: "gobp-count-badge" }, [String(stats?.nodeCount ?? 0)]),
        el("span", { class: "gobp-section-meta" }, [
          stats && stats.nodeCount > 0 ? `${stats.runningCount} running · ${stats.idleCount} idle` : "",
        ]),
      ]),
    ]);
    view.appendChild(agentsHead);
    view.appendChild(treeContainer);
  } else {
    view.appendChild(
      el("div", { class: "gobp-hint", style: "padding: 8px 10px;" }, [
        "Live host transcript stream offline — previewing Depth-0 Thread Orchestrators above; open the Backlog tab to draft offline.",
      ]),
    );
  }

  if (tree && tree.warningCount > 0) {
    view.appendChild(
      el("div", { class: "gobp-hint", style: "padding: 6px 8px;" }, [
        `${tree.warningCount} transcript warning(s) logged (read-only safe mode).`,
      ]),
    );
  }
  return [renderDepthZeroSessionsSection(), view];
}

// ---------------------------------------------------------------------------
// Backlog view: hairline rows, tucked backup sheet, editor sheet
// ---------------------------------------------------------------------------

function destroyEditorAutocompletes(): void {
  editorBodyAc?.destroy();
  editorBodyAc = null;
  editorRecipientAc?.destroy();
  editorRecipientAc = null;
  editorRecipientLabelEl = null;
  editorClearRecBtn = null;
}

function filteredBacklogItems(): BacklogItem[] {
  const q = state.backlogSearch.trim().toLowerCase();
  const tag = state.backlogTagFilter.trim().toLowerCase();
  return state.backlogItems.filter((item) => {
    if (state.backlogFilter === "draft" && item.status !== "draft") return false;
    if (state.backlogFilter === "held" && item.status !== "held") return false;
    if (state.backlogFilter === "sent" && item.status !== "sent") return false;
    if (state.backlogFilter === "prompt" && item.kind !== "prompt") return false;
    if (state.backlogFilter === "note" && item.kind !== "note") return false;
    if (state.backlogFilter === "spawn" && item.dispatchMode !== "spawn-new-orchestrator") return false;
    if (tag && !item.tags.some((t) => t.toLowerCase() === tag)) return false;
    if (q) {
      const targetStr =
        item.dispatchMode === "spawn-new-orchestrator"
          ? `spawn ${item.newOrchestratorRole ?? ""}`
          : item.recipient.mode === "target"
            ? `${item.recipient.role} ${item.recipient.typeName}`
            : "general";
      if (!`${item.title}\n${item.body}\n${item.tags.join(" ")}\n${targetStr}`.toLowerCase().includes(q)) {
        return false;
      }
    }
    return true;
  });
}

function updateEditorRecipientLabel(): void {
  if (!editorRecipientLabelEl) return;
  const r = state.editor.recipient;
  editorRecipientLabelEl.textContent =
    r.mode === "target" ? `Recipient: ${r.role} (${shortId(r.conversationId)})` : "Recipient: General Session";
  if (editorClearRecBtn) {
    editorClearRecBtn.hidden = r.mode !== "target";
  }
}

function renderBacklogEditor(): HTMLElement {
  const ed = state.editor;

  const titleInput = el("input", {
    class: "gobp-input",
    type: "text",
    placeholder: "Short title (e.g., Audit CSP after build)",
    value: ed.title,
    "aria-label": "Backlog item title",
    "data-focus-key": "editor-title",
  });
  titleInput.addEventListener("input", () => {
    ed.title = titleInput.value;
  });

  const kindSelect = el("select", { "aria-label": "Item kind", "data-focus-key": "editor-kind" }, [
    el("option", { value: "prompt", selected: ed.kind === "prompt" }, ["Prompt"]),
    el("option", { value: "note", selected: ed.kind === "note" }, ["Note"]),
  ]);
  kindSelect.addEventListener("change", () => {
    ed.kind = kindSelect.value as "prompt" | "note";
  });

  const statusOptions = [
    el("option", { value: "draft", selected: ed.status === "draft" }, ["Draft"]),
    el("option", { value: "held", selected: ed.status === "held" }, ["Held"]),
    ...(ed.status === "sent" ? [el("option", { value: "sent", selected: true }, ["Sent (preserved)"])] : []),
  ];
  const statusSelect = el("select", { "aria-label": "Item status", "data-focus-key": "editor-status" }, statusOptions);
  statusSelect.addEventListener("change", () => {
    ed.status = statusSelect.value as "draft" | "held" | "sent";
  });

  const tagsInput = el("input", {
    class: "gobp-input",
    type: "text",
    placeholder: "Tags (comma-separated, e.g., qa, csp)",
    value: ed.tagsText,
    "aria-label": "Backlog tags",
    "data-focus-key": "editor-tags",
  });
  tagsInput.addEventListener("input", () => {
    ed.tagsText = tagsInput.value;
  });

  const existingBtn = makeBtn("Existing Target", {
    className: "xs",
    pressed: ed.dispatchMode === "existing",
    focusKey: "editor-dispatch-existing",
    onClick: () => {
      ed.dispatchMode = "existing";
      renderMain();
    },
  });

  const spawnBtn = makeBtn("Spawn New Orchestrator", {
    className: "xs",
    pressed: ed.dispatchMode === "spawn-new-orchestrator",
    focusKey: "editor-dispatch-spawn",
    onClick: () => {
      ed.dispatchMode = "spawn-new-orchestrator";
      renderMain();
    },
  });

  let dispatchConfigEl: HTMLElement;
  if (ed.dispatchMode === "spawn-new-orchestrator") {
    const roleInput = el("input", {
      class: "gobp-input",
      type: "text",
      placeholder: "New orchestrator role (e.g., Security QA Orchestrator)",
      value: ed.newOrchestratorRole,
      "aria-label": "New orchestrator role",
      "data-focus-key": "editor-spawn-role",
    });
    roleInput.addEventListener("input", () => {
      ed.newOrchestratorRole = roleInput.value;
    });

    const scopeSelect = el("select", { "aria-label": "Spawn scope", "data-focus-key": "editor-spawn-scope" }, [
      el("option", { value: "nested-sub-orchestrator", selected: ed.spawnScope === "nested-sub-orchestrator" }, [
        "Nested sub-orchestrator (current session)",
      ]),
      el("option", { value: "new-session", selected: ed.spawnScope === "new-session" }, [
        "New conversation (same project)",
      ]),
    ]);
    scopeSelect.addEventListener("change", () => {
      ed.spawnScope = scopeSelect.value as "nested-sub-orchestrator" | "new-session";
    });

    dispatchConfigEl = el("div", { class: "gobp-form-row" }, [
      el("div", { class: "gobp-field" }, [el("span", { class: "gobp-label" }, ["New Role"]), roleInput]),
      el("div", { class: "gobp-field" }, [
        el("span", { class: "gobp-label" }, ["Scope"]),
        makeSelectBox(scopeSelect, { full: true }),
      ]),
    ]);
  } else {
    editorRecipientLabelEl = el("span", { class: "gobp-label" });
    updateEditorRecipientLabel();

    const recInput = el("input", {
      class: "gobp-input",
      type: "text",
      placeholder: "Type [ or { to bind a live orchestrator or subagent…",
      value: ed.recipient.mode === "target" ? ed.recipient.syntaxToken : "",
      "aria-label": "Recipient binding",
      "data-focus-key": "editor-recipient",
    });
    recInput.addEventListener("input", () => {
      if (!recInput.value.trim() && ed.recipient.mode === "target") {
        ed.recipient = { mode: "general" };
        updateEditorRecipientLabel();
      }
    });

    const clearRecBtn = el(
      "button",
      { class: "gobp-btn xs ghost", type: "button", hidden: ed.recipient.mode !== "target" },
      ["Reset to General"],
    );
    editorClearRecBtn = clearRecBtn;
    clearRecBtn.addEventListener("click", () => {
      ed.recipient = { mode: "general" };
      recInput.value = "";
      updateEditorRecipientLabel();
      recInput.focus();
    });

    editorRecipientAc = new AutocompleteController(recInput, {
      getOptions: getAutocompleteOptions,
      onSelect: (opt, delim) => {
        const close = delim === "[" ? "]" : "}";
        if (opt.id === "__spawn_new__") {
          ed.dispatchMode = "spawn-new-orchestrator";
          ed.newOrchestratorRole = "Sub-Orchestrator";
          renderMain();
        } else if (opt.id === "__general__") {
          ed.recipient = { mode: "general" };
          updateEditorRecipientLabel();
        } else {
          ed.recipient = {
            mode: "target",
            conversationId: opt.id,
            role: opt.role,
            typeName: opt.typeName,
            syntaxToken: `${delim}${opt.insertLabel}${close}`,
          };
          updateEditorRecipientLabel();
        }
      },
    });

    dispatchConfigEl = el("div", { class: "gobp-field" }, [
      el("div", { style: "display:flex;align-items:center;justify-content:space-between;gap:4px;" }, [
        editorRecipientLabelEl,
        clearRecBtn,
      ]),
      recInput,
    ]);
  }

  const bodyTextarea = el("textarea", {
    class: "gobp-textarea",
    placeholder: "Write your unsent prompt or note… Type [ or { for live recipient autocomplete.",
    "aria-label": "Backlog item body",
    "data-focus-key": "editor-body",
  });
  bodyTextarea.value = ed.body;
  bodyTextarea.addEventListener("input", () => {
    ed.body = bodyTextarea.value;
  });

  editorBodyAc = new AutocompleteController(bodyTextarea, {
    getOptions: getAutocompleteOptions,
    onValueChange: (val) => {
      ed.body = val;
    },
    onSelect: (opt, delim) => {
      if (opt.id !== "__general__" && opt.id !== "__spawn_new__" && ed.dispatchMode === "existing") {
        const close = delim === "[" ? "]" : "}";
        ed.recipient = {
          mode: "target",
          conversationId: opt.id,
          role: opt.role,
          typeName: opt.typeName,
          syntaxToken: `${delim}${opt.insertLabel}${close}`,
        };
        updateEditorRecipientLabel();
      }
    },
  });

  const saveBtn = makeBtn(ed.id ? "Save Changes" : "Save Item", {
    className: "primary",
    icon: "check",
    focusKey: "editor-save",
    onClick: () => void saveEditorItem(),
  });

  const duplicateBtn =
    ed.id && ed.status === "sent"
      ? makeBtn("Duplicate as Draft", {
          className: "ghost",
          icon: "copy",
          focusKey: "editor-duplicate",
          onClick: () => {
            ed.id = undefined;
            ed.status = "draft";
            ed.sentAt = undefined;
            ed.title = `${ed.title} (draft copy)`.slice(0, 240);
            renderMain();
          },
        })
      : null;

  const cancelBtn = makeBtn("Cancel", {
    className: "ghost",
    focusKey: "editor-cancel",
    onClick: () => {
      state.editingBacklogOpen = false;
      renderMain();
    },
  });

  return el("div", { class: "gobp-sheet gobp-editor-sheet" }, [
    el("div", { class: "gobp-sheet-head" }, [
      el("span", { class: "gobp-sheet-title" }, [ed.id ? "Edit Backlog Item" : "New Backlog Prompt / Note"]),
    ]),
    titleInput,
    el("div", { class: "gobp-form-row" }, [
      el("div", { class: "gobp-field" }, [
        el("span", { class: "gobp-label" }, ["Kind"]),
        makeSelectBox(kindSelect, { full: true }),
      ]),
      el("div", { class: "gobp-field" }, [
        el("span", { class: "gobp-label" }, ["Status"]),
        makeSelectBox(statusSelect, { full: true }),
      ]),
    ]),
    el("div", { class: "gobp-field" }, [
      el("span", { class: "gobp-label" }, ["Dispatch Mode"]),
      el("div", { class: "gobp-segmented", role: "group", "aria-label": "Dispatch mode" }, [existingBtn, spawnBtn]),
    ]),
    dispatchConfigEl,
    tagsInput,
    bodyTextarea,
    el("div", { class: "gobp-form-actions" }, [saveBtn, duplicateBtn, cancelBtn]),
  ]);
}

async function saveEditorItem(): Promise<void> {
  const ed = state.editor;
  const title = ed.title.trim() || ed.body.trim().slice(0, 48) || "Untitled";
  const tags = ed.tagsText
    .split(",")
    .map((t) => t.trim())
    .filter(Boolean);

  try {
    await callServerJson("app_upsert_backlog_item", {
      ...(ed.id ? { id: ed.id } : {}),
      kind: ed.kind,
      status: ed.status,
      ...(ed.status === "sent" && ed.sentAt ? { sentAt: ed.sentAt } : {}),
      title,
      body: ed.body,
      tags,
      dispatchMode: ed.dispatchMode,
      ...(ed.dispatchMode === "spawn-new-orchestrator"
        ? {
            newOrchestratorRole: ed.newOrchestratorRole.trim() || "Sub-Orchestrator",
            spawnScope: ed.spawnScope,
          }
        : {}),
      recipient: ed.dispatchMode === "existing" ? ed.recipient : { mode: "general" },
    });
    state.editingBacklogOpen = false;
    await refreshBacklog();
    setBanner("success", `Saved "${title}" to offline backlog.`);
  } catch (error) {
    setBanner("danger", error instanceof Error ? error.message : "Failed to save backlog item");
  }
}

function renderBacklogListOnly(): void {
  if (!backlogListSlot) return;
  const focusKey = captureFocusKey(backlogListSlot);
  const items = filteredBacklogItems();
  backlogListSlot.replaceChildren(
    ...(items.length === 0
      ? [
          el("div", { class: "gobp-empty" }, [
            state.backlogItems.length === 0
              ? "Your offline backlog is empty. Save unsent prompts, held notes, or spawn-new orchestrator directives."
              : "No backlog items match the selected filter.",
          ]),
        ]
      : items.map((item) => renderBacklogRow(item))),
  );
  restoreFocusKey(backlogListSlot, focusKey);
}

function renderBacklogView(): HTMLElement[] {
  destroyEditorAutocompletes();

  const newBtn = makeBtn("New", {
    className: "tonal xs",
    icon: "plus",
    title: "New backlog prompt or note",
    focusKey: "backlog-new",
    onClick: () => {
      state.editingBacklogOpen = true;
      state.expandedBacklogActionsId = null;
      state.editor = {
        id: undefined,
        kind: "prompt",
        status: "draft",
        sentAt: undefined,
        title: "",
        body: "",
        tagsText: "",
        dispatchMode: "existing",
        newOrchestratorRole: "",
        spawnScope: "nested-sub-orchestrator",
        recipient: { mode: "general" },
      };
      renderMain();
    },
  });

  const searchInput = el("input", {
    class: "gobp-search-input",
    type: "search",
    placeholder: "Search backlog…",
    value: state.backlogSearch,
    "aria-label": "Search backlog items",
    "data-focus-key": "backlog-search",
  });
  const clearBacklogSearchBtn = el(
    "button",
    {
      class: "gobp-icon-btn sm",
      type: "button",
      "aria-label": "Clear backlog search",
      hidden: !state.backlogSearch,
      "data-focus-key": "backlog-search-clear",
    },
    [svgIcon("close", 14)],
  );
  const applyBacklogSearch = (val: string): void => {
    state.backlogSearch = val;
    clearBacklogSearchBtn.hidden = !val;
    renderBacklogListOnly();
  };
  // Only re-render list slot so editor DOM & AutocompleteController never get destroyed on search keystrokes
  searchInput.addEventListener("input", () => applyBacklogSearch(searchInput.value));
  searchInput.addEventListener("keydown", (ev) => {
    if (ev.key === "Escape" && searchInput.value) {
      ev.preventDefault();
      ev.stopPropagation();
      searchInput.value = "";
      applyBacklogSearch("");
    }
  });
  clearBacklogSearchBtn.addEventListener("click", () => {
    searchInput.value = "";
    applyBacklogSearch("");
    searchInput.focus();
  });
  const backlogSearchWrap = el("div", { class: "gobp-search-box" }, [
    el("span", { class: "gobp-search-icon", "aria-hidden": "true" }, [svgIcon("search", 14)]),
    searchInput,
    clearBacklogSearchBtn,
  ]);

  const filterDefs: Array<{ id: BacklogFilterPill; label: string }> = [
    { id: "all", label: "All" },
    { id: "draft", label: "Draft" },
    { id: "held", label: "Held" },
    { id: "sent", label: "Sent" },
    { id: "prompt", label: "Prompts" },
    { id: "note", label: "Notes" },
    { id: "spawn", label: "Spawn" },
  ];

  const filtersRow = el(
    "div",
    { class: "gobp-filter-strip", role: "group", "aria-label": "Filter backlog items" },
    filterDefs.map((f) => {
      const active = state.backlogFilter === f.id;
      const btn = el(
        "button",
        {
          class: "gobp-chip",
          type: "button",
          "aria-pressed": active ? "true" : "false",
          "data-focus-key": `backlog-filter-${f.id}`,
        },
        [f.label],
      );
      btn.addEventListener("click", () => {
        state.backlogFilter = f.id;
        renderMain();
      });
      return btn;
    }),
  );

  const tagRow =
    state.allTags.length > 0
      ? el(
          "div",
          { class: "gobp-tag-strip", role: "group", "aria-label": "Filter by tag" },
          state.allTags.map((tag) => {
            const active = state.backlogTagFilter.toLowerCase() === tag.toLowerCase();
            const btn = el(
              "button",
              {
                class: "gobp-tag-chip",
                type: "button",
                "aria-pressed": active ? "true" : "false",
                "data-focus-key": `backlog-tag-${tag}`,
              },
              [`#${tag}`],
            );
            btn.addEventListener("click", () => {
              state.backlogTagFilter = active ? "" : tag;
              renderMain();
            });
            return btn;
          }),
        )
      : null;

  backlogListSlot = el("div", { id: "gobp-backlog-list", class: "gobp-backlog-list" });
  renderBacklogListOnly();

  const backupBtn = makeIconBtn({
    icon: "backup",
    label: "Export / Import JSON backup",
    title: "Offline JSON backup export and merge import",
    focusKey: "backlog-backup",
    pressed: state.backupPanelOpen,
    onClick: async () => {
      state.backupPanelOpen = !state.backupPanelOpen;
      if (state.backupPanelOpen) {
        try {
          const exp = await callServerJson("app_export_backlog");
          state.backupExportText = typeof exp.json === "string" ? exp.json : "";
        } catch (err) {
          setBanner("danger", err instanceof Error ? err.message : "Export failed");
        }
      }
      renderMain();
      restoreFocusKey(mainSlot, "backlog-backup");
    },
  });

  const counts = { draft: 0, held: 0, sent: 0 };
  for (const item of state.backlogItems) {
    counts[item.status] += 1;
  }
  const head = el("div", { class: "gobp-section-head-row" }, [
    el("div", { class: "gobp-section-head" }, [
      el("span", { class: "gobp-section-title" }, ["Backlog"]),
      el("span", { class: "gobp-count-badge" }, [String(state.backlogItems.length)]),
      el("span", { class: "gobp-section-meta" }, [
        state.backlogItems.length > 0 ? `${counts.draft} draft · ${counts.held} held · ${counts.sent} sent` : "",
      ]),
    ]),
  ]);

  const nodes: Array<HTMLElement | null> = [
    el("div", { class: "gobp-backlog-toolbar" }, [backlogSearchWrap, backupBtn, newBtn]),
    filtersRow,
    tagRow,
    state.backupPanelOpen ? renderBackupPanel() : null,
    state.editingBacklogOpen ? renderBacklogEditor() : null,
    head,
    backlogListSlot,
  ];
  const view = el(
    "div",
    { class: "gobp-view gobp-backlog-view" },
    nodes.filter((n): n is HTMLElement => n !== null),
  );
  return [view];
}

function clearPendingDeleteTimer(): void {
  if (state.pendingDeleteTimer) {
    clearTimeout(state.pendingDeleteTimer);
    state.pendingDeleteTimer = undefined;
  }
}

function clearPendingResendTimer(): void {
  if (state.pendingResendTimer) {
    clearTimeout(state.pendingResendTimer);
    state.pendingResendTimer = undefined;
  }
}

function clearPendingCardTimers(): void {
  clearPendingDeleteTimer();
  clearPendingResendTimer();
  state.pendingDeleteId = null;
  state.pendingResendId = null;
  state.expandedBacklogActionsId = null;
}

function renderBackupPanel(): HTMLElement {
  const tabSwitch = el("div", { class: "gobp-segmented", role: "group", "aria-label": "Backup direction" }, [
    makeBtn("Export", {
      className: "xs",
      pressed: state.backupTab === "export",
      focusKey: "backup-tab-export",
      onClick: () => {
        if (state.backupTab !== "export") {
          state.backupTab = "export";
          renderMain();
        }
      },
    }),
    makeBtn("Import", {
      className: "xs",
      pressed: state.backupTab === "import",
      focusKey: "backup-tab-import",
      onClick: () => {
        if (state.backupTab !== "import") {
          state.backupTab = "import";
          renderMain();
        }
      },
    }),
  ]);

  const closeBtn = makeIconBtn({
    icon: "close",
    label: "Close backup panel",
    className: "sm",
    iconSize: 14,
    focusKey: "backup-close",
    onClick: () => {
      state.backupPanelOpen = false;
      state.backupRequestId++;
      if (!state.backupMerging) {
        state.backupInFlight = false;
      }
      renderMain();
    },
  });

  const body: HTMLElement[] = [];
  if (state.backupTab === "export") {
    const exportArea = el("textarea", {
      class: "gobp-textarea gobp-mono",
      readonly: true,
      rows: 5,
      "aria-label": "Exported backlog backup JSON",
      "data-focus-key": "backup-export-json",
    });
    exportArea.value = state.backupExportText;

    const copyExportBtn = makeBtn("Copy Backup JSON", {
      className: "tonal xs",
      icon: "copy",
      focusKey: "backup-copy-export",
      onClick: async () => {
        const ok = await copyText(exportArea.value);
        setBanner(ok ? "success" : "danger", ok ? "Copied offline backlog JSON backup." : "Copy failed.", 2500);
      },
    });

    const refreshExportBtn = makeBtn("Refresh Export", {
      className: "ghost xs",
      icon: "refresh",
      focusKey: "backup-refresh-export",
      onClick: async () => {
        try {
          const exp = await callServerJson("app_export_backlog");
          state.backupExportText = typeof exp.json === "string" ? exp.json : "";
          exportArea.value = state.backupExportText;
          setBanner("info", `Exported ${String(exp.itemCount ?? 0)} item(s).`, 2200);
        } catch (err) {
          setBanner("danger", err instanceof Error ? err.message : "Export failed");
        }
      },
    });
    body.push(
      exportArea,
      el("div", { class: "gobp-sheet-actions" }, [copyExportBtn, refreshExportBtn]),
      el("div", { class: "gobp-hint" }, ["schemaVersion=1 offline JSON · never leaves this machine."]),
    );
  } else {
    const importArea = el("textarea", {
      class: "gobp-textarea gobp-mono",
      rows: 5,
      readonly: state.backupMerging,
      placeholder: "Paste schemaVersion=1 backup JSON here…",
      "aria-label": "Paste backup JSON to import",
      "data-focus-key": "backup-import-json",
    });
    importArea.value = state.backupImportText;

    const previewBtn = el(
      "button",
      {
        class: "gobp-btn ghost xs",
        type: "button",
        disabled: state.backupInFlight,
        "data-focus-key": "backup-preview",
      },
      [svgIcon("eye", 14), el("span", { class: "gobp-btn-label" }, ["Preview Import"])],
    );
    const mergeBtn = el(
      "button",
      {
        class: "gobp-btn primary xs",
        type: "button",
        disabled: !state.backupCanMerge || state.backupInFlight,
        "data-focus-key": "backup-merge",
      },
      [svgIcon("check", 14), el("span", { class: "gobp-btn-label" }, ["Apply Merge"])],
    );
    const summaryEl = el("div", { class: "gobp-hint", hidden: !state.backupPreviewSummary }, [
      state.backupPreviewSummary,
    ]);
    const errorsSlot = el(
      "div",
      {},
      state.backupPreviewErrors.slice(0, 5).map((e) => el("div", { class: "gobp-hint" }, [`• ${e}`])),
    );

    importArea.addEventListener("input", () => {
      // Never unlock or mutate state while a merge RPC is actively committing to disk
      if (state.backupMerging) return;
      state.backupImportText = importArea.value;
      state.backupCanMerge = false;
      state.backupRequestId++;
      state.backupInFlight = false;
      state.backupPreviewSummary = "";
      state.backupPreviewErrors = [];
      mergeBtn.disabled = true;
      previewBtn.disabled = false;
      summaryEl.textContent = "";
      summaryEl.hidden = true;
      errorsSlot.replaceChildren();
    });

    previewBtn.addEventListener("click", async () => {
      if (state.backupInFlight) return;
      const rawSnapshot = state.backupImportText;
      const reqId = ++state.backupRequestId;
      state.backupInFlight = true;
      previewBtn.disabled = true;
      mergeBtn.disabled = true;
      try {
        const res = await callServerJson("app_import_backlog", {
          rawJson: rawSnapshot,
          mode: "preview",
        });
        if (reqId !== state.backupRequestId) return;
        const newIds = Array.isArray(res.newIds) ? res.newIds : [];
        const dupIds = Array.isArray(res.duplicateIds) ? res.duplicateIds : [];
        state.backupPreviewErrors = Array.isArray(res.errors) ? (res.errors as string[]) : [];
        state.backupCanMerge = Boolean(res.ok) && newIds.length > 0;
        state.backupPreviewSummary = res.ok
          ? `Preview: ${newIds.length} new, ${dupIds.length} unique duplicate(s) skipped, ${String(res.skippedCount ?? 0)} total skipped.`
          : `Invalid backup: ${state.backupPreviewErrors[0] ?? "validation failed"}`;
      } catch (err) {
        if (reqId !== state.backupRequestId) return;
        setBanner("danger", err instanceof Error ? err.message : "Preview failed");
      } finally {
        if (reqId === state.backupRequestId) {
          state.backupInFlight = false;
          renderMain();
        }
      }
    });

    mergeBtn.addEventListener("click", async () => {
      if (!state.backupCanMerge || state.backupInFlight || state.backupMerging) return;
      const rawSnapshot = state.backupImportText;
      const reqId = ++state.backupRequestId;
      state.backupInFlight = true;
      state.backupMerging = true;
      importArea.readOnly = true;
      previewBtn.disabled = true;
      mergeBtn.disabled = true;
      try {
        const res = await callServerJson("app_import_backlog", {
          rawJson: rawSnapshot,
          mode: "merge",
        });
        // Always sync disk->UI backlog state whenever merge committed on disk, even if panel closed mid-flight
        if (res.ok && res.applied) {
          await refreshBacklog();
          try {
            const exp = await callServerJson("app_export_backlog");
            state.backupExportText = typeof exp.json === "string" ? exp.json : "";
          } catch {
            // Non-fatal; user can click Refresh Export
          }
        }
        if (reqId !== state.backupRequestId) return;
        const newIds = Array.isArray(res.newIds) ? res.newIds : [];
        state.backupCanMerge = false;
        state.backupImportText = "";
        state.backupPreviewErrors = Array.isArray(res.errors) ? (res.errors as string[]) : [];
        state.backupPreviewSummary = res.ok
          ? `Merged ${newIds.length} new item(s). Existing items preserved.`
          : `Merge rejected: ${state.backupPreviewErrors.join("; ") || "invalid"}`;
        setBanner(res.ok ? "success" : "danger", state.backupPreviewSummary, 4000);
      } catch (err) {
        if (reqId !== state.backupRequestId) return;
        setBanner("danger", err instanceof Error ? err.message : "Merge failed");
      } finally {
        state.backupMerging = false;
        // Always release the in-flight flag so a mid-flight close can never leave Preview permanently disabled
        state.backupInFlight = false;
        if (reqId === state.backupRequestId) {
          renderMain();
        }
      }
    });

    body.push(
      importArea,
      el("div", { class: "gobp-sheet-actions" }, [previewBtn, mergeBtn]),
      summaryEl,
      errorsSlot,
      el("div", { class: "gobp-hint" }, ["Preview before merge · existing item IDs are never overwritten."]),
    );
  }

  return el("div", { class: "gobp-sheet gobp-backup-panel", role: "region", "aria-label": "Offline backlog backup export and import" }, [
    el("div", { class: "gobp-sheet-head" }, [
      el("span", { class: "gobp-sheet-title" }, ["Offline Backup"]),
      tabSwitch,
      closeBtn,
    ]),
    ...body,
  ]);
}

async function runWithBacklogLock(itemId: string, fn: () => Promise<void>): Promise<void> {
  if (state.inFlightBacklogIds.has(itemId)) return;
  state.inFlightBacklogIds.add(itemId);
  try {
    await fn();
  } catch (error) {
    setBanner("danger", error instanceof Error ? error.message : "Backlog action failed");
  } finally {
    state.inFlightBacklogIds.delete(itemId);
  }
}

function renderBacklogRow(item: BacklogItem): HTMLElement {
  const globalIdx = state.backlogItems.findIndex((x) => x.id === item.id);
  const formatted = formatTargetedPrompt({
    slashPrefix: item.recipient.mode === "target" ? "/oma-orchestration" : "",
    dispatchMode: item.dispatchMode,
    newOrchestratorRole: item.newOrchestratorRole,
    spawnScope: item.spawnScope,
    recipient: item.recipient,
    body: item.body,
  });

  const targetChip =
    item.dispatchMode === "spawn-new-orchestrator"
      ? el("span", { class: "gobp-target-chip accent" }, [
          `Spawn: ${item.newOrchestratorRole || "Sub-Orchestrator"} (${item.spawnScope === "new-session" ? "new chat" : "nested"})`,
        ])
      : item.recipient.mode === "target"
        ? el("span", { class: "gobp-target-chip accent" }, [
            `${item.recipient.syntaxToken} (${shortId(item.recipient.conversationId)})`,
          ])
        : el("span", { class: "gobp-target-chip" }, ["General Session"]);

  const isSent = item.status === "sent";
  const confirmingResend = isSent && state.pendingResendId === item.id;
  const sendLabel = !canMessage()
    ? "Copy Prompt"
    : confirmingResend
      ? "Confirm?"
      : isSent
        ? "Resend"
        : item.dispatchMode === "spawn-new-orchestrator"
          ? "Spawn"
          : "Send";
  const sendClass = confirmingResend ? "danger" : !canMessage() ? "tonal" : isSent ? "outline" : "tonal";
  const sendBtn = makeBtn(sendLabel, {
    className: `${sendClass} xs`,
    icon: !canMessage() ? "copy" : item.dispatchMode === "spawn-new-orchestrator" && !isSent ? "play" : "send",
    focusKey: `backlog-send-${item.id}`,
    title: canMessage()
      ? isSent
        ? "Already sent — click twice to confirm resend (prevents duplicates)"
        : item.dispatchMode === "spawn-new-orchestrator"
          ? item.spawnScope === "new-session"
            ? "Spawn & Send in a new dedicated orchestrator conversation"
            : "Spawn & Send as a nested sub-orchestrator"
          : "Send this prompt now"
      : "Messaging unavailable in global sidebar view — click to copy prompt",
  });
  sendBtn.addEventListener("click", () => {
    if (canMessage() && isSent && !confirmingResend) {
      clearPendingResendTimer();
      state.pendingResendId = item.id;
      renderBacklogListOnly();
      state.pendingResendTimer = setTimeout(() => {
        state.pendingResendTimer = undefined;
        if (state.pendingResendId === item.id) {
          state.pendingResendId = null;
          if (state.tab === "backlog") renderBacklogListOnly();
        }
      }, 4500);
      return;
    }
    clearPendingResendTimer();
    state.pendingResendId = null;
    void runWithBacklogLock(item.id, async () => {
      const res = await dispatchMessage({
        text: formatted,
        spawnNewSession: item.dispatchMode === "spawn-new-orchestrator" && item.spawnScope === "new-session",
        label: `"${item.title}"`,
      });
      if (res.ok) {
        await callServerJson("app_upsert_backlog_item", {
          id: item.id,
          kind: item.kind,
          title: item.title,
          body: item.body,
          status: "sent",
          tags: item.tags,
          dispatchMode: item.dispatchMode,
          ...(item.newOrchestratorRole ? { newOrchestratorRole: item.newOrchestratorRole } : {}),
          ...(item.spawnScope ? { spawnScope: item.spawnScope } : {}),
          recipient: item.recipient,
          sentAt: new Date().toISOString(),
        });
        await refreshBacklog();
      }
    });
  });

  const attachBtn = makeBtn("Attach", {
    className: "ghost xs",
    icon: "attach",
    focusKey: `backlog-attach-${item.id}`,
    disabled: !canUpdateContext(),
    title: canUpdateContext()
      ? "Attach to your next message as a context pill"
      : "Unavailable in global sidebar view",
    onClick: () => {
      void attachToContext(`Backlog: ${item.title}`, formatted);
    },
  });

  const editBtn = makeBtn("Edit", {
    className: "ghost xs",
    icon: "pencil",
    focusKey: `backlog-edit-${item.id}`,
    onClick: () => startEditBacklogItem(item),
  });

  const expanded = state.expandedBacklogActionsId === item.id;
  const moreBtn = makeIconBtn({
    icon: "more",
    label: `More actions for ${item.title}`,
    title: "More actions",
    className: "sm",
    focusKey: `backlog-more-${item.id}`,
    pressed: expanded,
    onClick: () => {
      state.expandedBacklogActionsId = expanded ? null : item.id;
      renderBacklogListOnly();
    },
  });
  moreBtn.setAttribute("aria-haspopup", "true");

  const actions = el("div", { class: "gobp-backlog-actions" }, [
    sendBtn,
    attachBtn,
    editBtn,
    el("span", { class: "gobp-spacer" }),
    moreBtn,
  ]);

  let secondary: HTMLElement | null = null;
  if (expanded) {
    const copyBtn = canMessage()
      ? makeBtn("Copy", {
          className: "ghost xs",
          icon: "copy",
          focusKey: `backlog-copy-${item.id}`,
          onClick: async () => {
            const ok = await copyText(formatted);
            setBanner(ok ? "success" : "danger", ok ? `Copied "${item.title}".` : "Copy failed.", 2500);
          },
        })
      : null;

    const nextToggleStatus: "draft" | "held" = item.status === "held" ? "draft" : "held";
    const holdBtn = makeBtn(item.status === "held" ? "Un-hold" : "Hold", {
      className: "ghost xs",
      icon: item.status === "held" ? "play" : "pause",
      focusKey: `backlog-hold-${item.id}`,
      onClick: () => {
        void runWithBacklogLock(item.id, async () => {
          await callServerJson("app_upsert_backlog_item", {
            id: item.id,
            title: item.title,
            body: item.body,
            status: nextToggleStatus,
          });
          await refreshBacklog();
        });
      },
    });

    const upBtn = makeBtn("Move up", {
      className: "ghost xs",
      icon: "arrowUp",
      focusKey: `backlog-up-${item.id}`,
      disabled: globalIdx <= 0,
      onClick: () => {
        if (globalIdx <= 0) return;
        void runWithBacklogLock(item.id, async () => {
          const ids = state.backlogItems.map((i) => i.id);
          [ids[globalIdx - 1], ids[globalIdx]] = [ids[globalIdx]!, ids[globalIdx - 1]!];
          await callServerJson("app_reorder_backlog", { orderedIds: ids });
          await refreshBacklog();
        });
      },
    });

    const downBtn = makeBtn("Move down", {
      className: "ghost xs",
      icon: "arrowDown",
      focusKey: `backlog-down-${item.id}`,
      disabled: globalIdx < 0 || globalIdx >= state.backlogItems.length - 1,
      onClick: () => {
        if (globalIdx < 0 || globalIdx >= state.backlogItems.length - 1) return;
        void runWithBacklogLock(item.id, async () => {
          const ids = state.backlogItems.map((i) => i.id);
          [ids[globalIdx], ids[globalIdx + 1]] = [ids[globalIdx + 1]!, ids[globalIdx]!];
          await callServerJson("app_reorder_backlog", { orderedIds: ids });
          await refreshBacklog();
        });
      },
    });

    const confirmingDelete = state.pendingDeleteId === item.id;
    const deleteBtn = makeBtn(confirmingDelete ? "Confirm?" : "Delete", {
      className: `${confirmingDelete ? "danger" : "ghost"} xs`,
      icon: "trash",
      focusKey: `backlog-delete-${item.id}`,
      title: confirmingDelete ? "Click again to delete (Undo available after)" : "Delete this backlog item",
      onClick: () => {
        if (!confirmingDelete) {
          clearPendingDeleteTimer();
          state.pendingDeleteId = item.id;
          renderBacklogListOnly();
          state.pendingDeleteTimer = setTimeout(() => {
            state.pendingDeleteTimer = undefined;
            if (state.pendingDeleteId === item.id) {
              state.pendingDeleteId = null;
              if (state.tab === "backlog") renderBacklogListOnly();
            }
          }, 4000);
          return;
        }
        clearPendingDeleteTimer();
        state.pendingDeleteId = null;
        const deletedSnapshot: BacklogItem = {
          ...item,
          tags: [...item.tags],
          recipient: { ...item.recipient },
        };
        void runWithBacklogLock(item.id, async () => {
          const delRes = await callServerJson("app_delete_backlog_item", { id: item.id });
          await refreshBacklog();
          if (delRes.deleted === false) {
            setBanner("warning", `"${deletedSnapshot.title}" was already removed.`, 3000);
            return;
          }
          if (state.undoDeleted?.timer) {
            clearTimeout(state.undoDeleted.timer);
          }
          const undoTimer = setTimeout(() => {
            if (state.undoDeleted?.item.id === deletedSnapshot.id) {
              state.undoDeleted = null;
            }
          }, 8000);
          state.undoDeleted = { item: deletedSnapshot, timer: undoTimer };
          setBanner("info", `Deleted "${deletedSnapshot.title}".`, 8000, {
            label: "Undo",
            onAction: () => {
              const snap = state.undoDeleted?.item;
              if (!snap || snap.id !== deletedSnapshot.id) return;
              if (state.undoDeleted?.timer) clearTimeout(state.undoDeleted.timer);
              state.undoDeleted = null;
              void runWithBacklogLock(snap.id, async () => {
                await callServerJson("app_upsert_backlog_item", {
                  id: snap.id,
                  kind: snap.kind,
                  title: snap.title,
                  body: snap.body,
                  status: snap.status,
                  tags: [...snap.tags],
                  order: snap.order - 0.5, // restore to original slot even for item 0
                  dispatchMode: snap.dispatchMode,
                  ...(snap.newOrchestratorRole ? { newOrchestratorRole: snap.newOrchestratorRole } : {}),
                  ...(snap.spawnScope ? { spawnScope: snap.spawnScope } : {}),
                  recipient: { ...snap.recipient },
                  ...(snap.sentAt ? { sentAt: snap.sentAt } : {}),
                  createdAt: snap.createdAt,
                });
                await refreshBacklog();
                if (!state.undoDeleted) {
                  setBanner("success", `Restored "${snap.title}".`, 2800);
                }
              });
            },
          });
        });
      },
    });

    secondary = el("div", { class: "gobp-backlog-secondary" }, [copyBtn, holdBtn, upBtn, downBtn, deleteBtn]);
  }

  const statusDotClass =
    item.status === "sent" ? "success" : item.status === "held" ? "warning" : "muted";
  const statusText = item.status === "sent" && item.sentAt ? `Sent ${formatTime(item.sentAt)}` : item.status;

  return el("article", { class: "gobp-backlog-row" }, [
    el("div", { class: "gobp-backlog-head" }, [
      el("span", { class: `status-dot ${statusDotClass}`, title: `${item.kind} · ${item.status}` }),
      el("span", { class: "gobp-backlog-title" }, [item.title]),
      el("span", { class: "gobp-backlog-status" }, [statusText]),
    ]),
    el("div", { class: "gobp-backlog-meta" }, [
      targetChip,
      el("span", { class: "gobp-backlog-tags" }, [
        item.tags.length > 0 ? item.tags.map((t) => `#${t}`).join(" ") : "",
      ]),
    ]),
    el("p", { class: "gobp-backlog-body" }, [item.body || "(empty body)"]),
    actions,
    secondary,
  ]);
}

function renderMain(): void {
  if (!mainSlot) return;
  closeSelectMenu(false);
  mainSlot.setAttribute("aria-labelledby", `gobp-tab-${state.tab}`);
  const focusKey = captureFocusKey(mainSlot);
  if (state.tab === "orchestrators") {
    destroyEditorAutocompletes();
    clearPendingCardTimers();
    backlogListSlot = null;
  }
  const nodes = state.tab === "orchestrators" ? renderOrchestratorsView() : renderBacklogView();
  mainSlot.replaceChildren(...nodes);
  restoreFocusKey(mainSlot, focusKey);
}

// ---------------------------------------------------------------------------
// Unified Inspector rendering: Proof | Policy | Stalls
// ---------------------------------------------------------------------------

function propRow(key: string, value: string | Node, mono = false): HTMLElement {
  return el("div", { class: "gobp-prop-row" }, [
    el("span", { class: "gobp-prop-key" }, [key]),
    el("span", { class: `gobp-prop-val${mono ? " gobp-mono" : ""}` }, [value]),
  ]);
}

function registryTagTone(status: string): "success" | "info" | "neutral" | "warning" | "danger" {
  if (status === "oma-registered") return "success";
  if (status === "workspace-registered") return "info";
  if (status === "plugin-registered") return "neutral";
  if (status === "custom-defined") return "warning";
  return "danger";
}

function renderSessionOverview(): HTMLElement[] {
  const sessionId = state.activeSessionId;
  if (!sessionId) {
    return [
      el("div", { class: "gobp-empty" }, [
        "No active session selected. Open the panel from a conversation or pick a session in the header.",
      ]),
    ];
  }
  const tree = state.tree;
  const root = tree?.root ?? null;
  const out: HTMLElement[] = [];

  const quick = el("div", { class: "gobp-quick-actions" }, [
    root
      ? makeBtn("Inspect Root Orchestrator", {
          className: "tonal xs",
          icon: "eye",
          focusKey: "overview-root",
          onClick: () => openProofForNode(root.conversationId),
        })
      : null,
    makeBtn("Session Policy", {
      className: "ghost xs",
      icon: "sliders",
      focusKey: "overview-policy",
      onClick: () => openPolicyForSession(),
    }),
    makeBtn("Stall Audit", {
      className: "ghost xs",
      icon: "bug",
      focusKey: "overview-stalls",
      onClick: () => openStallInspector({ nodeId: null }),
    }),
  ]);
  out.push(quick);

  const sess = state.sessions.find((s) => s.sessionId === sessionId);
  const stalledSummaryText = state.stallSummary
    ? state.stallSummary.stalledCount > 0
      ? `${state.stallSummary.stalledCount} stalled (${state.stallSummary.autoRecoverableCount} auto · ${state.stallSummary.humanGateCount} gate)`
      : "None"
    : "Not audited";
  const customScopeCount = Object.values(state.reviewSummaryByScopeId).filter((r) => r?.hasOwnOverride).length;
  const complianceText = tree
    ? tree.compliance.compliant
      ? `OMA Compliant (${tree.compliance.ownedAgentCount} owned)`
      : `${tree.compliance.unregisteredCount} unregistered agent type(s)`
    : "No tree";

  out.push(
    el("section", { class: "gobp-prop-section" }, [
      el("h3", { class: "gobp-prop-heading" }, ["Session"]),
      el("div", { class: "gobp-prop-list" }, [
        propRow("Session ID", sessionId, true),
        root ? propRow("Root orchestrator", `${nodeRole(root)} (${shortId(root.conversationId)})`) : null,
        sess ? propRow("Transcript", `${formatBytes(sess.sizeBytes)} · modified ${formatTime(sess.modifiedAt)}`) : null,
        propRow("Nodes", tree ? `${tree.stats.nodeCount} total · depth ${tree.stats.maxDepthReached}` : "—"),
        tree
          ? propRow(
              "Breakdown",
              `${tree.stats.runningCount} running · ${tree.stats.idleCount} idle · ${tree.stats.killedCount} killed`,
            )
          : null,
        propRow("Registry", complianceText),
        propRow(
          "Review policy",
          customScopeCount > 0
            ? `${customScopeCount} custom scope override(s)`
            : "Default (no policy override)",
        ),
        propRow("Stalls", stalledSummaryText),
        tree && tree.warningCount > 0 ? propRow("Warnings", `${tree.warningCount} transcript warning(s)`) : null,
      ].filter((x): x is HTMLElement => x !== null)),
    ]),
  );
  if (tree?.stats.truncatedByLimits) {
    out.push(
      el("div", { class: "gobp-hint" }, [
        "Session tree was truncated by safety limits; only loaded nodes are shown.",
      ]),
    );
  }
  return out;
}

function renderProofTab(node: CompactNode | null): HTMLElement[] {
  if (!node) return renderSessionOverview();
  const out: HTMLElement[] = [];

  const proofForThisNode = state.proofNodeId === node.conversationId ? state.proofPacket : null;
  const nodeStall = state.stallSummary?.stalledByNodeId[node.conversationId];
  const uri = proofForThisNode?.transcriptUri ?? node.transcriptUri;
  const validUri = isSafeFileUri(uri);

  const openBtn = makeBtn("Open Transcript", {
    className: "tonal xs",
    icon: "external",
    focusKey: "proof-open-transcript",
    disabled: !validUri,
    title: validUri ? "Open transcript in Antigravity fileView pane" : "Transcript URI unavailable or invalid",
    onClick: () => void openTranscriptInAuxPane(uri),
  });
  const copyUriBtn = makeBtn("Copy URI", {
    className: "ghost xs",
    icon: "copy",
    focusKey: "proof-copy-uri",
    disabled: !uri,
    onClick: () => void copyWithBanner(uri, "Copied transcript URI."),
  });
  const copyIdBtn = makeBtn("Copy ID", {
    className: "ghost xs",
    icon: "copy",
    focusKey: "proof-copy-id",
    onClick: () => void copyWithBanner(node.conversationId, "Copied conversationId."),
  });
  const proofDebugBtn = nodeStall
    ? makeBtn(nodeStall.autoRecoverable ? "Debug Stall" : "Inspect Gate", {
        className: `xs ${nodeStall.autoRecoverable ? "danger" : "ghost"}`,
        icon: nodeStall.autoRecoverable ? "bug" : "shield",
        focusKey: "proof-debug",
        title: nodeStall.autoRecoverable
          ? "Spawn Stall Recovery Orchestrator + debug-investigator"
          : "Human gate — inspect required manual action",
        onClick: () => {
          if (nodeStall.autoRecoverable) {
            void triggerStallRecovery(node.conversationId);
          } else {
            openStallInspector({ nodeId: node.conversationId, focusStallNodeId: node.conversationId });
          }
        },
      })
    : null;

  out.push(el("div", { class: "gobp-quick-actions" }, [openBtn, copyUriBtn, copyIdBtn, proofDebugBtn]));

  if (state.proofLoading || (state.proofNodeId !== node.conversationId && !state.proofError)) {
    out.push(el("div", { class: "gobp-loading" }, ["Loading verifiable proof packet…"]));
    return out;
  }
  if (state.proofError && state.proofNodeId === node.conversationId) {
    out.push(el("div", { class: "gobp-empty" }, [state.proofError]));
    out.push(
      el("div", { class: "gobp-quick-actions" }, [
        makeBtn("Retry Proof Load", {
          className: "ghost xs",
          icon: "refresh",
          focusKey: "proof-retry",
          onClick: () => void loadProofForNode(node.conversationId),
        }),
      ]),
    );
    return out;
  }
  const proof = proofForThisNode;
  if (!proof) {
    out.push(el("div", { class: "gobp-empty" }, ["No proof packet available."]));
    return out;
  }

  // Lineage breadcrumb (ancestors clickable, current muted)
  const lineage = proof.parentLineage ?? [];
  if (lineage.length > 0) {
    const items: Node[] = [];
    lineage.forEach((entry, idx) => {
      if (idx > 0) {
        items.push(el("span", { class: "gobp-lineage-sep", "aria-hidden": "true" }, [svgIcon("chevronRight", 12)]));
      }
      const isLast = idx === lineage.length - 1;
      const label = `${entry.role ?? entry.typeName} (${shortId(entry.conversationId)})`;
      if (isLast) {
        items.push(el("span", { class: "gobp-lineage-current", title: entry.conversationId }, [label]));
      } else if (getNode(entry.conversationId)) {
        const lb = el(
          "button",
          {
            class: "gobp-link-btn",
            type: "button",
            title: `Inspect ${entry.role ?? entry.typeName} (${entry.conversationId})`,
            "data-focus-key": `lineage-${entry.conversationId}`,
          },
          [label],
        );
        lb.addEventListener("click", () => openProofForNode(entry.conversationId, null, "inspector-tab-proof"));
        items.push(lb);
      } else {
        items.push(el("span", { class: "gobp-lineage-current", title: entry.conversationId }, [label]));
      }
    });
    out.push(el("div", { class: "gobp-lineage", "aria-label": "Parent lineage" }, items));
  }

  out.push(
    el("section", { class: "gobp-prop-section" }, [
      el("h3", { class: "gobp-prop-heading" }, ["Identity & Status"]),
      el("div", { class: "gobp-prop-list" }, [
        propRow("Conversation ID", proof.conversationId, true),
        propRow("Parent", proof.parentConversationId ?? "— (root)", Boolean(proof.parentConversationId)),
        propRow("Kind / depth", `${proof.kind} · depth ${proof.depth}`),
        propRow("Agent type", proof.typeName),
        propRow("Role", proof.role ?? "—"),
        propRow("Status", `${proof.liveStatus} · ${proof.statusSource}`),
        propRow("Model", proof.resolvedModel ?? proof.requestedModel ?? proof.parentModel ?? "—"),
        propRow("Transcript", `${proof.lineCount} lines · mtime ${formatTime(proof.transcriptMtime)}`),
        propRow("Path", proof.transcriptPath, true),
      ]),
    ]),
  );

  out.push(
    el("section", { class: "gobp-prop-section" }, [
      el("h3", { class: "gobp-prop-heading" }, ["Agent Type Proof"]),
      el("div", { class: "gobp-prop-list" }, [
        propRow("Registry", makeTag(proof.omaProof.status, registryTagTone(proof.omaProof.status))),
        proof.omaProof.description ? propRow("Description", proof.omaProof.description) : null,
        proof.omaProof.definitionHash ? propRow("Def SHA-256", proof.omaProof.definitionHash, true) : null,
        proof.omaProof.definitionPath ? propRow("Definition", proof.omaProof.definitionPath, true) : null,
        proof.omaProof.definedAtLine !== undefined
          ? propRow("Defined at", `L${proof.omaProof.definedAtLine}`, true)
          : null,
      ].filter((x): x is HTMLElement => x !== null)),
    ]),
  );

  const renderProofRef = (label: string, ref: TranscriptProofRef): HTMLElement => {
    const copyHashBtn = makeIconBtn({
      icon: "copy",
      label: "Copy SHA-256 hash",
      title: "Copy full SHA-256 hash",
      className: "sm",
      iconSize: 14,
      focusKey: `proof-copy-hash-${ref.toolName}`,
      onClick: () => void copyWithBanner(ref.sha256ExcerptHash, "Copied SHA-256 hash."),
    });
    return el("section", { class: "gobp-prop-section" }, [
      el("h3", { class: "gobp-prop-heading" }, [`${label} · L${ref.lineNumber} @ ${ref.byteOffset} B`]),
      el("div", { class: "gobp-prop-list" }, [
        propRow("Tool", ref.toolName, true),
        propRow("Line / offset", `L${ref.lineNumber} @ ${ref.byteOffset} (${ref.byteLength} B)`, true),
        el("div", { class: "gobp-prop-row" }, [
          el("span", { class: "gobp-prop-key" }, ["SHA-256"]),
          el("div", { class: "gobp-prop-val gobp-hash-row" }, [
            el("span", { class: "gobp-mono" }, [ref.sha256ExcerptHash]),
            copyHashBtn,
          ]),
        ]),
      ]),
      el("div", { class: "gobp-hint" }, [
        "SHA-256 covers the raw unredacted server-side transcript line bytes before excerpt redaction.",
      ]),
      el("pre", { class: "gobp-code-box" }, [ref.rawExcerptRedacted]),
    ]);
  };

  if (proof.invocationProof) {
    out.push(renderProofRef("Invocation Proof", proof.invocationProof));
  }
  if (proof.killProof) {
    out.push(renderProofRef("Kill Proof", proof.killProof));
  }
  if (proof.warnings.length > 0) {
    out.push(
      el("section", { class: "gobp-prop-section" }, [
        el("h3", { class: "gobp-prop-heading" }, [`Warnings (${proof.warnings.length})`]),
        ...proof.warnings.map((w) => el("div", { class: "gobp-hint" }, [`[${w.code}] ${w.message}`])),
      ]),
    );
  }
  return out;
}

// ---- Policy tab -----------------------------------------------------------

function updatePolicyChrome(): void {
  if (!inspectorSlot) return;
  const tag = inspectorSlot.querySelector<HTMLElement>(".gobp-policy-tag");
  if (tag) {
    tag.textContent = state.policyDirty ? "Unsaved changes" : state.policyOwnOverride ? "Custom" : "Inherited";
    tag.classList.toggle("dirty", state.policyDirty);
    tag.classList.toggle("custom", !state.policyDirty && state.policyOwnOverride);
  }
  const busy = state.policySaving || state.policyResetting;
  const saveBtn = inspectorSlot.querySelector<HTMLButtonElement>('[data-focus-key="policy-save"]');
  if (saveBtn) saveBtn.disabled = !state.policyDirty || busy;
  const resetBtn = inspectorSlot.querySelector<HTMLButtonElement>('[data-focus-key="policy-reset"]');
  if (resetBtn) resetBtn.disabled = !state.policyOwnOverride || busy;
}

function markPolicyDirty(): void {
  state.policyDirty = true;
  updatePolicyChrome();
}

function pickNodeForScope(scopeType: ReviewScopeType, current: PolicyTarget | null): CompactNode | null {
  if (scopeType === "session") return null;
  const currentId = current?.nodeId;
  const currentNode = getNode(currentId);
  if (currentNode && scopeTypeForNode(currentNode) === scopeType) return currentNode;
  for (const n of state.nodeIndex.values()) {
    if (scopeTypeForNode(n) === scopeType) return n;
  }
  return null;
}

function switchPolicyScope(scopeType: ReviewScopeType): void {
  const chosen = pickNodeForScope(scopeType, state.policyTarget);
  if (scopeType !== "session" && !chosen) return;
  const target: PolicyTarget =
    scopeType === "session" || !chosen
      ? policyTargetForNode(null)
      : policyTargetForNode(chosen.conversationId);
  state.policyTarget = target;
  state.inspector.nodeId = target.nodeId;
  state.selectedNodeId = target.nodeId;
  state.inspector.tab = "policy";
  ensurePolicyDraftForTarget({ force: true });
  syncInspectorDataForTab("policy");
  renderMain();
  renderInspector(false, `policy-scope-${scopeType}`);
}

function applyPresetToDraft(preset: ReviewPipelinePreset): void {
  const draft = state.policyDraft;
  if (!draft) return;
  if (preset === "custom") {
    draft.qaPipeline = { ...draft.qaPipeline, preset: "custom" };
  } else {
    const source =
      state.policyData?.presets?.[preset] ??
      FALLBACK_REVIEW_PRESETS[preset];
    const p = normalizePolicy(source);
    draft.enabled = p.enabled;
    draft.ralphLoop = { ...p.ralphLoop };
    draft.qaPipeline = { ...p.qaPipeline, preset };
    draft.gates = { ...p.gates };
    draft.spawnPolicy = { ...p.spawnPolicy, allowedAgentTypes: [...p.spawnPolicy.allowedAgentTypes] };
    state.policyAllowedTypesText = draft.spawnPolicy.allowedAgentTypes.join(", ");
  }
  state.policyDirty = true;
  renderInspector(false, "policy-preset");
}

async function savePolicy(): Promise<void> {
  if (state.policySaving || state.policyResetting) return;
  const target = state.policyTarget;
  const draft = state.policyDraft;
  if (!target || !target.scopeId || !draft) {
    setBanner("warning", "Select a policy scope with an active session before saving.", 3500);
    return;
  }
  const built = draftToPolicy(draft, state.policyAllowedTypesText);
  if (!built.ok) {
    setBanner("danger", built.error, 5000);
    return;
  }
  state.policySaving = true;
  renderInspector(false);
  try {
    const presetName = built.policy.qaPipeline.preset !== "custom" ? built.policy.qaPipeline.preset : undefined;
    await callServerJson("app_upsert_review_settings", {
      scopeType: target.scopeType,
      scopeId: target.scopeId,
      ...(presetName ? { preset: presetName } : {}),
      patch: {
        enabled: built.policy.enabled,
        ralphLoop: built.policy.ralphLoop,
        qaPipeline: built.policy.qaPipeline,
        gates: built.policy.gates,
        spawnPolicy: built.policy.spawnPolicy,
        customProperties: built.policy.customProperties,
        notes: built.policy.notes,
      },
    });
    state.policyDirty = false;
    state.policyOwnOverride = true;
    state.reviewSummaryByScopeId[target.scopeId] = {
      hasOwnOverride: true,
      preset: built.policy.qaPipeline.preset,
    };
    setBanner("success", `Saved ${target.scopeType} policy for ${shortId(target.scopeId)}.`, 3200);
    state.policySaving = false;
    await loadPolicyData("policy-save");
  } catch (error) {
    setBanner("danger", error instanceof Error ? error.message : "Failed to save review policy", 5000);
  } finally {
    state.policySaving = false;
    renderInspector(false, "policy-save");
  }
}

async function resetPolicyToInherited(): Promise<void> {
  if (state.policyResetting || state.policySaving) return;
  const target = state.policyTarget;
  if (!target || !target.scopeId) return;
  state.policyResetting = true;
  renderInspector(false);
  try {
    const res = await callServerJson("app_delete_review_settings", {
      scopeType: target.scopeType,
      scopeId: target.scopeId,
    });
    state.reviewSummaryByScopeId[target.scopeId] = {
      hasOwnOverride: false,
      preset: state.policyDraft?.qaPipeline.preset,
    };
    state.policyDirty = false;
    state.policyOwnOverride = false;
    setBanner(
      res.deleted === false ? "info" : "success",
      res.deleted === false
        ? `No override existed for ${shortId(target.scopeId)}; already inherited.`
        : `Reset ${target.scopeType} policy for ${shortId(target.scopeId)} to inherited.`,
      3500,
    );
    state.policyResetting = false;
    await loadPolicyData("policy-reset");
  } catch (error) {
    setBanner("danger", error instanceof Error ? error.message : "Failed to reset review policy", 5000);
  } finally {
    state.policyResetting = false;
    renderInspector(false, "policy-reset");
  }
}

async function copyPolicyJson(): Promise<void> {
  const draft = state.policyDraft;
  if (!draft) return;
  const built = draftToPolicy(draft, state.policyAllowedTypesText);
  if (!built.ok) {
    setBanner("danger", built.error, 4500);
    return;
  }
  const ok = await copyText(JSON.stringify(built.policy, null, 2));
  setBanner(ok ? "success" : "danger", ok ? "Copied policy JSON." : "Copy failed.", 2400);
}

async function attachPolicyJson(): Promise<void> {
  const draft = state.policyDraft;
  if (!draft) return;
  const built = draftToPolicy(draft, state.policyAllowedTypesText);
  if (!built.ok) {
    setBanner("danger", built.error, 4500);
    return;
  }
  const target = state.policyTarget;
  const scopeLabel = target ? policyScopeSummary(target) : "Review Policy";
  await attachToContext(`Review Policy · ${scopeLabel}`, JSON.stringify(built.policy, null, 2));
}

function buildPolicyFooter(): HTMLElement | null {
  if (!state.policyTarget?.scopeId) return null;
  const busy = state.policySaving || state.policyResetting;
  const saveBtn = makeBtn(state.policySaving ? "Saving…" : "Save", {
    className: "primary xs",
    icon: "check",
    focusKey: "policy-save",
    disabled: !state.policyDirty || busy,
    title: state.policyDirty ? "Save policy override for this scope" : "No unsaved changes",
    onClick: () => void savePolicy(),
  });
  const resetBtn = makeBtn(state.policyResetting ? "Resetting…" : "Reset to Inherited", {
    className: "ghost xs",
    icon: "refresh",
    focusKey: "policy-reset",
    disabled: !state.policyOwnOverride || busy,
    title: state.policyOwnOverride
      ? "Delete this scope's override so it inherits from its parent"
      : "No local override — already inherited",
    onClick: () => void resetPolicyToInherited(),
  });
  const attachBtn = makeBtn("Attach", {
    className: "ghost xs",
    icon: "attach",
    focusKey: "policy-attach",
    disabled: !canUpdateContext(),
    title: canUpdateContext()
      ? "Attach policy JSON to your next message"
      : "Unavailable in global sidebar view",
    onClick: () => void attachPolicyJson(),
  });
  const copyBtn = makeBtn("Copy JSON", {
    className: "ghost xs",
    icon: "copy",
    focusKey: "policy-copy-json",
    onClick: () => void copyPolicyJson(),
  });
  return el("div", { class: "gobp-inspector-footer" }, [
    saveBtn,
    resetBtn,
    el("span", { class: "gobp-footer-spacer" }),
    attachBtn,
    copyBtn,
  ]);
}

function renderPolicyTab(): HTMLElement[] {
  if (!canCallTools()) {
    return [el("div", { class: "gobp-empty" }, ["Connect to the host to view and edit scoped review policy."])];
  }
  if (state.policyLoading && !state.policyData && !state.policyDraft) {
    return [el("div", { class: "gobp-loading" }, ["Loading review settings…"])];
  }
  if (state.policyError && !state.policyData) {
    return [
      el("div", { class: "gobp-empty" }, [state.policyError]),
      el("div", { class: "gobp-quick-actions" }, [
        makeBtn("Retry Load", {
          className: "ghost xs",
          icon: "refresh",
          focusKey: "policy-retry",
          onClick: () => void loadPolicyData("policy-retry"),
        }),
      ]),
    ];
  }

  if (!state.policyTarget) state.policyTarget = policyTargetForNode(state.inspector.nodeId);
  const target = state.policyTarget;
  if (!target.scopeId) {
    return [
      el("div", { class: "gobp-empty" }, [
        "No active session selected. Open the panel from a conversation to edit scoped review policy.",
      ]),
    ];
  }
  ensurePolicyDraftForTarget();
  const draft = state.policyDraft;
  if (!draft) {
    return [el("div", { class: "gobp-loading" }, ["Preparing policy editor…"])];
  }

  const busy = state.policySaving || state.policyResetting;
  const markDirty = (): void => markPolicyDirty();

  // ---- Scope + preset bar ----
  const hasOrchestratorNode = pickNodeForScope("orchestrator", target) !== null;
  const hasSubagentNode = pickNodeForScope("subagent", target) !== null;
  const scopeBtn = (scopeType: ReviewScopeType, label: string, enabled: boolean, disabledTitle: string): HTMLButtonElement => {
    const btn = makeBtn(label, {
      className: "xs",
      pressed: target.scopeType === scopeType,
      focusKey: `policy-scope-${scopeType}`,
      disabled: !enabled,
      title: enabled ? `Edit ${scopeType} policy` : disabledTitle,
      onClick: () => switchPolicyScope(scopeType),
    });
    return btn;
  };
  const scopeSeg = el("div", { class: "gobp-segmented", role: "group", "aria-label": "Policy scope" }, [
    scopeBtn("session", "Session", true, ""),
    scopeBtn("orchestrator", "Orchestrator", hasOrchestratorNode || target.scopeType === "orchestrator", "No sub-orchestrator in the active session"),
    scopeBtn("subagent", "Subagent", hasSubagentNode || target.scopeType === "subagent", "No subagent in the active session"),
  ]);

  const tagClass = state.policyDirty ? "dirty" : state.policyOwnOverride ? "custom" : "";
  const tagText = state.policyDirty ? "Unsaved changes" : state.policyOwnOverride ? "Custom" : "Inherited";
  const stateTag = el("span", { class: `gobp-policy-tag${tagClass ? ` ${tagClass}` : ""}` }, [tagText]);

  const presetSelect = el(
    "select",
    { "aria-label": "Policy preset", "data-focus-key": "policy-preset", disabled: busy },
    (["fast-3-pass", "custom"] as ReviewPipelinePreset[]).map((p) =>
      el("option", { value: p, selected: draft.qaPipeline.preset === p }, [PRESET_LABELS[p]]),
    ),
  );
  presetSelect.addEventListener("change", () => {
    const val = presetSelect.value;
    if (isPipelinePreset(val)) applyPresetToDraft(val);
  });

  const policyBar = el("div", { class: "gobp-policy-bar" }, [
    el("div", { class: "gobp-policy-bar-row" }, [
      el("span", { class: "gobp-policy-bar-label" }, ["Scope"]),
      scopeSeg,
      stateTag,
    ]),
    el("div", { class: "gobp-policy-bar-row" }, [
      el("span", { class: "gobp-policy-bar-label" }, ["Preset"]),
      makeSelectBox(presetSelect, { className: "gobp-policy-preset" }),
      el("span", { class: "gobp-section-meta" }, [policyScopeSummary(target)]),
    ]),
  ]);
  if (state.policyData?.truncated) {
    policyBar.appendChild(
      el("div", { class: "gobp-hint" }, [
        "Policy payload was truncated (too many scopes); only stored overrides are shown.",
      ]),
    );
  }

  // ---- Shared field builders ----
  const toggleField = (
    labelText: string,
    descText: string,
    checked: boolean,
    onChange: (v: boolean) => void,
    focusKey: string,
  ): HTMLElement => {
    const input = el("input", { type: "checkbox", "aria-label": labelText, "data-focus-key": focusKey });
    input.checked = checked;
    input.addEventListener("change", () => {
      onChange(input.checked);
      markDirty();
    });
    return el("div", { class: "gobp-field-row" }, [
      el("div", { class: "gobp-field-text" }, [
        el("span", { class: "gobp-field-label" }, [labelText]),
        descText ? el("span", { class: "gobp-field-desc" }, [descText]) : null,
      ]),
      el("div", { class: "gobp-field-control" }, [
        el("label", { class: "gobp-switch" }, [input, el("span", { class: "gobp-switch-track" })]),
      ]),
    ]);
  };

  const numberField = (
    labelText: string,
    descText: string,
    value: number,
    opts: { min: number; max: number; step?: number; int?: boolean },
    onChange: (v: number) => void,
    focusKey: string,
  ): HTMLElement => {
    const input = el(
      "input",
      {
        class: "gobp-input gobp-num",
        type: "number",
        min: opts.min,
        max: opts.max,
        step: opts.step ?? 1,
        value: String(value),
        "aria-label": labelText,
        "data-focus-key": focusKey,
      },
      [],
    ) as HTMLInputElement;
    input.addEventListener("change", () => {
      let num = Number(input.value);
      if (input.value.trim() === "" || !Number.isFinite(num)) {
        input.value = String(value);
        return;
      }
      if (opts.int) num = Math.round(num);
      onChange(num);
      markDirty();
    });
    return el("div", { class: "gobp-field-row" }, [
      el("div", { class: "gobp-field-text" }, [
        el("span", { class: "gobp-field-label" }, [labelText]),
        descText ? el("span", { class: "gobp-field-desc" }, [descText]) : null,
      ]),
      el("div", { class: "gobp-field-control" }, [input]),
    ]);
  };

  const selectField = (
    labelText: string,
    descText: string,
    select: HTMLSelectElement,
    focusKey: string,
    onChange: (v: string) => void,
  ): HTMLElement => {
    select.setAttribute("aria-label", labelText);
    select.setAttribute("data-focus-key", focusKey);
    select.addEventListener("change", () => {
      onChange(select.value);
      markDirty();
    });
    return el("div", { class: "gobp-field-row" }, [
      el("div", { class: "gobp-field-text" }, [
        el("span", { class: "gobp-field-label" }, [labelText]),
        descText ? el("span", { class: "gobp-field-desc" }, [descText]) : null,
      ]),
      el("div", { class: "gobp-field-control" }, [makeSelectBox(select, { className: "gobp-field-select" })]),
    ]);
  };

  const detailsGroup = (key: PolicyGroupKey, label: string, badge: string | null, body: HTMLElement[]): HTMLElement => {
    const details = el("details", {
      class: "gobp-prop-group",
      "data-group": key,
      open: state.policyGroups[key],
    });
    details.appendChild(
      el("summary", { class: "gobp-details-summary" }, [
        el("span", { class: "gobp-details-chevron", "aria-hidden": "true" }, [svgIcon("chevronRight", 14)]),
        el("span", { class: "gobp-details-label" }, [label]),
        badge ? el("span", { class: "gobp-details-count" }, [badge]) : null,
      ]),
    );
    details.appendChild(el("div", { class: "gobp-group-body" }, body));
    details.addEventListener("toggle", () => {
      state.policyGroups[key] = details.open;
    });
    return details;
  };

  // ---- Ralph Loop ----
  const ralphBody: HTMLElement[] = [
    toggleField(
      "Review Policy Enabled",
      "Master switch for review enforcement at this scope",
      draft.enabled,
      (v) => {
        draft.enabled = v;
      },
      "policy-enabled",
    ),
    toggleField(
      "Ralph Loop Enabled",
      "Iterate review rounds until pass threshold",
      draft.ralphLoop.enabled,
      (v) => {
        draft.ralphLoop.enabled = v;
      },
      "policy-ralph-enabled",
    ),
    numberField(
      "Min Rounds",
      "Minimum review rounds before passing (0–50)",
      draft.ralphLoop.minRounds,
      { min: 0, max: 50, int: true },
      (v) => {
        draft.ralphLoop.minRounds = v;
      },
      "policy-ralph-min",
    ),
    numberField(
      "Max Rounds",
      "Hard iteration ceiling (1–500)",
      draft.ralphLoop.maxIterations,
      { min: 1, max: 500, int: true },
      (v) => {
        draft.ralphLoop.maxIterations = v;
      },
      "policy-ralph-max",
    ),
    toggleField(
      "Stop on First Pass (Unanimous)",
      "All reviewers must pass at threshold",
      draft.ralphLoop.requireUnanimousPass,
      (v) => {
        draft.ralphLoop.requireUnanimousPass = v;
      },
      "policy-ralph-unanimous",
    ),
  ];

  // ---- QA Pipeline ----
  const reviewerSet = [...KNOWN_REVIEWERS];
  for (const r of draft.qaPipeline.reviewers) {
    if (!reviewerSet.includes(r)) reviewerSet.push(r);
  }
  const reviewerWell = el(
    "div",
    { class: "gobp-well", role: "group", "aria-label": "QA reviewers" },
    reviewerSet.map((reviewer) => {
      const active = draft.qaPipeline.reviewers.includes(reviewer);
      const chip = el(
        "button",
        {
          class: "gobp-check-chip",
          type: "button",
          "aria-pressed": active ? "true" : "false",
          "data-focus-key": `policy-reviewer-${reviewer}`,
          title: active ? `Remove ${reviewer}` : `Add ${reviewer}`,
        },
        [svgIcon(active ? "check" : "plus", 12), reviewer],
      );
      chip.addEventListener("click", () => {
        const cur = draft.qaPipeline.reviewers;
        if (cur.includes(reviewer)) {
          draft.qaPipeline.reviewers = cur.filter((r) => r !== reviewer);
        } else {
          if (cur.length >= 16) {
            setBanner("warning", "Maximum 16 reviewers.", 2500);
            return;
          }
          draft.qaPipeline.reviewers = [...cur, reviewer];
        }
        state.policyDirty = true;
        renderInspector(false);
      });
      return chip;
    }),
  );
  const addReviewerInput = el("input", {
    class: "gobp-input",
    type: "text",
    placeholder: "Add custom reviewer…",
    "aria-label": "Add custom reviewer",
    maxlength: 80,
    "data-focus-key": "policy-add-reviewer",
  });
  const addReviewer = (): void => {
    const val = addReviewerInput.value.trim();
    if (!val) return;
    if (draft.qaPipeline.reviewers.includes(val)) {
      addReviewerInput.value = "";
      return;
    }
    if (draft.qaPipeline.reviewers.length >= 16) {
      setBanner("warning", "Maximum 16 reviewers.", 2500);
      return;
    }
    draft.qaPipeline.reviewers = [...draft.qaPipeline.reviewers, val.slice(0, 80)];
    state.policyDirty = true;
    renderInspector(false, "policy-add-reviewer");
  };
  addReviewerInput.addEventListener("keydown", (ev) => {
    if (ev.key === "Enter") {
      ev.preventDefault();
      addReviewer();
    }
  });
  const addReviewerBtn = makeBtn("Add", {
    className: "ghost xs",
    icon: "plus",
    focusKey: "policy-add-reviewer-btn",
    onClick: addReviewer,
  });

  const modelSelect = el("select", {}, [
    el("option", { value: "gemini-only", selected: draft.qaPipeline.allowedModels === "gemini-only" }, [
      "Gemini Only (Enforced)",
    ]),
    el("option", { value: "inherit-session", selected: draft.qaPipeline.allowedModels === "inherit-session" }, [
      "Inherit Session",
    ]),
    el("option", { value: "custom", selected: draft.qaPipeline.allowedModels === "custom" }, ["Custom"]),
  ]);

  const qaBody: HTMLElement[] = [
    el("div", { class: "gobp-field-stack" }, [
      el("span", { class: "gobp-field-label" }, ["Reviewers"]),
      el("span", { class: "gobp-field-desc" }, [`${countPresetReviewersLabel(draft.qaPipeline.reviewers.length)} · max 16`]),
      reviewerWell,
      el("div", { class: "gobp-inline-add" }, [addReviewerInput, addReviewerBtn]),
    ]),
    selectField(
      "Model Policy",
      "Gemini-only is enforced for QA reviewers by default",
      modelSelect,
      "policy-qa-models",
      (v) => {
        draft.qaPipeline.allowedModels = (v === "inherit-session" || v === "custom" ? v : "gemini-only") as AllowedModelsPolicy;
      },
    ),
    toggleField(
      "Require Inline PR Reviews",
      "Reviewers must leave inline pull-request comments",
      draft.qaPipeline.requireInlinePrReviews,
      (v) => {
        draft.qaPipeline.requireInlinePrReviews = v;
      },
      "policy-qa-inline",
    ),
    toggleField(
      "Require Visual Gate",
      "Visual verification required before passing",
      draft.qaPipeline.requireVisualGate,
      (v) => {
        draft.qaPipeline.requireVisualGate = v;
      },
      "policy-qa-visual",
    ),
    toggleField(
      "Require Verification Evidence",
      "Tests and evidence must be green",
      draft.qaPipeline.requireTestsGreen,
      (v) => {
        draft.qaPipeline.requireTestsGreen = v;
      },
      "policy-qa-tests",
    ),
    toggleField(
      "Require Designer on Dev Team",
      "Every dev team includes a design reviewer",
      draft.qaPipeline.requireDesignerOnDevTeam,
      (v) => {
        draft.qaPipeline.requireDesignerOnDevTeam = v;
      },
      "policy-qa-designer",
    ),
    toggleField(
      "Require Frontend on Dev Team",
      "Every dev team includes a frontend engineer",
      draft.qaPipeline.requireFrontendOnDevTeam,
      (v) => {
        draft.qaPipeline.requireFrontendOnDevTeam = v;
      },
      "policy-qa-frontend",
    ),
  ];

  // ---- Gates ----
  const gatesBody: HTMLElement[] = [
    toggleField(
      "Fail Closed",
      "Block handoff when verification evidence is missing",
      draft.gates.failClosed,
      (v) => {
        draft.gates.failClosed = v;
      },
      "policy-gates-failclosed",
    ),
    toggleField(
      "Close→Reopen Last-Catch Gate",
      "Reopen the PR after close for a final catch pass",
      draft.gates.closeReopenLastCatch,
      (v) => {
        draft.gates.closeReopenLastCatch = v;
      },
      "policy-gates-reopen",
    ),
    toggleField(
      "Golden UI Freeze Guard",
      "Protect frozen UI baselines from unreviewed drift",
      draft.gates.goldenUiFreeze,
      (v) => {
        draft.gates.goldenUiFreeze = v;
      },
      "policy-gates-freeze",
    ),
    toggleField(
      "Auto-Spawn Stall Debugger",
      "Spawn a debug-investigator on auto-recoverable stalls (human gates stay manual)",
      draft.gates.autoSpawnStallDebugger,
      (v) => {
        draft.gates.autoSpawnStallDebugger = v;
      },
      "policy-gates-debugger",
    ),
    numberField(
      "Minimum Passing Score",
      "Reviewer score threshold out of 10",
      draft.gates.minPassingScore,
      { min: 0, max: 10, step: 0.1 },
      (v) => {
        draft.gates.minPassingScore = v;
      },
      "policy-gates-score",
    ),
  ];

  // ---- Spawn & Handoff Policy ----
  const handoffSelect = el("select", {}, [
    el("option", { value: "auto", selected: draft.spawnPolicy.handoffRule === "auto" }, ["Auto"]),
    el("option", { value: "parent-relay-only", selected: draft.spawnPolicy.handoffRule === "parent-relay-only" }, [
      "Parent Relay Only",
    ]),
    el("option", { value: "human-gate-required", selected: draft.spawnPolicy.handoffRule === "human-gate-required" }, [
      "Human Gate Required",
    ]),
    el("option", { value: "deny", selected: draft.spawnPolicy.handoffRule === "deny" }, ["Deny"]),
  ]);
  const allowedTypesInput = el("input", {
    class: "gobp-input",
    type: "text",
    placeholder: "e.g. qa-reviewer, design-reviewer (comma-separated)",
    value: state.policyAllowedTypesText,
    "aria-label": "Allowed agent types",
    "data-focus-key": "policy-spawn-types",
  });
  allowedTypesInput.addEventListener("input", () => {
    state.policyAllowedTypesText = allowedTypesInput.value;
    markDirty();
  });
  const spawnBody: HTMLElement[] = [
    toggleField(
      "Allow Spawn Subagents",
      "Orchestrators may spawn subagents",
      draft.spawnPolicy.allowSpawnSubagents,
      (v) => {
        draft.spawnPolicy.allowSpawnSubagents = v;
      },
      "policy-spawn-subagents",
    ),
    toggleField(
      "Allow Spawn Sub-Orchestrators",
      "Orchestrators may spawn nested sub-orchestrators",
      draft.spawnPolicy.allowSpawnSubOrchestrators,
      (v) => {
        draft.spawnPolicy.allowSpawnSubOrchestrators = v;
      },
      "policy-spawn-suborchestrators",
    ),
    numberField(
      "Max Child Subagents",
      "Per-orchestrator child limit (0–50)",
      draft.spawnPolicy.maxChildSubagents,
      { min: 0, max: 50, int: true },
      (v) => {
        draft.spawnPolicy.maxChildSubagents = v;
      },
      "policy-spawn-maxchildren",
    ),
    numberField(
      "Max Nesting Depth",
      "Hierarchy depth ceiling (1–6)",
      draft.spawnPolicy.maxNestingDepth,
      { min: 1, max: 6, int: true },
      (v) => {
        draft.spawnPolicy.maxNestingDepth = v;
      },
      "policy-spawn-depth",
    ),
    selectField(
      "Handoff Rule",
      "How work is relayed between hierarchy levels",
      handoffSelect,
      "policy-spawn-handoff",
      (v) => {
        draft.spawnPolicy.handoffRule = (v === "parent-relay-only" || v === "human-gate-required" || v === "deny"
          ? v
          : "auto") as SpawnHandoffRule;
      },
    ),
    toggleField(
      "Inherit Parent Policy",
      "Inherit ancestor policy fields not overridden here",
      draft.spawnPolicy.requirePolicyInheritance,
      (v) => {
        draft.spawnPolicy.requirePolicyInheritance = v;
      },
      "policy-spawn-inherit",
    ),
    el("div", { class: "gobp-field-stack" }, [
      el("span", { class: "gobp-field-label" }, ["Allowed Agent Types"]),
      el("span", { class: "gobp-field-desc" }, ["Empty allows all registered types · max 32"]),
      allowedTypesInput,
    ]),
  ];

  // ---- Custom Properties ----
  const customRows: HTMLElement[] = draft.customProps.map((row, idx) => {
    const keyFieldName = `Custom property ${idx + 1} key`;
    const keyInput = el("input", {
      class: "gobp-input",
      type: "text",
      placeholder: "key",
      value: row.key,
      maxlength: 48,
      "aria-label": keyFieldName,
      "data-focus-key": `policy-prop-key-${idx}`,
    });
    keyInput.addEventListener("input", () => {
      row.key = keyInput.value;
      markDirty();
    });
    const typeSel = el(
      "select",
      { "aria-label": `Custom property ${idx + 1} type`, "data-focus-key": `policy-prop-type-${idx}` },
      [
        el("option", { value: "string", selected: row.type === "string" }, ["Text"]),
        el("option", { value: "number", selected: row.type === "number" }, ["Number"]),
        el("option", { value: "boolean", selected: row.type === "boolean" }, ["Boolean"]),
      ],
    );
    typeSel.addEventListener("change", () => {
      const nextType = typeSel.value as CustomPropDraftRow["type"];
      row.type = nextType;
      if (nextType === "boolean") {
        row.value = row.value === "false" ? "false" : "true";
      } else if (nextType === "number") {
        const n = Number(row.value);
        row.value = row.value.trim() !== "" && Number.isFinite(n) ? String(n) : "0";
      } else if (row.value === "true" || row.value === "false") {
        row.value = "";
      }
      markDirty();
      renderInspector(false, `policy-prop-type-${idx}`);
    });
    let valueControl: HTMLElement;
    if (row.type === "boolean") {
      const valSel = el(
        "select",
        { "aria-label": `Custom property ${idx + 1} value`, "data-focus-key": `policy-prop-value-${idx}` },
        [
          el("option", { value: "true", selected: row.value !== "false" }, ["true"]),
          el("option", { value: "false", selected: row.value === "false" }, ["false"]),
        ],
      );
      valSel.addEventListener("change", () => {
        row.value = valSel.value;
        markDirty();
      });
      valueControl = makeSelectBox(valSel);
    } else {
      const valInput = el("input", {
        class: "gobp-input",
        type: "text",
        placeholder: row.type === "number" ? "0" : "value",
        value: row.value,
        maxlength: 256,
        "aria-label": `Custom property ${idx + 1} value`,
        "data-focus-key": `policy-prop-value-${idx}`,
      });
      if (row.type === "number") valInput.setAttribute("inputmode", "decimal");
      valInput.addEventListener("input", () => {
        row.value = valInput.value;
        markDirty();
      });
      valueControl = valInput;
    }
    const removeBtn = makeIconBtn({
      icon: "trash",
      label: `Remove custom property ${idx + 1}`,
      className: "sm",
      iconSize: 14,
      focusKey: `policy-prop-remove-${idx}`,
      onClick: () => {
        draft.customProps.splice(idx, 1);
        state.policyDirty = true;
        renderInspector(false, "policy-add-prop");
      },
    });
    return el("div", { class: "gobp-custom-prop-row" }, [keyInput, makeSelectBox(typeSel), valueControl, removeBtn]);
  });
  if (customRows.length === 0) {
    customRows.push(
      el("div", { class: "gobp-custom-prop-empty" }, [
        "No custom properties. Add key/value pairs to extend this policy object.",
      ]),
    );
  }
  const addPropBtn = makeBtn("Add property", {
    className: "ghost xs",
    icon: "plus",
    focusKey: "policy-add-prop",
    onClick: () => {
      if (draft.customProps.length >= 32) {
        setBanner("warning", "Maximum 32 custom properties.", 2500);
        return;
      }
      draft.customProps.push({ key: "", type: "string", value: "" });
      state.policyDirty = true;
      const newIdx = draft.customProps.length - 1;
      renderInspector(false, `policy-prop-key-${newIdx}`);
    },
  });
  const customBody: HTMLElement[] = [
    el("div", { class: "gobp-custom-props" }, customRows),
    el("div", { class: "gobp-quick-actions" }, [addPropBtn]),
  ];

  // ---- Notes ----
  const notesArea = el("textarea", {
    class: "gobp-textarea gobp-policy-notes",
    placeholder: "Human policy annotations for this scope…",
    "aria-label": "Policy notes",
    maxlength: 4096,
    "data-focus-key": "policy-notes",
  });
  notesArea.value = draft.notes;
  notesArea.addEventListener("input", () => {
    draft.notes = notesArea.value;
    markDirty();
  });
  const notesBody: HTMLElement[] = [notesArea];

  const qaBadge = countPresetReviewersLabel(draft.qaPipeline.reviewers.length);
  const ralphBadge = `${draft.ralphLoop.minRounds} min`;
  const gatesBadge = `${formatNumber(draft.gates.minPassingScore)}/10`;
  const spawnBadge = `depth ${draft.spawnPolicy.maxNestingDepth}`;
  const customBadge = `${draft.customProps.length}`;

  return [
    policyBar,
    detailsGroup("ralph", "Ralph Loop", ralphBadge, ralphBody),
    detailsGroup("qa", "QA Pipeline", qaBadge, qaBody),
    detailsGroup("gates", "Gates", gatesBadge, gatesBody),
    detailsGroup("spawn", "Spawn & Handoff Policy", spawnBadge, spawnBody),
    detailsGroup("custom", "Custom Properties", customBadge, customBody),
    detailsGroup("notes", "Notes", null, notesBody),
  ];
}

// ---- Stalls tab -----------------------------------------------------------

function renderStallsTab(): HTMLElement[] {
  const audit = state.stallAudit && state.stallAuditSessionId === state.activeSessionId ? state.stallAudit : null;

  if (!canCallTools()) {
    return [el("div", { class: "gobp-empty" }, ["Connect to the host to run the 12-mode offline stall audit."])];
  }
  if (state.stallAuditLoading && !audit) {
    return [el("div", { class: "gobp-loading" }, ["Running 12-mode offline stall audit…"])];
  }
  if (state.stallAuditError && !audit) {
    return [
      el("div", { class: "gobp-empty" }, [state.stallAuditError]),
      el("div", { class: "gobp-quick-actions" }, [
        makeBtn("Retry Audit", {
          className: "ghost xs",
          icon: "refresh",
          focusKey: "stalls-retry",
          onClick: () => void loadStallAudit("stalls-retry"),
        }),
      ]),
    ];
  }
  if (!audit) {
    return [
      el("div", { class: "gobp-empty" }, ["No stall audit loaded for the active session."]),
      el("div", { class: "gobp-quick-actions" }, [
        makeBtn("Run 12-Mode Audit", {
          className: "tonal xs",
          icon: "bug",
          focusKey: "stalls-run",
          onClick: () => void loadStallAudit("stalls-run"),
        }),
      ]),
    ];
  }

  const out: HTMLElement[] = [];
  const currentAudit: StallAuditReport = audit;

  // Metrics bar (plain inline metrics, no bordered pills)
  const metric = (dot: string, text: string): HTMLElement =>
    el("span", { class: "gobp-metric" }, [el("span", { class: `status-dot ${dot}` }), text]);
  const reRunBtn = makeBtn("Re-run", {
    className: "ghost xs",
    icon: "refresh",
    focusKey: "stalls-rerun",
    disabled: state.stallAuditLoading,
    onClick: () => void loadStallAudit("stalls-rerun"),
  });
  out.push(
    el("div", { class: "gobp-metrics-bar" }, [
      metric("success", `${currentAudit.healthyCount} healthy`),
      metric("muted", `${currentAudit.waitingOnChildrenCount} waiting`),
      metric(currentAudit.killedCount > 0 ? "danger" : "muted", `${currentAudit.killedCount} killed`),
      metric("danger", `${currentAudit.autoRecoverableCount} auto`),
      metric("warning", `${currentAudit.humanGateCount} gate`),
      reRunBtn,
    ]),
  );

  // Recovery control box (segmented scope — never a clipped select)
  const scopeKey = "recovery-scope";
  const scopeBtnNested = makeBtn("Nested", {
    className: "xs",
    pressed: state.stallSpawnScope === "nested-sub-orchestrator",
    focusKey: `${scopeKey}-nested`,
    title: "Spawn recovery as a nested sub-orchestrator in this session",
    onClick: () => {
      state.stallSpawnScope = "nested-sub-orchestrator";
      syncStallScopeButtons();
    },
  });
  const scopeBtnNew = makeBtn("New Session", {
    className: "xs",
    pressed: state.stallSpawnScope === "new-session",
    focusKey: `${scopeKey}-new`,
    title: "Spawn recovery in a new dedicated conversation",
    onClick: () => {
      state.stallSpawnScope = "new-session";
      syncStallScopeButtons();
    },
  });
  const scopeSeg = el(
    "div",
    { class: "gobp-segmented", role: "group", "aria-label": "Stall recovery scope" },
    [scopeBtnNested, scopeBtnNew],
  );
  const syncStallScopeButtons = (): void => {
    scopeBtnNested.setAttribute("aria-pressed", state.stallSpawnScope === "nested-sub-orchestrator" ? "true" : "false");
    scopeBtnNew.setAttribute("aria-pressed", state.stallSpawnScope === "new-session" ? "true" : "false");
  };

  const autoCount = currentAudit.autoRecoverableCount;
  const inFlight = state.stallRecoveryInFlight;
  const spawnAllBtn = el(
    "button",
    {
      class: "gobp-btn primary xs",
      type: "button",
      "data-stall-action": "spawn",
      "data-focus-key": "stalls-spawn-all",
      disabled: autoCount === 0 || inFlight,
    },
    [
      svgIcon(canMessage() ? "bug" : "copy", 14),
      el("span", { class: "gobp-btn-label" }, [
        inFlight ? "Working…" : canMessage() ? "Spawn Recovery + Debugger" : "Copy Recovery Directive",
      ]),
    ],
  );
  spawnAllBtn.addEventListener("click", () => void triggerStallRecovery());

  const queueBtn = el(
    "button",
    {
      class: "gobp-btn outline xs",
      type: "button",
      "data-stall-action": "queue",
      "data-focus-key": "stalls-queue-all",
      disabled: autoCount === 0 || inFlight,
    },
    [svgIcon("note", 14), el("span", { class: "gobp-btn-label" }, [inFlight ? "Queueing…" : "Queue in Backlog"])],
  );
  queueBtn.addEventListener("click", () => void queueStallRecoveryInBacklog());

  out.push(
    el("div", { class: "gobp-recovery-box" }, [
      el("div", { class: "gobp-recovery-row" }, [
        el("span", { class: "gobp-recovery-label" }, ["Recovery scope"]),
        scopeSeg,
      ]),
      el("div", { class: "gobp-recovery-row" }, [spawnAllBtn, queueBtn]),
      el("div", { class: "gobp-recovery-help" }, [
        canMessage()
          ? "Auto-recoverable stalls only. Human gates are never auto-bypassed — confirm them manually."
          : "Global view: copies the recovery directive to your clipboard. Human gates are never auto-bypassed.",
      ]),
    ]),
  );

  // Active findings (full non-truncated mode code, no badge max-width clipping)
  if (currentAudit.findings.length === 0) {
    out.push(
      el("div", { class: "gobp-empty" }, [
        "Zero stalled agents detected across all 12 modes (healthy waiting_on_children parents excluded).",
      ]),
    );
  } else {
    out.push(
      el("div", { class: "gobp-section-head-row" }, [
        el("div", { class: "gobp-section-head" }, [
          el("span", { class: "gobp-section-title" }, ["Active Findings"]),
          el("span", { class: "gobp-count-badge" }, [String(currentAudit.findings.length)]),
        ]),
      ]),
    );
    for (const f of currentAudit.findings) {
      const focused = state.inspector.focusStallNodeId === f.conversationId;
      const dotCls = f.autoRecoverable ? "danger" : "warning";
      const head = el("div", { class: "gobp-finding-head" }, [
        el("span", { class: `status-dot ${dotCls}` }),
        el("span", { class: "gobp-finding-role" }, [f.role || f.typeName]),
        el("span", { class: "gobp-finding-id" }, [f.shortId || shortId(f.conversationId)]),
        el("span", { class: "gobp-finding-line" }, [f.lineNumber ? `L${f.lineNumber}` : "meta"]),
      ]);
      const titleRow = el("div", { class: "gobp-finding-title-row" }, [
        el("span", { class: "gobp-finding-title" }, [f.label]),
        makeTag(f.autoRecoverable ? "Auto-recoverable" : "Manual gate — do not auto-bypass", f.autoRecoverable ? "danger" : "warning"),
      ]);
      const code = el("div", { class: "gobp-finding-code" }, [f.code]);
      const evidence = el("div", { class: "gobp-finding-evidence" }, [f.evidenceSummary]);
      const playbook = el("div", { class: "gobp-finding-playbook" }, [`Playbook: ${f.resolutionPlaybook}`]);
      let actionRow: HTMLElement;
      if (f.autoRecoverable) {
        const debugOneBtn = el(
          "button",
          {
            class: "gobp-btn danger xs",
            type: "button",
            "data-stall-action": "spawn-one",
            "data-focus-key": `stall-debug-${f.conversationId}`,
            disabled: inFlight,
          },
          [
            svgIcon("bug", 14),
            el("span", { class: "gobp-btn-label" }, [
              inFlight ? "Working…" : canMessage() ? "Debug & Resolve" : "Copy Recovery Directive",
            ]),
          ],
        );
        debugOneBtn.addEventListener("click", () => void triggerStallRecovery(f.conversationId));
        actionRow = el("div", { class: "gobp-finding-action" }, [debugOneBtn]);
      } else {
        actionRow = el("div", { class: "gobp-finding-action" }, [
          makeTag("Manual action required", "warning"),
          el("span", { class: "gobp-hint" }, ["Human gates are never auto-bypassed."]),
        ]);
      }
      out.push(
        el("div", { class: `gobp-finding${focused ? " focused" : ""}`, "data-stall-node": f.conversationId }, [
          head,
          titleRow,
          code,
          evidence,
          playbook,
          actionRow,
        ]),
      );
    }
  }

  // 12-mode reference (native details)
  const taxonomy = currentAudit.taxonomy ?? [];
  if (taxonomy.length > 0) {
    const details = el("details", {
      class: "gobp-prop-group",
      "data-group": "taxonomy",
      open: state.stallTaxonomyOpen,
    });
    details.appendChild(
      el("summary", { class: "gobp-details-summary" }, [
        el("span", { class: "gobp-details-chevron", "aria-hidden": "true" }, [svgIcon("chevronRight", 14)]),
        el("span", { class: "gobp-details-label" }, ["12-Mode Reference"]),
        el("span", { class: "gobp-details-count" }, [String(taxonomy.length)]),
      ]),
    );
    details.appendChild(
      el(
        "div",
        { class: "gobp-group-body" },
        taxonomy.map((def) =>
          el("div", { class: "gobp-mode-row" }, [
            el("div", { class: "gobp-mode-head" }, [
              el("span", { class: "gobp-mode-label" }, [def.label]),
              el("span", { class: "gobp-mode-meta" }, [`${def.severity} · ${def.autoRecoverable ? "auto" : "human"}`]),
            ]),
            el("div", { class: "gobp-mode-code" }, [def.code]),
            el("div", { class: "gobp-mode-hint" }, [`Signature: ${def.detectionSignature}`]),
            el("div", { class: "gobp-mode-hint" }, [`Guard: ${def.falsePositiveGuard}`]),
            el("div", { class: "gobp-mode-hint" }, [`Playbook: ${def.resolutionPlaybook}`]),
          ]),
        ),
      ),
    );
    details.addEventListener("toggle", () => {
      state.stallTaxonomyOpen = details.open;
    });
    out.push(details);
  }

  return out;
}

// ---- Inspector shell ------------------------------------------------------

function renderInspector(focusDialog = false, preferredFocusKey: string | null = null): void {
  if (!inspectorSlot) return;
  closeSelectMenu(false);
  const wide = isWideLayout();
  if (!wide && !state.inspector.open) {
    inspectorSlot.replaceChildren();
    return;
  }
  const capturedKey = captureFocusKey(inspectorSlot);
  const activeTab: InspectorTab = state.inspector.tab;
  const displayNodeId = state.inspector.open ? state.inspector.nodeId : null;
  if (!state.inspector.open) {
    state.policyTarget = policyTargetForNode(null);
  }
  const node = getNode(displayNodeId) ?? null;

  const titleText = node ? nodeRole(node) : state.activeSessionId ? "Session" : "Inspector";
  const idText = node ? shortId(node.conversationId) : state.activeSessionId ? shortId(state.activeSessionId) : "";
  let headerDotClass = state.connected ? "success" : "muted";
  if (node) {
    const stall = state.stallSummary?.stalledByNodeId[node.conversationId];
    headerDotClass = stall ? (stall.autoRecoverable ? "danger" : "warning") : node.liveStatus;
  }

  const closeBtn = makeIconBtn({
    icon: "close",
    label: "Close inspector",
    title: "Close inspector (Esc)",
    className: "gobp-inspector-close",
    focusKey: "inspector-close",
    onClick: () => closeInspector({ restoreFocus: true }),
  });

  const header = el("div", { class: "gobp-inspector-header" }, [
    el("span", { class: "gobp-inspector-header-dot" }, [el("span", { class: `status-dot ${headerDotClass}` })]),
    el("h2", { class: "gobp-inspector-title", id: "gobp-inspector-title" }, [titleText]),
    idText ? el("span", { class: "gobp-inspector-id" }, [idText]) : null,
    closeBtn,
  ]);

  const stallCount =
    state.stallSummary?.stalledCount ??
    (state.stallAudit && state.stallAuditSessionId === state.activeSessionId ? state.stallAudit.stalledNodeCount : 0);

  const makeInspectorTab = (tab: InspectorTab, label: string, count?: number): HTMLButtonElement => {
    const selected = activeTab === tab;
    const btn = el(
      "button",
      {
        id: `gobp-inspector-tab-${tab}`,
        class: "gobp-tab",
        type: "button",
        role: "tab",
        "aria-selected": selected ? "true" : "false",
        "aria-controls": "gobp-inspector-body",
        tabindex: selected ? 0 : -1,
        "data-focus-key": `inspector-tab-${tab}`,
      },
      [label, count !== undefined ? el("span", { class: "gobp-tab-count" }, [String(count)]) : null],
    );
    btn.addEventListener("click", () => switchInspectorTab(tab));
    btn.addEventListener("keydown", (ev) => {
      if (ev.key !== "ArrowRight" && ev.key !== "ArrowLeft") return;
      ev.preventDefault();
      const order: InspectorTab[] = ["proof", "policy", "stalls"];
      const idx = order.indexOf(tab);
      const next = order[(idx + (ev.key === "ArrowRight" ? 1 : order.length - 1)) % order.length];
      if (next) switchInspectorTab(next, true);
    });
    return btn;
  };

  const tabs = el("div", { class: "gobp-inspector-tabs", role: "tablist", "aria-label": "Inspector sections" }, [
    makeInspectorTab("proof", "Proof"),
    makeInspectorTab("policy", "Policy"),
    makeInspectorTab("stalls", "Stalls", stallCount),
  ]);

  let bodyChildren: HTMLElement[];
  if (activeTab === "proof") bodyChildren = renderProofTab(node);
  else if (activeTab === "policy") bodyChildren = renderPolicyTab();
  else bodyChildren = renderStallsTab();

  const body = el(
    "div",
    {
      id: "gobp-inspector-body",
      class: "gobp-inspector-body",
      role: "tabpanel",
      "aria-labelledby": `gobp-inspector-tab-${activeTab}`,
    },
    bodyChildren,
  );

  const footer = activeTab === "policy" ? buildPolicyFooter() : null;

  const inspector = wide
    ? el(
        "div",
        {
          class: "gobp-inspector",
          role: "complementary",
          "aria-label": "Agent and Session Inspector",
          tabindex: "-1",
        },
        [header, tabs, body, footer],
      )
    : el(
        "div",
        {
          class: "gobp-inspector",
          role: "dialog",
          "aria-modal": "true",
          "aria-label": "Agent and Session Inspector",
          tabindex: "-1",
        },
        [header, tabs, body, footer],
      );

  // Modal focus trap (slide-over mode only; docked wide mode is non-modal)
  inspector.addEventListener("keydown", (ev) => {
    if (ev.key !== "Tab" || isWideLayout()) return;
    const focusables = Array.from(inspector.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
      (n) => !n.hasAttribute("disabled") && n.offsetParent !== null,
    );
    const active = document.activeElement as HTMLElement | null;
    const idx = active ? focusables.indexOf(active) : -1;
    const target = computeTrapFocusTarget(focusables.length, idx, ev.shiftKey);
    if (target !== null) {
      ev.preventDefault();
      focusables[target]?.focus();
    }
  });

  const backdrop = el("div", { class: "gobp-inspector-backdrop" });
  if (!wide) {
    backdrop.addEventListener("click", (ev) => {
      if (ev.target === backdrop) closeInspector({ restoreFocus: true });
    });
  }
  backdrop.appendChild(inspector);
  inspectorSlot.replaceChildren(backdrop);

  const targetKey = preferredFocusKey ?? (focusDialog && !wide ? "inspector-close" : capturedKey);
  let restored = false;
  if (targetKey) restored = restoreFocusKey(inspectorSlot, targetKey);
  if (!restored && (preferredFocusKey || capturedKey || (focusDialog && !wide))) {
    if (!restoreFocusKey(inspectorSlot, `inspector-tab-${activeTab}`) && !wide) {
      restoreFocusKey(inspectorSlot, "inspector-close");
    }
  }
  syncStallActionButtons();
}

// ---------------------------------------------------------------------------
// Bottom composer: calm rounded Antigravity chat box
// ---------------------------------------------------------------------------

function autoresizeComposer(): void {
  if (!composerTextarea) return;
  composerTextarea.style.height = "auto";
  const next = Math.max(40, Math.min(140, composerTextarea.scrollHeight || 40));
  composerTextarea.style.height = `${next}px`;
}

function renderComposerTargetChip(): void {
  if (!composerTargetChipEl) return;
  if (state.composer.dispatchMode === "spawn-new-orchestrator") {
    const role = state.composer.newOrchestratorRole.trim() || "Sub-Orchestrator";
    const scopeLabel = state.composer.spawnScope === "new-session" ? "new conversation" : "nested";
    composerTargetChipEl.replaceChildren(
      el("span", { class: "gobp-target-chip accent", title: `Spawn D0 ${role} as ${scopeLabel}` }, [
        `Spawn D0 · ${scopeLabel}`,
      ]),
    );
    return;
  }
  if (state.composer.recipient.mode === "target") {
    const r = state.composer.recipient;
    const isWorkspaceReply = Boolean(workspaceModel.replyTarget && workspaceModel.replyTarget.agentId === r.conversationId);
    const node = state.nodeIndex.get(r.conversationId);
    const lineageText = node ? node.parentLineage.map((p) => p.role ?? p.typeName).join(" → ") : r.role;
    const resetBtn = makeIconBtn({
      icon: "close",
      label: "Clear target",
      title: "Clear target (route to General Session)",
      className: "sm",
      iconSize: 13,
      focusKey: "composer-target-clear",
      onClick: () => {
        clearReplyTargetEverywhere();
        renderComposerHeaderControls();
      },
    });
    composerTargetChipEl.replaceChildren(
      el("span", { class: "gobp-target-chip accent", title: `Target: ${r.syntaxToken} (${r.conversationId}) · Lineage: ${lineageText}` }, [
        isWorkspaceReply ? `Replying to ${r.role}` : `${r.syntaxToken} (${shortId(r.conversationId)})`,
      ]),
      resetBtn,
    );
    return;
  }
  composerTargetChipEl.replaceChildren(el("span", { class: "gobp-target-chip" }, ["General"]));
}

function renderComposerHeaderControls(): void {
  if (!composerModeSlot || !composerSpawnSlot) return;
  const focusKeyBefore = captureFocusKey(composerSlot);

  const prefixes: Array<{ val: "/oma-orchestration" | "/reply-agent" | ""; label: string; title: string }> = [
    { val: "/oma-orchestration", label: "/oma", title: "Prefix with /oma-orchestration" },
    { val: "/reply-agent", label: "/reply", title: "Prefix with /reply-agent" },
    { val: "", label: "Plain", title: "No slash command prefix" },
  ];

  const modeButtons: HTMLButtonElement[] = prefixes.map((p) => {
    const active = state.composer.dispatchMode === "existing" && state.composer.slashPrefix === p.val;
    return makeBtn(p.label, {
      pressed: active,
      title: p.title,
      focusKey: `composer-mode-${p.val === "" ? "plain" : p.val === "/oma-orchestration" ? "oma" : "reply"}`,
      onClick: () => {
        state.composer.dispatchMode = "existing";
        state.composer.slashPrefix = p.val;
        renderComposerHeaderControls();
        renderComposerTargetChip();
      },
    });
  });
  const spawnToggle = makeBtn("Spawn D0", {
    pressed: state.composer.dispatchMode === "spawn-new-orchestrator",
    title: "Spawn a new Depth-0 Orchestrator Session instead of messaging an existing target",
    focusKey: "composer-mode-spawn",
    onClick: () => {
      state.composer.dispatchMode =
        state.composer.dispatchMode === "spawn-new-orchestrator" ? "existing" : "spawn-new-orchestrator";
      if (state.composer.dispatchMode === "spawn-new-orchestrator") {
        workspaceModel = setReplyTarget(workspaceModel, null);
        state.composer.recipient = { mode: "general" };
      }
      renderComposerHeaderControls();
      renderComposerTargetChip();
    },
  });
  modeButtons.push(spawnToggle);
  composerModeSlot.replaceChildren(
    el("div", { class: "gobp-segmented", role: "group", "aria-label": "Composer mode" }, modeButtons),
  );

  if (state.composer.dispatchMode === "spawn-new-orchestrator") {
    composerSpawnSlot.hidden = false;
    const roleInput = el("input", {
      class: "gobp-role-input",
      type: "text",
      placeholder: "New orchestrator role…",
      value: state.composer.newOrchestratorRole,
      "aria-label": "Spawn new orchestrator role",
      "data-focus-key": "composer-spawn-role",
    });
    roleInput.addEventListener("input", () => {
      state.composer.newOrchestratorRole = roleInput.value;
      renderComposerTargetChip();
    });

    const nestedBtn = makeBtn("Nested", {
      pressed: state.composer.spawnScope === "nested-sub-orchestrator",
      title: "Spawn as a nested sub-orchestrator in the current session",
      focusKey: "composer-scope-nested",
      onClick: () => {
        state.composer.spawnScope = "nested-sub-orchestrator";
        renderComposerHeaderControls();
        renderComposerTargetChip();
      },
    });
    const newBtn = makeBtn("New Session", {
      pressed: state.composer.spawnScope === "new-session",
      title: "Spawn in a new dedicated conversation (same project)",
      focusKey: "composer-scope-new",
      onClick: () => {
        state.composer.spawnScope = "new-session";
        renderComposerHeaderControls();
        renderComposerTargetChip();
      },
    });
    const scopeSeg = el("div", { class: "gobp-segmented", role: "group", "aria-label": "Spawn scope" }, [
      nestedBtn,
      newBtn,
    ]);

    const policySelect = el(
      "select",
      {
        "aria-label": "Spawn policy preset for new conversation",
        title: "Bind this review policy preset to the new conversationId on New Session spawn",
        "data-focus-key": "composer-spawn-policy",
      },
      [
        el("option", { value: "", selected: state.composer.spawnPolicyPreset === "" }, ["Inherit default"]),
        el("option", { value: "fast-3-pass", selected: state.composer.spawnPolicyPreset === "fast-3-pass" }, [
          "Fast 3-Pass",
        ]),
      ],
    );
    policySelect.addEventListener("change", () => {
      const val = policySelect.value;
      state.composer.spawnPolicyPreset = isPresetName(val) ? val : "";
    });
    const policyPicker = el("span", { class: "gobp-policy-picker" }, [
      el("span", { class: "gobp-policy-picker-label" }, ["Policy"]),
      makeSelectBox(policySelect, { sm: true }),
    ]);

    composerSpawnSlot.replaceChildren(roleInput, scopeSeg, policyPicker);
  } else {
    composerSpawnSlot.hidden = true;
    composerSpawnSlot.replaceChildren();
  }

  if (focusKeyBefore) restoreFocusKey(composerSlot, focusKeyBefore);
}

function setSendButtonContent(): void {
  if (!composerSendBtn) return;
  const label = canMessage() ? "Send" : "Copy Prompt";
  composerSendBtn.replaceChildren(
    svgIcon(canMessage() ? "send" : "copy", 15),
    el("span", { class: "gobp-btn-label" }, [label]),
  );
}

function syncComposerCapabilities(): void {
  if (composerAttachBtn) {
    composerAttachBtn.disabled = !canUpdateContext();
    composerAttachBtn.title = canUpdateContext()
      ? "Attach to next message as context pill"
      : "Unavailable in global sidebar view";
  }
  if (composerSendBtn) {
    if (canMessage()) {
      composerSendBtn.removeAttribute("aria-disabled");
      composerSendBtn.title = "Send targeted prompt (Ctrl+Enter)";
    } else {
      composerSendBtn.setAttribute("aria-disabled", "true");
      composerSendBtn.title = "Messaging unavailable in global sidebar view — click to copy instead";
    }
    setSendButtonContent();
  }
  if (composerCopyBtn) {
    composerCopyBtn.hidden = !canMessage();
  }
}

function mountComposerOnce(): void {
  if (!composerSlot) return;

  composerTargetChipEl = el("div", { class: "gobp-target-summary" });
  composerModeSlot = el("div", { class: "gobp-composer-modes" });
  const strip = el("div", { class: "gobp-composer-strip" }, [composerTargetChipEl, composerModeSlot]);
  composerSpawnSlot = el("div", { class: "gobp-composer-spawn", hidden: true });

  composerTextarea = el("textarea", {
    class: "gobp-composer-input",
    rows: 1,
    placeholder: "Message agent… type [ or { to pick",
    title: "Type [ or { to open recipient picker; Ctrl+Enter to send",
    "aria-label": "Quick composer message",
    "data-focus-key": "composer-input",
  });
  composerTextarea.value = state.composer.text;
  composerTextarea.addEventListener("input", () => {
    const val = composerTextarea!.value;
    state.composer.text = val;
    autoresizeComposer();
    // Clear stale recipient chip if user deletes its [Role] / {Role} token from composer
    if (state.composer.recipient.mode === "target" && !val.includes(state.composer.recipient.syntaxToken)) {
      state.composer.recipient = { mode: "general" };
      if (workspaceModel.replyTarget) workspaceModel = setReplyTarget(workspaceModel, null);
      renderComposerTargetChip();
    }
  });
  composerTextarea.addEventListener("keydown", (ev) => {
    if (ev.isComposing || ev.keyCode === 229) return;
    if ((ev.ctrlKey || ev.metaKey) && ev.key === "Enter") {
      ev.preventDefault();
      if (!canMessage()) {
        setBanner("info", "Global view: use Copy Prompt or open in a conversation side pane.", 3000);
        return;
      }
      void sendComposerMessage();
    }
  });

  composerAc?.destroy();
  composerAc = new AutocompleteController(composerTextarea, {
    getOptions: getAutocompleteOptions,
    onValueChange: (val) => {
      state.composer.text = val;
      autoresizeComposer();
    },
    onSelect: (opt, delim) => {
      if (opt.id === "__spawn_new__") {
        state.composer.dispatchMode = "spawn-new-orchestrator";
        state.composer.newOrchestratorRole = "Sub-Orchestrator";
      } else if (opt.id === "__general__") {
        state.composer.dispatchMode = "existing";
        state.composer.recipient = { mode: "general" };
      } else {
        const close = delim === "[" ? "]" : "}";
        state.composer.dispatchMode = "existing";
        state.composer.recipient = {
          mode: "target",
          conversationId: opt.id,
          role: opt.role,
          typeName: opt.typeName,
          syntaxToken: `${delim}${opt.insertLabel}${close}`,
        };
      }
      renderComposerHeaderControls();
      renderComposerTargetChip();
    },
  });

  const sendBtn = el(
    "button",
    {
      class: "gobp-send-btn",
      type: "button",
      "data-focus-key": "composer-send",
    },
    [],
  );
  composerSendBtn = sendBtn;
  sendBtn.addEventListener("click", () => void sendComposerMessage());

  const saveDraftBtn = makeBtn("Draft", {
    className: "ghost xs",
    title: "Save draft to offline Backlog",
    focusKey: "composer-draft",
    onClick: () => void saveComposerToBacklog("draft"),
  });

  const holdBtn = makeBtn("Hold", {
    className: "ghost xs",
    title: "Save held note to offline Backlog",
    focusKey: "composer-hold",
    onClick: () => void saveComposerToBacklog("held"),
  });

  const attachBtn = makeIconBtn({
    icon: "attach",
    label: "Attach to next message as context pill",
    title: "Attach to next message as context pill",
    focusKey: "composer-attach",
    onClick: async () => {
      const formatted = formatTargetedPrompt({
        slashPrefix: state.composer.slashPrefix,
        dispatchMode: state.composer.dispatchMode,
        newOrchestratorRole: state.composer.newOrchestratorRole,
        spawnScope: state.composer.spawnScope,
        recipient: state.composer.recipient,
        body: state.composer.text,
      });
      if (!formatted) return;
      await attachToContext("Targeted Prompt Draft", formatted);
    },
  });
  composerAttachBtn = attachBtn;

  const copyBtn = makeIconBtn({
    icon: "copy",
    label: "Copy targeted prompt",
    title: "Copy targeted prompt",
    focusKey: "composer-copy",
    onClick: async () => {
      const formatted = formatTargetedPrompt({
        slashPrefix: state.composer.slashPrefix,
        dispatchMode: state.composer.dispatchMode,
        newOrchestratorRole: state.composer.newOrchestratorRole,
        spawnScope: state.composer.spawnScope,
        recipient: state.composer.recipient,
        body: state.composer.text,
      });
      const ok = await copyText(formatted);
      setBanner(ok ? "success" : "danger", ok ? "Copied targeted prompt." : "Copy failed.", 2400);
    },
  });
  composerCopyBtn = copyBtn;

  const composerBox = el("div", { class: "gobp-composer-box" }, [
    strip,
    composerSpawnSlot,
    el("div", { class: "gobp-ac-wrap" }, [composerTextarea]),
    el("div", { class: "gobp-composer-actions" }, [
      attachBtn,
      saveDraftBtn,
      holdBtn,
      copyBtn,
      el("span", { class: "gobp-composer-hint" }, ["[ or { picker · Ctrl+Enter"]),
      sendBtn,
    ]),
  ]);

  renderComposerHeaderControls();
  renderComposerTargetChip();
  syncComposerCapabilities();
  autoresizeComposer();

  composerSlot.replaceChildren(composerBox);
}

async function sendComposerMessage(): Promise<void> {
  const raw = composerTextarea?.value ?? state.composer.text;
  if (!raw.trim() && state.composer.dispatchMode !== "spawn-new-orchestrator") {
    setBanner("info", "Type a message first (use [ or { to target an agent).", 2500);
    return;
  }
  if (!canMessage() && (state.composer.dispatchMode === "spawn-new-orchestrator" || workspaceModel.replyTarget)) {
    const wasSpawn = state.composer.dispatchMode === "spawn-new-orchestrator";
    const baseState = wasSpawn ? setReplyTarget(workspaceModel, null) : workspaceModel;
    const res = submitComposer(baseState, raw, "google");
    if (res.route === "noop") {
      setBanner("info", "Type a message first.", 2500);
      return;
    }
    workspaceModel = res.state;
    state.composer.recipient = { mode: "general" };
    if (composerTextarea) {
      composerTextarea.value = "";
      state.composer.text = "";
      autoresizeComposer();
      composerAc?.close();
    }
    renderHeader();
    renderMain();
    renderComposerHeaderControls();
    renderComposerTargetChip();
    setBanner(
      "success",
      wasSpawn ? "Spawned Depth-0 Orchestrator Session (offline preview)." : "Replied in offline preview.",
      3000,
    );
    return;
  }
  const formatted = formatTargetedPrompt({
    slashPrefix: state.composer.slashPrefix,
    dispatchMode: state.composer.dispatchMode,
    newOrchestratorRole: state.composer.newOrchestratorRole,
    spawnScope: state.composer.spawnScope,
    recipient: state.composer.recipient,
    body: raw,
  });
  const res = await dispatchMessage({
    text: formatted,
    spawnNewSession:
      state.composer.dispatchMode === "spawn-new-orchestrator" && state.composer.spawnScope === "new-session",
    label: "targeted prompt",
    spawnPolicyPreset:
      state.composer.dispatchMode === "spawn-new-orchestrator" && state.composer.spawnScope === "new-session"
        ? state.composer.spawnPolicyPreset || undefined
        : undefined,
  });
  if (res.ok && composerTextarea) {
    composerTextarea.value = "";
    state.composer.text = "";
    autoresizeComposer();
    composerAc?.close();
  }
}

async function saveComposerToBacklog(status: "draft" | "held"): Promise<void> {
  const raw = (composerTextarea?.value ?? state.composer.text).trim();
  if (!raw) {
    setBanner("info", "Write a prompt or note before saving to backlog.", 2500);
    return;
  }
  const title = raw.slice(0, 48);
  try {
    await callServerJson("app_upsert_backlog_item", {
      kind: status === "held" ? "note" : "prompt",
      status,
      title,
      body: raw,
      tags: status === "held" ? ["held"] : [],
      dispatchMode: state.composer.dispatchMode,
      ...(state.composer.dispatchMode === "spawn-new-orchestrator"
        ? {
            newOrchestratorRole: state.composer.newOrchestratorRole.trim() || "Sub-Orchestrator",
            spawnScope: state.composer.spawnScope,
          }
        : {}),
      recipient: state.composer.dispatchMode === "existing" ? state.composer.recipient : { mode: "general" },
    });
    if (composerTextarea) {
      composerTextarea.value = "";
      state.composer.text = "";
      autoresizeComposer();
    }
    await refreshBacklog();
    setBanner("success", `Saved ${status === "held" ? "held note" : "draft"} to offline backlog.`);
  } catch (error) {
    setBanner("danger", error instanceof Error ? error.message : "Failed to save to backlog");
  }
}

// ---------------------------------------------------------------------------
// Shell mount, host context, resize + Escape handling
// ---------------------------------------------------------------------------

function mountShellOnce(): void {
  rootShell = document.getElementById("app");
  if (!rootShell) return;
  headerSlot = el("header", { class: "gobp-header" });
  shortcutsSlot = el("div", { class: "gobp-shortcuts-slot" });
  bannerSlot = el("div", { class: "gobp-banner-slot" });
  mainSlot = el("main", {
    id: "gobp-main-panel",
    class: "gobp-main",
    role: "tabpanel",
    "aria-labelledby": `gobp-tab-${state.tab}`,
  });
  composerSlot = el("section", { class: "gobp-composer", "aria-label": "Quick targeted composer" });
  inspectorSlot = el("aside", { class: "gobp-inspector-slot", "aria-label": "Agent and Session Inspector" });

  const primaryPane = el("div", { class: "gobp-primary-pane" }, [
    headerSlot,
    shortcutsSlot,
    bannerSlot,
    mainSlot,
    composerSlot,
  ]);
  topStripSlot = el("div", { class: "gobp-topstrip-slot" });
  const workspace = el("div", { class: "gobp-workspace" }, [primaryPane, inspectorSlot]);
  rootShell.replaceChildren(topStripSlot, workspace);

  mountComposerOnce();
  renderHeader();
  renderShortcuts();
  renderMain();
  renderInspector(false);
}

function applyHostContext(ctx: Partial<HostContextLike> | undefined): void {
  if (!ctx) return;
  hostBridge?.applyHostContext(ctx);
}

function setupViewportWatcher(): void {
  if (typeof window.matchMedia !== "function") return;
  const wideQuery = window.matchMedia("(min-width: 860px)");
  const onChange = (): void => {
    if (!state.connected) return;
    if (wideQuery.matches) {
      if (!state.inspector.open) {
        state.policyTarget = policyTargetForNode(null);
        ensurePolicyDraftForTarget({ force: true });
      }
      syncInspectorDataForTab(state.inspector.tab);
    }
    renderInspector(false);
  };
  if (typeof wideQuery.addEventListener === "function") {
    wideQuery.addEventListener("change", onChange);
  } else if (typeof wideQuery.addListener === "function") {
    wideQuery.addListener(onChange);
  }
}

document.addEventListener("keydown", (ev) => {
  if (ev.key !== "Escape") return;
  if (rowMenuSession) {
    ev.preventDefault();
    closeRowMenu(true);
    return;
  }
  if (state.inspector.open && !isWideLayout()) {
    ev.preventDefault();
    closeInspector({ restoreFocus: true });
    return;
  }
  if (state.showShortcuts) {
    state.showShortcuts = false;
    document.getElementById("gobp-shortcuts-toggle")?.setAttribute("aria-pressed", "false");
    renderShortcuts();
  }
});

// ---------------------------------------------------------------------------
// SEP-1865 Handshake — register ALL handlers BEFORE app.connect()
// ---------------------------------------------------------------------------

export async function startWithBridge(bridge: HostBridge): Promise<void> {
  hostBridge = bridge;
  await bootstrap();
}

async function bootstrap(): Promise<void> {
  mountShellOnce();
  setupViewportWatcher();

  const prefersDark =
    typeof window.matchMedia === "function" && window.matchMedia("(prefers-color-scheme: dark)").matches;
  requireBridge().applyTheme(prefersDark ? "dark" : "light");

  const handlers: HostHandlers = {
    ontoolinput: () => {
      state.toolInputReceived = true;
      // Cancel premature fallback refresh while an active tool invocation is running
      if (fallbackRefreshTimer !== undefined) {
        clearTimeout(fallbackRefreshTimer);
        fallbackRefreshTimer = undefined;
      }
    },
    ontoolresult: (result) => {
      if (fallbackRefreshTimer !== undefined) {
        clearTimeout(fallbackRefreshTimer);
        fallbackRefreshTimer = undefined;
      }
      state.treeRequestId++; // invalidate any in-flight fallback tree request
      state.hydratedFromToolResult = true;
      if (result.isError) {
        const msg = result.content?.map((c) => c.text ?? "").join(" ").trim() || "Tool call returned an error.";
        setBanner("danger", msg, 0);
        return;
      }
      const sc = result.structuredContent as Record<string, unknown> | undefined;
      const route = applyToolPayload(sc);
      renderHeader();
      renderMain();
      renderComposerTargetChip();
      renderShortcuts();
      renderInspector(false);
      handlePanelRoute(route);
      if (canCallTools()) {
        if (sc?.treeTruncated && state.activeSessionId) {
          void refreshSessionsAndTree(state.activeSessionId);
        }
        if (
          sc?.truncated &&
          Array.isArray(sc.backlogItems) &&
          typeof sc.backlogCount === "number" &&
          sc.backlogItems.length < sc.backlogCount
        ) {
          void refreshBacklog();
        }
      } else if (sc?.treeTruncated || sc?.truncated) {
        setBanner("warning", "Initial payload was truncated to stay within the host step cap.", 6000);
      }
    },
    ontoolcancelled: (params) => {
      setBanner("warning", params.reason ? `Tool cancelled: ${params.reason}` : "Tool call cancelled.");
    },
    onhostcontextchanged: (ctx) => {
      applyHostContext(ctx);
    },
  };
  requireBridge().setHandlers(handlers);

  try {
    const connection = await requireBridge().connect();
    state.connected = true;
    state.capabilities = connection.capabilities ?? {};
    applyHostContext(connection.hostContext);

    syncComposerCapabilities();
    renderHeader();
    renderMain();
    renderComposerTargetChip();
    if (isWideLayout()) {
      syncInspectorDataForTab(state.inspector.tab);
    }
    renderInspector(false);

    if (!canMessage()) {
      setBanner(
        "info",
        "Global view: messaging & context attach disabled — click Copy Prompt or open in a conversation side pane.",
        6000,
      );
    }

    // Wait 350ms when no ontoolinput arrived before running fallback refresh for empty entrypoint launches
    if (!state.hydratedFromToolResult && !state.toolInputReceived && canCallTools()) {
      fallbackRefreshTimer = setTimeout(() => {
        fallbackRefreshTimer = undefined;
        if (!state.hydratedFromToolResult) {
          void Promise.all([refreshSessionsAndTree(), refreshBacklog()]);
        }
      }, 350);
    }
  } catch (error) {
    const banner = connectErrorBanner(error);
    setBanner(banner.tone, banner.text, 0);
  }
}
