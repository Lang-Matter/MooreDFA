# Core Functions and UI

This page tours every major surface and the core functionality behind it. For a task-first path, start with
[Quick Start: QA with Reverse Driving](Quick-Start-QA).

## Core concepts in one screen

- **Moore machine**: `(Q, Σ, Γ, δ, λ, q0)` (runtime authoring extends it to `M_ext = (Q, Σ, Γ, δ, λ, q0, F, B)`). The output `λ(q) ∈ Γ` depends only on the current state. Every state row in the **Moore Output Table** is its output; every edge is a transition labelled by an input symbol (event).
- **State kinds**: `initial`, `normal`, `gate`, `accept`, `error`. Gates can carry breakpoint tools
  (`pause:Bash`, …); accepting states produce the default output `1`.
- **Transition**: `from → to` on an `event`, with an optional `guard` (condition), optional `action`
  (`allow`, `pause`, `deny`, `mutate`, `block`, `warn`) and a `breakpoint` flag.
- **Run / frames**: every step appends a frame (`fromState`, `toState`, `event`, `guardMatched`,
  `breakpointHit`, `contextJson`, `timestamp`).
- **Liveness**: the compiler reports `deadlockFree` (`sinkStates.length === 0`), `allReachable` (`unreachableStates.length === 0`), `unreachableStates`, and `sinkStates`.
- **causalCutSeq**: a monotonically increasing sequence number attached to every command/span; responses carry
  `x-causal-cut-seq`, SSE events carry it in the payload.

## Surfaces

### 1. OpenCode Desktop (Rune) side panel — `Moore Automata`

Welcome header:

- **Attach** dropdown (top-left): lists detected harnesses from `GET /api/harnesses/discover`; supported entries
  can be attached/detached (persisted in the debugger data dir), unsupported entries are labeled `Unsupported ·`
  and blocked.
- **Online/Offline** pill for the debugger (`/api/health`), **Reload** (re-fetch detection/options/attached and
  reload the active embed), **Open in new tab**, discovery summary text (detected / supported / unsupported /
  running), and the attached-harness pill.
- **Sections** row: **Review** (`review:changes`), **Orchestrators** (`orchestrator-backlog:main`), **Terminal**
  (`terminal:main`) open the sibling side-panel tabs through the Layout service.
- **Moon titlebar item**: cycles System → Dark → Light; initial value follows the OS scheme.

Tabs:

- **Moore** — embeds `http://127.0.0.1:4129/?embed=canvas-stage&theme=…` (the golden canvas stage).
- **Remote Web** — embeds the full Cockpit at `http://127.0.0.1:4129/`.
- **Harnesses** — all detected harnesses with kind, surfaces, running/version, per-harness **Attach** button,
  red highlight for unsupported tools, and a capability line from the harness's `capabilities` summary
  (`N core objects · roles … · gates …`, or `Capabilities: unavailable (no adapter)` for red entries).
- **Builder** — select-only authoring (no free-text inputs): automaton name select, machine kind select, state
  candidate/kind/output selects + **Add State**, from/to/event/guard/action selects + **Add Transition**. Each
  action posts to `POST /api/automaton/compile-definition`.

Install location: `%APPDATA%\rune-opencode.stable\plugins\moore-automata\`. The app hashes plugin files and asks
once to trust changed files.

### 2. Cockpit (remote web) — `http://127.0.0.1:4129/`

Top bar controls:

| Control | Shortcut | What it does |
|---|---|---|
| **Step** | `Space` | Advance using the outgoing transitions (uses target/event chips or the first outgoing edge) |
| **Back** | — | Time-travel one step back |
| **Freeze / Resume** | `F` | Freeze blocks stepping (`POST /api/automaton/freeze {frozen:true/false}`) |
| **Reset** | `R` | Time-travel to step 0 |
| **Theme** | `T` | Toggle light/dark |
| **⌘K** | `Ctrl+K` | Command palette: step/back/freeze/reset/theme/canvas style/Add State/tab switches/preset loads |

