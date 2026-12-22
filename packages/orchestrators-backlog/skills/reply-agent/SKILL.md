---
name: reply-agent
description: Parse `/reply-agent [recipient] ...` or `/reply-agent {recipient} ...`, resolve the exact live conversationId and parent lineage via offline `app_resolve_recipient`, and route the message strictly to that agent via `send_message` or parent relay.
---

# `/reply-agent` — Deterministic Targeted Reply

Use this skill whenever the user invokes `/reply-agent [Name] <message>` or `/reply-agent {Name} <message>`.

## Execution Steps

1. **Resolve offline first:** Call `app_resolve_recipient` on MCP server `orchestrator-backlog_gobp`:
   ```json
   {
     "input": "<exact user message>",
     "sessionId": "<current root session UUID if known>",
     "callerConversationId": "<your own conversation UUID if known>"
   }
   ```
2. **Branch strictly on `status`:**
   - **`resolved` + `deliveryMode: "send_message"`**: Call `send_message` with `Recipient: match.conversationId` and `Message: body`. Confirm the exact recipient role, `typeName`, and short ID back to the user.
   - **`resolved` + `deliveryMode: "parent_relay"`**: Call `send_message` to `relayHopConversationId ?? relayParentConversationId` (noting `lcaConversationId` for cross-branch relays) with `routingInstruction` verbatim (which embeds the target `conversationId`, lineage path, and `body`) so the relay chain forwards the message strictly to the named agent.
   - **`resolved` + `deliveryMode: "general_session"`**: The user explicitly addressed `[general]` / `[session]` / `[all]` or the root orchestrator — handle `body` directly in the current session.
   - **`resolved` + `deliveryMode: "spawn_new_sub_orchestrator"`**: The user used `[spawn-new: <Role>]` — invoke a new nested sub-orchestrator using `invoke_subagent` with `Role: newOrchestratorRole` and `Prompt: body`.
   - **`ambiguous`**: Do **not** guess. Present the numbered `candidates` (`role`, `typeName`, `liveStatus`, `shortId`, `parentRole`) and ask the user to retry with the full role name or short conversation ID prefix.
   - **`not_found`**: Do **not** silently broadcast to the whole session. Report the unmatched token and list active orchestrators/subagents from the error hint if present.
   - **`general`**: No target bracket was found (or bracket was unclosed — surface any `warnings` clearly before proceeding).
3. **Warn on killed targets:** If `warnings` contains a killed-target warning, confirm with the user before sending anything to a dead subagent conversation (or offer to spawn a replacement).
