# Reverse Driving (Reverse IDE)

Reverse driving is Moore Automata's **symmetric command bus**. Normally you drive a machine "forward" by
clicking Step in the UI. In reverse, an agentic coding tool — through a hook, CLI, plugin, MCP server or plain
HTTP script — sends a command into the same debugger, and the same automaton, store, step queue and live UI
update exactly as if you had clicked.

The entry point is:

```text
POST http://127.0.0.1:4129/api/reverse/dispatch
{ "verb": "<verb>", "origin": "cli|mcp|hook|opencode|ui", "args": { ... } }
```

Every mutating verb goes through `dispatchSymmetricCommand` (`packages/debugger/debugger-service/src/reverse-driver.ts`),
persists to `debugger.sqlite`, returns a `causalCutSeq`, and broadcasts a `state-sync` (or `ui-command`) event on
`GET /api/ui/watch`. This is the feature to QA against real tools now.

```text
 other agentic tool / hook / CLI / plugin / script
        │  POST /api/reverse/dispatch {verb, origin, args}   (or :4139 /api/opencode/drive)
        ▼
 dispatchSymmetricCommand
   ├── AutomatonDebuggerStore     (automatons, frames)
   ├── AutomatonTimeMachine       (snapshot, fork, replay, diff)
   ├── InteractiveStepQueue       (paused breaks, blocking waiters)
   ├── ClaudeStepDebugger         (breakpoint rules, spans, causalCutSeq)
   └── UiLivestreamHub → SSE /api/ui/watch (state-sync, ui-command)
        ▼
 debugger.sqlite  →  Cockpit / OpenCode Desktop Moore Automata panel
```

## Request envelope and response

Request body (`SymmetricCommand`):

| Field | Required | Meaning |
|---|---|---|
| `verb` | yes | One of the verbs below |
| `origin` | no | Label for where the command came from: `cli` (default), `mcp`, `hook`, `ui`, or `opencode` (the sidecar) |
| `args` | no | Verb-specific arguments; the CLI passes flat `--key value` pairs |

Response body:

```json
{
  "ok": true,
  "commandId": "cmd-1a2b3c4d",
  "verb": "step",
  "origin": "cli",
  "causalCutSeq": 12,
  "automatonId": "aut-1a2b3c4d",
  "currentState": "Q2",
  "stepCount": 1,
  "pausedCount": 0,
  "at": "2026-12-21T…Z",
  "automaton": { },
  "frame": { },
  "frames": [ ]
}
```

- The same response is sent with HTTP header `x-causal-cut-seq`.
- Errors return HTTP 400 with `{ "ok": false, "error": "…" }`.
- SSE side effects on `GET /api/ui/watch`:
  - `state-sync` for every mutating non-UI verb (not `status`), with `verb`, `origin`, `causalCutSeq`,
    `automatonId`, `currentState`, `stepCount`, `pausedCount`, `at`.
  - `ui-command` for `ui.*` and `canvas.*` verbs (payload includes `args`), so any origin can remotely switch
    tabs, change theme, toast, select states, move canvas nodes, etc.
- `defaultAutId`: most verbs accept `automatonId`. If omitted, the bus uses the **most recently updated**
  automaton (`listAutomatons()[0]`). In parallel work, always pass it explicitly.

## Verb reference

### State and lifecycle

| Verb | Args | Result / notes |
|---|---|---|
| `status` | — | `{active, frames (20), snapshots (10), pausedBreaks (10)}` for the current active automaton |
| `compile` | `name?`, `naturalLanguage` | Compiles NL → new automaton; mirrors state `breakpointTools` (`pause:Bash`, …) into live breakpoint rules |
| `step` | `automatonId?`, `event?`, `targetState?`, `context?` | Steps: chooses a transition by `targetState`, then `event`, else first outgoing edge; returns `automaton`, `frame`, `frames (40)`; rejects if frozen |
| `rewind` | `automatonId?`, `stepIndex` | Time-travels to a step index (0 = initial); returns `automaton`, `frames` |
| `freeze` | `automatonId?` | Sets `frozen=true`; further steps fail with `FROZEN — resume before stepping` |
| `resume` | `automatonId?` | Clears `frozen` |

### Time machine

| Verb | Args | Result / notes |
|---|---|---|
| `snapshot` | `automatonId?`, `branchName?` (default `main`), `note?` | Freezes current state, stores automaton JSON + frame history + SHA-256 `stateHash`; returns `snapshot`, `automaton` |
| `fork` | `snapshotId?` (defaults to newest), `branchName?` | Compiles `<name> [<branch>]`, deterministically replays recorded transitions to the frozen point, saves a parented snapshot, unfreezes and returns the ready `forkedAutomaton`/`branchSnapshot` |
| `replay` | `snapshotId?` (defaults to newest) | Replays in an ephemeral in-memory store, never hijacks the live store; returns `{replay: {ok, stateHashMatch, finalState, expectedState, replayedSteps, durationMs, …}}` |
| `branch.diff` | `snapshotA`, `snapshotB` | `{diff: {branchA, branchB, stateA, stateB, stepDelta, divergedAtStep, identicalHistory}}` |

### Breakpoints, gates and the step queue