Canvas panel:

- **Authoring bar**: automaton-name select (populated from existing automatons, presets and structured names),
  **Compile Automaton** button, preset chips, and the structured definition group:
  - Machine row: machine kind select, state candidate select, state kind select, output select, **Add State**.
  - Transition row: from-state select, to-state select, event select, guard select, **Add Transition**.
  - Summary line: `Structured <model> · N states · M transitions — enumerated controls only.`
  - Everything compiles through `POST /api/automaton/compile-definition` (values are validated against
    `GET /api/moore/options`; unknown values return HTTP 400).
- **Toolbar**: **+ Add State** (dialog with enumerated state candidate, kind, output, connect-from and event
  selects), **Connect Edge** (toggle connect mode; or Shift+drag between nodes), **Colored Hatch / Classic Ink**
  (canvas style toggle, persisted in `localStorage`), **Auto Layout**.
- **Canvas**: drag nodes, Shift+drag to wire, click an edge pill to toggle its transition breakpoint, click an
  outgoing event chip or table cell to step. The sketch-style graph is preserved byte-identical by the golden UI
  freeze guard (`canvas-svg.js`, `styles.css` lines 1–691, `renderMooreTables()`).
- **Outgoing Events** chips: one per outgoing transition from the current state; `●BP` marks a breakpoint.
- **Time-Travel** bar: step-0 chip plus one chip per recorded frame (breakpoint hits marked `●BP`).
- **Transition Table**: rows are states, columns are the first five distinct input symbols; clicking a cell from
  the current state steps; Shift+click cycles the target state (rewrites the structured definition and
  recompiles).
- **Moore Output Table**: present state → output (accepting, breakpoint and classic Moore `q` labels).

Inspector tabs:

- **Spec & API** — selected-state inspector (kind, output, state count, transition count, breakpoint tools),
  **Transition Breakpoints** toggles, **Mermaid stateDiagram-v2** with **Copy Mermaid**, and **Agent Co-Pilot API
  & MCP** quick commands (generated from `GET /api/automaton/agent-manifest`, each with **Copy curl**).
- **OMC Parity** — Oh My Open Claude parity: subsystem table with filter/rescan, discovered OMC primitives
  (skills, agents, hooks), and **1-Click State Machine Presets** cards with **Load Automaton** buttons.
- **Hooks & BP** — Claude stream-json **Breakpoints** (tool-pattern select, action select, reason select,
  **Add Breakpoint**, **Test stream-json Ingest**), **Hook Dry-Run** (enumerated hook command/event/payload
  selects), **effect_frame_v1 Branch Cloner** (scores candidate input patches), **Port-at-Boundary Translator**
  (`Port → codex-cli | opencode | antigravity`), and Claude session metadata.
- **CDP X-Ray** — **6-Harness Live Probe** (`/api/harnesses/probe`), **Workspace Hook Audit**, **Live CDP Visual
  X-Ray Runner** (`/api/cdp/xray`) and **A/B Visual Diff** (`/api/cdp/diff`), plus dev-loop handoffs from
  `/api/handoffs`.

### 3. Live streams and SSE

- `GET /api/ui/watch` is the Server-Sent Events stream used by the UI. Events: `hello` (with recent buffer),
  `state-sync` (mutating commands with `verb`, `origin`, `causalCutSeq`, `automatonId`, `currentState`,
  `stepCount`, `pausedCount`), `ui-command` (UI/canvas verbs from any origin), `ui-change`.
- `GET /livestream` is a standalone HTML live view of the debugger.

## Key functionality details

### Presets

Built-in presets (also in the Cockpit chips/cards and `GET /api/omc/catalog`):

