---
description: Inspect or edit optional, opt-in review, QA pipeline, gate, and spawn-policy preferences on OpenCode
---

Load and follow the `gobp-review-policy` skill. Open `gobp_open_review_policy_panel` (present `panelUrl`) and read effective policy with `gobp_app_get_review_settings`. Policy objects are optional preferences; never apply reviewers or loops unless the user opted in.

User request:
$ARGUMENTS
