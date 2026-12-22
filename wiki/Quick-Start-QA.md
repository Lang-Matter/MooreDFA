# Quick Start: QA with Reverse Driving

This is the fastest path from zero to using Moore Automata **alongside other agentic coding tools** while
QA-ing the reverse IDE feature. Every command below targets the deployed build on this PC (`:4129` debugger,
`:4139` sidecar). Run commands from your repository root (`<repo-root>`) unless noted.

## 0. Confirm what is running

```bash
curl -s http://127.0.0.1:4129/api/health
curl -s http://127.0.0.1:4139/health
```

Both should return `"ok":true`. If not, see [Troubleshooting](Troubleshooting).

Open one of the two UIs:

- **OpenCode Desktop (Rune)**: side panel → **Moore Automata** tab. Tabs: **Moore** (canvas), **Remote Web**
  (full cockpit), **Harnesses** (detected tools + capabilities + Attach), **Builder** (select-only authoring).
  Header has **Attach**, Online pill, **Reload**, **Open in new tab**, and the section buttons
  **Review**, **Orchestrators**, **Terminal**.
- **Browser**: `http://127.0.0.1:4129/` (Cockpit). Use `http://127.0.0.1:4129/?embed=canvas-stage` for just the
  canvas stage.

## 1. Load and step a machine (60 seconds)

The Cockpit preset chip and the CLI / OMC catalog expose the same Moore Machine B definition (`moore-machine-b`).
It starts at **Q4**, transitions `Q4 → Q2` on `0` and `1`, `Q1 → Q2` on `0`, `Q1 → Q3` on `1`, `Q2 → Q1` on `0`,
`Q2 → Q3` on `1`, `Q3 → Q1` on `0`, `Q3 → Q2` on `1`, and accepts **Q2** (the only state with output `1`).

- **Cockpit chip — Moore Machine B (1956)** (`data-testid` `preset-moore-machine-b`): clicking it loads the preset
  via `POST /api/omc/load-preset {"presetId":"moore-machine-b"}` (or compiles the identical built-in
  natural-language definition before the OMC catalog finishes loading). The same preset also appears as a card in
  the **OMC Parity** tab (full name **Moore Machine B (1956 Classic)**, **Load Automaton** button). The compiled
  state order is `Q4, Q1, Q2, Q3`, so the Cockpit's `q` labels map `Q4 → q1`, `Q1 → q2`, `Q2 → q3`, `Q3 → q4`:
  the header pill starts at `q1 · Q4`, the canvas shows Moore outputs `q1 ; 0`, `q2 ; 0`, `q3 ; 1`, `q4 ; 0`, and the outgoing
  event chips at `Q4` are `0 → Q2` and `1 → Q2`. Clicking **Step** with no event follows the first outgoing
  transition (`0 → Q2`), so the header pill becomes `q3 · Q2` (accept state, output `1`; outgoing chips
  `0 → Q1`, `1 → Q3`).
- **CLI / OMC catalog — `moore-machine-b`** (name **Moore Machine B (1956 Classic)**, alias
  `moore-machine-b-1956` accepted by `preset.load`): compiles the exact same definition, so
  `preset.load --presetId moore-machine-b` produces the same `Q4` start / `Q2` accept automaton and
  `step --event 0` moves `Q4 → Q2`.

Try the chip path in the UI:

1. In the Cockpit or **Remote Web** tab, click the **Moore Machine B (1956)** preset chip (or any OMC preset chip).
   The automaton loads and becomes active; the canvas shows states/edges and Moore outputs
   (`q1 ; 0`, `q2 ; 0`, `q3 ; 1`, `q4 ; 0`).
2. Click **Step** (or press `Space`) or click an **Outgoing Event** chip (`0 → Q2`, `1 → Q2`); watch the header
   state pill (`q1 · Q4` → `q3 · Q2`), step counter, transition table and Moore output table update.
3. Click **Back**, **Reset** (`R`), or any **Time-Travel** chip to rewind.
4. Click **Freeze (F)**; **Step** becomes disabled and the button reads **Resume (F)**; click it to continue.

