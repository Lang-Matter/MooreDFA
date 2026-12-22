/**
 * Canonical core objects for Moore Automata.
 *
 * Naming priority (per the Moore Automata roadmap):
 *   1. The object's name and function in computational theory.
 *   2. The closest representation used by an "Oh My X" product
 *      (Oh My Open Claude / Oh My Open Agent / Oh My Open Claude Desktop).
 *   3. The most-used term across tools.
 *
 * `name` is always the computational-theory term. `aliases` carries the
 * Oh My X and common-tool terms. `harnessTerms` maps the terms each harness
 * family actually exposes for the same object.
 */

export type ModelId =
  | "dfa"
  | "nfa"
  | "moore"
  | "mealy"
  | "statechart"
  | "turing"
  | "pda"
  | "grammar"
  | "natural-language";

export type HarnessFamilyId =
  | "claude"
  | "omc"
  | "oma"
  | "omx"
  | "omc-desktop"
  | "opencode"
  | "codex"
  | "antigravity";

export type CoreObjectCategory =
  | "machine"
  | "state"
  | "alphabet"
  | "transition"
  | "output"
  | "control"
  | "agentic"
  | "input-output";

export interface CoreObjectDefinition {
  /** Stable kebab-case identifier. */
  id: string;
  /** Computational-theory name; always shown first. */
  name: string;
  category: CoreObjectCategory;
  models: ModelId[];
  /** Alternate terms, Oh My X terms before general tool terms. */
  aliases: string[];
  /** Concrete terms each harness family uses for this object. */
  harnessTerms?: Partial<Record<HarnessFamilyId, string[]>>;
  description: string;
  /** When this object is a finite enumerated choice, its allowed values. */
  values?: string[];
  /** True when the generic authoring option follows an Oh My X representation. */
  genericOption?: boolean;
}

export interface ComputationalModelDefinition {
  id: ModelId;
  /** Computational-theory name. */
  name: string;
  /** Short theory abbreviation. */
  abbreviation: string;
  description: string;
  /** Core object ids that make up this model (theory order). */
  coreObjects: string[];
}

export const HARNESS_FAMILY_LABELS: Record<HarnessFamilyId, string> = {
  claude: "Claude Code",
  omc: "Oh My Open Claude",
  oma: "Oh My Open Agent",
  omx: "Oh My Codex",
  "omc-desktop": "Oh My Open Claude Desktop",
  opencode: "OpenCode",
  codex: "Codex",
  antigravity: "Antigravity",
};

export type HarnessKind = "Google" | "Anthropic" | "Codex" | "OpenCode" | "Moore";
export type HarnessBadgeLetter = "G" | "A" | "C" | "O" | "M";

export interface HarnessKindDescriptor {
  kind: HarnessKind;
  badgeLetter: HarnessBadgeLetter;
  defaultIconStyle: "paper-pencil";
  shortLabel: string;
  families: HarnessFamilyId[];
}

export const HARNESS_KIND_DESCRIPTORS: readonly HarnessKindDescriptor[] = Object.freeze(
  (
    [
      {
        kind: "Google",
        badgeLetter: "G",
        defaultIconStyle: "paper-pencil",
        shortLabel: "Google",
        families: ["antigravity"],
      },
      {
        kind: "Anthropic",
        badgeLetter: "A",
        defaultIconStyle: "paper-pencil",
        shortLabel: "Anthropic",
        families: ["claude", "omc", "omc-desktop"],
      },
      {
        kind: "Codex",
        badgeLetter: "C",
        defaultIconStyle: "paper-pencil",
        shortLabel: "Codex",
        families: ["codex", "omx"],
      },
      {
        kind: "OpenCode",
        badgeLetter: "O",
        defaultIconStyle: "paper-pencil",
        shortLabel: "OpenCode",
        families: ["opencode", "oma"],
      },
      {
        kind: "Moore",
        badgeLetter: "M",
        defaultIconStyle: "paper-pencil",
        shortLabel: "Moore",
        families: [],
      },
    ] satisfies HarnessKindDescriptor[]
  ).map((descriptor) => Object.freeze(descriptor)),
);

/** Catalog alias used by `/api/panel-config` and authoring consumers. */
export const HARNESS_KINDS = HARNESS_KIND_DESCRIPTORS;
export const HARNESS_KIND_CATALOG = HARNESS_KIND_DESCRIPTORS;

export const PLUGINS_ICON_CONTRACT = Object.freeze({
  aesthetic: "autism-puzzle-piece" as const,
  strokeStyle: "paper-pencil" as const,
  viewBox: "0 0 24 24",
});

export const LABEL_COMPACTNESS_BUDGETS = Object.freeze({
  maxLen: 14,
  shortLabelMaxLen: 14,
  defaultMaxLen: 14,
  c4ShortLabelMaxLen: 14,
  stateShortLabelMaxLen: 12,
  badgeCodeMaxLen: 4,
  badgeLetterMaxLen: 1,
  canvasPillMaxLen: 14,
  transitionPillMaxLen: 20,
});

export const LABEL_COMPACTNESS = LABEL_COMPACTNESS_BUDGETS;

/**
 * Collapse a human label to a canvas-safe pill length without losing a meaningful
 * trailing segment after a colon (`harness-session:opencode:abc` -> `abc`).
 */
