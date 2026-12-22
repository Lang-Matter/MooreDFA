# 01 — Quickstart & Workspace Ownership (First 5 Minutes)

> **Matter Brand Architecture ([`docs/branding.md`](../branding.md), `Issue #115`):**
> - **Parent Brand:** **Matter** (*"The deterministic stuff in between"* — tribute to Google **Antigravity** / Antimatter, sitting between raw LLM sampling and real execution, and across vendor harnesses).
> - **Flagship Harness:** **Turing** (running **Threads** as Slack-style top-bar channel tabs for `linked_projects`, **Sessions** as expandable Slack-style prompt/response or agent/orchestrator threads, and portable `.co` / `.sm` / `.scxml` programs).
> - **Language & Substrate:** **Moore Colang** (`.co`) + `.sm` v0 + W3C SCXML on **Matter Framework / Matter Core** (`@moore-automata/*`).
> - **Workbench / Debugger (`[PROVISIONAL / TBD]`):** **"Moore Automaton"** is the provisional/working technical name for the `:4129` debugger workbench (final consumer product name TBD); all code symbols and API routes remain stable.

**Matter** (`[SHIPPED ON MAIN]` + `[SHIPPED IN THIS PR]` portable `.sm`/`.scxml`/`.co` loader) gives every coding workflow across **Turing, Antigravity, Claude Code, Codex, and OpenCode** deterministic state transitions, predictable per-state status outputs, live `/breakpoint` tool gates, and reproducible checkpoints—while keeping formal state-machine math completely abstracted behind a clean Slack-like workspace.

---

## 1. Boot & Own Your Local `:4129` Control Plane in 60 Seconds

Start the loopback-bound debugger service on `127.0.0.1:4129`:

```bash
# Terminal 1 — Start the Moore Automata Debugger & Hollow OpenCode Shell (:4129)
bun packages/debugger/debugger-service/server.ts
```

Verify health, inspect your active automaton, and preview a portable multi-harness program without touching any files on disk (`--dry-run` default):

```bash
# Terminal 2 — Health check + symmetric status + safe dry-run program plan
curl -s http://127.0.0.1:4129/api/health
bun packages/debugger/debugger-service/cli.ts status
bun packages/debugger/debugger-service/cli.ts program plan examples/programs/multi-harness-orchestrator.co
```

Open **`http://127.0.0.1:4129/`** in your browser:
- **`/` (Default):** Boots the **Hollow OpenCode 1-or-2-Panel Shell** on warm archival parchment (`#F5F2EB` / `#FAF8F4`) or Dark Study (`#161513` / `#1E1C19`), featuring Academia Pencil+Paper 1px hairlines and diagonal colored-pencil state hatches.
- **`/?panels=2` vs `/?panels=1`:** Switches between single-canvas focus and side-by-side 2-panel inspection.
- **`/?legacy=1`:** Restores the classic Release 1.0 standalone Cockpit layout (`[data-embed=canvas-stage|visual-canvas|tables|inspector]` embeds remain 100% frozen for IDE side panels).

---

## 2. The Workspace Hierarchy (`Thread = Slack Channel` -> `Session = Expandable Slack Thread` -> `C4 Zoom`)

```mermaid
flowchart LR
  CTX["C4 Layer 1-2: Context & Harness<br/>(Turing / Antigravity / Claude / Codex / OpenCode)"] --> THR["C4 Layer 3: Thread = Slack Channel<br/>(Single top bar tabs, = linked_projects)"]
  THR --> SES["C4 Layer 4: Session = Expandable Slack Thread<br/>(Prompt/response or Depth-0 agent/orchestrator)"]
  SES --> SUB["C4 Layer 5: Nested Subagent Replies<br/>(Inline expandable Depth 1..N + Reply)"]
  SUB --> FSM["C4 Layer 6: Workflow State Machine<br/>(States, Transitions, Forks, Images)"]
  FSM --> STA["C4 Layer 7: State & Gate<br/>(State status output + /breakpoint tools)"]
```

Every concept in the UI maps 1:1 to a clean workspace object:

| Workspace Concept | Exact Rule & Meaning | Backing API / Route |
|---|---|---|
| **Thread (`= Slack Channel`, `= linked_projects`)** | Top horizontal channel tab inside the **single unified top bar** (no left sidebar, no second strip). Groups one or more linked repositories (`linkedProjects`) and isolates its Session feed and active reply target. | `GET /api/c4/tree?mode=full` (`c4:thread:<harness>:<thread>`) |
| **Session (`= Expandable Slack Thread`)** | Vertical stack of **expandable Slack-style threads** representing a prompt/response conversation or Depth-0 agent/orchestrator run (`depth: 0`, `isOrchestrator: true`), marked with a subtle paper-pencil harness badge. Submitting the bottom composer starts a new Session unless `Reply` is active. | `GET /api/harnesses/debug/sessions` (`harness-session:<harness>:<thread>/<session>`) |
| **Nested Subagent Replies (`Depth 1..N`)** | Expanding any Session reveals its inline Slack-style nested subagent replies (`thinking` / `tool` / `response`) connected by `1px` hairline rails with `Reply` targeting. | `harness-session:<harness>:<thread>/<session>:sub:<role1>:sub:<role2>` |
| **C4 Click-Down & `↑ / ↓` Zoom** | Navigate across all 7 C4 layers (`Context -> Harness -> Thread -> Session -> Subagent -> Automaton -> State`) via canvas click-down, header **`↑ Layer Up` / `↓ Layer Down`**, or `Alt+ArrowUp` / `Alt+ArrowDown`. | `GET /api/c4/levels`, `GET /api/c4/tree`, `POST /api/c4/navigate` |
| **Plugins (`Autism puzzle-piece` icon)** | Displays discovered & attached harnesses across Windows, WSL2, Docker, and `PATH`, plus non-destructive adapter hookup status. | `GET /api/harnesses/discover`, `GET /api/harnesses/debug/adapters` |

---

## 3. Owning Your Plugins & Existing Configurations Safely

Moore Automata enforces a **Strict Non-Destructive Plugin Guarantee**:

1. **Zero Implicit Config Writes:** Running `program plan <file>` or `program load <file>` (without `--apply`) **never writes to disk**—it compiles your `.sm`, `.scxml`, or `.co` program into SQLite (`debugger.sqlite`) and registers live automatons + `/breakpoint` rules on `:4129`.
2. **Bundled Adapters for Every Major Harness:**
   - **Antigravity (`agy`):** `packages/debugger/plugins/agy-cdp-visual-debugger` + staged `moore-agy` (`agy plugin validate --strict` clean).
   - **Claude Code (`claude`):** `packages/debugger/plugins/omc-hook-debugger` & `omc-cdp-visual-debugger` + staged `moore-harness-bridge` (`claude plugin validate --strict` clean).
   - **Codex (`codex`):** `packages/debugger/plugins/codex-harness-starter` (`.codex/hooks.json` + additive `[features] hooks = true`).
   - **OpenCode (`opencode`):** `packages/plugin` (`:4139` loopback sidecar, comment-preserving `opencode.jsonc` respect) + `packages/desktop-panel`.
3. **Explicit `--apply` Backups & 1-Call Rollback:** When you pass `--apply --workspace <dir>`, Moore Automata first snapshots existing files into `<dir>/.moore/backups/<timestamp>/` alongside a `rollback.json` manifest, merges only missing `moore-*` hook entries, and preserves 100% of existing plugins, MCP servers, permissions, and JSONC/TOML comments.

Next: [02 — Reverse-Driving: Stealth vs Live Blocking Gates](./02-reverse-driving-stealth-and-live.md)
