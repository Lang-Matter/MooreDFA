# Turing: Deterministic State-Machine Control for Autonomous Coding-Agent Harnesses

LangMatter Contributors, Antigravity (Gemini Models used), DeepSeek (deepseek-v4.1-flash-1214:tee), Oh My OpenCode

**Contributions:** LangMatter Contributors — concept, direction, ownership; Antigravity (Gemini Models) — co-authoring, ideation, review; DeepSeek (deepseek-v4.1-flash-1214:tee) — drafting, implementation.

## Abstract

Autonomous coding agents operate as nondeterministic loops over shell, filesystem, and network tools, leaving state implicit in transcripts, tool side effects ungoverned at the boundary, execution unbounded, and workflows coupled to a single vendor harness. This paper describes **Turing**, the flagship harness of the Matter project (Agentic-Resources), and its deterministic control substrate: finite Moore transducers compiled from Moore Colang (`.co`) through canonical `.sm` v0 JSON to W3C SCXML; a seven-layer C4 hierarchy spanning Context, Harness, Thread, Depth-0 Orchestrator Session, Subagent, Automaton, and State; symmetric reverse-drive control; pre-tool gates with approve, deny, stealth, simulate, and operator-only mutation on `:4129`; breakpoint-time machine redefinition; a time machine with deterministic replay and content-addressed state imaging; and a three-axis ledger for objective quality, time to delivery, and cost. We position Turing across Antigravity, Claude Code, Codex, and OpenCode through verified hook bridges, describe capability profiles for the Oh My family, and mark unsupported harnesses as roadmap-only. We report only repository-grounded evidence: unit and static-guard suites, frozen-UI structural checks, a combinatorial Playwright suite, and a hermetic proof-of-concept script, without claiming benchmark superiority or controlled human-study results. We document limitations, including the unmerged Stage 2 Colang extensions in PR #126, the provisional name of the `:4129` workbench, single-machine scope, residual shell-token guard failures, and open review and process questions.

## Keywords

deterministic state machines; Moore transducer; autonomous coding agents; agent harness; tool-use gates; runtime verification; multi-agent orchestration; W3C SCXML; Moore Colang; reproducible replay; local-first privacy

## 1 Introduction

Autonomous coding agents are long-running loops that plan, invoke tools, inspect results, spawn subagents, and mutate repositories. Their models are probabilistic, but the risk is not only model error: state lives implicitly in transcripts, execution lacks explicit bounds and checkpoints, a pending tool call can touch the filesystem or network before a supervisor intervenes, and harnesses expose incompatible hooks and permissions. A workflow built around one harness faces lock-in; a workflow across several faces an instrumentation and governance gap. Post-hoc trace systems record spans only after calls complete and cannot block a pending tool call; a control plane between model intent and execution can.

