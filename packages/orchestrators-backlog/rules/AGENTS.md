# Targeted Orchestrator Routing Rules

When a user message begins with `/oma-orchestration [recipient] ...`, `/oma-orchestration {recipient} ...`, `/reply-agent [recipient] ...`, `/reply-agent {recipient} ...`, or a leading `[recipient]` / `{recipient}` token:

1. Call the offline MCP tool `app_resolve_recipient` (on server `orchestrator-backlog_gobp`) with the raw user prompt and active `sessionId` (and `callerConversationId` when known).
2. If `status` is `"resolved"`:
   - For `deliveryMode: "send_message"`, route the stripped `body` directly via `send_message` to `match.conversationId` (do NOT broadcast to the general session).
   - For `deliveryMode: "parent_relay"`, send a concise relay message to `relayHopConversationId ?? relayParentConversationId` (referencing `lcaConversationId` on cross-branch hops) containing the exact target `conversationId`, `role`, and `body` so the relay chain forwards it precisely.
   - For `deliveryMode: "spawn_new_sub_orchestrator"`, honor the requested role and spawn a nested sub-orchestrator using `invoke_subagent` with the provided `body` instructions.
3. If `status` is `"ambiguous"`, list all returned `candidates` (role, `typeName`, status, short `conversationId`) and ask which candidate should receive the message before calling `send_message`.
4. If `status` is `"not_found"`, report that no matching live orchestrator or subagent exists in the active session and do not silently drop or misroute the message.
5. Never disable CSP, telemetry blocks (`DO_NOT_TRACK=1`), or offline containment checks.

## Stall Detection & Auto-Recovery

When an agent/orchestrator appears stalled or `/stall-recovery` is invoked:

1. Run offline `app_detect_stalls` (and `app_build_stall_recovery_plan` when `autoRecoverableCount > 0`) on server `orchestrator-backlog_gobp`.
2. Leave healthy `waiting_on_children` parents undisturbed.
3. For auto-recoverable stalls, spawn a `Stall Recovery Orchestrator` paired with an OMA `debug-investigator` subagent (`Role: "Stall Root-Cause Debugger"`), resolve each stall using its playbook, and re-run `app_detect_stalls` until `autoRecoverableCount === 0`.
4. NEVER auto-bypass `HUMAN_GATE_OR_EXTERNAL_BLOCK` items (auth/MFA/CAPTCHA/billing/quota/unanswered questions); surface them with `[From: Stall Recovery Orchestrator]`.

## Review, Pipeline & Spawn-Policy Objects (opt-in only)

No review loop, minimum reviewer count, minimum iteration count, gate, or reviewer requirement is imposed by default. Do not run a Ralph loop or spawn reviewer/QA subagents unless the user asks for review or the current task explicitly requires it. `app_get_review_settings` policy objects are optional, user-configured preferences: honor them only when the user has explicitly set them for the scope; named presets (`fast-3-pass`, `trinity-8-12`, `frontier-11-15`) are opt-in and are never applied implicitly. Never block completion or spawn reviewers solely because a policy object exists.

When spawning subagents or sub-orchestrators, set the effort level appropriate to the subagent, role, and task. An orchestrator's effort level propagates to its sub-orchestrators and persists through every depth unless the task explicitly requires a different level.
