# Method 2 — Window capture stream + input forwarding (`window-stream`)

Streams a **running GUI or terminal window** as MJPEG into any browser or embedded web surface, and forwards mouse/keyboard input back to the window. Works for windows that cannot be reparented (GPU-composited, Electron/Rune, WinUI, browsers).

## Files

- `CaptureServer.cs` — dependency-free C# 5 (.NET Framework) capture + HTTP server: `PrintWindow(PW_RENDERFULLCONTENT)` with `BitBlt` fallback, JPEG encoding, MJPEG stream, `/targets`, `/select`, `/input`, `/status`, `/frame.png`.
- `build.ps1` — compiles with the .NET Framework `csc.exe` already on Windows (`MooreWindowStream.exe`).
- `index.html` — dark UI: target picker, MJPEG view, pointer + wheel + optional keyboard forwarding.
- `../test-target/TestTarget.ps1` — verification target.

## Usage

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File dev\mount\window-stream\build.ps1

# List visible windows
.\dev\mount\window-stream\MooreWindowStream.exe list

# Serve a specific window (by PID or HWND) on loopback
.\dev\mount\window-stream\MooreWindowStream.exe serve --pid 1234 --port 4185 --fps 10 --max-width 1200 --quality 60

# Open http://127.0.0.1:4185/ in a browser, or embed it:
#   http://127.0.0.1:4185/?embed=1
```

Endpoints (loopback Origin + per-launch token; GET reads, POST state changes):

Every endpoint except the served page requires the per-launch random token (printed at startup and injected into the
served `index.html`) via the `X-Moore-Token` header or `?token=`. Browser requests with an `Origin` header must be
strict loopback (`http://127.0.0.1:*`, `http://localhost:*`, or `http://[::1]:*`); cross-origin requests get `403`.

| Endpoint | Purpose |
|---|---|
| `GET /` | Capture UI (`?embed=1` hides the toolbar; token injected server-side) |
| `GET /stream.mjpg?token=` | Multipart MJPEG stream at `--fps` (capped at 4 concurrent streams) |
| `GET /frame.png?token=` | One JPEG frame (client area) |
| `GET /targets?token=` | Visible windows: `hwnd`, `pid`, `process`, `class`, `title`, `width`, `height` |
| `GET /status?token=` | Current target + client size + fps |
| `POST /select?hwnd=` | Switch the captured target at runtime (token required) |
| `POST /input?type=mouse&action=move\|down\|up\|wheel&x=0..1&y=0..1&button=left\|right&delta=1\|-1&drag=0\|1` | Pointer forwarding (token required) |
| `POST /input?type=text&value=<urlencoded>` | Text characters via `WM_CHAR` (works in the background) |
| `POST /input?type=key&key=Enter\|Tab\|…&action=down\|up` | Special keys (`keybd_event`, target brought to foreground) |
| `POST /input?type=focus` | Bring the target window to the foreground |

## Input delivery

- **Background**: `WM_CHAR` text goes to the last clicked child window (or the top-level window) without stealing focus.
- **System input**: mouse buttons, wheel, drag moves, and special keys use `SetForegroundWindow` (with `AttachThreadInput` fallback) + `SetCursorPos` + `mouse_event` / `keybd_event`. If foreground activation fails, mouse buttons fall back to `PostMessage`.

## Verified on this machine

Against `TestTarget.ps1` (window rect 640×420, client area 624×381):

- `GET /status?token=…` → `{"ok":true,"title":"Moore Mount Test Target","width":624,"height":381,"fps":10}`
- `GET /frame.png?token=…` → `200 image/jpeg`, valid JPEG at the client size (624×381), matching `/status` and `PostMouse`'s `GetClientRect` mapping
- `GET /stream.mjpg?token=…` → `multipart/x-mixed-replace`; a 5th concurrent stream gets `503` until a client disconnects
- `POST /input?type=text&value=A` then `B` → target log `TEXT A`, `TEXT AB`
- Mouse click forwarding on the target's button → target log `CLICK 1` (foreground activation confirmed: `GetForegroundWindow` = target HWND)

## Limits and security

- Bound to `127.0.0.1` only, and hardened with a strict loopback `Origin` check plus a per-launch random token on every API route; state-changing `/select` and `/input` require `POST`. The token is printed at startup and injected into the served page — treat it as a secret while the server is running and stop the server when not mounting.
- `PrintWindow`/`BitBlt` is GDI capture: occluded regions may show overlays, and frame rate is lower than GPU capture. Production upgrade: `Windows.Graphics.Capture` (WGC) frames plus the same input bridge.
- Raw-input games/apps that ignore posted messages need the system-input path.
