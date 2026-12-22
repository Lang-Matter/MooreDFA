# Architecture (v1)

## Components

1. **OpenCode v2 plugin** (`opencode/index.ts`), installed at `~/.config/opencode/plugins/moore-automaton/`.
   - Default export `{ id: "moore-automaton", setup(ctx) }`.
   - Hooks: `ctx.session.hook("prompt")`, `ctx.tool.hook("execute.after")` (completed only), `ctx.session.hook("experimental.idle")`.
   - Forwards summarized events with fire-and-forget `fetch` (800 ms AbortSignal timeout) to `http://127.0.0.1:4139/api/opencode/event`.
   - Never throws, never edits inputs/results, never awaits sidecar work. `MOORE_OPENCODE_DISABLED=1` disables all hooks. If the sidecar is down, setup tries one detached `bun main.ts` start (`MOORE_SIDECAR_AUTOSTART=0` disables).
2. **Loopback sidecar** (`opencode/main.ts`, `opencode/lib/sidecar.ts`) — Bun HTTP server on `127.0.0.1:4139`.
   - `GET /health`, `GET /api/status`
   - `POST /api/opencode/event` — returns `202 {accepted,eventId}` immediately, processes on a sequential queue
   - `POST /api/capture` — synchronous manual capture
   - `POST /api/moore/dispatch` — reverse-driver proxy (`{verb,args,origin}`)
   - `POST /api/opencode/drive` — reverse-drive for a session's own automaton id (`freeze`, `resume`, `rewind`, `snapshot`, `replay`, `step`, ...)
3. **Moore reverse-drive client** (`opencode/lib/moore-client.ts`) — loopback client for `agentic-debugger-service` at `http://127.0.0.1:4129` (`/api/reverse/dispatch`, `/api/moore/object-manifest`, `/api/automaton/list`).
4. **Screenshot capture** (`opencode/lib/screenshots.ts`) — Playwright (`chromium`, Chrome channel) -> Chrome/Edge `--headless=new --screenshot` CLI fallback; optional PowerShell `CopyFromScreen` desktop capture via `MOORE_CAPTURE_MODE=desktop|both`.
5. **Publisher** (`opencode/lib/publisher.ts`) — maintains a clone of the private evidence repo configured by `MOORE_SCREENSHOT_REPO` under `<dataDir>/screenshots-repo`, writes `sessions/<sessionId>/<seq>-<event>-<ts>.png`, `metadata.json`, `index.md`, updates `sessions/index.md`, commits and pushes directly (no-review generated evidence). `MOORE_PUBLISH=local` commits without pushing.
6. **State** (`opencode/lib/store.ts`) — `<dataDir>/sessions/<sessionId>.json` (automatonId, state, stepCount, sequence, captures) and `<dataDir>/events.ndjson`.

## Data directory

`MOORE_DATA_DIR` defaults to `~/.local/share/opencode/moore-automaton`:

```text
moore-automaton/
  sidecar.json            # pid + url written by sidecar
  events.ndjson           # append-only audit log
  sessions/<sessionId>.json
  screenshots/<sessionId>/*.png
  screenshots-repo/       # clone of the private no-review evidence repo
  moore-debugger.sqlite   # (optional) isolated DB when starting the debugger service for E2E
```

## Isolation boundaries

- No writes to `%USERPROFILE%\.oma\.agents`, `%USERPROFILE%\.config\opencode\opencode.jsonc`, existing plugins, or `agentic-debugger-service`.
- Plugin dir is additive: `~/.config/opencode/plugins/moore-automaton/`.
- Only loopback HTTP between processes; no external network from the plugin (publisher uses `git`/GitHub auth from the sidecar).
- Session IDs are sanitized to `[A-Za-z0-9_-]` before use in paths/git.
- Screenshot metadata deliberately excludes prompt bodies, file contents, and command text; only tool name and summarized input keys are kept in the local event log.

## Failure behavior

| Failure | Behavior |
| --- | --- |
| Sidecar down / slow | Plugin request times out in 800 ms and is dropped; OpenCode proceeds normally |
| Moore service offline | Sidecar records `moore.ok=false` with error in state/log and still attempts the screenshot |
| Screenshot fails | Event logged as `capture-failed`; state sequence is not incremented; no broken metadata pushed |
| GitHub push fails | Local commit kept; `repo.pushed=false` and error recorded; no retry loop blocking subsequent events |