| Verb | Args | Result / notes |
|---|---|---|
| `breakpoint.add` | `toolPattern?` (default `^Bash$`), `action?` (`allow/deny/pause/mutate`, default `pause`), `reason?`, `mutatedInput?` | Adds a live breakpoint rule (regex validated); returns `rule` with `ruleId` |
| `breakpoint.toggle` | `automatonId?`, `transitionId` | Toggles a transition breakpoint and rebuilds Mermaid; returns `automaton`, `frames` |
| `step.pause` | `sessionId?`, `toolName?`, `automatonId?`, `stateId?`, `reason?`, `toolInput?`, `stepMode?` (`step-over/step-into/step-out/continue`, default `step-over`) | Parks a non-blocking pause (`status: "paused"`); `stateId` comes from `automatonId`'s current state when provided, otherwise the active automaton's current state |
| `step.pauseAndWait` | same as `step.pause` + `timeoutMs?` (default 25 000), `failClosedOnTimeout?` (default `true`) | Parks the break, broadcasts state-sync, then waits for resolution; returns `{break, timedOut}`; on timeout with fail-closed it resolves as `deny` |
| `step.wait` | `breakId?` (default newest paused), `timeoutMs?`, `failClosedOnTimeout?` | Waits on an already-parked break; returns `{break, timedOut}` |
| `step.resolve` | `breakId?` (default newest paused), `resolution?` (`approve/deny/mutate`), `stepMode?`, `mutatedInput?`, `note?` | Resolves the break; status becomes `approved`/`denied`/`mutated`; `resolutionJson` = `{resolution, stepMode, effectiveInput, note}`; wakes any waiter |
| `step.ingest` | `sessionId?`, `lines: string[]` (NDJSON) | Feeds Claude stream-json frames; records spans and evaluates `control_request(can_use_tool)` against breakpoint rules |

Step modes are recorded on the break and its resolution (`stepMode`), but no harness currently changes its
behavior based on them — inspect this during QA.

### Presets, combos, OMC

| Verb | Args | Result / notes |
|---|---|---|
| `preset.load` | `presetId?` | Compiles a built-in/OMC preset (`moore-machine-b`, `moore-machine-b-1956` alias supported) and mirrors its pause tools; returns `preset`, `automaton`, `frames` |
| `combo.run` | `comboId?` | Runs an OMC combo (`ralph+cdp+hooks`, `team+omx-interop+fork`, `factory+effect-cloner+watchdog`, `claude-first+codex-opencode-port`) and returns its result |
| `omc.catalog.rescan` | `refresh?` (default true) | Rescans the workspace OMC catalog and returns it |

### Diagnostics and adapters

| Verb | Args | Result / notes |
|---|---|---|
| `hook.dryRun` | `command`, `event?` (default `PreToolUse`), `payload?`, `sessionId?` | Spawns a real hook subprocess with a causal cut; returns stdout/exit code/latency/JSON decision |
| `effects.cloneAndScore` | `sessionId?`, `turnIndex?`, `toolName`, `baseInput?`, `candidates: [{branchLabel, inputPatch}]` | Clones an effect frame, scores candidates, returns winner/branches |
| `port.translate` | `target?` (`codex-cli | opencode | antigravity`) | Translates every current breakpoint rule to the target's wire shape |
| `claude.sessions` | — | Returns Claude session metadata (projects/JSONL counts) |
| `harnesses.probe` | `refresh?` | Runs the 6-harness live probe (Claude, Codex, OpenCode, OMC, OMX, OMA) |
| `hooks.audit` | — | Audits workspace hook configs (Claude `.claude/settings.json`, plugin hooks) |
| `cdp.xray` | `url?`, `includeCompact?`, `timeoutMs?` | Runs the live Chrome CDP X-Ray engine |
| `cdp.diff` | `baselineUrl?`, `candidateUrl?`, `timeoutMs?` | Live A/B visual diff |

### UI and canvas commands (broadcast to the UI)

`ui.tab.set {tab}`, `ui.state.select {state?}`, `ui.theme.set {theme?}`, `ui.cmdk.open`, `ui.cmdk.close`,
`ui.toast {message?}`, `ui.focus {target?}`, `ui.omc.filter {filter?}`, `canvas.style.set {style?}`,
`canvas.layout.reset`, `canvas.node.move {…}`, `canvas.connectMode.set {enabled?}`. They never mutate the store;
they are emitted as `ui-command` SSE events for the open Cockpit to apply. Example:
`{"verb":"ui.tab.set","origin":"cli","args":{"tab":"debug"}}`.

## Driving from the CLI

`packages/debugger/debugger-service/cli.ts` posts `{verb, origin:"cli", args}` to `DEBUGGER_BASE_URL`
(default `http://127.0.0.1:4129`) and pretty-prints the JSON response (exit code 1 on failure).

