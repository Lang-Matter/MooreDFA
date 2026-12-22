---
name: gobp-target-route
description: Parse `/oma-orchestration [recipient] ...`, `/oma-orchestration {recipient} ...`, or `[spawn-new: <role>] ...`, resolve the exact target session and parent lineage via offline `gobp_app_resolve_recipient`, and route strictly to that orchestrator or subagent on OpenCode.
---

# `/gobp-target-route` — Targeted Orchestrator & Spawn-New Routing (OpenCode)

Use this skill whenever the user invokes `/oma-orchestration [Name] <message>`, `/oma-orchestration {Name} <message>`, or `/oma-orchestration [spawn-new: <Role>] <message>` on OpenCode.

## Execution Steps

1. **Call offline `gobp_app_resolve_recipient`** (MCP server key `gobp`) with:
   - `input`: the full prompt text starting at `/oma-orchestration ...`
   - `sessionId`: current root `ses_...` session ID (optional; auto-selects the latest top-level session from `opencode.db` when omitted)
   - `callerConversationId`: your current `ses_...` session ID (so direct children resolve to `send_message` while nested descendants resolve to `parent_relay`)
2. **Route strictly using the resolver response:**
   - **`resolved` + `send_message`**: Continue `match.conversationId` with the OpenCode `subagent` tool (`sessionID: match.conversationId`, `prompt: body`). Never broadcast to unrelated sibling sessions.
   - **`resolved` + `parent_relay`**: Continue `relayHopConversationId ?? relayParentConversationId` with the `subagent` tool passing `routingInstruction` verbatim so the relay chain delivers directly to `match.conversationId`.
   - **`resolved` + `spawn_new_sub_orchestrator`**: Spawn a fresh session with the `subagent` tool using an appropriate agent and include `newOrchestratorRole` and `body` in the prompt.
   - **`resolved` + `general_session`**: Execute `body` in the current session.
   - **`ambiguous`**: Stop and present all `candidates` with `role`, `typeName`, `liveStatus`, `shortId`, and `parentLineage`.
   - **`not_found`**: Stop and report the unmatched token instead of misrouting to the root session.
3. **Panel access:** `gobp_open_orchestrator_panel` returns the session tree plus `panelUrl` for the browser panel; present it when the user wants the visual hierarchy.
4. **Preserve offline invariants:** Never send telemetry or make outbound HTTP requests while resolving or routing prompts.
