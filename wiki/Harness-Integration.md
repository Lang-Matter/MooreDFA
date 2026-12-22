# Harness Integration

Moore Automata is designed to sit **beside** other agentic coding tools rather than replace them. This page maps
each supported harness to how it is detected, what capabilities are available, and how to wire debugging/reverse
driving today.

## How harnesses are found and what supported means

`GET /api/harnesses/discover` scans:

- Windows processes + window titles (`Win32_Process`),
- installed GUI apps and PATH binaries,
- WSL distros (installed CLIs and running processes),
- Docker containers/processes and images.

Each entry has `kind` (`tui | gui | engine`), `surfaces` (`windows | path | wsl | docker`), `installed`,
`running`, `version`, `debugCapabilities`, `supported`, `supportReason`, and a `capabilities` summary from
`packages/core-model` (`family`, `label`, `coreObjects`, `features`). Unsupported tools are shown red in the Rune
panel and cannot be attached.

There are two related layers:

- **Catalog support** means the tool has a declared representation/adapter (supported/red classification).
- **Live debugging** is per feature: some harnesses have automatic event bridges today (OpenCode, Claude hooks /
  stream-json), while others currently provide capability mapping, probing, plugins or port translation.

`Attach` (`GET/POST /api/harnesses/attach`, `POST /api/harnesses/detach`) persists the selected harness in the
debugger data dir (`attached-harness.json`). It is a selection record used by the panel/header and
capability mapping; it does **not** automatically edit the target tool's hooks or config yet.

## Support matrix (deployed Letter C build)

| Harness id(s) | Tool | Status | Declared debug capabilities | Live pieces today |
|---|---|---|---|---|
| `opencode-tui`, `opencode-gui`, `opencode-server` | OpenCode | supported | hooks, mcp, server-api, session-events, breakpoints, reverse-drive | **Automatic** plugin + sidecar per session; reverse drive by `sessionID`; evidence screenshots; watchdog; debug adapter + bridge also available |
| `claude-code-tui`, `claude-gui` | Claude Code (TUI / GUI) | supported | hooks, mcp, stream-json, control-request, breakpoints, sessions | Harness debug adapter + `harness-debug-bridge.mjs` (blocking gates, per-session automaton); legacy hook bridge; stream-json ingest/breakpoints; session metadata |
| `oh-my-claudecode` | Oh My Open Claude (OMC) | supported | agents, skills, hooks, mcp, state-files, omc-catalog, combos | OMC catalog scan, presets, 4 combos, bundled OMC debugger plugins, debug adapter (Claude-style hooks) |
| `oh-my-openagent` | Oh My Open Agent (OMA) | supported | agents, subagents, threads, skills, hooks, mcp, state-files, session-tree | Debug adapter with OMA semantic-event template (`session.created`, `workflow.phase`, `gate.passed`, `gate.failed`, `blocker.raised`, `decision.*`, `session.ended`); bridge accepts `{kind, sid, payload}` |
| `oh-my-openagent-desktop` | Oh My OpenAgent Desktop (Rune panel host) | supported | (desktop family) threads/agents/subagents/roles/gates | The **Moore Automata** Rune side panel runs here (canvas, Remote Web, Harnesses, Builder) + OMA debug adapter |
| `oh-my-codex` | Oh My Codex (OMX) | supported | agents, state-files, team, hooks | Capability profile + live probe; debug adapter (Codex-style hooks, phase events); reverse dispatch/CLI for state files and team flows |
| `codex-tui`, `codex-gui` | Codex | supported | hooks, app-server, features, jsonl-sessions, breakpoints | Debug adapter + bridge with Codex-style `.codex/hooks.json` snippet and `[features] hooks = true`; live probe; breakpoint port translation to app-server JSON-RPC methods |
| `antigravity-gui`, `antigravity-tui` | Antigravity | supported | cdp, mcp, mcp-apps, ide, sidecar-sdk, hooks | Debug adapter + bridge with `.agents/hooks.json` snippet (PreInvocation, PreToolUse, PostToolUse, Stop); CDP X-Ray; MCP app plugin; port translation to MCP app shape |
| `cursor`, `gemini-cli`, `aider`, `goose`, `cline`, `windsurf`, `copilot-cli`, `qwen-code`, `openhands`, `crush`, `amp`, `devin`, `continue-cli`, `kilo`, `roo` | unsupported (red) | not supported | — | Listed for visibility; `capabilities.supported:false`; Attach blocked |

On this PC discovery currently reports `total=10, supported=9, unsupported=1` (GitHub Copilot CLI is the
unsupported one detected).

