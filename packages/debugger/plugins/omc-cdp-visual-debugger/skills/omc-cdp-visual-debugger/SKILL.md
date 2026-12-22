---
name: omc-cdp-visual-debugger
description: Live Chrome DevTools Protocol (CDP) visual X-Ray debugging, Performance.getMetrics profiling, bounding-box/z-index/overflow/hit-area/contrast inspection, time-travel state comparison, and DOM MutationObserver interaction tracing.
---

# OMC CDP Visual Debugger

Use this skill whenever inspecting a live web page, verifying responsive layout regressions, auditing WCAG contrast or hit-target sizes, diagnosing layout thrash after clicks, or generating a standalone visual X-Ray report.

## MCP Tools (Real Chrome CDP — Zero Mocks)

1. `cdp_xray_url` — Launch headless Chrome + real `CDPSession` (`DOM`, `CSS`, `Performance`, `Network`, `Runtime`, `Page`). Returns real `Performance.getMetrics`, bounding-box & z-index X-Ray boxes, overflow/clipped/small-hit/contrast risk counts, network timings, console errors, and Desktop (`1280x800`) + Compact (`420x720`) PNG screenshots persisted in SQLite WAL.
2. `cdp_compare_states` — Capture two URLs (or theme variants like `?theme=dark` vs `?theme=light`) and compute exact DOM node delta, `LayoutCount` delta, `JSHeapUsedSize` delta, overflow delta, and per-selector bounding-box layout shifts.
3. `cdp_trace_interaction` — Install a live `MutationObserver` + CDP `Performance.getMetrics` before/after clicking `clickSelector`, returning mutated DOM nodes, attribute diffs, layout thrash deltas, and before/after screenshots.
4. `cdp_list_snapshots` — Browse or retrieve persisted snapshots from SQLite WAL for time-travel inspection.
5. `cdp_export_overlay_html` — Export any snapshot into a standalone interactive X-Ray Debugger HTML report.

## Recommended Workflow

1. Run `cdp_xray_url` on the target URL.
2. Log summary telemetry to the Claude Code GUI Pane with `cdp_xray_session_note`.
3. If an interactive control changes layout or state, run `cdp_trace_interaction` on its CSS selector.
4. Before and after a fix (or across light/dark themes), run `cdp_compare_states` to quantify exact layout shift and performance deltas.
5. Optionally export a shareable report with `cdp_export_overlay_html`.