From the terminal, use the reverse-driver CLI (same command bus as the UI):

```bash
# Load a preset and inspect the active automaton
bun packages/debugger/debugger-service/cli.ts preset.load --presetId moore-machine-b
bun packages/debugger/debugger-service/cli.ts status

# Capture the active automaton id (bash)
AUT=$(curl -s http://127.0.0.1:4129/api/automaton/list | bun -e 'const d = await Bun.stdin.json(); console.log(d.active.automatonId)')

# Step with the Moore Machine B input symbol 0 (Q4 -> Q2)
bun packages/debugger/debugger-service/cli.ts step --automatonId "$AUT" --event 0
```

In PowerShell:

```powershell
$AUT = (Invoke-RestMethod http://127.0.0.1:4129/api/automaton/list).active.automatonId
bun packages/debugger/debugger-service/cli.ts step --automatonId $AUT --event 0
```

The response includes `automaton.currentState`, `frame`, `frames`, `origin`, `causalCutSeq` and
`x-causal-cut-seq` in the HTTP header. The UI updates over Server-Sent Events (`GET /api/ui/watch`).

## 2. Pause, gate and resolve a tool call

This is the core QA loop for the reverse IDE. Breakpoints come in two layers:

- **Automaton breakpoints**: click a transition's edge pill in the canvas (or click a cell's `●` marker) to toggle
  it, or compile a state with a **pause** output (`pause:Bash`) / state breakpoint tools. Stepping through it
  sets `frame.breakpointHit: true`.
- **Live step queue (for other tools)**: park a breakpoint from a hook, a script, the UI or an agent, then
  approve, deny or mutate it from outside the harness.

```bash
# Park a breakpoint for a session/tool call (non-blocking; returns a breakId)
curl -s -X POST http://127.0.0.1:4129/api/step/pause \
  -H "content-type: application/json" \
  -d '{"sessionId":"qa-1","toolName":"Bash","reason":"QA gate","toolInput":{"command":"rm -rf /tmp/demo"}}'

# See paused breaks
curl -s "http://127.0.0.1:4129/api/step/queue?paused=1"

# Approve, deny or mutate by breakId
curl -s -X POST http://127.0.0.1:4129/api/step/resume \
  -H "content-type: application/json" \
  -d '{"breakId":"<breakId>","resolution":"approve"}'

curl -s -X POST http://127.0.0.1:4129/api/step/resume \
  -H "content-type: application/json" \
  -d '{"breakId":"<breakId>","resolution":"mutate","mutatedInput":{"dryRun":true}}'
```

`resolution` is `approve`, `deny` or `mutate`; optional `stepMode` is `step-over`, `step-into`, `step-out` or
`continue` (currently recorded on the break, not interpreted by a harness). `mutate` triggers
`resolutionJson.effectiveInput` for blocking hooks.

## 3. Gate a real Claude Code tool call (blocking hook)

The Claude Code hook bridge (`packages/debugger/debugger-service/hooks/claude-reverse-hook.mjs`) forwards
`PreToolUse`, `PostToolUse`, `Stop` and other hook events into `POST /api/reverse/dispatch`. Add it to your
Claude Code settings (for example `.claude/settings.json` in a test project):

```json
{
  "hooks": {
    "PreToolUse": [
      {
        "matcher": "Bash|Edit|Write|Task",
        "hooks": [
          {
            "type": "command",
            "command": "bun <repo-root>/packages/debugger/debugger-service/hooks/claude-reverse-hook.mjs --blocking --timeout 25000"
          }
        ]
      }
    ],
    "PostToolUse": [
      {
        "hooks": [
          {
            "type": "command",
            "command": "bun <repo-root>/packages/debugger/debugger-service/hooks/claude-reverse-hook.mjs"
          }
        ]
      }
    ],
    "Stop": [
      {
        "hooks": [
          {
            "type": "command",
            "command": "bun <repo-root>/packages/debugger/debugger-service/hooks/claude-reverse-hook.mjs"
          }
        ]
      }
    ]
  }
}
```

