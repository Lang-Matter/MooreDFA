import type { AutomatonDebuggerStore } from "./nl-automaton-compiler.ts";
import { listHarnessDebugAdapters, resolveDebuggerRepoRoot } from "./harness-debug-adapters.ts";
import { LABEL_COMPACTNESS_BUDGETS, compactShortLabel } from "../../../core-model/src/index.ts";

export { compactShortLabel };

export type C4LevelId = "context" | "harness" | "session" | "automaton" | "state";
export type C4ExtendedLevelId = C4LevelId | "thread" | "subagent";

export interface C4LevelDescriptor {
  id: C4LevelId;
  order: number;
  c4: string;
  name: string;
  shortLabel?: string;
  concept: string;
  harnessEquivalent: string;
  c4Equivalent: string;
  up: C4LevelId | null;
  down: C4LevelId | null;
  description: string;
}

export interface C4ExtendedLevelDescriptor {
  id: C4ExtendedLevelId;
  order: number;
  c4: string;
  name: string;
  shortLabel: string;
  concept: string;
  harnessEquivalent: string;
  c4Equivalent: string;
  up: C4ExtendedLevelId | null;
  down: C4ExtendedLevelId | null;
  description: string;
}


export const C4_LEVELS: C4LevelDescriptor[] = [
  {
    id: "context",
    order: 0,
    c4: "System Context",
    name: "Context",
    concept: "orchestrator/ecosystem",
    harnessEquivalent: "orchestrator or ecosystem above the harness",
    c4Equivalent: "system context",
    up: null,
    down: "harness",
    description: "Top-level orchestrator/ecosystem: Oh My OpenAgent, OpenCode, Claude, Codex, Antigravity, OpenClaw, Hermes, local.",
  },
  {
    id: "harness",
    order: 1,
    c4: "Container",
    name: "Harness",
    concept: "harness runtime",
    harnessEquivalent: "CLI/TUI/Desktop agent runtime",
    c4Equivalent: "container",
    up: "context",
    down: "session",
    description: "Coding-agent harness runtime with its sessions and debug adapters.",
  },
  {
    id: "session",
    order: 2,
    c4: "Component",
    name: "Session",
    concept: "agent session",
    harnessEquivalent: "live agent session / task",
    c4Equivalent: "component",
    up: "harness",
    down: "automaton",
    description: "Live harness session mapped to a per-session automaton.",
  },
  {
    id: "automaton",
    order: 3,
    c4: "Component",
    name: "Automaton",
    concept: "state machine",
    harnessEquivalent: "task loop / prompt phase machine",
    c4Equivalent: "component",
    up: "session",
    down: "state",
    description: "Moore automaton with states, transitions, frames, forks, and images.",
  },
  {
    id: "state",
    order: 4,
    c4: "Code",
    name: "State",
    concept: "state/transition",
    harnessEquivalent: "state / tool gate / breakpoint",
    c4Equivalent: "code element",
    up: "automaton",
    down: null,
    description: "Individual state inside the automaton, with output, kind, and breakpoint tools.",
  },
];

export const C4_LEVEL_MAP: Record<C4LevelId, C4LevelDescriptor> = Object.fromEntries(
  C4_LEVELS.map((level) => [level.id, level]),
) as Record<C4LevelId, C4LevelDescriptor>;

