---
name: gobp-backlog
description: Open the offline Orchestrators & Backlog panel on its Backlog view via `gobp_open_backlog_panel` (MCP server `gobp`) and manage durable prompts and notes on OpenCode using `gobp_app_*` tools or the browser panelUrl.
---

# `/gobp-backlog` — Offline Prompt & Note Backlog (OpenCode)

Use this skill whenever the user invokes `/gobp-backlog`, asks to see or manage queued prompts/notes, or wants to park a follow-up for a specific orchestrator or subagent on OpenCode.

## Execution Steps

1. **Open the Backlog panel:** Call `gobp_open_backlog_panel` (MCP server key `gobp`) with `{}` or `{ "sessionId": "<ses_... or UUID if known>" }`.
   - Every argument is optional; `{}` opens the most recent local session. Session IDs are OpenCode `ses_...` IDs (legacy Antigravity UUIDs are also accepted). Never pass an arbitrary string or path — invalid IDs are rejected.
   - If the result contains `panelUrl`, present it as a markdown link so the user can open the full interactive panel in a browser tab next to OpenCode Web (`panelUrl` embeds the loopback panel token; `panelBaseUrl` is the token-free URL). In OpenCode Desktop with MCP Apps, the view may also render inline.
2. **Summarize from `content`:** Report `backlogCount`, `activeSessionId`, and any `truncated: true` flag. Do not echo full item bodies unless asked.
3. **Read and write backlog items with `gobp_` tools:** On OpenCode all 20 tools are model-visible: `gobp_app_list_backlog`, `gobp_app_upsert_backlog_item`, `gobp_app_delete_backlog_item`, `gobp_app_reorder_backlog`, `gobp_app_export_backlog`, `gobp_app_import_backlog`. Confirm destructive deletes with the user first.
4. **Targeted dispatch:** Resolve a named agent with `gobp_app_resolve_recipient`, then follow the `gobp-target-route` / `gobp-reply-agent` skills.
5. **Other views:** `gobp_open_orchestrator_panel` (`defaultTab: "backlog"`), `gobp_open_agents_panel`, `gobp_open_review_policy_panel`, `gobp_open_stalled_agents_panel`.
