import { Database } from "bun:sqlite";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { structuredDefinitionToNaturalLanguage, type NormalizedStructuredDefinition, type SmDocumentMetadata } from "../../../core-model/src/options.ts";

export type StateKind = "initial" | "normal" | "gate" | "accept" | "error";

export interface AutomatonStateNode {
  id: string;
  label: string;
  kind: StateKind;
  output: string;
  description: string;
  breakpointTools: string[];
  omcAgent?: string;
}

export interface AutomatonTransitionEdge {
  id: string;
  from: string;
  to: string;
  event: string;
  guard?: string;
  action?: string;
  breakpoint: boolean;
}

export interface CompiledAutomaton {
  automatonId: string;
  name: string;
  sourceNaturalLanguage: string;
  initialState: string;
  currentState: string;
  acceptStates: string[];
  states: AutomatonStateNode[];
  transitions: AutomatonTransitionEdge[];
  mermaid: string;
  liveness: {
    deadlockFree: boolean;
    allReachable: boolean;
    unreachableStates: string[];
    sinkStates: string[];
  };
  stepCount: number;
  frozen: boolean;
  smMetadata?: SmDocumentMetadata;
  createdAt: string;
  updatedAt: string;
}

export interface AutomatonStepFrame {
  frameId: string;
  automatonId: string;
  stepIndex: number;
  fromState: string;
  toState: string;
  event: string;
  guardMatched: string | null;
  breakpointHit: boolean;
  contextJson: Record<string, unknown>;
  timestamp: string;
}

function slugState(raw: string): string {
  const cleaned = raw
    .trim()
    .replace(/[^a-zA-Z0-9_\s-]/g, "")
    .replace(/[\s-]+/g, "_")
    .toUpperCase();
  return cleaned || "STATE";
}

function titleLabel(id: string): string {
  return id
    .split("_")
    .map((w) => w.charAt(0) + w.slice(1).toLowerCase())
    .join(" ");
}

export function buildMermaid(initial: string, accept: string[], transitions: AutomatonTransitionEdge[]): string {
  const lines = ["stateDiagram-v2", `  [*] --> ${initial}`];
  for (const t of transitions) {
    const guardPart = t.guard ? ` [${t.guard}]` : "";
    const bpPart = t.breakpoint ? " (BP)" : "";
    lines.push(`  ${t.from} --> ${t.to}: ${t.event}${guardPart}${bpPart}`);
  }
  for (const acc of accept) {
    lines.push(`  ${acc} --> [*]`);
  }
  return lines.join("\n");
}

export function analyzeLiveness(initial: string, accept: string[], states: AutomatonStateNode[], transitions: AutomatonTransitionEdge[]) {
  const adj = new Map<string, string[]>();
  for (const t of transitions) {
    const list = adj.get(t.from) ?? [];
    list.push(t.to);
    adj.set(t.from, list);
  }
  const visited = new Set<string>([initial]);
  const q = [initial];
  while (q.length > 0) {
    const cur = q.shift()!;
    for (const next of adj.get(cur) ?? []) {
      if (!visited.has(next)) {
        visited.add(next);
        q.push(next);
      }
    }
  }
  const acceptSet = new Set(accept);
  const unreachableStates = states.map((s) => s.id).filter((id) => !visited.has(id));
  const sinkStates = [...visited].filter((id) => !acceptSet.has(id) && (adj.get(id)?.length ?? 0) === 0);
  return {
    deadlockFree: sinkStates.length === 0,
    allReachable: unreachableStates.length === 0,
    unreachableStates,
    sinkStates,
  };
}

export function compileStructuredDefinition(
  definition: NormalizedStructuredDefinition,
): Omit<CompiledAutomaton, "automatonId" | "createdAt" | "updatedAt"> {
  const states: AutomatonStateNode[] = definition.states.map((state) => ({
    id: state.id,
    label: state.label || titleLabel(state.id),
    kind: (state.kind as StateKind) || "normal",
    output: state.output || (state.kind === "accept" ? "1" : "0"),
    description: state.description || `Automaton state ${titleLabel(state.id)}`,
    breakpointTools: [...(state.breakpointTools ?? [])],
  }));
  const transitions: AutomatonTransitionEdge[] = definition.transitions.map((transition, index) => {
    const rawEvent = String(transition.event || "advance").trim();
    const preservedEvent = /^[A-Za-z0-9_.:+-]+$/.test(rawEvent)
      ? rawEvent
      : slugState(rawEvent || "advance").toLowerCase();
    return {
      id: `tr-${index + 1}`,
      from: transition.from,
      to: transition.to,
      event: preservedEvent,
      ...(transition.guard ? { guard: transition.guard } : {}),
      ...(transition.action ? { action: transition.action } : {}),
      breakpoint: Boolean(transition.breakpoint) || transition.action === "pause",
    };
  });
  const initialState = definition.initialState || states[0]?.id || "STATE";
  const acceptStates = states.filter((state) => state.kind === "accept").map((state) => state.id);
  return {
    name: definition.name,
    sourceNaturalLanguage: structuredDefinitionToNaturalLanguage(definition),
    initialState,
    currentState: initialState,
    acceptStates,
    states,
    transitions,
    mermaid: buildMermaid(initialState, acceptStates, transitions),
    liveness: analyzeLiveness(initialState, acceptStates, states, transitions),
    stepCount: 0,
    frozen: false,
    ...(definition.smMetadata ? { smMetadata: JSON.parse(JSON.stringify(definition.smMetadata)) } : {}),
  };
}