```bash
# from repository root
bun packages/debugger/debugger-service/cli.ts status
bun packages/debugger/debugger-service/cli.ts preset.load --presetId moore-machine-b
bun packages/debugger/debugger-service/cli.ts step --automatonId aut-1234abcd --event 0
bun packages/debugger/debugger-service/cli.ts rewind --automatonId aut-1234abcd --stepIndex 0
bun packages/debugger/debugger-service/cli.ts freeze --automatonId aut-1234abcd
bun packages/debugger/debugger-service/cli.ts snapshot --automatonId aut-1234abcd --branchName main
bun packages/debugger/debugger-service/cli.ts fork --snapshotId frz-1234abcd --branchName exp-a
bun packages/debugger/debugger-service/cli.ts replay --snapshotId frz-1234abcd
bun packages/debugger/debugger-service/cli.ts branch.diff --snapshotA frz-aaaa --snapshotB frz-bbbb
bun packages/debugger/debugger-service/cli.ts breakpoint.add --toolPattern "^Bash$" --action pause --reason "QA gate"
bun packages/debugger/debugger-service/cli.ts step.pause --sessionId qa-a --toolName Bash --reason "manual pause"
bun packages/debugger/debugger-service/cli.ts step.resolve --breakId brk-1234abcd --resolution approve
bun packages/debugger/debugger-service/cli.ts combo.run --comboId ralph+cdp+hooks
```

Parsing rules: `--key value` sets `args.key`; integer-looking values become numbers; a lone `--flag` becomes
`true`. Nested objects/arrays (for example `mutatedInput`, `lines`, `candidates`) cannot be expressed on this
CLI — use the HTTP endpoint for those. Set `DEBUGGER_BASE_URL` to target another port/host.

## Driving over HTTP

Use curl/PowerShell/Bun or any HTTP client. Requests without an `Origin` header (CLI, curl, servers) are allowed;
requests from a browser must carry a loopback `Origin` (`http://127.0.0.1:<port>` or `http://localhost:<port>`)
or receive HTTP 403.

```bash
curl -s -X POST http://127.0.0.1:4129/api/reverse/dispatch \
  -H "content-type: application/json" \
  -d '{"verb":"step","origin":"cli","args":{"automatonId":"aut-1234abcd","event":"0"}}'

# Watch the live SSE stream while another tool drives the machine
curl -N http://127.0.0.1:4129/api/ui/watch
```

## Driving from Claude Code hooks

`packages/debugger/debugger-service/hooks/claude-reverse-hook.mjs` is a dependency-free ESM bridge (works under
`bun` or `node`). Wire it into Claude Code hook config (full JSON in
[Quick Start §3](Quick-Start-QA)).

Environment/flags: `DEBUGGER_BASE_URL` (default `http://127.0.0.1:4129`), `--blocking` or
`DEBUGGER_HOOK_BLOCKING=1`, `--timeout <ms>` or `DEBUGGER_HOOK_TIMEOUT_MS` (default 25 000).

Behavior:

- **`PreToolUse`**
  - Default (non-blocking): `POST /api/reverse/dispatch {verb:"step.pause", origin:"hook", args:{sessionId, toolName, reason, toolInput}}`
    → returns `{"continue":true}` immediately. If the debugger is unreachable, the hook fails **open**.
  - `--blocking`: `step.pauseAndWait` with the timeout → blocks the tool call.
    - `approve` → `{"continue":true,"breakId":"…"}`
    - `mutate` → `{"continue":true,"breakId":"…","updatedInput":{…resolutionJson.effectiveInput}}`
    - `deny` or timeout or HTTP error → `{"continue":false,"breakId":"…","stopReason":"…"}` (fail-closed)
- **Any other hook event** (`PostToolUse`, `SubagentStart`, `SubagentStop`, `Stop`, …): sends
  `{"verb":"step","origin":"hook","args":{"context":{"hookEvent":…,"toolName":…}}}` — advances the active
  automaton (best-effort, 1.5 s timeout), never blocks.

Payload fields it reads from Claude Code stdin JSON: `hook_event_name`/`hookEventName`, `tool_name`/`toolName`/
`toolCall.name`, `session_id`/`conversationId`, `tool_input`/`toolCall.args`.

QA the blocking gate end to end:

1. Start a Claude Code tool call in a project with the `--blocking` hook.
2. `curl -s "http://127.0.0.1:4129/api/step/queue?paused=1"` → note the `breakId` (and `sessionId`, `toolName`,
   `inputJson`).
3. `curl -s -X POST http://127.0.0.1:4129/api/step/resume -H "content-type: application/json" -d '{"breakId":"<id>","resolution":"mutate","mutatedInput":{"dryRun":true}}'`
4. Claude Code receives `continue:true` with the modified `updatedInput`; the break shows `status:"mutated"` and
   `resolutionJson.effectiveInput`.

The legacy hook script does not pass an `automatonId`, so its breaks still record the *active* automaton's state.
For per-session binding use the Letter C harness debug bridge (`harness-debug-bridge.mjs --harness <id>`) or pass
`automatonId` to `step.pause`/`step.pauseAndWait` explicitly. See [Harness Integration](Harness-Integration) and
[Multitasking and Parallel Tasks](Multitasking-and-Parallel-Tasks).

## OpenCode plugin + sidecar

The OpenCode v2 plugin (`~/.config/opencode/plugins/moore-automaton/`) observes `prompt`, completed
`tool.execute.after`, and `experimental.idle` hooks and forwards summarized events to the loopback sidecar on
`http://127.0.0.1:4139`. The sidecar:

- Compiles one automaton per session: `opencode-session:<sanitized sessionID>` with
  `IDLE → ACTIVE` on `prompt`, `ACTIVE → ACTIVE` on `prompt`/`tool`, `ACTIVE → IDLE` on `idle`,
  `ACTIVE → DONE` on `complete`; steps it with an explicit `automatonId` so many sessions can run concurrently.