What happens on a `PreToolUse` event:

| Mode | Hook verb | Behavior | Output to Claude Code |
|---|---|---|---|
| Default (no `--blocking`) | `step.pause` | Parks a pause record, returns immediately; fails **open** if the debugger is offline | `{"continue":true}` |
| `--blocking` or `DEBUGGER_HOOK_BLOCKING=1` | `step.pauseAndWait` | Blocks the tool call until resolved or timeout (default 25 s, `--timeout ms` / `DEBUGGER_HOOK_TIMEOUT_MS`); fails **closed** on deny/timeout/error | approve → `{"continue":true}`; mutate → `{"continue":true,"updatedInput":{…}}`; deny/timeout → `{"continue":false,"stopReason":"…"}` |

While the hook is blocked, open the **Hooks & BP** tab or `GET /api/step/queue?paused=1`, then resolve with
`POST /api/step/resume` (or the reverse verb `step.resolve`). Non-`PreToolUse` hook events dispatch the
`step` verb with context `{ hookEvent, toolName }`; they do not block.

### Wire any harness with the debug adapters (Letter C)

`harness-debug-bridge.mjs` works as a hook command for any supported harness and compiles a per-session automaton
automatically:

- `GET /api/harnesses/debug/adapters` lists each adapter's event map, gating events, install snippet (`settingsFile`)
  and session template. Claude Code/Codex/Antigravity: put the adapter's `install.snippet` in the listed settings file
  with the bridge command (`--blocking` on `PreToolUse`). OMA: pipe `{kind, sid, payload}` envelopes to the bridge
  with `--harness oh-my-openagent`. OpenCode is already automatic.
- Check sessions with `GET /api/harnesses/debug/sessions`; automata are named
  `harness-session:<harnessId>:<sessionId>` and pauses stamp that automaton's state.
- Test the bridge by hand (blocking gate; resolve it from another shell with `/api/step/queue?paused=1` +
  `/api/step/resume`):

```bash
printf '%s' '{"hook_event_name":"PreToolUse","session_id":"qa-2","tool_name":"Bash","tool_input":{"command":"echo hi"}}' \
  | bun packages/debugger/debugger-service/hooks/harness-debug-bridge.mjs --harness claude-code-tui --blocking --timeout 25000
```

See [Harness Integration](Harness-Integration) and [Reverse Driving](Reverse-Driving).

## 4. Use it beside OpenCode (automatic per-session modeling)

The installed OpenCode v2 plugin + sidecar already observe OpenCode sessions without manual hooks:

- Plugin forwards `prompt`, completed `tool.execute.after` and `experimental.idle` events to the sidecar on
  `:4139`.
- The sidecar compiles one automaton per OpenCode session named `opencode-session:<sessionID>` and steps it:
  `IDLE → ACTIVE` on `prompt`, `ACTIVE → ACTIVE` on `tool`, `ACTIVE → IDLE` on `idle`, `ACTIVE → DONE` on
  `complete`.
- Every accepted change event captures evidence and publishes it to the private evidence repo
  (configured by `MOORE_SCREENSHOT_REPO`, unset by default). Set
  `MOORE_SCREENSHOTS_DISABLED=1` to block all capture; `MOORE_OPENCODE_DISABLED=1` disables the plugin hooks.
- Drive a session's own automaton from anywhere:

```bash
curl -s -X POST http://127.0.0.1:4139/api/opencode/drive \
  -H "content-type: application/json" \
  -d '{"sessionID":"ses_abc","verb":"snapshot","args":{"branchName":"before-refactor"}}'
```

The sidecar injects that session's `automatonId` for you. `GET :4139/api/status` shows session models and queue
metrics; `GET :4139/api/thread/state` shows the trigger-first watchdog state.

## 5. Freeze, snapshot, fork, replay and diff (time machine)