/**
 * Deterministic Natural-Language -> Classic Finite State Machine Compiler.
 * Parses plain English clauses separated by `.`, `;`, or newlines:
 *   - "Start at PLAN" / "Initially IDEATE"
 *   - "From PLAN to BUILD on spec_ready" / "PLAN -> BUILD when tests_pass"
 *   - "When entering BUILD, pause Bash and Edit"
 *   - "If BUILD fails, loop back to PLAN"
 *   - "Accept at DELIVER" / "Finish at DONE"
 */
export function compileNaturalLanguageToAutomaton(
  name: string,
  naturalLanguage: string,
): Omit<CompiledAutomaton, "automatonId" | "createdAt" | "updatedAt"> {
  const clauses = naturalLanguage
    .split(/[.;\r\n]+/)
    .map((c) => c.trim())
    .filter(Boolean);

  const stateMap = new Map<string, AutomatonStateNode>();
  const transitions: AutomatonTransitionEdge[] = [];
  let initialState = "";
  const acceptStates = new Set<string>();
  let lastState = "";
  let matchedClauses = 0;

  const ensureState = (raw: string, kindHint?: StateKind, omcAgent?: string): AutomatonStateNode => {
    const id = slugState(raw);
    let node = stateMap.get(id);
    if (!node) {
      node = {
        id,
        label: titleLabel(id),
        kind: kindHint ?? "normal",
        output: kindHint === "accept" ? "1" : "0",
        description: `Automaton state ${titleLabel(id)}`,
        breakpointTools: [],
        ...(omcAgent ? { omcAgent } : {}),
      };
      stateMap.set(id, node);
    } else {
      if (kindHint && node.kind === "normal") node.kind = kindHint;
      if (kindHint === "accept") node.output = "1";
      if (omcAgent) node.omcAgent = omcAgent;
    }
    return node;
  };

  for (const clause of clauses) {
    // 0a. Canonical Moore output declaration: "State Q2 outputs 1"
    const stateOutput = clause.match(/^state\s+([a-zA-Z0-9_-]+)\s+outputs?\s+([a-zA-Z0-9_:/-]+)$/i);
    if (stateOutput) {
      const n = ensureState(stateOutput[1]!);
      n.output = stateOutput[2]!.trim();
      lastState = n.id;
      matchedClauses += 1;
      continue;
    }

    // 0b. Canonical state-kind declaration: "State Q2 has kind gate"
    const stateKind = clause.match(/^state\s+([a-zA-Z0-9_-]+)\s+has\s+kind\s+(initial|normal|gate|accept|error)$/i);
    if (stateKind) {
      const kind = stateKind[2]!.toLowerCase() as StateKind;
      const n = ensureState(stateKind[1]!, kind);
      n.kind = kind;
      if (kind === "accept") acceptStates.add(n.id);
      lastState = n.id;
      matchedClauses += 1;
      continue;
    }

    // 0. Moore output declaration: "Output of Q2 is 1" or "Q2 ; 1"
    const mooreOut = clause.match(/^(?:output\s+(?:of|for)\s+)?([a-zA-Z0-9_-]+)\s*(?:is|=|;|:)\s*([a-zA-Z0-9_:/-]+)$/i);
    if (mooreOut && !/^(start|begin|accept|finish|from|if|when)/i.test(clause) && !clause.includes("->")) {
      const n = ensureState(mooreOut[1]!);
      n.output = mooreOut[2]!.trim();
      lastState = n.id;
      matchedClauses += 1;
      continue;
    }

    // 1. Explicit arrow syntax: "A -> B on EVENT [if GUARD]" or "A -> B: EVENT"
    const arrow = clause.match(
      /^([a-zA-Z0-9_\s-]+?)(?:\s*(?:->|=>)\s*|\s+to\s+)([a-zA-Z0-9_\s-]+?)(?:\s*(?:on|:|when|if)\s+(.+))?$/i,
    );
    if (arrow && !/^(start|begin|initially|from|if|when|accept|finish|pause|break)\b/i.test(clause)) {
      const fromNode = ensureState(arrow[1]!);
      const toNode = ensureState(arrow[2]!);
      if (!initialState) {
        initialState = fromNode.id;
        fromNode.kind = "initial";
      }
      const rawTail = (arrow[3] || "advance").trim();
      const actionMatch = rawTail.match(/\baction\s+([a-zA-Z0-9_-]+)\b/i);
      const action = actionMatch ? actionMatch[1]!.toLowerCase() : "";
      const tail = rawTail
        .replace(/\s*\baction\s+[a-zA-Z0-9_-]+\b/i, "")
        .replace(/\s*\bbreakpoint\b/i, "")
        .trim();
      const [evPart, guardPart] = tail.split(/\s+(?:if|guard|where)\s+/i);
      const hasBp = /\b(pause|break|breakpoint|gate)\b/i.test(rawTail) || action === "pause";
      transitions.push({
        id: `tr-${transitions.length + 1}`,
        from: fromNode.id,
        to: toNode.id,
        event: slugState(evPart || "ADVANCE").toLowerCase(),
        ...(guardPart ? { guard: guardPart.trim() } : {}),
        ...(action ? { action } : {}),
        breakpoint: hasBp,
      });
      lastState = toNode.id;
      matchedClauses += 1;
      continue;
    }

    // 2. Start / Initial clause: "Start at IDEATE"
    const startMatch = clause.match(/^(?:start|begin|initially|enter)\s+(?:at|in|with)?\s*([a-zA-Z0-9_-]+)/i);
    if (startMatch) {
      const n = ensureState(startMatch[1]!, "initial");
      initialState = n.id;
      n.kind = "initial";
      lastState = n.id;
      matchedClauses += 1;
      continue;
    }

    // 3. Accept / Terminal clause: "Accept at DELIVER" / "Complete at DONE"
    const acceptMatch = clause.match(/^(?:accept|finish|complete|terminate|end)\s+(?:at|in|on)?\s*([a-zA-Z0-9_-]+)/i);
    if (acceptMatch) {
      const n = ensureState(acceptMatch[1]!, "accept");
      n.kind = "accept";
      acceptStates.add(n.id);
      lastState = n.id;
      matchedClauses += 1;
      continue;
    }

    // 4. Breakpoint / Pause clause: "When entering IMPLEMENT, pause Bash and Edit"
    const pauseMatch = clause.match(
      /(?:when\s+entering|in|at|on)\s+([a-zA-Z0-9_-]+)[,\s]+(?:pause|break|intercept|gate)\s+(.+)/i,
    );
    if (pauseMatch) {
      const n = ensureState(pauseMatch[1]!, "gate");
      if (n.kind === "normal") n.kind = "gate";
      const tools = pauseMatch[2]!
        .replace(/\b(tools?|calls?)\b/gi, "")
        .split(/(?:,|and|\+)/i)
        .map((s) => s.trim())
        .filter(Boolean);
      for (const tool of tools) {
        if (!n.breakpointTools.includes(tool)) n.breakpointTools.push(tool);
      }
      if (n.breakpointTools.length > 0 && (n.output === "0" || n.output === "1")) {
        n.output = `pause:${n.breakpointTools[0]}`;
      }
      lastState = n.id;
      matchedClauses += 1;
      continue;
    }

    // 5. Conditional transition: "If VERIFY fails, loop back to IMPLEMENT" / "If tests pass, advance to DELIVER"
    const condMatch = clause.match(
      /^(?:if|when)\s+(.+?)[,\s]+(?:loop\s+back\s+to|return\s+to|go\s+to|advance\s+to|promote\s+to|move\s+to|escalate\s+to)\s+([a-zA-Z0-9_-]+)/i,
    );
    if (condMatch) {
      const condText = condMatch[1]!.trim();
      const targetNode = ensureState(condMatch[2]!);
      const firstWord = slugState(condText.split(/\s+/)[0] || "");
      const fromId = stateMap.has(firstWord) ? firstWord : lastState || initialState || ensureState("INIT", "initial").id;
      if (!initialState) initialState = fromId;
      const isFail = /\b(fail|error|defect|reject|timeout|block)\b/i.test(condText);
      const event = isFail ? "on_fail" : slugState(condText.split(/\s+/).slice(-2).join("_")).toLowerCase();
      transitions.push({
        id: `tr-${transitions.length + 1}`,
        from: fromId,
        to: targetNode.id,
        event,
        guard: condText,
        breakpoint: /\b(pause|break|approve)\b/i.test(condText),
      });
      lastState = targetNode.id;
      matchedClauses += 1;
      continue;
    }

    // 6. From X to Y clause: "From PLAN advance to BUILD when approved"
    const fromToMatch = clause.match(
      /^from\s+([a-zA-Z0-9_-]+)\s+(?:to|advance\s+to|move\s+to|go\s+to)\s+([a-zA-Z0-9_-]+)(?:\s+(?:on|when|if)\s+(.+))?/i,
    );
    if (fromToMatch) {
      const f = ensureState(fromToMatch[1]!);
      const t = ensureState(fromToMatch[2]!);
      if (!initialState) {
        initialState = f.id;
        f.kind = "initial";
      }
      const guard = fromToMatch[3]?.trim();
      transitions.push({
        id: `tr-${transitions.length + 1}`,
        from: f.id,
        to: t.id,
        event: guard ? slugState(guard.split(/\s+/).slice(0, 2).join("_")).toLowerCase() : "next",
        ...(guard ? { guard } : {}),
        breakpoint: /\b(pause|break|gate)\b/i.test(clause),
      });
      lastState = t.id;
      matchedClauses += 1;
      continue;
    }
  }

  if (matchedClauses === 0) {
    throw new Error(
      "Could not parse natural language into an automaton: include at least one recognized clause (e.g. 'Start at IDLE', 'IDLE -> DONE on complete', or 'Accept at DONE')",
    );
  }

  // Fallback classic 4-state automaton if prose was very brief
  if (stateMap.size < 2) {
    const s1 = ensureState("PLAN", "initial", "planner");
    const s2 = ensureState("EXECUTE", "normal", "executor");
    const s3 = ensureState("VERIFY", "gate", "verifier");
    const s4 = ensureState("DELIVER", "accept", "architect");
    initialState = s1.id;
    acceptStates.add(s4.id);
    s3.breakpointTools.push("Bash");
    transitions.push(
      { id: "tr-1", from: s1.id, to: s2.id, event: "plan_approved", breakpoint: false },
      { id: "tr-2", from: s2.id, to: s3.id, event: "slice_built", breakpoint: true },
      { id: "tr-3", from: s3.id, to: s2.id, event: "on_fail", guard: "tests or gate failed", breakpoint: false },
      { id: "tr-4", from: s3.id, to: s4.id, event: "verified", guard: "all gates pass", breakpoint: false },
    );
  }

  if (!initialState) {
    const first = [...stateMap.values()][0]!;
    initialState = first.id;
    first.kind = "initial";
  }

  if (acceptStates.size === 0) {
    // Pick last state with no outgoing edges, or final state in map
    const outSet = new Set(transitions.map((t) => t.from));
    const candidates = [...stateMap.values()].filter((s) => !outSet.has(s.id) && s.id !== initialState);
    const chosen = candidates[candidates.length - 1] ?? [...stateMap.values()][stateMap.size - 1]!;
    chosen.kind = "accept";
    acceptStates.add(chosen.id);
  }

  const states = [...stateMap.values()];
  const acceptArr = [...acceptStates];
  const liveness = analyzeLiveness(initialState, acceptArr, states, transitions);
  const mermaid = buildMermaid(initialState, acceptArr, transitions);

  return {
    name: name.trim() || "Untitled Automaton",
    sourceNaturalLanguage: naturalLanguage,
    initialState,
    currentState: initialState,
    acceptStates: acceptArr,
    states,
    transitions,
    mermaid,
    liveness,
    stepCount: 0,
    frozen: false,
  };
}

