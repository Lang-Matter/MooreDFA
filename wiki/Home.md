# Matter & Turing Wiki *(Debugger Working Name: Moore Automaton `[Provisional / TBD]`)*

**Matter** (*"the deterministic stuff in between"*, tribute to Antigravity) provides a deterministic state-machine control plane, visual debugger (`"Moore Automaton"`, working name **TBD**), **Moore Colang** (`.co` / `.sm` / `.scxml`), and **Turing** harness across agentic coding tools. It models agent harnesses as Moore transducers `(Q, Sigma, Gamma, delta, lambda, q0)` (output depends only on the current state), steps them from real harness events, lets you inspect, freeze, fork, gate and replay them, and lets other tools drive the same live machine through the **reverse driving** command bus. See [`docs/branding.md`](../docs/branding.md) for the authoritative brand hierarchy.

This wiki is written for someone learning and QA-ing the tool **today**, with the current production build
deployed on this PC: **Letter K (2026-12-21)**. It starts with the fastest path to using
reverse driving beside other agentic coding tools, then documents every major surface.

## Start here

1. **[Quick Start: QA with Reverse Driving](Quick-Start-QA)** — a hands-on 10-minute path: load a machine,
   step it, pause it, drive it from the CLI and hooks, and approve/deny/mutate tool calls from another agentic tool.
2. **[Core Functions and UI](Core-Functions-and-UI)** — what every button, tab, panel and table does.
3. **[Reverse Driving](Reverse-Driving)** — the complete command bus reference: verbs, CLI, REST, Claude Code
   hooks, OpenCode plugin/sidecar, stream-json ingest, port translation and step queue.
4. **[Multitasking and Parallel Tasks](Multitasking-and-Parallel-Tasks)** — how to run several tasks/harnesses
   at once today, how the active automaton behaves, and the concrete gaps to change.
5. **[Harness Integration](Harness-Integration)** — per-harness setup: OpenCode, Claude Code, Oh My Open Claude,
   Oh My Open Agent (+ Desktop), Codex, Oh My Codex, Antigravity.
6. **[API and CLI Reference](API-and-CLI-Reference)** — every endpoint, verb, environment variable and data path.
7. **[SCXML and Definitions](SCXML-and-Definitions)** — presets, enumerated authoring, SCXML import/export,
   the core computational object model.
8. **[Core Objects and Computational Theory](Core-Objects-and-Computational-Theory)** — the 9 models and 77
   core objects, and how harness concepts map onto them.
9. **[Troubleshooting](Troubleshooting)** — diagnostics, logs, common errors and fixes.
10. **[Roadmap and What to Change](Roadmap-and-What-to-Change)** — current status, Letter C, and the prioritized
    change list collected from using the tool.

## The most powerful / key functions

