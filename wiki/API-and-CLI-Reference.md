# API and CLI Reference

Everything binds loopback by default. Use `curl`/`bun`/PowerShell; requests with a non-loopback browser `Origin`
on POST get `403`. CLI/curl without an Origin header are allowed.

## Services, ports, data, logs

| Item | Value |
|---|---|
| Debugger service | `http://127.0.0.1:4129` (`DEBUGGER_HOST` default `127.0.0.1`, `DEBUGGER_PORT` default `4129`) |
| Debugger SQLite | `DEBUGGER_DB_PATH` default `packages/debugger/debugger-service/data/debugger.sqlite` |
| Cockpit UI | `GET /`, embed canvas `GET /?embed=canvas-stage&theme=light|dark`, live page `GET /livestream` |
| OpenCode sidecar | `http://127.0.0.1:4139` (`MOORE_SIDECAR_PORT` default `4139`) |
| Installed OpenCode plugin | `<config>/plugins/moore-automaton/` (default `~/.config/opencode/plugins/moore-automaton`) |
| Installed Rune panel | `%APPDATA%\rune-opencode.stable\plugins\moore-automata\` |
| Sidecar data/state | `MOORE_DATA_DIR` default `~/.local/share/opencode/moore-automaton` (logs: `moore-debugger.out.log`, `moore-debugger.err.log`, `sidecar.out.log`, `sidecar.err.log`) |
| Evidence repo | `MOORE_SCREENSHOT_REPO` (unset by default) |

Start locally:

```bash
# Debugger (port 4129)
cd packages/debugger/debugger-service && bun run server.ts

# OpenCode plugin installer (copies plugin+sidecar)
bun packages/plugin/scripts/install-opencode.ts

# Sidecar manually (port 4139)
bun packages/plugin/opencode/main.ts

# Harness debug bridge (used as a hook command by Claude Code / Codex / Antigravity)
bun packages/debugger/debugger-service/hooks/harness-debug-bridge.mjs --harness claude-code-tui --blocking --timeout 25000

# Deploy everything on this PC from a merged main checkout
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/deploy-windows.ps1