## Harness debug adapters and per-session surfaces (Letter C)

Every required harness has a debug adapter and a per-session automaton flow:

- `GET /api/harnesses/debug/adapters` — all adapters: `harnessId`, `family`, `title`, `kind`, `automatic`,
  `eventMappings` (`hookEvent → canonicalEvent`, `gate`, aliases), `gating` (`events`, `protocol`, `failClosed`,
  `defaultTimeoutMs`), `install` (`settingsFile`, `snippet`, `steps`), `breakpointPort`, `capabilities`, and the
  session `template` (states/transitions). `requiredHarnessIds` lists the 10 required ids; `allHarnessIds` also
  includes `opencode-server`, `oh-my-claudecode`, `oh-my-codex`.
- `GET /api/harnesses/:id/debug/adapter` — one adapter (404 if unknown).
- `GET /api/harnesses/debug/sessions` — active per-session automatons (`harness-session:<harnessId>:<sessionId>`) with
  current state, step count, frozen flag and timestamps.
- `POST /api/harnesses/debug/attach` `{harnessId, sessionId?}` — compile/reuse the session automaton and return the
  adapter.
- `POST /api/harnesses/debug/event` `{harnessId, sessionId?, event, toolName?, toolInput?, blocking?, pause?,
  timeoutMs?, reason?, stepMode?, payload?}` — maps the harness event through the adapter, steps the session's
  automaton (never the global active one), and for gate events optionally parks (`pause:true`) or blocks
  (`blocking:true`) via `step.pauseAndWait`. The response includes `stepped`, `mappedEvent`, `frame`, `gate`, `break`
  and `decision` (`{continue, breakId?, updatedInput?, stopReason?}`).
- `hooks/harness-debug-bridge.mjs` — zero-dependency ESM hook bridge: `--harness <id> [--blocking] [--pause]
  [--timeout ms]`, stdin JSON hook payload, same decision output as above. Non-blocking fails open (`{"continue":true}`)
  if the debugger is down; blocking fails closed (`{"continue":false,"stopReason":"…"}`). It reads Claude/Codex/
  Antigravity hook payloads (`hook_event_name`/`tool_name`/`session_id`/`tool_input`) and OMA envelopes
  (`kind`/`sid`/`payload`).
- Each adapter's `install.snippet` is a ready JSON hooks config for `.claude/settings.json`, `.codex/hooks.json` (plus
  `[features] hooks = true` in `.codex/config.toml`) or `~/.agents/hooks.json`, wired to the bridge command with
  `--blocking` on `PreToolUse`. OpenCode is automatic (plugin + sidecar); OMA/Desktop use the semantic event adapter.

Example (Claude-style hook via the bridge, blocking):

```bash
printf '%s' '{"hook_event_name":"PreToolUse","session_id":"ses-1","tool_name":"Bash","tool_input":{"command":"echo hi"}}' \
  | bun packages/debugger/debugger-service/hooks/harness-debug-bridge.mjs --harness claude-code-tui --blocking --timeout 25000
# in another terminal: GET /api/step/queue?paused=1 then POST /api/step/resume {breakId, resolution:"mutate", mutatedInput:{dryRun:true}}
# bridge prints: {"continue":true,"breakId":"brk-…","updatedInput":{"command":"echo hi","dryRun":true}}
```

## OpenCode (TUI, GUI, Server) — automatic reverse drive

**Install**: the deploy script runs `bun packages/plugin/scripts/install-opencode.ts`, copying the plugin to
`~/.config/opencode/plugins/moore-automaton/` and the sidecar entry to `main.ts` (OpenCode 2.x auto-discovers the
plugin; `opencode.jsonc` is never edited). Install manually with that script; `--config-dir`/`--force` are
supported.

**What happens**

- The plugin hooks `prompt`, `tool.execute.after` and `experimental.idle` and forwards summarized events to the
  sidecar (`MOORE_SIDECAR_URL`, default `http://127.0.0.1:4139`). Hooks are fire-and-forget; the sidecar is
  auto-started detached if unreachable (`MOORE_SIDECAR_AUTOSTART=1`).
- Sidecar compiles `opencode-session:<sanitized sessionID>` and steps `IDLE → ACTIVE → IDLE/DONE` from those
  events; each step carries its session `automatonId`.
- Each accepted change captures evidence (Playwright/Chrome headless page capture; optional desktop fallback
  with `MOORE_DESKTOP_FALLBACK=1`) and publishes to the private evidence repo (default
  configured by `MOORE_SCREENSHOT_REPO`; `MOORE_PUBLISH=local` commits without pushing).
