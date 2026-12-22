# AGY CDP Visual Debugger (Antigravity Plugin + MCP App)

Antigravity plugin and MCP App port of the zero-mock Chrome DevTools Protocol (CDP) Live Visual X-Ray Debugger, sharing the exact same real Playwright `CDPSession` engine and stdio MCP server with `plugins/omc-cdp-visual-debugger`.

## Components

- `plugin.json` — Antigravity plugin manifest (`skills: ["./skills"]`, `mcpServers: "./mcp_config.json"`).
- `mcp_config.json` — Wires `"agy-cdp-debugger"` to `bun` running `plugins/omc-cdp-visual-debugger/scripts/cdp-debugger-mcp.mjs` with `CDP_UI_APP_PATH` set to `ui/app.html` (`ui://cdp-visual-debugger/app.html`).
- `skills/cdp-visual-debugger/SKILL.md` — Antigravity skill instructions for invoking CDP X-Ray audits, state diffs, and DOM mutation tracing.
- `ui/app.html` — Self-contained Antigravity MCP App UI with interactive SVG bounding-box overlays, z-index layer slicer, time-travel snapshot scrubber, and live `cdp_xray_url` / `cdp_trace_interaction` JSON-RPC controls.