# Harness discovery CLI
bun packages/debugger/debugger-service/scripts/discover-harnesses.ts
```

## Debugger REST API (port 4129)

### Health, manifests, streams

| Method & path | Purpose |
|---|---|
| `GET /api/health` | `{ok, service:"service:debugger", port, uptimeMs, …}` |
| `GET /api/automaton/agent-manifest` | Active ids/states + `quickCommands` (compile, step, presets, core objects, options, definition formats, compile-definition, compile-scxml, export-scxml) |
| `GET /api/moore/object-manifest` (GET/HEAD, ETag/If-None-Match) | Composite embed object manifest (schema 1.1.0; 7 sub-objects, 4 Ring-1 companions, read endpoints, reverseDispatchUrl) |
| `GET /api/federation/manifest` | Federation metadata for the local services |
| `GET /api/ui/watch` | SSE stream: `hello`, `state-sync`, `ui-command`, `ui-change` |
| `GET /livestream` | Standalone live HTML view |

### Core objects, capabilities, options, formats

| Method & path | Purpose |
|---|---|
| `GET /api/moore/core-objects` | 9 models + 77 core objects, naming priority, harness families |
| `GET /api/moore/harness-capabilities` | 8 supported-family profiles with features/objects; 15 unsupported |
| `GET /api/moore/options` | Enumerated authoring options merged with stored automata, including `options.quals` (`objective-quality`, `time-to-delivery`, `cost`; group `qual`, source `core-model`) |
| `GET /api/quals` | `{ok, default, quals}`: selectable workflow quals with `id`, `label`, `direction`, `description`, default `objective-quality` |
| `GET /api/moore/definition-formats` | Top-3 formats, chosen `scxml`, rationale, sources, extension namespace |
| `GET /api/stealth` | `{ok, stealth:{enabled, updatedAt}}` |
| `POST /api/stealth` | Body `{enabled: boolean}`; dispatches `stealth.enable` / `stealth.disable`; returns stealth + warning |
| `POST /api/breakpoints/command` | Body `{command}` or `{prompt}`; parses `/breakpoint` slash commands; returns `{ok, handled, results, rules, stealth}` |
| `POST /api/breakpoints/redefine` | Redefines an automaton while a break is paused; body `{breakId?, automatonId?, sessionId?, definition|scxml, entryState?}`; preserves id and paused breaks |
| `GET /api/forks` | Lists registered forks with live state, active flag, latest snapshot |
| `POST /api/forks` | Create/register a fork from a snapshot `{snapshotId, branchName, activate?}` |
| `POST /api/forks/select` | Select active fork by `forkId`/`automatonId`/`branchName` |
| `POST /api/forks/operate` | Operate a fork: `{forkId?, automatonId?, branchName?, action:"step"|"freeze"|"snapshot"|"resume"|"rewind", ...}` |
| `POST /api/forks/diff` | Compare live forks `{forkA, forkB}` or snapshots `{snapshotA, snapshotB}` |
| `GET /api/images` | List content-addressed state images |
| `POST /api/images` | Create/dedupe an image from a live automaton `{automatonId?, note?, parentImageId?}` |
| `POST /api/images/inspect` | Inspect/verify an image `{imageId|digest}` |
| `POST /api/images/export` | Export image payload (`manifest`, `automaton`, `frames`) |
| `POST /api/images/import` | Import digest-checked image `{image}` |
| `POST /api/images/reload` | Reload image `{imageId, mode:"in-place"|"new", automatonId?, preserveFrozen?}` |
| `GET /api/c4/levels` | C4 level descriptors + harness/C4 concept mappings |
| `GET /api/c4/tree` | C4 tree (context → harness → session → automaton → state), optional `nodeId` focus |
| `POST /api/c4/navigate` | Move 1:1 up/down `{nodeId, direction, childId?}` returning path + `conceptSwap` |
| `GET /api/simple-mode` | Simple mode state, View-menu descriptor, core/hidden features, quick actions |
| `POST /api/simple-mode` | Toggle simple mode `{enabled:boolean}` (stealth on by default, restores prior stealth) |
| `POST /api/simple-mode/proof` | Live non-detection proof (stealth gate, bare provider output, leaked fields, cleanup) |
| `GET /api/control-icons` | Record/pause/debug/run icon descriptors + recording/active/paused status |
| `POST /api/control-icons/action` | Run a control action `{action:"record"|"pause"|"debug"|"run"|"status"}` |

### Workflow quals

Workflow quals rank outcomes for selectable workflow evaluation. `GET /api/quals` returns the three-entry catalog in fixed order, and the same entries appear in `GET /api/moore/options` as `options.quals` choices with labels, group `qual`, and source `core-model`.

| id | label | direction | description |
|---|---|---|---|
| `objective-quality` | Objective quality | higher | Maximize how well the delivered outcome meets the objective, acceptance criteria, and review gates (default) |
| `time-to-delivery` | Time to delivery | lower | Minimize elapsed time from request to verified delivery |
| `cost` | Cost | lower | Minimize token, compute, and monetary spend for the work |

### Automata and definitions

| Method & path | Body / notes |
|---|---|
| `GET /api/automaton/list` (GET/HEAD) | `{ok, causalCutSeq, automatons, active, frames}`; `active` = most recently updated |
| `POST /api/automaton/compile` | `{name?, naturalLanguage}` → new automaton (NL compiler) |
| `POST /api/automaton/compile-definition` | Enumerated structured definition `{name?, machineKind?, states[{id, kind?, output?, breakpointTools?}], transitions[{from, to, event, guard?, action?}]}`; validates against `/api/moore/options`; 400 with `errors[]` on free-form values |
| `POST /api/automaton/compile-scxml` | `{scxml, name?, dryRun?}` → parse/validate/compile (dryRun returns `{definition, scxml}` only) |
| `GET /api/automaton/:id/export.scxml` | JSON `{ok, format:"scxml", scxml, definition}`; `?raw=1` returns `application/scxml+xml` attachment |
| `POST /api/automaton/step` | `{automatonId?, event?, targetState?, context?}` |
| `POST /api/automaton/time-travel` | `{automatonId?, stepIndex}` |
| `POST /api/automaton/toggle-breakpoint` | `{automatonId?, transitionId}` |
| `POST /api/automaton/freeze` | `{automatonId?, frozen:true|false}` |
| `GET /api/automaton/branches` | `{ok, snapshots[]}` |
| `POST /api/automaton/snapshot` | `{automatonId?, branchName?, note?}` |
| `POST /api/automaton/fork` | `{snapshotId?, branchName?}` |
| `POST /api/automaton/replay` | `{snapshotId?}` |
| `POST /api/automaton/diff-branches` | `{snapshotA, snapshotB}` |

### OMC parity

| Method & path | Purpose |
|---|---|
| `GET /api/omc/catalog` (`?refresh=1`) | 30-subsystem catalog, presets, primitives |
| `POST /api/omc/load-preset` | `{presetId}` (presets listed in Core Functions) |
| `GET /api/omc/combos` | 4 combo definitions |
| `POST /api/omc/combos/run` | `{comboId}` |

### Breakpoints, step queue, Claude stream-json

| Method & path | Body / notes |
|---|---|
| `GET /api/breakpoints` | `{ok, rules[]}` |
| `POST /api/breakpoints` | `{toolPattern, action:"allow|deny|pause|mutate", reason?, mutatedInput?, enabled?}` → 201 `{ok, rule}` |
| `POST /api/step/pause` | `{sessionId?, toolName?, automatonId?, stateId?, reason?, toolInput?, stepMode?}` → 201 parked break (stateId from `automatonId` when given) |
| `GET /api/step/queue` (`?paused=1`) | `{ok, breaks[]}` (recent 40) |
| `POST /api/step/resume` | `{breakId?, resolution:"approve|deny|mutate", stepMode?, mutatedInput?, note?}` |
| `POST /api/step/ingest` | `{sessionId?, lines:[ndjson…]}` → spans + `controlResponses` |
| `GET /api/step/spans` (`?sessionId&limit`) | `{ok, spans[]}` |
| `POST /api/hooks/dry-run` | `{command, event?, payload?, sessionId?}` (real subprocess, causal cut) |
| `POST /api/hooks/profile` | `{command, …}` repeated timing profile |
| `GET /api/hooks/audit` | Workspace hook config audit |

### Reverse dispatch

`POST /api/reverse/dispatch` with `{verb, origin?, args?}`. Full verb reference is in
[Reverse Driving](Reverse-Driving). Short list:

- State/lifecycle: `status`, `compile`, `step`, `rewind`, `freeze`, `resume`
- Time machine: `snapshot`, `fork`, `replay`, `branch.diff`
- Gates/breakpoints: `breakpoint.add`, `breakpoint.toggle`, `step.pause`, `step.pauseAndWait`, `step.wait`,
  `step.resolve`, `step.ingest`
- Presets/combos: `preset.load`, `combo.run`, `omc.catalog.rescan`
- Diagnostics: `hook.dryRun`, `effects.cloneAndScore`, `port.translate`, `claude.sessions`, `harnesses.probe`,
  `hooks.audit`, `cdp.xray`, `cdp.diff`
- Stealth: `stealth.status`, `stealth.enable`, `stealth.disable`
- Slash breakpoints: `breakpoint.slash` (`{command}` or `{prompt}`; returns `{slash, rules}`)
- Redefine at breakpoints: `breakpoint.redefine` (`{breakId|automatonId|sessionId, definition|scxml, entryState?}`)
- Forks: `fork.list`, `fork.create`, `fork.select`, `fork.step`, `fork.freeze`, `fork.snapshot`, `fork.resume`, `fork.rewind`, `fork.diff`, `fork.lineage`
- State images: `image.create`, `image.list`, `image.inspect`, `image.export`, `image.import`, `image.reload`
- C4 hierarchy: `c4.levels`, `c4.tree`, `c4.navigate`
- Simple mode: `simpleMode.status`, `simpleMode.enable`, `simpleMode.disable`, `simpleMode.proof`
- Control icons: `control.icons`, `control.status`, `control.record`, `control.pause`, `control.debug`, `control.run`
- UI/canvas: `ui.tab.set`, `ui.state.select`, `ui.theme.set`, `ui.cmdk.open`, `ui.cmdk.close`, `ui.toast`,
  `ui.focus`, `ui.omc.filter`, `canvas.style.set`, `canvas.layout.reset`, `canvas.node.move`, `canvas.connectMode.set`

### Harnesses, diagnostics, CDP

| Method & path | Body / notes |
|---|---|
| `GET /api/harnesses/discover` | Detection result (`?refresh=1`, `?versions=0`) with per-harness `capabilities` and `attached` |
| `GET /api/harnesses/attach` | `{ok, attached}` |
| `POST /api/harnesses/attach` | `{harnessId, surface?, note?}` (loopback origin required) |
| `POST /api/harnesses/detach` | clears selection |
| `GET /api/harnesses/probe` (`?refresh=1`) | 6-harness live probe (Claude, Codex, OpenCode, OMC, OMX, OMA) |
| `GET /api/harnesses/debug/adapters` | All harness debug adapters: event maps, gating, install snippets, session templates |
| `GET /api/harnesses/:id/debug/adapter` | One harness debug adapter (404 if unknown) |
| `GET /api/harnesses/debug/sessions` | Per-session `harness-session:<harnessId>:<sessionId>` automatons |
| `POST /api/harnesses/debug/attach` | `{harnessId, sessionId?}` → compile/reuse session automaton + adapter |
| `POST /api/harnesses/debug/event` | `{harnessId, sessionId?, event, toolName?, toolInput?, blocking?, pause?, timeoutMs?, reason?, stepMode?, payload?}` → mapped step + optional gate decision |
| `POST /api/probe/dev-loop` | Handoff ticket (`HandoffTicketInput`), runs probe + hook audit (+ optional CDP) and records a handoff |
| `GET /api/handoffs` (`?limit`) | Recent dev-loop handoffs |
| `POST /api/port/translate` | `{target:"codex-cli|opencode|antigravity", rule?}` |
| `GET /api/claude/sessions` | Claude session metadata |
| `POST /api/cdp/xray` | `{url, includeCompact?, timeoutMs?}` |
| `POST /api/cdp/diff` | `{baselineUrl, candidateUrl, timeoutMs?}` |
| `POST /api/effects/clone-and-score` | `{toolName, candidates[], sessionId?, turnIndex?, baseInput?}` |

## Reverse-driver CLI

Path: `packages/debugger/debugger-service/cli.ts`. Env: `DEBUGGER_BASE_URL` (default `http://127.0.0.1:4129`).