- Trigger-first `ThreadTriggerState` + low-frequency watchdog poll raise `debugger` / `troubleshooter` /
  `prod-support` alerts; inspect `GET :4139/api/thread/state`, resolve via `POST :4139/api/thread/alert/resolve`.

**Control**

```bash
# Drive only this session's automaton (sidecar injects automatonId)
curl -s -X POST http://127.0.0.1:4139/api/opencode/drive \
  -H "content-type: application/json" \
  -d '{"sessionID":"ses_abc","verb":"freeze","args":{}}'

# Any reverse verb through the sidecar proxy
curl -s -X POST http://127.0.0.1:4139/api/moore/dispatch \
  -H "content-type: application/json" \
  -d '{"verb":"preset.load","args":{"presetId":"omc-ralph-classic"}}'
```

**Disable/guard**: `MOORE_OPENCODE_DISABLED=1` disables plugin hooks; `MOORE_SCREENSHOTS_DISABLED=1` blocks all
screenshots (including `/api/capture`); `MOORE_CAPTURE_MODE=moore|desktop|both`; `MOORE_DATA_DIR` default
`~/.local/share/opencode/moore-automaton`.

## Claude Code (TUI, GUI) — hook bridge + stream-json debugger

**Hooks**: add `claude-reverse-hook.mjs` to `.claude/settings.json` or user settings (see
[Quick Start §3](Quick-Start-QA)). Events handled:

- `PreToolUse` → `step.pause` (default, observational, fails open) or `step.pauseAndWait` with `--blocking`
  (blocks the tool call; approve/deny/mutate; fails closed on error/timeout).
- `PostToolUse`, `SubagentStart`, `SubagentStop`, `Stop`, etc. → `step` with context `{hookEvent, toolName}`.

**Stream-json / control_request**: `POST /api/step/ingest {sessionId, lines}` evaluates
`control_request(can_use_tool)` against the rules in `GET/POST /api/breakpoints`; results include
`controlResponses` with `behavior: allow|deny`, `pausedForStep`, `updatedInput`, `debuggerMeta.causalCutSeq`.
`GET /api/step/spans?sessionId&limit` lists normalized spans. `GET /api/claude/sessions` reports Claude session
metadata; `GET /api/harnesses/probe` probes Claude settings/hooks/agents/MCP/stream-json capabilities and plugin
counts.

**Bundled Claude Code plugins** (inside `packages/debugger/plugins/`):

- `omc-hook-debugger` — workspace hook audit, real subprocess hook dry-run, Mod `.catch` check, plugin inventory,
  latency profiling; stdio MCP server (`/plugin install omc-hook-debugger --marketplace <owner>/<repo>`).
- `omc-cdp-visual-debugger` — Chrome CDP live visual X-Ray, state diff, interaction tracing, snapshot store, HTML
  overlay export; stdio MCP server (`/plugin install omc-cdp-visual-debugger --marketplace <owner>/<repo>`).

**Gap / follow-up**: per-session Claude automata and pause binding are now delivered through the harness debug adapter
and `harness-debug-bridge.mjs`; the legacy `claude-reverse-hook.mjs` still omits `automatonId`. Auto-editing Claude
settings is not done (adapters return the snippet); live verification inside each real CLI/GUI remains.

## Oh My Open Claude (OMC)

OMC is a primary reference framework. In this build:

- **OMC catalog** (`GET /api/omc/catalog`, UI **OMC Parity** tab) scans the workspace for the 30-subsystem OMC
  catalog, discovered skills/agents/hooks, and preset definitions. Rescan with `?refresh=1` or verb
  `omc.catalog.rescan`.
- **Presets** — OMC Ralph Verified Loop, Team Staged Pipeline, Factory Map-Frontier, Autopilot Autonomous Build,
  UltraQA Hardening Cycle, plus the Claude stream-json stepper.
- **Combos** — `ralph+cdp+hooks`, `team+omx-interop+fork`, `factory+effect-cloner+watchdog`,
  `claude-first+codex-opencode-port`. Run from UI or `POST /api/omc/combos/run {comboId}`.
- **Mapped objects** — autopilot phases (`expansion`, `planning`, `execution`, `ralplan`, `ralph`, `qa`,
  `validation`, `complete`, `failed`), QA status (`pending/passing/failing`), validation verdicts
  (`APPROVED/REJECTED/NEEDS_FIX`), agents/roles (architect, analyst, executor, qa, validator, orchestrator),
  team mailbox, `statechart` skill semantics. See `GET /api/moore/harness-capabilities` → family `omc`.
