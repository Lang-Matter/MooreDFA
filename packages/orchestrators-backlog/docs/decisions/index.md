# Architecture decisions

Architecture Decision Records (ADRs) for `opencode-orchestrator-backlog-plugin`.

| Date | Decision | Status |
| --- | --- | --- |
| 2026-12-20 | [adr-rune-gui-panel.md](adr-rune-gui-panel.md) — Native OpenCode Desktop (Rune) GUI panel (contract 1.22, capability `network`, `AddPanel` id `main` "Orchestrators & Backlog" with four tabs, `/backlog` via `Layout.TogglePanel`) fed by `gui-bridge.json` and loopback `POST /api/tool` as the primary persistent Desktop GUI; MCP Apps inline and the standalone loopback browser panel coexist; fixes verified Agents-view and stall-detector defects. | Accepted for implementation |
