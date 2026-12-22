# Roadmap and What to Change

## What is done and deployed (2026-12-21)

- **Stop 1** — monorepo migration to `Agentic-Resources/moore-automata` (private), Rune desktop panel (`Moore
  Automata` side panel with Moore/Remote Web/Harnesses tabs, Attach dropdown, Review/Orchestrators/Terminal
  sections, moon theme), harness discovery across Windows/WSL/Docker/PATH with red unsupported entries, production
  deploy script, labels/issues/PR topology.
- **Letter A** — top three mount methods researched and implemented under `dev/mount/`:
  Win32 `SetParent` reparenting (`win32-reparent`), window capture streaming + input forwarding (`window-stream`),
  and terminal/tmux WebSocket attach + `ConsoleAttach.exe` (`terminal-attach`).
- **Letter B** — core object model (9 models, 77 objects) + harness capability profiles, enumerated authoring
  (no free-field inputs; `/api/moore/options` + validated `compile-definition`), W3C SCXML parse/serialize/
  compile/export with `moore:` extensions, structured builder (Cockpit + Rune Builder tab), capability lines in
  Harnesses, docs. Merged to `main` at `12f2610`; debugger `:4129` and sidecar `:4139` healthy; Rune panel
  installed with hash parity.
- **Letter C** — harness debug adapters + per-session automatons + `harness-debug-bridge.mjs` across the required
  harnesses; `step.pause`/`step.pauseAndWait` accept `automatonId`; merged to `main` at `3fb6ded`.
- **Letter D** — stealth mode: persisted `debugger_settings` stealth state (`GET/POST /api/stealth`, `stealth.*`
  verbs), background-only gates with clear warnings, bare `{"continue":true}` bridge output with `--stealth`
  fail-open, OpenCode sidecar capture suppression; merged and deployed.
- **Second C** — `/` breakpoints: `/breakpoint` slash commands (aliases `/break`, `/bp`, `/breakpoints`), `POST
  /api/breakpoints/command`, reverse verb `breakpoint.slash`, persisted `breakpoint_rules.source`, harness event gating
  with pause/deny/mutate, hook prompt forwarding, stealth background warning; merged and deployed.
- **Second D** — redefine at breakpoints: in-place `redefineAutomaton`, `POST /api/breakpoints/redefine`, verb
  `breakpoint.redefine`, enumerated/SCXML validation, preserved id/step count/frozen, paused break `automatonId` +
  state remapping, stealth background support; merged and deployed.
- **Letter F** — fork orchestration: `automaton_forks` registry, `GET/POST /api/forks`, `select`/`operate`/`diff`/`lineage`,
  reverse verbs `fork.*`, live fork diff, persisted active fork; merged and deployed.
- **Letter H (first)** — state imaging: `StateImageStore` layered content-addressed images (config/state/frames),
  inspect/export/import, in-place/new reload via `loadAutomatonImage`; routes `/api/images*`, verbs `image.*`; merged and
  deployed.
- **Letter G** — C4 levels + hooks/MCP: 5-level hierarchy (context/harness/session/automaton/state), 1:1 up/down
  navigation with concept swaps, tree/focus routes, verbs `c4.*`, minimal MCP server `hooks/moore-c4-mcp.mjs`; merged and
  deployed.
- **H (second)** — `.sm` filetype repo `Agentic-Resources/moore-automata-sm` created with README benefits/drawbacks,
  example v0 `.sm`, labels, and 5 issues.
- **I** — evals repo `Agentic-Resources/moore-automata-evals` created with README benefits/drawbacks, smoke eval example,
  labels, and 5 issues.
- **Letter J** — simple mode + stealth default + non-detection proof: persisted `simple_mode` with stealth-on/restore,
  View-menu descriptor, core/hidden features, `GET/POST /api/simple-mode`, `POST /api/simple-mode/proof`, verbs
  `simpleMode.*`; merged and deployed.
- **Letter K** — record/pause/debug/run icons: header icon buttons in Cockpit, `src/control-icons.ts`, `/api/control-icons*`,
  verbs `control.*`, recording→state-image checkpoint, pause freezes, run resumes/approves break, debug focuses tab;
  merged and deployed.

## Letter C — debugging support across harnesses (delivered)

Requirement: debugging support works with at least **OpenCode (TUI, GUI)**, **Claude Code (TUI, GUI)**,
**Oh My OpenAgent**, **Oh My OpenAgent Desktop**, **Codex (TUI, GUI)**, **Antigravity (TUI, GUI)**.

Current coverage vs. what is missing:

