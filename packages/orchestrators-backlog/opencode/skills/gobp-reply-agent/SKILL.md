---
name: gobp-reply-agent
description: Parse `/reply-agent [recipient] ...` or `/reply-agent {recipient} ...`, resolve the exact live session and parent lineage via offline `gobp_app_resolve_recipient`, and route the message strictly to that agent on OpenCode.
---

# `/gobp-reply-agent` — Deterministic Targeted Reply (OpenCode)

Use this skill whenever the user invokes `/reply-agent [Name] <message>` or `/reply-agent {Name} <message>` on OpenCode.

## Execution Steps

1. **Resolve offline first:** Call `gobp_app_resolve_recipient` (MCP server key `gobp`):
   ```json
   {
     "input": "<exact user message>",
     "sessionId": "<current root ses_... ID if known>",
     "callerConversationId": "<your own ses_... ID if known>"
   }
   ```
   Session IDs come from the OpenCode session database (`ses_...`); legacy UUIDs are also accepted.
2. **Branch strictly on `status`:**
   - **`resolved` + `deliveryMode: "send_message"`**: On OpenCode, continue the matched session with the `subagent` tool: pass `sessionID: match.conversationId` and `prompt: body` (plus a short `description`). Do not broadcast to unrelated sessions. Confirm the exact role, `typeName`, and short ID back to the user.
   - **`resolved` + `deliveryMode: "parent_relay"`**: Continue the relay session (`relayHopConversationId ?? relayParentConversationId`) with the `subagent` tool, passing `routingInstruction` verbatim so the relay chain forwards strictly to the named agent.
   - **`resolved` + `deliveryMode: "general_session"`**: Handle `body` directly in the current session.
   - **`resolved` + `deliveryMode: "spawn_new_sub_orchestrator"`**: The user used `[spawn-new: <Role>]` — spawn a new session with the `subagent` tool using an appropriate OpenCode agent (or `build`/`general` when the role is descriptive) and pass `newOrchestratorRole` + `body` in the prompt.
   - **`ambiguous`**: Do **not** guess. Present `candidates` (`role`, `typeName`, `liveStatus`, `shortId`, `parentRole`) and ask the user to retry with the full role name or short ID prefix.
   - **`not_found`**: Do **not** silently broadcast. Report the unmatched token and list active sessions from `gobp_app_get_session_tree` if helpful.
   - **`general`**: No target bracket was found (surface any `warnings` before proceeding).
3. **Warn on killed targets:** If `warnings` mentions a killed target, confirm with the user before resuming a dead session (offer to spawn a replacement instead).
4. **Panel shortcut:** `gobp_open_orchestrator_panel` returns `panelUrl`; present it when the user wants the visual hierarchy/composer.
