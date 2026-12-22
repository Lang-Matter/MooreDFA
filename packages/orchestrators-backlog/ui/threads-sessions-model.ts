/**
 * Pure TypeScript domain model for Hollow OpenCode workspace navigation:
 * - Threads (collections of `linkedProjects`)
 * - Vertical Depth-0 Sessions (EVERY Session is always an Orchestrator)
 * - Slack-style nested subagent chains & targeted `Reply` routing
 * - Interactive C4 click-down / zoom-up navigation stack
 * - WCAG 2.2 AA contrast ratio helper & <16ms render budget helper
 *
 * Zero DOM dependencies, zero forbidden sinks — safe under strict `default-src 'none'` CSP.
 */

import type { IconName } from "./icons.ts";

export type HarnessId = "google" | "anthropic" | "codex" | "opencode" | "moore";
export type SessionStatus = "running" | "idle" | "waiting" | "paused" | "completed";
export type StreamKind = "thinking" | "response" | "tool";
export type C4LevelId = "context" | "harness" | "thread" | "session" | "subagent" | "automaton" | "state";

export interface StreamEntry {
  readonly id: string;
  readonly kind: StreamKind;
  readonly text: string;
  readonly ts?: string;
}

export interface NestedSubagentNode {
  readonly id: string;
  readonly role: string;
  readonly harness: HarnessId;
  readonly depth: number; // >= 1
  readonly status: SessionStatus;
  readonly expanded: boolean;
  readonly entries: readonly StreamEntry[];
  readonly children: readonly NestedSubagentNode[];
}

export interface SessionOrchestratorNode {
  readonly id: string;
  readonly title: string;
  readonly depth: 0; // Invariant: every Session is Depth 0
  readonly isOrchestrator: true; // Invariant: every Session is always an Orchestrator
  readonly harness: HarnessId;
  readonly status: SessionStatus;
  readonly preview: string;
  readonly expanded: boolean;
  readonly subagents: readonly NestedSubagentNode[];
}

export interface ThreadRecord {
  readonly id: string;
  readonly name: string;
  readonly linkedProjects: readonly string[];
  readonly sessions: readonly SessionOrchestratorNode[];
}

export interface SlackReplyTarget {
  readonly threadId: string;
  readonly sessionId: string;
  readonly agentId: string;
  readonly label: string;
}

export interface WorkspaceModelState {
  readonly threads: readonly ThreadRecord[];
  readonly activeThreadId: string;
  readonly replyTarget: SlackReplyTarget | null;
  readonly nextSeq: number;
}

export interface C4StackEntry {
  readonly id: string;
  readonly level: C4LevelId;
  readonly label: string;
}

export interface C4NavigationState {
  readonly levels: readonly C4LevelId[];
  readonly stack: readonly C4StackEntry[];
}

export const ALL_HARNESSES: readonly HarnessId[] = ["google", "anthropic", "codex", "opencode", "moore"];
export const ALL_SESSION_STATUSES: readonly SessionStatus[] = ["running", "idle", "waiting", "paused", "completed"];
export const DEFAULT_C4_LEVELS: readonly C4LevelId[] = [
  "context",
  "harness",
  "thread",
  "session",
  "subagent",
  "automaton",
  "state",
];

export const HARNESS_ICON_MAP: Readonly<Record<HarnessId, IconName>> = {
  google: "harnessGoogle",
  anthropic: "harnessAnthropic",
  codex: "harnessCodex",
  opencode: "harnessOpenCode",
  moore: "harnessMoore",
};

export const HARNESS_LABELS: Readonly<Record<HarnessId, string>> = {
  google: "Google · Antigravity",
  anthropic: "Anthropic · Claude",
  codex: "Codex CLI",
  opencode: "OpenCode",
  moore: "Moore Kernel",
};

export const PARCHMENT_LIGHT_PALETTE = {
  bgCanvas: "#F5F2EB",
  bgSurface: "#FAF8F4",
  bgElevated: "#EFECE3",
  bgSubtle: "#E7E2D6",
  borderSubtle: "#DFD9CC",
  dividerHairline: "#DFD9CC",
  borderControl: "#787064",
  borderStrong: "#B8AF9E",
  textPrimary: "#1F1D1A",
  textSecondary: "#433E37",
  textMuted: "#5C564E",
  accent: "#9C4A2F",
  accentHover: "#7D3922",
  accentSoft: "#F3E2D8",
  success: "#2A5C45",
  successBg: "#E3EFE8",
} as const;

export const DARK_STUDY_PALETTE = {
  bgCanvas: "#161513",
  bgSurface: "#1E1C19",
  bgElevated: "#26231F",
  bgSubtle: "#2E2A25",
  borderSubtle: "#332F29",
  dividerHairline: "#332F29",
  borderControl: "#8E867A",
  borderStrong: "#524B42",
  textPrimary: "#EDE8DE",
  textSecondary: "#C8C0B2",
  textMuted: "#9E9688",
  accent: "#D47A58",
  accentSoft: "#38241C",
  success: "#6EB292",
  successBg: "#1F3228",
} as const;

