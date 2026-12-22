# Multitasking and Parallel Tasks

This page explains what works today when you run several agents, sessions or experiments at once, how to do it
safely, and exactly what to change next. It is also a QA script for parallel behavior.

## The single most important behavior: "active" = most recently updated

- `GET /api/automaton/list` returns `{automatons, active, frames}` where `automatons` are sorted by
  `updated_at DESC` and `active = automatons[0]`.
- Every step, rewind, freeze/resume, breakpoint toggle and compile updates `updated_at`.
- The Cockpit and the Rune panel show `active`; each UI refresh/SSE update applies that automaton.
- **Consequence for parallel work:** with two sessions stepping concurrently, the UI "active" automaton flips to
  whichever session updated last. The UI has no automaton picker today. Do not rely on the UI to track a
  specific parallel task; drive and read each task by explicit `automatonId` / `sessionID`, and use the UI as a
  live window into the most recently active task.
- Many verbs default to `listAutomatons()[0]` when `automatonId` is omitted (`step`, `rewind`, `freeze`,
  `resume`, `snapshot`, `fork`, `replay`). **Always pass `automatonId` (or `sessionID` through the OpenCode
  sidecar) in parallel QA.**

## What already supports parallel work

| Mechanism | How it isolates work |
|---|---|
| Multiple automata in SQLite | Each has its own `automatonId`, state, step count, frames, accept states and liveness |
| OpenCode plugin + sidecar | One `automatonId` per OpenCode session (`opencode-session:<sessionID>`); sidecar passes it explicitly; per-session ordered event queues; per-session screenshot folders; independent sessions |
| Snapshot + fork | Each fork is a new automaton with its own `automatonId`, replaying the frozen history; branches step independently |
| Replay | Runs in an ephemeral in-memory store; never mutates or hijacks live automatons |
| Step queue | Breaks are addressable by `breakId`; each carries `sessionId`, `toolName`, `toolInput`; each waiter is keyed by `breakId` |
| Sidecar HTTP API | `POST /api/opencode/drive {sessionID, verb, args}` auto-injects that session's `automatonId`; `POST /api/moore/dispatch` is a generic proxy |
| Harness debug sessions | `harness-session:<harnessId>:<sessionId>` per harness session via `POST /api/harnesses/debug/event` / `attach`; explicit `automatonId` per call; `GET /api/harnesses/debug/sessions` lists them |
| SSE stream | Every sync event names `automatonId`, `currentState`, `stepCount`, `pausedCount`, `causalCutSeq` so a custom dashboard can demultiplex |

## Recipes

### Recipe A — Two OpenCode sessions at once (easiest)

1. Give each OpenCode session a task. The plugin forwards `prompt`, `tool.execute.after`, `idle`; the sidecar
   compiles and steps `opencode-session:<sessionID>` per session.
2. Inspect them:

```bash
curl -s http://127.0.0.1:4129/api/automaton/list
# or via the sidecar
curl -s http://127.0.0.1:4139/api/status
```

Each session's automaton moves `IDLE → ACTIVE` on prompts/tools and `ACTIVE → IDLE` on idle, independent of the
other session. `GET /api/automaton/list` shows both rows; `active` is the one updated most recently.

3. Drive one session's automaton without touching the other:

```bash
curl -s -X POST http://127.0.0.1:4139/api/opencode/drive \
  -H "content-type: application/json" \
  -d '{"sessionID":"ses_aaa","verb":"snapshot","args":{"branchName":"checkpoint-a"}}'

curl -s -X POST http://127.0.0.1:4139/api/opencode/drive \
  -H "content-type: application/json" \
  -d '{"sessionID":"ses_bbb","verb":"status","args":{}}'
```

4. Evidence screenshots and queue stats are kept per session in the sidecar data dir and published metadata.
5. QA check: while both sessions run, confirm neither session's step count/state changes when you drive the other
   through `/api/opencode/drive`, and confirm `GET :4139/api/status` lists both sessions.

### Recipe B — Two Claude Code sessions with the blocking hook

