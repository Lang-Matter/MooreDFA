# Changelog

Chronological letter-by-letter deliverables moved from `README.md` so the README stays a compact operational entry point.

## Letter B — core objects, SCXML definition, enumerated authoring

- **Core objects**: `packages/core-model/src/core-objects.ts` names every classical computational-theory object first (state, alphabet, output alphabet Γ, transition function δ, state output λ, tape, head, stack, grammar, …) with Oh My Open Claude / Oh My Open Agent terms as generic aliases where they exist. `GET /api/moore/core-objects` serves the catalog; `GET /api/moore/harness-capabilities` and the `capabilities` field on `/api/harnesses/discover` map roles, gates, conditions, input/output, sessions, agents, subagents, parent/child/sibling, messaging and direction for each harness family.
- **Definition format**: W3C **SCXML** was selected from the top three (SCXML, XState v5, Amazon States Language; JFLAP `.jff` and OpenFST as honorable mentions) and implemented in `src/scxml-definition.ts` with parse/serialize/validate, a Moore extension namespace, compile (`POST /api/automaton/compile-scxml`, `POST /api/automaton/compile-definition`) and export (`GET /api/automaton/:id/export.scxml`). See `wiki/SCXML-and-Definitions.md`.
- **No free-field authoring**: Workbench and Rune side-panel state-machine controls are prepopulated selects/chips only; the server validates every value against `GET /api/moore/options`. See `wiki/Core-Objects-and-Computational-Theory.md`.

## Letter C — harness debugging adapters

- Shared harness debug adapter layer in `packages/debugger/debugger-service/src/harness-debug-adapters.ts` + `harness-debug-service.ts` for every required harness id (OpenCode TUI/GUI/Server, Claude Code TUI/GUI, Oh My OpenAgent + Desktop, Oh My Claude Code, Oh My Codex, Codex TUI/GUI, Antigravity GUI/TUI).
- Endpoints: `GET /api/harnesses/debug/adapters`, `GET /api/harnesses/:id/debug/adapter`, `GET /api/harnesses/debug/sessions`, `POST /api/harnesses/debug/attach`, `POST /api/harnesses/debug/event` (per-session automaton `harness-session:<harnessId>:<sessionId>`, event mapping, blocking gates bound to the session automaton).
- Hook bridge: `packages/debugger/debugger-service/hooks/harness-debug-bridge.mjs` (`--harness <id> [--blocking] [--pause] [--timeout ms]`) usable as Claude Code / Codex / Antigravity hook command; `step.pause`/`step.pauseAndWait` now accept `automatonId`.
- Wiki pages updated: `wiki/Harness-Integration.md`, `wiki/Reverse-Driving.md`, `wiki/API-and-CLI-Reference.md`, `wiki/Multitasking-and-Parallel-Tasks.md`, `wiki/Roadmap-and-What-to-Change.md`.

## Letter D — stealth mode

- Stealth state persists in `debugger_settings` and is toggled via `GET /api/stealth`, `POST /api/stealth {"enabled":true|false}`, or reverse verbs `stealth.enable` / `stealth.disable` / `stealth.status`; every reverse response carries `stealth: {enabled, updatedAt}`.
- In stealth: `step.pauseAndWait`, `step.wait`, and blocking harness debug gates park breaks in the background and return immediately (`background:true`, clear `warning`); tools continue; approve/deny/mutate cannot affect an already-continued call.
- Harness-visible hardening: `harness-debug-bridge.mjs` and `claude-reverse-hook.mjs` print only `{"continue":true}` in stealth (or with `--stealth` / `MOORE_STEALTH=1`) and fail open; the OpenCode sidecar skips screenshot capture/publishing while stepping session automata in the background.
- Tests: `tests/stealth-mode.test.ts` (debugger, 3 pass) and `packages/plugin/tests/stealth.test.ts` (sidecar, 1 pass).
- Wiki updated (Reverse Driving, API/CLI Reference, Quick Start QA, Troubleshooting, Home, Roadmap). Threat-model limits documented (local service/process/config visibility to an agent with OS access is not hidden).

## Second C — `/` breakpoints