export function compactShortLabel(raw: string, maxLen: number = LABEL_COMPACTNESS_BUDGETS.shortLabelMaxLen): string {
  const cleaned = String(raw ?? "").trim();
  if (!cleaned) return "";
  const limit = Math.max(1, Math.floor(Number.isFinite(maxLen) ? maxLen : LABEL_COMPACTNESS_BUDGETS.shortLabelMaxLen));
  if (cleaned.length <= limit) return cleaned;
  const tail = cleaned.includes(":") ? cleaned.slice(cleaned.lastIndexOf(":") + 1) : cleaned;
  const candidate = tail.length > 0 && tail.length <= limit ? tail : cleaned;
  if (candidate.length <= limit) return candidate;
  if (limit <= 1) return "…";
  return `${candidate.slice(0, limit - 1)}…`;
}

export function isHarnessKind(value: unknown): value is HarnessKind {
  return typeof value === "string" && HARNESS_KIND_DESCRIPTORS.some((descriptor) => descriptor.kind === value);
}

export function harnessKindDescriptor(kind: HarnessKind): HarnessKindDescriptor | null {
  return HARNESS_KIND_DESCRIPTORS.find((descriptor) => descriptor.kind === kind) ?? null;
}

export function harnessKindForFamily(family: HarnessFamilyId | string | null | undefined): HarnessKind | null {
  if (!family) return null;
  const descriptor = HARNESS_KIND_DESCRIPTORS.find((entry) => entry.families.includes(family as HarnessFamilyId));
  return descriptor ? descriptor.kind : null;
}

export const COMPUTATIONAL_MODELS: ComputationalModelDefinition[] = [
  {
    id: "dfa",
    name: "Deterministic Finite Automaton (DFA)",
    abbreviation: "DFA",
    description:
      "Five-tuple (Q, Σ, δ, q0, F) with a total next-state function; accepts or rejects a finite input word.",
    coreObjects: [
      "machine",
      "state",
      "alphabet",
      "input-symbol",
      "transition-function",
      "initial-state",
      "accepting-state",
      "reject-state",
      "word",
      "language",
      "run",
      "subset-construction",
    ],
  },
  {
    id: "nfa",
    name: "Nondeterministic Finite Automaton (NFA)",
    abbreviation: "NFA",
    description:
      "Five-tuple (Q, Σ, δ, q0, F) whose transition relation may branch and take ε-transitions; equivalent in power to a DFA via subset construction.",
    coreObjects: [
      "machine",
      "state",
      "alphabet",
      "input-symbol",
      "transition-function",
      "epsilon-transition",
      "epsilon-closure",
      "subset-construction",
      "initial-state",
      "accepting-state",
      "reject-state",
      "word",
      "language",
      "run",
    ],
  },
  {
    id: "moore",
    name: "Moore Machine",
    abbreviation: "Moore",
    description:
      "Moore transducer (Q, Σ, Γ, δ, λ, q0) whose output λ(q) ∈ Γ depends only on the present state; the model of this project. Runtime authoring extends it to M_ext = (Q, Σ, Γ, δ, λ, q0, F, B) with optional accepting states F, guards, and breakpoint tools B.",
    coreObjects: [
      "machine",
      "state",
      "alphabet",
      "input-symbol",
      "output-alphabet",
      "transition-function",
      "state-output",
      "initial-state",
      "accepting-state",
      "reject-state",
      "word",
      "run",
      "configuration",
    ],
  },
  {
    id: "mealy",
    name: "Mealy Machine",
    abbreviation: "Mealy",
    description:
      "Mealy transducer (Q, Σ, Γ, δ, λ, q0) whose output λ(q, σ) ∈ Γ depends on the present state and the input symbol.",
    coreObjects: [
      "machine",
      "state",
      "alphabet",
      "input-symbol",
      "output-alphabet",
      "transition-function",
      "transition-output",
      "initial-state",
      "run",
    ],
  },
  {
    id: "statechart",
    name: "Statechart (Harel / UML / SCXML)",
    abbreviation: "Statechart",
    description:
      "Hierarchical, possibly orthogonal state machine with entry/exit actions, guards, history and pseudo-states; SCXML is the W3C interchange form.",
    coreObjects: [
      "machine",
      "state",
      "composite-state",
      "statechart-region",
      "initial-pseudo-state",
      "final-state",
      "history-state",
      "choice-junction",
      "fork-join",
      "transition",
      "event",
      "guard",
      "action",
      "entry-action",
      "exit-action",
      "state-output",
      "configuration",
      "run",
    ],
  },
  {
    id: "turing",
    name: "Turing Machine",
    abbreviation: "TM",
    description:
      "Seven-tuple (Q, Γ, b, Σ, δ, q0, F) with a two-way infinite tape, read/write head and halting states.",
    coreObjects: [
      "machine",
      "state",
      "tape",
      "tape-cell",
      "tape-alphabet",
      "blank-symbol",
      "alphabet",
      "input-symbol",
      "read-write-head",
      "head-direction",
      "transition-function",
      "initial-state",
      "halting-state",
      "configuration",
      "configuration-rule",
      "run",
    ],
  },
  {
    id: "pda",
    name: "Pushdown Automaton (PDA)",
    abbreviation: "PDA",
    description:
      "Seven-tuple (Q, Σ, Γ, δ, q0, Z0, F) extending an NFA with an unbounded LIFO stack.",
    coreObjects: [
      "machine",
      "state",
      "stack",
      "stack-alphabet",
      "stack-operation",
      "alphabet",
      "input-symbol",
      "epsilon-transition",
      "transition-function",
      "initial-state",
      "accepting-state",
      "configuration",
      "configuration-rule",
      "run",
    ],
  },
  {
    id: "grammar",
    name: "Formal Grammar (Chomsky hierarchy)",
    abbreviation: "Grammar",
    description:
      "Four-tuple (V, Σ, R, S) of nonterminals, terminals, production rules and a start symbol; regular grammars correspond to finite automata.",
    coreObjects: [
      "grammar",
      "nonterminal",
      "terminal",
      "production-rule",
      "start-symbol",
      "derivation",
      "parse-tree",
      "regular-grammar",
      "chomsky-type",
      "language",
    ],
  },
  {
    id: "natural-language",
    name: "Natural Language Grammar",
    abbreviation: "NL Grammar",
    description:
      "Grammar of a natural language: lexicon, parts of speech, phrases, clauses and sentences, parsed into parse trees.",
    coreObjects: [
      "grammar",
      "lexicon",
      "terminal",
      "part-of-speech",
      "phrase",
      "clause",
      "sentence",
      "production-rule",
      "parse-tree",
      "word",
    ],
  },
];

