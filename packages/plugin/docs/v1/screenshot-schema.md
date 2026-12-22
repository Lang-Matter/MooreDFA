# Screenshot Evidence Repository Schema

Private no-review repo configured by `MOORE_SCREENSHOT_REPO` (branch `main`).

```text
README.md
docs/schema.md
sessions/index.md
sessions/<sessionId>/index.md
sessions/<sessionId>/metadata.json
sessions/<sessionId>/<seq>-<event-slug>-<YYYYMMDD-HHmmssSSS>.png
sessions/<sessionId>/*-desktop.png      # only when MOORE_CAPTURE_MODE includes desktop
```

## metadata.json

```json
{
  "schemaVersion": 1,
  "sessionID": "ses_...",
  "updatedAt": "2026-12-20T16:20:00.000Z",
  "screenshots": [
    {
      "id": "shot-<sha256-prefix>",
      "sequence": 1,
      "eventId": "evt-...",
      "capturedAt": "2026-12-20T16:20:00.000Z",
      "eventType": "prompt",
      "tool": null,
      "reason": "prompt",
      "file": "sessions/ses_.../001-prompt-20261220-162000000.png",
      "sha256": "...",
      "bytes": 12345,
      "targetUrl": "http://127.0.0.1:4129/",
      "method": "playwright|chrome-headless-cli|powershell-copyfromscreen|...",
      "extraFiles": ["optional-desktop-companion-basename.png"],
      "moore": {
        "ok": true,
        "verb": "step",
        "event": "prompt",
        "automatonId": "aut-...",
        "automatonName": "harness-session:opencode-tui:ses_...",
        "state": "ACTIVE",
        "stepCount": 1,
        "compileOk": true
      },
      "repo": {
        "name": "<owner>/<repo>",
        "branch": "main"
      }
    }
  ]
}
```

`extraFiles` lists basenames only (no absolute local paths). The commit SHA and push status for each capture are recorded in the local sidecar session state (`<dataDir>/sessions/<sessionId>.json`) and `events.ndjson`, not inside the metadata file (a commit cannot contain its own hash).

## Rules

- Session IDs are sanitized to `[A-Za-z0-9_-]`; invalid/missing IDs become `unknown`.
- One PNG per accepted change event; sequence increments monotonically per session.
- No prompt text, command text, or file contents are stored in metadata (the local `events.ndjson` keeps only a 160-character `textPreview`).
- Direct commit/push by the sidecar (no PR review) because content is generated visual evidence.
- Default capture is the Moore Automaton UI page (`http://127.0.0.1:4129/`). Desktop capture is opt-in.
