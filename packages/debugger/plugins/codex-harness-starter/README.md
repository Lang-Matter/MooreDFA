# Moore Automata — Codex Harness Starter (`moore-codex`)

Bundled non-breaking starter adapter connecting **Codex (`codex-tui` & `codex-gui`)** to the Moore Automata `:4129` control plane (`[SHIPPED IN THIS PR]`).

## What It Provides

- **Lifecycle & Gate Hooks (`codex-hooks.json`):** Bridges `SessionStart`, `UserPromptSubmit`, `PreToolUse` (`--blocking --timeout 25000`), `PostToolUse`, `SubagentStart`, `SubagentStop`, and `Stop` into `POST /api/harnesses/debug/event` (`codex-tui`).
- **C4 & Reverse-Drive MCP (`mcp_config.json`):** Exposes `moore_c4_levels`, `moore_c4_tree`, `moore_c4_navigate`, `moore_hook_event`, and `moore_reverse_dispatch` via `moore-c4-mcp.mjs`.
- **Strict Non-Destructive Guarantee:** `program plan` previews additive `.codex/hooks.json` and `.codex/config.toml` (`[features] hooks = true`) changes with zero disk writes. `program load --target codex --apply` backs up any existing `.codex/*` files to `.moore/backups/<timestamp>/` with a `rollback.json` ledger and preserves all existing user hooks and TOML sections.
