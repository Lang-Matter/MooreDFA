# Photo / Screenshot History and Why Fewer Photos Are Being Taken

## How photos were captured earlier

Earlier "photos" in the threads were PNG screenshots produced by scripts and then pulled into the conversation by the agent's `read` tool on the PNG path. The `read` tool returns a content list containing a `file` part (image), which is what renders the picture to the user. Evidence from `opencode.db` (`session_part` where `state.content` contains `type: "file"`):

| Method | Example scripts / files | Sessions |
| --- | --- | --- |
| Playwright / CDP `page.screenshot()` | `agentic-debugger-service/debugger-service/e2e/capture-review-shots.mjs`, `verify-reverse-drive.mjs` (`.omc/state/moore-release-1.0-proof.png`); `antigravity-orchestrator-backlog-plugin/verification/screenshots/*.png`; `gobp-ui-shots/*.png` | `ses_d70e032b` (22 images), `ses_d70bfb5c` (23), `ses_d70e032a` (9), `ses_d6fc8f30` (4), `ses_d6f974f2` (19) |
| PowerShell `System.Drawing` `CopyFromScreen` desktop capture | `desktop-shot.png`, `desktop-shot2/4/5.png`, `vd-demo/desktop3-*.png`, `vd-demo/desktop4-*.png`, `vd-demo/desktop5-*.png` | `ses_d6c65dec` (11 images read, 13:22–15:19 UTC), `ses_d6c53bfc` (16 images read, 13:43–14:04 UTC), `ses_d6c37c07` (3), `ses_d6c333e2` (1) |
| OBS / Preview Fabric source screenshot (`GetSourceScreenshot`) | `antigravity-live-shot.png`, `antigravity-live-final.png` (OBS scene `Antigravity Live` captured in `preview-fabric`) | `ses_d6c65dec`, `ses_d6c0467c`, `ses_d6be1ffb` |
| PointBreak right-click capture | `~/.pointbreak/captures/cap-*/full.png`, `crop.png`, `window.png` | `ses_d70d29a3` |

The user saw those PNGs because the agent read them with the image-capable `read` tool; tool output showed `content: ['text', 'file']`. There was no reveal step beyond that: capture script -> PNG on disk -> `read` -> image part in the thread.

## Why fewer photos are being taken now

- Capture was always **ad hoc per task**, not a workflow requirement: earlier UI/verification sessions ran Playwright/desktop scripts manually, then newer oma-mode orchestrators (15:04 UTC onward in `ses_d6c0467c`, and most review/judge children) were text/code-only tasks with no visual artifact gate, so image reads dropped to 0 for new sessions after 15:04 UTC (only `ses_d6c65dec` up to 15:19 UTC and `ses_d6c53bfc` up to 14:04 UTC read images).
- No plugin hook, automation, or memory rule triggered a screenshot on change; OBS recording was continuous video rather than per-change PNGs with metadata.
- The `moore-automaton` work had its own capture scripts (`capture-review-shots.mjs`, `verify-reverse-drive.mjs`) but they were run only during manual E2E, not attached to live OpenCode work.

## How v1 restores photos permanently

1. The installed OpenCode plugin forwards `prompt`, completed `tool.execute.after`, and `experimental.idle` events to the loopback sidecar.
2. The sidecar steps the session's Moore automaton and captures a PNG on **every accepted change** (`Playwright` -> `Chrome headless CLI` fallback).
3. Every PNG is pushed to the private no-review repo configured by `MOORE_SCREENSHOT_REPO` with `metadata.json` and an `index.md` timeline, correlated to `sessionID`, tool, timestamp, and Moore state.
4. Optional desktop capture (`MOORE_CAPTURE_MODE=both|desktop`) restores the earlier desktop-photo look without making it the default.
