<div align="center">

# MooreFSM — by LangMatter

### *"The deterministic stuff in between."*

**Deterministic state-machine IDE (`MooreFSM`), visual Moore debugger, and cross-harness workflow substrate for agentic coding tools — powered by [LangMatter.ai](https://LangMatter.ai).**

<p>
  <a href="https://LangMatter.ai"><img alt="LangMatter.ai" src="https://img.shields.io/badge/LangMatter.ai-Web-1F1D1A?style=flat-square&logoColor=F5F2EB"></a>
  <img alt="Runtime: Bun / TypeScript" src="https://img.shields.io/badge/Runtime-Bun%20%2F%20TypeScript-9A6B2F?style=flat-square">
  <img alt="Orchestrators: 516/516" src="https://img.shields.io/badge/Orchestrators-516%2F516-2E6F52?style=flat-square">
  <img alt="Colang: 38/38" src="https://img.shields.io/badge/Colang-38%2F38-2E6F52?style=flat-square">
  <img alt="Golden UI Guard: Strict" src="https://img.shields.io/badge/Golden%20UI%20Guard-Strict%2014%2F14-9E3E3A?style=flat-square">
  <img alt="Formal Model: 77 Core Objects / 9 Models" src="https://img.shields.io/badge/Formal%20Model-77%20Objects%20%C2%B7%209%20Models-1F1D1A?style=flat-square">
</p>

<p>
  <a href="https://LangMatter.ai"><strong>LangMatter.ai</strong></a> ·
  <a href="#visual-showcase">Visual Showcase</a> ·
  <a href="#runtime-architecture">Architecture</a> ·
  <a href="#7-layer-c4-zoom-map">C4 Map</a> ·
  <a href="#formal-model-and-reverse-drive-loop">Formal Model</a> ·
  <a href="#quick-start-and-verification">Quick Start</a> ·
  <a href="https://github.com/Agentic-Resources/moore-automata">Repository</a>
</p>

<br>

<img src="docs/assets/screenshots/moore-2panel-light.png" alt="LangMatter Moore Automaton 2-panel hollow shell in warm parchment theme showing the 6-state Ralph Verified workflow graph, active BP: Bash gate, Time-Travel trail, Transition Table, Moore Output Table, and live Moore Colang (.co) side panel" width="100%">

<sub><strong>Live <code>:4129</code> Workbench — Warm Parchment (<code>#F5F2EB</code>) · 2-Panel Hollow Shell (<code>?panels=2</code>)</strong><br>
6-state <code>Ralph Verified</code> workflow with 42° colored-pencil hatch nodes, live <code>BP: Bash</code> gate, Time-Travel trail, Transition &amp; Moore Output tables, and live Moore Colang (<code>.co</code>) state inspector.</sub>

</div>

---

> **Brand Architecture ([`docs/branding.md`](docs/branding.md)):** **LangMatter** (`https://LangMatter.ai`) brings **Matter** (*"The deterministic stuff in between"*) to life across agentic harnesses: **`Oh, My OpenCode²`** is the public open-source harness repo; **`Turing`** is the flagship IDE on `LangMatter.ai` (extended with custom LangMatter plugins); **`MooreFSM`** is the `:4129` visual state-machine IDE & debugger; **Moore Colang** (`.co`), `.sm` v0, and W3C SCXML are the authoring/interchange languages; and **Matter Core** (`@moore-automata/*`) is the substrate. Existing TypeScript symbols, packages, CLI flags, and HTTP routes stay unchanged.

---

## Visual Showcase

Zero chat feed, zero composer chrome, zero cold-slate trace dashboards. The **Moore Graph** (`#canvas-panel`) owns the primary workspace in warm archival parchment (`#F5F2EB`) and warm dark study (`#161513`), while secondary debugger surfaces live in the collapsible right Side Panel.

### Light & Dark Study Themes (`?panels=2`)

| Warm Parchment (`#F5F2EB`) | Warm Dark Study (`#161513`) |
| :---: | :---: |
| <a href="docs/assets/screenshots/moore-2panel-light.png"><img src="docs/assets/screenshots/moore-2panel-light.png" alt="2-panel hollow shell in warm parchment light theme" width="100%"></a> | <a href="docs/assets/screenshots/moore-2panel-dark.png"><img src="docs/assets/screenshots/moore-2panel-dark.png" alt="2-panel hollow shell in warm dark study theme" width="100%"></a> |
| Full 6-state graph, highlighted `slice_done` edge, `q₃ (IMPLEMENT)` row active in both tables, live `.co` spec & transition breakpoints. | Same live state and formal tables in warm dark study (`#161513` / `#1E1C19` with vellum `#EDE8DE`). |

### Full-Canvas 1-Panel Graph (`/?panels=1`)

<p align="center">
  <a href="docs/assets/screenshots/moore-1panel-canvas.png"><img src="docs/assets/screenshots/moore-1panel-canvas.png" alt="1-panel full-canvas Moore Graph view at /?panels=1" width="100%"></a>
  <br>
  <sub><strong><code>/?panels=1</code> Full-Canvas Mode</strong> — 100% of the primary viewport dedicated to the interactive Moore Graph, outgoing transition chips, and Time-Travel scrubber.</sub>
</p>

### Side-Panel Inspectors (Breakpoints, Hooks, OMC Parity & Quals)

| Hooks & `stream-json` Breakpoints (`Hooks` tab) | OMC Parity & `Quals: 3` (`OMC` tab + `More` menu) |
| :---: | :---: |
| <a href="docs/assets/screenshots/moore-inspector-breakpoints.png"><img src="docs/assets/screenshots/moore-inspector-breakpoints.png" alt="Hooks and Breakpoints inspector tab with 54 Claude stream-json breakpoints, Hook Dry-Run, Branch Cloner, and Port-at-Boundary Translator" width="100%"></a> | <a href="docs/assets/screenshots/moore-inspector-omc-quals.png"><img src="docs/assets/screenshots/moore-inspector-omc-quals.png" alt="OMC Parity tab showing 30/30 subsystems, 100% parity coverage, 606 source files, and More menu displaying Simple Mode and Quals: 3" width="100%"></a> |
| 54 Claude `stream-json` breakpoints (`^Write$`, `^Bash$`, `^Edit$`, `^mcp__omc$`), enumerated Hook Dry-Run, `effect_frame_v1` Branch Cloner, and Port-at-Boundary Translator. | 30/30 OMC subsystems (100% parity across 606 source files), discovered skills/agents/hooks, and the `More` popover exposing `Simple Mode` and `Quals: 3`. |

---

## Runtime Architecture

```mermaid
flowchart LR
  subgraph UI["Hollow OpenCode 1–2 Panel Host (:4129)"]
    SHELL["data-shell=&quot;hollow&quot; · ?panels=1|2 · ?legacy=1<br/>Warm Parchment #F5F2EB / Dark Study #161513"]
    FROZEN["Golden UI (Frozen Release 1.0)<br/>canvas-svg.js · styles.css:1-691 · renderMooreTables()"]
    ADDITIVE["Additive Hollow Chrome (/assets/*)<br/>hollow-shell.css · hollow-canvas.js · hollow-shell.js"]
    SHELL --> FROZEN
    SHELL --> ADDITIVE
  end

  subgraph CORE["Matter Core &amp; Authoring"]
    MODEL["packages/core-model<br/>Moore 6-tuple (Q, Σ, Γ, δ, λ, q0)<br/>77 Objects · 9 Models · QUAL_CATALOG"]
    COLANG["packages/colang<br/>Moore Colang (.co) Compiler &amp; Verifier<br/>38/38 Tests"]
    SPEC["Interchange Formats<br/>W3C SCXML (moore:) · .sm v0 · Evals"]
  end

  subgraph CTRL["Control Plane &amp; Surfaces"]
    DBG["packages/debugger<br/>Time Machine · Gates · State Images<br/>Reverse-Drive · C4 Zoom · MCP"]
    PLUGIN["packages/plugin<br/>OpenCode v2 Sidecar (:4139)"]
    DP["packages/desktop-panel<br/>Rune Side Panel"]
    OBP["packages/orchestrators-backlog<br/>Offline Orchestrators · Backlog<br/>Review Policy · Stall Recovery"]
    INST["packages/installer-core<br/>Cross-Harness Provisioning Core"]
  end

  SHELL --> DBG
  DBG --> MODEL
  DBG --> COLANG
  DBG --> OBP
  SHELL --> DP
  PLUGIN --> SHELL
  INST --> PLUGIN
  INST --> DBG
  COLANG --> SPEC
  MODEL --> SPEC
```

**Shell contract:** `data-shell="hollow"`, `?panels=1|2`, `?legacy=1`, warm parchment `#F5F2EB` / dark study `#161513`. **Zero chat in LangMatter's Moore workbench** — the **Moore Graph (`#canvas-panel`) replaces 100% of OpenCode's main chat space** (`flex: 1 1 0%` alongside a collapsible `340–380px` right Side Panel, `100%` in `1-Panel` mode), while secondary tools (`Author`, `Spec`, `OMC`, `Hooks`, `X-Ray`) reside in `#inspector-panel` / `packages/desktop-panel`.

**Golden UI Freeze:** `canvas-svg.js`, `styles.css:1-691`, and `renderMooreTables()` remain frozen and byte-identical to Release 1.0 (`85d5092`). Hollow chrome loads strictly from additive `public/hollow-shell.css`, `public/hollow-canvas.js`, and `public/hollow-shell.js` served at `/assets/*`, guarded by `scripts/ci/golden-ui-guard.mjs --profile hollow-shell --mode strict`.

---

## 7-Layer C4 Zoom Map

Four honest C4 abstractions (**Context**, **Container**, **Component**, **Code**) mapped cleanly onto seven operational zoom layers:

```mermaid
flowchart TB
  subgraph C4_1["C4 · Context"]
    L1["1 · Context<br/>Multi-harness ecosystem &amp; loopback boundary (127.0.0.1)"]
  end

  subgraph C4_2["C4 · Container"]
    L2["2 · Harness<br/>Turing · Antigravity · Claude Code · Codex · OpenCode · OMC"]
    L3["3 · Thread (linked_projects)<br/>Zero-context inline tabs in single top bar"]
  end

  subgraph C4_3["C4 · Component"]
    L4["4 · Depth-0 Session (Orchestrator)<br/>Root coordinator with replay &amp; qual ledger"]
    L5["5 · Subagent (1..N)<br/>Scoped specialist workers &amp; review nodes"]
    L6["6 · Automaton<br/>Formal Moore / Mealy / DFA / SCXML machine"]
  end

  subgraph C4_4["C4 · Code"]
    L7["7 · State (q ∈ Q)<br/>Output λ(q) ∈ Γ · Tool Breakpoints · Guards · Edges"]
  end

  L1 --> L2 --> L3 --> L4 --> L5 --> L6 --> L7
```

- **Threads & zero-chat shell:** **Threads** are zero-context `linked_projects` tabs inline in the single top bar (no left sidebar, no stacked strips). The **Moore Graph** occupies 100% of the primary workspace (`GET /?embed=canvas-stage` or `/?panels=1`). Sibling `packages/orchestrators-backlog` tracks external multi-agent orchestration threads offline.
- **Iconography:** Quiet paper-pencil SVGs denote harnesses; **Plugins** uses the puzzle-piece icon.
- **Quals (frozen 3-axis catalog):** `QUAL_CATALOG` contains strictly three axes — `objective-quality`, `time-to-delivery`, and `cost`.

---

## Formal Model and Reverse-Drive Loop

```mermaid
flowchart LR
  subgraph AUTHOR["1 · Author &amp; Interchange"]
    SRC[".co (Moore Colang) · .sm v0<br/>W3C SCXML (moore: namespace)<br/>GET /api/moore/options"]
  end

  subgraph VERIFY["2 · Static Guarantees"]
    VAL["validateStructuredDefinition()<br/>Reject duplicate (from, event) / (from, event, guard)"]
    LIVE["analyzeLiveness()<br/>deadlockFree (sinkStates = 0)<br/>allReachable (unreachableStates = 0)"]
  end

  subgraph RUN["3 · Extended Moore Runtime"]
    STEP["M_ext = (Q, Σ, Γ, δ, λ, q0, F, B)<br/>δ(q, σ) → (q', λ(q'))"]
    MODE{"Reverse-Drive Mode"}
    STEALTH["Stealth (Fail-Open)<br/>{&quot;continue&quot;: true} · Passive Trace"]
    GATE["Live Gate (Fail-Closed)<br/>PreToolUse · / Breakpoints B"]
  end

  subgraph DEBUG["4 · Pause, Fork &amp; Eval"]
    FORK["Freeze · Redefine-at-BP<br/>Fork (Letter F) · SHA-256 Replay<br/>State Images (Letter H1)"]
    QUAL["3-Qual Ledger<br/>objective-quality · time-to-delivery · cost"]
  end

  SRC --> VAL --> LIVE --> STEP --> MODE
  MODE -->|"MOORE_STEALTH=1"| STEALTH
  MODE -->|"Active BP / Gate"| GATE
  STEALTH --> QUAL
  GATE -->|"Pause / Mutate / Deny"| FORK
  FORK -->|"Resume δ"| STEP
  FORK --> QUAL
```

### Moore 6-Tuple & Extended Runtime Reference

| Symbol | Role | Guarantees & Notes |
| :---: | :--- | :--- |
| `Q` | Finite state set | Visualized as 42° pencil-hatched SVG nodes (`initial`, `normal`, `gate`, `accept`, `error`) |
| `Σ` | Input event alphabet | Enumerated select-only events via `GET /api/moore/options` (no free-field drift) |
| `Γ` | Output alphabet | Mandatory 6th element (`output-alphabet`) on both `moore` and `mealy` in `packages/core-model` |
| `δ` | Transition function | Deterministic for `moore`, `mealy`, and `dfa`; distinct guards required on shared `(from, event)` |
| `λ` | Output function | `λ : Q -> Γ` (state-determined output shown inside every node and Moore Output Table) |
| `q0` | Initial state | Entry arrow target and Step 0 Time-Travel anchor |
| `F, B` | Accepting states & Breakpoints | Extended runtime `M_ext = (Q, Σ, Γ, δ, λ, q0, F, B)` for stop gates & `/` tool breakpoints |

- **Bidirectional catalog:** `CORE_OBJECTS` ↔ `COMPUTATIONAL_MODELS` is 100% symmetric (**77 core objects across 9 models**), verified automatically by `bun run test:formal-docs`.
- **Deep references:** [Glossary](docs/glossary.md) · [Hollow OpenCode & C4 Architecture](docs/architecture-hollow-opencode-c4.md) · [Letter B Core Objects](docs/letter-b-core-objects.md) · [SCXML Spec](docs/state-definition-scxml.md) · [Release Strategy](docs/release-strategy.md)

---

## Repository Packages

| Path | Role |
| :--- | :--- |
| `packages/core-model` | Canonical 77-object catalog, 9 computational models, harness capability matrix, enumerated authoring options, frozen 3-qual catalog |
| `packages/colang` | Moore Colang (`.co`) lexer, parser, verifier, and `.sm v0` emitter (`38/38` tests across 4 files) |
| `packages/debugger` | Debugger service (`:4129`), Hollow OpenCode 1–2 Panel host, C4 7-layer zoom, time machine, state images, gates, reverse-drive, program loader |
| `packages/plugin` | OpenCode v2 plugin + loopback sidecar (`:4139`) |
| `packages/orchestrators-backlog` | Offline orchestrators, backlog, review policy, stall recovery, Rune side-panel GUI |
| `packages/desktop-panel` | LangMatter / Moore side panel for OpenCode Desktop (Rune) |
| `packages/installer-core` | Shared cross-harness provisioning and install planner |
| `dev/mount` | TUI/GUI mount research and terminal/window stream hardening suites |
| `scripts` & `examples/programs` | CI guards (`golden-ui-guard.mjs`, `verify-formal-docs.mjs`, `check-windows-hide.mjs`, `hygiene-scan.mjs`), version sync, deploy helpers, bundled `.co`/`.sm`/`.scxml` programs |

---

## User Mastery Guide & Portable Programs

1. [01 — Quickstart & Workspace Ownership](docs/guide/01-quickstart-and-ownership.md) — `:4129` boot, Thread/Session model, 7-layer C4 zoom.
2. [02 — Reverse-Driving: Stealth vs Live Blocking Gates](docs/guide/02-reverse-driving-stealth-and-live.md) — fail-open Stealth vs fail-closed `PreToolUse` gates.
3. [03 — Debugging Workflows, Cost Evals & Real Use Cases](docs/guide/03-debugging-workflows-and-use-cases.md) — breakpoints, redefine-while-paused, `WORKFLOW_QUAL_CATALOG` evals.
4. [04 — Forking (`Letter F`), Deterministic Replay & State Imaging (`Letter H1`)](docs/guide/04-forking-and-state-imaging.md) — freeze, fork, SHA-256 replay, state images.
5. [05 — Portable `.sm` / `.scxml` / `.co` Cross-Harness Programs](docs/guide/05-portable-harness-programs.md) — dry-run plan, load, rollback-safe adapters.

```bash
bun packages/debugger/debugger-service/server.ts
bun packages/debugger/debugger-service/cli.ts program plan examples/programs/multi-harness-orchestrator.co --target auto
bun packages/debugger/debugger-service/cli.ts program load examples/programs/forking-ab-hypothesis.sm --target antigravity
bun packages/debugger/debugger-service/scripts/run-program-poc.mjs
```

---

## Quick Start and Verification

Full walkthroughs live in the wiki: [Home](wiki/Home.md), [Quick Start QA](wiki/Quick-Start-QA.md), and [wiki README](wiki/README.md). QA uses real local Chrome via Playwright Core — **no PinchTab for E2E** — and **no ElevenLabs**.

```bash
bun install
bun run test
bun run check
bun run test:formal-docs
bun scripts/ci/golden-ui-guard.mjs --profile hollow-shell --mode strict
```

### Key Environment Variables

| Variable | Default / Notes |
| :--- | :--- |
| `DEBUGGER_PORT` / `DEBUGGER_HOST` | `4129` / `127.0.0.1` (loopback-only local control) |
| `DEBUGGER_DB_PATH` | SQLite persistence path for debugger sessions & state images |
| `DEBUGGER_TOKEN_FILE` | Bearer token file for `:4129` local auth |
| `MOORE_DISCOVERY_TTL_MS` | `20000` |
| `MOORE_SCREENSHOTS_DISABLED` | Disable local screenshot capture |
| `MOORE_PUBLISH` | `local` default (keeps screenshot commits local) |
| `MOORE_CAPTURE_MODE` / `MOORE_DESKTOP_FALLBACK` | Capture strategy controls |
| `MOORE_STEALTH` | Enable fail-open Stealth reverse-drive tracing |

---

## Status, History & Provenance

- **Shipped core capabilities:** core model + SCXML, Moore Colang (`.co`), harness adapters, stealth mode, `/` breakpoints, redefine-at-breakpoint, fork orchestration, state imaging, C4 7-layer zoom + MCP, simple mode, control icons, Hollow OpenCode 1–2 panel shell, shared installer core, and strict CI/TDD guards.
- **Optional within-scope companion:** `G/A/C/O/M` harness badge variant (never required for the default shell).
- **History & consolidation:** Chronological Letter B–K notes live in [CHANGELOG.md](CHANGELOG.md); monorepo consolidation provenance across `packages/plugin`, `packages/debugger`, and `packages/orchestrators-backlog` lives in [docs/migration.md](docs/migration.md).
- **Repository:** **LangMatter** (`Agentic-Resources/moore-automata`) — [https://github.com/Agentic-Resources/moore-automata](https://github.com/Agentic-Resources/moore-automata) · [https://LangMatter.ai](https://LangMatter.ai)

---

## Contributors & Acknowledgements

- **Oh My Agent (`oh-my-agent`)** — *"the accidental framework"* that helped build, coordinate, and orchestrate LangMatter and MooreFSM.
- **LangMatter Contributors** — Core architecture, formal Moore state-machine runtime, Hollow OpenCode workbench, and cross-harness adapters.
- **Third-Party Acknowledgements** — Moore Colang (`.co`) draws pruned syntax lineage from `NVIDIA-NeMo/Guardrails` (Apache-2.0); see [`packages/colang/NOTICE`](packages/colang/NOTICE) and [`packages/colang/THIRD_PARTY_NOTICES.md`](packages/colang/THIRD_PARTY_NOTICES.md).
