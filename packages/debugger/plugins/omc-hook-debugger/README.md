# OMC Hook Debugger (`omc-hook-debugger`)

A zero-mock Claude Code plugin providing static configuration auditing, Mod `register.js` fail-closed verification, live child-process hook dry-running, and latency profiling over a 4-tool JSON-RPC 2.0 stdio MCP server.

## Install

```text
/plugin install omc-hook-debugger --marketplace <owner>/<repo>
```

## Architecture

| Component | Path | Responsibility |
| --- | --- | --- |
| Plugin Manifest | `.claude-plugin/plugin.json` | Strict-validated Claude Code plugin metadata & MCP wiring |
| MCP Config | `.mcp.json` | Registers `omc-hook-debugger` stdio server on Bun |
| Claude Code Mod | `hooks/hooks.json`, `hooks/register.js` | Registers `/hook-debug`, `hook_debugger_status`, `hook_debugger_guard`, enforces `model: 'sonnet'`, and guards gating hooks with `.catch` handlers |
| Debugger Engine | `src/hook-debugger.ts` | Static `.claude/settings.json` + `plugins/*/hooks/hooks.json` auditor, regex/`\b` anchor analyzer, Mod `.catch` checker, real child-process `dryRunHook`, and latency profiler |
| Stdio MCP Server | `scripts/hook-debugger-mcp.mjs` | Exposes 4 live tools over JSON-RPC 2.0 stdio |
| Audit Workflow | `workflows/hook-audit-workflow.js` | End-to-end hook audit and profiling workflow locked to `model: 'sonnet'`, `effort: 'medium'` |
| Subagent & Skill | `agents/hook-auditor.md`, `skills/omc-hook-debugger/SKILL.md` | Forensic hook auditor pinned to `model: sonnet`, `effort: medium` |

## MCP Tools (`omc-hook-debugger`)

1. `hook_audit_workspace` — Audit `.claude/settings.json` and `plugins/*/hooks/hooks.json` for event validity, regex/anchor bugs, script existence, and Mod fail-closed `.catch` coverage.
2. `hook_dryrun_event` — Spawn a real hook command subprocess, pipe a JSON payload to stdin, and return latency, exit code, stdout JSON decision, `additionalContext`, and stderr.
3. `hook_list_mods` — Inventory all plugin Mods (`register.js`), registered events, tools, commands, and `.catch` handler coverage.
4. `hook_latency_profile` — Execute repeated real subprocess dry-runs and report `minMs`, `maxMs`, `avgMs`, `p50Ms`, `p95Ms`, and outcome consistency.

## Verification

```powershell
claude plugin validate --strict plugins/omc-hook-debugger
bun test plugins/omc-hook-debugger/tests/hook-debugger.test.ts
```
