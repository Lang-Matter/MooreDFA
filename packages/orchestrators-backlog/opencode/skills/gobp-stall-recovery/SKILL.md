---
name: gobp-stall-recovery
description: Detect stalled orchestrators or subagents across all 12 failure modes via offline `gobp_app_detect_stalls`, separate auto-recoverable stalls from HUMAN_GATE_OR_EXTERNAL_BLOCK escalations, and build/spawn a recovery directive on OpenCode.
---

# `/gobp-stall-recovery` — 12-Mode Stall Detection & Recovery (OpenCode)

Use this skill whenever the user invokes `/gobp-stall-recovery`, asks why an orchestrator or subagent is stuck, or wants stalled agents diagnosed and recovered on OpenCode.

## Execution Steps

1. **Audit offline first:** Call `gobp_app_detect_stalls` (MCP server key `gobp`):
   ```json
   {
     "sessionId": "<current root ses_... ID if known>",
     "includeTaxonomy": true
   }
   ```
   OpenCode trees are read from the local `opencode.db` (read-only): liveness (`running`/`idle`/`killed`/archived), lineage, backlog and policy checks work; tail-level transcript modes (`HUNG_TOOL_OR_COMMAND`, tool error loops, truncation bursts) are limited because OpenCode has no JSONL transcript tail. Report that limitation when findings are sparse.
2. **Respect false-positive & human-gate boundaries:**
   - `waiting_on_children` parents are **NOT** stalled — leave them undisturbed.
   - Any `HUMAN_GATE_OR_EXTERNAL_BLOCK` finding (`autoRecoverable: false`: MFA, OAuth/401, 402/billing, quota, CAPTCHA, web handoff, unanswered question) MUST **never** be auto-bypassed. Surface it verbatim prefixed with `[From: Stall Recovery Orchestrator]`.
3. **If `autoRecoverableCount === 0`:** Report the healthy/waiting/killed/human-gate summary and stop cleanly.
4. **If `autoRecoverableCount > 0`:**
   - Call `gobp_app_build_stall_recovery_plan` (`spawnScope: "nested-sub-orchestrator"` by default, or `"new-session"` when requested).
   - Present `panelUrl` from `gobp_open_stalled_agents_panel` / `gobp_open_orchestrator_panel` when the user wants the visual Stalls view.
   - Spawn a fresh **Stall Recovery Orchestrator** via the OpenCode `subagent` tool (or report the `new-session` directive) passing the generated `directive` verbatim; instruct it to pair with a `debug-investigator` subagent when that agent is available.
   - Use the playbook entries in the report for each stall code; use the `subagent` tool with `sessionID` to nudge, or ask the user before cancelling/restarting sessions.
5. **Verify recovery:** Re-run `gobp_app_detect_stalls` after fixes until `autoRecoverableCount === 0`, then report resolved agents and remaining human-gate escalations.
