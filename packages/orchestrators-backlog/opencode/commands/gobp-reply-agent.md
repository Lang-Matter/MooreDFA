---
description: Resolve and route `/reply-agent [Name] ...` or `{Name}` messages to the exact live OpenCode session
---

Load and follow the `gobp-reply-agent` skill. Resolve with `gobp_app_resolve_recipient`, then deliver strictly to the matched session with the OpenCode `subagent` tool (`sessionID`).

User request:
$ARGUMENTS
