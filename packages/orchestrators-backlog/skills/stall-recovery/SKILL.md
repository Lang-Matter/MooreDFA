---
name: stall-recovery
description: Detect stalled orchestrators or subagents across all 12 failure modes via offline `app_detect_stalls`, separate auto-recoverable stalls from `HUMAN_GATE_OR_EXTERNAL_BLOCK` escalations, and spawn a Stall Recovery Orchestrator paired with an OMA `debug-investigator` subagent to resolve them.
---

# `/stall-recovery` — 12-Mode Stall Detection & Auto-Recovery Debugger

Use this skill whenever the user invokes `/stall-recovery`, asks why an orchestrator or subagent is stuck, or wants stalled agents automatically diagnosed and resolved.

## Execution Steps

1. **Audit offline first:** Call `app_detect_stalls` on MCP server `orchestrator-backlog_gobp`:
   ```json
   {
     "sessionId": "<current root session UUID if known>",
     "includeTaxonomy": true
   }
   ```
2. **Respect false-positive & human-gate boundaries:**
   - Agents classified as `waiting_on_children` (parent cleanly awaiting `>= 1` healthy running descendant) are **NOT** stalled — leave them undisturbed.
   - Any `HUMAN_GATE_OR_EXTERNAL_BLOCK` finding (`autoRecoverable: false`: MFA, OAuth/401, 402/billing, quota, CAPTCHA, `web_handoff` pause, unanswered `ask_question`) MUST **never** be auto-bypassed. Surface it verbatim to the user prefixed with `[From: Stall Recovery Orchestrator]`.
3. **If `autoRecoverableCount === 0`:** Report the healthy/waiting/killed/human-gate summary and stop cleanly.
4. **If `autoRecoverableCount > 0`:**
   - Call `app_build_stall_recovery_plan` (`spawnScope: "nested-sub-orchestrator"` by default, or `"new-session"` when requested) to build the redacted, targeted recovery directive.
   - Spawn a fresh **`Stall Recovery Orchestrator`** via `invoke_subagent` (or dispatch the `new-session` directive when requested) passing the generated `directive` verbatim.
   - The `Stall Recovery Orchestrator` MUST spawn an OMA **`debug-investigator`** subagent (`TypeName: "debug-investigator"`, `Role: "Stall Root-Cause Debugger"`) to diagnose and fix each stall according to its playbook:
     - `NO_HEARTBEAT_ACTIVE` / `HUNG_TOOL_OR_COMMAND` / `MUTUAL_WAIT_OR_CYCLIC_DEPENDENCY`: unblock via `send_message`, add non-interactive guards (`GIT_TERMINAL_PROMPT=0`), or kill & respawn hung workers.
     - `ORPHANED_SUBAGENT_WAIT` / `UNCORRELATED_SPAWN_ZOMBIE` / `DEAD_RELAY_PATH`: preserve unintegrated output, clean dead/zombie slots via `manage_subagents`, respawn replacement workers, and re-wire parent lineage.
     - `REPEATED_TOOL_ERROR_LOOP` / `REVIEW_OR_RALPH_LOOP_STAGNATION`: root-cause repeating errors, patch with regression tests, break ping-pong cycles, and advance FSM state.
     - `INTER_PR_OR_QUEUE_IDLE_GAP`: pop and dispatch the next ready backlog/queue task.
     - `CONTEXT_COMPACTION_OR_BUDGET_THRASH` / `TRANSCRIPT_GROWTH_OR_OVERSIZED_TRUNCATION`: hand off compact verified state into a fresh context-clean conversation and bound future file reads.
5. **Verify recovery:** Re-run `app_detect_stalls` after fixes until `autoRecoverableCount === 0`, then report resolved agents and any remaining human-gate escalations.
