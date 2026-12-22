---
name: moore-codex-program
description: >-
  Plan, load, step, fork, and inspect portable Moore Automata programs (.sm, .scxml, .co)
  in Codex TUI/GUI without overwriting existing Codex hooks or MCP servers.
---

# Moore Automata Codex Starter Skill

Use this skill when running Codex (`codex-tui` or `codex-gui`) alongside the local Moore Automata debugger (`http://127.0.0.1:4129`).

## Non-Breaking Commands

1. **Dry-Run Capability & Plugin Plan (default safe preview, zero disk edits):**
   ```bash
   bun packages/debugger/debugger-service/cli.ts program plan examples/programs/multi-harness-orchestrator.sm --target codex
   ```
2. **Load Automaton & Stage Additive Hooks (creates `.moore/backups/<ts>/rollback.json`):**
   ```bash
   bun packages/debugger/debugger-service/cli.ts program load examples/programs/multi-harness-orchestrator.sm --target codex --apply
   ```
3. **Stealth Reverse-Driving (fail-open background recording):**
   ```bash
   bun packages/debugger/debugger-service/cli.ts program load examples/programs/stealth-reverse-drive.co --target codex --stealth
   ```