- Keeps per-session ordered queues (`enqueueSession`) for event processing and screenshot evidence, so sessions
  are independent.
- Captures a screenshot on accepted change events and publishes to the private evidence repo
  (configured by `MOORE_SCREENSHOT_REPO`, unset by default; `MOORE_PUBLISH=local` commits only;
  `MOORE_SCREENSHOTS_DISABLED=1` blocks all capture).
- Raises `debugger` / `troubleshooter` / `prod-support` alerts in `ThreadTriggerState` from a low-frequency poll
  failsafe (`GET /api/thread/state`).

Sidecar API (`:4139`):

| Method & path | Purpose |
|---|---|
| `GET /health` | Queue depth, `pendingBySession`, `oldestPendingAgeMs`, screenshot flags |
| `GET /api/status` | Session models, queue metrics, open alerts |
| `GET /api/thread/state` | Full `ThreadTriggerState` including alerts |
| `POST /api/thread/trigger` | Record an external trigger (`deploy.*`, `prod.*`, `service.*`, `health.*`, `infra.*`, `session.stalled*`, `tool.error*`, `debug.*`) |
| `POST /api/thread/alert/resolve` | Resolve an alert after evidence is recorded |
| `POST /api/opencode/event` | Inject an OpenCode-shaped event (`type`, `sessionID`, `tool`, …) |
| `POST /api/capture` | Manual capture (`{sessionID, reason?, mode?}`; `moore | desktop | both`; desktop requires `MOORE_DESKTOP_FALLBACK=1`) |
| `POST /api/moore/dispatch` | Proxy any reverse verb to the debugger |
| `POST /api/opencode/drive` | `{sessionID, verb, args}` — proxies to the debugger and auto-injects that session's `automatonId` |

Plugin/sidecar environment: `MOORE_OPENCODE_DISABLED=1`, `MOORE_SIDECAR_URL`, `MOORE_SIDECAR_PORT` (4139),
`MOORE_SIDECAR_AUTOSTART`, `MOORE_BASE_URL` (4129), `MOORE_SCREENSHOT_URL`, `MOORE_CAPTURE_MODE` (`moore`),
`MOORE_DATA_DIR` (`~/.local/share/opencode/moore-automaton`), `MOORE_SCREENSHOT_REPO`, `MOORE_PUBLISH`,
`MOORE_PLAYWRIGHT_MODULE`, `MOORE_CHROME_PATH`, `MOORE_WATCHDOG_POLL_MS`, `MOORE_WATCHDOG_STALL_MS`.

## Claude stream-json step debugger

Separate from the hook bridge, the debugger understands Claude Code stream-json frames.

- **Rules**: `GET/POST /api/breakpoints` (`{toolPattern, action: allow|deny|pause|mutate, reason, mutatedInput?,
  enabled?}`). Patterns are regexes validated on add; the **newest enabled rule whose pattern matches the tool
  name wins** (rules are ordered newest first).
- **Ingest**: `POST /api/step/ingest {sessionId, lines: [one JSON frame per line]}`. Parses `assistant`/`user`
  turns, `tool_use`, `stream_event`, `system`; for each `control_request` with `request.subtype === "can_use_tool"`
  it evaluates rules and returns `controlResponses`:

| Rule action | Response behavior | `pausedForStep` | Other |
|---|---|---|---|
| no match / `allow` | `allow` | false | — |
| `deny` | `deny` | false | `message` with rule id/reason |
| `pause` | `deny` | true | `message` marked paused for live step inspection |
| `mutate` | `allow` | false | `updatedInput` = original input merged with rule `mutatedInput` |

Responses are wrapped with `debuggerMeta` (`ruleId`, `causalCutSeq`, `pausedForStep`). Spans are persisted and
readable via `GET /api/step/spans?sessionId=…&limit=…`.

Example ingest line:

```json
{"type":"control_request","request_id":"req-1","request":{"subtype":"can_use_tool","tool_name":"Bash","input":{"command":"git status"}}}
```

The Cockpit **Hooks & BP** tab has a **Test stream-json Ingest** button that sends a sample `Bash` control
request and a **Port →** button set for translating rules.

## Port-at-boundary translation (using it beside Codex, OpenCode, Antigravity)

`POST /api/port/translate {target, rule}` (or reverse verb `port.translate` for all rules) converts a canonical
breakpoint rule into a target wire shape:

| Target | Protocol label | Output shape |
|---|---|---|
| `codex-cli` | `codex-app-server-jsonrpc-v2` | `interceptMethod`: `item/commandExecution/requestApproval` (for Bash/exec/shell) or `item/fileChange/requestApproval`; `decision`: `approved` for allow/mutate else `denied`; `reason`, `ruleId` |
| `opencode` | `opencode-plugin-and-sse` | `pluginHook`: `permission.ask` (pause) or `tool.execute.before`; `sseEventFilter`: `["permission.asked","file.edited","message.part.delta"]`; `decision`: `reject`/`ask`/`allow`; `toolPattern`, `reason`, `ruleId` |
| `antigravity` | `antigravity-mcp-app` | `resourceUri`: `ui://cdp-visual-debugger/app.html`; `toolPattern`, `action`, `reason`, `ruleId` |

