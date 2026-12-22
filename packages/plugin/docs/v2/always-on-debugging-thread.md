# Always-On Debugging Thread, PC Screenshot Fallback, Escalation Rules & Workflows

Status: hotfix for issue #11 (relates to #6/#7). 2026-12-20.

## Problem this fixes

During the `ses_d6b99f758ffeywrUHRfuo332x4` OS-IDE session (GlazeWM auto-snapped new windows; page-only captures missed the real desktop; sidecar queue backed up to 299 events with `oldestPendingAgeMs` ≈ 16 minutes):

1. No always-available debugging thread monitored all OpenCode threads. The watchdog wrote `SupportAlert` objects to `thread-state.json`, but nothing consumed or acted on them.
2. The sidecar only captured the Moore UI page (`mode=moore`). When page capture failed the capture was dropped (`page screenshot failed`) instead of falling back to a real PC screenshot, and `/api/capture` could not request desktop mode on demand.
3. Each publish ran `git fetch` + `git pull --ff-only` on the happy path, slowing the global publish mutex and growing the per-session backlog.

## Mechanisms

| Mechanism | Where | Behavior |
| --- | --- | --- |
| Trigger-first thread state | `opencode/lib/watchdog.ts`, `thread-state.json`, `GET /api/thread/state` | Hook events and external `POST /api/thread/trigger` update state; role prefixes raise `debugger` / `troubleshooter` / `prod-support` alerts. |
| Poll failsafe | `ThreadWatchdog.startPolling` (`MOORE_WATCHDOG_POLL_MS`, default 30000) | Low-frequency check of Moore reachability and queue age; raises/auto-resolves alerts. Never drives work, never scans the filesystem. |
| PC screenshot fallback | `opencode/lib/screenshots.ts` | In `moore`/`both` mode, if Playwright and Chrome headless CLI both fail, capture the desktop with PowerShell `CopyFromScreen` (`powershell-copyfromscreen-fallback`, `targetUrl=desktop`). |
| On-demand PC screenshot | `POST /api/capture` | Accepts `mode: "moore" \| "desktop" \| "both"` per call, so a thread can force a real PC screenshot. |
| Fast happy-path publish | `opencode/lib/publisher.ts` | No per-publish `git fetch`/`git pull`; push rejection triggers `pull --rebase --autostash` + push retry. |
| Always-on debugging thread | OpenCode automation + persistent debugger session | Reads `/health`, `/api/status`, `/api/thread/state` on a short interval; escalates open `debugger`/`troubleshooter`/`prod-support` alerts and stalled queues to the debugging thread, which files bug issues in the owning repo. |

## Rules: who / when / how may screenshot the PC

- **Who**: the sidecar (automatic fallback), the always-on debugging thread, or any agent/user authorized to call loopback `POST /api/capture`. No remote/non-loopback callers; POST requires `application/json` and rejects non-loopback `Origin`.
- **When**:
  - Automatically when page capture fails in `moore`/`both` mode (fallback, no extra configuration).
  - Automatically alongside the page in `both` mode (`<name>-desktop.png`).
  - On demand when a thread needs the real desktop state (e.g. window placement, GlazeWM tiling, desktop-only apps) via `POST /api/capture {mode:"desktop"}`.
- **How**:
  ```powershell
  $body = '{"sessionID":"ses_<id>","reason":"why","mode":"desktop"}'
  Invoke-RestMethod -Method Post -Uri http://127.0.0.1:4139/api/capture -ContentType 'application/json' -Body $body
  ```
  Evidence lands in `<dataDir>/screenshots/<sessionID>/` and is published to the evidence repo configured by `MOORE_SCREENSHOT_REPO` under `sessions/<sessionID>/`.
- **Never**: run unbounded recursive filesystem scans or sleep loops to wait for state; use bounded targeted checks or triggers.

## Workflow: alert escalation to the debugging thread

1. Any trigger or poll raises a `SupportAlert` (`status: recommended`) in `thread-state.json`.
2. The always-on debugging thread reads `GET /api/thread/state` on each run and filters `status === "recommended"`.
3. For `debugger` alerts (stalled queue, stalled session): inspect `GET /health`/`/api/status`, take a desktop screenshot if the real screen matters, diagnose, and either fix or file a bug issue on the owning package (`opencode-moore-automaton-plugin` for sidecar/plugin behavior, `agentic-debugger-service` for Moore kernel behavior).
4. For `troubleshooter` alerts (Moore debugger unreachable): check `http://127.0.0.1:4129/api/automaton/list`, restart the debugger service if needed, and file/attach evidence.
5. For `prod-support` alerts (deploy/prod drift): verify installed plugin files byte-match merged `main`, reinstall with `bun scripts/install-opencode.ts`, restart the sidecar, and record the evidence on the issue.
6. After the fix/issue is linked and evidence recorded, resolve with `POST /api/thread/alert/resolve {alertId, resolution}`. Automatic alerts also auto-resolve on a healthy poll.

## Workflow: verifying the hotfix live

```powershell
# health + alert state
Invoke-RestMethod http://127.0.0.1:4139/health
Invoke-RestMethod http://127.0.0.1:4139/api/thread/state
# on-demand PC screenshot
Invoke-RestMethod -Method Post -Uri http://127.0.0.1:4139/api/capture -ContentType 'application/json' -Body '{"sessionID":"ses_manual","reason":"pc-fallback","mode":"desktop"}'
```
