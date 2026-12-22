# Method 1 — Win32 window reparenting (`SetParent`)

Mounts a **running GUI window** (or a terminal window hosting a TUI) directly inside a Moore Automata host window with native Win32 reparenting. No capture pipeline: the target keeps rendering itself inside the host.

## Files

- `Mount-Reparent.ps1` — list windows, embed a target window in a WinForms host (or an existing host HWND), and restore it on close.
- `../test-target/TestTarget.ps1` — small WinForms target used to verify the mount.

## Usage

```powershell
# List open windows (pid, process, title, hwnd)
powershell -NoProfile -ExecutionPolicy Bypass -File dev\mount\win32-reparent\Mount-Reparent.ps1 -List

# Embed a running window in a Moore mount host window (close host to detach/restore)
powershell -NoProfile -ExecutionPolicy Bypass -File dev\mount\win32-reparent\Mount-Reparent.ps1 -TargetPid 1234 -Width 1100 -Height 760

# Embed a window into an existing host HWND (e.g. a Moore embed panel)
powershell -NoProfile -ExecutionPolicy Bypass -File dev\mount\win32-reparent\Mount-Reparent.ps1 -TargetPid 1234 -HostHwnd 5678 -Width 800 -Height 520

# Restore a window left embedded by -HostHwnd mode
powershell -NoProfile -ExecutionPolicy Bypass -File dev\mount\win32-reparent\Mount-Reparent.ps1 -Restore
```

`-TargetTitle` matches a window title regex instead of a PID. `-AutoCloseSeconds N` closes the host automatically (useful for tests). State is kept in `%USERPROFILE%\.local\share\opencode\moore-automaton\mount-reparent-state.json`.

## How it works

1. Records target HWND, original parent, style, and screen bounds.
2. Clears `WS_POPUP`, sets `WS_CHILD`, adds the host, calls `SetParent(target, host)`, moves the child to fill the host panel, and keeps it sized on host resize.
3. Verifies `GetParent(target) == host`.
4. On host close (or `-Restore`): hides, restores original parent/style/bounds, shows the window again.

## Verified on this machine

With `TestTarget.ps1` (classic Win32 WinForms window):

- Embed into a WinForms host: `parentVerified: true`, `setParentError: 0`, host window titled `Moore Automata Mount Host - Moore Mount Test Target`.
- Auto-close after 6 s restored the target; its process stayed alive with the same HWND and title.

## Limits

- Cross-process focus/activation uses normal Windows activation; DPI awareness of host and target should match.
- DirectComposition / WinUI / UWP / Chromium / Electron windows may render blank or refuse reparenting; use `window-stream` for those.
- The host and target must be on the same desktop/session. AppContainer isolation blocks cross-window interaction; reparenting must be done by a host outside the container, or the AppContainer must be brokered.