export const C4_EXTENDED_LEVELS: C4ExtendedLevelDescriptor[] = [
  {
    id: "context",
    order: 0,
    c4: "System Context",
    name: "Context",
    shortLabel: "Ctx",
    concept: "orchestrator/ecosystem",
    harnessEquivalent: "orchestrator or ecosystem above the harness",
    c4Equivalent: "system context",
    up: null,
    down: "harness",
    description: "Top-level orchestrator/ecosystem above individual harnesses.",
  },
  {
    id: "harness",
    order: 1,
    c4: "Container",
    name: "Harness",
    shortLabel: "Harness",
    concept: "harness runtime",
    harnessEquivalent: "CLI/TUI/Desktop agent runtime",
    c4Equivalent: "container",
    up: "context",
    down: "thread",
    description: "Coding-agent harness runtime hosting linked-project threads and sessions.",
  },
  {
    id: "thread",
    order: 2,
    c4: "Container Group",
    name: "Thread",
    shortLabel: "Thread",
    concept: "linked_projects workspace group",
    harnessEquivalent: "top-bar horizontal Thread tab (linked_projects)",
    c4Equivalent: "container group",
    up: "harness",
    down: "session",
    description: "A Thread is a collection of linked projects grouping Depth-0 Orchestrator sessions.",
  },
  {
    id: "session",
    order: 3,
    c4: "Component",
    name: "Session",
    shortLabel: "Session",
    concept: "depth-0 orchestrator session",
    harnessEquivalent: "Depth-0 Orchestrator session (every Session is always an Orchestrator)",
    c4Equivalent: "component",
    up: "thread",
    down: "subagent",
    description: "Vertical Depth-0 Orchestrator session with nested subagent layers and automaton.",
  },
  {
    id: "subagent",
    order: 4,
    c4: "Sub-Component",
    name: "Subagent",
    shortLabel: "Sub",
    concept: "nested subagent layer (depth 1..N)",
    harnessEquivalent: "Slack-style expandable nested subagent chain",
    c4Equivalent: "sub-component",
    up: "session",
    down: "automaton",
    description: "Nested specialist or reviewer subagent layer (depth 1..N) under a Depth-0 Orchestrator.",
  },
  {
    id: "automaton",
    order: 5,
    c4: "Component",
    name: "Automaton",
    shortLabel: "FSM",
    concept: "state machine",
    harnessEquivalent: "task loop / prompt phase machine",
    c4Equivalent: "component",
    up: "subagent",
    down: "state",
    description: "Moore automaton with states, transitions, frames, forks, and images.",
  },
  {
    id: "state",
    order: 6,
    c4: "Code",
    name: "State",
    shortLabel: "State",
    concept: "state/transition",
    harnessEquivalent: "state / tool gate / breakpoint",
    c4Equivalent: "code element",
    up: "automaton",
    down: null,
    description: "Individual state inside the automaton, with output, kind, and breakpoint tools.",
  },
];

export const C4_EXTENDED_LEVEL_MAP: Record<C4ExtendedLevelId, C4ExtendedLevelDescriptor> = Object.fromEntries(
  C4_EXTENDED_LEVELS.map((level) => [level.id, level]),
) as Record<C4ExtendedLevelId, C4ExtendedLevelDescriptor>;

export interface C4Node {
  id: string;
  parentId: string | null;
  level: C4ExtendedLevelId;
  name: string;
  shortLabel?: string;
  badgeCode?: string;
  kind: string;
  state: string | null;
  metadata: Record<string, unknown>;
  children: C4Node[];
}

export interface C4ShallowNode {
  id: string;
  parentId: string | null;
  level: C4ExtendedLevelId;
  name: string;
  shortLabel: string;
  badgeCode: string;
  kind: string;
  state: string | null;
  metadata: Record<string, unknown>;
  childCount: number;
}

export interface C4TreeResult {
  root: C4Node;
  index: Map<string, C4Node>;
  counts: Record<C4LevelId, number> & { thread?: number; subagent?: number };
  mode: "default" | "full";
}

const CONTEXT_DEFS: Array<{ id: string; name: string; extensionSlot: boolean }> = [
  { id: "oh-my-openagent", name: "Oh My OpenAgent", extensionSlot: false },
  { id: "opencode", name: "OpenCode", extensionSlot: false },
  { id: "claude", name: "Claude Code", extensionSlot: false },
  { id: "codex", name: "Codex", extensionSlot: false },
  { id: "antigravity", name: "Antigravity", extensionSlot: false },
  { id: "openclaw", name: "OpenClaw", extensionSlot: true },
  { id: "hermes", name: "Hermes", extensionSlot: true },
  { id: "local", name: "Local / Other", extensionSlot: false },
];

export function contextForHarness(harnessId: string): string {
  const id = harnessId.toLowerCase();
  if (id.includes("openclaw")) return "openclaw";
  if (id.includes("hermes")) return "hermes";
  if (id.includes("opencode")) return "opencode";
  if (id.includes("claude") || id.includes("omc")) return "claude";
  if (id.includes("codex") || id.includes("omx")) return "codex";
  if (id.includes("antigravity") || id.includes("agy")) return "antigravity";
  if (id.includes("openagent") || id.includes("oh-my")) return "oh-my-openagent";
  return "local";
}