This is a **translator**, not an installer: the shapes tell you which JSON-RPC method / plugin hook / MCP app
resource to wire into that tool. For any tool not listed, call `/api/reverse/dispatch` directly from its hook or
permission handler — every tool that can run a command on a tool call can drive the debugger.

## Harness debug event API and bridge (Letter C)

Every supported harness now has a debug adapter that compiles a **per-session automaton** from a template and maps the
harness's own event names onto it. This is the preferred reverse-driving path for harnesses other than OpenCode.

- `GET /api/harnesses/debug/adapters` returns every adapter: `harnessId`, `family`, `title`, `kind`, `automatic`
  (true for OpenCode plugin/sidecar), `eventMappings` (`hookEvent` → `canonicalEvent`, `gate`, aliases), `gating`
  (`events`, `protocol`, `failClosed`, `defaultTimeoutMs`), `install` (`settingsFile`, `snippet`, `steps`),
  `breakpointPort`, `capabilities` and the session `template` (states/transitions).
- `GET /api/harnesses/:id/debug/adapter` returns one adapter (404 if unknown).
- `GET /api/harnesses/debug/sessions` lists the `harness-session:<harnessId>:<sessionId>` automatons.
- `POST /api/harnesses/debug/attach {harnessId, sessionId?}` compiles or reuses the session automaton and returns the
  adapter and instructions.
- `POST /api/harnesses/debug/event {harnessId, sessionId?, event, toolName?, toolInput?, blocking?, pause?,
  timeoutMs?, reason?, stepMode?, payload?}`:
  - resolves/creates the session automaton (`harness-session:<harnessId>:<sanitizedSessionId>`);
  - maps `event` through the adapter and advances **that automaton** if the state has a transition for the mapped
    canonical event (unknown/unmapped events are ignored, never a fallback edge);
  - for gate events with `blocking:true`, calls `step.pauseAndWait` with that session's `automatonId` and returns
    `decision` (`approve` → `{continue:true, breakId}`; `mutate` → `{continue:true, breakId, updatedInput}`;
    `deny`/timeout → `{continue:false, breakId, stopReason}`, fail-closed);
  - with `pause:true` (non-blocking) parks the gate and returns `{continue:true, breakId}`;
  - returns `automaton`, `automatonId`, `created`, `mappedEvent`, `stepped`, `frame`, `gate`, `break`, `decision`.

### `harness-debug-bridge.mjs`

`packages/debugger/debugger-service/hooks/harness-debug-bridge.mjs` is a zero-dependency hook command for any harness:

```text
bun <repo>/packages/debugger/debugger-service/hooks/harness-debug-bridge.mjs --harness <harnessId> [--blocking] [--pause] [--timeout <ms>]
```

- Reads a JSON hook payload from stdin. Recognizes Claude/Codex/Antigravity fields
  (`hook_event_name`, `tool_name`, `session_id`, `tool_input`) and OMA envelopes (`kind`, `sid`, `payload`).
- Posts to `/api/harnesses/debug/event` with `blocking`/`pause`/`timeoutMs` (`DEBUGGER_BASE_URL` overrides the base).
- Outputs one JSON line: the `decision` when blocking/pause, otherwise `{"continue":true}`. Non-blocking fails open
  if the debugger is unreachable; blocking fails closed (`{"continue":false,"stopReason":"…"}`).
- Install snippets per harness (Claude `.claude/settings.json`, Codex `.codex/hooks.json` + `[features] hooks = true`,
  Antigravity `~/.agents/hooks.json`, OMA envelope usage) are returned by `GET /api/harnesses/debug/adapters`.

Example blocking gate through the bridge (Claude Code-shaped payload):

```bash
printf '%s' '{"hook_event_name":"PreToolUse","session_id":"ses-1","tool_name":"Bash","tool_input":{"command":"echo hi"}}' \
  | bun packages/debugger/debugger-service/hooks/harness-debug-bridge.mjs --harness claude-code-tui --blocking --timeout 25000
```

While it waits: `GET /api/step/queue?paused=1` → `POST /api/step/resume {breakId, resolution:"mutate",
mutatedInput:{dryRun:true}}` → the bridge prints the `updatedInput` decision and the break shows
`stateId` from the session automaton (not the global active automaton).

## Interactive step queue details

`PendingStepBreak`: `breakId`, `sessionId`, `toolName`, `stateId`, `reason`, `inputJson`, `status`
(`paused | approved | denied | mutated`), `stepMode`, `resolutionJson`, `createdAt`, `resolvedAt`.

- `POST /api/step/pause` → reverse verb `step.pause`; returns the parked break (HTTP 201 via route).
- `GET /api/step/queue?paused=1` → paused breaks only (otherwise recent breaks, limit 40).
- `POST /api/step/resume` → reverse verb `step.resolve`; if `breakId` is omitted it resolves the newest paused
  break — safe only when a single break exists.
- `step.pauseAndWait` broadcasts a `state-sync` **before** blocking so the UI sees the parked break.
- Timeouts clamp to 50–300 000 ms; default wait in the reverse driver is 25 000 ms; `failClosedOnTimeout`
  defaults to true (the break is resolved `deny` and waiters wake with `timedOut:true`).
- The Cockpit has no visual queue/review panel yet; use the API/CLI (see
  [Roadmap and What to Change](Roadmap-and-What-to-Change)).

## Stealth mode (Letter D)