```bash
# Freeze the current state and record a snapshot (snapshot also freezes)
bun packages/debugger/debugger-service/cli.ts snapshot --automatonId "$AUT" --branchName qa-base
curl -s http://127.0.0.1:4129/api/automaton/branches

# Fork a new automaton branch from a snapshot (replays the same history)
bun packages/debugger/debugger-service/cli.ts fork --snapshotId <snapshotId> --branchName qa-exp-a

# Step the fork independently (use its own automatonId from /api/automaton/list)

# Deterministic replay check (ephemeral; never hijacks the live store)
bun packages/debugger/debugger-service/cli.ts replay --snapshotId <snapshotId>

# Compare two branches/snapshots
bun packages/debugger/debugger-service/cli.ts branch.diff --snapshotA <snapshotA> --snapshotB <snapshotB>
```

A successful replay returns `stateHashMatch: true` and the expected final state. Branch diff reports
`identicalHistory` and the first `divergedAtStep`.

## 6. SCXML and enumerated authoring

- **Author in the UI**: structured controls only (no free-text state machine input). In the Cockpit bar choose
  machine kind, state candidate, kind and output → **Add State**; choose from/to/event/guard → **Add
  Transition**. The **Builder** tab in the desktop panel exposes the same controls.
- **Validate / import SCXML** (parse only with `dryRun`; omit `dryRun` to compile and save):

```bash
bun -e '
const xml = await Bun.file("packages/debugger/debugger-service/examples/moore-agent-loop.scxml").text();
const res = await fetch("http://127.0.0.1:4129/api/automaton/compile-scxml", {
  method: "POST",
  headers: { "content-type": "application/json", origin: "http://127.0.0.1:4132" },
  body: JSON.stringify({ scxml: xml, dryRun: true }),
});
console.log(JSON.stringify(await res.json(), null, 2));
'
```

- **Export** an automaton: `GET /api/automaton/<automatonId>/export.scxml` (JSON `{scxml, definition}`) or
  `?raw=1` for the `.scxml` file.
- **Enumerated options**: `GET /api/moore/options` is the finite catalog used by the UI and by
  `POST /api/automaton/compile-definition`; unknown names/kinds/events/guards are rejected with HTTP 400.

## 7. Two tasks in parallel (start simple)

1. Open two OpenCode sessions (or two Claude Code sessions with the hook above) and give each a small task.
2. `GET http://127.0.0.1:4129/api/automaton/list` → each OpenCode session has its own
   `opencode-session:<sessionId>` automaton; each has its own step count/state/frames.
3. Drive or inspect one session by its own id: `POST :4139/api/opencode/drive {sessionID, verb, args}` for
   OpenCode, or `--automatonId <id>` with the CLI for any automaton.
4. For two parked Claude hooks, always resolve by explicit `breakId` (never the "latest break" shortcut).
5. Snapshot and fork when you want two speculative branches of one machine; keep branch names distinct.

Full recipes, the active-automaton caveat, and the gaps to change are in
[Multitasking and Parallel Tasks](Multitasking-and-Parallel-Tasks).

## 8. Stealth mode QA

Toggle and read stealth state:

```bash
curl -s -X POST http://127.0.0.1:4129/api/stealth -H "content-type: application/json" -d '{"enabled":true}'
curl -s http://127.0.0.1:4129/api/stealth
curl -s -X POST http://127.0.0.1:4129/api/stealth -H "content-type: application/json" -d '{"enabled":false}'
```

Checks while stealth is enabled:

- `step.pauseAndWait` and a blocking `POST /api/harnesses/debug/event` return quickly, the break remains `paused`, and
  the response has `background:true` plus the stealth warning.
- Spawn either bridge/hook with `--blocking`; stdout must be exactly `{"continue":true}` and it must exit quickly;
  `GET /api/step/queue?paused=1` still shows the parked break.
- With `--stealth` and an unreachable `DEBUGGER_BASE_URL` (e.g. `http://127.0.0.1:1`), both bridges still print
  `{"continue":true}` (fail open).