1. Add the hook from [Quick Start §3](Quick-Start-QA) with `--blocking` to both sessions/projects, or use the Letter C harness debug bridge (`harness-debug-bridge.mjs --harness claude-code-tui --blocking`), which compiles one automaton per Claude session (`harness-session:claude-code-tui:<session_id>`) and binds pauses to it.
2. Start a tool call in each session. Both calls park breaks with distinct `breakId`s and distinct `sessionId`s
   (from Claude's `session_id` payload).
3. List and resolve explicitly:

```bash
curl -s "http://127.0.0.1:4129/api/step/queue?paused=1"
# pick the breakId for session A and resolve only it:
curl -s -X POST http://127.0.0.1:4129/api/step/resume \
  -H "content-type: application/json" \
  -d '{"breakId":"brk_aaa","resolution":"approve"}'
```

4. Never omit `breakId` while two breaks are paused: the default resolves the newest one, which may belong to the
   other session.
5. QA check: approve A, deny B, mutate a third call; verify each Claude session receives its own
   `continue`/`updatedInput`/`stopReason` and that queue rows show the right `sessionId`/`toolName`.
6. Caveat: the legacy `claude-reverse-hook.mjs` does not compile one automaton per Claude session and does not pass an
   `automatonId`; use `harness-debug-bridge.mjs` (Letter C) for per-session binding. See gaps below.

### Recipe C — Manual automata via CLI/HTTP (per-task machines)

```bash
# 1. Create two named automatons from presets
bun packages/debugger/debugger-service/cli.ts preset.load --presetId moore-machine-b
bun packages/debugger/debugger-service/cli.ts preset.load --presetId omc-ralph-classic

# 2. Pick their ids from the list
curl -s http://127.0.0.1:4129/api/automaton/list

# 3. Step each explicitly
bun packages/debugger/debugger-service/cli.ts step --automatonId <aut-A> --event 0
bun packages/debugger/debugger-service/cli.ts step --automatonId <aut-B> --event slice_complete

# 4. Freeze/snapshot/fork each independently
bun packages/debugger/debugger-service/cli.ts snapshot --automatonId <aut-A> --branchName task-a
curl -s -X POST http://127.0.0.1:4129/api/automaton/snapshot \
  -H "content-type: application/json" -d '{"automatonId":"<aut-B>","branchName":"task-b"}'
```

Each call returns the affected `automaton`; the UI will show whichever is most recently updated, so drive by id.

### Recipe D — Speculative parallel branches from one frozen point

Use this to run competing plans/reviews in parallel on the same workflow:

```bash
# Snapshot the shared state
bun packages/debugger/debugger-service/cli.ts snapshot --automatonId <aut-A> --branchName shared

# Fork two experiments (each is a new automaton id)
bun packages/debugger/debugger-service/cli.ts fork --snapshotId <snap> --branchName plan-fast
bun packages/debugger/debugger-service/cli.ts fork --snapshotId <snap> --branchName plan-safe

# Advance each fork with different events (use their own automatonId from /api/automaton/list)
# Then compare:
bun packages/debugger/debugger-service/cli.ts branch.diff --snapshotA <forkSnapA> --snapshotB <forkSnapB>
bun packages/debugger/debugger-service/cli.ts replay --snapshotId <forkSnapA>   # stateHashMatch:true
```

QA checks:
- Both forks start at the shared frozen state and share the history before the fork (`identicalHistory:true`
  until they diverge; `divergedAtStep` points to the first differing transition).
- Replay of either fork verifies its hash and leaves the automaton list length/active unchanged.
- The two forks can be stepped without affecting each other or the original.

### Recipe E — Parallel visual/QA branches

CDP X-Ray diffs can run while machines step: call `POST /api/cdp/diff` with two URLs (for example two themes or
builds). It is independent of the automaton store. `POST /api/effects/clone-and-score` compares candidate tool
inputs in branch frames (`effect_frame_v1`) without running them — useful for parallel safety checks.

## Parallel QA matrix

| Scenario | Steps | Pass criteria |
|---|---|---|
| Independent OpenCode sessions | Two sessions with prompts/tools | Two `opencode-session:*` automata; each step count only moves on its own events |
| Per-session drive | Snapshot session A via `:4139/api/opencode/drive` | Only A freezes/snapshots; B unchanged; `status` lists both |
| Two blocking hooks | Park both; resolve A approve, B deny | A continues, B stops with reason; queue statuses match |
| Mutate one of two | Resolve with `mutatedInput` on one breakId | Only that tool call gets `updatedInput` |
| Fork isolation | Fork twice from one snapshot; step forks differently | Original stays frozen; forks independent; diff reports divergence |
| Replay safety | Replay while other automata exist | `stateHashMatch:true`; automaton count unchanged; active id unchanged |
| Active flip | Watch UI while stepping A then B | UI follows the most recently updated automaton (documented behavior; confirm it does not corrupt data) |
| Breakpoint scoping | Add `^Bash$` rule; trigger Edit and Bash | Only Bash matches (global rule caveat documented) |
| SSE ordering | Watch `/api/ui/watch` during parallel commands | Each event has `automatonId` + monotonic global `causalCutSeq`; no lost frames |

## Gaps to change (prioritized from this design review)

These are the concrete issues to fix for confident multitasking/parallel QA:

1. **Active automaton flips on every update; no UI picker.** Because `active = ORDER BY updated_at DESC`, the
   UI jumps between parallel tasks and there is no way to pin/select an automaton in the UI.
   *Change:* add an explicit `activeAutomatonId` selection (per client/session), add `GET /api/automaton/list?select=…`
   / UI automaton list, and stop deriving active from `updated_at` for display. Keep explicit ids in all API calls.
2. **Session-binding for pauses** *(fixed in Letter C for `step.pause`/`step.pauseAndWait` + `harness-debug-bridge.mjs`; legacy `claude-reverse-hook.mjs` still omits `automatonId`)*: `step.pause` accepts `automatonId` and stamps that automaton's state; harness debug events pass their session automaton.
3. **Per-session automata for every harness** *(Letter C delivered via `harness-debug-bridge.mjs` + `POST /api/harnesses/debug/event` for all required harness ids)*: remaining is auto-installing each harness's config snippet and verifying live inside each tool.
4. **No UI for the step queue / parked breaks.** Approvals/mutations are API/CLI-only right now. *Change:* add a
   Step Queue panel in Hooks & BP showing paused breaks (session, tool, reason, input) with Approve / Deny /
   Mutate controls and step-mode selection.
5. **Global breakpoint rules and global `causalCutSeq`.** Rules match across all sessions/harnesses; the
   sequence is one counter for everything. *Change:* scope rules by `harnessId`/`sessionId` (optional fields),
   add per-session sequence views, and include harness/session identity on every span.
6. **`stepMode` is metadata only.** `step-over/into/out/continue` are stored but not acted on. *Change:* define
   and implement semantics per adapter (for example continue auto-approves until next gate; step-into pauses at
   child tool calls).
7. **No hook installers or live attach for non-OpenCode harnesses.** Attach persists a selection; port
   translation only returns wire shapes. *Change:* Letter C installers/diagnostics per harness (Claude settings
   snippet, Codex hooks/app-server config, Antigravity MCP app/hooks, OMC/OMA state hooks) with health checks.
8. **Parallel batch runner / branch UI.** Fork/diff exist, but there is no cockpit view to run N mutants or
   compare branches side by side. *Change:* a branch-aware view driven by snapshot/fork/diff APIs.
9. **Evidence/screenshot coverage is OpenCode-only.** Sidecar screenshots aren't wired for other harnesses.
   *Change:* share the capture pipeline via a harness-agnostic sidecar endpoint/policy.
10. **Cockpit active-automaton state is global in `app.js`** (`state.automaton` replaced by `/api/automaton/list`
    active and SSE events). *Change:* per-task tabs or a pinned automaton view so QA can watch two tasks at once.

## What to measure while QA-ing

- Number of concurrent sessions/automata and whether any step/frame lands on the wrong `automatonId`.
- Time from hook event to SSE `state-sync` and UI paint (and whether the UI view flips unexpectedly).
- Parked-break latency and resolution outcome for approve / deny / mutate / timeout.
- Fork/replay hash match rate and first-divergence accuracy.
- Lost or out-of-order events across sessions (`causalCutSeq`, `pausedCount`, `stepCount`).
- Unsupported-harness red behavior and capability coverage for each tool you actually use.