- Added `/breakpoint` slash commands (aliases `/break`, `/bp`, `/breakpoints`) parsed from prompts or sent to `POST /api/breakpoints/command` or reverse verb `breakpoint.slash`.
- Syntax: `/breakpoint [pause|deny|allow|mutate] [ToolPattern|all] [reason] [{"input":"json"}]`, plus `/breakpoint list` and `/breakpoint clear`. Rules are stored in `breakpoint_rules` with `source:"slash"`.
- Rules gate harness events even outside a blocking gate: `pause` suspends when blocking is on or parks a break; `deny` stops the call; `mutate` rewrites `toolInput`.
- Stealth mode: matched breakpoints park in the background and return immediately with `background:true` and the clear stealth warning; the tool continues until the user resolves/finishes.
- Hooks: `harness-debug-bridge.mjs`, `claude-reverse-hook.mjs`, and the OpenCode sidecar forward `/breakpoint` prompt text to the debugger command route.
- Tests: `tests/slash-breakpoints.test.ts` (3 pass) and `packages/plugin/tests/slash-breakpoints.test.ts` (1 pass).

## Second D — redefine the machine at breakpoints

- Added in-place automaton redefinition while a break is paused: `POST /api/breakpoints/redefine` and reverse verb `breakpoint.redefine`.
- Accepts an enumerated structured `definition` or `scxml`; preserves `automatonId`, `createdAt`, `stepCount`, history frames, and `frozen`.
- Chooses `entryState` explicitly (must exist), otherwise preserves the old `currentState` if present, then the new initial state.
- Paused breaks now store `automatonId`; paused breaks for the redefined automaton are remapped to the new entry state and stay paused until resolved.
- Works with stealth background breaks; redefinition returns immediately and the parked break keeps its new state.
- Tests: `packages/debugger/debugger-service/tests/redefine-at-breakpoint.test.ts` (2 pass).

## Letter F — fork orchestration

- Forks are now registered in `automaton_forks` (fork id, automaton id, parent fork, parent snapshot, branch name, root automaton, active flag) whenever `forkFromSnapshot` creates one.
- New routes: `GET /api/forks`, `POST /api/forks` (create + activate), `POST /api/forks/select`, `POST /api/forks/lineage`, `POST /api/forks/operate` (`step`/`freeze`/`snapshot`/`resume`/`rewind`), `POST /api/forks/diff`.
- New reverse verbs: `fork.list`, `fork.create`, `fork.select`, `fork.step`, `fork.freeze`, `fork.snapshot`, `fork.resume`, `fork.rewind`, `fork.diff`, `fork.lineage`.
- Live fork diff compares current states/frames by fork reference or latest snapshot; lineage walks parent fork links.
- Tests: `packages/debugger/debugger-service/tests/fork-orchestration.test.ts` (1 pass, 53 expect calls).

## Letter H (first) — state imaging

- Added content-addressed state images with git/container-like layers: `config`, `state`, and `frames` layer digests plus a SHA-256 image digest and `img-<digest12>` id.
- New `StateImageStore` (`state_images`, `state_image_layers` tables): create/dedupe, list, inspect/verify, export/import (digest-checked), reload in place or as a new automaton.
- Store-level `loadAutomatonImage` restores exact automaton structure, current state, step count, frozen flag (optionally preserved), and frames without natural-language recompilation.
- Routes: `GET/POST /api/images`, `/api/images/inspect|export|import|reload`; reverse verbs `image.create|list|inspect|export|import|reload`.
- Tests: `packages/debugger/debugger-service/tests/state-imaging.test.ts` (1 pass, 52 expect calls).

## Letter G — C4 levels + hooks/MCP

- Added recursive C4 hierarchy: 5 levels (Context → Harness → Session → Automaton → State) with harness/C4 concept swaps and 1:1 up/down navigation.
- Routes: `GET /api/c4/levels`, `GET /api/c4/tree`, `POST /api/c4/navigate`; reverse verbs `c4.levels`, `c4.tree`, `c4.navigate`.
- Tree maps harnesses to contexts (Oh My OpenAgent, OpenCode, Claude, Codex, Antigravity, OpenClaw/Hermes extension slots, local), builds live session/automaton/state nodes, and exposes focusable shallow subtrees.
- Minimal MCP server: `packages/debugger/debugger-service/hooks/moore-c4-mcp.mjs` exposes `moore_c4_levels`, `moore_c4_tree`, `moore_c4_navigate`, `moore_hook_event`, and `moore_reverse_dispatch` over stdio JSON-RPC (initialize, tools/list, tools/call).
- Tests: `packages/debugger/debugger-service/tests/c4-levels.test.ts` (1 pass, 75 expect calls).

## H (second) — `.sm` filetype repository

- Created private repository `Agentic-Resources/moore-automata-sm` with README arguing benefits/drawbacks of a proprietary `.sm` filetype, a v0 example, labels, and 5 issues (schema, governance, SCXML round-trip, security, debugger/CLI integration).

## I — Evals repository