- OpenCode sidecar: events still step `opencode-session:*` automata but no screenshot capture/publish occurs
  (`stealth:true, skippedCapture:true`).
- Disable stealth (`{"enabled":false}`) and confirm blocking gates wait again.

## 9. Slash breakpoint QA (`/`)

Add, inspect, and clear a rule:

```bash
curl -s -X POST http://127.0.0.1:4129/api/breakpoints/command -H "content-type: application/json" \
  -d '{"command":"/breakpoint Bash pause before shell"}'
curl -s -X POST http://127.0.0.1:4129/api/breakpoints/command -H "content-type: application/json" \
  -d '{"command":"/breakpoint list"}'
curl -s -X POST http://127.0.0.1:4129/api/breakpoints/command -H "content-type: application/json" \
  -d '{"command":"/breakpoint clear"}'
```

Checks:

- With the rule active, a blocking bridge/gate for `Bash` pauses in `/api/step/queue?paused=1`; approve/deny/mutate resolves it.
- `/breakpoint deny Write ...` returns `continue:false`; `/breakpoint mutate Edit {"file":"safe.ts"}` rewrites `toolInput.file`.
- Enable stealth and repeat: the gate returns immediately with `decision.continue:true`, `background:true`, the stealth warning, and a parked break.
- A prompt containing `/breakpoint ...` sent through `harness-debug-bridge.mjs` or `claude-reverse-hook.mjs` creates the rule.

## 10. Redefine at breakpoints QA (second D)

1. Create or step a machine, then pause a break (`POST /api/step/pause` or a blocking harness gate).
2. Redefine it in place with `POST /api/breakpoints/redefine {"breakId":"<brk>","definition":{...enumerated...},"entryState":"Q2"}` or verb `breakpoint.redefine`.
3. Confirm the same `automatonId`, new states/transitions, preserved `stepCount`, `break.stateId` equal to the new entry state, and the break still `paused` in `/api/step/queue?paused=1`.
4. Step the redefined machine; resolve the break; reusing a resolved break or passing an invalid definition/entryState must return HTTP 400 without changing the automaton.
5. With stealth enabled, repeat on a background-parked break; redefinition must return immediately and keep the break parked.

## 11. Fork orchestration QA (Letter F)

1. Compile or select a machine, step it, then snapshot (`POST /api/automaton/snapshot`).
2. `POST /api/forks {"snapshotId":"frz-...","branchName":"alt-a"}` and confirm `forkId`, `active:true`, parent snapshot, and fresh automaton id.
3. `POST /api/forks/operate {"forkId":"fork-...","action":"step","event":"..."}` and confirm only that fork moved; `GET /api/forks` shows live state.
4. Create a second fork, step it differently, and `POST /api/forks/diff {"forkA":...,"forkB":...}`; expect `divergedAtStep` and distinct states.
5. Try `freeze` → step must 400 while frozen → `resume`; `rewind` resets state; `snapshot` + create nested fork and check `lineage` order.
6. `POST /api/forks/select` switches active fork; unknown fork/action returns 400.

## 12. State imaging QA (Letter H first)

1. Step a machine, then `POST /api/images {"automatonId":"aut-...","note":"checkpoint"}`; expect `imageId` (`img-...`), `digest` (`sha256:...`), and `config`/`state`/`frames` layer digests.
2. Repeat unchanged -> `created:false`, same image id. Inspect -> `verified:true`.
3. Step further, reload the earlier image `mode:"in-place"` -> same automaton id, state/stepCount/frames restored, `previousAutomaton` returned.
4. Freeze, create image, reload default -> unfrozen; reload with `preserveFrozen:true` -> frozen.
5. Reload `mode:"new"` -> new automaton id with same state/stepCount and remapped frames; original untouched.
6. Export then import -> deduped; tampering `currentState` must return 400 digest mismatch.

## 13. C4 levels + MCP QA (Letter G)