**Matter** is the umbrella brand and thesis — "the deterministic stuff in between": the state, boundaries, and policy mass between probabilistic generation and side effects. **Turing** is the flagship harness, organizing work into Threads, Depth-0 Session Orchestrators, and nested subagent chains while running portable deterministic programs. **Moore Colang** is the authoring language, **Matter Framework / Matter Core** (`@moore-automata/*`) is the substrate, and **Moore Automaton** `[PROVISIONAL / TBD]` is the provisional name of the local `:4129` visual workbench and debugger. Existing package names, routes such as `/api/moore/*`, and CLI verbs retain Moore Automata naming for compatibility (`[SHIPPED]`, PR #116, issue #115).

Turing does not make language-model sampling deterministic. It makes the *control* around the model deterministic: discrete events advance a finite transducer, each state declares an output, each transition is determined by `(state, event)`, gates produce explicit verdicts, and control mutations carry a monotonic causal-cut sequence ordering frames, spans, and hook evaluations. Harness interactions become observable, interruptible, replayable at the state-machine layer, and portable across harnesses.

Claims are tagged by status: the Moore model, deterministic validation, liveness, and `.co → .sm v0 → SCXML` pipeline (`[SHIPPED]`); the `:4129` service, reverse-drive bus, gates, redefinition, forks, state images, C4 hierarchy, and three-qual ledger (`[SHIPPED]`); portable loading and non-destructive staging (`[SHIPPED]`); verified bridges for Antigravity, Claude Code, Codex, and OpenCode, Oh My profiles, and roadmap-only unsupported harnesses (`[SHIPPED]`/`[ROADMAP]`); and local-first privacy controls (`[SHIPPED]`). Stage 2 Colang is `[IN REVIEW: PR #126]`; the #125 graph-first shell refactor is `[IN REVIEW: #125]` and is not merged in analyzed base `7fd8fc6`.

## 2 Background and Related Work

### 2.1 Harness fragmentation and hook surfaces

A coding-agent harness mediates between a model and its tools. The capability matrix maps eight supported profiles — Claude Code, Oh My Open Claude (OMC), Oh My Open Agent (OMA), Oh My Open Claude Desktop, Oh My Codex (OMX), Codex, OpenCode, and Antigravity — onto shared objects: sessions, agents, subagents, parent/child relations, roles, gates, hooks, and state outputs (`packages/core-model/src/harness-capabilities.ts`, `[SHIPPED]`). Each profile records the harness's own terms, such as OpenCode `parentID` and `tool.execute.before`, Claude Code `PreToolUse`/`PostToolUse`, Codex `approval_policy`, and Antigravity `run_command`/`edit_file`. The portable loader recognizes four target families — `codex`, `claude`, `antigravity`, and `opencode` — and translates canonical breakpoint tools (`Bash`, `Edit`, `Write`, `Read`, `MultiEdit`, `Glob`, `Grep`, `Task`, `WebFetch`, `WebSearch`, `Skill`, `MCP`) to each family's matchers (`harness-program-loader.ts`, `[SHIPPED]`). The Matter catalog classifies these four as verified live hook and gate bridges (PR #114), the Oh My family as alias-routed capability profiles, and the remaining cataloged tools (Pi, Gemini CLI, Cursor, Windsurf, Aider, Goose, Cline, Copilot CLI, Qwen Code, OpenHands, Crush, Amp, Devin, Continue CLI, Kilo, Roo) as roadmap-only with `.sm`/SCXML export.

### 2.2 Finite automata, runtime verification, and related systems

A deterministic finite automaton is `(Q, Σ, δ, q0, F)`. A Moore transducer adds an output alphabet and state-only output function:

$$
M = (Q, \Sigma, \Gamma, \delta, \lambda, q_0), \qquad \lambda : Q \to \Gamma.
$$

The output after an event depends on the state entered, not the input token, making state-level expectations and replay direct. The repository catalogs 77 core objects across 9 models, including Mealy machines, statecharts, Turing machines, pushdown automata, and grammars (`core-objects.ts`, `[SHIPPED]`). Runtime authoring extends the model to `M_ext = (Q, Σ, Γ, δ, λ, q0, F, B)` with accepting states `F`, guards, and breakpoint tools `B`.

State-machine control is not full runtime verification of arbitrary code: it verifies transition determinism, liveness, and gate decisions, not shell commands or repository edits. "Turing" is the harness brand, not a Turing-completeness claim; Moore Colang v0 rejects `while`, `for`, `repeat`, `until`, `break`, and `continue` with `E_TURING_LOOP`, and epochs are bounded at 1,024 steps. Related systems differ by placement: post-hoc trace platforms cannot block a pending tool call; durable workflow engines make application logic deterministic but are not transparent bridges for third-party CLI hooks; typed effect systems such as Effect-TS model structured concurrency and deferred decisions in application code, as Matter's website specimen does with `Deferred` and `Layer` for browser-side gate resolution. Turing's contribution is placing a small deterministic control plane at the harness/tool boundary with portable formats and locally inspectable evidence.

### 2.3 Colang lineage and pruning

Moore Colang derives its syntax and semantics from the Colang 2.x language of NVIDIA NeMo Guardrails, licensed under Apache-2.0. The repository records upstream references `develop` `7b101d48becbc26fcd3c43a886200bc418e8a09c` and `main` `036b11dee8659431e85c0a5b9b2a0ec22dca2301` (v0.25.0), retains the Apache-2.0 license, and carries `NOTICE` and `THIRD_PARTY_NOTICES.md` attribution (`[SHIPPED]`). Pruning is aggressive: `THIRD_PARTY_NOTICES.md` documents approximately **98% of the upstream repository excluded**, exceeding the stated >95% threshold. Excluded are the Python runtime, parser/transformer stack, Colang 1.0, LLM generation and embeddings, vector-store dependencies, guardrails servers, actions/integrations, tests, and model weights. No Python, weights, or upstream binaries enter `packages/colang`; the package declares zero runtime dependencies and passes static guards against execution, IO, and network tokens.

What remains is authoring-only: `machine`, optional closed `meta:`, `alphabet [...]`, `outputs [...]`, `flow`/`state` blocks with `output`, `kind`, `pause [...]`, and deterministic `match`/`loop` transitions with closed actions `none | log | trace | breakpoint`. Variables, expressions, guards, `if/else`, `send`/`emit`, concurrency decorators, filesystem `import`, arbitrary `execute ...`, and `mutate` fail closed. Stage 1 is `[SHIPPED]` in PR #110; Stage 2 (`thread`, `session orchestrator`, `subagent depth 1..8`, `@c4`, `@qual` in `packages/colang`, the `:4129` compile route, and a Hollow Shell authoring card) is `[IN REVIEW: PR #126]`.

### 2.4 Interchange formats and canonical identity

**Moore Colang (`.co`)** is the authoring surface. **`.sm` v0** (`application/sm+json`, `sm: "0.1"`) is canonical JSON with `extensions.moore`; it uses deterministic code-unit ordering and `smIdentity()` = SHA-256 of canonical text (`sm-filetype.ts`, `[SHIPPED]`). **W3C SCXML** is the vendor-neutral projection, using the standard SCXML namespace plus a `moore:` namespace for outputs, state kinds, labels, breakpoint tools, and actions (`scxml-definition.ts`, `[SHIPPED]`). Full lossless SCXML round-trip remains tracked under issue #85; `.sm` v0 is canonical and Moore metadata stays in `extensions.moore`. The `.sm` validator enforces required fields, allowed extension namespaces (`moore` only), forbidden executable keys, rejection of `on*` handlers and URL/UNC/device schemes, image-reference grammar, duplicate-member detection, and caps of 1 MiB, 1,000 states, 5,000 transitions, nesting depth 16, and 20,000 nodes, making `.sm` safe to round-trip through untrusted attachments without execution authority.

## 3 Architecture

### 3.1 Naming, scope, and status discipline

**Matter** is the umbrella brand; **Turing** is the flagship harness; **Moore Colang**, `.sm` v0, and W3C SCXML are the authoring and interchange languages; **Matter Framework / Matter Core** is the `@moore-automata/*` substrate; and **Moore Automaton** `[PROVISIONAL / TBD]` is the provisional working name of the local visual workbench. `[SHIPPED]` denotes behavior present in base `7fd8fc6` (merged PR #122); `[IN REVIEW: PR #126]` denotes the Stage 2 Colang worktree; `[IN REVIEW: #125]` denotes the graph-first shell commit on an unmerged branch; `[ROADMAP]` denotes tracked but unshipped work. The author list follows the exact attribution supplied for this draft; no affiliations or emails are asserted.

### 3.2 Workspace hierarchy and C4 zoom

Turing's workspace is structural, not conversational. A **Thread** is a zero-message container of `linked_projects` shown as top-bar tabs; switching Threads changes the active project collection and C4 ownership context. A **Session** is a Depth-0 node inside a Thread, and every Session is always an orchestrator (`depth: 0`, `isOrchestrator: true`). Nested subagent chains occupy depths `1..8`; a depth `k > 1` subagent requires a declared depth `k-1` parent in program validation, and automaton names encode chains as `harness-session:<harnessId>:<threadId>/<sessionId>:sub:<role1>:sub:<role2>`.

Four C4 abstractions (Context, Container, Component, Code) map across seven operational zoom layers:

| Layer | Zoom layer | C4 abstraction | Concept |
|---|---|---|---|
| 1 | Context | System Context | Ecosystem above the harness |
| 2 | Harness | Container | Agent runtime |
| 3 | Thread | Container Group | `linked_projects` workspace grouping |
| 4 | Session | Component | Depth-0 Orchestrator session |
| 5 | Subagent | Sub-Component | Nested subagent layer, depth `1..N` |
| 6 | Automaton | Component | Moore automaton with states, frames, forks, images |
| 7 | State | Code | State, output `λ(q)`, kind, breakpoint tools |

```mermaid
flowchart LR
  CTX["Context"] --> HAR["Harness"]
  HAR --> THR["Thread<br/>linked_projects"]
  THR --> SES["Depth-0 Session<br/>Orchestrator"]
  SES --> SUB["Subagent<br/>depth 1..8"]
  SUB --> AUT["Automaton"]
  AUT --> ST["State<br/>λ(q), kind, tools"]
```

`GET /api/c4/levels` and `/api/c4/tree` preserve five core levels (`context`, `harness`, `session`, `automaton`, `state`); `?mode=full` adds `thread` and `subagent` nodes and exposes seven `extendedLevels`. `POST /api/c4/navigate` moves one level up or down and returns the subtree, breadcrumb path, counts, and `conceptSwap`. The implementation parses automaton names into harness/thread/session/subagent coordinates (`c4-hierarchy.ts`, `[SHIPPED]`).

### 3.3 Service and surface topology

The runtime is local-first and loopback-bound. The debugger listens on `127.0.0.1:4129` or `::1`; other bind hosts are rejected with `ERR_NON_LOOPBACK_BIND`. The OpenCode sidecar listens on `127.0.0.1:4139`. The visual host is the **Hollow OpenCode 1–2 Panel Shell**, `data-shell="hollow"`, with `?panels=1|2` and `?legacy=1` as an escape hatch, using warm parchment `#F5F2EB`/`#FAF8F4` and warm dark study `#161513`/`#1E1C19`. That shell is `[SHIPPED]` (PR #90; frozen golden assets byte-identical). The open #125 branch (`ad675fae6a3c644cffa7e191c54fdf921615341c`) removes the session-list surface from the primary workspace, gives the Moore graph the full main area, and moves secondary tools to a collapsible right side panel; because it is not an ancestor of `7fd8fc6`, this placement is `[IN REVIEW: #125]`.

```mermaid
flowchart TB
  subgraph Local["Loopback surfaces"]
    SHELL["Hollow OpenCode Shell :4129"]
    CLI["CLI / MCP / hook bridges"]
    SIDE["OpenCode sidecar :4139"]
  end
  subgraph Core["Turing control plane"]
    DBG["Debugger :4129<br/>Bun HTTP + SQLite WAL"]
    REV["Symmetric reverse-drive"]
    GATE["Gates + step queue"]
    PROG["Program loader"]
    TM["Time machine + images"]
    C4["C4 + MCP"]
    LEDGER["Three-qual ledger"]
  end
  SHELL --> DBG
  CLI --> DBG
  CLI --> SIDE
  SIDE --> DBG
  DBG --> REV
  DBG --> GATE
  DBG --> PROG
  DBG --> TM
  DBG --> C4
  DBG --> LEDGER
```

`dispatchSymmetricCommand` handles status, compile, step, rewind, freeze, snapshot, fork, image, C4, simple-mode, control, breakpoint, step-queue, preset, hook, effects, port, session, probe, audit, CDP, stealth, UI, and canvas verbs. The same verb yields the same transition, persistence, and SSE broadcast whether originated by UI, CLI, MCP, or hook. Read-only verbs do not advance `causalCutSeq`; mutating verbs do and broadcast `state-sync`. SSE uses single-use 30-second tickets (`reverse-driver.ts`, `[SHIPPED]`).

### 3.4 Portable program pipeline

```mermaid
flowchart LR
  CO[".co<br/>Stage 1 [SHIPPED]<br/>Stage 2 [IN REVIEW: PR #126]"] --> SM[".sm v0 JSON<br/>canonical + SHA-256"]
  SCX["W3C SCXML<br/>moore: namespace"] --> SM
  SM --> PLAN["planHarnessProgram<br/>dry-run, zero writes"]
  PLAN --> LOAD["applyHarnessProgram<br/>automatons + gates + staging"]
  LOAD --> DB["SQLite WAL"]
  LOAD --> STAGE[".moore/backups<br/>rollback.json"]
```

`parseHarnessProgram` infers `.co`, `.sm`, or `.scxml`; validates through `importSmText`/`importSmDocument` or `validateScxmlDefinition`; and returns canonical `.sm`, identity, SCXML, definition, and topology. `planHarnessProgram` resolves targets, fallbacks, tool translations, config probes, planned staged plugins, and projected qual evaluation with zero writes. `applyHarnessProgram` compiles the primary automaton, creates per-harness orchestrator automatons named `harness-session:<harnessId>:<threadId>/<sessionId>`, creates subagent automatons encoding nested chains, mirrors breakpoint rules, and optionally stages additive plugins. `opencode.jsonc` is never overwritten; `.claude/settings.json`, `.codex/hooks.json`, `.codex/config.toml`, and `.agents/hooks.json` are backed up and merged additively; staging writes `.moore/backups/<backupId>/rollback.json`, restorable byte-for-byte (`harness-program-loader.ts`, `[SHIPPED]`).

### 3.5 Shell and graph-first direction

The shipped shell has no left sidebar and no stacked second top strip. Its top bar holds Thread tabs, Home/Search/New, panel toggles, Plugins, theme, command palette, and quality/qual affordances. The main workspace renders the pencil-hatched state graph, C4 breadcrumbs and layer controls, step/back/freeze/reset, outgoing events, time-travel, and transition/output tables. Secondary surfaces — Spec & API, OMC parity, hooks/breakpoints, CDP X-ray, forks/images, cost/quals, harness management — live in the collapsible inspector/side panel or desktop side panel. The #125 refactor (`[IN REVIEW: #125]`) removes the session-list surface so the graph occupies the primary workspace and secondary tools move to the right side panel.

## 4 Formal and Runtime Semantics

### 4.1 Moore transducer and deterministic validation

The core model is the Moore transducer

$$
M = (Q, \Sigma, \Gamma, \delta, \lambda, q_0), \qquad \delta : Q \times \Sigma \rightharpoonup Q,\ \lambda : Q \to \Gamma,
$$

with runtime extension $M_{\mathrm{ext}} = (Q, \Sigma, \Gamma, \delta, \lambda, q_0, F, B)$. After input word $w=\sigma_1\cdots\sigma_n$, the output sequence is $\lambda(q_0),\lambda(q_1),\ldots,\lambda(q_n)$ with $q_i=\delta(q_{i-1},\sigma_i)$; only the current state determines output. `validateStructuredDefinition()` (`packages/core-model/src/options.ts`) enforces determinism for `moore`, `mealy`, and `dfa`: duplicate `(from, event)` transitions require distinct guards, and identical `(from, event, guard)` triples are rejected. State IDs, kinds, outputs, events, guards, actions, and breakpoint tools must belong to enumerated option sets served by `GET /api/moore/options`, and an initial state must resolve. Moore Colang v0 is stricter: duplicate `(state, event)` fails with `E_NONDETERMINISTIC_EDGE`, guards are forbidden, exactly one `initial` state is required, and each state needs a non-empty output declared in `outputs [...]` (`packages/colang/src/verify.ts`, `[SHIPPED]`).

### 4.2 Liveness and bounded epoch traces

Let $R$ be reachable states, $A$ accepting states, and $U = Q \setminus R$. The verifier reports `unreachableStates` $=U$; `sinkStates` $= \{q\in R \mid q\notin A \land \mathrm{out}(q)=\varnothing\}$; `deadlockFree` $=(\mathrm{sinkStates}=\varnothing)$; `allReachable` $=(U=\varnothing)$; `selfLoops`; `productiveCycles` (reachable states on a cycle that can reach an accepting state); and `livelockCycles` (reachable cycles trapped outside the accepting-reachable region when an accepting state exists). Splitting the flags distinguishes dead code from legitimate Moore oscillators: `epoch-loop.co` tests both an accepting self-recursive workflow and a cyclic oscillator producing `ping, ping, ping, pong, ping, ping`. `stepSmEpochs()` is bounded to `MAX_EPOCH_STEPS = 1024`, rejects missing transitions, and records per-epoch from/to state, input, output, kind, action, and self-recursion. That bounded trace is the package's deterministic execution semantics, not an unbounded scheduler.

### 4.3 Moore Colang v0 and Stage 2 extensions

Stage 1 Colang v0 is an LL(1), indentation-scoped language (2- or 4-space indentation; tabs rejected) with one machine per file and a closed grammar: optional `meta:`, `alphabet [...]`, `outputs [...]`, `flow`/`state` blocks containing `output`, `kind initial|normal|accept|gate|error`, `pause [...]`, and deterministic `match`/`loop` transitions with `execute none|log|trace|breakpoint`. The lexer/parser rejects `$`, `=`, `!`, `<`, `>`, `...`, and `@` with explicit errors: `E_TURING_LOOP` (`while`, `for`, `repeat`, `use`, `until`, `break`, `continue`), `E_COLANG_V1_AMBIGUOUS` (`define`, `await`, `activate`, `parallel`, `spawn`, `if`/`else`/`when`, `send`/`emit`, `start`/`stop`, `goto`, variables), `E_FORBIDDEN_EXEC` (`import`, forbidden keys, prototype keys, `on*` handlers, URL/UNC/device paths, non-closed actions), and `E_SIZE_CAP` at 262,144 bytes, 256 states, 2,048 transitions, indent depth 4, and bounded token/string lengths (`packages/colang/src/`, `[SHIPPED]`).

Stage 2 (`[IN REVIEW: PR #126]`, branch `dev-feat-colang-extensions-shell`, issue #107) adds `thread <id> linked [<relative paths>]`, `session orchestrator <id> harness <family>`, `subagent <role> depth <1..8> trigger <event> [harness <family>]`, `@c4(...)`, and `@qual(<id>, max_cost_usd=..., max_ms=..., min_score=...)` to the official compiler. It rejects sessions without `orchestrator` (`E_SESSION_ORCHESTRATOR_REQUIRED`), orphan subagents (`E_ORPHAN_SUBAGENT`), contradictory C4 declarations (`E_C4_CONFLICT`), non-catalog or underscore quality IDs (`E_INVALID_QUAL`), and traversal/absolute/UNC/URL paths in `linked [...]`. Emitted `extensions.moore` is allowlisted to `outputAlphabet`, `meta`, `stateMeta`, `thread`, `session`, `c4`, and `quals`. The Stage 2 route `POST /api/automaton/compile-colang` adds dry-run and live compilation, a 256 KiB streaming cap, redacted error echoes, and `compile.colang` persistence — all `[IN REVIEW: PR #126]`, not in base `7fd8fc6`.

### 4.4 Lowering to `.sm` v0 and SCXML

Every accepted program lowers to canonical `.sm`: states sorted by id, events sorted, transitions sorted by `(from, event, to)`, extension keys deterministic, and `smIdentity()` = SHA-256 of the canonical compact JSON. The emitter moves `gate`/`error` kinds and `pause [...]` tools into `extensions.moore.stateMeta[id]`, keeping `.sm` kinds `initial | normal | accept`; the importer restores runtime kinds and tools. `validateSmDocument()` recursively rejects forbidden executable keys, handler keys, URL/UNC/device values, duplicate members, oversized input, and structural violations. W3C SCXML export maps states, final states, transitions, events, guards, actions, breakpoint flags, and tools to SCXML plus `moore:` attributes (`moore:name`, `moore:machineKind`, `moore:kind`, `moore:output`, `moore:label`, `moore:description`, `moore:breakpointTools`, `moore:action`, `moore:breakpoint`). The parser accepts nested states, an initial pseudo-state, eventless transitions as `advance`, and `onentry` output assignments. Lossless SCXML round-trip remains open (#85).

### 4.5 Gate semantics: stealth fail-open versus live fail-closed

The gate is the security-critical boundary. Given a hook event, tool name/input, active rule, stealth flag, and blocking flag, the harness debug service returns a decision to the bridge:

1. **Rule matching.** Rules match tool names by regex (cap 256 characters; nested-quantifier ReDoS patterns rejected) with actions `pause`, `allow`, `deny`, or `mutate`. Static programs and `.sm` forbid `mutate`; program gates are limited to `pause` and `deny`. Interactive `mutate` is operator-only on loopback `:4129` with bearer authorization; the browser specimen models this as "Simulate :4129 Operator Mutate". Gate decisions in the specimen are Approve, Deny, Stealth (`{"continue":true}`), and OperatorMutate.
2. **Stealth mode (fail-open).** With stealth enabled, `step.pauseAndWait`, `step.wait`, and blocking gates park the break in SQLite with `background: true` and return immediately. Bridges emit exactly `{"continue":true}`, with no break ID, stop reason, mutation, or warning. If the debugger is unreachable, stealth bridges fail open. `POST /api/simple-mode/proof` runs six checks verifying simple mode, stealth, parked break, provider-visible output exactly `{"continue":true}`, empty leaked fields, and cleanup.
3. **Live blocking mode (fail-closed).** With stealth disabled and a gate event (or matching rule with `blocking: true`), the service parks a break in `InteractiveStepQueue` and awaits resolution. The default timeout is 25,000 ms (adapter default), clamped to 50–240,000 ms. Approve yields `{"continue":true}`, deny yields `{"continue":false,"stopReason":"..."}`, and mutate yields `{"continue":true,"updatedInput":{...}}` merging the operator's change over the original input. Timeout or abort resolves as `deny` with a fail-closed note. Bridges fail closed in blocking mode on malformed JSON, missing event or session IDs, or non-OK HTTP responses.
4. **Non-blocking observation.** With `blocking: false` and no rule gate, `PreToolUse` can park a background break (`step.pause`) and return `{"continue":true}` while still stepping the session automaton. Stealth differs by hiding control fields and guaranteeing provider-stream invisibility; ordinary observation may return a break ID.

For stealth state $S\in\{\text{stealth},\text{live}\}$ and gate event $E$:

$$
R = \begin{cases}
\{\text{"continue"}:\text{true}\} & S=\text{stealth},\\
\text{decision}(b) & S=\text{live},\ b\text{ resolved before timeout},\\
\{\text{"continue"}:\text{false},\text{"stopReason"}:\text{timeout}\} & S=\text{live},\ b\text{ times out}.
\end{cases}
$$

The threat model is bounded: stealth guarantees provider-stream invisibility of control fields, not OS-level secrecy. An agent with unrestricted local shell access can inspect `127.0.0.1:4129`, dotfiles, or the token file unless sandboxed.

### 4.6 Causal cuts, forks, replay, and state images

Every mutating symmetric command increments a persistent monotonic `causalCutSeq` in SQLite (`debugger_meta` and spans); read-only verbs reuse the current value. This gives a total local order over frames, spans, hook evaluations, and gate resolutions, not a distributed vector clock. A snapshot (`frz-...`) freezes the automaton and records structure, frames, current state, step count, and a SHA-256 state hash over `{currentState, stepCount, frameTransitions}`. A fork (`fork-...`) imports the structure into a fresh automaton, replays transitions to the frozen point, creates a child snapshot, registers lineage (`parentForkId`, `parentSnapshotId`, `rootAutomatonId`), and leaves the branch unfrozen. `diffForks`/`diffBranches` report the first diverging step and identical-history status.

`replayVerify` imports a snapshot into an ephemeral `:memory:` SQLite store and replays recorded frames without touching the live database, recomputing the state hash and reporting `stateHashMatch` and final state. It replays recorded events and target states rather than re-invoking a model, so it verifies state-machine and frame determinism, not LLM token reproducibility. In `forking-ab-hypothesis`, `try_strategy_a` and `try_strategy_b` diverge from `SNAPSHOT_FROZEN`; the accepted branch reaches `WINNER_PROMOTED`, the rejected branch `HYPOTHESIS_REJECTED`, and replay verifies the winner's hash.

`StateImageStore` checkpoints are content-addressed into three SHA-256 layers: `config` (state graph, outputs, transitions, Mermaid, liveness), `state` (`currentState`, `stepCount`, `frozen`), and `frames` (ordered trace). The root digest hashes the layer digests and yields `img-<12-hex>`; identical layers are deduplicated in `state_image_layers`. `inspectImage` recomputes digests, `exportImage` emits portable JSON, `importImage` fails closed on digest mismatch, and `reloadImage` restores the automaton, current state, frames, and frozen flag in place or as a new automaton (`state-image-store.ts`, `automaton-time-machine.ts`, `[SHIPPED]`).

### 4.7 Three-qual ledger

The evaluation axes are exactly three frozen qualities in `packages/core-model/src/options.ts`: `objective-quality` (direction `higher`, unit `score`, default cap 100), `time-to-delivery` (`lower`, `ms`, default cap 300,000), and `cost` (`lower`, `usd`, default cap 2). There is no fourth axis. `validateQualTargets()` accepts an active qual and optional finite bounds (`maxCostUsd`, `maxDurationMs`, `minQualityScore`), rejecting unknown IDs or malformed numbers. `SessionQualLedger` persists per-session selections and usage (tokens in/out, cost, duration, quality score, status), totals, remaining budget, and ceiling breaches. `EvalRunnerBridge` runs a contained eval runner only when `MOORE_EVALS_REPO` exists, the requested directory realpath stays inside it, the qual is in the catalog, and the base URL is loopback `http://127.0.0.1|localhost|[::1]:<port>`; it enforces a single-run mutex, clamps timeouts to 600 seconds, bounds stdout/stderr to 20,000 characters, and ingests the scorecard. Program-level `evaluateProgramQuals()` is a deterministic metadata projection, not an empirical benchmark: it sums per-state cost/latency metadata (or frame context values) and assigns objective score 1.0 for accepting/unmeasured programs, 0.35 for error states, and 0.85 otherwise. This heuristic serves dry-run budget gates but is not a measured quality metric.

### 4.8 C4 navigation semantics

`buildC4Tree()` creates a root, eight context nodes (Oh My OpenAgent, OpenCode, Claude Code, Codex, Antigravity, OpenClaw and Hermes extension slots, Local/Other), harness nodes from the adapter registry, thread nodes in `full` mode, session nodes with `depth: 0` and `isOrchestrator: true`, subagent nodes with depth `i+1`, automaton nodes, and state nodes annotated with `current`, `output`, `kind`, and `breakpointTools`. `navigateC4()` moves up to a parent or down to a selected/first child, never above root, and returns the subtree, breadcrumb path, counts, and `conceptSwap`. Default mode preserves the five-level contract; `mode: "full"` or any thread/subagent node ID switches to the seven-layer view.

## 5 Implementation

### 5.1 Packages and persistence

The monorepo contains `packages/core-model` (catalog, profiles, options, redaction), `packages/colang` (zero-dependency compiler), `packages/debugger/debugger-service` (HTTP service, UI host, loader, stores), `packages/plugin` (OpenCode sidecar/plugin), `packages/desktop-panel`, `packages/orchestrators-backlog`, `packages/installer-core`, and `dev/mount`. `release-manifest.json` defines a lockstep core train and independent SemVer for plugins/panels; version sync and hygiene scans run in CI. The debugger uses Bun SQLite with WAL, `busy_timeout`, `synchronous=NORMAL`, and `wal_autocheckpoint=256`. One shared handle is used by `DebuggerRepository`, `ClaudeStepDebugger`, `AutomatonDebuggerStore`, `AutomatonTimeMachine`, `InteractiveStepQueue`, `StateImageStore`, and `SessionQualLedger`, avoiding multiple uncheckpointed WAL writers. Storage is local; there is no hosted multi-tenant or remote-database assumption.

### 5.2 HTTP, CLI, MCP, and hook entry points

The service exposes health/federation, harness discovery/probe/attach/detach, hook audit/dry-run/profile, CDP X-ray/diff, breakpoint commands/CRUD, step ingest/spans/queue/pause/resume, automaton compile/step/time-travel/freeze/snapshot/fork/replay/diff, `.sm`/SCXML import/export, `.co` compile (PR #126), program plan/load, forks, images, C4, simple mode, control icons, qual selection, evals, stealth, sessions/panels, and moore catalog/options/capabilities/manifest routes. Many wrap `handleAutomatonAndOmcRoutes()` and the symmetric dispatcher. The CLI and stdio MCP server (`moore_c4_levels`, `moore_c4_tree`, `moore_c4_navigate`, `moore_hook_event`, `moore_reverse_dispatch`) call the same endpoints. Hook bridges (`harness-debug-bridge.mjs`, `claude-reverse-hook.mjs`) are standalone Bun/Node-compatible ES modules that read the local token, forward `/breakpoint` commands only at prompt start, and translate hook JSON into events or gate decisions.

### 5.3 Security and privacy implementation

Security is defense in depth and explicitly bounded:

- **Locality:** non-loopback bind hosts are rejected; a loopback `Host` header is required; non-loopback `Origin` is rejected on mutating requests and sensitive GETs; only canonical loopback CORS origins are echoed. The sidecar applies the same checks and caps bodies at 256 KiB.
- **Authentication:** a 32-byte random session token (256 bits, 64 hex chars) is generated at startup, written with mode `0600`, and required as `Authorization: Bearer` for every non-GET/HEAD/OPTIONS request; verification uses SHA-256 digests and `timingSafeEqual`. SSE uses single-use 30-second tickets. `/api/health` omits the SQLite path and wildcard CORS.
- **Content and assets:** HTML carries a CSP with `default-src 'self'`, `script-src 'self'`, `object-src 'none'`, and loopback connect/frame sources; livestream uses a per-response script nonce. The paper does not claim strict `default-src 'none'` because `style-src` permits `'unsafe-inline'`. `/assets/*` validates traversal and symlink escape.
- **Hook policy:** `assertAllowedHookCommand()` permits only audited workspace hook commands or allowlisted script runners (`bun`, `node`, `deno`, `tsx`, Python) invoking a script inside the workspace root; shell metacharacters, dangerous runner flags (`-e`, `--eval`, `-c`, `--require`, `--import`, preload/loader flags), blocked env overrides (`PATH`, `LD_PRELOAD`, `NODE_OPTIONS`, `BASH_ENV`), and paths outside the workspace are rejected.
- **Static program safety:** `.sm`, `.scxml`, and `.co` reject executable keys, `on*` handlers, prototype keys, URL/UNC/device schemes, XXE `DOCTYPE`/`ENTITY` payloads, static `mutate`, and Turing loops; emitted `.sm` is rescanned. Workspace staging refuses filesystem root, home, and global harness config directories; it backs up before patching and writes a rollback manifest.
- **Redaction:** `redactSecrets()` (`packages/core-model/src/redact-secrets.ts`) is a pure, stateless, strict-`O(n)` pass for provider keys, GitHub/AWS/Atlassian/Google credentials, JWTs, bearer/basic headers, URL credentials, query-string secrets (including percent-encoded forms), and closed/unclosed PEM blocks. A mirrored plugin implementation redacts `events.ndjson` records and `textPreview` before writing. Redaction is idempotent and tested on a 64 KiB adversarial input.
- **Local defaults:** the sidecar defaults `sidecarHost` to `127.0.0.1`, `MOORE_PUBLISH` to `local`, and screenshots to disabled; CI sets `DO_NOT_TRACK=1`; hygiene rules exclude secrets and personal paths.

### 5.4 Harness parity and staging

Parity is tiered honestly:

| Tier | Harnesses | Implementation | Status |
|---|---|---|---|
| Flagship | Turing | Threads, Depth-0 Orchestrators, nested subagents, C4, `:4129` shell | `[SHIPPED]`; no runnable `--target turing` snippet yet |
| Verified live hook & gate bridge | Antigravity, Claude Code, Codex, OpenCode | Hook mappings, blocking gates, tool translation, additive staging/validation, rollback | `[SHIPPED]` (merged PR #114) |
| Capability profiles (alias-routed) | OMC, OMA, OMX, Oh My Open Claude Desktop | Object/feature profiles and alias routing via claude/opencode/codex | `[SHIPPED]` |
| Portable spec / adapter roadmap | Pi, Gemini CLI, Cursor, Windsurf, Aider, Goose, Cline, Copilot CLI, Qwen Code, OpenHands, Crush, Amp, Devin, Continue CLI, Kilo, Roo | `.sm`/SCXML export only; no live hook adapter | `[ROADMAP]` |

For verified bridges, staging creates a self-contained plugin under `<workspace>/.moore/staged-plugins/` with additive lifecycle entries. Antigravity maps `Bash → run_command`, `Write → write_file`, `Edit → edit_file`, `MultiEdit → replace_file_content`, `Read → read_file`, `Glob → find_by_name`, `Grep → grep_search`, and `Task → invoke_subagent`; OpenCode maps to lowercase names; Claude and Codex keep native names. Existing plugins, MCP servers, permissions, JSONC/TOML comments, and other settings are preserved; malformed Codex hooks are left untouched and reported; `[features] hooks = false` is updated to `true` in place. The PoC script (`run-program-poc.mjs`) boots an ephemeral `127.0.0.1:0` server, stages and validates `moore-agy` and the bundled Codex starter, fires an Antigravity hook step, creates an empty sandboxed zero-telemetry `CLAUDE_CONFIG_DIR`, validates `moore-harness-bridge`, exercises a blocking `PreToolUse(Bash)` gate, and verifies via SHA-256 that the real `~/.claude/settings.json` is untouched. External CLI checks are skipped with a reason when binaries or credentials are absent.

### 5.5 Hollow shell and frozen golden assets

The shell is additive alongside a frozen Release 1.0 golden UI. `canvas-svg.js`, `styles.css` lines 1–691, `renderMooreTables()`, and `index.html` are hash-guarded; `hollow-shell.css`, `hollow-shell.js`, and `hollow-canvas.js` are served under `/assets/*`. `hollow-canvas.js` lifts labels above nodes, applies deterministic 2D bounding-box separation for edge pills, and computes spacing-aware positions for arbitrary state counts; E2E checks zero overlaps and zero pill ellipsis truncations across presets. The shell uses warm parchment and warm dark study, `42°` hatch fills, `1px` hairlines, subtle dot grids, `180ms` reduced-motion-aware motion, and documented WCAG 2.2 AA contrast tokens. The #125 branch (`[IN REVIEW: #125]`) further removes the session-list surface from the main workspace.

## 6 Evaluation and Evidence

### 6.1 Evidence policy

This draft reports no benchmark scores, latency percentiles, token savings, conversion rates, or controlled human-study outcomes; none were measured. Evidence consists of repository artifacts encoding executable checks, verification runs executed in the analyzed worktree, and inspectable program/test fixtures. Planned work and unmeasured claims are labeled explicitly.

### 6.2 Verification runs and static guards

On 2026-12-21 in worktree `7fd8fc6`, the following commands were run:

- `bun test packages/core-model/tests packages/colang/tests`: **55 passed, 0 failed, 3,138 `expect()` calls** across 8 files. Coverage includes 77 core objects across 9 models with zero bidirectional asymmetries, Moore 6-tuple and determinism validation, structured-definition combinatorial matrices, frozen three-qual invariants, secret redaction and linear-time PEM handling, valid and adversarial Colang fixtures, epoch traces, liveness splits, `.sm` validation, Colang/`sm-filetype` parity, zero-dependency/zero-IO static guards, and license/notice/third-party attribution checks.
- Selected debugger suites (`harness-program-loader`, `stealth-mode`, `c4-levels`, `state-imaging`, `fork-orchestration`, `simple-mode`, `security-p0`, `sm-import-export`, `state-definition`): **48 passed, 0 failed, 1,272 `expect()` calls** across 9 files. These cover dry-run planning, apply/rollback staging, `.sm`/`.scxml`/`.co` parsing, C4 navigation and MCP, fork/lineage/diff, SHA-256 replay, state-image dedupe/export/import/reload, stealth and live gates, non-detection proof, loopback bind rejection, 256-bit bearer enforcement, CSP, SSE tickets, hook command allowlists, and `.sm` RCE rejection.
- `bun scripts/ci/golden-ui-guard.mjs --mode structural`: **5/5 checks passed** in the default baseline profile, with all four frozen baseline hashes matching.
- `bun scripts/ci/golden-ui-guard.mjs --mode structural --profile hollow-shell`: **7/8 checks passed**. Structural anchors, embed modes, warm parchment/dark-study tokens, hollow-shell markers, C4 controls, and frozen hashes passed. The `hollow-shell-no-cold-defaults` check failed due to residual cold-slate tokens in `debugger-service/server.ts` (favicon), `debugger-service/src/livestream-hub.ts`, and `orchestrators-backlog/ui/styles.css`. CI invokes the guard without `--profile hollow-shell`, so this stricter cross-package scan is not enforced by default CI.

The repository also contains a combinatorial Playwright E2E suite (`tests/e2e/combinatorial-e2e.mjs`) wired into `.github/workflows/ci.yml` and a hermetic PoC verifier (`run-program-poc.mjs`). Those were not executed for this draft and are described as artifacts below rather than claimed as run results.

### 6.3 Golden UI structural guard

`scripts/ci/golden-ui-guard.mjs` is a dual-mode guard. Structural mode checks 29 required `data-testid` anchors, the `automaton-svg` anchor and nine canvas symbols, five app symbols including balanced `renderMooreTables()`, four `?embed=` modes (`visual-canvas`, `tables`, `inspector`, `canvas-stage`), and canonical SHA-256 hashes for `canvas-svg.js`, `styles.css:1-691`, `renderMooreTables()`, and `index.html`. Strict mode enforces exact baseline hashes and 100% `[data-embed=]` scoping after line 691. The hollow-shell profile checks zero cold-slate defaults across debugger, livestream, orchestrators-backlog UI, and desktop panel files; warm beige/dark tokens; pencil/hatch markers; shell markers; and interactive C4 controls.

### 6.4 Combinatorial Playwright E2E suite

`tests/e2e/combinatorial-e2e.mjs` runs an isolated loopback debugger with a generated bearer token and a loopback route guard that fails on external requests. Its matrix includes 5 viewports × 2 themes (`390×844`, `1024×768`, `1280×800`, `1440×900`, `1920×1080`; light/dark) checking zero external requests, zero console/page errors, zero failed requests, zero broken images, no horizontal overflow, SVG counts, table row/header-overlap checks, liveness/state badges, tab switching, and luminance; 4 embed modes × 3 viewports × 2 themes; a preset collision matrix for SVG nodes, pills, labels, badges, and breakpoint chips; interactive flows (Hollow shell probe, C4 click-down/layer-up breadcrumb transitions, panel toggles, node drag, command palette, canvas style, add-state dialog, slash breakpoints, simple-mode/stealth proof, `.sm` export/import SHA-256 round-trip, SCXML export, cross-origin rejection); backend API checks (C4 levels, attach/navigation, qual catalog, control icons, capabilities, forks, images, object manifest, malicious `.sm` rejection); and isolated orchestration panel viewports. It is matrix-driven regression coverage, not a statistical performance evaluation; its existence and checks are `[SHIPPED]`, but its pass status was not measured here.

### 6.5 PoC programs and hermetic verifier

`examples/programs/` contains standalone workflows: `ralph-qa-gate`, `multi-harness-orchestrator`, `forking-ab-hypothesis`, `live-debugging-breakpoints`, `stealth-reverse-drive`, `stealth-audit-workflow`, and `cost-evals-quals-gate`. Each `.co` example has a `.sm` or `.scxml` counterpart, and `harness-program-loader.test.ts` asserts that every bundled program parses, lowers to valid `.sm`, and contains no forbidden self-reference or guard/send/concurrency tokens. `run-program-poc.mjs` boots an ephemeral `127.0.0.1:0` server and attempts Antigravity/Codex plugin staging and strict validation with a live Antigravity hook; an empty sandboxed zero-telemetry Claude Code project with `claude plugin validate --strict` and a live blocking `PreToolUse(Bash)` gate round trip; fork/replay/state-image inspection and export digest verification; stealth-versus-live behavior; cost-eval stepping; and optional media capture. It skips external CLI steps when binaries or credentials are missing and verifies host config files are untouched via SHA-256. These are repository artifacts; the paper does not claim the PoC was executed here.

### 6.6 Verified versus planned

Verified here: core/Colang unit suites (55 tests, 3,138 expects), selected debugger suites (48 tests, 1,272 expects), frozen golden hashes, structural shell anchors, loopback/bearer/origin security tests, stealth/live gate behavior, state-image and fork/replay mechanisms, and the three-qual catalog/ledger. Not verified here: E2E browser execution, live Antigravity/Claude/Codex/OpenCode runs, the full debugger suite, Windows runs, sustained multi-process soak, end-to-end cost/latency measurements, and human usability studies. In review or planned: Stage 2 Colang (PR #126), graph-first shell (#125), lossless SCXML round-trip (#85), harness marketplace/installer/provisioning/cost-workbench work (#67–#72), and unsupported-harness adapters. Explicitly not claimed: that deterministic control makes an LLM deterministic; that `evaluateProgramQuals()` measures empirical quality; that stealth hides local files from an unrestricted OS agent; or that Turing demonstrates benchmark superiority.

## 7 Limitations, Threats to Validity, and Open Risks

**Single-machine local scope.** The service, SQLite WAL stores, causal-cut sequence, and gate queue target one local machine. There is no distributed consensus, multi-tenant isolation, or remote worker protocol; `causalCutSeq` is a local monotonic counter, not a distributed logical clock. Concurrent writers rely on WAL, busy timeouts, and single-handle discipline. CI runs Ubuntu and Windows unit jobs, but no sustained multi-process soak is reported here.

**Small-technology preview.** The repository is an early prototype with hard limits: `.co` inputs cap at 256 KiB, 256 states, 2,048 transitions, indent depth 4, and 1,024 epoch steps; `.sm` caps at 1 MiB, 1,000 states, 5,000 transitions, nesting depth 16, and 20,000 nodes; step waits default to 25,000 ms and clamp at 240,000 ms. UI and E2E suites exercise presets and viewports, not large fleets or long-running repositories. The `orchestrators-backlog` panel has its own build/tests not included in the 55 + 48 runs above.

**No controlled human study or benchmark.** There is no randomized or controlled evaluation of developer productivity, review quality, error rates, or operational cost. The three-qual ledger records usage and bounds, and `evaluateProgramQuals()` projects budgets deterministically, but neither substitutes for controlled measurement. Quantitative performance, savings, or accuracy claims are intentionally absent.

**Provisional naming.** "Moore Automaton" `[PROVISIONAL / TBD]` is a working internal/technical name for the `:4129` workbench; consumer naming is not finalized. Existing package names, TypeScript symbols, routes, and CLI verbs remain stable while public prose leads with Matter, Turing, and Moore Colang. Readers should treat the workbench name as provisional.

**Unmerged Stage 2 and graph-first changes.** PR #126 is open at base `7fd8fc6`; its Stage 2 Colang extensions, `POST /api/automaton/compile-colang`, format-registry entry, and Hollow Shell authoring card are not in the base. The #125 graph-first commit (`ad675fae...`) is also on an unmerged branch. The PR #126 spec describes its branch state as shipped and lists conformance fixtures for orphan subagents, C4 conflicts, depth/layer bounds, and qual forms; those checks were read, not executed here.

**Residual shell-guard failure and CI gap.** The hollow-shell profile passes 7/8 checks here. The failure is the cross-package cold-slate scan, which flags the `server.ts` favicon colors, `livestream-hub.ts` colors, and two tokens in `orchestrators-backlog/ui/styles.css`. Default CI uses the baseline profile, so the stricter check is not enforced. This is a concrete gap between documentation claims of zero cold-slate leaks and the tree, and should be fixed or the claim narrowed.

**Stealth threat model and CSP.** Stealth guarantees only that harness-visible hook output is `{"continue":true}` without control fields; an agent with unrestricted local OS access can inspect loopback ports, token files, or dotfiles. The service CSP allows `'unsafe-inline'` in `style-src` (while `script-src` is `'self'` and livestream uses a nonce), so no strict `default-src 'none'` claim is made. Loopback binding reduces remote exposure but does not protect against a malicious local process.

**Process and review history.** The architecture document records that early PRs #37–#51 (Letters F, H1, G, J) were merged with zero reviews and no CI workflow; later work added root CI, a Golden UI guard, combinatorial E2E, and privacy fixes (PRs #88–#92, #98/#112, #104, #108, #110, #111, #113, #114, #117, #119, #120, #122). Older claims should not be treated as independently reviewed. The repository now has formal-docs drift checks, hygiene/version checks, and CI matrices, and docs flag launch-gate items and open issues (#83, #84, #85, #67–#72). This draft cannot certify that every quality/launch gate has independent review or that every status table matches branch reality; the guard finding is an example of drift to resolve before publication.

**Cross-harness parity and replay bounds.** Only Antigravity, Claude Code, Codex, and OpenCode are verified live hook/gate bridges. The Oh My family has capability profiles and alias routing, not separate live adapters; unsupported harnesses are roadmap-only. Even verified bridges depend on harness hook contracts and configs, and Turing lacks a runnable `--target turing` snippet. Tool translation covers a fixed catalog; arbitrary MCP names or vendor semantics may need new adapters. PoC external checks are skipped when binaries or credentials are missing. Deterministic replay verifies recorded state-machine frames and events; model sampling, network responses, clocks, filesystems, and tool side effects are captured as inputs, not reproduced. Guards exist in `M_ext` and SCXML but not in guardless `.co` v0; SCXML round-trip is not yet lossless for all Moore metadata (#85).

## 8 Roadmap and Conclusion

### 8.1 Roadmap

1. **Merge or resolve PR #126** `[IN REVIEW: PR #126]`: Stage 2 Colang multi-harness extensions, `compile.colang` verb and route, `.sm` extension pass-through, format registry, Hollow Shell authoring card, and conformance/security tests.
2. **Resolve #125** `[IN REVIEW: #125]`: land or revise graph-first shell placement so the graph occupies the primary workspace and secondary tools sit in a collapsible side panel; align guards and docs.
3. **Close the shell-guard gap** `[ROADMAP]`: eliminate or explicitly scope residual cold-slate tokens in `server.ts`, `livestream-hub.ts`, and `orchestrators-backlog/ui/styles.css`, and decide whether CI should run the hollow-shell profile by default.
4. **Complete SCXML/Moore round-trip (#85)** `[ROADMAP]`: reconcile the `moore:` namespace and lossless metadata projection for state kinds, breakpoint tools, topology, and qual metadata.
5. **Harness convergence and provisioning (#67–#72, #86)** `[ROADMAP]`: expand verified adapters and marketplaces, cross-OS installers wrapping the shared provisioning core, central diff/apply/rollback, and the Cost/Qual Workbench.
6. **Privacy and launch-gate closure (#83, #84, residual gates)** `[ROADMAP]`: finish documented gates, keep default-local publishing and redaction invariants under test, and reconcile status docs with branch reality.
7. **Independent evaluation** `[ROADMAP]`: run the full combinatorial E2E matrix, hermetic PoC on supported OSes/harnesses, sustained local soak tests, and controlled user studies or external benchmarks before quantitative claims.

### 8.2 Conclusion

Turing places a finite, deterministic control plane between autonomous coding-agent harnesses and their tool side effects, and makes the artifacts of that control portable, inspectable, and replayable. The repository implements the mechanism: a validated Moore transducer and extended runtime model, a pruned Apache-2.0 Colang lineage excluding >95% (approximately 98%) of upstream, a `.co → .sm v0 → W3C SCXML` pipeline with SHA-256 identity, symmetric reverse-drive, fail-open stealth versus fail-closed live gates, breakpoint-time redefinition, forks and state images, a seven-layer C4 hierarchy, a three-axis quality ledger, loopback-only security and `O(n)` redaction, and honestly tiered harness parity. The strongest evidence is executable: 55 core/Colang tests and 48 selected debugger tests passed with zero failures, frozen golden hashes match, and structural shell checks pass. The limits are equally concrete: Stage 2 Colang and graph-first shell changes are unmerged, the workbench name is provisional, the shell cold-slate guard has a real cross-package failure, and no controlled human or benchmark evaluation exists. Those limits define the work needed to turn a deterministic control prototype into a validated, broadly adopted harness.

## References

1. Agentic-Resources, *moore-automata* repository (base commit `7fd8fc6378a85e59b7a854e116ec05e1166225f1`). https://github.com/Agentic-Resources/moore-automata
2. *Brand Architecture & Website Direction — Matter*, `docs/branding.md`, issue #115. https://github.com/Agentic-Resources/moore-automata/blob/7fd8fc6378a85e59b7a854e116ec05e1166225f1/docs/branding.md
3. *Hollow OpenCode 1–2 Panel Web Host, Interactive C4 Drill & Letters L–Q Architecture*, `docs/architecture-hollow-opencode-c4.md`. https://github.com/Agentic-Resources/moore-automata/blob/7fd8fc6378a85e59b7a854e116ec05e1166225f1/docs/architecture-hollow-opencode-c4.md
4. *Glossary — locked terminology*, `docs/glossary.md`. https://github.com/Agentic-Resources/moore-automata/blob/7fd8fc6378a85e59b7a854e116ec05e1166225f1/docs/glossary.md
5. *Release Pattern, Scoped Versioning, CI Gate & Rollback Strategy*, `docs/release-strategy.md`. https://github.com/Agentic-Resources/moore-automata/blob/7fd8fc6378a85e59b7a854e116ec05e1166225f1/docs/release-strategy.md
6. *Grounded Marketing, Brand Identity & Positioning Strategy*, `docs/marketing-and-positioning.md`. https://github.com/Agentic-Resources/moore-automata/blob/7fd8fc6378a85e59b7a854e116ec05e1166225f1/docs/marketing-and-positioning.md
7. *Repository README*, `README.md`. https://github.com/Agentic-Resources/moore-automata/blob/7fd8fc6378a85e59b7a854e116ec05e1166225f1/README.md
8. *Core objects, enumerated options, harness capabilities, redaction*, `packages/core-model/src/`. https://github.com/Agentic-Resources/moore-automata/tree/7fd8fc6378a85e59b7a854e116ec05e1166225f1/packages/core-model/src
9. *Moore Colang compiler and verifier*, `packages/colang/src/`. https://github.com/Agentic-Resources/moore-automata/tree/7fd8fc6378a85e59b7a854e116ec05e1166225f1/packages/colang/src
10. *Colang lineage, license, and pruning*, `packages/colang/NOTICE`, `THIRD_PARTY_NOTICES.md`, `LICENSE`. https://github.com/Agentic-Resources/moore-automata/tree/7fd8fc6378a85e59b7a854e116ec05e1166225f1/packages/colang
11. *Debugger service runtime and program loader*, `packages/debugger/debugger-service/src/`. https://github.com/Agentic-Resources/moore-automata/tree/7fd8fc6378a85e59b7a854e116ec05e1166225f1/packages/debugger/debugger-service/src
12. *HTTP service, hook bridges, and MCP server*, `packages/debugger/debugger-service/server.ts` and `hooks/`. https://github.com/Agentic-Resources/moore-automata/tree/7fd8fc6378a85e59b7a854e116ec05e1166225f1/packages/debugger/debugger-service
13. *OpenCode plugin, sidecar, and privacy defaults*, `packages/plugin/`. https://github.com/Agentic-Resources/moore-automata/tree/7fd8fc6378a85e59b7a854e116ec05e1166225f1/packages/plugin
14. *Tests, E2E, guards, PoC, and CI*, `packages/*/tests`, `tests/e2e/combinatorial-e2e.mjs`, `scripts/ci/golden-ui-guard.mjs`, `.github/workflows/ci.yml`, `packages/debugger/debugger-service/scripts/run-program-poc.mjs`. https://github.com/Agentic-Resources/moore-automata/tree/7fd8fc6378a85e59b7a854e116ec05e1166225f1
15. *Portable examples*, `examples/programs/`. https://github.com/Agentic-Resources/moore-automata/tree/7fd8fc6378a85e59b7a854e116ec05e1166225f1/examples/programs
16. *User Mastery Guide*, `docs/guide/01..05`. https://github.com/Agentic-Resources/moore-automata/tree/7fd8fc6378a85e59b7a854e116ec05e1166225f1/docs/guide
17. *PR #126 — Stage 2 multi-harness extensions, `:4129` compile-colang, Hollow Shell Author Card (#107)*. https://github.com/Agentic-Resources/moore-automata/pull/126
18. *Graph-first shell commit referenced as #125*. https://github.com/Agentic-Resources/moore-automata/commit/ad675fae6a3c644cffa7e191c54fdf921615341c
19. *PR #114 — Portable loader, safe staging, PoC and guides*. https://github.com/Agentic-Resources/moore-automata/pull/114
20. *PR #116 — Matter/Turing brand architecture*. https://github.com/Agentic-Resources/moore-automata/pull/116
21. *Issue #115 — Brand and naming policy*. https://github.com/Agentic-Resources/moore-automata/issues/115
22. *PR #122 — Core formal verifier and documentation drift gate*. https://github.com/Agentic-Resources/moore-automata/pull/122
23. *PR #90 — Hollow OpenCode paper shell*. https://github.com/Agentic-Resources/moore-automata/pull/90
24. *PR #112 — Security P0 hardening*. https://github.com/Agentic-Resources/moore-automata/pull/112
25. *PR #110 — Colang package Stage 1*. https://github.com/Agentic-Resources/moore-automata/pull/110
26. W3C, *State Chart XML (SCXML): State Machine Notation for Control Abstraction*, W3C Recommendation. https://www.w3.org/TR/scxml/
27. NVIDIA, *NeMo Guardrails* (Colang 2.x; Apache-2.0). https://github.com/NVIDIA-NeMo/Guardrails
28. Apache Software Foundation, *Apache License, Version 2.0*. https://www.apache.org/licenses/LICENSE-2.0
29. Effect-TS, *Effect — TypeScript effect system*. https://github.com/Effect-TS/effect
30. Agentic-Resources, *matter-web* companion website repository. https://github.com/Agentic-Resources/matter-web
