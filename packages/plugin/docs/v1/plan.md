# Plan: Moore Automata in the OpenCode Workflow (v1)

## Recommendation

Add Moore Automaton to OpenCode as an **observation-only OpenCode v2 plugin plus a loopback Bun sidecar** in this isolated repository, not inside OMA SSOT, `agentic-debugger-service`, or the IntelliJ fork. Keep `agentic-debugger-service` as the Moore Automaton kernel owner and talk to it only through its existing symmetric reverse-driver (`POST http://127.0.0.1:4129/api/reverse/dispatch`, `GET /api/moore/object-manifest`, `GET /api/automaton/list`, SSE `/api/ui/watch`). That contract is the same surface the JetBrains `intellij-rust` integration will use later (`JBCefBrowser` tool window / `moicrp/moore`), so the OpenCode plugin is a real prototype of the production seam instead of a parallel implementation.

Do it **now, in parallel**, because the v1 slice touches nothing in the current workflow: it installs a new directory under `~/.config/opencode/plugins/moore-automaton/`, listens on loopback `127.0.0.1:4139`, and writes to generated-evidence storage. All hooks are fire-and-forget and fail-open; `MOORE_OPENCODE_DISABLED=1` turns the plugin into a no-op.

## Where each piece lives

| Concern | Location | Review policy |
| --- | --- | --- |
| OpenCode plugin + sidecar + mapping + capture + publisher | `opencode-moore-automaton-plugin` (this repo) | dev-process: issue -> branch/worktree -> PR -> independent review -> promotion chain |
| Moore Automaton kernel, reverse-driver, manifest, UI | `agentic-debugger-service` (unchanged) | owned by that repo; called over loopback HTTP only |
| Automated screenshot evidence + metadata/docs | `MOORE_SCREENSHOT_REPO` (opt-in) | **no-review** generated evidence repo, local commit by default (`MOORE_PUBLISH=push` to push) |
| Future JetBrains `intellij-rust` tool window (`moicrp/moore`) | `IntelliJ-Community-Rust-Source` / `MOICRP` plans | existing MOICRP governance; consumes the same manifest + reverse-drive contract |
| Planning/decisions for this stream | GitHub issues in this repo + `docs/v1/` | dev-process |

No standing skill or workflow file is modified; the planning home for follow-up work is this repo's issue queue.

## When to use Moore automata in OpenCode

1. **Now — per-session lifecycle telemetry (v1).** One Moore transducer per OpenCode session (`harness-session:opencode-tui:<sessionID>`) with states `IDLE -> ACTIVE -> IDLE`/`DONE`; `prompt`, completed `tool.execute.after`, and `session.idle` hook events drive `step` transitions through the Moore reverse-driver. `/api/opencode/drive` lets an OpenCode command or agent issue any reverse verb (`freeze`, `resume`, `rewind`, `snapshot`, `replay`, `step`, etc.) against the session's own automaton id.
2. **Next — richer models and gates.** Replace the 2-state template with domain automata (dev-process, oma-mode phases, review gates) as data in `docs/v1/reverse-development-mapping.md`; use `step.pauseAndWait`/breakpoints for human-gated transitions.
3. **Later — JetBrains intake.** Move the same lifecycle model + reverse-drive adapter into `moicrp/moore` so the IntelliJ tool window and OpenCode plugin share automata, screenshots, and metadata.

## How v1 works

```text
OpenCode v2 hooks (prompt, tool.execute.after, experimental.idle)
  -> installed plugin ~/.config/opencode/plugins/moore-automaton/index.ts
  -> fire-and-forget POST http://127.0.0.1:4139/api/opencode/event
  -> sidecar: per-session compile + step on Moore reverse-driver (:4129)
  -> screenshot on every accepted change (Playwright -> Chrome headless CLI -> optional desktop)
  -> private no-review repo sessions/<sessionId>/<seq>-<event>-<ts>.png + metadata.json + index.md
```

Screenshots are taken on **every accepted change event** (prompt, completed tool call, idle), queued sequentially per sidecar, and written with full correlation metadata. The recovery of the earlier "photos" behavior is explicit: earlier screenshots were ad hoc; this pipeline makes them automatic and persistent.

## Isolation and safety

- Loopback only (`127.0.0.1:4139`); plugin never mutates OpenCode args/results. It forwards only summarized input keys and at most a 160-character prompt preview; that preview is stored only as `textPreview` in the local `events.ndjson` audit log and is never written to screenshot metadata. No file contents or command bodies are forwarded. POST endpoints require `application/json` and reject non-loopback `Origin` headers.
- Plugin registers only observation hooks (`prompt`, `execute.after`, `experimental.idle`); all callbacks are `try/catch` wrapped; fetch is bounded at 800 ms and unawaited.
- `MOORE_OPENCODE_DISABLED=1` is a hard opt-out; `MOORE_CAPTURE_MODE=desktop|both` is opt-in (default `moore` captures only the Moore UI page).
- No writes to OMA SSOT, `agentic-debugger-service`, or existing plugins; install script never edits `opencode.jsonc`.
- Screenshot repo is private and explicitly no-review (generated evidence); code changes follow the full reviewed PR chain.

## Phases

- **Phase 0 (this v1):** plugin + sidecar + per-session Moore lifecycle model + reverse-drive proxy + automatic screenshot capture + private screenshots repo + live E2E.
- **Phase 1:** domain automata beyond lifecycle (dev-process / review gates), configurable event-to-model map, capture modes (`both`, desktop), retention/size policy, dashboard generated from metadata.
- **Phase 2:** JetBrains `intellij-rust` intake behind `moicrp/moore`; same reverse-drive + screenshot metadata schema; bundle the Bun sidecar or reimplement its publisher in Kotlin.
- **Phase 3:** analytics over `metadata.json` (state/time/session correlation) to visualize operations and improve the workflow.

## Success criteria

- `bun test` passes hermetically (plugin contract, per-session isolation, reverse-drive calls, capture, git publish).
- Live E2E: installed plugin hooks -> sidecar -> real Moore debugger service shows `harness-session:opencode-tui:<sid>` at `IDLE` with `stepCount=3`; private screenshot repo has 3 PNGs + `metadata.json` + `index.md`.
- Baseline `.oma/.agents` and `opencode.jsonc` unchanged; `agentic-debugger-service` untouched.