1. `GET /api/c4/levels` -> 5 levels ordered context,harness,session,automaton,state with up/down/harnessEquivalent/c4Equivalent.
2. `GET /api/c4/tree` -> contexts include OpenClaw/Hermes extension slots; live harness sessions/automatons/states appear; `?nodeId=...` focuses children.
3. `POST /api/c4/navigate` down context->harness->session->automaton->state returns `moved:true`, `path`, `conceptSwap`; at state/bottom and context/top returns `moved:false`.
4. Run minimal MCP: `bun packages/debugger/debugger-service/hooks/moore-c4-mcp.mjs`; send MCP `initialize`, `tools/list`, `tools/call` for `moore_c4_levels`, `moore_c4_navigate`, `moore_reverse_dispatch`; verify JSON-RPC responses.

## 14. Simple mode + non-detection proof QA (Letter J)

1. `GET /api/simple-mode` -> `simpleMode.enabled:false`, `stealth.enabled:false`, `viewMenu.id:view.simple-mode`, core/hidden feature lists.
2. `POST /api/simple-mode {"enabled":true}` -> simple mode on, stealth on, warning present, `viewMenu.checked:true`; disable -> prior stealth restored (test with stealth initially on and off).
3. `POST /api/simple-mode/proof` while on -> `ok:true`, `providerVisibleOutput:{"continue":true}`, `leakedFields:[]`, all 6 checks pass, proof break cleaned from queue.
4. Proof with simple mode or stealth off -> `ok:false` with failing simple_mode_enabled/stealth_enabled checks.
5. Reverse verb `simpleMode.proof` works; reverse responses include top-level `simpleMode`.

## 15. Record / pause / debug / run icon QA (Letter K)

1. Load Cockpit HTML: verify four header buttons with `data-icon=record|pause|debug|run` and ids `btn-icon-record|pause|debug|run`.
2. `GET /api/control-icons` -> 4 descriptors with labels/glyphs/actions and recording/paused/active status.
3. Compile/step a machine; click Pause -> active automaton frozen (step returns 400); click Run -> unfrozen.
4. Park a break (`step.pause`); Run -> break approved and removed from paused queue.
5. Click Debug -> Debug tab focused, breakpoint/paused counts reported; Record start -> active; step; Record stop -> state image `img-...` created with source `record-icon`.
6. Unknown action returns 400; reverse verb `control.icons` returns all 4 descriptors.

## QA checklist for this build