```text
bun packages/debugger/debugger-service/cli.ts <verb> [--key value | --flag ...]
```

Examples:

```bash
bun packages/debugger/debugger-service/cli.ts status
bun packages/debugger/debugger-service/cli.ts preset.load --presetId moore-machine-b
bun packages/debugger/debugger-service/cli.ts step --automatonId <id> --event 0
bun packages/debugger/debugger-service/cli.ts freeze --automatonId <id>
bun packages/debugger/debugger-service/cli.ts snapshot --automatonId <id> --branchName main
bun packages/debugger/debugger-service/cli.ts fork --snapshotId <snap> --branchName exp
bun packages/debugger/debugger-service/cli.ts replay --snapshotId <snap>
bun packages/debugger/debugger-service/cli.ts branch.diff --snapshotA <a> --snapshotB <b>
bun packages/debugger/debugger-service/cli.ts breakpoint.add --toolPattern "^Bash$" --action pause --reason "gate"
bun packages/debugger/debugger-service/cli.ts step.pause --sessionId qa-a --toolName Bash
bun packages/debugger/debugger-service/cli.ts step.resolve --breakId <brk> --resolution approve
bun packages/debugger/debugger-service/cli.ts step.ingest --sessionId s1 --lines '["…"]'   # use REST for arrays in practice
```

