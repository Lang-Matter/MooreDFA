# Matter Core: A Formal Substrate for Deterministic Agent-Workflow Semantics, Canonical State Documents, and Replayable Execution

LangMatter Contributors, Antigravity (Gemini Models used), DeepSeek (deepseek-v4.1-flash-1214:tee), Oh My OpenCode

**Contributions.** LangMatter Contributors: concept, direction, ownership; Antigravity/Gemini: co-authoring/ideation/review; DeepSeek deepseek-v4.1-flash-1214:tee: drafting/implementation; Oh My OpenCode: complementary implementation/co-author context.

**Companion LaTeX scaffold.** The merged arXiv LaTeX edition for Matter Framework, Matter Core & Moore Colang v0 lives at [`papers/matter-arxiv/`](https://github.com/Agentic-Resources/moore-automata/tree/dev-feat/papers/matter-arxiv) (issue #130 / PR #135).

## Abstract

Matter Core is the formal substrate beneath Matter: a small, deterministic state-machine model, a canonical `.sm v0` document model, a frozen catalog of computational objects and workflow qualities, and a safe compiler for Moore Colang v0. This paper specifies the shipped core at base commit `7fd8fc6` and distinguishes it from Stage 2 extensions under review in PR #126. We define the Moore transducer and its runtime extension `M_ext`, make partial-transition determinism explicit, separate deadlock-freedom from reachability, and relate four C4 abstractions to seven operational zoom layers. We document the 77-object catalog across nine computational models, its bidirectional model/object consistency invariant, the enumerated authoring options, the eight-family harness capability matrix, and the frozen three-axis Qual catalog. We specify `.sm v0` canonical JSON, SHA-256 `smIdentity`, W3C SCXML projection with a `moore:` namespace, and scan-safety rules. We then specify Moore Colang v0's LL(1) surface grammar, guardless/sendless/non-concurrent semantics, bounded epoch traces, compile pipeline, closed error taxonomy, SEC-COLANG-01 zero-RCE allowlist, and size caps. Finally, we state the operational invariants behind freeze/fork, SHA-256 state images, monotonic `causalCutSeq`, and bounded replay, together with finite-fixture and static-guard evidence. We do not claim mechanized proofs or empirical cross-language performance results.

## Keywords

Moore machine; deterministic finite-state transducer; state machine; `.sm v0`; W3C SCXML; Moore Colang; compiler safety; canonical JSON; SHA-256; replay; state imaging; conformance fixtures; agent workflow.

## 1 Introduction

Agentic workflows increasingly span coding-agent harnesses, where deterministic behavior is re-described as ad hoc prompts, hook scripts, or vendor configuration. Such descriptions are hard to compare, audit, version, or replay. Matter Core defines a shared substrate: a deterministic state-machine core, a canonical portable document format, a compact authoring language, and security/conformance rules that keep untrusted workflow files from becoming executable payloads.

Matter Core is not an agent harness and does not generate model completions. It is the state layer sitting between authoring intent and harness execution: the "deterministic stuff in between." The shipped repository implements the core in `packages/core-model`, `packages/colang`, and the `sm-filetype` / SCXML / time-machine portions of `packages/debugger/debugger-service` `[SHIPPED]`. The debugger workbench is provisionally named "Moore Automaton" `[PROVISIONAL / TBD]`; that working name is separate from the locked "Matter Core" substrate name.

This paper makes six contributions:

1. A partial Moore model `M = (Q, Σ, Γ, δ, λ, q0)`, its runtime extension `M_ext = (Q, Σ, Γ, δ, λ, q0, F, B)`, determinism rules, a liveness split, and the C4/zoom-layer mapping (Section 3).
2. The 77-object, nine-model catalog with bidirectional consistency, enumerated authoring options, the harness capability matrix, and the frozen three-axis Qual catalog (Section 4).
3. The `.sm v0` document model, SHA-256 identity, safety scanner, extension policy, and SCXML projection (Section 5).
4. Moore Colang v0: LL(1) grammar, guardless/sendless/non-concurrent semantics, epoch traces, closed error taxonomy, SEC-COLANG-01, and resource caps (Section 6).
5. Security and conformance contracts: static zero-dependency/zero-IO guards, adversarial fixtures, `.sm` parity tests, and the formal-docs verifier (Section 7).
6. State-imaging/replay invariants and an explicit account of what the code and tests guarantee (Sections 8–9).

**Status conventions.** `[SHIPPED]` marks behavior at base `7fd8fc6`, `[IN REVIEW: PR #126]` marks Stage 2 extensions not merged into this base, and `[ROADMAP]` marks planned work. Formal statements are definitions or operational invariants; finite fixtures are evidence, not a completeness theorem.

## 2 Preliminaries & Related Work

### 2.1 Finite automata and transducers

A deterministic finite automaton is classically a five-tuple with a transition function and accepting states; Rabin and Scott established finite automata as deciders of regular languages [1]. Moore introduced the state-output machine: the output is a function of the current state, not the transition taken [2]. Hopcroft, Motwani, and Ullman present the standard treatment [3]. Mealy machines instead attach output to transitions, which is why the catalog distinguishes `state-output` (`λ(q)`) from `transition-output` (`λ(q, σ)`).

Matter Core uses the Moore model because state outputs are easy to inspect, persist, and compose with external gates. The transition relation is deliberately partial: an undefined `(q, σ)` means the run has no successor rather than inventing one, making missing transitions observable and fail-closed.

### 2.2 Statecharts, UML, and SCXML

Harel's statecharts add hierarchy, concurrency, and history to finite-state machines [4]; UML state machines and W3C SCXML standardize related semantics [5, 6]. XState is a widely used JavaScript statechart implementation [7], and Amazon States Language is a service workflow notation [8]. These are more expressive than the finite deterministic core Matter Core needs. Matter Core keeps `.sm v0` JSON as canonical and treats SCXML as an interchange projection with a private `moore:` namespace for state outputs, kinds, breakpoints, and actions.

### 2.3 Colang lineage and pruning

Moore Colang v0 is a pruned, zero-dependency TypeScript/Bun derivative of the Colang language in NVIDIA NeMo Guardrails (Colang 2.x), licensed under Apache-2.0 [9, 10]. The upstream project is a Python library with LLM integration, embeddings, actions, and a broader flow language. `packages/colang` keeps a small syntax lineage (`flow`/`state`, `match`, `output`, comments) while excluding more than 95% of upstream; the notices estimate roughly 98% excluded [11]. No Python runtime, model weights, embeddings, or third-party dependencies are included. This pruning underpins the zero-LLM and zero-RCE invariants: the compiler is an authoring transformer, not an execution runtime.

### 2.4 Formal methods and canonical serialization

Toolchains such as TLA+ [12], Coq [13], and Alloy [14] support mechanized or model-checked reasoning; Matter Core currently has none of those proof artifacts. JSON is specified by RFC 8259 [15], JSON Canonicalization Scheme by RFC 8785 [16], and SHA-256 by FIPS 180-4 [17]. Matter Core's `canonicalSmText` is domain-specific, not RFC 8785: it fixes field order, sorts collections, and recursively sorts extension keys before hashing.

## 3 Formal Semantics

### 3.1 Moore machine

**Definition 1 (Moore machine).** A Moore machine is a six-tuple
`M = (Q, Σ, Γ, δ, λ, q0)`
where `Q` is a finite non-empty set of states, `Σ` is a finite input alphabet, `Γ` is a finite output alphabet, `δ : Q × Σ ⇀ Q` is a partial transition function, `λ : Q → Γ` is the state-output function, and `q0 ∈ Q` is the initial state. The output on entering or residing in state `q` depends only on `q` (`λ(q)`), not on the input symbol that produced the transition. `[SHIPPED]`

**Definition 2 (Run and epoch trace).** For `w = σ1 σ2 … σn ∈ Σ*`, a run is a state sequence `q0, q1, …, qk` with `q_{i+1} = δ(q_i, σ_i)` whenever the transition exists; if some `δ(q_i, σ_i)` is undefined, the run stops. An epoch trace records `λ(q0)` followed by `λ(q_i)` per transition; it is accepting only operationally when its final state has kind `accept`. `[SHIPPED]`

`stepSmEpochs` and `runColangEpochs` return an `outputs` array of length `n+1` plus per-epoch records (`epoch`, `from`, `input`, `to`, `output`, optional `action`, `kind`, `selfRecursive`, `accepted`) (`packages/colang/src/index.ts`). A missing transition yields `E_SYNTAX` at the epoch index. Runs are bounded by `MAX_EPOCH_STEPS = 1024`; the core does not claim liveness over infinite streams.

### 3.2 Runtime extension

**Definition 3 (Extended Moore machine).** Runtime authoring extends the tuple to
`M_ext = (Q, Σ, Γ, δ, λ, q0, F, B)`,
where `F ⊆ Q` is the optional set of accepting states, transition guards may annotate `δ` (`guard` metadata), and `B` is breakpoint tool metadata attached to states and/or transitions. Runtime state kinds are `initial | normal | accept | gate | error`; in `.sm v0`, `gate` and `error` lower to `normal` plus `extensions.moore.stateMeta[id].kind`, and `pause [Tool,...]` lowers to `stateMeta[id].breakpointTools`. `[SHIPPED]`

The authoring validator (`validateStructuredDefinition`) accepts all five state kinds and six transition actions (`allow`, `pause`, `deny`, `mutate`, `block`, `warn`) for live workbench definitions. The portable `.sm v0` action enum is narrower (`none`, `log`, `trace`, `breakpoint`), and portable program loading rejects executable `mutate` actions `[SHIPPED]`. Thus `M_ext` describes authoring/runtime metadata, while `.sm v0` is the portable safe subset.

### 3.3 Determinism

**Definition 4 (Deterministic Moore document).** For `machineKind ∈ {moore, mealy, dfa}`, a structured definition is deterministic when each `(from, event)` has at most one unguarded transition and no two transitions share `(from, event, guard)`. Distinct guards on the same `(from, event)` are allowed; identical triples are rejected. Moore Colang v0 has no guards, so it requires at most one `match`/`loop` edge per `(q, σ)` and otherwise fails with `E_NONDETERMINISTIC_EDGE`. `[SHIPPED]`

**Lemma 1 (Unique successor under unguarded determinism).** If a Moore document has at most one transition per `(q, σ)`, then each defined `δ(q, σ)` is unique. *Proof.* Immediate from partial-function uniqueness. `[SHIPPED; invariant verified by fixtures and validation tests]`

The `.sm v0` validator enforces the same uniqueness on import (`DUPLICATE_TRANSITION`). The structured validator permits distinct guards, but `AutomatonDebuggerStore.step` selects by event/target and records `guardMatched` without evaluating predicates (Section 9).

### 3.4 Liveness split

**Definition 5 (Liveness diagnostics).** Let `Reach(q0)` be states reachable from `q0`. Define `unreachableStates = Q \ Reach(q0)`; `sinkStates = {q ∈ Reach(q0) | q ∉ F, no outgoing transition}`; `selfLoops = {q ∈ Reach(q0) | q → q ∈ δ}`; `productiveCycles` as reachable states on a cycle that can reach `F` (or all reachable cyclic states when `F = ∅`); `livelockCycles` as reachable states on a cycle that cannot reach `F` when `F ≠ ∅`; `deadlockFree ⇔ sinkStates = ∅`; `allReachable ⇔ unreachableStates = ∅`. Colang exposes all fields; the structured compiler exposes the four flags/lists (`options.ts`, `nl-automaton-compiler.ts`, `verify.ts`). `[SHIPPED]`

**Lemma 2 (Independence of deadlock-freedom and reachability).** `deadlockFree` and `allReachable` are logically independent. *Proof.* Construct one example of each; the shipped tests instantiate both. The separation test builds unreachable `Q3` with an accept path (`deadlockFree = true`, `allReachable = false`) and a reachable sink `Q2` (`deadlockFree = false`, `allReachable = true`). The `liveness-split.co` fixture yields `unreachableStates = [FINISHED, ORPHAN]`, `sinkStates = [SINK]`, `livelockCycles = [DEAD_END, START]`, and both flags false. `[SHIPPED; invariant verified by tests/fixtures]`

Accepting states with no outgoing edges are not sinks. Self-loops are not automatically livelocks: a self-loop that can still reach acceptance is productive (`epoch-loop.co` has `selfLoops = [LOOP]` and `livelockCycles = []`).

### 3.5 C4 abstractions and zoom layers

Matter Core distinguishes **four C4 abstractions** (Context, Container, Component, Code) from **seven operational zoom layers**:

`Context > Harness > Thread (linked_projects) > Depth-0 Session (Orchestrator) > Subagent (1..N) > Automaton > State`.

The backend preserves a five-level compatibility view (`context`, `harness`, `session`, `automaton`, `state`) and exposes the seven-layer view (`mode=full`) with `thread` and `subagent` descriptors (`c4-hierarchy.ts`). Context is System Context; harness is Container; thread is a Container Group; session, subagent, and automaton are Component or Sub-Component; state is Code. `[SHIPPED]`

This is an architectural classification, not additional automaton semantics; it adapts the C4 model [19] to the operational harness hierarchy. It gives workflow documents stable coordinates—depth-0 session, subagents, per-state gates—without collapsing workspace identity into transition events.

## 4 Catalog & Quals

### 4.1 The 77-object, 9-model catalog

**Definition 6 (Core catalog).** `CORE_OBJECTS` is a finite set of 77 unique object descriptors; `COMPUTATIONAL_MODELS` is a finite set of nine models: `dfa`, `nfa`, `moore`, `mealy`, `statechart`, `turing`, `pda`, `grammar`, and `natural-language`. Each object has an `id`, theory-first `name`, `category`, `models`, `aliases`, optional `harnessTerms`, `description`, optional enumerated `values`, and optional `genericOption`. Each model lists `coreObjects` in theory order. `[SHIPPED]`

The object counts per model are: DFA 12, NFA 14, Moore 13, Mealy 9, Statechart 18, Turing 16, PDA 14, Formal Grammar 10, and Natural Language Grammar 10; because objects can belong to multiple models, the union is 77. Categories partition the catalog as machine 2, state 13, alphabet 8, transition 7, control 22, output 4, agentic 18, and input-output 3.

**Definition 7 (Bidirectional consistency).** The catalog satisfies the closure property: for every model `m` and object `o`,
`o ∈ m.coreObjects ⇔ m ∈ o.models`.
`[SHIPPED]`

**Lemma 3 (Catalog closure is checkable statically).** If the two inclusions in Definition 7 hold for all pairs, then no model references a missing object and no object claims membership in a missing model. *Proof.* Direct quantifier expansion; the shipped verifier enumerates both directions. `[SHIPPED; invariant verified by tests/fixtures]`

The verifier `scripts/verify-formal-docs.mjs` checks both directions, requires `output-alphabet` (`Γ`) on both `moore` and `mealy`, requires the canonical 6-tuple text in both model descriptions, asserts the exact Qual id order, scans markdown for stale claims, and validates internal links. Its runtime output is `verify-formal-docs: OK (77 core objects, 9 models, 22 markdown files)` in the base tree. `[SHIPPED]`

The theory-first naming priority in `core-objects.ts` is: computational-theory name first, Oh My X representation second (when close), common tool term third. Aliases and harness-specific terms live in `aliases` and `harnessTerms`. Thus Moore entries carry `Q`, `Σ`, `Γ`, `δ`, `λ`, `q0`, while agentic entries (session, agent, subagent, gate, breakpoint, hook, etc.) are catalogued as agentic/input-output objects rather than forced into the Moore tuple.

### 4.2 Enumerated authoring options

The authoring surface is closed-world. `buildMooreOptions` derives finite option sets from the catalog plus optional values from stored machines: 9 `machineKinds`, 5 `stateKinds`, 43 base `events`, 23 `guards`, 32 `outputs` (including `pause:<Tool>` for 12 tools), 6 `transitionActions`, 12 `breakpointTools`, 10 `roles`, 5 `directions`, 7 `messageKinds`; plus state/automaton-name candidates, breakpoint patterns/reasons, hook events/commands/payloads, harnesses, and all 77 core-object ids. `[SHIPPED]`

`validateStructuredDefinition` rejects free-form names, non-uppercase-slug state ids, unknown kinds/events/guards/actions/tools, duplicate ids, missing references, and >256 states. Stored automata contribute their names/ids/events/guards/outputs so editing remains possible. Tests cover valid cross-products and an invalid matrix (null body, empty/oversized states, unknown kinds, bad outputs/tools, unknown endpoints, duplicate deterministic edges, missing initial). `[SHIPPED]`

### 4.3 Harness capability matrix

`HARNESS_CAPABILITY_PROFILES` contains eight supported family profiles with 13 harness ids: Claude Code (`claude-code-tui`, `claude-gui`), Oh My Open Claude (`oh-my-claudecode`), Oh My Open Agent (`oh-my-openagent`), Oh My Open Claude Desktop (`oh-my-openagent-desktop`), Oh My Codex (`oh-my-codex`), Codex (`codex-tui`, `codex-gui`), OpenCode (`opencode-tui`, `opencode-gui`, `opencode-server`), and Antigravity (`antigravity-gui`, `antigravity-tui`). Each profile records roles, gates, conditions, input, output, sessions, agents, subagents, parent/child and sibling relations, messaging, direction, and per-object harness terms. Fifteen additional harness ids (`cursor`, `gemini-cli`, `aider`, `goose`, `cline`, `windsurf`, `copilot-cli`, `qwen-code`, `openhands`, `crush`, `amp`, `devin`, `continue-cli`, `kilo`, `roo`) are explicitly unsupported and return `supported: false` with no mapped objects. `[SHIPPED]`

The matrix is a mapping contract, not a claim of identical semantics. Mappings were recorded from harness documentation and local fork sources in `harness-capabilities.ts`; tests assert each supported id maps to a profile with non-empty features and ≥15 core objects, and unsupported ids map to `null`.

### 4.4 Frozen three-axis Qual catalog

**Definition 8 (Qual catalog).** The workflow Qual catalog is a frozen, ordered three-element tuple:
1. `objective-quality` — direction `higher`, unit `score`, default budget cap `100`;
2. `time-to-delivery` — direction `lower`, unit `ms`, default budget cap `300000`;
3. `cost` — direction `lower`, unit `usd`, default budget cap `2`.

`DEFAULT_QUAL_ID = objective-quality`. The catalog is deep-frozen; `WORKFLOW_QUAL_CATALOG` is the same object as `QUAL_CATALOG`, and the exported id list is exactly those three ids. `[SHIPPED]`

There is no fourth quality axis. The verifier rejects stale terminology for extra-axis drift, and `validateQualTargets` rejects unknown ids, non-finite or negative bounds, non-numeric bounds, and `minQualityScore > 100`. Stage 2 adds bounded `@qual(<id>, max_cost_usd=…, max_ms=…, min_score=…)` declarations and `extensions.moore.quals[]` metadata, accepting only the three hyphenated ids and sorting by id `[IN REVIEW: PR #126]`. In this base the metadata is inert: it records intent for downstream evaluation rather than enforcing a budget in the step function.

## 5 Canonical Document Model (.sm v0/SCXML)

### 5.1 `.sm v0` document

**Definition 9 (`.sm v0` document).** A `.sm v0` document is a JSON object with required fields `sm` (`"0.1"`), `name`, `machineKind` (`"moore"`), `initialState`, non-empty `states`, and `transitions`; optional `description`, `events`, `extensions`, and `images`. Each state has `id`, `kind ∈ {initial, normal, accept}`, and non-empty `output`, plus optional `label` and `description`. Each transition has `from`, `to`, `event`, optional `action ∈ {none, log, trace, breakpoint}`, and optional `label`/`description`. `sm` version is `"0.1"` and the media type is `application/sm+json`. `[SHIPPED]`

Validation requires state ids matching `^[A-Za-z_][A-Za-z0-9_.-]*$`, event tokens matching `^[A-Za-z0-9_.:+-]+$`, exactly one `initial` state, `initialState` referencing it, all transition endpoints existing, declared events covering transition events when `events` is present, and no duplicate `(from, event)` transitions. State output is at most 256 characters; names at most 200; events at most 128; strings at most 4096. Document caps are 1 MiB, 1000 states, 5000 transitions, 256 image references, nesting depth 16, 20,000 nodes, and 50 error entries. `[SHIPPED]`

`sm-filetype.ts` also rejects duplicate JSON object members (`DUPLICATE_FIELD`) via a raw-text scanner, preventing last-wins hiding. It rejects invalid UTF-8 (bytes), non-object roots, unknown fields/actions, and requires the `initial` state to have `kind: "initial"`. `[SHIPPED]`

### 5.2 Canonical serialization and identity

**Definition 10 (Canonical `.sm` text and identity).** The canonical serializer emits compact JSON with a fixed field order: `sm`, `name`, optional `description`, `machineKind`, `initialState`, optional `events` (sorted by code units), `states` (sorted by `id`, each serialized with fixed field order), `transitions` (sorted by `(from, event, to)`), optional `images`, and optional `extensions` with sorted namespace and recursively sorted object keys. `smIdentity(doc)` is the lowercase hexadecimal SHA-256 digest of `canonicalSmText(doc)` encoded as UTF-8: 64 hex characters. `[SHIPPED]`

**Lemma 4 (Serialization-order invariance).** Two valid documents that differ only in the order of `events`, `states`, `transitions`, or extension object keys produce the same canonical text and therefore the same `smIdentity`. *Proof.* The serializer sorts each collection before concatenation; recursive extension serialization sorts keys deterministically. The round-trip test reverses states/transitions and extension keys in a reordered copy of a document and asserts identical canonical text and identity. `[SHIPPED; invariant verified by tests/fixtures]`

The compiler's `emit-sm.ts` implements the same ordering independently. The parity test compares `canonicalSmText` and `smIdentity` from `packages/colang` against `sm-filetype.ts` for every valid fixture and asserts equality with Node's `createHash("sha256")`. The classic Moore Machine B fixture has a fixed canonical string checked literally in `colang.test.ts`. `[SHIPPED]`

### 5.3 Scan-safety and extensions

`validateSmDocument` walks every value recursively with a node budget and cycle guard. It rejects:
- forbidden executable keys (for example `exec`, `execute`, `command`, `shell`, `eval`, `spawn`, `process`, `require`, `import`, `plugin`, `hook`, `handler`, `fetch`, `url`, and prototype keys `__proto__`, `constructor`, `prototype`) anywhere in the document;
- any key matching `/^on(?:[a-z_-]|$)/i` (event-handler shape);
- URL scheme values matching `data:`, `file:`, `http:`, `https:`, `ftp:`, `ws:`, `wss:`, `javascript:`, or `vbscript:`, and values beginning with `\\` (UNC or Windows device paths);
- image references that are not `sha256:<64 lowercase hex>` or `img-<alphanumeric>`, or that contain `..`, `/`, `\`, NUL, or a URL scheme;
- extension namespaces outside the allowlist `["moore"]`, reserved `sm`/`sm.*` namespaces, non-object namespace values, overlong strings, excessive depth, or cyclic object graphs. `[SHIPPED]`

The `extensions.moore` content schema is deliberately small. The Stage 2 specification names the allowed authoring keys `outputAlphabet`, `meta`, `stateMeta`, `thread`, `session`, `c4`, and `quals`, with sanitized re-emission and invalid-value dropping on import `[IN REVIEW: PR #126]`. At base `7fd8fc6`, `validateSmDocument` enforces the namespace allowlist and recursive safety scan but does not reject unknown keys inside `extensions.moore`; export does not re-emit extension metadata. The base shipped guarantee is therefore: extension data is safety-scanned, and the Colang emitter produces the `outputAlphabet`/`meta`/`stateMeta` subset; full schema pass-through, `mooreExtensions` persistence, and extension round-trip are Stage 2 work `[IN REVIEW: PR #126]`.

### 5.4 W3C SCXML projection

The SCXML projection uses namespace `http://www.w3.org/2005/07/scxml` and Moore namespace `https://agentic-resources.dev/ns/moore`. `serializeScxml` emits `<scxml initial moore:name moore:machineKind>`; states carry `moore:kind`, `moore:output`, optional `moore:label`, `moore:description`, `moore:breakpointTools`; transitions carry `event`, `target`, optional `cond`, `moore:action`, `moore:breakpoint`. An accepting state with no outgoing transition is serialized as `<final>`; otherwise as `<state>`. `[SHIPPED]`

Parsing accepts a broader SCXML subset: nested `<state>` flattens to `PARENT_CHILD`, `<initial><transition target>` selects the default child, eventless transitions map to `advance`, `<onentry><assign location="output" .../>` supplies output, and `<parallel>`/`<history>` children are traversed. Definitions compile to `CompiledAutomaton` and export back to SCXML. Round-trip tests cover gates, outputs, guards, actions, and breakpoints; another test steps `moore-agent-loop.scxml`. `[SHIPPED]`

The projection is not lossless for full `.sm` extensions; lossless namespace reconciliation is tracked under #85 `[ROADMAP]`. The program loader separately rejects XXE `<!DOCTYPE`/`<!ENTITY` and executable `<script>` tags `[SHIPPED]`.

## 6 Moore Colang v0

### 6.1 Lineage and design contract

Moore Colang v0 (`packages/colang`, `@moore-automata/colang`) is a pure, deterministic, authoring-only language compiling to canonical `.sm v0` JSON and SCXML. It is derived in syntax and semantics from NVIDIA NeMo Guardrails Colang 2.x under Apache-2.0 [9, 10, 11]; more than 95% of upstream is excluded (notices estimate ~98%), with zero runtime dependencies and no Python, weights, binaries, or lockfiles. The compiler source is 775 lines across six files, guarded under 800 lines `[SHIPPED]`.

Design contract:
- **Keep:** `flow`/`state <ID>:` blocks, `match <event> -> <STATE>`, `output <γ>`, closed `execute` actions, `#` comments, uniform `:` headers.
- **Drop:** Python runtime, LLM generation (`...`), embeddings/vector stores, `$context`/`$vars`, `while`/`for`/`use`, `if/else` guards, filesystem `import`, arbitrary `execute`/`mutate`, URLs/UNC paths, `on*` keys.
- **Moore-extend:** six-tuple objects, five state kinds, `pause [Tools]`, split liveness diagnostics, and (Stage 2) multi-harness topology `[IN REVIEW: PR #126]`.

### 6.2 Grammar

The Stage 1 core grammar is LL(1) in structure and indentation-scoped. In EBNF (Stage 1 core shown; Stage 2 header productions are marked):

```ebnf
program        = "machine" MACHINE_ID [ "kind" "moore" ] ":" NEWLINE INDENT
                 header { state_block } DEDENT ;
header         = { meta_block | alphabet_decl | outputs_decl } ;
meta_block     = "meta" ":" NEWLINE INDENT { META_KEY ":" ( WORD | STRING ) NEWLINE } DEDENT ;
alphabet_decl  = "alphabet" "[" EVENT_TOKEN { "," EVENT_TOKEN } "]" ;
outputs_decl   = "outputs" "[" OUTPUT_TOKEN { "," OUTPUT_TOKEN } "]" ;
state_block    = ( "flow" | "state" ) STATE_ID ":" NEWLINE INDENT state_stmt
                 { state_stmt } DEDENT ;
state_stmt     = "output" OUTPUT_TOKEN NEWLINE
               | "kind" ( "initial" | "normal" | "accept" | "gate" | "error" ) NEWLINE
               | "pause" "[" [ TOOL { "," TOOL } ] "]" NEWLINE
               | ( "match" EVENT_TOKEN "->" STATE_ID
                 | "loop" EVENT_TOKEN [ "->" STATE_ID ] )
                 [ "execute" ( "none" | "log" | "trace" | "breakpoint" ) ] NEWLINE ;
```

Stage 2 adds header forms `thread <id> linked [paths]`, `session orchestrator <id> harness <H>`, `subagent <role> depth <1..8> trigger <token> [harness <H>]`, `@c4(k=v,...)`, and `@qual(<id>, bounds...)` `[IN REVIEW: PR #126]`. Lexical rules: UTF-8 (LF/CRLF normalized, BOM stripped), `#` comments, consistent 2/4-space indentation (tabs `E_SYNTAX`), uniform `:` headers. Caps: names 200, events 128, outputs 256, strings 4096.

The parser is hand-written recursive descent over an explicit token stream. We describe it as LL(1) because constructs are decided from bounded lookahead at the current token and there is no backtracking; this is an implementation claim, not a mechanized grammar-ambiguity proof. Tests cover valid fixtures, invalid grammar, tabs, duplicate declarations, missing outputs, and one-machine-per-file enforcement. `[SHIPPED]`

### 6.3 Semantics

A `flow`/`state` block denotes one explicit state `q ∈ Q` with required `output`; no anonymous synthesis or LLM completion. Exactly one state is `initial`. `alphabet` declares `Σ`, `outputs` declares `Γ`; state outputs must be declared (`E_OUTPUT_UNDECLARED`), transition events must be in `Σ`, targets must exist, and duplicate `(state, event)` yields `E_NONDETERMINISTIC_EDGE`. There are no variables, expressions, guards, sends, event emission, concurrency, or multi-machine activation.

Deterministic iteration uses explicit cycle edges and self-recursion: `match <event> -> <STATE>` creates an edge (including `q -> q`), while `loop <event> [-> TARGET] [execute ACTION]` targets the owning state when the arrow is omitted. `[SHIPPED]`

Epoch evaluation (`stepSmEpochs`) maps each input to the next state and records `λ(next)`; `runColangEpochs` compiles then steps. The `epoch-loop.co` fixture has a cycle with a self-recursive `LOOP` state, a gate `AUDIT` with `pause [Bash]`, and an accept state `DONE`; stepping `start, step, step, audit_fail, audit_pass, step, complete` yields outputs `idle → running_epoch ×3 → auditing → running_epoch ×2 → converged` and `accepted = true`. `[SHIPPED]`

### 6.4 Compile pipeline and lowering

The pipeline `compileColangToSm` is `lex` → `parseColang` → `verifyColang` (caps, metadata, checks, liveness) → `emitSmDocument` (sort, map `gate`/`error` to `.sm` `normal` plus `stateMeta`, `scanEmittedSafety`, `canonicalSmText`, SHA-256). `runColangEpochs` compiles then steps. `[SHIPPED]`

The emitted document has `sm: "0.1"`, `machineKind: "moore"`, sorted `events`, `.sm` kinds, sorted `transitions` with optional `action`, and `extensions.moore.outputAlphabet` plus `meta`/`stateMeta` when present. `kind: gate|error` and `pause [Tools...]` are preserved in `stateMeta`; `execute none` omits `action`. `sm-parity.test.ts` asserts validation, canonical/identity equality, SHA-256 identity, and parity with `sm-filetype.ts` for every valid fixture. `[SHIPPED]`

### 6.5 Error taxonomy

Compilation fails closed with structured codes and optional line/column positions: `E_SYNTAX` (grammar, tabs, unknown decorator, bad kind, duplicate declaration, invalid token, missing initial, unknown tool); `E_SIZE_CAP` (any resource cap); `E_TURING_LOOP` (`while`, `for`, `repeat`, `use`, `until`, `break`, `continue`); `E_COLANG_V1_AMBIGUOUS` (Colang 1.0/LLM/variable/guard/concurrent constructs such as `define`, `await`, `activate`, `parallel`, `send`, `if`, `else`, `when`, `$var`, `...`, `@loop`, expressions `= != < >`, multiple machines); `E_FORBIDDEN_EXEC` (forbidden action/key/value/path, import, URL/UNC scheme, `on*`, prototype key); `E_INVALID_META` (bad/duplicate/unknown meta key, `c4_layer`, `harness_family`, `qual_target`); `E_MOORE_OUTPUT_MISSING` (no `output`); `E_OUTPUT_UNDECLARED` (not in `outputs`); `E_NONDETERMINISTIC_EDGE` (duplicate `(state, event)`); `E_SM_VALIDATION` (emitted document failed re-scan). `[SHIPPED]`

Stage 2 adds `E_SESSION_ORCHESTRATOR_REQUIRED`, `E_ORPHAN_SUBAGENT`, `E_C4_CONFLICT`, and `E_INVALID_QUAL` `[IN REVIEW: PR #126]`.

### 6.6 SEC-COLANG-01, caps, and the adversarial contract

**SEC-COLANG-01** statically enforces zero execution: the action enum is closed to `none | log | trace | breakpoint`; forbidden executable keys and `on*` handlers are rejected in meta, state ids, subagent roles, and emitted documents; URL schemes (`data:`, `file:`, `http:`, `https:`, `ftp:`, `ws:`, `wss:`, `javascript:`, `vbscript:`) and UNC/device prefixes (`\\`) are rejected; thread paths (Stage 2) reject `..`, leading `/` or `\`, UNC/device paths, and URL schemes `[IN REVIEW: PR #126]`; `import` fails closed; compiler source contains no `eval`, `new Function`, VM, subprocess, filesystem, network, or dynamic import/require tokens (checked statically). `[SHIPPED]`

Resource caps: input 262,144 bytes (256 KiB); states 256; transitions 2048; indent depth 4; name/thread/session/role 200; output 256; event 128; string/path 4096; errors 50; epoch steps 1024. `[SHIPPED]`

For adversarial input, the suite feeds a 64 KiB pathological machine declaration and asserts rejection in under 5 ms; the suite passed in our run. This is a concrete contract test against catastrophic backtracking [20] on a single vector, not a general worst-case complexity proof. The lexer is single-pass with early length checks and anchored/fixed-width patterns. No independent performance benchmark was run.

## 7 Security & Conformance

### 7.1 Threat model

The security boundary treats `.co`, `.sm`, and `.scxml` files as untrusted documents rather than code. The core must not execute them, import modules, fetch URLs, follow filesystem paths, spawn processes, or allow document metadata to become executable hooks. The loopback debugger uses bearer authentication; compiler and validators are pure functions with no IO `[SHIPPED]`.

### 7.2 Static security guards

`packages/colang/tests/security-static.test.ts` enforces: `package.json` has `dependencies: {}`; no Python/weights/binaries/lockfiles/`node_modules`; `src/` stays under 800 lines; `src/` contains none of `eval(`, `new Function`, `node:vm`, `Bun.spawn`, `child_process`, `node:fs`, `fetch(`, `WebSocket`, dynamic `import(`, `require(`, `process.`, or `from "node:"`; no `torch`/`spacy`/`annoy`/`huggingface`/`GUARD_CATALOG`; no personal paths; Apache-2.0 LICENSE, NOTICE, THIRD_PARTY_NOTICES, and upstream attribution present. `[SHIPPED]`

The `.sm` validator adds recursive key/value scanning, duplicate-member detection, path-traversal rejection for image references, and resource caps. The portable program loader additionally rejects XXE `DOCTYPE`/`ENTITY` and executable `<script>` tags in SCXML and rejects `mutate` in portable program files. `[SHIPPED]`

### 7.3 Fixtures and parity

The Colang suite has 10 valid and 16 invalid fixtures. Valid fixtures cover minimal machines, Moore Machine B, a Ralph gate, a zero-LLM guardrail, the three Qual targets, multi-harness C4 metadata, liveness split, and epoch loops; invalid fixtures cover forbidden actions/meta/URLs/import, Turing loop, Colang 1.0, nondeterminism, missing/undeclared outputs, bad Qual metadata, and malformed inputs. `[SHIPPED]`

Evidence layers:
1. **Compiler fixtures:** all valid fixtures compile deterministically; all invalid fixtures fail with expected codes; inline tests add forbidden keys/schemes/UNC paths, guard/variable/send/concurrency rejection, metadata, structural errors, and caps.
2. **`.sm` parity:** every valid Colang fixture validates under `sm-filetype.ts`; canonical text/identity agree and SHA-256 matches Node crypto.
3. **Program loader:** `.sm`/`.scxml`/`.co` examples parse to valid `.sm`; dry-run writes no files; apply/rollback preserves configs; executable/XXE payloads fail closed.
4. **Imaging/fork tests:** layered images dedupe, inspect, export, import, reject tampered digests, reload in place/new; fork/step/snapshot/rewind/diff/lineage and replay pass.
5. **Formal-docs verifier:** checks catalog symmetry, `Γ`, Qual ids, stale claims, links; a negative fixture verifies exit 1 on drift. `[SHIPPED]`

In our run (`bun test packages/colang/tests packages/core-model/tests && bun run test:formal-docs`), 55 tests across 8 files passed with 0 failures, and the verifier reported `verify-formal-docs: OK (77 core objects, 9 models, 22 markdown files)`. We did not run the full monorepo debugger/plugin/mount suites.

## 8 Implementation & Verification Evidence

### 8.1 Component map

| Component | Responsibility | Key files |
| --- | --- | --- |
| Core model | Catalog, harness matrix, options, Quals, redaction | `core-objects.ts`, `harness-capabilities.ts`, `options.ts`, `redact-secrets.ts` |
| Colang compiler | Lex, parse, verify, emit, epoch runner | `packages/colang/src/*.ts` |
| `.sm` model | Validate/scan/canonicalize/import/export | `sm-filetype.ts` |
| SCXML projection | Parse/serialize with `moore:` namespace | `scxml-definition.ts` |
| Program loader | Parse formats, topology, dry-run/apply | `harness-program-loader.ts` |
| Time machine | Freeze/fork/snapshot/replay/diff/lineage | `automaton-time-machine.ts` |
| State images | Content-addressed config/state/frames layers | `state-image-store.ts` |
| Causal ordering | Monotonic `causalCutSeq` | `claude-step-debugger.ts`, `reverse-driver.ts` |
| Docs verifier | Read-only catalog/docs drift checks | `scripts/verify-formal-docs.mjs` |

### 8.2 Freeze, fork, and deterministic replay

**Definition 11 (Frozen snapshot).** `freezeSnapshot` marks an automaton frozen (blocking steps), captures its `CompiledAutomaton` json and ordered frames, and computes `stateHash` over `{currentState, stepCount, frameTransitions}` with each frame contributing `stepIndex:fromState->toState:event`. It assigns `snapshotId = frz-<8 hex random>` and stores it in SQLite. `forkFromSnapshot` imports the structure, replays frames with event/target state, freezes a branch snapshot with `parentSnapshotId`, and unfreezes the new fork. `[SHIPPED]`

**Definition 12 (Replay verification).** `replayVerify(snapshotId)` creates an ephemeral `:memory:` store, imports the snapshot's automaton structure, replays each recorded `(event, targetState)` frame in order, recomputes `stateHash`, and returns `ok` when the hash matches `snap.stateHash` and the final state matches `stateAtFreeze`. It does not touch live tables. `[SHIPPED]`

**Lemma 5 (Bounded replay consequence).** For an unguarded deterministic `.sm` document, replaying the recorded frames reproduces the same state path and final state because each `(from, event)` has a unique successor; the hash asserts the reproduced `(state, stepCount, transition summary)` equals the snapshot. *Proof.* By repeated application of Lemma 1. This is an operational invariant checked by tests, not a mechanized proof; tests confirm `stateHashMatch = true`, expected final state, and unchanged live automaton list/active automaton. `[SHIPPED; invariant verified by tests/fixtures]`

The snapshot `stateHash` covers state and transition-summary history, not document identity, timestamps, `contextJson`, or external LLM/tool effects. State-image `frames` digests include full frame records, but replay verifies transition history, not environmental determinism.

### 8.3 State imaging invariants

**Definition 13 (Layered state image).** `StateImageStore.createImage` computes three content-addressed layers from an automaton and its frames:
- `config`: name, source NL, initial/accept states, states, transitions, Mermaid, liveness;
- `state`: `{currentState, stepCount, frozen}`;
- `frames`: frames sorted by `stepIndex`.

Each layer digest is `sha256:` followed by 64 hex of SHA-256 over the JSON of `{kind, content}` after recursive canonical key sorting. The root digest is SHA-256 of the ordered layer digest list; the image id is `img-` plus the first 12 digest hex characters. Layer rows are deduplicated by digest with `INSERT OR IGNORE`, while image rows are deduplicated by image id. `[SHIPPED]`

**Lemma 6 (Layer deduplication and tamper detection).** Two images of the same machine at different steps share an identical `config` layer digest while differing in `state` (and possibly `frames`), and an imported payload whose recomputed root digest differs from the declared digest is rejected. *Proof.* The config layer content is independent of current state/step; the state layer includes current state/step/frozen; `importImage` recomputes all layers and compares the declared digest before persisting. Tests assert config-layer equality across Q2/Q3 images, state-layer inequality, `inspect.verified = true`, and `digest mismatch` on a tampered import. `[SHIPPED; invariant verified by tests/fixtures]`

Reloading supports `mode: "new"` (new automaton id) and `mode: "in-place"` (restore id, state, step count, frames); `preserveFrozen` controls the frozen flag. SHA-256 detects content mismatch but provides no signature or trust root.

### 8.4 Causal ordering

`ClaudeStepDebugger` maintains a monotonic integer `causalCutSeq` in `debugger_meta` (initialized from `step_spans` max and persisted meta). `nextCausalCutSeq()` increments and persists it; read-only symmetric verbs return the current value; mutating verbs increment it and echo it in `x-causal-cut-seq` headers and `state-sync` payloads. `[SHIPPED]`

This is a per-database total order for emitted mutations and sync frames—not a distributed clock or cryptographic ledger. Its guarantees depend on one SQLite database and WAL durability [18].

## 9 Limitations & Threats to Validity

**Formal proof status.** The definitions in Section 3 are specifications and the lemmas are consequences checked by finite fixtures and unit tests. There are no TLA+, Coq, Alloy, or other mechanized proof artifacts for the semantics, liveness algorithms, catalog closure, compiler, or replay invariants at base `7fd8fc6`. No soundness/completeness, unbounded termination, or upstream-equivalence claim is proved.

**Stage 2 status.** The multi-harness extensions—`thread`, `session orchestrator`, `subagent`, `@c4`, `@qual`, four extra error codes, thread path rules, `extensions.moore` schema allowlist/pass-through, `mooreExtensions` persistence, and lossless SCXML reconciliation—are in the Stage 2 specification under review in PR #126 and marked `[IN REVIEW: PR #126]`; they are not merged into this base. The base `.sm` validator still safety-scans extension values and enforces the `moore` namespace, but schema-specific extension round-trip is not shipped here.

**No empirical cross-language performance study.** We report no benchmark comparison with Python or other implementations. The 64 KiB negative-input test asserts `< 5 ms` on the test machine; the redaction test asserts `< 10 ms` median for 64 KiB vectors. These are regression guards, not general complexity proofs or reproducible benchmarks.

**LL(1) and guards.** The Colang parser is hand-written recursive descent; tests cover syntax/error paths, but no LL(1) table construction or ambiguity proof is included. The authoring validator allows distinct guards, but the core step loop chooses by event/target and records `guardMatched` without evaluating predicates; Moore Colang v0 avoids the gap by prohibiting guards.

**Replay and hashing scope.** `smIdentity` is a content digest, not a signature. Snapshot replay hashes transition history and state, not external environment, model outputs, tool side effects, or frame context. State-image digests cover serialized content and deduplicate layers but do not authenticate provenance. `causalCutSeq` is single-database ordering, not distributed consensus.

**Naming and surface status.** "Moore Automaton" is `[PROVISIONAL / TBD]` as a workbench/product name; package identifiers (`@moore-automata/*`), routes, and symbols remain stable. This paper scopes the formal substrate, not workspace/UI semantics.

## 10 Conclusion & Roadmap

Matter Core provides a deliberately small deterministic foundation for agent workflows: a partial Moore transducer with explicit determinism/liveness definitions, an extended authoring tuple, a closed 77-object/9-model catalog with bidirectional checks and a frozen three-axis Qual catalog, a canonical `.sm v0` document with SHA-256 identity and safety scanning, a W3C SCXML projection, and a zero-dependency Moore Colang v0 compiler with closed errors and SEC-COLANG-01. Freeze/fork snapshots, layered SHA-256 state images, monotonic causal ordering, and bounded replay verification complete the operational layer. Current guarantees rest on definitions, finite fixtures, static guards, and parity tests—not mechanized proofs.

Planned work `[ROADMAP]`: merge Stage 2 extensions and errors `[IN REVIEW: PR #126]`; complete lossless SCXML reconciliation (#85); add mechanized TLA+/Coq/Alloy models; define executable guard predicates or narrow authoring; run independent cross-language/adversarial studies; finalize provisional workbench naming while keeping Matter Core terms locked.

## References

1. Rabin, M. O., & Scott, D. (1959). Finite Automata and Their Decision Problems. *IBM Journal of Research and Development*, 3(2), 114–125. https://dl.acm.org/doi/10.1147/rd.32.0114
2. Moore, E. F. (1956). Gedanken-experiments on Sequential Machines. In C. E. Shannon & J. McCarthy (Eds.), *Automata Studies*, Annals of Mathematics Studies 34, Princeton University Press, 129–153. https://www.cs.cmu.edu/~cdm/resources/Moore1956-gedanken-experiments.pdf
3. Hopcroft, J. E., Motwani, R., & Ullman, J. D. *Introduction to Automata Theory, Languages, and Computation*. https://en.wikipedia.org/wiki/Introduction_to_Automata_Theory,_Languages,_and_Computation
4. Harel, D. (1987). Statecharts: A visual formalism for complex systems. *Science of Computer Programming*, 8(3), 231–274. https://doi.org/10.1016/0167-6423(87)90035-9
5. W3C. *State Chart XML (SCXML): State Machine Notation for Control Abstraction* (W3C Recommendation). https://www.w3.org/TR/scxml/
6. Object Management Group. *Unified Modeling Language (UML)*. https://www.omg.org/spec/UML/
7. Stately. *XState documentation*. https://stately.ai/docs/machines
8. Amazon Web Services. *Amazon States Language*. https://docs.aws.amazon.com/step-functions/latest/dg/concepts-amazon-states-language.html
9. NVIDIA. *NeMo Guardrails* (Apache-2.0). https://github.com/NVIDIA-NeMo/Guardrails
10. NVIDIA. *Colang 2 Language Reference*. https://docs.nvidia.com/nemo/guardrails/configure-guardrails/colang/colang-2/language-reference
11. Apache Software Foundation. *Apache License, Version 2.0*. https://www.apache.org/licenses/LICENSE-2.0
12. Lamport, L. *TLA+*. https://lamport.azurewebsites.net/tla/tla.html
13. The Coq Development Team. *The Coq Proof Assistant*. https://coq.inria.fr/
14. *Alloy*. https://alloytools.org/
15. Bray, T. (Ed.). (2017). *The JavaScript Object Notation (JSON) Data Interchange Format* (RFC 8259). https://www.rfc-editor.org/rfc/rfc8259
16. Rundgren, A., Jordan, B., & Erdtman, S. (2020). *JSON Canonicalization Scheme (JCS)* (RFC 8785). https://www.rfc-editor.org/rfc/rfc8785
17. National Institute of Standards and Technology. (2015). *FIPS PUB 180-4: Secure Hash Standard (SHS)*. https://nvlpubs.nist.gov/nistpubs/FIPS/NIST.FIPS.180-4.pdf
18. SQLite. *Write-Ahead Logging*. https://www.sqlite.org/wal.html
19. Brown, S. *The C4 model for visualising software architecture*. https://c4model.com/
20. OWASP. *Regular expression Denial of Service - ReDoS*. https://owasp.org/www-community/attacks/Regular_expression_Denial_of_Service_-_ReDoS