| Preset id | Name |
|---|---|
| `moore-machine-b` | Moore Machine B (1956 Classic) — 4 states, starts at `Q4`, accepts `Q4`; inputs `0`/`1` |
| `omc-ralph-classic` | OMC Ralph Verified Loop |
| `omc-team-pipeline` | OMC Team Staged Pipeline |
| `omc-factory-frontier` | OMC Factory Map-Frontier |
| `omc-autopilot` | OMC Autopilot Autonomous Build |
| `omc-ultraqa` | OMC UltraQA Hardening Cycle |
| `claude-stream-stepper` | Claude Code Stream-JSON Stepper |

Load with the UI chips/cards or `POST /api/omc/load-preset {presetId}` / reverse verb `preset.load`.

### OMC combos

`GET /api/omc/combos` and `POST /api/omc/combos/run {comboId}` run curated multi-feature automata that combine
OMC + debugger features:

| Combo id | Components |
|---|---|
| `ralph+cdp+hooks` | OMC Ralph + CDP X-Ray + hook gate + step queue |
| `team+omx-interop+fork` | OMC team runtime + OMX interop + fork time machine |
| `factory+effect-cloner+watchdog` | OMC factory map-frontier + effect-frame cloner + watchdog |
| `claude-first+codex-opencode-port` | Claude-first flow + Codex/OpenCode port translation |

### Breakpoints and gates

- **Transition breakpoints**: toggle per edge with the edge pill or
  `POST /api/automaton/toggle-breakpoint {automatonId, transitionId}`.
- **State breakpoint tools**: states with `breakpointTools` (for example `pause:Bash`, `Bash,Edit`) mirror into
  live breakpoint rules when an automaton is compiled/loaded through `compile`/`preset.load`.
- **Live breakpoint rules**: `GET/POST /api/breakpoints` with `{toolPattern, action, reason, mutatedInput?,
  enabled?}`. `action` ∈ `allow | deny | pause | mutate`; the pattern is a regex tested against the tool name.
- **Step queue**: `POST /api/step/pause` parks a break (`paused`), `GET /api/step/queue?paused=1` lists them,
  `POST /api/step/resume` resolves with `approve | deny | mutate` and optional `mutatedInput`, `stepMode`, `note`.
  Blocking waiters (`step.pauseAndWait`/`step.wait`) wake on resolution or time out fail-closed (default 25 s).
- **Claude stream-json ingest**: `POST /api/step/ingest {sessionId, lines:[ndjson…]}` records normalized spans
  (`GET /api/step/spans`) and evaluates embedded `control_request(can_use_tool)` frames against breakpoint rules
  (`allow`/`deny`/`pause`/`mutate`, see [Reverse Driving](Reverse-Driving)).

### Time machine (freeze, snapshot, fork, replay, diff)

- **Freeze** sets `frozen=true`; steps are rejected with `FROZEN — resume before stepping`.
- **Snapshot** (`POST /api/automaton/snapshot {automatonId?, branchName?, note?}`) freezes the automaton, stores
  its state JSON and frame history with a SHA-256 `stateHash`.
- **Fork** (`POST /api/automaton/fork {snapshotId?, branchName?}`) compiles a new automaton named
  `<name> [<branch>]`, deterministically replays the snapshot's recorded transitions, saves a parented snapshot,
  unfreezes the fork and returns it ready to step.
- **Replay** (`POST /api/automaton/replay {snapshotId?}`) re-executes the history in an ephemeral in-memory store
  and compares the final state/hash (`stateHashMatch`, `finalState`, `expectedState`, `replayedSteps`,
  `durationMs`). It never hijacks the live store.
- **Diff** (`POST /api/automaton/diff-branches {snapshotA, snapshotB}`) returns branch names, states, step delta,
  first `divergedAtStep`, and `identicalHistory`.
- `GET /api/automaton/branches` lists snapshots.

### Harness discovery, capabilities and attach