| Harness | Today | Letter C gap |
|---|---|---|
| OpenCode | Full automatic per-session automata via plugin+sidecar; reverse drive; evidence; watchdog | Wire debugger breakpoints/gates into live OpenCode permission/tool hooks end to end; expose per-session queue/controls; verify GUI/TUI both |
| Claude Code | Hook bridge (observe/block/deny/mutate), stream-json debugger, breakpoint rules, plugins | Per-session automaton mapping like OpenCode; pass `automatonId` from hook; installer/config diagnostics; verify GUI |
| Oh My OpenAgent (+ Desktop) | Capability mapping; Rune panel; reverse dispatch from scripts | Live event bridge (semantic event kinds → automaton steps), hook installer/health checks, Desktop session/thread mapping |
| Codex | Probe; port translation to app-server JSON-RPC shapes | Live session/hook intake, approval gate wiring, per-session automaton, installer/diagnostics |
| Antigravity | CDP X-Ray, MCP app plugin, probe, port translation | Hook/event intake, gate wiring, per-session automaton, installer/diagnostics |
| Oh My Open Claude / Oh My Codex | Catalog/presets/combos (OMC); capability mapping + probe (OMX) | Live state-file/event bridges; verify OMC team/autopilot events drive automata |

Also needed for Letter C: a shared **harness debug adapter** layer (event → `step`/`step.pause`, breakpoint rule
translation, session mapping, health checks) used by all adapters so behavior is identical across tools.

**Delivered in Letter C:** shared `harness-debug-adapters.ts` + `harness-debug-service.ts`; per-session automatons
(`harness-session:<harnessId>:<sessionId>`); `GET /api/harnesses/debug/adapters`, `GET /api/harnesses/:id/debug/adapter`,
`GET /api/harnesses/debug/sessions`, `POST /api/harnesses/debug/attach`, `POST /api/harnesses/debug/event` with mapped
steps and blocking/park gates bound to the session automaton; `hooks/harness-debug-bridge.mjs` for Claude Code / Codex /
Antigravity (and OMA envelopes); `step.pause`/`step.pauseAndWait` accept `automatonId`; tests
`tests/harness-debug.test.ts` (10 pass). Remaining follow-ups: auto-installing config snippets per tool, a UI step-queue
surface, and live verification inside each real tool.

## Letter D — stealth mode (delivered)

Ensure reverse IDE attachment/debugging cannot be detected by the harness.

**Delivered in Letter D:** persisted stealth state in `debugger_settings` (`GET/POST /api/stealth`, reverse verbs
`stealth.status`/`stealth.enable`/`stealth.disable`, top-level `stealth` on every reverse response, agent-manifest
quick commands). While stealth is enabled, `step.pauseAndWait`/`step.wait` and blocking harness debug gates park the
break in the background and return immediately with `background:true` + a clear warning; `harness-debug-bridge.mjs` and
`claude-reverse-hook.mjs` emit only `{"continue":true}` and fail open (also forced with `--stealth` or
`MOORE_STEALTH=1`); the OpenCode sidecar skips screenshot capture/publishing while still stepping session automata.
Tests: `tests/stealth-mode.test.ts` (3 pass) + `packages/plugin/tests/stealth.test.ts` (1 pass). Threat-model limits
documented (localhost services/processes/config files remain visible to an agent with OS access).

## Second C — `/` breakpoints (delivered)

Support the usage of breakpoints with the `/` command if supported by the tool; if not, find the closest way to support
it. Breakpoints should stop/suspend execution of the tool; in stealth mode the tool should continue in the background
until the user resumes, with a clear warning.

**Delivered in second C:** `/breakpoint` parser + `POST /api/breakpoints/command` + reverse verb `breakpoint.slash` +
agent-manifest quick commands; slash rules persisted with `source:"slash"`; `harness-debug-service` applies matching
rules to harness events (pause/deny/mutate/allow) even outside adapter gates; prompt forwarding from
`harness-debug-bridge.mjs`, `claude-reverse-hook.mjs`, and the OpenCode sidecar; stealth mode parks matches in the
background and returns immediately with the clear warning. Tests: debugger `tests/slash-breakpoints.test.ts` (3 pass)
and plugin `tests/slash-breakpoints.test.ts` (1 pass). Remaining: harness-native custom slash-command installers per
tool (prompt interception covers tools without them).

## Second D — redefine machine at breakpoints (delivered)

Change the state machine while paused/forcefully suspended.

**Delivered in second D:** in-place `AutomatonDebuggerStore.redefineAutomaton`; `POST /api/breakpoints/redefine` + reverse
verb `breakpoint.redefine`; `src/redefine-automaton.ts` validates enumerated structured definitions or SCXML, resolves
the paused break (`breakId`/`automatonId`/`sessionId`), preserves automaton id/createdAt/stepCount/frames/frozen, picks a
valid entry state, and remaps paused breaks (`pending_step_breaks.automaton_id`); `step.pause`/`step.pauseAndWait` now
record `automatonId`; stealth background breaks supported. Tests: `tests/redefine-at-breakpoint.test.ts` (2 pass).

