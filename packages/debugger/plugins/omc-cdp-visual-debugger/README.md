# OMC CDP Visual Debugger

A zero-mock Chrome DevTools Protocol (CDP) Live Visual X-Ray Debugger built for **Claude Code** (and shared with Antigravity via `plugins/agy-cdp-visual-debugger`).

## Install

```text
/plugin install omc-cdp-visual-debugger --marketplace <owner>/<repo>
```

## Features

- **Real Chrome DevTools Protocol (`CDPSession`)**: Enables `DOM`, `CSS`, `Performance`, `Network`, `Runtime`, `Page`, and `Log` domains on real headless Chrome via Playwright.
- **Dual-Viewport Visual X-Ray**: Captures real Desktop (`1280x800`) and Compact (`420x720`) PNG screenshots via `Page.captureScreenshot` alongside bounding boxes, z-index stacking layers, flex/grid containers, horizontal overflow offenders, clipped elements, `< 24x24px` hit targets, and WCAG contrast risks.
- **Visual Time-Travel State Diff (`cdp_compare_states`)**: Compares two URLs, themes, or viewports and computes DOM node delta, `LayoutCount` delta, `JSHeapUsedSize` delta, overflow delta, and per-selector bounding-box layout shifts.
- **Live DOM Mutation & Layout Thrash Trace (`cdp_trace_interaction`)**: Installs a live `MutationObserver` + CDP `Performance.getMetrics` before/after clicking any CSS selector.
- **SQLite WAL Time-Travel Store**: Persists every snapshot in `bun:sqlite` WAL so you can scrub across visual states and export standalone interactive HTML overlays.

## MCP Tools

| Tool | Purpose |
| --- | --- |
| `cdp_xray_url` | Inspect any URL with real CDP metrics, X-Ray audit, network/console capture, and dual screenshots |
| `cdp_compare_states` | Diff two URLs/themes/viewports across CDP metrics and layout shifts |
| `cdp_trace_interaction` | Trace DOM mutations and layout thrash before/after clicking a selector |
| `cdp_list_snapshots` | List or retrieve persisted SQLite WAL snapshots |
| `cdp_export_overlay_html` | Export a standalone interactive X-Ray Visual Debugger HTML report |

## Verification

```powershell
claude plugin validate --strict plugins/omc-cdp-visual-debugger
bun test plugins/omc-cdp-visual-debugger/tests/cdp-debugger.test.ts
bun .claude/hooks/fitness-ratchet.mjs --json plugins/omc-cdp-visual-debugger/ui/debugger-cockpit.html
```
