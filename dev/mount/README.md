# Letter A — mounting live agentic tools into Moore Automata

Goal: take a **currently open** agentic tool (TUI or GUI) and mount it inside the Moore Automata GUI, so Moore can observe and drive it while it keeps running.

## Research summary

### App Containers (Windows AppContainer)

- AppContainer is a Windows sandbox isolation model (lowbox token with capability SIDs and an explicit ACL grant list). Microsoft documents it as **isolation**, including **window isolation** ("the AppContainer environment prevents the application from affecting other application interfaces"): <https://learn.microsoft.com/en-us/windows/win32/secauthz/appcontainer-isolation>.
- It is not a presentation or window-mounting API. An AppContainer process can be started, restricted, and captured, but to show its UI inside another app you still need one of the transports below (reparenting, frame capture, or terminal/PTY streaming). AppContainer is therefore the **security wrapper** around a mount, not the mount itself. On this machine the existing `agent-wrapper-backup-appcontainer` repo holds a live AppContainer demo for that isolation layer.
- Related isolation options already on this machine: Windows Virtual Desktop wrappers (`oh-my-agent-environments`), Windows Sandbox (requires restart), Hyper-V/separate-user wrapper.

### Method 1 — Win32 window reparenting (`SetParent`)

- Embed another process's top-level HWND inside a host window with `SetWindowLongPtr(GWLP_STYLE)` (drop `WS_POPUP`, add `WS_CHILD`) and `SetParent(child, host)`, then `MoveWindow` to fill the host panel.
- Native, zero-copy, fully interactive when it works; the target keeps running in its own process.
- Known constraints ([StackOverflow: embedding HWND into external process using SetParent](https://stackoverflow.com/questions/170800/embedding-hwnd-into-external-process-using-setparent), [various SetParent issues](https://stackoverflow.com/questions/11355730/various-issues-using-setparent-to-embed-window-into-external-process)): cross-process input/activation and focus quirks (`AttachThreadInput`), DPI-awareness mismatch, window styles need fixing after reparenting, and DirectComposition / UWP / WinUI / Chromium-based windows often refuse or render blank. Must record and restore original parent/style/bounds.
- TUI inside a terminal window can be reparented as a window too (the terminal is the HWND), though the terminal's own tabs/chrome come along.

### Method 2 — Window capture streaming + input forwarding (WGC / PrintWindow)

- Microsoft's `Windows.Graphics.Capture` captures a display or application window into frames for interactive experiences: <https://learn.microsoft.com/en-us/windows/apps/develop/media-authoring-processing/screen-capture>.
- Capturing pixels works for **any** visible window (including DirectComposition/WinUI/Chromium windows that cannot be reparented) and never touches the target process. Interactivity comes from forwarding pointer and keyboard events to the target window (`PostMessage` for background delivery, `SendInput` after focus for raw-input apps).
- Our implementation uses a dependency-free `PrintWindow(PW_RENDERFULLCONTENT)` capture with a `BitBlt` screen-DC fallback and a `TcpListener` HTTP/MJPEG server, so it runs with the .NET Framework `csc.exe` already on the machine. WGC is the production upgrade path (GPU frames, no occlusion issues, capture border).

### Method 3 — Terminal attach (tmux / ConPTY / console buffer)

- For TUIs, mount the **terminal stream**, not pixels.
- **WSL tmux bridge**: `wsl.exe -d <distro> -- script -q -c "tmux new-session -A -s <session>" /dev/null` gives a PTY inside WSL whose bytes flow over pipes; stream them to xterm.js in the Moore panel and send keystrokes back. An already-running TUI is attachable when it runs inside tmux (`tmux new-session -s name '<tool>'`); `tmux ls` discovers sessions, and `tmux resize-window` handles resizes.
- **Native Windows console attach**: `AttachConsole(pid)` attaches the bridge to a running console process; `ReadConsoleOutput` / `ReadConsoleOutputCharacter` snapshots its screen buffer and `WriteConsoleInput` injects key events ([AttachConsole — Microsoft Learn](https://learn.microsoft.com/en-us/windows/console/attachconsole), [Attaching to a Console](https://learn.microsoft.com/en-us/windows/console/attaching-to-a-console)). This mirrors classic consoles and console clients; ConPTY-hosted redraw-heavy TUIs may behave best with the PTY/tmux route.
- Related ecosystem tools found in research: webmux / muxdeck (xterm.js over WebSocket attached to tmux) — same transport, built into Moore Automata here without an external service.

## Top three methods implemented in this directory

| # | Directory | Transport | Best for | Limits |
|---|---|---|---|---|
| 1 | [`win32-reparent/`](win32-reparent/) | Native `SetParent` embedding + restore | Classic Win32 GUIs and terminal windows; lowest overhead | DirectComposition / WinUI / Chromium windows may render blank or refuse; host and target must be on the same desktop |
| 2 | [`window-stream/`](window-stream/) | PrintWindow/BitBlt → MJPEG + PostMessage input | Any visible GUI window, including modern GPU-composited apps; read-only observation | Frame-rate/occlusion limits for GDI capture; background input reaches only apps that process window messages |
| 3 | [terminal-attach/](terminal-attach/) | WSL tmux PTY bridge over WebSocket + xterm.js; native console buffer attach helper | TUIs (OpenCode, Claude Code, Codex, Antigravity, shells) | WSL TUIs need tmux for live attach; native console attach is snapshot/polling based |

Each folder contains its own README with run and verification instructions. All three expose loopback-only endpoints so the Moore Automata side panel can embed them (`ui.embed`) or link to them from the Attach flow.
