# Roadmap

## Phase 0 — v1 (this repository)

- OpenCode v2 plugin + fail-open loopback sidecar.
- Per-session Moore lifecycle automaton via reverse-drive `compile`/`step` (`IDLE/ACTIVE/DONE`).
- Reverse-drive proxy and per-session `drive` endpoint for `freeze`/`resume`/`rewind`/`snapshot`/`replay`/gates.
- Automated screenshot on every accepted change; private no-review evidence repo with metadata and indexes.
- Hermetic tests + live E2E against an isolated Moore debugger service.

## Phase 1 — Richer modeling

- Domain automata beyond lifecycle (dev-process Kanban/PR states, oma-mode phases, review gates) selected per session/agent.
- Breakpoint/step-pause integration using `step.pauseAndWait` + `step.resolve` so human gates can pause only dependent transitions.
- Capture policy controls (debounce/coalesce high-frequency tool loops, retention, size budget, optional desktop capture).
- Generated dashboard from `sessions/index.md` + `metadata.json` for visualizing operations across sessions.

## Phase 2 — JetBrains intellij-rust intake

- `moicrp/moore` consumes the same `moore-object-manifest` schema 1.1.0 and reverse-drive verbs over loopback/JBCefJSQuery.
- Shared lifecycle model definitions and screenshot metadata schema between the OpenCode plugin and the IntelliJ tool window.
- Bundle or port the sidecar publisher into the MOICRP runtime supervisor; keep loopback auth/pairing consistent with OpenCode.

## Phase 3 — Operational improvement loop

- Mine screenshot metadata (session length, tool mix, state dwell time) to tune models and workflow gates.
- Correlate screenshots with GitHub PR/issue evidence and OMA result reports.