export function dedupeProjects(projects: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of projects) {
    const clean = raw.trim();
    if (!clean) continue;
    const key = clean.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(clean);
  }
  return out;
}

export function createThread(
  state: WorkspaceModelState,
  name: string,
  linkedProjects: readonly string[],
): WorkspaceModelState {
  const cleanName = name.trim() || `thread-${state.nextSeq}`;
  const id = `thread-${state.nextSeq}-${cleanName.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`;
  const next: ThreadRecord = {
    id,
    name: cleanName,
    linkedProjects: dedupeProjects(linkedProjects),
    sessions: [],
  };
  return {
    ...state,
    threads: [...state.threads, next],
    activeThreadId: id,
    replyTarget: null,
    nextSeq: state.nextSeq + 1,
  };
}

export function updateThreadProjects(
  state: WorkspaceModelState,
  threadId: string,
  linkedProjects: readonly string[],
): WorkspaceModelState {
  const cleaned = dedupeProjects(linkedProjects);
  return {
    ...state,
    threads: state.threads.map((t) => (t.id === threadId ? { ...t, linkedProjects: cleaned } : t)),
  };
}

export function removeThread(state: WorkspaceModelState, threadId: string): WorkspaceModelState {
  if (state.threads.length <= 1) return state;
  const remaining = state.threads.filter((t) => t.id !== threadId);
  if (remaining.length === state.threads.length) return state;
  const nextActive = remaining.some((t) => t.id === state.activeThreadId)
    ? state.activeThreadId
    : remaining[0]!.id;
  return {
    ...state,
    threads: remaining,
    activeThreadId: nextActive,
    replyTarget: state.replyTarget?.threadId === threadId ? null : state.replyTarget,
  };
}

export function switchThread(state: WorkspaceModelState, threadId: string): WorkspaceModelState {
  if (!state.threads.some((t) => t.id === threadId)) return state;
  return {
    ...state,
    activeThreadId: threadId,
    replyTarget: state.replyTarget?.threadId === threadId ? state.replyTarget : null,
  };
}

export function getActiveThread(state: WorkspaceModelState): ThreadRecord {
  return state.threads.find((t) => t.id === state.activeThreadId) ?? state.threads[0]!;
}

export function makeSessionOrchestrator(params: {
  id: string;
  title: string;
  harness: HarnessId;
  status?: SessionStatus;
  preview?: string;
  expanded?: boolean;
  subagents?: readonly NestedSubagentNode[];
}): SessionOrchestratorNode {
  return {
    id: params.id,
    title: params.title,
    depth: 0,
    isOrchestrator: true,
    harness: params.harness,
    status: params.status ?? "running",
    preview: params.preview ?? "Depth-0 Orchestrator Session",
    expanded: params.expanded ?? false,
    subagents: params.subagents ?? [],
  };
}

function toggleSubagentRecursive(
  list: readonly NestedSubagentNode[],
  targetId: string,
): readonly NestedSubagentNode[] {
  return list.map((node) => {
    if (node.id === targetId) return { ...node, expanded: !node.expanded };
    if (node.children.length === 0) return node;
    const nextChildren = toggleSubagentRecursive(node.children, targetId);
    return nextChildren === node.children ? node : { ...node, children: nextChildren };
  });
}

export function toggleSessionExpanded(
  state: WorkspaceModelState,
  threadId: string,
  sessionId: string,
): WorkspaceModelState {
  return {
    ...state,
    threads: state.threads.map((t) =>
      t.id !== threadId
        ? t
        : {
            ...t,
            sessions: t.sessions.map((s) =>
              s.id !== sessionId ? s : { ...s, expanded: !s.expanded },
            ),
          },
    ),
  };
}

export function toggleSubagentExpanded(
  state: WorkspaceModelState,
  threadId: string,
  sessionId: string,
  subagentId: string,
): WorkspaceModelState {
  return {
    ...state,
    threads: state.threads.map((t) =>
      t.id !== threadId
        ? t
        : {
            ...t,
            sessions: t.sessions.map((s) =>
              s.id !== sessionId
                ? s
                : { ...s, subagents: toggleSubagentRecursive(s.subagents, subagentId) },
            ),
          },
    ),
  };
}

export function countNestedSubagents(subagents: readonly NestedSubagentNode[]): number {
  let total = 0;
  for (const node of subagents) {
    total += 1 + countNestedSubagents(node.children);
  }
  return total;
}