## Letter F — forks (delivered)

Operate different forks (snapshot/fork/diff already provide the primitives; need orchestration and UI).

**Delivered in Letter F:** `automaton_forks` registry populated by `forkFromSnapshot`; fork orchestration routes
(`GET/POST /api/forks`, `/api/forks/select|operate|diff|lineage`) and reverse verbs (`fork.list|create|select|step|freeze|snapshot|resume|rewind|diff|lineage`);
active fork persisted; live fork diff over current frames/states; manifest quick commands `forkList|forkCreate|forkOperate|forkDiff`
(rendered by the existing Spec & API tab without touching frozen UI). Tests: `tests/fork-orchestration.test.ts` (1 pass,
53 expect calls). Remaining: dedicated fork-panel UI beyond the manifest quick commands.

## Letter H (first) — state imaging (delivered)

Image state and reload it, container-image/git-like.

**Delivered in Letter H (first):** `StateImageStore` (`state_images`, `state_image_layers`) with content-addressed
`config`/`state`/`frames` layers and SHA-256 image digest; `AutomatonDebuggerStore.loadAutomatonImage` restores exact
compiled structure/state/frames in place or as new; inspect verification, export/import digest check, preserveFrozen
option; routes `GET/POST /api/images`, `POST /api/images/inspect|export|import|reload`; verbs
`image.create|list|inspect|export|import|reload`. Tests: `tests/state-imaging.test.ts` (1 pass, 52 expect calls).

## Letter G — C4 levels + hooks/MCP (delivered)

Recursive state-machine levels up to harness/OpenClaw/Hermes, hooks, and MCP.

**Delivered in Letter G:** `c4-hierarchy.ts` with 5 levels (Context → Harness → Session → Automaton → State), harness/C4
concept mappings, live tree from adapters/sessions/automatons/states, OpenClaw/Hermes extension slots, `navigateC4` 1:1
up/down with path + conceptSwap; routes `/api/c4/levels|tree|navigate`, verbs `c4.levels|tree|navigate`; minimal MCP stdio
server `hooks/moore-c4-mcp.mjs` with `moore_c4_levels|tree|navigate`, `moore_hook_event`, `moore_reverse_dispatch`; manifest
quick commands. Tests: `tests/c4-levels.test.ts` (1 pass, 75 expect calls).

## Letter J — simple mode + stealth default + non-detection proof (delivered)

Toggled from View menu; most basic core functionality for learning/using the tool; stealth on by default; mechanism
proving the provider cannot detect monitoring/reverse-state usage.

**Delivered in Letter J:** persisted `simple_mode` (`debugger_settings`) with restore of prior stealth; GET/POST
`/api/simple-mode` and `POST /api/simple-mode/proof`; reverse verbs `simpleMode.status|enable|disable|proof` with
top-level `simpleMode` in responses; View-menu descriptor `view.simple-mode`; core/hidden feature lists and quick actions;
live proof parking a stealth break, validating provider-visible output is exactly `{"continue":true}` with zero leaked
fields, cleaning the break, and reporting per-check results + threat model. Tests: `tests/simple-mode.test.ts` (1 pass,
50 expect calls).

## Letter K — record/pause/debug/run icons (delivered)

Add record/pause/debug/run icon controls for the Moore Automata workflow.

**Delivered in Letter K:** four header icon buttons (`●`,`⏸`,`⚑`,`▶`) wired in `index.html`/`app.js` outside frozen Golden
UI regions; `src/control-icons.ts`; `GET /api/control-icons`; `POST /api/control-icons/action`; verbs
`control.icons|status|record|pause|debug|run`; recording stop creates a state-image checkpoint; pause freezes/run
resumes + approves break; debug focuses tab with counts. Tests: `tests/control-icons.test.ts` (1 pass, 56 expect calls).

## Follow-ups / next hardening

All original roadmap letters are delivered. Continue with follow-ups: dedicated fork-panel UI, native custom slash-command
installers per harness, richer C4/state-machine drill-down visuals, CLI/route integration for `.sm` in main repo, an evals
runner implementation, and eliminating the two known baseline failures.

## Remaining letters (from the original brief)

- **D — Stealth mode**: reverse IDE attachment/debugging cannot be detected by the harness.
- **C (second) — Breakpoints via `/`**: support `/` breakpoints where the tool allows; suspend execution, or in
  stealth mode keep running in the background until resume with a clear warning.
- **D (second) — Redefine at breakpoints**: change the state machine while paused/forcefully suspended.
- **F — Forks**: operate different forks (snapshot/fork/diff already provide the primitives; need orchestration
  and UI).
