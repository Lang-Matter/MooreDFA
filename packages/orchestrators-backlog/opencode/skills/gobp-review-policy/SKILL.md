---
name: gobp-review-policy
description: Open the Review Policy view via `gobp_open_review_policy_panel` and inspect or change optional, opt-in review, QA pipeline, gate, and spawn-policy preferences on OpenCode using `gobp_app_get_review_settings`, `gobp_app_upsert_review_settings`, and `gobp_app_delete_review_settings`.
---

# `/gobp-review-policy` — Optional Review, QA Pipeline & Spawn Policy (OpenCode)

Use this skill whenever the user invokes `/gobp-review-policy`, asks which review/QA preferences apply to a session, orchestrator, or subagent, or wants to inspect or change optional review, QA, gate, or spawn/handoff preferences on OpenCode.

## Rules

- Policy objects are **optional, user-configured preferences**. Nothing here is a mandatory review loop, minimum reviewer count, minimum iteration count, or reviewer requirement.
- The built-in default has no Ralph loop, no reviewers, no required designer/frontend teammates, and no fail-closed gates. Named presets (`fast-3-pass`, `trinity-8-12`, `frontier-11-15`) are explicitly opt-in scope overrides; never apply a preset implicitly.
- Do not spawn reviewers or run loops unless the user asks for review or the current task explicitly requires it.

## Execution Steps

1. **Open the Review Policy view:** Call `gobp_open_review_policy_panel` (MCP server key `gobp`):
   ```json
   {
     "sessionId": "<current root ses_... ID if known>",
     "scopeId": "<optional session/orchestrator/subagent ses_... ID to focus>"
   }
   ```
   - Every argument is optional; `{}` opens the most recent local session. IDs must be OpenCode `ses_...` IDs or legacy UUIDs.
   - Present `panelUrl` from the result as a link for the browser panel (`panelBaseUrl` is the token-free URL). On Desktop with MCP Apps the view renders inline; on OpenCode Web use the browser link.
2. **Read the effective policy:** Call `gobp_app_get_review_settings` (`{ "sessionId": "...", "includeCharterForScopeId": "<scope id>" }`) and report `effectiveByScopeId[<scope>]` (inherited vs overridden fields) plus `spawnCharter`.
3. **Edits are user-confirmed:** All tools are model-visible on OpenCode, but confirm before calling `gobp_app_upsert_review_settings` / `gobp_app_delete_review_settings` (or point the user to the panel Policy tab: **Save**, **Reset to Inherited**, **Attach**, **Copy JSON**).
   - Presets: `fast-3-pass`, `trinity-8-12`, `frontier-11-15` (plus `custom` via partial `patch`).
   - Reset to Inherited deletes only that scope's own override.
4. **Apply only when the user opted in:** If (and only if) the user has explicitly configured a policy for the scope, follow those preferences; named presets are opt-in. Otherwise proceed with normal task-appropriate work and no forced reviews.
5. **Effort propagation:** When spawning subagents or sub-orchestrators, set the effort level appropriate to the subagent, role, and task; pass the orchestrator's effort level down so sub-orchestrators inherit and persist it through every depth unless the task explicitly requires otherwise.