function parseAutomatonLocation(name: string): {
  harnessId: string;
  threadId: string;
  sessionId: string;
  subagentChain: string[];
} {
  const splitSubagents = (rawSession: string): { threadId: string; sessionId: string; subagentChain: string[] } => {
    const parts = rawSession.split(":sub:");
    const rootPart = parts[0]!;
    const subagentChain = parts.slice(1).filter((seg) => seg.trim().length > 0);
    const slashIdx = rootPart.indexOf("/");
    if (slashIdx > 0 && slashIdx < rootPart.length - 1) {
      return {
        threadId: rootPart.slice(0, slashIdx),
        sessionId: rootPart.slice(slashIdx + 1),
        subagentChain,
      };
    }
    return { threadId: "default", sessionId: rootPart, subagentChain };
  };
  const harnessMatch = /^harness-session:([^:]+):(.+)$/.exec(name);
  if (harnessMatch) {
    const parsed = splitSubagents(harnessMatch[2]!);
    return { harnessId: harnessMatch[1]!, ...parsed };
  }
  const opencodeMatch = /^opencode-session:(.+)$/.exec(name);
  if (opencodeMatch) {
    const parsed = splitSubagents(opencodeMatch[1]!);
    return { harnessId: "opencode-tui", ...parsed };
  }
  return { harnessId: "local", threadId: "default", sessionId: "local", subagentChain: [] };
}

function makeNode(
  id: string,
  parentId: string | null,
  level: C4ExtendedLevelId,
  name: string,
  kind: string,
  state: string | null,
  metadata: Record<string, unknown> = {},
): C4Node {
  return {
    id,
    parentId,
    level,
    name,
    shortLabel: compactShortLabel(name, LABEL_COMPACTNESS_BUDGETS.c4ShortLabelMaxLen),
    badgeCode: compactShortLabel(name, LABEL_COMPACTNESS_BUDGETS.badgeCodeMaxLen),
    kind,
    state,
    metadata,
    children: [],
  };
}

export function shallowNode(node: C4Node): C4ShallowNode {
  return {
    id: node.id,
    parentId: node.parentId,
    level: node.level,
    name: node.name,
    shortLabel: node.shortLabel ?? compactShortLabel(node.name, LABEL_COMPACTNESS_BUDGETS.c4ShortLabelMaxLen),
    badgeCode: node.badgeCode ?? compactShortLabel(node.name, LABEL_COMPACTNESS_BUDGETS.badgeCodeMaxLen),
    kind: node.kind,
    state: node.state,
    metadata: node.metadata,
    childCount: node.children.length,
  };
}