export function maxSubagentDepth(subagents: readonly NestedSubagentNode[]): number {
  let max = 0;
  for (const node of subagents) {
    max = Math.max(max, node.depth, maxSubagentDepth(node.children));
  }
  return max;
}

export function setReplyTarget(
  state: WorkspaceModelState,
  target: SlackReplyTarget | null,
): WorkspaceModelState {
  return { ...state, replyTarget: target };
}

function appendEntryToSubagent(
  list: readonly NestedSubagentNode[],
  targetId: string,
  entry: StreamEntry,
): { found: boolean; nodes: readonly NestedSubagentNode[] } {
  let found = false;
  const nodes = list.map((node) => {
    if (node.id === targetId) {
      found = true;
      return { ...node, expanded: true, entries: [...node.entries, entry] };
    }
    if (node.children.length === 0) return node;
    const nested = appendEntryToSubagent(node.children, targetId, entry);
    if (nested.found) {
      found = true;
      return { ...node, expanded: true, children: nested.nodes };
    }
    return node;
  });
  return { found, nodes };
}

export interface SubmitComposerResult {
  readonly state: WorkspaceModelState;
  readonly route: "new-orchestrator-session" | "targeted-reply" | "noop";
  readonly createdSessionId?: string;
  readonly targetAgentId?: string;
}

/**
 * Default composer submit spawns a NEW Depth-0 Orchestrator Session inside the active Thread.
 * Only when `replyTarget` is explicitly active does submit append to the targeted Slack chain.
 */
export function submitComposer(
  state: WorkspaceModelState,
  rawText: string,
  harness: HarnessId = "google",
): SubmitComposerResult {
  const text = rawText.trim();
  if (!text) return { state, route: "noop" };

  const active = getActiveThread(state);
  const seq = state.nextSeq;

  if (state.replyTarget && state.replyTarget.threadId === active.id) {
    const target = state.replyTarget;
    const entry: StreamEntry = {
      id: `entry-${seq}`,
      kind: "response",
      text,
    };
    const nextThreads = state.threads.map((t) => {
      if (t.id !== active.id) return t;
      return {
        ...t,
        sessions: t.sessions.map((s) => {
          if (s.id !== target.sessionId) return s;
          if (target.agentId === s.id) {
            const replyNode: NestedSubagentNode = {
              id: `${s.id}-reply-${seq}`,
              role: "orchestrator-reply",
              harness: s.harness,
              depth: 1,
              status: "running",
              expanded: true,
              entries: [entry],
              children: [],
            };
            return { ...s, expanded: true, subagents: [...s.subagents, replyNode] };
          }
          const updated = appendEntryToSubagent(s.subagents, target.agentId, entry);
          if (updated.found) {
            return { ...s, expanded: true, subagents: updated.nodes };
          }
          const fallbackNode: NestedSubagentNode = {
            id: `${s.id}-reply-${seq}`,
            role: target.label || "subagent",
            harness: s.harness,
            depth: 1,
            status: "running",
            expanded: true,
            entries: [entry],
            children: [],
          };
          return { ...s, expanded: true, subagents: [...s.subagents, fallbackNode] };
        }),
      };
    });
    return {
      state: {
        ...state,
        threads: nextThreads,
        replyTarget: null,
        nextSeq: seq + 1,
      },
      route: "targeted-reply",
      targetAgentId: target.agentId,
    };
  }

  const newSessionId = `ses-d0-${seq}`;
  const title = text.length > 48 ? `${text.slice(0, 48)}…` : text;
  const newSession = makeSessionOrchestrator({
    id: newSessionId,
    title,
    harness,
    status: "running",
    preview: text,
    expanded: false,
    subagents: [],
  });
  return {
    state: {
      ...state,
      threads: state.threads.map((t) =>
        t.id !== active.id ? t : { ...t, sessions: [newSession, ...t.sessions] },
      ),
      replyTarget: null,
      nextSeq: seq + 1,
    },
    route: "new-orchestrator-session",
    createdSessionId: newSessionId,
  };
}