Stealth mode hides the reverse IDE/debugging control path from the attached harness:

- **Toggle / read**
  - `GET /api/stealth` → `{ok:true, stealth:{enabled, updatedAt}}`
  - `POST /api/stealth {"enabled":true|false}` (loopback origin) → dispatches `stealth.enable` / `stealth.disable`
  - reverse verbs `stealth.status`, `stealth.enable`, `stealth.disable`; CLI `bun packages/debugger/debugger-service/cli.ts stealth.enable`
  - State is persisted in SQLite (`debugger_settings`, key `stealth_mode`) and survives restarts. Every reverse
    response now includes `stealth: {enabled, updatedAt}`.
- **Behavior while enabled**
  - Blocking gate verbs (`step.pauseAndWait`, `step.wait`) do not suspend: they park the break (`status:"paused"`)
    and return immediately with `background:true`, `timedOut:false` and the user-facing warning
    `Stealth mode active: breakpoints record in the background and do not suspend the tool; approve/deny/mutate cannot affect an already-continued call.`
  - Harness debug events with `blocking:true`/`pause:true` return immediately too; `decision` is
    `{continue:true, background:true, breakId, warning}` and the break stays parked for later review.
  - Resolving a parked break later records `approved`/`denied`/`mutated` in the queue; it cannot retroactively
    stop or mutate the tool call that already continued. Use resolution outcomes as review evidence or for gating
    future calls.
  - `harness-debug-bridge.mjs` and `claude-reverse-hook.mjs` print exactly `{"continue":true}` when the server
    reports stealth enabled (no `breakId`, `stopReason`, `updatedInput` or warning) and exit without blocking.
  - `--stealth` flag or `MOORE_STEALTH=1` forces the same bare output and fail-open behavior even if the debugger is
    unreachable or stealth is not enabled server-side (use in stealth hook configs).
  - OpenCode sidecar: steps session automata as usual, but skips screenshot capture, evidence publishing and state
    capture records while stealth is enabled; event results report `stealth:true, skippedCapture:true`.
- **Threat model / limits** — stealth suppresses the harness-observable control channel (blocking/pause timing, hook
  JSON output, gate decisions/mutations, warnings) and disables OpenCode evidence capture. It cannot make localhost
  listeners (`:4129`, `:4139`), local processes, or hook/plugin configuration files invisible to an agent with full
  OS-level access. The provider-detection proof for monitoring/reverse state belongs to the Simple/stealth letter (J).
- **QA** — enable stealth, run a blocking hook/gate, confirm it returns immediately with stdout exactly
  `{"continue":true}` and a paused break in `/api/step/queue?paused=1`; disable stealth and confirm blocking returns.

## Slash breakpoints (second C)

Use `/breakpoint` in a prompt, or call `POST /api/breakpoints/command` / reverse verb `breakpoint.slash`:

```text
/breakpoint                         pause before the next tool call
/breakpoint Bash pause before shell break on Bash and wait
/breakpoint deny Write halt write    stop Write calls
/breakpoint mutate Edit {"file":"safe.ts"} rewrite
/breakpoint list
/breakpoint clear
```

Aliases are `/break`, `/bp`, and `/breakpoints`. Tool tokens are exact tool names (`Bash` → `^Bash$`), `all`/`*` (`.*`), or regexes. Slash rules are persisted in `breakpoint_rules` with `source:"slash"` and exposed by `GET /api/breakpoints`.

- **Normal mode:** a matched `pause` rule suspends when the hook is blocking (the break waits in `/api/step/queue?paused=1` and resolves via `/api/step/resume`), or parks a break in non-blocking mode. `deny` stops the call; `mutate` rewrites `toolInput`; `allow` leaves the call alone.
- **Stealth mode:** matched breakpoints park in the background and return immediately with `background:true` and `Stealth mode active: ...`; the tool continues until the user resolves/finishes, and later resolution is evidence only.
- **Hooks:** `harness-debug-bridge.mjs` and `claude-reverse-hook.mjs` forward prompt text containing a slash breakpoint to `/api/breakpoints/command`; the OpenCode sidecar forwards `prompt` event text as well. Tools with custom slash commands can map `/breakpoint` to the same HTTP endpoint; tools without slash commands are covered by prompt interception in the hooks.

## Redefine the machine at breakpoints (second D)

While a break is paused (including a stealth background break), redefine the automaton in place:

```bash
curl -s -X POST http://127.0.0.1:4129/api/breakpoints/redefine -H "content-type: application/json" \
  -d '{"breakId":"brk-...","definition":{"name":"Structured Moore Machine","machineKind":"moore","states":[{"id":"Q1","kind":"initial","output":"0"},{"id":"Q2","kind":"normal","output":"0"},{"id":"Q3","kind":"accept","output":"1"}],"transitions":[{"from":"Q1","to":"Q2","event":"1"},{"from":"Q2","to":"Q3","event":"complete"}]},"entryState":"Q2"}'
```