export function buildC4Tree(
  store: AutomatonDebuggerStore,
  repoRoot?: string,
  options: { mode?: "default" | "full" } = {},
): C4TreeResult {
  const effectiveRepoRoot = resolveDebuggerRepoRoot(repoRoot);
  const mode: "default" | "full" = options.mode === "full" ? "full" : "default";
  const index = new Map<string, C4Node>();
  const root = makeNode("c4:root", null, "context", "Moore Automata", "root", null, { synthetic: true });
  const register = (node: C4Node) => {
    index.set(node.id, node);
    return node;
  };
  register(root);

  const contexts = new Map<string, C4Node>();
  for (const def of CONTEXT_DEFS) {
    const node = register(
      makeNode(`c4:context:${def.id}`, root.id, "context", def.name, def.extensionSlot ? "extension-slot" : "context", null, {
        contextId: def.id,
        extensionSlot: def.extensionSlot,
        connected: false,
      }),
    );
    root.children.push(node);
    contexts.set(def.id, node);
  }

  const harnesses = new Map<string, C4Node>();
  const threads = new Map<string, C4Node>();
  const sessions = new Map<string, C4Node>();
  const subagents = new Map<string, C4Node>();

  const ensureHarness = (harnessId: string, title?: string, metadata: Record<string, unknown> = {}) => {
    const contextId = contextForHarness(harnessId);
    const contextNode = contexts.get(contextId) ?? contexts.get("local")!;
    const existing = harnesses.get(harnessId);
    if (existing) {
      if (metadata.connected) {
        existing.metadata.connected = true;
        contextNode.metadata.connected = true;
      }
      return existing;
    }
    const node = register(
      makeNode(`c4:harness:${harnessId}`, contextNode.id, "harness", title || harnessId, "harness", null, {
        harnessId,
        ...metadata,
      }),
    );
    contextNode.children.push(node);
    contextNode.metadata.connected = contextNode.metadata.connected || Boolean(metadata.connected);
    harnesses.set(harnessId, node);
    return node;
  };

  for (const adapter of listHarnessDebugAdapters(effectiveRepoRoot)) {
    ensureHarness(adapter.harnessId, adapter.title, {
      family: adapter.family,
      adapterKind: adapter.kind,
      connected: false,
      source: "adapter",
    });
  }

  for (const automaton of store.listAutomatons()) {
    const loc = parseAutomatonLocation(automaton.name);
    const harnessNode = ensureHarness(loc.harnessId, undefined, { connected: true });
    harnessNode.metadata.connected = true;
    const parentContext = harnessNode.parentId ? index.get(harnessNode.parentId) : undefined;
    if (parentContext) parentContext.metadata.connected = true;

    let sessionParent = harnessNode;
    if (mode === "full") {
      const threadKey = `${loc.harnessId}:${loc.threadId}`;
      let threadNode = threads.get(threadKey);
      if (!threadNode) {
        threadNode = register(
          makeNode(`c4:thread:${loc.harnessId}:${loc.threadId}`, harnessNode.id, "thread", loc.threadId, "thread", null, {
            harnessId: loc.harnessId,
            threadId: loc.threadId,
            linkedProjects: [loc.threadId],
          }),
        );
        harnessNode.children.push(threadNode);
        threads.set(threadKey, threadNode);
      }
      sessionParent = threadNode;
    }

    const sessionIdKey =
      mode === "full"
        ? `${loc.harnessId}:${loc.threadId}:${loc.sessionId}`
        : `${loc.harnessId}:${loc.sessionId}`;
    let sessionNode = sessions.get(sessionIdKey);
    if (!sessionNode) {
      sessionNode = register(
        makeNode(
          `c4:session:${sessionIdKey}`,
          sessionParent.id,
          "session",
          loc.sessionId,
          "session",
          automaton.currentState,
          {
            harnessId: loc.harnessId,
            threadId: loc.threadId,
            sessionId: loc.sessionId,
            depth: 0,
            isOrchestrator: true,
            automatonId: automaton.automatonId,
          },
        ),
      );
      sessionParent.children.push(sessionNode);
      sessions.set(sessionIdKey, sessionNode);
    }
    sessionNode.state = automaton.currentState;
    sessionNode.metadata.automatonId = automaton.automatonId;

    let automatonParent = sessionNode;
    if (mode === "full" && loc.subagentChain.length > 0) {
      let chainPrefix = sessionIdKey;
      for (let i = 0; i < loc.subagentChain.length; i++) {
        const seg = loc.subagentChain[i]!;
        chainPrefix = `${chainPrefix}:sub:${seg}`;
        let subNode = subagents.get(chainPrefix);
        if (!subNode) {
          subNode = register(
            makeNode(`c4:subagent:${chainPrefix}`, automatonParent.id, "subagent", seg, "subagent", automaton.currentState, {
              harnessId: loc.harnessId,
              threadId: loc.threadId,
              sessionId: loc.sessionId,
              subagentId: seg,
              depth: i + 1,
              isOrchestrator: false,
            }),
          );
          automatonParent.children.push(subNode);
          subagents.set(chainPrefix, subNode);
        }
        automatonParent = subNode;
      }
    }

    const automatonNode = register(
      makeNode(`c4:automaton:${automaton.automatonId}`, automatonParent.id, "automaton", automaton.name, "automaton", automaton.currentState, {
        automatonId: automaton.automatonId,
        stepCount: automaton.stepCount,
        frozen: automaton.frozen,
        stateCount: automaton.states.length,
        transitionCount: automaton.transitions.length,
        forkName: automaton.name,
      }),
    );
    automatonParent.children.push(automatonNode);
    for (const state of automaton.states) {
      const stateNode = register(
        makeNode(
          `c4:state:${automaton.automatonId}:${state.id}`,
          automatonNode.id,
          "state",
          state.id,
          state.kind,
          state.id,
          {
            automatonId: automaton.automatonId,
            stateId: state.id,
            label: state.label,
            shortLabel: compactShortLabel(state.label || state.id, LABEL_COMPACTNESS_BUDGETS.stateShortLabelMaxLen),
            badgeCode: compactShortLabel(state.label || state.id, LABEL_COMPACTNESS_BUDGETS.badgeCodeMaxLen),
            output: state.output,
            current: state.id === automaton.currentState,
            breakpointTools: state.breakpointTools,
          },
        ),
      );
      automatonNode.children.push(stateNode);
    }
  }

  const counts: Record<C4LevelId, number> & { thread?: number; subagent?: number } =
    mode === "full"
      ? { context: 0, harness: 0, thread: 0, session: 0, subagent: 0, automaton: 0, state: 0 }
      : { context: 0, harness: 0, session: 0, automaton: 0, state: 0 };
  for (const node of index.values()) {
    if (node.id === root.id) continue;
    if (node.level === "thread") counts.thread = (counts.thread ?? 0) + 1;
    else if (node.level === "subagent") counts.subagent = (counts.subagent ?? 0) + 1;
    else counts[node.level] += 1;
  }
  return { root, index, counts, mode };
}

