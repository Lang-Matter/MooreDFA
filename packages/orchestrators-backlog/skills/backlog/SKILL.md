---
name: backlog
description: Open the offline Orchestrators & Backlog app on its Backlog view via `open_backlog_panel` to review, draft, hold, reorder, or dispatch durable prompts and notes (existing `[recipient]` / `{recipient}` target or spawn-new orchestrator) without leaving the conversation.
---

# `/backlog` — Offline Prompt & Note Backlog

Use this skill whenever the user invokes `/backlog`, asks to see or manage queued prompts/notes, or wants to park a follow-up for a specific orchestrator or subagent.

## Execution Steps

1. **Open the Backlog view:** Call `open_backlog_panel` on MCP server `orchestrator-backlog_gobp`:
   ```json
   {
     "sessionId": "<current root session UUID if known>"
   }
   ```
   - Every argument is optional; `{}` opens the most recent local session. Never pass a non-UUID `sessionId` (it is rejected).
   - The result opens in the side pane ("+" menu entry **Backlog**) with `structuredContent.view === "backlog"`; calling it again refreshes the open pane.
2. **Summarize from `content`:** Report the backlog count and any `truncated: true` flag from the tool result. Do not echo full item bodies unless the user asks.
3. **Editing happens in the panel:** Draft, hold, reorder, delete, export/import, and send are performed by the user in the app (app-only tools `app_list_backlog`, `app_upsert_backlog_item`, `app_delete_backlog_item`, `app_reorder_backlog`, `app_export_backlog`, `app_import_backlog`). Do not try to call app-only tools from the model.
4. **Targeted dispatch:** When the user asks to send a backlog item to a named agent, resolve it with `app_resolve_recipient` first and follow the `target-route` / `reply-agent` skills for `send_message` vs `parent_relay` vs `spawn_new_sub_orchestrator` delivery.
5. **Related views:** For the full sidebar app use `open_orchestrator_panel` (`defaultTab: "backlog"`); for agents use `open_agents_panel`; for stalls use `open_stalled_agents_panel` or the `/stall-recovery` skill.
