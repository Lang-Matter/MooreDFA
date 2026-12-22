# Matter Framework: A Cross-Harness Deterministic Control Plane for Agentic Coding Workflows

LangMatter Contributors, Antigravity (Gemini Models used), DeepSeek (deepseek-v4.1-flash-1214:tee), Oh My OpenCode

**Contributions.** LangMatter Contributors: concept, direction, ownership; Antigravity/Gemini: co-authoring/ideation/review; DeepSeek deepseek-v4.1-flash-1214:tee: drafting/implementation; Oh My OpenCode: complementary implementation/co-author context.

**Companion LaTeX scaffold.** The merged arXiv LaTeX edition for Matter Framework, Matter Core & Moore Colang v0 lives at [`papers/matter-arxiv/`](https://github.com/Agentic-Resources/moore-automata/tree/dev-feat/papers/matter-arxiv) (issue #130 / PR #135).

## Abstract

Agentic coding workflows are commonly authored inside one vendor harness, using that harness's hook events, tool names, session model, and permission prompts. Moving a workflow to another harness requires re-implementation; control remains harness-specific; sensitive tool payloads cross local trust boundaries; and quality, latency, and cost are rarely recorded through one interface. This paper describes the Matter Framework, the cross-harness deterministic control plane surrounding the Matter Core formal substrate. We separate the formal model, specification, and catalog (Matter Core) from the runtime packages, protocols, adapters, and governance that make it usable across harnesses, and from Turing, the flagship harness. The Framework provides a package family centered on `@moore-automata/core-model`, a zero-runtime-dependency Moore Colang compiler, a loopback `:4129` debugger service, an OpenCode `:4139` sidecar, an offline orchestrators-and-backlog service, and a desktop side panel. We describe the `.co -> .sm v0 -> W3C SCXML` pipeline with SHA-256 `smIdentity`, harness capability profiles and canonical tool-matcher translation, non-destructive dry-run/apply with `rollback.json`, a symmetric reverse-drive command bus, PreToolUse fail-open stealth versus fail-closed live gates, deterministic replay and state imaging, and a three-axis qual ledger. We also specify the loopback-only security boundary, SEC-COLANG-01, single-pass secret redaction, scoped release trains, and a harness extension model. Evidence comes from repository unit suites, structural UI guards, combinatorial E2E tests, program-loader tests, and redaction tests; we report no cross-harness latency benchmark. Stage 2 language extensions are in review in PR #126; limitations and open process risks are stated explicitly.

## Keywords

deterministic control plane; Moore machine; state transducer; W3C SCXML; Moore Colang; `.sm v0`; cross-harness interoperability; PreToolUse gate; state imaging; three-qual ledger; local-first security.

## 1 Introduction

Coding agents run across heterogeneous harnesses—terminals, editor-integrated agents, desktop panels, and orchestration layers—including Antigravity, Claude Code, Codex, OpenCode, and the Oh My OpenAgent family. Each defines its own lifecycle events, tool names, permission prompts, session hierarchy, and configuration files. The shipped capability matrix records, for example, Claude Code using `PreToolUse` and `Bash`, Codex using `approval_policy` and `command_execution`, OpenCode using `tool.execute.before` and `bash`, and Antigravity using `run_command` [8]. A deterministic workflow written in one vocabulary is not executable in another without translation, and a state-machine policy is not portable unless translation is explicit and tested.

The Matter Framework treats this as a control-plane problem, supplying packages, protocols, adapters, and governance to author once, validate statically, translate per harness, execute under local operator control, and account for quality, delivery time, and cost. It is local-first: loopback binds, local publishing default, `DO_NOT_TRACK=1`, and workflow documents treated as untrusted data.

### 1.1 Scope: Matter Framework, Matter Core, and Turing

**Matter Core** is the formal substrate: the Moore transducer $M = (Q, \Sigma, \Gamma, \delta, \lambda, q_0)$ and runtime extension $M_{\mathrm{ext}} = (Q, \Sigma, \Gamma, \delta, \lambda, q_0, F, B)$, canonical `.sm v0` documents, W3C SCXML projection, Moore Colang semantics, and the computational-object and quality catalog. It is specified in sibling paper `matter-core.md` and implemented in `@moore-automata/core-model`, `@moore-automata/colang`, and document/state modules of the debugger service [1][7]. **Turing** is the flagship harness organized around Threads (linked-project workspaces), Sessions (Depth-0 orchestrators), nested subagent chains, and portable programs; it is specified in sibling paper `turing.md` [2]. **Matter Framework** is this paper's subject: the cross-harness package family, protocols, adapters, security boundary, and release governance connecting Matter Core to Turing and peer harnesses.

| Layer | Role | Primary artifacts | Paper |
|---|---|---|---|
| Matter Core | Formal model, specification, catalog | `packages/core-model`, `packages/colang`, `.sm`/SCXML definitions | `matter-core.md` |
| Matter Framework | Packages, protocols, adapters, governance | `@moore-automata/*`, `packages/plugin`, `packages/orchestrators-backlog`, `packages/desktop-panel` | This paper |
| Turing | Flagship agent harness | Threads, Sessions, nested subagents, portable-program consumption | `turing.md` |

The `:4129` visual debugger/workbench is currently named "Moore Automaton" `[PROVISIONAL / TBD]`; package identifiers (`@moore-automata/*`), routes (`/api/moore/*`), CLI verbs, and TypeScript symbols remain stable regardless of the final consumer name [2].

### 1.2 Contributions

1. A package architecture spanning `core-model`, `colang`, the `:4129` debugger, the `:4139` OpenCode sidecar, orchestrators-backlog, the Rune desktop panel, and installer-core (Sections 3, 6). `[SHIPPED]`
2. The `.co -> .sm v0 -> W3C SCXML` pipeline with SHA-256 `smIdentity`, `extensions.moore` allowlist, and resource caps (Sections 3.3, 4.1–4.2). `[SHIPPED]`; Stage 2 syntax and compiler wiring `[IN REVIEW: PR #126]`.
3. Harness abstraction via eight capability profiles, aliases, canonical tool translation, fallback reporting, and four capability tiers (Section 3.4). `[SHIPPED]`; roadmap adapters `[ROADMAP]`.
4. Zero-write dry-run planning, non-destructive additive apply with `rollback.json`, containment checks, and program gate restrictions (Section 3.6). `[SHIPPED]`
5. Runtime protocols: symmetric reverse-drive with `causalCutSeq`, PreToolUse stealth/live gates, freeze/fork replay, state imaging, C4 drill-down, and the three-axis qual ledger (Section 4). `[SHIPPED]`
6. Security and governance: loopback services, 256-bit bearer auth, single-pass $O(n)$ redaction, SEC-COLANG-01, opt-in review policy, scoped release trains, and an evidence inventory with explicit limits (Sections 5, 7, 8). `[SHIPPED]`

**Status conventions.** `[SHIPPED]` marks behavior at base commit `7fd8fc6` of `Agentic-Resources/moore-automata`. `[IN REVIEW: PR #126]` marks Stage 2 Colang extensions and `:4129` wiring not merged into this base. `[ROADMAP]` marks planned work. Claims are grounded in inspected artifacts; finite fixtures and unit tests are evidence, not mechanized proofs.

## 2 Motivation & Related Work

### 2.1 Heterogeneous harness surfaces

The capability matrix defines eight supported family profiles over thirteen harness identifiers—Claude Code, Oh My Open Claude (OMC), Oh My Open Agent (OMA), Oh My Open Claude Desktop, Oh My Codex (OMX), Codex, OpenCode, and Antigravity—and records each family's terms for roles, gates, conditions, inputs, outputs, sessions, agents, subagents, relations, messaging, and direction [8]. A separate `UNSUPPORTED_HARNESS_IDS` list records fifteen catalog-detected harnesses without a live adapter, including Cursor, Gemini CLI, Windsurf, and Aider [8].

The differences are concrete: gate events include `PreToolUse` for Claude-style harnesses and `tool.execute.before` for OpenCode; canonical breakpoint tools (`Bash`, `Edit`, `Write`) must map to `run_command`, `edit_file`, `write_file` for Antigravity and to `bash`, `edit`, `write` for OpenCode, while Claude and Codex use identity maps [9]. Translation must therefore be an inspectable artifact, not an implicit adapter convention.

### 2.2 Deterministic control and audit

Post-hoc trace logs can describe what happened, but without a canonical transition relation they do not define permitted transitions, state outputs, or how to reproduce a branching decision. A deterministic Moore transducer supplies that relation: $\delta$ is partial and single-valued on $Q \times \Sigma$, and $\lambda(q)$ depends only on the current state [19]. The Framework operationalizes this through strict `(from, event)` uniqueness, canonical JSON identity, replay in an ephemeral SQLite store, and content-addressed state images [1][7].

### 2.3 Privacy, security, and shared quality accounting

Tool calls carry file contents, shell commands, credentials, and environment fragments; forwarding them over a network or storing raw previews expands the trust boundary. The Framework binds first-party services to loopback, requires bearer auth and origin checks on mutating routes, redacts secrets before persistence and error echoes, and disables screenshots/remote publishing by default [2][3][10]. For quality accounting it defines exactly three axes—`objective-quality` (higher), `time-to-delivery` (lower), `cost` (lower)—with bounded targets and a per-session ledger [1].

### 2.4 Standards and ecosystem lineage

**W3C SCXML.** SCXML is the W3C state-chart interchange standard [11]. `.sm v0` is canonical because SCXML does not natively carry Moore outputs, breakpoint metadata, or quality metadata; export uses `http://www.w3.org/2005/07/scxml` and Moore namespace `https://agentic-resources.dev/ns/moore` for `moore:kind`, `moore:output`, `moore:breakpointTools`, and `moore:action` [1][3]. Lossless extension reconciliation is tracked (`#85`) `[ROADMAP]`.

**Colang 2.x in NVIDIA NeMo Guardrails.** Moore Colang v0 derives syntax and semantics from Colang 2.x under Apache-2.0 [12][13][14]. More than 95% of upstream (estimated ~98% in the notice) is excluded—Python runtime, LLM/NLD generation, embeddings, Colang 1.0, mutable context, loops, guards, filesystem imports, binaries, and weights—leaving a zero-runtime-dependency TypeScript/Bun compiler with no filesystem, network, subprocess, `eval`, VM, or dynamic-import tokens, enforced by a static test [7][14]. Provenance is recorded in `NOTICE` and `THIRD_PARTY_NOTICES.md` [14].

**`.sm v0` specification.** `.sm v0` (`application/sm+json`, `sm: "0.1"`) is specified in `Agentic-Resources/moore-automata-sm` [15]; compiler and debugger implement matching canonical serialization and SHA-256 identity, asserted by a parity test [7].

**Effect-TS.** Effect-TS is a typed TypeScript effect system for structured concurrency, dependency injection, schemas, and resource-safe workflows [16]. The Matter website specimen runtime (`matter-web/web-mvp/src/lib/effect-runtime.ts`) uses it for compilation and gate decisions; core packages do not depend on it.

The Framework also builds on the C4 model [17], SQLite write-ahead logging [18], and ReDoS-resistant pattern design [20], and reports no external comparative benchmarks.

## 3 Framework Architecture

### 3.1 Package family and responsibilities

The Framework is a Bun workspace monorepo. At base `7fd8fc6`:

| Package | Name / version | Responsibility | Status |
|---|---|---|---|
| `packages/core-model` | `@moore-automata/core-model` 1.0.0 | 77-object/9-model catalog, 8 capability profiles, enumerated options, frozen three-qual catalog, redaction | `[SHIPPED]` |
| `packages/colang` | `@moore-automata/colang` 0.1.0 | Zero-dependency lexer, parser, verifier, canonical `.sm` emitter, epoch runner | Stage 1 `[SHIPPED]`; Stage 2 `[IN REVIEW: PR #126]` |
| `packages/debugger/debugger-service` | `@moore-automata/debugger-service` 1.0.0 | `:4129` control plane, SQLite WAL, program loader, reverse-drive, gates, time machine, images, qual ledger, eval bridge, C4, hook bridges, MCP | `[SHIPPED]` |
| `packages/plugin` | `opencode-moore-automaton-plugin` 0.1.0 | OpenCode v2 plugin + `:4139` sidecar: event mapping, tracking, optional capture/publish, redaction | `[SHIPPED]` |
| `packages/orchestrators-backlog` | `opencode-orchestrator-backlog-plugin` 1.0.0 | Offline MCP, `:41735` panel, backlog, opt-in review policy, 12-mode stall audit, Rune GUI | `[SHIPPED]` |
| `packages/desktop-panel` | `@moore-automata/desktop-panel` 0.1.0 | Rune side panel: canvas embed, harness discovery/attach, select-only builder | `[SHIPPED]` |
| `packages/installer-core` | `@moore-automata/installer-core` 1.0.0 | Atomic staging, JSONC/TOML patch, path allowlist, SQLite backup, process tracking, audit log, redaction | `[SHIPPED]`; end-to-end installers `[ROADMAP]` |

`core-model` has no runtime dependencies and is the shared source of catalogs, options, capability summaries, and redaction. `colang` imports only `core-model` types/options and performs no I/O. The debugger composes runtime protocols and SQLite state; plugin, orchestrators-backlog, and desktop panel are loopback host surfaces; `installer-core` centralizes config mutation [3][4].

### 3.2 Runtime topology and persistence

| Endpoint / store | Bind / location | Purpose |
|---|---|---|
| Debugger `:4129` | `127.0.0.1` or `::1` only | HTTP JSON + SSE control plane, program plan/load, reverse dispatch, harness events, breakpoints, forks, images, C4, quals, static assets |
| OpenCode sidecar `:4139` | `127.0.0.1` default | Plugin event ingestion, session automaton mapping, status/health, dispatch proxy |
| Orchestrators panel `:41735` | `127.0.0.1` default | Loopback panel + MCP bridge for backlog, review policy, proof, stall audit |
| `debugger.sqlite` | Debugger data dir, SQLite WAL | Automata, frames, rules, step queue, snapshots, forks, images/layers, qual selections/usage |
| Plugin data dir | `~/.local/share/opencode/moore-automaton` default | Session state JSON, event log, lease/kill-switch state, capture metadata |
| Workspace staging | `<workspace>/.moore/` | Backups, `rollback.json`, staged plugin shims |

`assertLoopbackBindHost` rejects non-loopback binds; persistence uses SQLite WAL with shared handles so time machine, image store, step debugger, and ledger do not compete [18]. External federation peers (`:4128`–`:4132`) are soft-linked over HTTP/JSON, SSE, MCP-stdio, or read-only file state; in-repo packages share workspace imports.

### 3.3 Authoring-to-canonical-to-interchange pipeline

The pipeline has three representations:

1. **Authoring (`.co`).** Guardless, sendless, non-concurrent, one machine per file; each `flow`/`state` is one Moore state with `output <gamma>`; each `match <event> -> <state>` is one transition; iteration is explicit cycle edges/self-recursion (`loop <event>`) [7].
2. **Canonical (`.sm v0`).** Compilation sorts events, states, transitions, and extension keys by code unit, emits compact JSON, and computes `smIdentity = SHA-256(canonicalSmText(document))` (64 lowercase hex). Reordering arrays or object keys does not change identity [1][7].
3. **Interchange (W3C SCXML).** `serializeScxml` emits `moore:` attributes for outputs, labels, descriptions, breakpoint tools, actions, and breakpoints. The loader accepts `.co`, `.sm`, and `.scxml`, yielding a validated `SmDocument`, definition, canonical text, identity, and SCXML [3][9].

The `.sm` validator allows only the `moore` extension namespace; reserved `sm`/`sm.*` and other namespaces are rejected [1]. Stage 2 specifies a content allowlist (`outputAlphabet`, `meta`, `stateMeta`, `thread`, `session`, `c4`, `quals`) with schema validation, sanitized re-emission, and invalid-value dropping on import `[IN REVIEW: PR #126]` [7].

### 3.4 Harness abstraction: aliases, tools, tiers, fallbacks

**Alias resolution.** Identifiers map to four live target families: `codex` (`codex-tui`, `codex-gui`, `omx`, `oh-my-codex`), `claude` (`anthropic`, `claude-code`, `omc`, `oh-my-claudecode`), `antigravity` (`google`, `agy`), and `opencode` (`opencode-tui`, `moore`, `oma`). Unknown ids fail with `E_INVALID_HARNESS` [9].

**Tool-matcher translation.** Canonical breakpoint tools are fixed (`Bash`, `Edit`, `Write`, `Read`, `MultiEdit`, `Glob`, `Grep`, `Task`, `WebFetch`, `WebSearch`, `Skill`, `MCP`). For target family $h$, each tool maps to $\tau_h(t)$:

| Canonical | Antigravity | OpenCode | Claude / Codex |
|---|---|---|---|
| `Bash` | `run_command` | `bash` | identity |
| `Edit` | `edit_file` | `edit` | identity |
| `Write` | `write_file` | `write` | identity |
| `Read` | `read_file` | `read` | identity |
| `Glob` / `Grep` / `Task` | `find_by_name` / `grep_search` / `invoke_subagent` | `glob` / `grep` / `task` | identity |
| `MultiEdit` | `replace_file_content` | identity | identity |

Translated gates record canonical and native matchers; apply compiles a regex accepting both, so un-translated hooks still match [9].

**Capability tiers.** The Matter website catalog exposes four honest tiers [2]:

| Tier | Surfaces | Availability | Status |
|---|---|---|---|
| Native flagship | Turing | Threads, Depth-0 orchestrators, nested subagents, C4 | Shell contracts `[SHIPPED]`; `--target turing` alias `[ROADMAP]` |
| Verified live hook/gate bridge | Antigravity, Claude Code, Codex, OpenCode | Event mapping, blocking/non-blocking gates, staging/rollback, tool translation | `[SHIPPED]` |
| Capability profile (alias-routed) | OMC, OMA, OMX, Oh My OpenAgent Desktop | Object/feature mapping via `claude`/`opencode`/`codex` | `[SHIPPED]` |
| Portable spec / adapter roadmap | Pi, Gemini CLI, Cursor, Windsurf, other detected harnesses | `.sm v0` and SCXML export only | `[ROADMAP]` |

**Fallbacks.** Plans do not claim parity: missing blocking hooks yield `observe-only` gating; missing native subagents yield `modeled-as-moore-child-automatons`; stealth with gates yields `stealth-fail-open-background` [9].

### 3.5 Harness extension model

Adding a harness follows four steps: (1) add a `HarnessCapabilityProfile` (family id, harness ids, summary, per-object terms, feature set, sources) in `core-model`; (2) add a `HarnessDebugAdapter` mapping native hook events to canonical events and declaring gate protocol, fail-closed behavior, timeout, install snippets, capabilities, and lifecycle template; (3) add target aliases and, if needed, a tool map and bundled plugin manifest; (4) add `.co`/`.sm`/`.scxml` fixtures, event-mapping, plan/fallback, apply/rollback, and blocking-gate integration tests. Until a live bridge is verified, the harness stays roadmap-tier and export-only `[SHIPPED for verified bridges; ROADMAP for unimplemented adapters]`.

### 3.6 Non-destructive dry-run/apply and rollback

`planHarnessProgram` always returns `dryRun: true`, `diskModified: false`; it validates the program, resolves targets/topology/quals, probes workspace configs (`opencode.jsonc`, `.claude/settings.json`, `.codex/hooks.json`, `.codex/config.toml`, `.agents/hooks.json`) for plugins, MCP servers, hooks, and comments, and lists planned staging paths [9].

`applyHarnessProgram` registers primary, orchestrator, and subagent automatons and installs only `pause`/`deny` rules; portable programs never carry `mutate`. Explicit `--apply` requires a workspace that is not the filesystem root or a protected home/global config directory. Writes stay under `<workspace>/.moore/`; existing files are backed up; additive edits preserve unrelated plugins, MCP servers, permissions, comments, and hooks; `PluginRollbackRecord` is written to `<workspace>/.moore/backups/<backupId>/rollback.json`. Rollback validates every manifest path against workspace boundaries before restoring backups, deleting created files, or removing staged directories [9].

## 4 Protocols & Formal Semantics

### 4.1 Deterministic state algebra and identity

A document denotes $M = (Q, \Sigma, \Gamma, \delta, \lambda, q_0)$ with finite $Q$, finite alphabets $\Sigma,\Gamma$, partial $\delta : Q \times \Sigma \rightharpoonup Q$, total output $\lambda : Q \to \Gamma$, and $q_0 \in Q$. Runtime authoring adds accepting states $F \subseteq Q$ and breakpoint metadata $B$: $M_{\mathrm{ext}} = (Q, \Sigma, \Gamma, \delta, \lambda, q_0, F, B)$. Gate/error kinds lower to `normal` with `extensions.moore.stateMeta[id].kind`; `pause [Tools]` lowers to `breakpointTools` [1].

Structured validation rejects duplicate `(from, event)` pairs without distinct guards and identical triples; Moore Colang v0 (no guards) rejects duplicate `(q, σ)` with `E_NONDETERMINISTIC_EDGE` [1][7]. Liveness separates `deadlockFree` (no reachable non-accepting sink) from `allReachable` (all states reachable from $q_0$), plus self-loops, productive cycles, and livelock cycles in Colang [7]. Identity $\mathrm{id}(D) = \mathrm{SHA256}(\mathrm{canon}(D))$ is a content digest, not a signature [1].

### 4.2 Moore Colang v0 semantics and safety

Stage 1 prohibits variables, expressions, guards, `send`/`emit`, `parallel`/`activate`, filesystem `import`, LLM generation, and arbitrary execution; actions are closed to `none | log | trace | breakpoint`, and `mutate` fails `E_FORBIDDEN_EXEC` [7]. Iteration is explicit cycles/self-recursion; `runColangEpochs` maps bounded inputs to outputs. Stage 2 adds header directives `thread`, `session orchestrator`, `subagent`, `@c4`, and `@qual`, lowering to `extensions.moore` with errors including `E_SESSION_ORCHESTRATOR_REQUIRED`, `E_ORPHAN_SUBAGENT`, `E_C4_CONFLICT`, and `E_INVALID_QUAL`; the grammar, schema validation, and `POST /api/automaton/compile-colang` / `compile.colang` wiring are in PR #126 `[IN REVIEW: PR #126]` [6][7].

Compilation is lex -> parse -> verify (caps, metadata, checks, liveness) -> emit (sort, kind lowering, safety re-scan, canonical text, SHA-256). Stage 1's closed errors are `E_SYNTAX`, `E_SIZE_CAP`, `E_TURING_LOOP`, `E_COLANG_V1_AMBIGUOUS`, `E_FORBIDDEN_EXEC`, `E_INVALID_META`, `E_MOORE_OUTPUT_MISSING`, `E_OUTPUT_UNDECLARED`, `E_NONDETERMINISTIC_EDGE`, and `E_SM_VALIDATION` [7].

### 4.3 Program plan/load protocol

`POST /api/program/plan` and `/api/program/load` (plus CLI equivalents) return or apply [9]: program identity, format, counts, initial state; stealth mode; topology (thread, session, targets, gates, quals, metadata, C4); per-target adapter, plugin source/staging, orchestrator/subagent names, translated gates, gating mode, capabilities, fallbacks; config probes and planned paths with `diskModified: false`; and a three-qual projection. Apply spawns subagents and per-harness orchestrators before the primary automaton, installs program-tagged `pause`/`deny` rules, optionally stages shims, updates stealth, and persists a setting by identity prefix. Plan never mutates disk/SQLite; apply without staging writes only debugger state [9].

### 4.4 Symmetric reverse-drive command bus

`dispatchSymmetricCommand` is the single bus for `ui`, `cli`, `mcp`, `hook`, and `opencode` origins [9], covering status, compilation, stepping, rewind, forks, images, C4, modes, breakpoints, pause/resolve/ingest, presets, probing, hook audit, CDP, and UI/canvas verbs; it applies the same logic and broadcasts regardless of origin. Every command gets a `causalCutSeq` from SQLite: read-only verbs keep $s_{k+1} = s_k$, mutating verbs set $s_{k+1} = s_k + 1$. The value appears in JSON and `x-causal-cut-seq`; mutating verbs broadcast `state-sync` SSE with sequence, command id, origin, automaton id, state, step count, and paused count [7][9]. Read-only verbs (status, queries, exports, audits) do not inflate the counter; tests assert this [9].

### 4.5 PreToolUse gate semantics

A hook bridge posts a `PreToolUse` event (or dispatches `step.pauseAndWait` directly) with harness id, session id, event, tool name, tool input, blocking/pause flags, timeout, and payload [9]. The service ensures a per-session automaton, maps the native event to a canonical event, steps when an outgoing transition matches, and evaluates breakpoint rules.

Let $x$ be tool input, $t$ the tool name, and $r \in \{\mathrm{approve}, \mathrm{deny}, \mathrm{mutate}\}$ an operator resolution. In live blocking mode, timeout $\tau$ clamps to $[50, 240000]$ ms (default 25,000 ms), and the provider-visible decision is:

$$
\mathrm{decide}_{\mathrm{live}}(q,t,x) =
\begin{cases}
\{\mathrm{continue}:\mathrm{true}\} & r=\mathrm{approve},\\
\{\mathrm{continue}:\mathrm{true},\ \mathrm{updatedInput}:x'\} & r=\mathrm{mutate},\\
\{\mathrm{continue}:\mathrm{false},\ \mathrm{stopReason}:\rho\} & r=\mathrm{deny}\ \text{or timeout},
\end{cases}
$$

where $x' = x \oplus \Delta$ merges mutated fields and $\rho$ is the rule reason, note, or timeout message [1][9]. Explicit `deny` returns `continue:false`; explicit local operator-mutate rules return `updatedInput`. Portable programs register only `pause`/`deny` [9].

In stealth mode the provider sees exactly $\{\mathrm{continue}:\mathrm{true}\}$. The break is parked in SQLite as background state with no `breakId`, `stopReason`, `updatedInput`, or warning; the hook bridge enforces purity. The simple-mode proof returns `providerVisibleOutput`, `leakedFields`, and equality with `{"continue":true}` [9]. Stealth guarantees provider-stream invisibility, not OS isolation: an unsandboxed shell can still inspect loopback services or dotfiles [2].

### 4.6 Breakpoints, time machine, replay, and state imaging

Slash commands arm pause/deny/allow rules; `POST /api/breakpoints/redefine` hot-swaps the machine while paused, preserving id, step count, history frames, and the parked break; `POST /api/automaton/time-travel` rewinds [3]. All share the store and causal ordering.

A freeze snapshot stores the compiled automaton, ordered frames, current state, step index, and `stateHash` over `{currentState, stepCount, frameTransitions}` where each frame contributes `stepIndex:fromState->toState:event`. Forking imports the snapshot, replays frames, freezes the branch with a parent reference, and unfreezes it for independent stepping. Replay verification runs frames in an ephemeral `:memory:` store and returns `ok` only when hash and final state match; live tables are untouched. Branch diff reports state/step delta, divergence step, and identical-history status [1][3].

State imaging packages three content-addressed layers: `config` (canonical graph, outputs, transitions, Mermaid, liveness), `state` (`currentState`, `stepCount`, `frozen`), and `frames` (ordered trace). Each digest is `sha256:` plus SHA-256 of canonical key-sorted JSON of `{kind, content}`; root digest is SHA-256 of the ordered layer list; image id is `img-` plus the first 12 digest hex. Layers deduplicate by digest (`INSERT OR IGNORE`), so images of one machine share configuration. Import recomputes layers and rejects digest mismatches before persisting [1][3]. Images are integrity-addressed, not authenticated.

### 4.7 C4 hierarchy protocol

The Framework maps four C4 abstractions (Context, Container, Component, Code) across seven operational zoom layers:

$$
\mathrm{Context} \succ \mathrm{Harness} \succ \mathrm{Thread} \succ \mathrm{Session} \succ \mathrm{Subagent} \succ \mathrm{Automaton} \succ \mathrm{State}.
$$

The backend preserves a five-level default view (`context`, `harness`, `session`, `automaton`, `state`) and exposes the seven-layer view (`thread`, `subagent`) with `?mode=full` [1][3]. `POST /api/c4/navigate` supports drill-down/up with breadcrumbs and deep links; MCP exposes `moore_c4_levels`, `moore_c4_tree`, and `moore_c4_navigate` [17].

### 4.8 Three-qual ledger and evaluation protocol

The frozen catalog defines exactly three axes [1]:

| Qual id | Direction | Unit | Default cap |
|---|---|---|---|
| `objective-quality` | higher | score (0–100) | 100 |
| `time-to-delivery` | lower | ms | 300000 |
| `cost` | lower | usd | 2 |

`validateQualTargets` rejects non-object inputs, unknown ids, non-finite/negative bounds, non-numeric fields, and scores above 100. `SessionQualLedger` persists per-session selection and usage (tokens, cost, duration, quality score, status) in SQLite WAL and computes totals, remaining budget, breaches, pills, and recent entries [9].

The eval runner bridge resolves an evals repo and contained directory (traversal/realpath checks), validates the qual, accepts only a loopback base URL (`127.0.0.1`, `localhost`, `[::1]`), allows one active run, clamps timeouts, strips child environments, kills child trees on timeout, truncates output, and extracts metrics from scorecard JSON [9]. Program planning's qual projection uses declared state metadata with fallback defaults—an estimate, not measured token spend [9].

## 5 Security, Privacy & Governance

### 5.1 Local trust boundary and authentication

The `:4129` service binds only `127.0.0.1`/`::1`, generates a 256-bit token with mode `0600`, and verifies bearer tokens via hash plus `crypto.timingSafeEqual` [1][3]. Non-GET mutating routes require bearer auth and loopback `Origin`; CSP forbids `script-src 'unsafe-inline'`, livestream uses per-response nonces, and SSE uses single-use CSPRNG tickets with at most 30-second lifetime and `Referrer-Policy: no-referrer` [1]. Errors omit SQLite paths and wildcard CORS.

The `:4139` sidecar validates loopback `Host`, enforces a 256 KiB body cap (`413`), rejects cross-origin `POST` (`403`), requires `application/json`, and exposes limited endpoints [9]. Orchestrators-backlog uses strict CSP (`default-src 'none'`), loopback host/origin checks, constant-time token comparison, 2 MiB body cap, path containment (Windows/POSIX/UNC/reserved names/symlinks), and `DO_NOT_TRACK=1` [1]. These controls are not a sandbox against a same-user hostile process.

### 5.2 SEC-COLANG-01 and the zero-RCE compiler

SEC-COLANG-01 enforces static zero execution [7]:

- **Closed actions:** only `none | log | trace | breakpoint`; `mutate`, shell, `eval`, `exec`, or `spawn` fail `E_FORBIDDEN_EXEC`.
- **Forbidden keys/handlers:** `command`, `shell`, `hook`, `plugin`, `payload`, `fetch`, `url`, `__proto__`, `constructor`, `prototype`, and `on*` keys fail in metadata, state ids, roles, and emitted documents.
- **Forbidden values/paths:** URL schemes (`data:`, `file:`, `http:`, `https:`, `ftp:`, `ws:`, `wss:`, `javascript:`, `vbscript:`), UNC/device prefixes, `import`, and path escapes fail; Stage 2 thread paths also reject `..`, leading separators, drives, UNC, and schemes `[IN REVIEW: PR #126]`.
- **Language guards:** Turing constructs fail `E_TURING_LOOP`; Colang 1.0/LLM constructs (`define`, `await`, `activate`, `when`, `if`, `else`, `send`, `start`, `stop`, `goto`, `transition`, `$var`, `...`) fail `E_COLANG_V1_AMBIGUOUS`.
- **Caps:** input 262,144 bytes; 256 states; 2048 transitions; indent depth 4; names 200; outputs 256; events 128; strings/paths 4096; errors 50; epoch steps 1024 [7].
- **Static source guards:** source under 800 lines with no `eval(`, `new Function`, `node:vm`, `Bun.spawn`, `child_process`, `node:fs`, `fetch(`, WebSocket, dynamic import/require, `process.`, or `node:` imports; tests forbid Python, weights, binaries, lockfiles, and personal paths [7][14].

The `.sm` validator rejects unknown fields/actions, duplicate transitions and JSON keys, invalid UTF-8, cycles, depth >16, >20,000 nodes, disallowed extension namespaces, and forbidden executable keys or URL/UNC values anywhere [1]. The program loader rejects XML `<!DOCTYPE`/`<!ENTITY` and `<script>` tags for SCXML, and shell/eval/command/spawn keys for Colang [9]. Documents are data, not code: the compiler executes no document.

### 5.3 Single-pass secret redaction

`redactSecrets` is pure, stateless, and linear-time [10]. PEM blocks use a single forward pass collecting `BEGIN` headers, matching `END` within regions, and replacing closed/unclosed blocks with `[REDACTED:PEM_KEY]` without quadratic rescans. Other rules have prefix gates that skip regex work, covering provider keys (OpenRouter, Anthropic, OpenAI, GitHub, AWS, Atlassian, Google), JWTs, bearer/basic and URL credentials, named secret assignments, and query/percent-encoded secrets [10].

It is idempotent and applied at persistence/response boundaries: plugin previews before `events.ndjson`, orchestrators-backlog reading/proof outputs, and—for the Stage 2 Colang compile path—compile/error echoes before HTTP/SSE `[IN REVIEW: PR #126]` [9][10]. Tests cover supported classes, closed/unclosed PEM blocks, idempotence, and 64 KiB adversarial vectors (unclosed headers, key/URL bait, token prefixes) under a bounded-time regression guard [10][20]. Redaction is pattern-based, not formal data-loss prevention.

### 5.4 Privacy defaults and telemetry posture

The plugin defaults to `MOORE_PUBLISH="local"`, empty screenshot repo, screenshots disabled (`MOORE_SCREENSHOTS_DISABLED` true), loopback endpoints, and no telemetry [9]. Orchestrators-backlog sets `DO_NOT_TRACK=1` in startup, launchers, install config, CI, and isolated verification [1]. Static assets are self-hosted and CSP avoids third-party scripts. The hermetic two-plugin proof runs Antigravity/Claude validations in a temporary sandbox with telemetry-disabling variables, exercises a live blocking gate, wipes the sandbox, and hashes real user settings before/after [3].

### 5.5 Governance: quality, review, release trains, and process

**Three-qual governance.** Quality is limited to the frozen three-axis catalog; there is no fourth axis, and stale terminology is checked by the formal-docs verifier. Targets are validated bounds; the ledger tracks usage and breaches rather than silently averaging metrics [1].

**Review policy.** Orchestrators-backlog review policy is optional and opt-in. The default imposes no loop, reviewers, minimum iterations, or fail-closed gates; presets (`fast-3-pass`, `trinity-8-12`, `frontier-11-15`) apply only when configured, inherit Default -> Session -> Orchestrator -> Subagent, and require explicit user confirmation [1]. Tooling does not enforce review by default, so review quality remains a human and repository-protection responsibility.

**Scoped release trains.** Pure monorepo lockstep SemVer is rejected for concrete reasons [3]: (1) Codex stores plugins at `~/.codex/plugins/cache/<marketplace>/<plugin>/<version>/`; bumping a Codex plugin on an unrelated debugger patch creates a new cache path and invalidates Codex Desktop's manual hook-trust approval, silently skipping `PreToolUse` hooks until re-trusted; (2) bumping `desktop-panel/plugin.toml` or `orchestrators-backlog/gui/plugin.toml` forces Rune panel reloads and trust-hash churn; (3) lockstep-bumping `orchestrators-backlog` breaks SemVer parity with its standalone sibling repo. Three trains follow: **A** core runtime lockstep (root `package.json`, `core-model`, `debugger-service`, `moore-c4-mcp.mjs`); **B** independent SemVer for plugins/panels (`plugin`, `desktop-panel`, `orchestrators-backlog`, bundled plugins), bumping only on package change with versions read from one `package.json`; **C** external/wire contracts (Rune `1.22`, agent-plugin schema `1.0.0`, object manifest `1.1.0`, evals `0.2`, MCP `2024-11-05`). `release-manifest.json` records runtime/packages/contracts/commit, checked by `scripts/sync-versions.mjs --check` [3][4].

Development uses flat hyphenated branches (`dev-bug-{title} -> dev-bug -> dev -> main`; `dev-feat-{feat} -> dev-feat -> dev -> main`) because Git refs cannot be both file and directory [4]. CI pins actions to 40-hex SHAs, uses read-only permissions, disables credential persistence, sets timeouts/concurrency, runs hygiene and formal-docs checks, unit suites on Ubuntu and Windows, the golden UI guard, and Playwright E2E [4]. The architecture post-mortem records PRs `#37`–`#51` merged with zero reviews and no CI; automation mitigates this but cannot replace human review [3], revisited in Section 8.

## 6 Implementation & Package Topology

The monorepo uses TypeScript on Bun 1.5.0 and `bun:sqlite`; root workspaces cover `installer-core`, `core-model`, `debugger-service`, `plugin`, `orchestrators-backlog`, `desktop-panel`, and `dev/mount/terminal-attach`, with `colang` imported by path [1]. Packages are private ESM (`"type": "module"`). Runtime dependency shape is narrow: `core-model`, `colang`, `debugger-service`, `desktop-panel`, and `installer-core` declare no runtime dependencies; `plugin` has dev dependencies only; `orchestrators-backlog` uses `@modelcontextprotocol/sdk`, `@modelcontextprotocol/ext-apps`, and `zod`, and ships a bundled stdio server.

The debugger is composed of focused modules: `harness-program-loader.ts` (parse/plan/apply/rollback), `sm-filetype.ts` (validation/canonicalization/identity/import/export), `scxml-definition.ts`, `reverse-driver.ts`, `automaton-time-machine.ts`, `state-image-store.ts`, `session-ledger.ts`, `eval-runner-bridge.ts`, `step-queue.ts`, `claude-step-debugger.ts`, `harness-debug-service.ts`, `harness-debug-adapters.ts`, `c4-hierarchy.ts`, `simple-mode.ts`, and discovery/probing modules [1][9]. The repository ships fourteen example programs (`examples/programs/`): seven `.co`, five `.sm`, and two `.scxml`; metadata references standalone engineering workflows rather than the Framework's own files, supporting cross-context fixtures [3][5].

CI (`.github/workflows/ci.yml`) has two jobs: `unit-and-guard` (golden UI structural guard, version sync, hygiene, formal docs, package unit suites, OBP typecheck/build, plugin tests, desktop-panel verification, mount hardening) and `e2e-combinatorial` (structural guard JSON and Playwright E2E report artifacts) [4]. The debugger CI runner explicitly prints four excluded host-dependent test files (`cdp-visual-diff`, `debugger-service`, `omc-feature-bridge`, `tracks-234`), and the OBP runner skips `rune-gui-bridge` on POSIX for Windows path fixtures; exclusions are visible, not hidden [4].

## 7 Evaluation & Evidence

Evaluation is artifact-grounded; we report what repository code, guards, and tests establish, without invented benchmarks or external comparisons.

| Evidence class | Artifacts | Establishes | Limits |
|---|---|---|---|
| Unit suites | `installer-core`, `core-model`, `colang`, hermetic `debugger-service`, `plugin`, `orchestrators-backlog`, `desktop-panel/verify.mjs`, mount hardening | Catalog closure, qual invariants, option matrices, compiler parity/static safety, protocol behavior, privacy defaults, path containment, installer patching | Finite specified cases, not proofs |
| Golden UI structural guard | `scripts/ci/golden-ui-guard.mjs` | Required test ids, embed modes, canvas symbols, SHA-256 freeze of legacy canvas/styles/table renderer/index, warm tokens, no forbidden cold-slate defaults, hollow-shell/C4 markers | Structural/hash checks, not usability judgment |
| Combinatorial Playwright E2E | `tests/e2e/combinatorial-e2e.mjs` + isolated harness | Viewport $\times$ theme matrix, embed modes, SVG collisions across presets, deterministic stepping, time travel, breakpoints, stealth proof, `.sm` round-trip, C4 drill-down, isolated OBP panel | Requires Playwright/Chromium; environment-dependent rendering |
| Program-loader tests | `harness-program-loader.test.ts` | Bundled programs parse/lower; plan has zero disk mutation across four targets; apply spawns automatons/gates, preserves plugins, rolls back; fork/replay/image/stealth/quals flow; RCE/XXE/path rejection; HTTP/CLI ephemeral flow | Not all live harness calls are in unit CI |
| Redaction tests | `redact-secrets.test.ts`, plugin privacy tests | Secret class coverage, idempotence, closed/unclosed PEM, linear-time adversarial vectors, preview redaction, privacy defaults | Pattern coverage is finite |
| Security tests | `security-p0`, `combinatorial-backend-security`, OBP/plugin security | Loopback bind, `0600` token, Origin+Bearer, CSP/no inline script, SSE tickets, body caps, prototype-pollution rejection, C4 5/7-level compatibility, read-only causal-cut invariant, hook allowlist, path confinement | No OS-sandbox escape or independent pen test |

The strongest portability evidence is concrete: a bundled program is lowered to canonical `.sm`, validated, planned for all four live target families, translated per tool map, and checked for zero disk mutation; apply is exercised in an isolated workspace with backup/rollback and preservation assertions [9]. Determinism evidence is Colang/`.sm` emitter parity plus replay hash equality in an ephemeral store [1][7][9]. Privacy evidence combines default-config tests (local publish, disabled screenshots, empty repo), loopback guard tests, redaction tests, and the temp-sandbox PoC hashing real user settings before and after [9].

This evidence does not establish adapter parity under model-driven workloads, negligible gate/stealth overhead, validator freedom from all adversarial inputs, or resistance to a same-user hostile process; these are limitations, not results.

## 8 Limitations & Threats to Validity

**Local-only preview.** The control plane is single-host and loopback-only: no multi-user auth, remote control plane, or distributed consensus. `causalCutSeq` is a per-database counter, not a distributed clock, and SQLite WAL durability assumptions apply [1][18]. The `matter-web` site is a local preview; documentation may describe launch-gate targets not yet merged.

**Stage 2 status.** Stage 2 Colang extensions—`thread`, `session orchestrator`, `subagent`, `@c4`, `@qual`, extra error codes, thread path rules, `extensions.moore` schema pass-through, `mooreExtensions` persistence, and the `:4129` compile route—are in review in PR #126, not in base `7fd8fc6` `[IN REVIEW: PR #126]` [6][7]. At base, the program loader has a shipped topology parser and accepts provenance hints, but compiler-level Stage 2 semantics and lossless SCXML reconciliation (`#85`) remain incomplete `[ROADMAP]`.

**No controlled cross-harness latency/overhead study.** We report no measurement of hook round-trip, blocking-gate wait, stealth overhead, or scaling across harnesses. Tests exercise behavior, not performance. Live gates intentionally suspend until resolution or timeout; stealth parks a background break and returns `{"continue":true}`. Whether either meets a deployment budget requires a controlled study `[ROADMAP]`.

**Harness coverage.** Only Antigravity, Claude Code, Codex, and OpenCode are verified live bridges; Oh My members are alias-routed capability profiles; the fifteen catalog-detected harnesses and Pi/Gemini CLI/Cursor/Windsurf are roadmap-only export targets `[ROADMAP]`. Capability fallbacks (child-Moore subagents, observe-only gating) are honest but not native parity. Turing is the native flagship surface, but no runnable `--target turing` alias exists yet `[ROADMAP]` [2].

**Provisional naming.** "Moore Automaton" is `[PROVISIONAL / TBD]` for the workbench/product surface. Package identifiers, routes, and symbols stay stable for compatibility, so docs and UI copy may lag a consumer rename [2].

**Review-policy and open process risks.** Review policy is opt-in: the default has no reviewers, no loop, and no fail-closed gates [1]. Tooling records and inherits policy but does not enforce branch protection, independent approval, or adversarial review. The post-mortem of PRs `#37`–`#51` shows unreviewed merges with zero CI occurred [3]; CI now adds automated gates and hygiene checks, but human review and release discipline remain process controls, and skipped host-dependent tests plus POSIX/Windows path differences narrow automated coverage [4]. No independent security audit or red-team report is included.

**Security and proof scope.** Stealth guarantees provider-stream invisibility (hook stdout is only `{"continue":true}`), not host isolation; an unsandboxed agent can inspect loopback services or dotfiles [2]. SHA-256 identities and image digests detect mismatch but provide no signature or trust root. Redaction is heuristic, with false negatives and over-redaction. Backup containment depends on backup-directory integrity, and `installer-core` is not a full provisioning system `[ROADMAP]`. Formal statements and invariants rest on finite fixtures/tests, not TLA+/Coq/Alloy proofs; the qual projection uses declared metadata/defaults, not measured model cost [9]. The ledger records supplied usage/scorecards without independently verifying token counts or rates; empirical quality claims require controlled evaluation.

## 9 Roadmap & Conclusion

Immediate work is consolidation:

1. **Merge Stage 2.** Land PR #126's multi-harness Colang extensions, schema-validated `extensions.moore` pass-through, `mooreExtensions` persistence, `:4129` compile route, errors, and fixtures `[IN REVIEW: PR #126]`.
2. **Complete interchange.** Finish lossless SCXML namespace/metadata reconciliation (`#85`) so `.sm v0` and SCXML round-trip without dropping Moore extensions `[ROADMAP]`.
3. **Add verified bridges.** Add adapters for Pi, Gemini CLI, Cursor, Windsurf, and others only after hook/gate protocols are verified; keep tier labels and export-only status honest `[ROADMAP]`.
4. **Provisioning and installers.** Ship cross-OS installers, central provisioning plane, package-manager distribution, and signed native packages (`#67`–`#72`, `#86`) on `installer-core`, with dry-run, rollback, and soak testing `[ROADMAP]`.
5. **Controlled evaluation and process hardening.** Run reproducible cross-harness latency/overhead studies, independent security review, and broader redaction coverage; require human review and CI for promotion and keep test exclusions narrow `[ROADMAP]`.

In conclusion, Matter Framework turns Matter Core's deterministic model into a cross-harness control plane: a package family, canonical authoring pipeline, explicit harness abstraction/translation, non-destructive provisioning, symmetric command/gate protocols, deterministic replay and state imaging, a three-axis ledger, and loopback-first security and governance. Its behavioral and structural evidence is substantial, while its limits—local-only preview, unmerged Stage 2 work, unmeasured overhead, verified-bridge-only coverage, provisional naming, and process-dependent review—are explicit and define the next round of work.

## References

1. Agentic-Resources. *Moore Automata repository* (branch `dev-feat`, base `7fd8fc6`). https://github.com/Agentic-Resources/moore-automata
2. Agentic-Resources. *Brand architecture, guides, and sibling papers* (`docs/branding.md`, `docs/guide/*.md`, `matter-core.md`, `turing.md`). https://github.com/Agentic-Resources/moore-automata/blob/dev-feat/docs/branding.md
3. Agentic-Resources. *Architecture and portable programs* (`docs/architecture-hollow-opencode-c4.md`, `docs/guide/05-portable-harness-programs.md`). https://github.com/Agentic-Resources/moore-automata/blob/dev-feat/docs/architecture-hollow-opencode-c4.md
4. Agentic-Resources. *Release strategy* (`docs/release-strategy.md`). https://github.com/Agentic-Resources/moore-automata/blob/dev-feat/docs/release-strategy.md
5. Agentic-Resources. *Matter web harness catalog and guides* (`matter-web/web-mvp/src/data/harness-catalog.ts`, `src/guides/*.md`). https://github.com/Agentic-Resources/matter-web
6. Agentic-Resources. *PR #126: Stage 2 Moore Colang extensions (in review)*. https://github.com/Agentic-Resources/moore-automata/pull/126
7. Agentic-Resources. *Moore Colang v0 specification* (`docs/colang-language-spec.md`, PR #126 branch). https://github.com/Agentic-Resources/moore-automata/blob/dev-feat-colang-extensions-shell/docs/colang-language-spec.md
8. Agentic-Resources. *Harness capability matrix and core catalog* (`packages/core-model/src/harness-capabilities.ts`, `core-objects.ts`). https://github.com/Agentic-Resources/moore-automata/blob/dev-feat/packages/core-model/src/harness-capabilities.ts
9. Agentic-Resources. *Debugger service modules* (`packages/debugger/debugger-service/src/*.ts`, `server.ts`, `public/`). https://github.com/Agentic-Resources/moore-automata/blob/dev-feat/packages/debugger/debugger-service/src/harness-program-loader.ts
10. Agentic-Resources. *Single-pass secret redaction* (`packages/core-model/src/redact-secrets.ts`, tests). https://github.com/Agentic-Resources/moore-automata/blob/dev-feat/packages/core-model/src/redact-secrets.ts
11. W3C. *State Chart XML (SCXML): State Machine Notation for Control Abstraction*. https://www.w3.org/TR/scxml/
12. NVIDIA. *NeMo Guardrails* (Apache-2.0). https://github.com/NVIDIA-NeMo/Guardrails
13. NVIDIA. *Colang 2 Language Reference*. https://docs.nvidia.com/nemo/guardrails/configure-guardrails/colang/colang-2/language-reference
14. Apache Software Foundation. *Apache License, Version 2.0*. https://www.apache.org/licenses/LICENSE-2.0
15. Agentic-Resources. *`.sm v0` open automaton specification repository*. https://github.com/Agentic-Resources/moore-automata-sm
16. Effect-TS. *Effect documentation and repository*. https://effect.website/ ; https://github.com/Effect-TS/effect
17. Brown, S. *The C4 model for visualising software architecture*. https://c4model.com/
18. SQLite. *Write-Ahead Logging*. https://www.sqlite.org/wal.html
19. Moore, E. F. (1956). *Gedanken-experiments on Sequential Machines*. In C. E. Shannon & J. McCarthy (Eds.), Automata Studies, Annals of Mathematics Studies 34, Princeton University Press, 129–153. https://www.cs.cmu.edu/~cdm/resources/Moore1956-gedanken-experiments.pdf
20. OWASP. *Regular expression Denial of Service - ReDoS*. https://owasp.org/www-community/attacks/Regular_expression_Denial_of_Service_-_ReDoS
