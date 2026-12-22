# moore-automaton (installed OpenCode plugin)

Observation-only OpenCode v2 plugin + loopback sidecar on `http://127.0.0.1:4139`.

## What it does

- Forwards summarized OpenCode hook events (`prompt`, completed tool calls, idle) to the sidecar.
- Models each OpenCode session as a Moore automaton (`harness-session:opencode-tui:<sessionID>`) on the Moore debugger service (`http://127.0.0.1:4129`), reusing an existing session automaton when present.
- Captures a screenshot per accepted change event and publishes it to the private evidence repo configured by `MOORE_SCREENSHOT_REPO`.
- Keeps a trigger-first `ThreadTriggerState` and a low-frequency poll failsafe watchdog that raises specialist alerts (`debugger`, `troubleshooter`, `prod-support`).

## Screenshot capture and PC fallback

- `MOORE_SCREENSHOTS_DISABLED`: screenshot capture is **disabled by default**; opt in explicitly with `MOORE_SCREENSHOTS_DISABLED=0` (or `false`/`no`/`off`). Page and desktop capture are blocked while disabled; `POST /api/capture` returns HTTP 403 `{ "ok": false, "error": "screenshots disabled" }`; event processing records `capture-blocked` instead of `capture-failed`; `GET /health` and `GET /api/status` report `screenshotsDisabled: true`. The installer still runs when this variable is set but prints a notice and refuses to overwrite installed files modified since the previous install unless `--force` is passed.
- `MOORE_CAPTURE_MODE=moore` (default): capture the Moore UI page via Playwright, then Chrome headless CLI. Desktop fallback is opt-in only and **off by default**: page capture failure does not capture the desktop unless `MOORE_DESKTOP_FALLBACK=1` is set (then `method=...-fallback`, `targetUrl=desktop`).
- `MOORE_CAPTURE_MODE=desktop`: capture only the PC desktop; requires `MOORE_DESKTOP_FALLBACK=1`.
- `MOORE_CAPTURE_MODE=both`: capture the page and also the PC desktop (`<name>-desktop.png`); the desktop part requires `MOORE_DESKTOP_FALLBACK=1`.
- On-demand PC screenshot: `POST http://127.0.0.1:4139/api/capture` with JSON `{ "sessionID": "<ses_...>", "reason": "<why>", "mode": "desktop" }` (`mode` = `moore | desktop | both`); desktop modes require `MOORE_DESKTOP_FALLBACK=1` and the call returns 403 when `MOORE_SCREENSHOTS_DISABLED` is set.

## Endpoints

- `GET /health` — includes queue depth, `pendingBySession`, `oldestPendingAgeMs`, `screenshotsDisabled`, `publishMode`. The sidecar rejects non-loopback `Host` headers with HTTP 403 and oversized request bodies with HTTP 413.
- `GET /api/status` — session models, queue metrics, open alerts, `screenshotsDisabled`.
- `GET /api/thread/state` — full `ThreadTriggerState` including `alerts`.
- `POST /api/thread/trigger` — record an external trigger (`deploy.*`, `prod.*`, `service.*`, `health.*`, `infra.*`, `session.stalled*`, `tool.error*`, `debug.*`).
- `POST /api/thread/alert/resolve` — `{ "alertId": "...", "resolution": "..." }`.
- `POST /api/capture` — manual capture, optional `mode`.
- `POST /api/opencode/event`, `POST /api/moore/dispatch`, `POST /api/opencode/drive`.

## Always-on debugging thread

See the repository doc `docs/v2/always-on-debugging-thread.md` for mechanisms, rules, and workflows: who/when/how may screenshot the PC, how alerts are escalated to the dedicated debugging thread, and how to recover the evidence repo.

Key rules:
1. Triggers are primary; polling is a low-frequency failsafe only. Never use unbounded recursive filesystem scans (`Get-ChildItem %USERPROFILE% -Recurse`) as a wait mechanism.
2. Every stalled queue, unreachable debugger service, or deploy/prod drift raises a `SupportAlert`; the always-on debugging thread reads `/api/thread/state` and investigates `debugger` alerts first.
3. Page capture failure falls back to a desktop screenshot only when `MOORE_DESKTOP_FALLBACK=1`; an agent/user can also force a PC screenshot with `POST /api/capture {mode:"desktop"}` when desktop capture is enabled. Setting `MOORE_SCREENSHOTS_DISABLED=1` blocks all capture.
4. Resolve an alert via `/api/thread/alert/resolve` only after the evidence is recorded and the fix/issue is linked.
