# Triggers First, Polling as Failsafe (Thread State Object)

## Rule

Coordination is **trigger-driven** by default. Polling is a **low-frequency failsafe** only: it detects stalled or unhealthy state that produced no trigger and emits a specialist alert (`debugger`, `troubleshooter`, or `prod-support`) into the thread state. Never use unbounded recursive polling loops (for example `Get-ChildItem %USERPROFILE% -Recurse`) as a wait mechanism; use targeted checks with timeouts.

## Primary triggers

| Source | Trigger type | Effect |
| --- | --- | --- |
| OpenCode plugin hooks (`prompt`, completed `tool.execute.after`, `experimental.idle`) | event type as sent by plugin | updates `ThreadTriggerState.lastTrigger`/`triggers`, drives Moore automaton step + screenshot |
| External systems / agents (`POST http://127.0.0.1:4139/api/thread/trigger`) | any string, e.g. `deploy.drift`, `service.unhealthy`, `session.stalled`, `tool.error`, `prod.issue` | recorded as trigger; role prefixes raise specialist alerts |
| Health/deploy checks (manual or CI) | `health.*`, `service.*`, `deploy.*`, `prod.*` | raises `troubleshooter` / `prod-support` alert |

Trigger-to-role mapping:
- `deploy.*`, `prod.*` -> `prod-support`
- `service.*`, `health.*`, `infra.*` -> `troubleshooter`
- `session.stalled*`, `tool.error*`, `debug.*` -> `debugger`

## Thread state object (`ThreadTriggerState`, schemaVersion 1)

Persisted at `<dataDir>/thread-state.json` and exposed at `GET http://127.0.0.1:4139/api/thread/state` (summary also in `GET /api/status`):

```json
{
  "schemaVersion": 1,
  "threadId": "opencode-thread",
  "mode": "trigger-primary-poll-failsafe",
  "updatedAt": "2026-12-20T17:00:00.000Z",
  "lastTrigger": { "id": "trg-...", "type": "prompt", "source": "opencode-hook", "sessionID": "ses_...", "at": "..." },
  "triggers": [ "/* last 50 triggers */" ],
  "alerts": [
    {
      "id": "alert-...",
      "kind": "debugger | troubleshooter | prod-support",
      "status": "recommended | resolved",
      "reason": "Sidecar queue stalled (...)",
      "sessionID": null,
      "evidence": { "queueDepth": 3, "oldestPendingAgeMs": 7000 },
      "createdAt": "...",
      "lastSeenAt": "...",
      "resolvedAt": null,
      "resolution": null,
      "auto": true
    }
  ],
  "watchdog": {
    "pollIntervalMs": 30000,
    "stallThresholdMs": 60000,
    "lastPollAt": null,
    "lastPollResult": null,
    "pollCount": 0
  }
}
```

Each entry in `alerts` is a `SupportAlert` object (type `SupportAlert`; list type `SupportAlert[]`) and is the thread-level recommendation to spawn or route to a specialist role:
- `debugger`: stalled queue/session state with evidence (e.g. oldest pending age, queue depth).
- `troubleshooter`: Moore debugger service unreachable / service health failure.
- `prod-support`: deploy drift, production sync failure, or prod issue trigger.

Poll-created automatic alerts (`auto: true`) are deduplicated while open and auto-resolved by a healthy failsafe poll; trigger-created alerts (`auto: false`) stay `recommended` until resolved manually via `POST /api/thread/alert/resolve {alertId, resolution}` (or handled by the specialist they recommend).

## Polling failsafe

- Timer interval: `MOORE_WATCHDOG_POLL_MS` (default 30000; `0` disables). Unref'd, single-flight, never overlaps itself.
- Each poll checks only: Moore `/api/automaton/list` reachability and in-process queue metrics (`oldestPendingAgeMs > MOORE_WATCHDOG_STALL_MS`, default 60000).
- On failure it raises/updates the alert object; on recovery it resolves automatic alerts.
- Polling never drives workflow progress, never creates triggers, and never scans the filesystem recursively.

## How the incident is prevented

The 2026-12-20 apparent-stuck incident had two causes:
1. `publisher.ts` ran synchronous `git` (`spawnSync`) inside a global serial event chain; `/health` timed out and sessions queued behind slow pushes. Fix: async git via `Bun.spawn`, per-session ordered queues, global async publish mutex, prompt queue metrics in `/health` + `/api/status`.
2. A judge subagent polled with `Get-ChildItem %USERPROFILE% -Recurse ...` and leaked a long-running PowerShell process that kept its session `running`. Fix: document rule against unbounded recursive scans; use bounded targeted checks/triggers; polling is failsafe-only and raises a `debugger` alert instead of looping silently.