export const CORE_OBJECTS: CoreObjectDefinition[] = [
  {
    id: "machine",
    name: "State Machine (Automaton)",
    category: "machine",
    models: ["dfa", "nfa", "moore", "mealy", "statechart", "turing", "pda"],
    aliases: ["automaton", "finite state machine", "FSM", "workflow", "mode"],
    harnessTerms: {
      omc: ["autopilot workflow", "ralph loop", "mode"],
      oma: ["workflow", "skill workflow"],
      "omc-desktop": ["panel workflow"],
      opencode: ["session workflow", "agent loop"],
      codex: ["agent loop", "turn loop"],
      antigravity: ["orchestrator workflow"],
    },
    description: "A mathematical model of computation or workflow: states plus rules that move between them.",
    genericOption: true,
  },
  {
    id: "state",
    name: "State",
    category: "state",
    models: ["dfa", "nfa", "moore", "mealy", "statechart", "turing", "pda"],
    aliases: ["phase", "mode", "stage", "workflow phase", "node"],
    harnessTerms: {
      omc: ["phase", "workflow phase", "autopilot phase"],
      oma: ["phase", "workflow.phase"],
      "omc-desktop": ["phase label"],
      opencode: ["session state", "agent mode"],
      codex: ["turn state", "mode"],
      antigravity: ["workflow state"],
    },
    description: "A element of Q: a condition of the machine at an instant of its run.",
  },
  {
    id: "initial-state",
    name: "Initial State",
    category: "state",
    models: ["dfa", "nfa", "moore", "mealy", "turing", "pda"],
    aliases: ["start state", "q0", "entry state", "initial"],
    harnessTerms: {
      omc: ["autopilot phase expansion (entry)"],
      oma: ["workflow.phase start"],
      opencode: ["session start"],
    },
    description: "The state q0 in which a run begins.",
    genericOption: true,
  },
  {
    id: "accepting-state",
    name: "Accepting State",
    category: "state",
    models: ["dfa", "nfa", "moore", "pda"],
    aliases: ["accept state", "final state", "terminal accepting state", "F"],
    harnessTerms: {
      omc: ["complete", "validation APPROVED"],
      oma: ["gate.passed", "success"],
      opencode: ["completed session"],
      codex: ["completed turn"],
    },
    description: "A state in F: reaching it accepts the input word.",
  },
  {
    id: "reject-state",
    name: "Rejecting State",
    category: "state",
    models: ["dfa", "nfa", "moore"],
    aliases: ["reject state", "sink state", "dead state", "failed"],
    harnessTerms: {
      omc: ["failed", "validation REJECTED"],
      oma: ["gate.failed", "blocker.raised"],
      codex: ["failed turn"],
    },
    description: "A non-accepting state from which the machine cannot reach an accepting state (sink), or any state that rejects.",
  },
  {
    id: "halting-state",
    name: "Halting State",
    category: "state",
    models: ["turing"],
    aliases: ["accept/reject halt", "halt state", "HALT"],
    description: "A Turing machine state in which the machine stops; may be accepting or rejecting.",
  },
  {
    id: "configuration",
    name: "Configuration",
    category: "state",
    models: ["moore", "statechart", "turing", "pda"],
    aliases: ["instantaneous description", "snapshot", "checkpoint", "state snapshot"],
    harnessTerms: {
      omc: ["state file", "omc state json"],
      oma: ["session state snapshot", "state index"],
      "omc-desktop": ["thread state"],
      opencode: ["session snapshot"],
      codex: ["rollout state"],
    },
    description: "The complete instantaneous state of a machine: current state plus tape, stack or stored context.",
    genericOption: true,
  },
  {
    id: "alphabet",
    name: "Alphabet (Σ)",
    category: "alphabet",
    models: ["dfa", "nfa", "moore", "mealy", "turing", "pda"],
    aliases: ["input alphabet", "event set", "event alphabet"],
    harnessTerms: {
      omc: ["hook events", "workflow events"],
      oma: ["semantic event kinds"],
      opencode: ["session events", "hook events"],
      codex: ["events", "notifications"],
    },
    description: "The finite set Σ of input symbols the machine reads.",
  },
  {
    id: "output-alphabet",
    name: "Output Alphabet (Γ)",
    category: "alphabet",
    models: ["moore", "mealy"],
    aliases: ["output set", "output symbols", "codomain"],
    description: "The finite set Γ of outputs emitted by a Moore or Mealy transducer: λ : Q -> Γ (Moore) or λ : Q × Σ -> Γ (Mealy).",
  },
  {
    id: "input-symbol",
    name: "Input Symbol",
    category: "alphabet",
    models: ["dfa", "nfa", "moore", "mealy", "turing", "pda"],
    aliases: ["event symbol", "input event", "event", "trigger", "signal"],
    harnessTerms: {
      omc: ["event", "transition event", "hook event"],
      oma: ["event kind", "gate.passed", "workflow.phase"],
      opencode: ["event", "session.idle", "tool.execute.before"],
      codex: ["event", "notification"],
      antigravity: ["event", "hook event"],
    },
    description: "A member σ of Σ: one discrete input the machine consumes on a transition.",
    genericOption: true,
  },
  {
    id: "event",
    name: "Event",
    category: "alphabet",
    models: ["statechart"],
    aliases: ["trigger", "signal", "notification"],
    harnessTerms: {
      omc: ["hook event"],
      oma: ["semantic event kind"],
      opencode: ["event"],
      codex: ["notification"],
      antigravity: ["event"],
    },
    description: "A named occurrence dispatched to a statechart; consumed by matching transitions.",
  },
  {
    id: "word",
    name: "Word (Input String)",
    category: "alphabet",
    models: ["dfa", "nfa", "moore", "natural-language"],
    aliases: ["input string", "input word", "token sequence", "sentence"],
    harnessTerms: {
      omc: ["prompt", "command line"],
      oma: ["prompt"],
      opencode: ["prompt text"],
      codex: ["user input"],
    },
    description: "A finite sequence of input symbols; a sentence is a word of a natural-language grammar.",
  },
  {
    id: "tape-alphabet",
    name: "Tape Alphabet (Γ)",
    category: "alphabet",
    models: ["turing"],
    aliases: ["tape symbols", "work alphabet"],
    description: "The finite set Γ of symbols writable on the tape; Σ ⊆ Γ.",
  },
  {
    id: "blank-symbol",
    name: "Blank Symbol (⊔)",
    category: "alphabet",
    models: ["turing"],
    aliases: ["blank", "b", "⊔"],
    description: "The tape symbol marking unread cells; belongs to Γ \\ Σ.",
  },
  {
    id: "stack-alphabet",
    name: "Stack Alphabet (Γ)",
    category: "alphabet",
    models: ["pda"],
    aliases: ["stack symbols", "stack vocabulary"],
    description: "The finite set Γ of symbols the pushdown stack may hold.",
  },
  {
    id: "transition",
    name: "Transition",
    category: "transition",
    models: ["statechart"],
    aliases: ["edge", "arrow", "handoff", "step"],
    harnessTerms: {
      omc: ["phase transition", "handoff"],
      oma: ["workflow transition", "handoff"],
      opencode: ["mode transition"],
      codex: ["state transition"],
    },
    description: "A directed edge from a source state to a target state labelled by event, guard and action.",
    genericOption: true,
  },
  {
    id: "transition-function",
    name: "Transition Function (δ)",
    category: "transition",
    models: ["dfa", "nfa", "moore", "mealy", "turing", "pda"],
    aliases: ["next-state function", "transition relation", "δ", "state transition table"],
    harnessTerms: {
      omc: ["transition rules", "phase transitions"],
      oma: ["workflow-transition policy"],
    },
    description: "The mapping δ that gives the next state (or relation of next states) for a state and input symbol.",
  },
  {
    id: "epsilon-transition",
    name: "ε-Transition",
    category: "transition",
    models: ["nfa", "pda"],
    aliases: ["epsilon transition", "silent transition", "no-input transition"],
    description: "A transition taken without consuming an input symbol.",
  },
  {
    id: "guard",
    name: "Guard",
    category: "transition",
    models: ["statechart"],
    aliases: ["condition", "predicate", "transition condition", "cond"],
    harnessTerms: {
      omc: ["condition", "gating rule"],
      oma: ["condition", "gate condition"],
      opencode: ["permission condition"],
      codex: ["approval condition"],
    },
    description: "A predicate on a transition that must hold for the transition to fire; SCXML `cond`.",
    genericOption: true,
  },
  {
    id: "action",
    name: "Action",
    category: "transition",
    models: ["statechart"],
    aliases: ["effect", "transition action", "operation"],
    values: ["allow", "pause", "deny", "mutate", "block", "warn"],
    harnessTerms: {
      omc: ["enforcement action", "pause tool"],
      oma: ["enforcement", "gate action"],
      opencode: ["permission action"],
      codex: ["approval action"],
    },
    description: "A side effect executed with a transition or state entry/exit.",
    genericOption: true,
  },
  {
    id: "entry-action",
    name: "Entry Action",
    category: "transition",
    models: ["statechart"],
    aliases: ["onentry", "on entry", "enter hook"],
    harnessTerms: {
      omc: ["when entering <state>, pause <tool>"],
      opencode: ["tool.execute.before"],
    },
    description: "An action run when a state is entered; SCXML `<onentry>`.",
  },
  {
    id: "exit-action",
    name: "Exit Action",
    category: "transition",
    models: ["statechart"],
    aliases: ["onexit", "on exit", "leave hook"],
    harnessTerms: {
      opencode: ["tool.execute.after"],
    },
    description: "An action run when a state is exited; SCXML `<onexit>`.",
  },
  {
    id: "subset-construction",
    name: "Subset Construction",
    category: "control",
    models: ["nfa", "dfa"],
    aliases: ["determinization", "powerset construction"],
    description: "The algorithm that turns an NFA into an equivalent DFA whose states are sets of NFA states.",
  },
  {
    id: "epsilon-closure",
    name: "ε-Closure",
    category: "control",
    models: ["nfa"],
    aliases: ["epsilon closure", "ε-closure"],
    description: "All states reachable from a state by ε-transitions alone.",
  },
  {
    id: "state-output",
    name: "State Output (λ)",
    category: "output",
    models: ["moore", "statechart"],
    aliases: ["moore output", "output label", "verdict", "lifecycle outcome", "status"],
    harnessTerms: {
      omc: ["verdict", "QAStatus", "ValidationVerdict"],
      oma: ["verdict", "gate outcome", "lifecycle outcome"],
      "omc-desktop": ["status pill"],
      opencode: ["session status"],
      codex: ["turn status"],
      antigravity: ["status"],
    },
    description: "The output λ(q) emitted by a Moore machine while in state q.",
    genericOption: true,
  },
  {
    id: "transition-output",
    name: "Transition Output",
    category: "output",
    models: ["mealy"],
    aliases: ["mealy output", "output on transition"],
    description: "The output λ(q, σ) emitted by a Mealy machine while taking a transition.",
  },
  {
    id: "run",
    name: "Run (Computation)",
    category: "output",
    models: ["dfa", "nfa", "moore", "mealy", "statechart", "turing", "pda"],
    aliases: ["execution trace", "trace", "path", "execution", "turn"],
    harnessTerms: {
      omc: ["execution run", "ralph iteration"],
      oma: ["session run", "trace"],
      opencode: ["message run"],
      codex: ["turn", "rollout"],
      antigravity: ["conversation run"],
    },
    description: "A sequence of configurations from the initial state under a word; the execution trace.",
    genericOption: true,
  },
  {
    id: "language",
    name: "Language (Accepted Set)",
    category: "output",
    models: ["dfa", "nfa", "grammar"],
    aliases: ["accepted language", "behavior", "L(M)"],
    description: "The set of words a machine accepts or a grammar generates.",
  },
  {
    id: "configuration-rule",
    name: "Step Relation",
    category: "control",
    models: ["turing", "pda"],
    aliases: ["step relation", "derivation step", "⊢"],
    description: "The one-step relation between configurations induced by δ.",
  },
  {
    id: "tape",
    name: "Tape",
    category: "control",
    models: ["turing"],
    aliases: ["memory tape", "storage tape"],
    description: "The unbounded sequence of cells the Turing machine reads and writes.",
  },
  {
    id: "tape-cell",
    name: "Tape Cell",
    category: "control",
    models: ["turing"],
    aliases: ["cell", "memory cell"],
    description: "One position on the tape holding a symbol from Γ.",
  },
  {
    id: "read-write-head",
    name: "Read/Write Head",
    category: "control",
    models: ["turing"],
    aliases: ["head", "tape head", "cursor"],
    description: "The marker of the cell currently read and written by the machine.",
  },
  {
    id: "head-direction",
    name: "Head Direction",
    category: "control",
    models: ["turing"],
    aliases: ["move direction", "L/R/S", "left/right/stay"],
    values: ["L", "R", "S"],
    description: "The motion of the head after a transition: left, right or stay.",
  },
  {
    id: "stack",
    name: "Stack",
    category: "control",
    models: ["pda"],
    aliases: ["call stack", "pushdown stack", "memory stack"],
    harnessTerms: {
      omc: ["task stack"],
      oma: ["workflow stack"],
      "omc-desktop": ["panel stack"],
    },
    description: "The unbounded LIFO storage of a pushdown automaton.",
  },
  {
    id: "stack-operation",
    name: "Stack Operation",
    category: "control",
    models: ["pda"],
    aliases: ["push/pop/noop", "stack action"],
    values: ["push", "pop", "noop"],
    description: "The stack update performed by a PDA transition.",
  },
  {
    id: "grammar",
    name: "Grammar",
    category: "machine",
    models: ["grammar", "natural-language"],
    aliases: ["formal grammar", "production system"],
    harnessTerms: {
      omc: ["skill grammar", "prompt grammar"],
      oma: ["skill grammar"],
    },
    description: "A finite specification of a language by rules.",
  },
  {
    id: "nonterminal",
    name: "Nonterminal",
    category: "control",
    models: ["grammar"],
    aliases: ["syntactic variable", "rule symbol"],
    description: "A symbol that stands for a sequence of terminals and is rewritten by productions.",
  },
  {
    id: "terminal",
    name: "Terminal",
    category: "control",
    models: ["grammar", "natural-language"],
    aliases: ["terminal symbol", "token", "lexeme"],
    harnessTerms: {
      opencode: ["token"],
      codex: ["token"],
    },
    description: "A symbol that appears in the generated strings of a grammar and is not rewritten.",
  },
  {
    id: "production-rule",
    name: "Production Rule",
    category: "control",
    models: ["grammar", "natural-language"],
    aliases: ["grammar rule", "rewrite rule", "production"],
    harnessTerms: {
      omc: ["README rule", "skill instruction"],
      oma: ["skill rule"],
    },
    description: "A rule α → β replacing a nonterminal (or string) by another string.",
  },
  {
    id: "start-symbol",
    name: "Start Symbol",
    category: "control",
    models: ["grammar"],
    aliases: ["grammar start", "S"],
    description: "The distinguished nonterminal from which derivations begin.",
  },
  {
    id: "derivation",
    name: "Derivation",
    category: "control",
    models: ["grammar"],
    aliases: ["parse derivation", "leftmost derivation"],
    description: "A sequence of rewrites from the start symbol to a terminal string.",
  },
  {
    id: "parse-tree",
    name: "Parse Tree",
    category: "control",
    models: ["grammar", "natural-language"],
    aliases: ["syntax tree", "concrete syntax tree"],
    description: "A tree recording the productions used to derive a string.",
  },
  {
    id: "regular-grammar",
    name: "Regular Grammar",
    category: "control",
    models: ["grammar"],
    aliases: ["right-linear grammar", "left-linear grammar"],
    description: "A grammar whose productions are right-linear or left-linear; equivalent to a finite automaton.",
  },
  {
    id: "chomsky-type",
    name: "Chomsky Hierarchy Type",
    category: "control",
    models: ["grammar"],
    aliases: ["grammar type", "type-0/1/2/3"],
    values: ["type-0", "type-1", "type-2", "type-3"],
    description: "The unrestricted, context-sensitive, context-free or regular class of a grammar.",
  },
  {
    id: "lexicon",
    name: "Lexicon",
    category: "control",
    models: ["natural-language"],
    aliases: ["dictionary", "vocabulary"],
    description: "The set of words with their parts of speech in a natural-language grammar.",
  },
  {
    id: "part-of-speech",
    name: "Part of Speech",
    category: "control",
    models: ["natural-language"],
    aliases: ["POS", "word class", "noun/verb/adjective"],
    description: "The syntactic category of a word in a natural-language grammar.",
  },
  {
    id: "phrase",
    name: "Phrase",
    category: "control",
    models: ["natural-language"],
    aliases: ["noun phrase", "verb phrase", "NP/VP"],
    description: "A constituent built around a head word by natural-language grammar rules.",
  },
  {
    id: "clause",
    name: "Clause",
    category: "control",
    models: ["natural-language"],
    aliases: ["subordinate clause", "main clause"],
    description: "A clause: a phrase group containing a predicate.",
  },
  {
    id: "sentence",
    name: "Sentence",
    category: "control",
    models: ["natural-language"],
    aliases: ["utterance", "begin/end marked unit"],
    description: "A complete natural-language unit derived from the start symbol.",
  },
  {
    id: "composite-state",
    name: "Composite State",
    category: "state",
    models: ["statechart"],
    aliases: ["superstate", "nested state", "parent state"],
    harnessTerms: {
      omc: ["grouped phase", "phase chart"],
      oma: ["workflow group"],
    },
    description: "A state containing child states or regions.",
  },
  {
    id: "statechart-region",
    name: "Region (Orthogonal Region)",
    category: "state",
    models: ["statechart"],
    aliases: ["parallel region", "orthogonal region", "parallel state"],
    harnessTerms: {
      omc: ["chart region", "parallel group"],
    },
    description: "A parallel region of a statechart that runs concurrently with its siblings.",
  },
  {
    id: "initial-pseudo-state",
    name: "Initial Pseudo-State",
    category: "state",
    models: ["statechart"],
    aliases: ["initial pseudo-state", "initial circle"],
    description: "A pseudo-state marking the default entry into a composite state or region.",
  },
  {
    id: "final-state",
    name: "Final State",
    category: "state",
    models: ["statechart"],
    aliases: ["final state", "bullseye state"],
    description: "A statechart state marking completion of its enclosing region.",
  },
  {
    id: "history-state",
    name: "History State",
    category: "state",
    models: ["statechart"],
    aliases: ["shallow history", "deep history"],
    description: "A pseudo-state that remembers the last active state of a composite state.",
  },
  {
    id: "choice-junction",
    name: "Choice / Junction",
    category: "state",
    models: ["statechart"],
    aliases: ["choice", "junction", "conditional pseudo-state"],
    description: "A pseudo-state that selects an outgoing transition by guard.",
  },
  {
    id: "fork-join",
    name: "Fork / Join",
    category: "state",
    models: ["statechart"],
    aliases: ["fork", "join", "synchronization pseudo-state"],
    description: "Pseudo-states that split into or synchronize parallel regions.",
  },
  {
    id: "session",
    name: "Session",
    category: "agentic",
    models: [],
    aliases: ["agent session", "conversation session", "workflow session", "thread"],
    harnessTerms: {
      claude: ["session_id", "--resume"],
      omc: ["session id", "session-scoped state"],
      oma: ["session.created", "session.ended", "session storage"],
      "omc-desktop": ["thread"],
      opencode: ["session", "parentID/session"],
      codex: ["thread", "rollout session"],
      antigravity: ["conversation", "cascade"],
    },
    description: "A bounded conversation or execution context against which harness state is scoped.",
    genericOption: true,
  },
  {
    id: "agent",
    name: "Agent",
    category: "agentic",
    models: [],
    aliases: ["agentic worker", "assistant", "main agent"],
    harnessTerms: {
      claude: ["main agent", "agent"],
      omc: ["agent"],
      oma: ["agent"],
      "omc-desktop": ["orchestrator agent"],
      opencode: ["agent (build/plan/custom)"],
      codex: ["agent"],
      antigravity: ["agent"],
    },
    description: "An autonomous actor that reads input, invokes tools and produces output.",
    genericOption: true,
  },
  {
    id: "subagent",
    name: "Subagent",
    category: "agentic",
    models: [],
    aliases: ["child agent", "worker agent", "delegate"],
    harnessTerms: {
      claude: ["subagent", "Task tool"],
      omc: ["subagent", "executor/architect/analyst/qa/validator"],
      oma: ["subagent"],
      "omc-desktop": ["child thread"],
      opencode: ["subagent (task tool)"],
      codex: ["subagent"],
      antigravity: ["subagent"],
    },
    description: "An agent spawned by another agent to handle a delegated task.",
    genericOption: true,
  },
  {
    id: "parent-child-relation",
    name: "Parent / Child Relation",
    category: "agentic",
    models: [],
    aliases: ["parent", "child", "hierarchy", "spawned-by"],
    harnessTerms: {
      claude: ["parent session / subagent"],
      omc: ["parent agent / child agent"],
      oma: ["parent / child"],
      "omc-desktop": ["parent thread / child thread"],
      opencode: ["parentID"],
      codex: ["parent thread"],
      antigravity: ["parent orchestrator / child"],
    },
    description: "The directed hierarchy between a spawning agent or session and its spawned agent or session.",
  },
  {
    id: "sibling-relation",
    name: "Sibling Relation",
    category: "agentic",
    models: [],
    aliases: ["sibling", "peer", "sibling agent"],
    harnessTerms: {
      omc: ["team teammate", "sibling agent"],
      oma: ["sibling"],
      opencode: ["sibling session"],
      antigravity: ["peer agent"],
    },
    description: "The relation between agents or sessions that share the same parent.",
  },
  {
    id: "role",
    name: "Role",
    category: "agentic",
    models: [],
    aliases: ["agent role", "agent type", "phase role"],
    values: [
      "orchestrator",
      "root",
      "planner",
      "executor",
      "worker",
      "researcher",
      "reviewer",
      "verifier",
      "validator",
      "qa",
    ],
    harnessTerms: {
      claude: ["main agent", "subagent role"],
      omc: ["architect", "analyst", "executor", "qa", "validator", "orchestrator"],
      oma: ["orchestrator", "worker", "reviewer"],
      "omc-desktop": ["orchestrator", "subagent", "reviewer"],
      opencode: ["build", "plan", "custom agent"],
      codex: ["agent role"],
      antigravity: ["orchestrator", "subagent", "validator"],
    },
    description: "A named capacity an agent plays (planner, executor, reviewer, ...).",
    genericOption: true,
  },
  {
    id: "thread",
    name: "Thread",
    category: "agentic",
    models: [],
    aliases: ["conversation thread", "message thread", "session thread"],
    harnessTerms: {
      omc: ["team thread", "mailbox thread"],
      oma: ["thread"],
      "omc-desktop": ["thread"],
      opencode: ["session thread"],
      codex: ["thread"],
    },
    description: "An ordered conversation context that can be addressed for messages and hierarchy.",
    genericOption: true,
  },
  {
    id: "message",
    name: "Message",
    category: "agentic",
    models: [],
    aliases: ["prompt", "agent message", "mailbox message", "handoff message"],
    values: ["prompt", "result", "handoff", "status", "blocker", "decision", "error"],
    harnessTerms: {
      claude: ["user message", "assistant message"],
      omc: ["team message", "mailbox message"],
      oma: ["prompt", "report"],
      "omc-desktop": ["thread message"],
      opencode: ["message"],
      codex: ["response item", "user message"],
      antigravity: ["message"],
    },
    description: "A discrete unit of communication between users, agents or sessions.",
    genericOption: true,
  },
  {
    id: "mailbox",
    name: "Mailbox",
    category: "agentic",
    models: [],
    aliases: ["inbox/outbox", "team mailbox", "message queue"],
    harnessTerms: {
      omc: ["team mailbox", "task mailbox"],
      oma: ["session inbox"],
      codex: ["team inbox"],
    },
    description: "A durable queue where messages for an agent, thread or role are delivered.",
  },
  {
    id: "direction",
    name: "Message Direction",
    category: "agentic",
    models: [],
    aliases: ["delivery direction", "routing direction", "up/down/lateral/broadcast"],
    values: ["parent", "child", "sibling", "self", "broadcast"],
    harnessTerms: {
      claude: ["parent/child"],
      omc: ["upward", "downward", "lateral", "broadcast"],
      oma: ["parent/child/sibling"],
      "omc-desktop": ["parent/child/sibling"],
      opencode: ["parent/child"],
      codex: ["team broadcast"],
    },
    description: "The direction along which a message is delivered in the agent hierarchy.",
    genericOption: true,
  },
  {
    id: "gate",
    name: "Gate",
    category: "agentic",
    models: [],
    aliases: ["permission gate", "approval gate", "quality gate", "policy gate"],
    harnessTerms: {
      claude: ["permission (allow/deny/ask)", "PreToolUse hook gate"],
      omc: ["validation verdict", "QA gate", "approval gate"],
      oma: ["gate.passed", "gate.failed", "gate"],
      "omc-desktop": ["review gate"],
      opencode: ["permission", "tool.execute.before"],
      codex: ["approval_policy", "sandbox_mode"],
      antigravity: ["permission", "review gate"],
    },
    description: "A checkpoint that allows, denies, pauses or requires approval for an action.",
    genericOption: true,
  },
  {
    id: "condition",
    name: "Condition",
    category: "agentic",
    models: [],
    aliases: ["guard condition", "predicate", "criteria", "rule"],
    harnessTerms: {
      claude: ["hook condition", "permission rule"],
      omc: ["gating rule", "verification criterion"],
      oma: ["gate condition", "acceptance criterion"],
      opencode: ["permission rule"],
      codex: ["approval condition"],
    },
    description: "A boolean predicate evaluated by a gate or guard.",
  },
  {
    id: "breakpoint",
    name: "Breakpoint",
    category: "agentic",
    models: [],
    aliases: ["pause point", "tool pause", "BP"],
    harnessTerms: {
      claude: ["PreToolUse pause"],
      omc: ["pause Bash", "pause Edit"],
      oma: ["hook breakpoint"],
      opencode: ["tool.execute.before pause"],
      codex: ["approval pause"],
    },
    description: "A designated point where execution pauses for inspection.",
  },
  {
    id: "tool",
    name: "Tool",
    category: "input-output",
    models: [],
    aliases: ["tool call", "function call", "command"],
    values: ["Bash", "Edit", "Write", "Read", "MultiEdit", "Glob", "Grep", "Task", "WebFetch", "WebSearch", "Skill", "MCP"],
    harnessTerms: {
      claude: ["Bash", "Edit", "Write", "Read", "Task", "MCP tool"],
      omc: ["Bash", "Edit", "Task", "Skill", "MCP"],
      oma: ["Bash", "Edit", "Read", "Skill", "MCP"],
      "omc-desktop": ["panel tool"],
      opencode: ["bash", "edit", "read", "task", "mcp"],
      codex: ["command_execution", "MCP tool"],
      antigravity: ["run_command", "MCP tool"],
    },
    description: "A callable capability an agent invokes to affect or inspect its environment.",
    genericOption: true,
  },
  {
    id: "hook",
    name: "Hook",
    category: "agentic",
    models: [],
    aliases: ["lifecycle hook", "event hook", "native hook"],
    harnessTerms: {
      claude: ["PreToolUse", "PostToolUse", "SubagentStart", "SubagentStop", "Stop", "SessionStart"],
      omc: ["hook"],
      oma: ["hook", "event contract"],
      "omc-desktop": ["panel hook"],
      opencode: ["plugin hook", "tool.execute.before/after"],
      codex: ["native hook", "codex-native-hooks"],
      antigravity: ["hook"],
    },
    description: "A handler bound to a lifecycle event that can observe, allow, block or mutate an action.",
    genericOption: true,
  },
  {
    id: "skill",
    name: "Skill",
    category: "agentic",
    models: [],
    aliases: ["capability", "instruction pack", "playbook"],
    harnessTerms: {
      claude: ["skill"],
      omc: ["skill"],
      oma: ["skill"],
      opencode: ["skill"],
      codex: ["skill"],
      antigravity: ["skill"],
    },
    description: "A packaged body of instructions and scripts an agent can load on demand.",
    genericOption: true,
  },
  {
    id: "task",
    name: "Task",
    category: "agentic",
    models: [],
    aliases: ["work item", "todo", "issue", "step"],
    harnessTerms: {
      claude: ["todo", "Task"],
      omc: ["task", "team task"],
      oma: ["task"],
      "omc-desktop": ["work item"],
      opencode: ["todo"],
      codex: ["task"],
      antigravity: ["task"],
    },
    description: "A unit of work assigned to an agent or tracked by a harness.",
    genericOption: true,
  },
  {
    id: "workspace",
    name: "Workspace",
    category: "agentic",
    models: [],
    aliases: ["project", "repository", "working directory", "cwd"],
    harnessTerms: {
      claude: ["cwd", "project dir"],
      omc: ["workspace root", "project dir"],
      oma: ["workspace"],
      opencode: ["directory", "project"],
      codex: ["cwd"],
      antigravity: ["workspace"],
    },
    description: "The project directory and state root within which a session operates.",
  },
  {
    id: "input",
    name: "Input",
    category: "input-output",
    models: [],
    aliases: ["harness input", "user prompt", "event input", "stream input"],
    harnessTerms: {
      claude: ["user prompt", "hook input JSON"],
      omc: ["prompt", "command argument"],
      oma: ["prompt", "event payload"],
      "omc-desktop": ["panel input"],
      opencode: ["prompt parts"],
      codex: ["user input item"],
      antigravity: ["user message"],
    },
    description: "Any data entering the harness or machine: a word, event, message or tool result.",
    genericOption: true,
  },
  {
    id: "output",
    name: "Output",
    category: "input-output",
    models: [],
    aliases: ["harness output", "result", "report", "response"],
    harnessTerms: {
      claude: ["assistant message", "result"],
      omc: ["verdict", "report", "summary"],
      oma: ["output contract", "report"],
      "omc-desktop": ["panel render", "status"],
      opencode: ["assistant message", "tool result"],
      codex: ["response item", "agent message"],
      antigravity: ["response"],
    },
    description: "Any data leaving the harness or machine: an output label, report, message or state.",
    genericOption: true,
  },
  {
    id: "iteration-loop",
    name: "Loop / Iteration",
    category: "agentic",
    models: [],
    aliases: ["cycle", "ralph loop", "retry loop", "persistence loop"],
    harnessTerms: {
      claude: ["retry loop"],
      omc: ["ralph persistence loop", "loop back"],
      oma: ["workflow loop", "retry"],
      opencode: ["retry loop"],
      codex: ["ralph", "loop"],
    },
    description: "A repeated execution cycle of the machine, often bounded by a retry budget.",
  },
];

export const CORE_OBJECTS_BY_ID: Record<string, CoreObjectDefinition> = Object.fromEntries(
  CORE_OBJECTS.map((object) => [object.id, object]),
);

export const COMPUTATIONAL_MODELS_BY_ID: Record<ModelId, ComputationalModelDefinition> = Object.fromEntries(
  COMPUTATIONAL_MODELS.map((model) => [model.id, model]),
) as Record<ModelId, ComputationalModelDefinition>;

/** Core object ids grouped for the object-model API. */
export function coreObjectsForModel(modelId: ModelId): CoreObjectDefinition[] {
  const model = COMPUTATIONAL_MODELS_BY_ID[modelId];
  if (!model) return [];
  return model.coreObjects
    .map((id) => CORE_OBJECTS_BY_ID[id])
    .filter((object): object is CoreObjectDefinition => Boolean(object));
}

/** Enumerated values declared on catalog objects. */
export function enumeratedCatalogValues(): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const object of CORE_OBJECTS) {
    if (object.values && object.values.length > 0) out[object.id] = [...object.values];
  }
  return out;
}