Values are strings, integers, or booleans; nested objects/arrays require the HTTP API.

## OpenCode sidecar API (port 4139)

| Method & path | Purpose |
|---|---|
| `GET /health` | Queue depth, `pendingBySession`, `oldestPendingAgeMs`, `screenshotsDisabled`, `desktopFallback` |
| `GET /api/status` | Session models, queue metrics, open alerts |
| `GET /api/thread/state` | Full trigger/watchdog state with alerts |
| `POST /api/thread/trigger` | Record external trigger (deploy/prod/service/health/infra/session/tool/debug kinds) |
| `POST /api/thread/alert/resolve` | `{alertId, resolution}` |
| `POST /api/opencode/event` | Inject OpenCode-shaped event |
| `POST /api/capture` | `{sessionID, reason?, mode?: "moore|desktop|both"}` (403 if screenshots disabled; desktop requires `MOORE_DESKTOP_FALLBACK=1`) |
| `POST /api/moore/dispatch` | Proxy `{verb, args, origin?}` to the debugger |
| `POST /api/opencode/drive` | `{sessionID, verb, args?}` → debugger with that session's `automatonId` auto-injected |

Sidecar env: `MOORE_OPENCODE_DISABLED`, `MOORE_SIDECAR_URL`, `MOORE_SIDECAR_PORT`, `MOORE_SIDECAR_AUTOSTART`,
`MOORE_BASE_URL`, `MOORE_SCREENSHOT_URL`, `MOORE_CAPTURE_MODE` (`moore|desktop|both`), `MOORE_DATA_DIR`,
`MOORE_SCREENSHOT_REPO`, `MOORE_PUBLISH` (`push|local`), `MOORE_PLAYWRIGHT_MODULE`, `MOORE_CHROME_PATH`,
`MOORE_WATCHDOG_POLL_MS`, `MOORE_WATCHDOG_STALL_MS`, `MOORE_SCREENSHOTS_DISABLED`, `MOORE_DESKTOP_FALLBACK`.

