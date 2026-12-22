# Migration provenance

This repository consolidates the Moore Automata software, UI, and debugger from three private repositories. The source repositories were left in place so existing installs, links, and evidence continue to resolve.

| New path | Source repository | Source ref at migration | Notes |
|---|---|---|---|
| `packages/plugin` | `opencode-moore-automaton-plugin` | `dev` @ `008717b` (content identical to `main` @ `195c5c0`) | OpenCode v2 plugin + loopback sidecar; docs, tests, verification, installer |
| `packages/debugger` | `agentic-debugger-service` | `feat/ui-epoch-1-canvas-stage` @ `1bc044b` (the branch running live on :4129, 11 commits ahead of `dev`/`v1.0.0`) | Debugger kernel, Cockpit UI, hooks, CLI, tests, federation contracts, CDP/hook debugger plugins |
| `packages/orchestrators-backlog` | `opencode-orchestrator-backlog-plugin` | `main` @ `09b100b` | Offline orchestrators/backlog plugin plus its native OpenCode Desktop (Rune) side-panel GUI plugin (`gui/`) |
| `packages/desktop-panel` | New in this repository | — | Moore Automata native side panel for OpenCode Desktop (Rune) |

## What was added during migration

- `packages/debugger/debugger-service/src/harness-discovery.ts`: cross-surface harness discovery (Windows process manager, installed GUIs, PATH CLIs, WSL distros/processes, Docker containers/processes/images) with a support matrix and attach records.
- `packages/debugger/debugger-service/scripts/discover-harnesses.ts`: CLI for discovery.
- Debugger HTTP routes:
  - `GET /api/harnesses/discover` (query `refresh=1`, `versions=0`)
  - `GET /api/harnesses/attach`
  - `POST /api/harnesses/attach` (loopback origin only)
  - `POST /api/harnesses/detach` (loopback origin only)
- `packages/desktop-panel`: Rune Psychoscript plugin that adds the "Moore Automata" side panel tab (Moore canvas embed, Remote Web embed, Harnesses list with red unsupported highlighting, Attach dropdown), section links to Review / Orchestrators & Backlog / Terminal, a toggle command, and a moon titlebar theme toggle.
- `scripts/deploy-windows.ps1`: installs both plugins, migrates the live SQLite store, and restarts the debugger (`:4129`) and sidecar (`:4139`) from this repository.

## Deliberately not migrated

- The screenshot evidence repository remains its own private no-review data repository (configured via `MOORE_SCREENSHOT_REPO`, unset by default).
- `moore-jetbrains-ide-skeleton`, `MOICRP`, `automaton-ide-service`, `sdk-dev-loop-service`, `qa-trinity-oracle-service`, and the `workflow-automaton-studio` hub remain separate repositories; their federation contracts and links still point at ports `:4128`–`:4132`.
- Unrelated private repositories (research, evals, proof labs, harness mirrors) are unchanged.
