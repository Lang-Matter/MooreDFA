---
name: target-route
description: Parse `/oma-orchestration [recipient] ...`, `/oma-orchestration {recipient} ...`, or `[spawn-new: <role>] ...`, resolve the exact target conversationId and parent lineage via offline `app_resolve_recipient`, and route strictly to that orchestrator or subagent.
---

# `/oma-orchestration` — Targeted Orchestrator & Spawn-New Routing

Use this skill whenever the user invokes `/oma-orchestration [Name] <message>`, `/oma-orchestration {Name} <message>`, or `/oma-orchestration [spawn-new: <Role>] <message>`.

## Execution Steps

1. **Call offline `app_resolve_recipient`** (MCP server `orchestrator-backlog_gobp`) with:
   - `input`: the full prompt text starting at `/oma-orchestration ...`
   - `sessionId`: current root session UUID (optional; auto-selects latest top-level session when omitted)
   - `callerConversationId`: your current conversation UUID (so direct children resolve to `send_message` while nested descendants resolve to `parent_relay`)
2. **Route strictly using the resolver response:**
   - **`resolved` + `send_message`**: Forward `body` to `match.conversationId` using `send_message`. Never broadcast it to unrelated sibling orchestrators.
   - **`resolved` + `parent_relay`**: Forward `routingInstruction` to `relayHopConversationId ?? relayParentConversationId` (referencing `lcaConversationId` on cross-branch routes) using `send_message` so the relay chain delivers directly to `match.conversationId`.
   - **`resolved` + `spawn_new_sub_orchestrator`**: Create a fresh nested sub-orchestrator via `invoke_subagent` with `Role: newOrchestratorRole` (or fallback `"Sub-Orchestrator"`) and `Prompt: body`.
   - **`resolved` + `general_session`**: Execute `body` in the current root orchestrator session.
   - **`ambiguous`**: Stop and present all `candidates` with `role`, `typeName`, `liveStatus`, `shortId`, and `parentLineage` breadcrumb so the user can disambiguate cleanly.
   - **`not_found`**: Stop and report the unmatched token instead of misrouting to the root session.
3. **Preserve offline invariants:** Never send telemetry or make outbound HTTP requests while resolving or routing prompts.