- `GET /api/harnesses/discover` scans Windows processes/title windows, PATH binaries, WSL distros and Docker
  containers/images (cached; `?refresh=1` bypasses the cache, `?versions=0` skips version probing). Each harness
  has `kind`, `surfaces`, `installed`, `running`, `version`, `debugCapabilities`, `supported`, `supportReason`
  and a `capabilities` summary (`family`, `supported`, `coreObjects`, `features`, `summary`).
- Currently supported: OpenCode (TUI, GUI, Server), Claude Code (TUI) and Claude (GUI), Codex (TUI, GUI),
  Antigravity (GUI, TUI), Oh My OpenAgent (+ Desktop), Oh My Open Claude / Claude Code (`oh-my-claudecode`),
  Oh My Codex. Unsupported (red, Attach blocked): Copilot CLI, Cursor, Gemini CLI, Aider, Goose, Cline, Windsurf,
  Qwen Code, OpenHands, Crush, Amp, Devin, Continue CLI, Kilo, Roo.
- `GET/POST /api/harnesses/attach`, `POST /api/harnesses/detach` store the attached harness selection.
  Attaching is a persisted selection today; it does not yet install hooks into the target tool automatically.
- `GET /api/harnesses/probe` runs the deeper 6-harness live probe (Claude, Codex, OpenCode, OMC, OMX, OMA) used by
  the CDP X-Ray tab. `POST /api/probe/dev-loop` + `GET /api/handoffs` record dev-loop verification handoffs.

### CDP X-Ray and visual diffs

- `POST /api/cdp/xray {url, includeCompact?, timeoutMs?}` (also reverse verb `cdp.xray`) returns live Chrome CDP
  metrics (DOM nodes, layout count, JS heap), an audit (overflow offenders, low-contrast risks, small hit targets),
  runtime errors and screenshots.
- `POST /api/cdp/diff {baselineUrl, candidateUrl, timeoutMs?}` compares two pages/themes/viewports and reports
  deltas + `regressionDetected`.
- The bundled plugins `plugins/omc-cdp-visual-debugger` (Claude Code) and `plugins/agy-cdp-visual-debugger`
  (Antigravity MCP app) share the same CDP engine and expose MCP tools (`cdp_xray_url`, `cdp_compare_states`,
  `cdp_trace_interaction`, `cdp_list_snapshots`, `cdp_export_overlay_html`).
- `plugins/omc-hook-debugger` provides hook auditing, hook dry-running, plugin Mod inventory and latency
  profiling over MCP tools.

### Object model / authoring options / SCXML

- `GET /api/moore/core-objects` — 9 computational models (DFA, NFA, Moore, Mealy, Statechart, Turing machine,
  PDA, Formal Grammar, Natural Language Grammar) and 77 core objects with naming priority `computational-theory →
  oh-my-x → most-used-across-tools`.
- `GET /api/moore/harness-capabilities` — 8 harness-family profiles + 15 unsupported harnesses.
- `GET /api/moore/options` — finite authoring option sets merged with current automatons.
- `GET /api/moore/definition-formats` — top three formats, chosen `scxml`, rationale, sources.
- `POST /api/automaton/compile-definition`, `POST /api/automaton/compile-scxml`,
  `GET /api/automaton/:id/export.scxml` — see [SCXML and Definitions](SCXML-and-Definitions).

### Agent manifest and composite object manifest

- `GET /api/automaton/agent-manifest` returns `baseUrl`, `activeAutomatonId`, `activeState`, and `quickCommands`
  (compile, step, time-travel, load preset, OMC catalog, core objects, harness capabilities, options, definition
  formats, compile-definition, compile-scxml, export-scxml) — this is what the **Spec & API** tab renders.
- `GET /api/moore/object-manifest` (schema 1.1.0) describes the composite embed object: 7 sub-objects, 4 Ring-1
  companions, read endpoints, and the reverse-dispatch URL. `GET /api/federation/manifest` exposes the broader
  federation view.