## Data model (SQLite)

Key tables in `debugger.sqlite`:

- `debugger_automatons` — `automaton_id`, `name`, `source_nl`, `initial_state`, `current_state`, `accept_states_json`,
  `states_json`, `transitions_json`, `mermaid`, `liveness_json`, `step_count`, `frozen`, timestamps.
- `automaton_step_frames` — one row per step (`frame_id`, `automaton_id`, `step_index`, `from_state`, `to_state`,
  `event`, `guard_matched`, `breakpoint_hit`, `context_json`, `timestamp`).
- `automaton_freeze_snapshots` — snapshots (`snapshot_id`, `automaton_id`, `branch_name`, `parent_snapshot_id`,
  `state_at_freeze`, `step_index_at_freeze`, `state_hash`, `note`, `automaton_json`, `frames_json`).
- `breakpoint_rules` — `rule_id`, `tool_pattern`, `action`, `reason`, `mutated_input_json`, `enabled`, `created_at`.
- `step_spans` — normalized stream spans with `causal_cut_seq`.
- `pending_step_breaks` — step queue rows (`break_id`, `session_id`, `tool_name`, `state_id`, `reason`,
  `input_json`, `status`, `step_mode`, `resolution_json`, timestamps); `automaton_id` links a paused break to its automaton for redefinition remapping.
- `automaton_forks` — fork registry (`fork_id`, `automaton_id`, `parent_fork_id`, `parent_snapshot_id`, `branch_name`, `root_automaton_id`, `active`, timestamps).
- `state_images` and `state_image_layers` — immutable image records and deduped `config`/`state`/`frames` content-addressed layers.
- `debugger_settings` — persisted key/value settings (`key`, `value_json`, `updated_at`); stores `stealth_mode` (`true`/`false`) and `simple_mode` (`enabled`, `restoreStealth`).

## Concurrency and ordering notes

- `causalCutSeq` is global (incremented per reverse command and per evaluated stream frame).
- Responses carry `x-causal-cut-seq`; list endpoints return nested JSON with `Content-Length` and `Cache-Control:
  no-store` (HEAD supported on `/api/automaton/list` and `/api/moore/object-manifest`).
- The UI aborts/coalesces duplicate fetches per channel and ignores out-of-order SSE causal cuts.
