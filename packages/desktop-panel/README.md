# Moore Automata desktop panel (OpenCode Desktop / Rune)

A native Psychoscript GUI plugin that adds the Moore Automata side panel to OpenCode Desktop (Rune).

- Plugin id: `moore-automata`
- Contract: `1.22`
- Capabilities: `network`, `embeds`
- Entry: `init.js`

## What it adds

- A **Moore Automata** tab in the session side panel (`ctx.AddPanel`), next to Review, Orchestrators & Backlog, and Terminal.
- A **Toggle panel** command (`mod+alt+m`) and launcher entry.
- A **moon titlebar item** cycling the color scheme System → Dark → Light. The initial value is the app's system default (`Theme.Scheme()`), and the menu/dropdown entries are untouched.
- Panel header:
  - **Attach** dropdown at the top left, populated by `GET http://127.0.0.1:4129/api/harnesses/discover` (manual refresh and on-demand focus/visibility refresh only; no background polling timer).
  - Online/Offline pill for the debugger (`/api/health`), Reload, Open Hollow Shell, and Canvas stage quick link.
  - Discovery summary and current attached harness pill.
- Panel tabs:
  - **Hollow Shell** — single isolated embed of `http://127.0.0.1:4129/?panels=1|2&theme=…`, with `http://127.0.0.1:4129/?embed=canvas-stage&theme=…` as the canvas-stage quick link. When `Embeds.Available() === false`, shows a lightweight non-embed status fallback with the same quick links.
  - **Harnesses** — all detected harnesses (Windows, WSL, Docker, PATH), with supported/unsupported status, running state, version, surfaces, debug capabilities, capability mapping line (core object count, roles, gates), and per-harness Attach buttons. Unsupported agentic harnesses are highlighted in red (`status-danger`) and cannot be attached.
- **Sections** row that opens the sibling side-panel tabs through the app's layout service:
  - Review → `review:changes`
  - Orchestrators → `orchestrator-backlog:main`
  - Terminal → `terminal:main`

## Configuration

Optional plugin options in `opencode.json` (read via `ctx.options`):

```json
{ "moore-automata": { "debuggerUrl": "http://127.0.0.1:4129" } }
```

## Install

Copy this folder to:

```
%APPDATA%\rune-opencode.stable\plugins\moore-automata\
```

Restart OpenCode Desktop and approve the one-time plugin trust prompt. The app hashes the plugin files; changing them asks again.

## Not achievable from a plugin

OpenCode Desktop (Rune) draws its hamburger menu, titlebar icons (sidebar toggle, search, automations), session tab strip, and window-control bezel in Rust. A Psychoscript plugin cannot remove those icons, disable tabs, or extend the titlebar paneling over the window controls. Those changes need a Rune shell fork built with Rust 1.99.1 and MSVC (not installed on this machine).