- APIs: `POST /api/breakpoints/redefine` or reverse verb `breakpoint.redefine`. Supply `breakId`, or `automatonId` / `sessionId` to target a paused break; supply an enumerated `definition` or `scxml`.
- Preserves the automaton id, creation time, step count, history frames, and frozen flag. The new current state is `entryState` if supplied (validated), otherwise the old `currentState` if it still exists, otherwise the new initial state.
- Paused breaks now carry `automatonId`; all paused breaks for the redefined automaton are updated to the new entry state and remain paused until resolved.
- Validation uses the same enumerated options as `compile-definition`; free-form names/ids/kinds/events are rejected. No paused break or an invalid definition returns HTTP 400 without changing the automaton.
- Stealth mode: redefining a background-parked break works immediately; the break stays parked with its new state and the tool remains continued in the background.

## Fork orchestration (Letter F)

Forks are registered from `forkFromSnapshot` and can be listed, selected, operated, compared, and traced by lineage:

```bash
curl -s http://127.0.0.1:4129/api/forks
curl -s -X POST http://127.0.0.1:4129/api/forks -H "content-type: application/json" \
  -d '{"snapshotId":"frz-...","branchName":"alt-a"}'
curl -s -X POST http://127.0.0.1:4129/api/forks/operate -H "content-type: application/json" \
  -d '{"forkId":"fork-...","action":"step","event":"complete"}'
curl -s -X POST http://127.0.0.1:4129/api/forks/select -H "content-type: application/json" -d '{"branchName":"alt-a"}'
curl -s -X POST http://127.0.0.1:4129/api/forks/diff -H "content-type: application/json" \
  -d '{"forkA":"fork-...","forkB":"fork-..."}'
```

- **Registry:** `automaton_forks` stores `forkId`, `automatonId`, `parentForkId`, `parentSnapshotId`, `branchName`, `rootAutomatonId`, `active`, timestamps. Existing `fork` verb also registers and selects a fork.
- **Routes:** `GET /api/forks`; `POST /api/forks` (`snapshotId`, `branchName`, `activate?`); `POST /api/forks/select`; `POST /api/forks/lineage`; `POST /api/forks/operate` with `action` `step|freeze|snapshot|resume|rewind`; `POST /api/forks/diff`.
- **Verbs:** `fork.list`, `fork.create`, `fork.select`, `fork.step`, `fork.freeze`, `fork.snapshot`, `fork.resume`, `fork.rewind`, `fork.diff`, `fork.lineage`. Fork references accept `forkId`, `automatonId`, or `branchName`; omitted refs use the active fork.
- **Comparison:** `fork.diff` compares live fork states and frame histories (diverged step, step delta, identical history) and returns both fork records; legacy snapshot diff remains available via `snapshotA`/`snapshotB` or `branch.diff`.
- **Lineage:** `parentForkId` chains forks created from a fork snapshot; `lineage` returns root → leaf records. The active fork is persisted and listed first; operating a fork does not require selecting it first.

## State imaging (Letter H first)

State images are immutable, content-addressed snapshots of an automaton's config, current state, and frames, with git/container-like layers:

```bash
curl -s -X POST http://127.0.0.1:4129/api/images -H "content-type: application/json" \
  -d '{"automatonId":"aut-...","note":"checkpoint"}'
curl -s http://127.0.0.1:4129/api/images
curl -s -X POST http://127.0.0.1:4129/api/images/inspect -H "content-type: application/json" -d '{"imageId":"img-..."}'
curl -s -X POST http://127.0.0.1:4129/api/images/reload -H "content-type: application/json" \
  -d '{"imageId":"img-...","mode":"in-place"}'
curl -s -X POST http://127.0.0.1:4129/api/images/export -H "content-type: application/json" -d '{"imageId":"img-..."}'
```

- **Content addressing:** three layers — `config` (definition), `state` (currentState/stepCount/frozen), `frames` (history) — each with a `sha256:` digest; the image digest hashes the layer digests and yields `img-<12 hex>`. Identical content dedupes (`created:false`).
- **Operations:** create from a live automaton; list/inspect with verification (`verified`, computed vs declared digest); export/import (tampered payload fails digest check); reload `mode:"in-place"` (same automaton id, replaces frames, previousAutomaton returned) or `mode:"new"` (new automaton id with frames remapped); `preserveFrozen` restores the image's frozen flag (default reloads unfrozen).
- **Routes/verbs:** `GET/POST /api/images`, `POST /api/images/inspect|export|import|reload`; reverse verbs `image.create`, `image.list`, `image.inspect`, `image.export`, `image.import`, `image.reload`.
- **Store:** `StateImageStore` tables `state_images` and `state_image_layers`; `AutomatonDebuggerStore.loadAutomatonImage` restores exact compiled structure without NL recompilation.

## C4 levels + hooks/MCP (Letter G)

Navigate the hierarchy top-down or bottom-up 1:1 (`context → harness → session → automaton → state`) with concept swapping between harness terms and C4 terms:

```bash
curl -s http://127.0.0.1:4129/api/c4/levels
curl -s http://127.0.0.1:4129/api/c4/tree
curl -s -X POST http://127.0.0.1:4129/api/c4/navigate -H "content-type: application/json" \
  -d '{"nodeId":"c4:context:claude","direction":"down","childId":"c4:harness:claude-code-tui"}'
```