export function createDefaultWorkspaceState(): WorkspaceModelState {
  return {
    activeThreadId: "thread-moore-core",
    replyTarget: null,
    nextSeq: 100,
    threads: [
      {
        id: "thread-moore-core",
        name: "moore-core",
        linkedProjects: ["packages/core-model", "packages/debugger", "packages/desktop-panel"],
        sessions: [
          makeSessionOrchestrator({
            id: "ses-paper-shell",
            title: "Parchment Shell & Edge-Pill Solver",
            harness: "google",
            status: "running",
            preview: "Coordinating labelLayer elevation, 2D pill overlap solver, and warm parchment design system.",
            expanded: true,
            subagents: [
              {
                id: "sub-canvas-eng",
                role: "frontend-engineer",
                harness: "google",
                depth: 1,
                status: "running",
                expanded: true,
                entries: [
                  { id: "e-1", kind: "thinking", text: "Elevating labelLayer above nodeLayer and staggering bidirectional pills." },
                  { id: "e-2", kind: "tool", text: "resolvePillOverlaps() — 28 deterministic iterations, 6px inter-pill clearance" },
                ],
                children: [
                  {
                    id: "sub-hash-guard",
                    role: "qa-reviewer",
                    harness: "anthropic",
                    depth: 2,
                    status: "idle",
                    expanded: true,
                    entries: [
                      { id: "e-3", kind: "response", text: "styles.css:1-691 and renderMooreTables() SHA-256 hashes verified unchanged." },
                    ],
                    children: [],
                  },
                ],
              },
            ],
          }),
          makeSessionOrchestrator({
            id: "ses-moore-b",
            title: "Moore Machine B Regression Gate",
            harness: "codex",
            status: "idle",
            preview: "Monitoring deadlock-free liveness and SCXML round-trip invariance.",
            expanded: false,
            subagents: [],
          }),
        ],
      },
      {
        id: "thread-harness-adapters",
        name: "harness-adapters",
        linkedProjects: ["packages/plugin", "packages/debugger/hooks"],
        sessions: [
          makeSessionOrchestrator({
            id: "ses-bridge",
            title: "Cross-Harness Hook Bridge",
            harness: "anthropic",
            status: "running",
            preview: "Normalizing Google, Anthropic, Codex, and OpenCode events onto the Moore bus.",
            expanded: false,
            subagents: [],
          }),
        ],
      },
      {
        id: "thread-evals-ci",
        name: "evals-ci",
        linkedProjects: ["packages/orchestrators-backlog", "tests/"],
        sessions: [
          makeSessionOrchestrator({
            id: "ses-evals",
            title: "Combinatorial UI & A11y Matrix",
            harness: "opencode",
            status: "idle",
            preview: "320+ Thread, Depth-0 Session, Slack-Reply, C4, Icon, WCAG, and <16ms benchmarks.",
            expanded: false,
            subagents: [],
          }),
        ],
      },
    ],
  };
}

// ---- Interactive C4 Click-Down & Zoom-Back-Up State Machine ----
export function createC4State(
  root: C4StackEntry = { id: "c4:root", level: "context", label: "Context" },
  levels: readonly C4LevelId[] = DEFAULT_C4_LEVELS,
): C4NavigationState {
  return { levels, stack: [root] };
}

export function c4LayerDown(nav: C4NavigationState, next: C4StackEntry): C4NavigationState {
  const curIdx = nav.levels.indexOf(nav.stack[nav.stack.length - 1]!.level);
  const nextIdx = nav.levels.indexOf(next.level);
  if (nextIdx === -1) return nav;
  if (curIdx !== -1 && nextIdx <= curIdx) return nav;
  return { ...nav, stack: [...nav.stack, next] };
}

export function c4LayerUp(nav: C4NavigationState): C4NavigationState {
  if (nav.stack.length <= 1) return nav;
  return { ...nav, stack: nav.stack.slice(0, nav.stack.length - 1) };
}

export function c4JumpTo(nav: C4NavigationState, index: number): C4NavigationState {
  if (index < 0 || index >= nav.stack.length) return nav;
  return { ...nav, stack: nav.stack.slice(0, index + 1) };
}

export function c4OwnerLabel(nav: C4NavigationState): string {
  if (nav.stack.length >= 2) return nav.stack[nav.stack.length - 2]!.label;
  return nav.stack[0]?.label ?? "Context";
}

// ---- WCAG 2.2 AA Contrast Ratio Helper ----
function hexToRgb(hex: string): [number, number, number] {
  const clean = hex.trim().replace(/^#/, "");
  const full = clean.length === 3 ? clean.split("").map((ch) => ch + ch).join("") : clean;
  if (full.length !== 6) {
    throw new Error(`Invalid hex color: ${hex}`);
  }
  const num = Number.parseInt(full, 16);
  return [(num >> 16) & 255, (num >> 8) & 255, num & 255];
}

function relativeLuminance(hex: string): number {
  const [r, g, b] = hexToRgb(hex).map((v) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r! + 0.7126 * g! + 0.0722 * b!;
}

export function wcagContrastRatio(hexA: string, hexB: string): number {
  const l1 = relativeLuminance(hexA);
  const l2 = relativeLuminance(hexB);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

// ---- <16ms Render Computation Benchmark Helper ----
export function measureRenderBudgetMs(iterations: number, fn: () => void): { totalMs: number; avgMs: number; withinBudget: boolean } {
  const start = performance.now();
  for (let i = 0; i < iterations; i++) fn();
  const totalMs = performance.now() - start;
  const avgMs = iterations > 0 ? totalMs / iterations : 0;
  return { totalMs, avgMs, withinBudget: avgMs < 16 };
}