| # | Function | Why it matters | Start here |
|---|---|---|---|
| 1 | **Reverse driving** (`POST /api/reverse/dispatch`) | One command bus shared by UI, CLI, MCP, hooks and plugins: drive step/freeze/fork/pause from any agentic tool and watch the same state change in Moore | [Reverse Driving](Reverse-Driving), [Quick Start](Quick-Start-QA) |
| 2 | **Interactive breakpoints + step queue** | Pause a tool call, then approve, deny or mutate it from outside the harness; blocking mode fails closed | [Reverse Driving](Reverse-Driving), [Quick Start](Quick-Start-QA) |
| 3 | **Time machine: freeze / snapshot / fork / replay / diff** | Save a state, branch it into a new automaton, deterministically replay and verify a hash, compare branches | [Core Functions and UI](Core-Functions-and-UI), [Parallel Tasks](Multitasking-and-Parallel-Tasks) |
| 4 | **Enumerated + SCXML authoring** | No free-field inputs: presets, select-only structured builder, SCXML import/export, server-side validation | [SCXML and Definitions](SCXML-and-Definitions) |
| 5 | **Per-session OpenCode modeling (plugin + sidecar)** | Every OpenCode session gets its own automaton (`opencode-session:<id>`), steps from prompt/tool/idle events, captures evidence screenshots and raises watchdog alerts | [Harness Integration](Harness-Integration) |
| 6 | **Harness debug adapters + bridges** | Per-session automatons and hook bridges for every required harness (OpenCode, Claude Code, OMA (+Desktop), Codex, Antigravity): event mapping, blocking gates, install snippets via `GET /api/harnesses/debug/adapters`; plus Claude Code hook script and stream-json `control_request` breakpoint rules | [Harness Integration](Harness-Integration), [Reverse Driving](Reverse-Driving) |
| 7 | **Port-at-boundary translation** | Translates a canonical breakpoint rule into Codex app-server, OpenCode plugin and Antigravity shapes | [Reverse Driving](Reverse-Driving) |
| 8 | **Harness discovery, capability map and Attach** | Detects TUIs/GUIs/engines across Windows/WSL/Docker/PATH, marks unsupported red, lists mapped core objects and gates | [Harness Integration](Harness-Integration) |
| 9 | **OMC parity: catalog, presets, combos** | 30-subsystem Oh My Open Claude catalog, curated automaton presets, and multi-feature combo runs | [Core Functions and UI](Core-Functions-and-UI) |
| 10 | **CDP X-Ray and A/B visual diff** | Real Chrome CDP metrics, screenshots, contrast/overflow/hit-target audit, and twin-page visual diff | [Core Functions and UI](Core-Functions-and-UI) |
| 11 | **Core object model and options APIs** | Canonical computational-theory vocabulary with harness terms; finite option sets for authoring | [Core Objects](Core-Objects-and-Computational-Theory) |
| 12 | **Live SSE state stream** | `/api/ui/watch` broadcasts `state-sync`, `ui-command`, `ui-change` with a global `causalCutSeq` | [API Reference](API-and-CLI-Reference) |

## What is running on this PC

- **Debugger service** — `http://127.0.0.1:4129` (`GET /api/health`), Cockpit at `/`, canvas embed at `/?embed=canvas-stage`.
- **OpenCode plugin + loopback sidecar** — installed at `~/.config/opencode/plugins/moore-automaton/`, sidecar on `http://127.0.0.1:4139` (`GET /health`).
- **OpenCode Desktop (Rune) side panel** — `%APPDATA%\rune-opencode.stable\plugins\moore-automata\`; open the **Moore Automata** side panel in the app. If the app asks once to trust updated plugin files, approve it.
- **SQLite store** — `packages/debugger/debugger-service/data/debugger.sqlite` (automatons, frames, snapshots, breakpoint rules, step spans, step queue).
- **Sidecar state/logs** — `~/.local/share/opencode/moore-automaton/` (`moore-debugger.out.log`, `moore-debugger.err.log`, `sidecar.out.log`, `sidecar.err.log`).

See [Troubleshooting](Troubleshooting) for restart and deploy commands.

## Current status (honest notes)

- Stop 1 and letters **A through K** (including second C, second D, first/second H, and J) are merged and deployed:
  reverse driving, core model + SCXML, harness debugging, stealth mode, `/` breakpoints, redefine at breakpoints, fork
  orchestration, state imaging, C4 levels + minimal MCP, `.sm` and evals repos, simple mode + non-detection proof, and
  record/pause/debug/run icons. See [Roadmap and What to Change](Roadmap-and-What-to-Change) for delivered details and
  follow-ups.
- Reverse driving works for the HTTP command bus, CLI, Claude Code hook script, OpenCode plugin/sidecar, stream-json
  step debugger and the harness debug bridge. Adapter install snippets are returned by the API; auto-editing harness
  config files is not implemented yet.
- The desktop panel is a side panel today. The main-chat-panel replacement and Rust-shell chrome changes need a
  Rune shell build (see [Roadmap and What to Change](Roadmap-and-What-to-Change)).
- Parallel/multitasking behavior has real limitations (most importantly the "active automaton = most recently
  updated" rule and the lack of a step-queue UI). They are listed with suggested fixes in
  [Multitasking and Parallel Tasks](Multitasking-and-Parallel-Tasks).