export function navigateC4(
  store: AutomatonDebuggerStore,
  input: { nodeId?: string; direction?: string; childId?: string; level?: C4ExtendedLevelId; mode?: "default" | "full" },
  repoRoot?: string,
) {
  const autoFull =
    input.mode === "full" ||
    input.level === "thread" ||
    input.level === "subagent" ||
    Boolean(input.nodeId && (input.nodeId.startsWith("c4:thread:") || input.nodeId.startsWith("c4:subagent:"))) ||
    Boolean(input.childId && (input.childId.startsWith("c4:thread:") || input.childId.startsWith("c4:subagent:")));
  const built = buildC4Tree(store, resolveDebuggerRepoRoot(repoRoot), { mode: autoFull ? "full" : "default" });
  const direction = input.direction === "up" ? "up" : input.direction === "down" ? "down" : null;
  if (!direction) throw new Error('direction must be "up" or "down"');
  let current: C4Node | undefined;
  if (input.nodeId) {
    current = built.index.get(input.nodeId);
  } else if (input.level) {
    current = [...built.index.values()].find((node) => node.level === input.level);
  }
  if (!current) throw new Error(`C4 node ${input.nodeId ?? input.level ?? "(missing)"} not found`);

  let target: C4Node | undefined;
  let moved = false;
  if (direction === "up") {
    target = current.parentId ? built.index.get(current.parentId) : undefined;
    moved = Boolean(target && target.id !== built.root.id);
    if (target?.id === built.root.id) target = current;
  } else {
    if (input.childId) {
      target = current.children.find((child) => child.id === input.childId);
      moved = Boolean(target);
      if (!target) target = current;
    } else {
      target = current.children[0];
      moved = Boolean(target);
      if (!target) target = current;
    }
  }
  const toNode = direction === "up" && current.parentId && built.index.get(current.parentId)?.id === built.root.id ? current : target ?? current;
  const descriptorMap = built.mode === "full" ? C4_EXTENDED_LEVEL_MAP : C4_LEVEL_MAP;
  const fromDescriptor = descriptorMap[current.level as keyof typeof descriptorMap] ?? C4_EXTENDED_LEVEL_MAP[current.level];
  const toDescriptor = descriptorMap[toNode.level as keyof typeof descriptorMap] ?? C4_EXTENDED_LEVEL_MAP[toNode.level];
  const path: C4ShallowNode[] = [];
  let cursor: C4Node | undefined = toNode;
  while (cursor && cursor.id !== built.root.id) {
    path.unshift(shallowNode(cursor));
    cursor = cursor.parentId ? built.index.get(cursor.parentId) : undefined;
  }
  return {
    moved,
    direction,
    mode: built.mode,
    from: shallowNode(current),
    node: shallowNode(toNode),
    children: toNode.children.map((child) => shallowNode(child)),
    path,
    conceptSwap: {
      from: { level: fromDescriptor.id, c4: fromDescriptor.c4, concept: fromDescriptor.concept, harnessEquivalent: fromDescriptor.harnessEquivalent, c4Equivalent: fromDescriptor.c4Equivalent },
      to: { level: toDescriptor.id, c4: toDescriptor.c4, concept: toDescriptor.concept, harnessEquivalent: toDescriptor.harnessEquivalent, c4Equivalent: toDescriptor.c4Equivalent },
    },
    levels: C4_LEVELS,
    extendedLevels: C4_EXTENDED_LEVELS,
    counts: built.counts,
  };
}
