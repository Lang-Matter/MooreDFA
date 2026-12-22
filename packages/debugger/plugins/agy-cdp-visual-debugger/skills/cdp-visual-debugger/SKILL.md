---
name: cdp-visual-debugger
description: Live Chrome DevTools Protocol (CDP) visual X-Ray debugger and MCP App for Antigravity. Inspects any URL with real Performance.getMetrics, bounding-box/z-index overlays, WCAG contrast & hit-target audits, state diffs, and DOM MutationObserver click traces.
---

# Antigravity CDP Visual Debugger

Use the `agy-cdp-debugger` MCP server (and its `ui://cdp-visual-debugger/app.html` interactive side-pane MCP App) to diagnose live web UIs using real headless Chrome CDP telemetry.

## Available MCP Tools

- `cdp_xray_url(url, includeCompact?, includeScreenshots?)` — Real `CDPSession` inspection capturing `Performance.getMetrics`, Desktop (`1280x800`) + Compact (`420x720`) PNG screenshots, bounding-box geometry, z-index stacking layers, horizontal overflow offenders, `< 24x24px` hit targets, WCAG contrast risks, network timings, and console errors.
- `cdp_trace_interaction(url, clickSelector, settleMs?)` — Installs a live `MutationObserver` + CDP `Performance.getMetrics` before/after clicking `clickSelector`, returning exact mutated nodes, attribute diffs, layout thrash deltas, and before/after screenshots.
- `cdp_compare_states(urlA, urlB)` — Diffs two URLs, viewports, or theme states (`?theme=dark` vs `?theme=light`) across DOM node delta, `LayoutCount` delta, `JSHeapUsedSize` delta, overflow delta, and bounding-box layout shifts.
- `cdp_list_snapshots(limit?, kind?, snapshotId?)` — Reads persisted SQLite WAL time-travel snapshots.
- `cdp_export_overlay_html(snapshotId, outputPath?)` — Exports a standalone interactive HTML visual debugger report.

## Interactive Side-Pane UI (`ui://cdp-visual-debugger/app.html`)

When rendered inside Antigravity's MCP App pane, the UI exposes live `Inspect URL` (`cdp_xray_url`) and `Trace Click` (`cdp_trace_interaction`) controls, interactive SVG bounding-box inspection, a z-index layer slicer, and a time-travel snapshot scrubber.
