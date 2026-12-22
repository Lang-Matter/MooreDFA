# Method 3 — Terminal attach (WSL tmux PTY bridge + native console helper)

Mounts a **running TUI** (OpenCode, Claude Code, Codex, Antigravity, shells, etc.) into the Moore Automata GUI by streaming its terminal, not pixels.

## Files

- `TerminalServer.ts` — Bun HTTP + WebSocket server:
  - **WSL tmux mode (default)** — validates `--session` against `^[A-Za-z0-9_.-]{1,64}$`, ensures the tmux session exists, attaches via `wsl.exe -d <distro> -- env MOORE_TMUX_SESSION=<session> script -q -c 'exec tmux attach-session -t "$MOORE_TMUX_SESSION"' /dev/null` (no session interpolation into the `script -c` string), streams raw PTY bytes over `/ws`, sends keystrokes back, forwards clamped/debounced resizes with `tmux resize-window`, and detaches cleanly (`Ctrl-b d`) when the browser disconnects so the session keeps running.
  - **Security** — strict loopback `Origin` check on all requests (`403` for cross-origin); per-launch random token required on `/ws` (`?token=` or `X-Moore-Token`) and `POST /input` (`X-Moore-Token`). The token is printed in the startup JSON and injected into the served HTML page.
  - **Console PID mode (`--pid <pid>`)** — polls `ConsoleAttach.exe snapshot` into `/grid` and forwards typed input through `ConsoleAttach.exe send`.
- `ConsoleAttach.cs` + `build-console.ps1` — C# console helper: `AttachConsole(pid)` → `CONOUT$` `ReadConsoleOutputCharacterW` snapshot and `CONIN$` `WriteConsoleInputW` key injection.
- `public/index.html` — xterm.js terminal (xterm 6 + fit addon served from `node_modules` at `/vendor/...`).
- `public/console.html` — grid view for console PID mode.

## Usage

```powershell
cd dev\mount\terminal-attach
bun install

# WSL tmux mode (attaches to an existing session or creates it)
bun run TerminalServer.ts --port 4186 --distro Ubuntu-26.04 --session agents
# -> http://127.0.0.1:4186/

# To attach an already-running TUI, run it inside tmux in WSL, e.g.:
#   tmux new-session -s agents 'claude'
# or
#   tmux new-session -s agents 'opencode'
# /api/sessions lists the current tmux sessions.

# Native Windows console mode
powershell -NoProfile -ExecutionPolicy Bypass -File build-console.ps1
bun run TerminalServer.ts --port 4187 --pid 1234
# -> http://127.0.0.1:4187/  (grid view, polls /grid, posts /input)
```

## Verified on this machine

- WSL tmux over WebSocket (`--session moore-live2`, Ubuntu-26.04):
  - initial PTY stream 1.1 KB of ANSI; `{"type":"input","data":"echo SES-A\r"}` → output contains `SES-A`.
  - Disconnect + reconnect: `SES-B` works; `/api/sessions` lists `moore-detach-test` and `moore-live2` after reconnects (clean detach keeps sessions alive).
  - `/vendor/xterm.js` (488,663 bytes), `/vendor/addon-fit.js`, `/vendor/xterm.css` served.
- Native console helper against a classic `cmd.exe` console (PID 29560):
  - `snapshot --pid 29560` returned the console grid (`FRESH> echo ABC123`, `ABC123`).
  - `send --pid 29560 --text "echo CONSOLE-WEB-OK" --enter` executed in the console; subsequent snapshot/grid contained `CONSOLE-WEB-OK`.
- Console-mode HTTP server (`--port 4187 --pid 29560`): `/grid` returned `ok: true` with the screen rows; `POST /input` executed typed text.

## Limits

- TUIs that were not started inside tmux cannot be attached live through the WSL route; wrap future sessions with `tmux new-session -s <name> '<tool>'`. `ConsoleAttach.exe` covers classic Windows consoles by screen-buffer snapshot + key injection; window-stream covers terminal windows whose process refuses `AttachConsole` (for example some ConPTY-hosted clients).
- Loopback only, origin-checked, and token-authenticated while running; treat the per-launch token as a secret and stop the server when not mounting.
