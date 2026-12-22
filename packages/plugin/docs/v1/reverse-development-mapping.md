# Reverse-Development Mapping

## Moore session automaton (compiled per OpenCode session)

Name: `harness-session:opencode-tui:<sessionID>`

Natural language source compiled by the Moore debugger's deterministic NL compiler:

```text
Start at IDLE.
IDLE -> ACTIVE on prompt.
ACTIVE -> ACTIVE on prompt.
ACTIVE -> ACTIVE on tool.
ACTIVE -> IDLE on idle.
IDLE -> IDLE on idle.
ACTIVE -> DONE on complete.
Accept at DONE.
```

This is a Moore transducer: each state has an output; `IDLE`/`ACTIVE` output `0`, accept state `DONE` output `1`.

## OpenCode event -> reverse-drive verb mapping

| OpenCode hook event | Moore reverse-drive calls | Resulting state | Screenshot |
| --- | --- | --- | --- |
| `session.hook("prompt")` | first event: `compile {name, naturalLanguage}` then `step {automatonId, event:"prompt"}` | `IDLE -> ACTIVE` | yes |
| `tool.hook("execute.after")` completed | `step {automatonId, event:"tool"}` | `ACTIVE -> ACTIVE` | yes |
| `session.hook("experimental.idle")` | `step {automatonId, event:"idle"}` | `ACTIVE -> IDLE` | yes |
| manual `/api/capture` | no step (capture-only) | unchanged | yes |
| failed/aborted tool call | not forwarded by plugin | unchanged | no |

`step` always passes `automatonId` explicitly so many sessions can be modeled concurrently: each session keeps its own automaton row, state, step count, and screenshot folder.

## Reverse-development (symmetric reverse-drive) verbs available

The sidecar proxies the complete symmetric vocabulary of `agentic-debugger-service/debugger-service/src/reverse-driver.ts` through `POST /api/moore/dispatch` (`{verb, args, origin}`) and `POST /api/opencode/drive` (`{sessionID, verb, args}`, auto-injecting the session's `automatonId`):

- State/lifecycle: `status`, `compile`, `step`, `rewind`, `freeze`, `resume`
- Time machine: `snapshot`, `fork`, `replay`, `branch.diff`
- Breakpoints / gates: `breakpoint.add`, `breakpoint.toggle`, `step.pause`, `step.pauseAndWait`, `step.wait`, `step.resolve`, `step.ingest`
- Presets/combos: `preset.load`, `combo.run`, `omc.catalog.rescan`
- Diagnostics: `hook.dryRun`, `effects.cloneAndScore`, `port.translate`, `claude.sessions`, `harnesses.probe`, `hooks.audit`, `cdp.xray`, `cdp.diff`
- UI/canvas: `ui.*`, `canvas.*`

Every mutating verb goes through the same store and SSE `state-sync` / `ui-command` broadcast as the Moore UI, so an OpenCode command or agent can drive the live Moore Automaton UI (`GET /api/ui/watch`) and see the state transition in the next screenshot.

## Examples

```powershell
# Drive a session automaton directly (after the sidecar has seen an event for it)
curl.exe -s -X POST http://127.0.0.1:4139/api/opencode/drive ^
  -H "content-type: application/json" ^
  -d "{\"sessionID\":\"ses_abc\",\"verb\":\"snapshot\",\"args\":{\"branchName\":\"checkpoint\"}}"

# Arbitrary reverse verb through the proxy
curl.exe -s -X POST http://127.0.0.1:4139/api/moore/dispatch ^
  -H "content-type: application/json" ^
  -d "{\"verb\":\"preset.load\",\"args\":{\"presetId\":\"omc-ralph-classic\"}}"
```

## Future models

Replace `buildSessionAutomaton` with richer per-domain models (dev-process Kanban states, oma-mode phases, review gates) while keeping the same event intake, per-session `automatonId`, screenshot trigger, and metadata schema.
