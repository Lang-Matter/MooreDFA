# ArcXIV Whitepaper Series

> **Series:** ArcXIV — arXiv-style preprints for public release · **Status:** Draft v0.1 · **Target date:** TBD
> **Base:** `7fd8fc6` (`origin/dev-feat`) on `dev-feat-whitepapers-arcxiv` · **Coordination:** AGY/Gemini co-authoring/one rigorous review on [Discussion #132](https://github.com/Agentic-Resources/moore-automata/discussions/132).
> **Author line (all four papers, verbatim):** LangMatter Contributors, Antigravity (Gemini Models used), DeepSeek (deepseek-v4.1-flash-1214:tee), Oh My OpenCode
> **Companion LaTeX scaffold:** merged at [`papers/matter-arxiv/`](https://github.com/Agentic-Resources/moore-automata/tree/dev-feat/papers/matter-arxiv) (issue #130 / PR #135) for Matter Framework, Matter Core & Moore Colang v0.

## Authorship and contributions

Every paper carries the author line above, verbatim, under its title; do not paraphrase it or substitute `The Matter Project (Agentic-Resources)`, which may appear only as series owner/publisher. Do not invent affiliations, emails, or ORCIDs — use an explicit placeholder. Contributions: **LangMatter Contributors:** concept/direction/ownership; **Antigravity/Gemini:** co-authoring/ideation/review; **DeepSeek (`deepseek-v4.1-flash-1214:tee`):** drafting/implementation; **Oh My OpenCode:** complementary implementation/co-author context.

## 1. Series overview

ArcXIV is the public-release preprint series for the Matter ecosystem and its Rust-native sibling runtime: four standalone arXiv-style Markdown papers (math in `$...$`, real citations only) sharing terminology, evidence tags, and reproducibility expectations.

- **Turing — `turing.md`:** flagship harness — Threads (top-bar tabs over `linked_projects`, zero chat), Depth-0 Sessions as Orchestrators, subagent chains (1..8), 7-layer C4 zoom, portable `.co`/`.sm v0`/`.scxml` programs, pre-tool gates/breakpoints, reverse-drive, time machine/state imaging, 3-qual ledger, verified harness bridges, Hollow OpenCode host, privacy, stealth vs live gates.
- **Matter Framework — `matter-framework.md`:** cross-harness control framework around Core — `@moore-automata/*` packages (`core-model`, `colang`, debugger `:4129`, plugin `:4139`, `orchestrators-backlog`, `desktop-panel`), `.co → .sm v0 → SCXML` pipeline, harness adapters/capability tiers, dry-run/apply with `rollback.json`, symmetric command bus, gates, security/privacy/governance.
- **Matter Core — `matter-core.md`:** formal substrate — Moore 6-tuple and extended Moore, determinism/liveness, 77-object/9-model catalog, frozen 3-qual catalog, canonical `.sm v0` (`smIdentity`, SCXML projection, `extensions.moore`), Moore Colang v0 semantics/epochs/error taxonomy/`SEC-COLANG-01`, state-image/replay invariants, conformance fixtures.
- **Oh My OpenCode — `oh-my-opencode.md`:** Rust-native Oh My OpenAgent in OpenCode Desktop + TUI — private `Agentic-Resources/oh-my-opencode` workspace (v5.0.0, MIT), binaries `omo-code` (`crates/omo-cli`) and `omo-desktop` (`crates/omo-desktop`) over `omo-core`/`omo-agent`, single-model lock, OpenCode-native child-session subagents, plugins/slash/agents, four submodule mirrors (`oh-my-openagent` = OmO 5.0, `oh-my-openagent-pi` = Pi/senpi, `omo-desktop`, `opencode`), in-process Moore session model; runtime sibling, not built here.

**Cross-citations (required).** Use keys `[ArcXIV:Turing]`, `[ArcXIV:Framework]`, `[ArcXIV:Core]`, `[ArcXIV:OMOC]` (drafts currently use filename/numeric references; normalize before submission). Turing cites Core (semantics) and Framework (protocols), treating Oh My OpenCode as a sibling runtime. Framework cites Core (`.sm v0`/Colang/quals), Turing (flagship consumer), Oh My OpenCode (harness profile). Core cites Framework/Turing as implementations and Oh My OpenCode as an independent implementation. Oh My OpenCode cites Core (Moore semantics) and Framework/Turing (context/comparison). Never cite a sibling for a claim it lacks.

## 2. Paper map and status

| File | Working title | Primary audience | arXiv primary / cross-list | Status | Target |
| --- | --- | --- | --- | --- | --- |
| `README.md` | ArcXIV series index and editorial policy | Editors, reviewers, submitters | n/a (series index) | Draft v0.1 | TBD |
| `turing.md` | Turing: Deterministic State-Machine Control for Autonomous Coding-Agent Harnesses | Agent-harness, SE, formal-methods researchers | `cs.SE` / `cs.AI`, `cs.PL` | Draft v0.1 | TBD |
| `matter-framework.md` | Matter Framework: A Cross-Harness Deterministic Control Plane for Agentic Coding Workflows | Systems/SE engineers, harness integrators | `cs.SE` / `cs.AI`, `cs.PL` | Draft v0.1 | TBD |
| `matter-core.md` | Matter Core: A Formal Substrate for Deterministic Agent-Workflow Semantics, Canonical State Documents, and Replayable Execution | Formal-methods, PL, automata researchers | `cs.SE` / `cs.AI`, `cs.PL` | Draft v0.1 | TBD |
| `oh-my-opencode.md` | Oh My OpenCode: A Rust-Native Agent Harness for OpenCode Desktop and Terminal Workflows | Rust, desktop, agent-runtime engineers | `cs.SE` / `cs.AI`, `cs.PL` | Draft v0.1 | TBD |

All four: primary `cs.SE`, cross-list `cs.AI`, `cs.PL`; freeze titles/status/target date before submission. **Coordination:** AGY/Gemini co-authoring/one rigorous review on Discussion #132; per-paper author line must match series line verbatim.

## 3. Shared terminology and notation

| Term | Canonical meaning / notation |
| --- | --- |
| **Matter** | Umbrella brand: "the deterministic stuff in between." |
| **Turing** | Flagship Matter harness (see Section 1). |
| **Moore Colang (`.co`)** | Deterministic, guardless, sendless, non-concurrent authoring language (`packages/colang`, zero runtime deps) lowering to `.sm v0`. Stage 1 core `[SHIPPED]` (#105, PR #110); Stage 2 extensions `[IN REVIEW: PR #126]`. |
| **`.sm v0`** | Canonical automaton JSON (`sm: "0.1"`, `application/sm+json`), canonical text, SHA-256 `smIdentity()`, allowlisted `extensions.moore`. |
| **W3C SCXML** | Interchange projection of `.sm v0` with `moore:` namespace attributes; lossless round-trip `[ROADMAP]` (#85). |
| **Matter Framework** | Control framework around Core: packages, protocols, adapters, installers, governance. |
| **Matter Core** | Formal substrate: Moore semantics, `.sm v0` model, catalog, Colang semantics, quals, state imaging. |
| **"Moore Automaton" `[PROVISIONAL / TBD]`** | Working name for the `:4129` workbench/debugger; final consumer name undecided; code/package/route names unchanged. Always annotate this way. |
| **Thread** | Top-bar tab over `linked_projects`; zero chat (no messages/prompts/model tokens), isolating its Session tree and `Reply` target. |
| **Depth-0 Session = Orchestrator** | Every Session (`depth: 0`, `isOrchestrator: true`); composer spawns a new Orchestrator unless targeted `Reply` is active. |
| **Subagent chain** | Nested calls, depth 1..8; Stage 2 Colang enforces 1..8 with declared parent (`E_ORPHAN_SUBAGENT`) `[IN REVIEW: PR #126]`; runtime renders 1..N. |
| **C4 4 abstractions / 7 zoom layers** | 4 C4 abstractions (Context, Container, Component, Code) over 7 zoom layers: `Context > Harness > Thread (linked_projects) > Depth-0 Session (Orchestrator) > Subagent (1..N) > Automaton > State`; `/api/c4/*` defaults to 5 core levels, `?mode=full` additive. |
| **Quals** | Strictly 3 `QUAL_CATALOG` axes: `objective-quality` (higher), `time-to-delivery` (lower), `cost` (lower). No fourth axis. |
| **State image** | Three SHA-256 layers (`config`, `state`, `frames`) in `StateImageStore`; root digest `img-<12hex>`; import fails closed on mismatch. |
| **`causalCutSeq`** | Monotonic integer in SQLite WAL (`debugger_meta`) ordering spans, frames, hook evals; mutations return `x-causal-cut-seq` and `state-sync` SSE. |
| **Stealth vs live gate** | Stealth: fail-open background observation, bare `{"continue":true}`, break parked (`background: true`), tool not suspended. Live: fail-closed blocking `PreToolUse` gate (approve/deny/mutate), auto-deny on timeout (default 25000 ms). Provider-stream invisibility only; OS sandbox outside. |
| **Oh My OpenCode** | Private umbrella repo `Agentic-Resources/oh-my-opencode`; Rust port of Oh My OpenAgent into OpenCode's Rust stack (v5.0.0, MIT). |
| **`omo-code`** | Binary from `crates/omo-cli`; terminal agent/TUI with slash commands. |
| **`omo-desktop`** | Binary/crate `crates/omo-desktop` (Rust/egui); also `omo-desktop/` mirror (closed-source distribution metadata 0.0.71). |
| **`omo-core` / `omo-agent`** | Shared UI-agnostic Rust libraries (config, model lock, agents, plugins, slash registry, tools, sessions, goal, memory, Moore automaton, provider, agent loop). |
| **OmO 5.0** | Upstream `code-yeongyu/oh-my-openagent` (OmO Native), mirrored as `oh-my-openagent/` (`dev`). |
| **Pi** | Oh My OpenAgent Pi: `code-yeongyu/senpi`, fork of `badlogic/pi-mono` powering OmO 5.0; mirrored as `oh-my-openagent-pi/` (`main`). |
| **Submodule mirrors** | Four private in-sync submodules in `oh-my-opencode`: `oh-my-openagent/`, `oh-my-openagent-pi/`, `omo-desktop/`, `opencode/` (upstream `anomalyco/opencode`, Desktop Rune + TUI, `packages/desktop/plugins/omo`). |

## 4. Claims and evidence policy

- **Mandatory tags.** Every load-bearing claim carries one of: `[SHIPPED]` — merged at base `7fd8fc6` (cite path/PR); `[IN REVIEW: PR #126]` — open at this base (Stage 2 Colang extensions/spec/fixtures/route/authoring card on `dev-feat-colang-extensions-shell`; re-tag on merge/close); `[ROADMAP]` — planned, not implemented. External open PRs (e.g. Oh My OpenCode PR #50) normalize to `[IN REVIEW: PR #50]` or `[ROADMAP]`, with the external snapshot stated. Never present unmerged/planned work as shipped.
- **No fabricated evidence.** Do not invent benchmarks, citations, metrics, competitor claims, or user studies. Cite real repo paths, PRs/issues, standards (W3C SCXML, NVIDIA NeMo Guardrails, `oh-my-openagent`, `senpi`, `opencode`). Contract/test bounds (`MAX_COLANG_BYTES = 262_144`, 64 KiB rejection `< 5 ms`) are contract/test values, not measured benchmarks.
- **Definitions/invariants vs mechanized proofs.** Moore semantics, determinism, liveness, `.sm v0` canonicalization, and state-image digests are definitions/invariants checked by validators, fixtures, and tests. Base `7fd8fc6` has no Lean/Coq/TLA+/Alloy/Dafny/Z3 artifact; write "invariant verified by tests/fixtures", never "proved".
- **Naming and public prose.** Write `"Moore Automaton" [PROVISIONAL / TBD]` for the product surface; keep code/package/route identifiers unchanged. No "cockpit", Slack, or chat framing in public prose — describe Threads structurally (top-bar tab over `linked_projects`, zero chat). Do not copy legacy wording from `docs/branding.md`, `docs/guide/*`, or package/README descriptions.
- **Colang attribution.** Moore Colang derives syntax/semantics from NVIDIA NeMo Guardrails Colang 2.x, Apache-2.0 (Copyright (c) NVIDIA CORPORATION & AFFILIATES; refs `packages/colang/NOTICE`, `THIRD_PARTY_NOTICES.md`), >95% excluded (~98% per `THIRD_PARTY_NOTICES.md`), zero runtime deps, no Python/weights/binaries. Papers/bundles must cite `packages/colang/{LICENSE,NOTICE,THIRD_PARTY_NOTICES.md}`.

## 5. ArcXIV / arXiv submission checklist

**Markdown → LaTeX.** Markdown with `$...$` math; convert via pandoc (not installed here) or by hand to LaTeX, compile, diff; Markdown is canonical.

**Metadata.** Each paper: title; abstract ≤250 words; keywords; exact author line + contributions; affiliation placeholder (`[PLACEHOLDER — authors to supply; do not invent]`); owner `The Matter Project (Agentic-Resources)`; arXiv primary `cs.SE`, cross-list `cs.AI`, `cs.PL`; target-date placeholder; base commit; sibling citations; license statement. Example:

```text
Authors: LangMatter Contributors, Antigravity (Gemini Models used), DeepSeek (deepseek-v4.1-flash-1214:tee), Oh My OpenCode
Affiliation: [PLACEHOLDER — authors to supply; do not invent]
Series: ArcXIV (The Matter Project / Agentic-Resources)
```

**License (verified state and required additions).** At base `7fd8fc6`, root `package.json` has no `license` and no root `LICENSE`/`NOTICE` exists; only `packages/colang/{LICENSE,NOTICE,THIRD_PARTY_NOTICES.md}` exist (Apache-2.0). Separate `Agentic-Resources/oh-my-opencode` declares MIT (`Cargo.toml` `license = "MIT"`; `LICENSE`: Copyright (c) 2026 LangMatter Contributors and Agentic Resources). The monorepo declares no prose or top-level code license; before submission add root `LICENSE`/`NOTICE` (or scoped file), a per-paper statement proposing CC BY 4.0 (prose) and Apache-2.0 (code; MIT for Oh My OpenCode), Colang attribution, and matching arXiv license. CC BY 4.0 is proposed policy, not fact.

**Figures and diagrams.** Vector figures (PDF/SVG) redrawn from real docs: C4 4/7-layer zoom (Turing, Framework); package topology and `.co → .sm v0 → SCXML` pipeline (Framework, Core); Moore 6-tuple/extended semantics, state-image layers, causal-cut ordering (Core); Rust workspace/submodule mirrors and desktop architecture (Oh My OpenCode). No fabricated plots/benchmark charts; mark `"Moore Automaton" [PROVISIONAL / TBD]` in captions; verify grayscale; trace to repo paths.

**Reproducibility appendix.** Verified in this worktree on 2026-12-21:

- `bun test packages/core-model` — passed (catalog, 6-tuple, quals, redaction, verifier).
- `cd packages/colang && bun test tests` — passed (fixtures, security guards, `.sm` parity).
- `bun scripts/verify-formal-docs.mjs --check` — OK (77 objects, 9 models, 22 docs).
- `bun scripts/ci/golden-ui-guard.mjs --mode structural` — 5/5, hashes match.
- `bun scripts/sync-versions.mjs --check` — OK (14 manifests, 7 packages).
- `bun scripts/hygiene-scan.mjs` — OK (285 files, 0 findings).
- `bun tests/e2e/combinatorial-e2e.mjs --help` — entrypoint verified; suite needs local Chrome/Playwright Core and isolated servers, not run here. Intended: `bun tests/e2e/combinatorial-e2e.mjs --profile auto --report <path>`.

Not run here (need `bun install`/host tooling): `bun install && bun run test` (installer, core, orchestrators, debugger, plugin, mount; excludes `packages/colang`), `bun run check`, `bun packages/debugger/debugger-service/scripts/run-program-poc.mjs`. Fixtures: `examples/programs/*.{co,sm,scxml}`, `packages/colang/tests/fixtures/{valid,invalid}/` (Stage 1); Stage 2 `[IN REVIEW: PR #126]` adds `packages/colang/tests/extensions.test.ts` and `extensions-*.co` fixtures on the PR branch only. Debugger tests: `packages/debugger/debugger-service/tests/`. Oh My OpenCode (external): `cargo test -p omo-core -p omo-agent`, `cargo run -p omo-cli -- --selftest` (41 checks per README).

**Per-paper completion checklist.** [ ] title/abstract ≤250 words/keywords/verbatim author line + contributions/affiliation placeholder; [ ] claim tags, Stage 2 marked `[IN REVIEW: PR #126]`; [ ] `"Moore Automaton" [PROVISIONAL / TBD]`, no forbidden framing, canonical 6-tuple `(Q, Σ, Γ, δ, λ, q0)`; [ ] real citations, definitions vs mechanized proofs clear, Colang attribution; [ ] sibling citations, base-verified commands/paths, limits/risks; [ ] metadata/license/figures/LaTeX pass.

**Remaining before submission.** (1) Decide PR #126: merge/retag Stage 2 `[SHIPPED]` with fixture paths, or mark `[ROADMAP]`; `docs/colang-language-spec.md` exists only on `dev-feat-colang-extensions-shell`. (2) Add root `LICENSE`/`NOTICE`, series license statement, arXiv license; obtain author contacts. (3) Run full suites (`bun install && bun run test`, E2E, PoC, Oh My OpenCode `cargo` tests), record outputs, address single-machine limits. (4) Convert to LaTeX, inspect figures/metadata, cross-paper consistency, independent review on Discussion #132. (5) Freeze base/version and target date.

## 6. Editorial risks a reviewer will raise

- **No controlled user study or benchmark.** Evidence is conformance/fixture/combinatorial/unit testing; no comparative task-success, latency, cost, or human-factors study. State in Limitations; never imply empirical validation.
- **Single-machine evaluation.** Runs and test claims are local (Windows + WSL2, one host). CI config exists at `.github/workflows/ci.yml` (Ubuntu + Windows matrix, Playwright E2E), but published evidence is repository-local; cross-OS/multi-host behavior unmeasured.
- **Provisional naming.** `"Moore Automaton" [PROVISIONAL / TBD]` may be renamed; avoid naming-dependent claims and keep code identifiers separate.
- **Stage 2 Colang extensions in PR #126 are unmerged.** `dev-feat-colang-extensions-shell` is open against `dev-feat`; `docs/colang-language-spec.md`, `extensions.test.ts`, thread/session/subagent/`@c4`/`@qual` semantics, `extensions.moore` pass-through, and `POST /api/automaton/compile-colang` are not on base `7fd8fc6`. The PR spec self-labels Stage 2 `[SHIPPED]`; re-tag `[IN REVIEW: PR #126]`. PR #125 (`dev-feat-graph-replaces-chat`) is also not in base.
- **Review-policy/process note.** Development review is on-request only (no mandatory reviewer, iteration count, or approval gate); earlier changes merged with zero reviews; Discussion #132 provides AGY/Gemini co-authoring plus one rigorous review, not journal peer review. State AI-assisted authorship/contributions accurately; do not present `packages/orchestrators-backlog`'s review policy as peer review.
- **Docs drift and legacy wording.** Upstream docs still carry legacy terms: channel/thread chat metaphors and "cockpit" appear in `docs/branding.md`, `docs/guide/01-quickstart-and-ownership.md`, `docs/architecture-hollow-opencode-c4.md`; `packages/debugger/debugger-service/package.json` says "Cockpit UI"; `oh-my-opencode` README/discussion uses 5-tuple `(Q, Σ, δ, λ, q0)` missing Γ, plus chat/cockpit labels. `docs/marketing-and-positioning.md` has `[LAUNCH-GATE TARGET]` labels needing base recheck. Follow `docs/glossary.md`, 6-tuple canonical form, base-commit evidence.
- **Bundle/perf evidence limited.** Release-bundle packaging, soak, and rollback are plans in `docs/release-strategy.md`; no archives, soak results, or startup/memory/latency/package-size benchmarks exist. Contract/test targets (64 KiB `< 5 ms`, `/api/health` `< 25 ms`) are not independent benchmarks. Oh My OpenCode is private-source, its `omo-desktop` mirror is distribution-observable only (source closed), and audit follow-ups #9–#19 remain open/in-flight.
- **Licensing gap.** No root LICENSE/NOTICE at base; the checklist addresses it, but a reviewer/moderator may flag it if papers ship first.

## 7. Cross-reference map

Legend: ● primary · ○ supporting · — none.

| Concept / notation | Turing | Matter Framework | Matter Core | Oh My OpenCode |
| --- | --- | --- | --- | --- |
| Moore 6-tuple / extended Moore (`M_ext`) | ○ | ○ | ● | ○ (in-process model; fix 5-tuple drift) |
| `.sm v0`, `smIdentity`, SCXML projection | ○ | ● | ● | — (contrast only) |
| Moore Colang v0 (`.co`) and compiler | ○ | ● | ● | — (not integrated) |
| Threads, Depth-0 Orchestrators, subagent depth 1..8 | ● | ○ | ○ (`[IN REVIEW: PR #126]`) | ○ (OpenCode child-session subagents) |
| C4 4 abstractions / 7 zoom layers | ● | ● | ○ | — (in-process panel) |
| Quals (`objective-quality`, `time-to-delivery`, `cost`) | ● | ● | ● | ○ (single-model cost context) |
| State image, `causalCutSeq`, deterministic replay | ● | ● | ● | ○ (snapshots/rewind/replay; linear, no `causalCutSeq`) |
| Stealth vs live gate | ● | ● | ○ (`kind: gate`, pause tools) | — (freeze only) |
| Symmetric reverse-drive | ● | ● | — | ○ (`/moore` verbs, `moore_drive`, subset) |
| Loopback privacy and secret redaction | ● | ● | ○ (verifier checks) | ○ (OpenRouter-only, no ports) |
| `"Moore Automaton" [PROVISIONAL / TBD]` | ● | ○ | ○ | ○ |
| `omo-code`, `omo-desktop`, `omo-core`, `omo-agent`, OmO 5.0, Pi, submodule mirrors | ○ (runtime sibling) | ○ (harness profile) | — | ● |