- Created private repository `Agentic-Resources/moore-automata-evals` with README analyzing benefits/drawbacks of a proprietary evals format, a smoke eval example, labels, and 5 issues (schema/JSONL export, hermetic runner, golden UI freeze evals, harness matrix, open-format analysis).

## Letter J — simple mode + stealth default + non-detection proof

- Added persisted `simple_mode` with `GET/POST /api/simple-mode`, reverse verbs `simpleMode.status|enable|disable|proof`, and top-level `simpleMode` on reverse responses.
- Toggling simple mode on enables stealth by default; toggling it off restores the prior stealth setting. View-menu descriptor (`view.simple-mode`, Simple Mode toggle) is exposed in the simple-mode payload and manifest quick commands.
- Simple mode lists core learning/usage features and hides advanced ones.
- `POST /api/simple-mode/proof` runs a live stealth gate probe: provider-visible output is exactly `{"continue":true}`, no break/stop/mutate fields leak, the proof break is parked and cleaned up, and each check is reported with pass/fail.
- Tests: `packages/debugger/debugger-service/tests/simple-mode.test.ts` (1 pass, 50 expect calls).

## Letter K — record / pause / debug / run icons

- Added four header icon controls (`●` record, `⏸` pause, `⚑` debug, `▶` run) in `public/index.html` wired in `public/app.js` outside frozen Golden UI regions.
- Backend `src/control-icons.ts`: `CONTROL_ICONS` descriptors, status payload, and actions:
  - `record`: toggles persisted recording; stopping creates a state-image checkpoint.
  - `pause`: freezes the active automaton.
  - `debug`: switches to Debug workbench and reports breakpoint/pause counts.
  - `run`: resumes a frozen automaton and approves the next paused break.
- Routes: `GET /api/control-icons`, `POST /api/control-icons/action`; reverse verbs `control.icons|status|record|pause|debug|run`; manifest quick commands `controlIcons|Record|Pause|Debug|Run`.
- Tests: `packages/debugger/debugger-service/tests/control-icons.test.ts` (1 pass, 56 expect calls).

## Workspace Model: Zero-Chat Graph-Replaces-Chat Shell (`#125`), Threads, C4 Drill-Down & Right Side Panel

- **Zero Chat in Moore Automata (`#125`)**: Removed the fake chat-style `Sessions` tab (`tab-sessions`), `#panel-sessions`, simulated message feeds, `Reply` buttons, and bottom composer (`#hs-composer-input`) from `hollow-shell.js` and `hollow-shell.css`. The **Moore Graph (`#canvas-panel`) replaces 100% of OpenCode's main chat space** (`flex: 1 1 0%`, `~70-75%` alongside the collapsible `340–380px` right Side Panel in `2-Panel` mode, `100%` / `max-width: none` in `1-Panel` mode).
- **Right Side Panel**: All loosely coupled Moore Automata tools (`Spec & API`, `OMC Parity`, `Hooks & BP`, `CDP X-Ray` inside `#inspector-panel`, plus Rune Desktop `packages/desktop-panel/init.js` for `Harnesses`, `Spec & Builder`, `Breakpoints & Gates`, `Forks & Images`, `Cost/Quals`, `Pop-out Graph`, and sibling `Review`, `Orchestrators`, `Terminal`) sit inside the collapsible right Side Panel (`#hs-sidepanel-close` / `1-Panel | 2-Panel`).
- **Thread**: A collection of linked projects (`linked_projects`), displayed as top horizontal tabs inline in the single top bar with zero left sidebar. Switching Threads updates the active C4 ownership context.
- **Hollow OpenCode 1-or-2-Panel Web Host (`/`) & C4 Click-Down / Zoom-Up**: By default (`?legacy=1` restores the classic layout; `[data-embed=...]` stays pure), `/` boots the warm archival parchment (`#F5F2EB` light / `#161513` dark study) Hollow OpenCode shell with `1-Panel | 2-Panel` switching (`?panels=1|2`), an **Autism puzzle piece** Plugins button, a collapsible Author drawer, crisp inline SVG header controls, and live **`↑ Layer Up` / `↓ Layer Down`** C4 navigation (`Alt+ArrowUp` / `Alt+ArrowDown`) backed by `/api/c4/levels`, `/api/c4/tree`, and `/api/c4/navigate`. The Moore Automaton SVG canvas renders `labelLayer` above `nodeLayer` in an additive dynamic `880×430+` viewBox (`hollow-canvas.js`, preserving Release 1.0 `canvas-svg.js` byte-for-byte) with bidirectional pill staggering (`t = 0.37` vs `t = 0.63`) and an analytical zero-DOM-read 2D bounding-box collision solver (`resolvePillOverlaps`).
