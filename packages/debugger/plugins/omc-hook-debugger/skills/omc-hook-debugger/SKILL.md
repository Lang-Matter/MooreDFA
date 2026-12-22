---
name: omc-hook-debugger
description: Audit Claude Code hook configurations (.claude/settings.json and plugins/*/hooks/hooks.json), verify Mod register.js fail-closed .catch handlers, dry-run real hook commands with stdin JSON payloads, and profile hook latency. Use when debugging blocked stops, broken regex matchers, or slow hooks.
---

# OMC Hook Debugger

Static auditor and live subprocess dry-run debugger for Claude Code hooks, Mods (`register.js`), and `.claude/settings.json`, backed by a 4-tool JSON-RPC 2.0 stdio MCP server (`omc-hook-debugger`).

## Operating Policy

- **Model & Effort Lock**: All auditing subagents and workflows execute on `model: sonnet` and `effort: medium`.
- **Live Subprocess Fidelity**: Dry runs execute the actual hook command via child process with real stdin JSON payloads, exact `performance.now()` timing, and full exit code / JSON decision capture.
- **Fail-Closed Mod Verification**: Audits every `plugins/*/hooks/register.js` module to confirm `export function register(on)` and `.catch(...)` fail-closed handlers on gating hooks (`tool.call`, `agent.spawn`).

## Core Workflows

1. **Workspace Hook Audit (`hook_audit_workspace`)**:
   - Scans `.claude/settings.json` and all `plugins/*/hooks/hooks.json`.
   - Checks event names, regex matcher compilation, broken `\b` word-boundary anchors, unquoted `${CLAUDE_PLUGIN_ROOT}` placeholders, missing script targets on disk, and Mod `.catch` hygiene.
2. **Live Hook Dry-Run (`hook_dryrun_event`)**:
   - Spawns a hook command directly with a sample stdin JSON payload.
   - Captures exact latency (ms), exit code (`0` allow vs `2` block vs crash), stdout JSON (`decision: "block"`, `additionalContext`), and stderr.
3. **Mod Discovery (`hook_list_mods`)**:
   - Lists every Claude Code Mod across `plugins/*/hooks/`, including registered events, slash commands, tools, and `.catch` fail-closed coverage.
4. **Latency Profiling (`hook_latency_profile`)**:
   - Executes repeated real subprocess dry-runs to compute `minMs`, `maxMs`, `avgMs`, `p50Ms`, `p95Ms`, and outcome stability.