- **H (first) — State imaging**: image state and reload it, container-image/git-like.
- **G — C4-style levels**: navigate levels up/down 1:1 like the C4 model, swapping bottom-layer harness concepts
  for top-layer equivalents; support hook/MCP server development (minimal MCP).
- **H (second) — `.sm` filetype**: new repository with issues, README arguing benefits/drawbacks of a proprietary
  file.
- **I — Evals repository**: same treatment as H.
- **J — Simple mode**: toggled from View menu; most basic core functionality for learning/using the tool; stealth
  on by default; mechanism proving the provider cannot detect monitoring/reverse-state usage.
- **K — Recording/pause/debug/run icons** working with and without stealth mode.

## Prioritized “what to change” (from using and QA-ing Letter B)

### Multitasking / parallel tasks
1. **Active-automaton selection**: stop deriving `active` from `ORDER BY updated_at DESC` for UI display; add an
   explicit active automaton per client/view and an automaton picker/list. (Without this the UI jumps between
   parallel tasks.)
2. **Session-binding for pauses** *(fixed in Letter C for `step.pause`/`step.pauseAndWait` + `harness-debug-bridge.mjs`; the legacy `claude-reverse-hook.mjs` still omits `automatonId`)*: `step.pause` accepts `automatonId` and stamps that automaton's state; harness debug events pass their session automaton.
3. **Step-queue UI**: show paused breaks (session, tool, reason, input) with Approve / Deny / Mutate and step-mode
   controls in the Hooks & BP tab; today it is API/CLI only.
4. **Per-session automata for every harness** *(Letter C delivered via harness debug adapters/bridge for all required ids)*: OpenCode, Claude Code, Codex, Antigravity, OMA, OMC, OMX; remaining: auto-install config snippets and live per-tool verification.
5. **Scope breakpoint rules and stream sequence**: rules are global (newest match wins); `causalCutSeq` is global.
   Add optional `harnessId`/`sessionId` scoping and per-session sequence views; include session identity on spans
   and sync events.
6. **Give `stepMode` real semantics** (`step-over/into/out/continue`) or remove it from the UI surface until
   implemented; currently only recorded.
7. **Parallel branch view**: a cockpit view to run and compare forked automata side by side (snapshot/fork/diff
   APIs exist).
8. **Harness hook installers + live attach**: `Attach` currently stores a selection only; add installers and
   health checks for every supported harness.
9. **Share the evidence/screenshot pipeline** across harnesses (currently OpenCode sidecar only).

### UI / shell
10. **Keep the designed UI essentially 100% as-is unless a change is absolutely necessary**, and aim to
    **replace the OpenCode Desktop main chat panel with the Moore Automata UI** (the canvas-stage/panel design).
    Today Moore Automata is a side panel; the main chat panel, titlebar and tab strip are Rust-rendered in Rune.
    Replacing them requires a Rune shell fork built with Rust 1.99.1 + MSVC (not installed) or a main-slot plugin
    API if one appears. The golden UI regions (`canvas-svg.js`, `styles.css` lines 1–691, `renderMooreTables()`)
    are protected by the freeze test.
11. **Wiki publication**: GitHub wikis are unavailable for private repositories on the GitHub Free org plan
    (`has_wiki` cannot be enabled; `.wiki.git` returns 404). Options: upgrade the org to GitHub Team / owner to
    Pro, make the repository public, or use a separate wiki-enabled docs repository. The complete wiki source
    lives in `wiki/` and `scripts/publish-wiki.ps1` pushes it once a wiki is available.

### Docs / QA
12. **Add an SCXML file-picker** in the UI (import/export is API-only today).
13. **Surface reverse-driver errors and parked breaks** directly in the Cockpit (currently toasts/API only).
14. **Capture baseline test failures into issues** (the two pre-existing debugger-suite failures) so future
    verification is clean.

## How to run QA and record findings

- Follow [Quick Start: QA with Reverse Driving](Quick-Start-QA) and the parallel matrix in
  [Multitasking and Parallel Tasks](Multitasking-and-Parallel-Tasks).
- For every issue found, record: what you did (verb/endpoint/UI action), the `automatonId`/`sessionID`/
  `breakId`, the `causalCutSeq`, the response/JSON, and the expected vs actual behavior. Attach the relevant
  log lines (debugger/sidecar) and SQLite ids.
- Verification baseline:

```bash
cd packages/core-model && bun test tests                    # 11 pass
cd packages/debugger/debugger-service && bun test tests/state-definition.test.ts   # 12 pass
cd packages/debugger/debugger-service && bun test tests/moore-object-manifest.test.ts  # 5 pass (golden guard)
cd packages/desktop-panel && node verify.mjs                # ok true
```