export class AutomatonDebuggerStore {
  private db: Database;
  private ownsDb: boolean;

  constructor(source: Database | string) {
    this.ownsDb = typeof source === "string";
    if (this.ownsDb) {
      const dbPath = source as string;
      if (dbPath !== ":memory:") {
        fs.mkdirSync(path.dirname(dbPath), { recursive: true });
      }
      this.db = new Database(dbPath);
      this.db.exec("PRAGMA busy_timeout = 5000; PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL;");
    } else {
      this.db = source as Database;
    }
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS debugger_automatons (
        automaton_id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        source_nl TEXT NOT NULL,
        initial_state TEXT NOT NULL,
        current_state TEXT NOT NULL,
        accept_states_json TEXT NOT NULL,
        states_json TEXT NOT NULL,
        transitions_json TEXT NOT NULL,
        mermaid TEXT NOT NULL,
        liveness_json TEXT NOT NULL,
        step_count INTEGER NOT NULL DEFAULT 0,
        frozen INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS automaton_step_frames (
        frame_id TEXT PRIMARY KEY,
        automaton_id TEXT NOT NULL,
        step_index INTEGER NOT NULL,
        from_state TEXT NOT NULL,
        to_state TEXT NOT NULL,
        event TEXT NOT NULL,
        guard_matched TEXT,
        breakpoint_hit INTEGER NOT NULL DEFAULT 0,
        context_json TEXT NOT NULL,
        timestamp TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_automaton_name ON debugger_automatons(name);
      CREATE INDEX IF NOT EXISTS idx_automaton_updated ON debugger_automatons(updated_at DESC);
      CREATE INDEX IF NOT EXISTS idx_step_frames_aut_step ON automaton_step_frames(automaton_id, step_index DESC);

      CREATE TABLE IF NOT EXISTS debugger_settings (
        key TEXT PRIMARY KEY,
        value_json TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
    `);

    const autColumns = this.db.query("PRAGMA table_info(debugger_automatons)").all() as Array<{ name: string }>;
    if (!autColumns.some((column) => column.name === "sm_metadata_json")) {
      this.db.exec("ALTER TABLE debugger_automatons ADD COLUMN sm_metadata_json TEXT");
    }
    try {
      this.db.exec(
        "CREATE UNIQUE INDEX IF NOT EXISTS idx_automaton_harness_session_unique ON debugger_automatons(name) WHERE name LIKE 'harness-session:%';",
      );
    } catch {
      // Legacy DB may already contain duplicate harness-session rows; new writes enforce uniqueness.
    }

    if (this.listAutomatons().length === 0) {
      this.compileAndSave(
        "OMC Classic Ralph Automaton",
        [
          "Start at IDEATE.",
          "IDEATE -> SPEC_LOCK on charter_ready.",
          "SPEC_LOCK -> IMPLEMENT on wip1_claimed.",
          "When entering IMPLEMENT, pause Bash and Edit.",
          "IMPLEMENT -> DEBUG_VERIFY on slice_complete.",
          "If DEBUG_VERIFY fails, loop back to IMPLEMENT.",
          "DEBUG_VERIFY -> QA_TRINITY on probe_green.",
          "If QA_TRINITY fails, loop back to IMPLEMENT.",
          "QA_TRINITY -> DELIVER on principal_pass.",
          "Accept at DELIVER.",
        ].join("\n"),
      );
    }
  }

  getStealthMode(): { enabled: boolean; updatedAt: string | null } {
    const row = this.db
      .query("SELECT value_json, updated_at FROM debugger_settings WHERE key = 'stealth_mode'")
      .get() as { value_json: string; updated_at: string } | null;
    if (!row) return { enabled: false, updatedAt: null };
    let parsed: { enabled?: unknown } | null = null;
    try {
      parsed = JSON.parse(row.value_json) as { enabled?: unknown };
    } catch {}
    return { enabled: parsed?.enabled === true, updatedAt: row.updated_at };
  }

  setStealthMode(enabled: boolean): { enabled: boolean; updatedAt: string } {
    const now = new Date().toISOString();
    const flag = Boolean(enabled);
    this.db.transaction(() => {
      this.db
        .query(
          "INSERT INTO debugger_settings (key, value_json, updated_at) VALUES ('stealth_mode', ?1, ?2) ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at",
        )
        .run(JSON.stringify({ enabled: flag }), now);
      // An explicit stealth toggle overrides any pending simple-mode auto-restore so
      // disabling Simple Mode later never clobbers the user's explicit stealth choice.
      const simple = this.getSimpleMode();
      if (simple.enabled && simple.restoreStealth !== null) {
        this.db
          .query(
            "INSERT INTO debugger_settings (key, value_json, updated_at) VALUES ('simple_mode', ?1, ?2) ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at",
          )
          .run(JSON.stringify({ enabled: true, restoreStealth: null }), now);
      }
    })();
    return { enabled: flag, updatedAt: now };
  }

  getDebuggerSetting(key: string): { value: any; updatedAt: string | null } {
    const row = this.db
      .query("SELECT value_json, updated_at FROM debugger_settings WHERE key = ?1")
      .get(key) as { value_json: string; updated_at: string } | null;
    if (!row) return { value: null, updatedAt: null };
    try {
      return { value: JSON.parse(row.value_json), updatedAt: row.updated_at };
    } catch {
      return { value: null, updatedAt: row.updated_at };
    }
  }

  setDebuggerSetting(key: string, value: unknown): { value: any; updatedAt: string } {
    const now = new Date().toISOString();
    this.db
      .query(
        "INSERT INTO debugger_settings (key, value_json, updated_at) VALUES (?1, ?2, ?3) ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at",
      )
      .run(key, JSON.stringify(value), now);
    return { value, updatedAt: now };
  }

  getSimpleMode(): { enabled: boolean; updatedAt: string | null; restoreStealth: boolean | null } {
    const row = this.db
      .query("SELECT value_json, updated_at FROM debugger_settings WHERE key = 'simple_mode'")
      .get() as { value_json: string; updated_at: string } | null;
    if (!row) return { enabled: false, updatedAt: null, restoreStealth: null };
    let parsed: { enabled?: unknown; restoreStealth?: unknown } | null = null;
    try {
      parsed = JSON.parse(row.value_json) as { enabled?: unknown; restoreStealth?: unknown };
    } catch {}
    return {
      enabled: parsed?.enabled === true,
      updatedAt: row.updated_at,
      restoreStealth: typeof parsed?.restoreStealth === "boolean" ? parsed.restoreStealth : null,
    };
  }

  setSimpleMode(enabled: boolean): {
    simpleMode: { enabled: boolean; updatedAt: string | null; restoreStealth: boolean | null };
    stealth: { enabled: boolean; updatedAt: string };
  } {
    const previous = this.getSimpleMode();
    const currentStealth = this.getStealthMode();
    let restoreStealth: boolean | null = null;
    if (enabled) {
      restoreStealth = previous.enabled ? previous.restoreStealth : currentStealth.enabled;
      const now = new Date().toISOString();
      this.db.transaction(() => {
        this.db
          .query(
            "INSERT INTO debugger_settings (key, value_json, updated_at) VALUES ('stealth_mode', ?1, ?2) ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at",
          )
          .run(JSON.stringify({ enabled: true }), now);
        this.db
          .query(
            "INSERT INTO debugger_settings (key, value_json, updated_at) VALUES ('simple_mode', ?1, ?2) ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at",
          )
          .run(JSON.stringify({ enabled: true, restoreStealth }), now);
      })();
      return { simpleMode: this.getSimpleMode(), stealth: this.getStealthMode() };
    }
    if (previous.enabled && previous.restoreStealth !== null) {
      this.setStealthMode(previous.restoreStealth);
    }
    const now = new Date().toISOString();
    this.db
      .query(
        "INSERT INTO debugger_settings (key, value_json, updated_at) VALUES ('simple_mode', ?1, ?2) ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at",
      )
      .run(JSON.stringify({ enabled: false, restoreStealth: null }), now);
    return { simpleMode: this.getSimpleMode(), stealth: this.getStealthMode() };
  }

  private rowToAutomaton(r: any): CompiledAutomaton {
    let smMetadata: SmDocumentMetadata | undefined;
    if (typeof r.sm_metadata_json === "string" && r.sm_metadata_json.trim()) {
      try {
        const parsed = JSON.parse(r.sm_metadata_json);
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
          smMetadata = parsed as SmDocumentMetadata;
        }
      } catch {}
    }
    return {
      automatonId: r.automaton_id,
      name: r.name,
      sourceNaturalLanguage: r.source_nl,
      initialState: r.initial_state,
      currentState: r.current_state,
      acceptStates: JSON.parse(r.accept_states_json),
      states: JSON.parse(r.states_json),
      transitions: JSON.parse(r.transitions_json),
      mermaid: r.mermaid,
      liveness: JSON.parse(r.liveness_json),
      stepCount: r.step_count,
      frozen: Boolean(r.frozen),
      ...(smMetadata ? { smMetadata } : {}),
      createdAt: r.created_at,
      updatedAt: r.updated_at,
    };
  }

  getDatabase(): Database {
    return this.db;
  }

  deleteAutomaton(automatonId: string): boolean {
    return this.db.transaction(() => {
      this.db.query("DELETE FROM automaton_step_frames WHERE automaton_id = ?1").run(automatonId);
      const res = this.db.query("DELETE FROM debugger_automatons WHERE automaton_id = ?1").run(automatonId);
      return Number(res.changes ?? 0) > 0;
    }).immediate();
  }

  private insertCompiled(
    name: string,
    sourceNaturalLanguage: string,
    compiled: Omit<CompiledAutomaton, "automatonId" | "createdAt" | "updatedAt">,
  ): CompiledAutomaton {
    const now = new Date().toISOString();
    const automatonId = `aut-${crypto.randomBytes(4).toString("hex")}`;
    this.db
      .query(
        `INSERT INTO debugger_automatons
         (automaton_id, name, source_nl, initial_state, current_state, accept_states_json, states_json, transitions_json, mermaid, liveness_json, step_count, frozen, sm_metadata_json, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, 0, 0, ?11, ?12, ?12)`,
      )
      .run(
        automatonId,
        name,
        sourceNaturalLanguage,
        compiled.initialState,
        compiled.currentState,
        JSON.stringify(compiled.acceptStates),
        JSON.stringify(compiled.states),
        JSON.stringify(compiled.transitions),
        compiled.mermaid,
        JSON.stringify(compiled.liveness),
        compiled.smMetadata ? JSON.stringify(compiled.smMetadata) : null,
        now,
      );
    return this.getAutomaton(automatonId)!;
  }

  compileAndSave(name: string, naturalLanguage: string): CompiledAutomaton {
    const compiled = compileNaturalLanguageToAutomaton(name, naturalLanguage);
    return this.insertCompiled(name, naturalLanguage, compiled);
  }

  compileStructuredAndSave(definition: NormalizedStructuredDefinition): CompiledAutomaton {
    const compiled = compileStructuredDefinition(definition);
    return this.insertCompiled(definition.name, compiled.sourceNaturalLanguage, compiled);
  }

  importAutomatonStructure(source: CompiledAutomaton, nameOverride?: string): CompiledAutomaton {
    const states = source.states.map((s) => ({
      ...s,
      breakpointTools: [...(s.breakpointTools ?? [])],
    }));
    const transitions = source.transitions.map((t) => ({ ...t }));
    const acceptStates = [...(source.acceptStates ?? [])];
    const mermaid = buildMermaid(source.initialState, acceptStates, transitions);
    const liveness = analyzeLiveness(source.initialState, acceptStates, states, transitions);
    return this.insertCompiled(nameOverride ?? source.name, source.sourceNaturalLanguage, {
      name: nameOverride ?? source.name,
      sourceNaturalLanguage: source.sourceNaturalLanguage,
      initialState: source.initialState,
      currentState: source.initialState,
      acceptStates,
      states,
      transitions,
      mermaid,
      liveness,
      stepCount: 0,
      frozen: false,
      ...(source.smMetadata ? { smMetadata: JSON.parse(JSON.stringify(source.smMetadata)) } : {}),
    });
  }

  redefineAutomaton(
    automatonId: string,
    definition: NormalizedStructuredDefinition,
    options?: { entryState?: string },
  ): {
    before: CompiledAutomaton;
    automaton: CompiledAutomaton;
    previousState: string;
    entryState: string;
    redefinedAt: string;
  } | null {
    const before = this.getAutomaton(automatonId);
    if (!before) return null;
    const compiled = compileStructuredDefinition(definition);
    const stateIds = new Set(compiled.states.map((state) => state.id));
    let entryState = options?.entryState?.trim() || "";
    if (entryState) {
      const exact = compiled.states.find((state) => state.id === entryState);
      const match = exact ?? compiled.states.find((state) => state.id === slugState(entryState));
      if (!match) {
        throw new Error(`entryState "${entryState}" is not a state in the redefined automaton`);
      }
      entryState = match.id;
    } else if (stateIds.has(before.currentState)) {
      entryState = before.currentState;
    } else if (stateIds.has(compiled.initialState)) {
      entryState = compiled.initialState;
    } else {
      entryState = compiled.states[0]?.id ?? compiled.initialState;
    }
    const now = new Date().toISOString();
    this.db
      .query(
        `UPDATE debugger_automatons
         SET name = ?1, source_nl = ?2, initial_state = ?3, current_state = ?4, accept_states_json = ?5,
             states_json = ?6, transitions_json = ?7, mermaid = ?8, liveness_json = ?9, sm_metadata_json = ?10, updated_at = ?11
         WHERE automaton_id = ?12`,
      )
      .run(
        definition.name,
        compiled.sourceNaturalLanguage,
        compiled.initialState,
        entryState,
        JSON.stringify(compiled.acceptStates),
        JSON.stringify(compiled.states),
        JSON.stringify(compiled.transitions),
        compiled.mermaid,
        JSON.stringify(compiled.liveness),
        compiled.smMetadata ? JSON.stringify(compiled.smMetadata) : null,
        now,
        automatonId,
      );
    return {
      before,
      automaton: this.getAutomaton(automatonId)!,
      previousState: before.currentState,
      entryState,
      redefinedAt: now,
    };
  }

  loadAutomatonImage(
    imageAutomaton: CompiledAutomaton,
    imageFrames: AutomatonStepFrame[],
    opts?: { mode?: "new" | "in-place"; automatonId?: string; preserveFrozen?: boolean },
  ): {
    automaton: CompiledAutomaton;
    frames: AutomatonStepFrame[];
    mode: "new" | "in-place";
    previousAutomaton: CompiledAutomaton | null;
    framesRestored: number;
    imageAutomatonId: string;
  } {
    const requestedId = opts?.automatonId || imageAutomaton.automatonId;
    const existing = requestedId ? this.getAutomaton(requestedId) : null;
    const mode: "new" | "in-place" =
      opts?.mode === "new" ? "new" : opts?.mode === "in-place" ? "in-place" : existing ? "in-place" : "new";
    if (mode === "in-place" && !existing) {
      throw new Error(`Automaton ${requestedId} not found for in-place reload`);
    }
    const targetId = mode === "in-place" ? existing!.automatonId : `aut-${crypto.randomBytes(4).toString("hex")}`;
    const now = new Date().toISOString();
    const frozen = opts?.preserveFrozen ? Boolean(imageAutomaton.frozen) : false;
    const orderedFrames = [...imageFrames].sort((a, b) => a.stepIndex - b.stepIndex);
    this.db.transaction(() => {
      if (mode === "in-place") {
        this.db
          .query(
            `UPDATE debugger_automatons
             SET name = ?1, source_nl = ?2, initial_state = ?3, current_state = ?4, accept_states_json = ?5,
                 states_json = ?6, transitions_json = ?7, mermaid = ?8, liveness_json = ?9, step_count = ?10,
                 frozen = ?11, sm_metadata_json = ?12, updated_at = ?13
             WHERE automaton_id = ?14`,
          )
          .run(
            imageAutomaton.name,
            imageAutomaton.sourceNaturalLanguage,
            imageAutomaton.initialState,
            imageAutomaton.currentState,
            JSON.stringify(imageAutomaton.acceptStates),
            JSON.stringify(imageAutomaton.states),
            JSON.stringify(imageAutomaton.transitions),
            imageAutomaton.mermaid,
            JSON.stringify(imageAutomaton.liveness),
            imageAutomaton.stepCount,
            frozen ? 1 : 0,
            imageAutomaton.smMetadata ? JSON.stringify(imageAutomaton.smMetadata) : null,
            now,
            targetId,
          );
      } else {
        this.db
          .query(
            `INSERT INTO debugger_automatons
             (automaton_id, name, source_nl, initial_state, current_state, accept_states_json, states_json, transitions_json, mermaid, liveness_json, step_count, frozen, sm_metadata_json, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?14)`,
          )
          .run(
            targetId,
            imageAutomaton.name,
            imageAutomaton.sourceNaturalLanguage,
            imageAutomaton.initialState,
            imageAutomaton.currentState,
            JSON.stringify(imageAutomaton.acceptStates),
            JSON.stringify(imageAutomaton.states),
            JSON.stringify(imageAutomaton.transitions),
            imageAutomaton.mermaid,
            JSON.stringify(imageAutomaton.liveness),
            imageAutomaton.stepCount,
            frozen ? 1 : 0,
            imageAutomaton.smMetadata ? JSON.stringify(imageAutomaton.smMetadata) : null,
            now,
          );
      }
      this.db.query("DELETE FROM automaton_step_frames WHERE automaton_id = ?1").run(targetId);
      const insertFrame = this.db.query(
        `INSERT INTO automaton_step_frames
         (frame_id, automaton_id, step_index, from_state, to_state, event, guard_matched, breakpoint_hit, context_json, timestamp)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)`,
      );
      for (const frame of orderedFrames) {
        insertFrame.run(
          `frm-${crypto.randomBytes(4).toString("hex")}`,
          targetId,
          frame.stepIndex,
          frame.fromState,
          frame.toState,
          frame.event,
          frame.guardMatched,
          frame.breakpointHit ? 1 : 0,
          JSON.stringify(frame.contextJson ?? {}),
          frame.timestamp,
        );
      }
    })();
    return {
      automaton: this.getAutomaton(targetId)!,
      frames: this.listAllFrames(targetId),
      mode,
      previousAutomaton: existing,
      framesRestored: orderedFrames.length,
      imageAutomatonId: imageAutomaton.automatonId,
    };
  }

  listAutomatons(): CompiledAutomaton[] {
    const rows = this.db
      .query(
        "SELECT * FROM debugger_automatons ORDER BY CASE WHEN name LIKE 'harness-session:%' THEN 1 ELSE 0 END ASC, updated_at DESC, rowid DESC",
      )
      .all() as any[];
    return rows.map((r) => this.rowToAutomaton(r));
  }

  getAutomaton(id: string): CompiledAutomaton | null {
    const row = this.db.query("SELECT * FROM debugger_automatons WHERE automaton_id = ?1").get(id) as any;
    return row ? this.rowToAutomaton(row) : null;
  }

  getAutomatonByName(name: string): CompiledAutomaton | null {
    const row = this.db
      .query("SELECT * FROM debugger_automatons WHERE name = ?1 ORDER BY updated_at DESC LIMIT 1")
      .get(name) as any;
    return row ? this.rowToAutomaton(row) : null;
  }

  toggleTransitionBreakpoint(automatonId: string, transitionId: string): CompiledAutomaton | null {
    return this.db.transaction(() => {
      const aut = this.getAutomaton(automatonId);
      if (!aut) return null;
      const transitions = aut.transitions.map((t) =>
        t.id === transitionId ? { ...t, breakpoint: !t.breakpoint } : t,
      );
      const mermaid = buildMermaid(aut.initialState, aut.acceptStates, transitions);
      const now = new Date().toISOString();
      this.db
        .query("UPDATE debugger_automatons SET transitions_json = ?1, mermaid = ?2, updated_at = ?3 WHERE automaton_id = ?4")
        .run(JSON.stringify(transitions), mermaid, now, automatonId);
      return this.getAutomaton(automatonId);
    }).immediate();
  }

  setFrozen(automatonId: string, frozen: boolean): CompiledAutomaton | null {
    return this.db.transaction(() => {
      const aut = this.getAutomaton(automatonId);
      if (!aut) return null;
      this.db
        .query("UPDATE debugger_automatons SET frozen = ?1, updated_at = ?2 WHERE automaton_id = ?3")
        .run(frozen ? 1 : 0, new Date().toISOString(), automatonId);
      return this.getAutomaton(automatonId);
    }).immediate();
  }

  step(
    automatonId: string,
    input: { event?: string; targetState?: string; context?: Record<string, unknown>; background?: boolean },
  ): { automaton: CompiledAutomaton; frame: AutomatonStepFrame } {
    return this.db.transaction(() => {
      const aut = this.getAutomaton(automatonId);
      if (!aut) throw new Error(`Automaton ${automatonId} not found`);
      if (aut.frozen) throw new Error(`Automaton ${automatonId} is FROZEN — resume before stepping`);

      const outgoing = aut.transitions.filter((t) => t.from === aut.currentState);
      const rawEvent =
        input.event !== undefined && input.event !== null && String(input.event).trim() !== ""
          ? String(input.event).trim()
          : null;
      const wantEventLower = rawEvent ? rawEvent.toLowerCase() : null;
      const rawTarget =
        typeof input.targetState === "string" && input.targetState.trim() !== ""
          ? input.targetState.trim()
          : null;
      const slugTarget = rawTarget ? slugState(rawTarget) : null;
      const matchesTarget = (t: AutomatonTransitionEdge) =>
        rawTarget !== null && (t.to === rawTarget || t.to === slugTarget);
      const matchesEventExact = (t: AutomatonTransitionEdge) => rawEvent !== null && t.event === rawEvent;
      const matchesEventFold = (t: AutomatonTransitionEdge) =>
        wantEventLower !== null && t.event.toLowerCase() === wantEventLower;

      const chosen =
        (rawEvent && rawTarget
          ? outgoing.find((t) => matchesEventExact(t) && matchesTarget(t)) ??
            outgoing.find((t) => matchesEventFold(t) && matchesTarget(t))
          : undefined) ??
        (rawEvent ? outgoing.find(matchesEventExact) ?? outgoing.find(matchesEventFold) : undefined) ??
        (rawTarget ? outgoing.find(matchesTarget) : undefined) ??
        (!rawEvent && !rawTarget ? outgoing[0] : undefined);

      if (!chosen) {
        throw new Error(
          `No matching outgoing transition from state ${aut.currentState}` +
            (rawEvent || rawTarget ? ` (event=${rawEvent ?? "*"}, target=${rawTarget ?? "*"})` : ""),
        );
      }

      const nextStep = aut.stepCount + 1;
      const targetNode = aut.states.find((s) => s.id === chosen!.to);
      const breakpointHit = Boolean(chosen.breakpoint || (targetNode && targetNode.breakpointTools.length > 0));
      const now = new Date().toISOString();

      const frame: AutomatonStepFrame = {
        frameId: `frm-${crypto.randomBytes(4).toString("hex")}`,
        automatonId,
        stepIndex: nextStep,
        fromState: aut.currentState,
        toState: chosen.to,
        event: chosen.event,
        guardMatched: chosen.guard ?? null,
        breakpointHit,
        contextJson: input.context ?? {},
        timestamp: now,
      };

      // Writing a new step from a rewound position forks history at this point.
      this.db
        .query("DELETE FROM automaton_step_frames WHERE automaton_id = ?1 AND step_index >= ?2")
        .run(automatonId, nextStep);
      this.db
        .query(
          `INSERT INTO automaton_step_frames
           (frame_id, automaton_id, step_index, from_state, to_state, event, guard_matched, breakpoint_hit, context_json, timestamp)
           VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)`,
        )
        .run(
          frame.frameId,
          frame.automatonId,
          frame.stepIndex,
          frame.fromState,
          frame.toState,
          frame.event,
          frame.guardMatched,
          frame.breakpointHit ? 1 : 0,
          JSON.stringify(frame.contextJson),
          frame.timestamp,
        );
      if (input.background) {
        this.db
          .query("UPDATE debugger_automatons SET current_state = ?1, step_count = ?2 WHERE automaton_id = ?3")
          .run(chosen!.to, nextStep, automatonId);
      } else {
        this.db
          .query("UPDATE debugger_automatons SET current_state = ?1, step_count = ?2, updated_at = ?3 WHERE automaton_id = ?4")
          .run(chosen!.to, nextStep, now, automatonId);
      }

      return { automaton: this.getAutomaton(automatonId)!, frame };
    }).immediate();
  }

  timeTravel(automatonId: string, stepIndex: number): CompiledAutomaton {
    if (!Number.isInteger(stepIndex) || stepIndex < 0) {
      throw new Error(`Invalid stepIndex "${String(stepIndex)}" (expected non-negative integer)`);
    }
    return this.db.transaction(() => {
      const aut = this.getAutomaton(automatonId);
      if (!aut) throw new Error(`Automaton ${automatonId} not found`);
      const now = new Date().toISOString();
      if (stepIndex === 0) {
        // Rewind without truncating history and without clearing the freeze flag.
        this.db
          .query("UPDATE debugger_automatons SET current_state = ?1, step_count = 0, updated_at = ?2 WHERE automaton_id = ?3")
          .run(aut.initialState, now, automatonId);
        return this.getAutomaton(automatonId)!;
      }

      const frame = this.db
        .query("SELECT * FROM automaton_step_frames WHERE automaton_id = ?1 AND step_index = ?2 LIMIT 1")
        .get(automatonId, stepIndex) as any;
      if (!frame) throw new Error(`Step index ${stepIndex} not found for ${automatonId}`);

      // Keep future frames so rewinding is reversible; stepping forward overwrites from the new branch point.
      this.db
        .query("UPDATE debugger_automatons SET current_state = ?1, step_count = ?2, updated_at = ?3 WHERE automaton_id = ?4")
        .run(frame.to_state, stepIndex, now, automatonId);
      return this.getAutomaton(automatonId)!;
    }).immediate();
  }

  listFrames(automatonId: string, limit = 50): AutomatonStepFrame[] {
    const safeLimit = Number.isFinite(limit) && limit >= 1 ? Math.min(5000, Math.floor(limit)) : 50;
    const rows = this.db
      .query("SELECT * FROM automaton_step_frames WHERE automaton_id = ?1 ORDER BY step_index DESC LIMIT ?2")
      .all(automatonId, safeLimit) as any[];
    return rows.map((r) => ({
      frameId: r.frame_id,
      automatonId: r.automaton_id,
      stepIndex: r.step_index,
      fromState: r.from_state,
      toState: r.to_state,
      event: r.event,
      guardMatched: r.guard_matched,
      breakpointHit: Boolean(r.breakpoint_hit),
      contextJson: JSON.parse(r.context_json),
      timestamp: r.timestamp,
    }));
  }

  listAllFrames(automatonId: string): AutomatonStepFrame[] {
    const rows = this.db
      .query("SELECT * FROM automaton_step_frames WHERE automaton_id = ?1 ORDER BY step_index ASC")
      .all(automatonId) as any[];
    return rows.map((r) => ({
      frameId: r.frame_id,
      automatonId: r.automaton_id,
      stepIndex: r.step_index,
      fromState: r.from_state,
      toState: r.to_state,
      event: r.event,
      guardMatched: r.guard_matched,
      breakpointHit: Boolean(r.breakpoint_hit),
      contextJson: JSON.parse(r.context_json),
      timestamp: r.timestamp,
    }));
  }

  close() {
    if (this.ownsDb) this.db.close(false);
  }
}