- **Levels:** `context` (C4 System Context; orchestrator/ecosystem), `harness` (Container; CLI/TUI/Desktop runtime), `session` (Component; live session), `automaton` (Component; state machine), `state` (Code; state/transition/tool gate). Each level descriptor includes `harnessEquivalent`, `c4Equivalent`, `up`, and `down`.
- **Tree:** contexts include Oh My OpenAgent, OpenCode, Claude Code, Codex, Antigravity, OpenClaw and Hermes (explicit `extension-slot` nodes with `connected:false` until live), plus Local/Other; harnesses include every debug adapter and live session automatons; session → automaton → state nodes carry ids, current state, metadata, and focused child summaries (`GET /api/c4/tree?nodeId=...`).
- **Navigate:** `POST /api/c4/navigate {nodeId, direction:"up"|"down", childId?}` returns `moved`, `from`, `node`, `path`, `conceptSwap`, `levels`, `counts`; at top/bottom it stays put with `moved:false`. Reverse verbs: `c4.levels`, `c4.tree`, `c4.navigate`.
- **Minimal MCP server:** `packages/debugger/debugger-service/hooks/moore-c4-mcp.mjs` speaks MCP stdio JSON-RPC (`initialize`, `tools/list`, `tools/call`, `ping`) and exposes `moore_c4_levels`, `moore_c4_tree`, `moore_c4_navigate`, `moore_hook_event`, and `moore_reverse_dispatch` against `DEBUGGER_BASE_URL` (default `:4129`). Agent-manifest quick commands include `c4Levels`, `c4Tree`, `c4Navigate`, and `c4McpServer`.

## Simple mode + non-detection proof (Letter J)

Simple mode is the learning/usage surface: minimal core functionality, stealth enabled by default, and a live proof that the provider cannot observe monitoring or reverse-state control.

```bash
curl -s http://127.0.0.1:4129/api/simple-mode
curl -s -X POST http://127.0.0.1:4129/api/simple-mode -H "content-type: application/json" -d '{"enabled":true}'
curl -s -X POST http://127.0.0.1:4129/api/simple-mode/proof
curl -s -X POST http://127.0.0.1:4129/api/simple-mode -H "content-type: application/json" -d '{"enabled":false}'
```

- **Toggle:** persisted `simple_mode` (debugger_settings). Enabling sets stealth true and remembers the previous stealth flag; disabling restores it. Payload includes a View-menu descriptor (`view.simple-mode`, label `Simple Mode`, checked state, `POST /api/simple-mode`). Reverse verbs: `simpleMode.status`, `simpleMode.enable`, `simpleMode.disable`, `simpleMode.proof`; every reverse response includes `simpleMode`.
- **Core vs advanced:** `coreFeatures` are status, compile-definition, step, freeze/resume, rewind, step-queue, snapshots, stealth, simple-mode, proof; `hiddenFeatures` are forks, state-images, c4-levels, omc-combos, cdp-xray, batch-omc; `quickActions` lists status/step/pause/proof.
- **Non-detection proof:** `POST /api/simple-mode/proof` parks a live proof break, checks stealth is enabled, verifies the provider-visible hook output is exactly `{"continue":true}` with zero leaked control fields (`breakId`, `stopReason`, `updatedInput`), cleans the break up, and returns per-check results + `threatModel`. Joining against a quiet monitor: the proof also fails when simple mode or stealth is off.
- **Threat model:** harness-visible output contains only `continue:true`; breaks, warnings, stop reasons, and mutations stay local. Agents with OS-level access can still inspect localhost ports/configs; see Security notes.
- **View menu:** the descriptor is exposed by the API and agent manifest (`simpleModeStatus|Enable|Disable|Proof`) so a shell View menu can bind the toggle without touching frozen Golden UI regions.

## Record / pause / debug / run icon controls (Letter K)

Four header icon controls sit beside the command palette in the Cockpit and are backed by the control-icons API:

- `●` **Record** (`btn-icon-record`, `control.record`): toggles recording; stopping creates a state-image checkpoint from the active automaton (`source:"record-icon"`, note `Recording stopped`).
- `⏸` **Pause** (`btn-icon-pause`, `control.pause`): freezes the active automaton so it cannot step until Run.
- `⚑` **Debug** (`btn-icon-debug`, `control.debug`): focuses the Debug tab and returns breakpoint/paused counts.
- `▶` **Run** (`btn-icon-run`, `control.run`): resumes a frozen automaton and approves the next paused break, if any.

API: `GET /api/control-icons` returns icon descriptors (`id`, `label`, `glyph`, `icon`, `title`, `action`, `shortcut`, `description`) plus recording/active/paused status; `POST /api/control-icons/action {action:"record"|"pause"|"debug"|"run"|"status"}` dispatches the action. Reverse verbs: `control.icons`, `control.status`, `control.record`, `control.pause`, `control.debug`, `control.run`; agent-manifest quick commands `controlIcons`, `controlRecord`, `controlPause`, `controlDebug`, `controlRun`.

## Security and operational notes

- The debugger binds `127.0.0.1:4129` by default (`DEBUGGER_HOST`/`DEBUGGER_PORT`) and the sidecar `127.0.0.1:4139`.
- Browser `POST`s with a non-loopback `Origin` are rejected (`403`); GET CORS is loopback-aware. There is no
  authentication on the localhost API — do not expose the ports beyond loopback.
- `origin` is a label, not an authorization boundary.
- Hooks in blocking mode fail closed; test the timeout during QA.
- Data lives in `packages/debugger/debugger-service/data/debugger.sqlite`; back it up before destructive tests.