| Check | How | Expected |
|---|---|---|
| Services healthy | `GET :4129/api/health`, `GET :4139/health` | `ok: true` |
| Preset loads | Cockpit chip **Moore Machine B (1956)** (`data-testid` `preset-moore-machine-b`) or CLI `cli.ts preset.load --presetId moore-machine-b` | same `moore-machine-b` preset both ways: starts `Q4` (`q1 · Q4`), accepts `Q2` (`q3 ; 1`), `Step` / `step --event 0` → `Q2` (`q3 · Q2`); CLI also accepts alias `moore-machine-b-1956` |
| UI sync | watch Cockpit while running CLI `step` | state pill, canvas, tables update (SSE `state-sync`) |
| Freeze blocks steps | `freeze`, then `step` | error mentioning `FROZEN`; `resume` restores stepping |
| Time travel | Back / Reset or `time-travel {stepIndex:0}` | state returns, step count rewinds |
| Transition breakpoint | click edge pill; step through it | edge marked BP; frame `breakpointHit: true` |
| Live breakpoint rule | `POST /api/breakpoints {"toolPattern":"^Bash$","action":"pause","reason":"gate"}`; `POST /api/step/ingest` with a `control_request(can_use_tool)` line | response `behavior:"deny"`, `pausedForStep:true` |
| Pause queue | `POST /api/step/pause` → `GET /api/step/queue?paused=1` → `POST /api/step/resume` | status `paused` → `approved` / `denied` / `mutated` |
| Blocking Claude gate | hook with `--blocking`; resolve from queue | approve → tool runs; deny or timeout → Claude receives `continue:false` + `stopReason`; mutate → `updatedInput` |
| Harness debug adapters | `GET /api/harnesses/debug/adapters`; bridge blocking gate (`--harness <id>`) | required 10 harness ids present with snippets/templates; bridge pauses and resolves approve/deny/mutate; `harness-session:*` listed by `/api/harnesses/debug/sessions` |
| Stealth mode | `POST /api/stealth {"enabled":true}`; blocking gate/bridge; `GET /api/step/queue?paused=1` | gate returns immediately with `background:true` + warning; bridge stdout is exactly `{"continue":true}`; break stays parked; disable restores blocking |
| Slash breakpoints | `POST /api/breakpoints/command {"command":"/breakpoint Bash pause test"}`; bridge blocking PreToolUse Bash; resolve queue | rule created with `source:"slash"`; blocking gate pauses and resolves; `/breakpoint clear` removes only slash rules; stealth returns background + warning |
| Redefine at breakpoints | Pause a break; `POST /api/breakpoints/redefine` with enumerated definition + `entryState`; step new machine; resolve break | same automaton id, new states, paused break state updated, step count preserved, invalid/no-break returns 400 |
| Fork orchestration | Snapshot; `POST /api/forks` twice; operate step/freeze/resume/rewind/snapshot; `POST /api/forks/diff`; `POST /api/forks/select`; `lineage` | forks registered with parent/lineage; independent stepping; live diff diverges; active fork persisted; invalid refs 400 |
| State imaging | `POST /api/images`; step; `POST /api/images/reload` in-place/new; freeze + reload; export/import + tamper | digest/layers valid; dedupe `created:false`; reload restores state/frames; export/import verified; tamper 400 |
| C4 levels + MCP | GET `/api/c4/levels|tree`; POST `/api/c4/navigate`; spawn `hooks/moore-c4-mcp.mjs` | 5 ordered levels; tree context→state; up/down moves conceptSwap; MCP initialize/tools/list/call work |
| Simple mode + proof | `POST /api/simple-mode {"enabled":true}`; `POST /api/simple-mode/proof`; disable | stealth defaults on and restores prior; proof ok with bare `{"continue":true}`, zero leaked fields, proof break cleaned; fails when off |
| Record/pause/debug/run icons | `GET /api/control-icons`; `POST /api/control-icons/action` pause/run/debug/record | 4 descriptors + UI buttons; pause freezes, run resumes/approves break, debug reports counts, record stop creates image; unknown action 400 |
| Snapshot/fork/replay | CLI sequence in §5 | fork has own id and same frozen state; replay `stateHashMatch:true`; live automaton unchanged |
| Branch diff | `branch.diff` two snapshots | `identicalHistory` or `divergedAtStep` reported |
| SCXML round-trip | `compile-scxml` dryRun; export `?raw=1` | 5 states / 5 transitions for the example; export contains `<scxml>` |
| Enumerated validation | `compile-definition` with a free-text name/id | HTTP 400 with `errors[]` |
| Harness discovery | `GET /api/harnesses/discover` | 10 detected / 9 supported / 1 unsupported on this PC; each has `capabilities`; unsupported red in panel |
| Golden UI freeze | `cd packages/debugger/debugger-service && bun test tests/moore-object-manifest.test.ts` | 5 pass |

## Pitfalls to know before you QA

- **Cross-origin POSTs**: requests with a browser `Origin` header must be loopback (`http://127.0.0.1:*` or
  `localhost:*`); non-loopback origins get `403`. curl/CLI without an Origin header are allowed.
- **"Active" automaton flips**: the active automaton is whichever was updated most recently. In parallel work,
  always pass `automatonId`/`sessionID` explicitly and expect the UI view to follow the latest update.
- **Global breakpoint rules**: `/api/breakpoints` rules match tool names across sessions; scope them narrowly
  during parallel QA.
- **No step-queue UI yet**: inspect and resolve parked breaks through the API/CLI (queue endpoints above).
- **Blocking hooks fail closed**: a 25 s timeout denies the tool call by design. Raise `--timeout` for slow
  reviews, or use non-blocking mode when you only want observation.