- Use reverse dispatch/CLI for live driving of OMC flows; the OMC hooks themselves are not auto-installed by
  `Attach`.

## Oh My Open Agent (OMA) and Oh My OpenAgent Desktop

- **Capability mapping** (family `oma`): semantic event kinds from `.agents/hooks/core/state-core.ts`
  (`workflow.phase`, `gate.passed`, `gate.failed`, `blocker.raised`, `decision.made`, `decision.missing`,
  `session.created`, `session.ended`, `skill.evolution.*`), sessions, hooks, agents/subagents, parent/child/sibling,
  roles, threads, messaging. View at `GET /api/moore/harness-capabilities`.
- **Live integration today**: drive Moore via reverse dispatch/CLI from OMA hooks/scripts; nothing auto-edits OMA
  state files. The live prober (`GET /api/harnesses/probe`) reads OMA state for the CDP X-Ray tab.
- **Oh My OpenAgent Desktop**: the Rune desktop app hosts the Moore Automata side panel (packages/desktop-panel).
  Panel tabs: **Moore**, **Remote Web**, **Harnesses**, **Builder**; header Attach/status/sections; moon theme.
  The Rune shell draws the main chat/titlebar in Rust; plugin-side chrome is limited (see
  [Roadmap and What to Change](Roadmap-and-What-to-Change)).

## Oh My Codex (OMX)

- Capability profile (family `omx`): mode state files (`current_phase`, `.omx/state/<mode>-state.json`), terminal
  lifecycle outcomes (`finished`, `blocked`, `failed`, `userinterlude`, `askuserquestion`), transition policy,
  team mailbox, approval policies. Planned/observed remember mapping.
- `GET /api/harnesses/probe` includes OMX team/state summary; use reverse dispatch/CLI to drive `omx-*` automata.
- No dedicated OMX hook installer yet; use the generic reverse-dispatch pattern or translate rules with
  `port.translate`.

## Codex (TUI, GUI)

- Detected and probed (app-server, feature flags, native hooks, JSONL sessions).
- **Port translation**: `POST /api/port/translate {target:"codex-cli", rule}` returns the app-server JSON-RPC
  approval method (`item/commandExecution/requestApproval` or `item/fileChange/requestApproval`) and
  `decision: approved|denied`. Wire that decision into the Codex approval flow.
- **Generic reverse drive**: call `/api/reverse/dispatch` from a Codex hook/script, or use the harness debug adapter
  (`GET /api/harnesses/codex-tui/debug/adapter`) for a Codex hooks snippet and per-session automaton via
  `/api/harnesses/debug/event`. Config files are not auto-edited yet.

## Antigravity (GUI, TUI)

- Detected, probed, and covered by CDP X-Ray (`POST /api/cdp/xray`, `POST /api/cdp/diff`, or the **X-Ray** tab).
- **MCP app plugin** `packages/debugger/plugins/agy-cdp-visual-debugger`: `plugin.json`, `mcp_config.json` wiring
  `agy-cdp-debugger` over Bun stdio MCP, skill `cdp-visual-debugger`, and the MCP App UI resource
  `ui://cdp-visual-debugger/app.html`.
- **Port translation**: `port.translate {target:"antigravity"}` returns an `antigravity-mcp-app` shape referencing
  that resource URI.
- Generic reverse dispatch from your own hook/script, or the harness debug adapter
  (`GET /api/harnesses/antigravity-gui/debug/adapter`) for an `.agents/hooks.json` snippet and per-session automaton
  via `/api/harnesses/debug/event`. Config files are not auto-edited yet.

## Generic integration pattern for any agentic tool

Any tool that can invoke a command on a lifecycle event (hook, permission handler, MCP tool call, wrapper) can
drive Moore Automata without a custom adapter:

1. **Observe / advance**: POST `/api/reverse/dispatch` with `verb:"step"` and `args:{automatonId, event, context}`.
2. **Gate**: POST `step.pauseAndWait` (blocking) or `step.pause` (observational) with `sessionId`, `toolName`,
   `toolInput`, `timeoutMs`; resolve via `POST /api/step/resume`.
3. **Compile a model for the session**: POST `compile-definition` (enumerated) or `compile-scxml`, store the returned
   `automatonId`, and pass it on every subsequent step/pause.
4. **Read state**: `GET /api/automaton/list` or `GET /api/ui/watch` (SSE).

That is the same bus used by the CLI, the Claude hook bridge and the OpenCode sidecar.
