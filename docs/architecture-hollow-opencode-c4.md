# Moore Automata — Hollow OpenCode 1–2 Panel Web Host, Interactive C4 Drill & Letters L–Q Architecture

> **Status:** Authoritative Architecture Specification (`Agentic-Resources/moore-automata`)
> **Tracking Issues:** `#87` (baseline spec), `#125` (**Graph replaces 100% of OpenCode chat space — zero chat/composers, secondary tools in right Side Panel**; coordinated with `#75`, `#76`, `#77`, `#78`, `#73`, `#74`, `#97`, `#107`, and `#67–#72`)
> **Workspace Isolation:** Applies strictly to `Agentic-Resources/moore-automata`. Separate `OMDEV` workspace Golden UI Freeze rules remain 100% untouched.

---

## 1. Architectural Post-Mortem: Why PRs `#37–#51` Missed the Target Shell

Post-merge code inspection of unreviewed PRs `#37–#51` (`#37/#38` Letter F, `#40–#42` Letter H1, `#44–#46` Letter G, `#48–#50` Letter J — all merged with `reviews=0` and zero CI workflows) exposed four systemic architectural failures:

1. **Wrong Host Shell at `http://127.0.0.1:4129/`:** Instead of placing a **hollowed-out OpenCode 1–2 panel shell** directly at `/`, `packages/debugger/debugger-service/server.ts` (1,457 LOC) served a sprawling cold-slate (`#0b0e14` / `#f8fafc`) standalone cockpit (`public/index.html` + `public/styles.css:1-121`), which `packages/desktop-panel/init.js:116-118` also iframed into Rune Desktop and `src/livestream-hub.ts:222` duplicated.
2. **Backend-Only C4 Implementation (`#44–#46`):** Letter G added `/api/c4/levels`, `/api/c4/tree`, `/api/c4/navigate`, and `hooks/moore-c4-mcp.mjs`, yet touched **0 files** under `packages/debugger/debugger-service/public/` and stopped at 5 flat levels (`context -> harness -> session -> automaton -> state`), omitting **`Thread (linked_projects)`** and **`Subagent Layers 1..N`**.
3. **SVG Canvas Paint-Order & Spacing Collisions (`public/canvas-svg.js`):** Appending `edgeLayer` before `nodeLayer` (`canvas-svg.js:374-380`) combined with naive BFS column spacing for 5/7+ states (`canvas-svg.js:97-175`) caused edge pills (`charter_ready`, `wip1_claimed`, `tests_green`, `stop_gate_cleared`) to slice behind state nodes across 5 of 6 built-in presets (quantified across `OMC_WORKFLOW_PRESETS` in Team 3's Turn 2 geometric audit).
4. **Monolithic Route Piling & Unchecked Cross-Package Contracts:** All 18 feature route families piled into `server.ts`, read-only `GET` routes mutated SQLite `causal_cut_seq` and fired SSE `state-sync` storms (`reverse-driver.ts:858-882`), and cross-package contracts drifted (`opencode-session:*` vs `harness-session:*`, dead `/api/harnesses/attach` in `desktop-panel/init.js:338`, and 9 drifted `src/*.ts` files between `packages/orchestrators-backlog` and `antigravity-orchestrator-backlog-plugin`).

---

## 2. Target Architecture: Hollow OpenCode 1–2 Panel Web Host (`http://127.0.0.1:4129/`)

```mermaid
flowchart TB
  subgraph Surfaces["Thin Host Surfaces"]
    WEB["Web Host\nhttp://127.0.0.1:4129/"]
    RUNE["OpenCode Desktop (Rune)\npackages/desktop-panel"]
    AGY["Antigravity MCP App\nui://cdp-visual-debugger/app.html"]
    CLI["Claude / Codex / OpenCode Hooks\nLetters L, M, N"]
  end

  subgraph Shell["Hollow OpenCode Shell — Graph Replaces Chat (Warm Parchment #F5F2EB)"]
    TOP["Single Top Horizontal Tab Bar (ZERO Left Sidebar, ZERO Two Strips)\nThreads = Slack Channels (Top Tabs) | Home / Search / New State | 1<->2 Panel Toggle\nAutism Puzzle-Piece Plugins Icon | Theme · ⌘K · More (Simple Mode / Quals)"]
    MAIN["Main Workspace (100% of OpenCode Chat Space — ZERO Chat / ZERO Composer)\nMoore Automaton SVG Graph (flex: 1 1 0%, ~70-75% in 2-Panel, 100% in 1-Panel)\nC4 Bar: [↑ Layer Up] [↓ Layer Down] + Breadcrumb + Dashed Graphite Boundary\nTightly Coupled: Step / Back / Freeze / Reset · + Add State · Connect Edge · Auto Layout\nOutgoing Events · Time-Travel · Transition & Output Tables"]
    SIDE["Collapsible Right Side Panel (340–380px, Toggled 1<->2)\nSpec & API · OMC Parity · Hooks & BP · CDP X-Ray\nRune Desktop Side Panel: Spec & Harnesses · Breakpoints & Gates\nForks & Images · Cost/Quals · .co Colang (#107) · Orchestrators & Backlog"]
    TOP --> MAIN
    TOP --> SIDE
  end

  subgraph Services["Loopback Services (127.0.0.1 Only)"]
    DBG["Debugger Service :4129\n(modular routes post-Wave-1)"]
    SID["OpenCode Sidecar :4139\npackages/plugin"]
    OBP["Orchestrators & Backlog Panel :41735\npackages/orchestrators-backlog"]
    CORE["@moore-automata/core-model\n(77 Core Objects · 9 Models · QUAL_CATALOG)"]
  end

  WEB --> Shell
  RUNE -. "?embed=canvas-stage / hollow shell" .-> Shell
  AGY -. "MCP App" .-> DBG
  CLI -. "stdio MCP + harness-debug-bridge.mjs" .-> DBG
  Shell --> DBG
  Shell --> OBP
  DBG --> CORE
  SID --> DBG
```

### 2.1 Locked Visual & Structural Design System (Whole-UI Pencil+Paper Craft)

All web surfaces (`/` Hollow OpenCode Shell, `packages/orchestrators-backlog/ui`, `packages/desktop-panel`, `/livestream`) unify on one tactile archival study language:

- **Palette & Verified Contrast (WCAG 2.2 AA `>= 4.5:1`):**
  - **Light Warm Parchment (Default):** `--bg-canvas: #F5F2EB`, `--bg-surface: #FAF8F4`, `--bg-elevated: #EFECE3`, `--border-hairline: #DCD6C8`, `--border-strong: #BEB6A4`, primary graphite ink `#1F1D1A` (`15.04:1` on `#F5F2EB`, `15.85:1` on `#FAF8F4`), terracotta editorial accent `#9C4A2F` (`5.47:1` on `#F5F2EB`, `5.76:1` on `#FAF8F4`), sage accepting ink `#2A5C45` (`6.92:1` on `#F5F2EB`, `7.29:1` on `#FAF8F4`), drafting dot-grid `#D5CEBE`.
  - **Warm Dark Study:** `--bg-canvas: #161513`, `--bg-surface: #1E1C19`, warm vellum ink `#EDE8DE` (`14.94:1`).
  - **Forbidden Default Tokens:** Zero cold-slate `#0b0e14`, `#f8fafc`, `#0369a1`, or neon `#38bdf8` on default surfaces.
- **Whole-UI Pencil-Line & 42° Diagonal Pastel Hatch Shading:** Every major surface shares crisp `1px` Antigravity hairline dividers, subtle drafting dot-grid backdrops where appropriate, editorial serif headings + Apple/Google sans UI + Turing monospace `(Q, Σ, Γ, δ, λ, q0)`, restrained 42° diagonal pastel hatch semantic fills (soft blue active/initial, warm ochre normal, rose breakpoint + `BP:` chip, sage double-ring accept), and calm `180ms` Google motion honoring `prefers-reduced-motion`.
- **Additive CSS/JS Isolation & Legacy Fallback:** Verified PR `#90` reality: PR `#90` keeps `public/canvas-svg.js`, `public/styles.css` lines 1–691, and `public/app.js` (`renderMooreTables()`) 100% byte-identical and adds `public/hollow-shell.css`, `public/hollow-canvas.js`, and `public/hollow-shell.js` (served at `/assets/*` via `GET /assets/* -> public/*` in `server.ts`); `[data-embed=...]` stays pure. The locked shell contract is `data-shell="hollow"` default, `?panels=1|2` toggle, and `?legacy=1` escape hatch. Issue `#97` keeps this as the single canonical contract: there is no `public/shell.html`, no `GET /api/panel-config`, and no legacy `hollow-opencode` shell alias. The `:4129` host mounts `POST /api/gobp/tool` in-process through `createGobpServer().callTool()` behind loopback + Bearer auth, so the standalone `:41735` panel server remains an opt-in fallback with no `:4129 -> :41735` HTTP hop or `panel.json` token scraping. `c4.navigate` is a read-only verb (no `causalCutSeq` bump, no SSE `state-sync`), and `hollow-shell.js` consumes `children` from a single `?mode=full` navigate call with `?c4=<nodeId>` URL sync. The Rune `packages/desktop-panel` uses one Hollow Shell embed (`/?panels=1|2&theme=<light|dark>`) plus the `/?embed=canvas-stage` quick link, with manual/on-demand refresh only and a non-embed fallback when `Embeds.Available() === false`.
- **Zero SVG Edge-Pill / Node Collisions:** Preserve `public/canvas-svg.js` for standalone legacy/embed parity while layering collision-free rendering in `public/hollow-canvas.js` (HTTP `/assets/hollow-canvas.js`): lift `labelLayer` above `nodeLayer`, compute spacing-aware coordinates for arbitrary `n`-state machines, add `.svg-node-sub-bg` subtitle halos, and run a deterministic 2D bounding-box separation pass (`resolvePillOverlaps`) ensuring `0` overlaps and `0` pill text truncations (`...`) across all presets.

### 2.2 Locked UX Hierarchy (`#125` — Zero Chat, We Use the Whole OpenCode Shell)

1. **Zero Chat in Moore Automata:** There is **no chat view, no simulated message feed, and no Slack-style composer** (`#hs-composer-input`, `tab-sessions`, `panel-sessions`, or `Reply` prompt boxes) inside the Moore Automata program (`hollow-shell.js` and `packages/desktop-panel/init.js`).
2. **The Moore Graph Replaces 100% of OpenCode's Main Chat Space:** Inside the full OpenCode shell (`Rune` desktop shell and `:4129`), the main left/center workspace (`#canvas-panel`, `flex: 1 1 0%`, `~70-75%` alongside the right Side Panel and `100%` / `max-width: none` in `1-Panel` focus) renders **only the Moore Automaton SVG Graph** plus tightly coupled graph controls (`C4 ↑ Layer Up / ↓ Layer Down + Breadcrumb`, `+ Add State`, `Connect Edge`, `Auto Layout`, `Step / Back / Freeze / Reset`, `Outgoing Events`, `Time-Travel`, and `Transition / Output Tables`).
3. **Right Side Panel Holds Everything Not Tightly Coupled to the Graph:** Secondary surfaces live strictly inside the independently collapsible right Side Panel (`340–380px`, `#inspector-panel` with collapse button `#hs-sidepanel-close` and `packages/desktop-panel/init.js` in OpenCode Desktop): `Spec & API`, `OMC Parity`, `Hooks & BP`, `CDP X-Ray`, `Breakpoints / Step Queue`, `.co Colang Authoring` (`#107`), `Forks / State Images / Time Machine`, `Harnesses & Attach`, `Cost / Quals`, and sibling `Review`, `Orchestrators & Backlog`, and `Terminal`.
4. **OpenCode / Rune Desktop Host-Surface Contract:** When Moore Automata / Turing mode is active in OpenCode Desktop (`apps/desktop` main pane override or WebEmbed slot), the **main chat pane hosts `GET /?embed=canvas-stage`** (or full `GET /?panels=1` graph-only view) replacing the chat space without duplicating OpenCode chrome, while `packages/desktop-panel/init.js` runs in the right Side Panel exposing `Graph` preview, `Full Shell`, `Harnesses`, `Spec & Builder`, `Pop-out Graph`, and sibling side-panel buttons (`Review`, `Orchestrators`, `Terminal`).
5. **Zero Left Sidebar & Strictly ONE Top Bar (No Two Strips):** Navigation (`Home`, `Search`, `New State`) and **Threads** (`linked_projects` tabs) share a single minimalist top horizontal tab bar alongside `1-Panel | 2-Panel`, **Plugins** (Autism puzzle-piece icon), Theme, `⌘K`, and `More`. Never stack a second horizontal top strip for `linked_projects`.
6. **Formalism Abstracted From Default UI:** The formal transducer tuple `(Q, Σ, Γ, δ, λ, q0)` is specified in architectural docs and kept out of everyday user-facing UI chrome.
7. **Harness-Agnostic Icons & Plugins Affordance:** Quiet paper-pencil harness icons on default/main (with companion branch `dev-feat-harness-badge-letters` `#77` providing calm drawn `G`, `A`, `C`, `O`, `M` letter badges) + Autism puzzle-piece **Plugins** icon.

---

## 3. Interactive C4 Click-Down & Back-Up Contract

The C4 inspection surface is a first-class interactive drill-down mechanism integrated directly into the primary Moore Graph workspace (`#canvas-panel`) and scoped by the active top-bar Thread. Terminology is locked honestly: **4 C4 abstractions** (Context, Container, Component, Code) are mapped across **7 operational zoom layers**:

```text
Context  >  Harness  >  Thread (linked_projects)  >  Depth-0 Session (Orchestrator)  >  Subagent (1..N)  >  Automaton  >  State
```

- **Primary Controls:**
  1. Explicit **`↑ Layer Up`** and **`↓ Layer Down`** buttons (`Alt+Up` / `Alt+Down` keyboard support when focus is outside text inputs).
  2. Clickable **C4 Breadcrumb Rail** (`[data-testid="c4-breadcrumb"]`) displaying the full ancestry chain for instant jump-back to any ancestor layer.
  3. Direct **node click / double-click** on any harness, thread, session, subagent, or automaton node to drill down one level.
  4. **Subtle Lightweight Dashed Graphite C4 Boundary Outline:** A single `1px dashed` graphite ownership frame around the active scope indicating the owning Harness / Orchestrator — clean, uncluttered, with **zero heavy multi-box nesting**.
- **Backwards-Compatible Backend Contract (`/api/c4/*`):**
  - Default `GET /api/c4/levels` and `GET /api/c4/tree` preserve the exact 5 core levels (`["context","harness","session","automaton","state"]`) so existing `c4-levels.test.ts` assertions remain 100% green.
  - Additive `?mode=full` (and `extendedLevels`) exposes `thread` (`linked_projects`) and `subagent-layer` (`depth 1..N`) nodes plus direct `children` payloads on `POST /api/c4/navigate`.
  - Deep-link URL sync (`?c4=<nodeId>`) preserves browser Back/Forward history cleanly.

---

## 4. Letters L–Q (`#67–#72`) Architectural Convergence Map

| Shared Primitive | L: Codex (`#67`) | M: Claude (`#68`) | N: Antigravity (`#69`) | O: Win Installer + TUI (`#70`) | P: Provisioning Plane (`#71`) | Q: Cost Workbench (`#72`) |
|---|---|---|---|---|---|---|
| **Extended Adapter Registry** (`harness-debug-adapters.ts`) | `installKind:"codex"`, `.codex/hooks.json`, `config.toml` | `installKind:"claude"`, `.claude/settings.json` | `installKind:"antigravity"`, `~/.agents/hooks.json` | Iterates adapters for all harnesses + TUI-only | **Owns** `mcpConfigFile`, `pluginStateDirs`, `hooksMergeShape`, `platforms`, `trustNote` | Reads adapter capabilities for run-matrix reporting |
| **Portable Plugin & Marketplace Schema** | Root `plugin.json` + `.agents/plugins/marketplace.json` | `.claude-plugin/marketplace.json` + `.claude-plugin/plugin.json` | Portable `mcp_config.json` (zero machine paths) | Packages & installs validated manifests | Checks SHA-256 freshness & marketplace state | N/A |
| **Shared Atomic Installer & Config Merge Core (`#86`)** | Safe TOML merge (`[features] hooks=true`) | Safe JSON hooks merge | Safe JSON hooks merge | Invokes CLI for `-DryRun`/`-Rollback`/`-Uninstall` | **Owns** path allowlist, unified diff plan, atomic swap, `VACUUM INTO` backup, JSONL audit log | Reuses atomic writes for `qualTargets` budgets |
| **Stdio MCP Probe & Cross-OS Bridge** | `commandWindows` + `harness-debug-bridge.mjs` + `moore-c4-mcp.mjs` | Bun `${CLAUDE_PLUGIN_ROOT}` + `PreToolUse --blocking` | `PreToolUse --blocking` + C4 + hook-debugger parity | `-Doctor` runs MCP `tools/list < 5s` | `POST /api/harnesses/mcp/probe` | Optional evals runner trigger |
| **Hollow OpenCode Shell (`#75/#76/#125`) + 3-Qual Catalog (`#62`)** | Codex sessions in C4 zoom | Claude sessions + live gates | MCP App visual parity | Installs web host + Rune right side panel | Side Panel "Harnesses & Provisioning" diff/apply/rollback | Side Panel "Cost & Qual Workbench" (`objective-quality`, `time-to-delivery`, `cost`) |

### Conflict-Free Execution Sequencing
1. **Active Wave (Teams 1–4 in flight):** Debugger security/C4 fixes (Team 1), `#75–#78` Hollow OpenCode Shell + C4 UI + 0-overlap canvas + Threads/Sessions + Badges (Team 2), `#73–#74` Root CI + Playwright E2E + Privacy E2E Spec (Team 3), `#83–#87` OBP concurrency / plugin privacy / PR `#37–#51` correctness / shared installer core / Docs (Team 4), plus ops branch sync (`dev`, `dev-feat`, `dev-bug` -> `main`).
2. **Post-Wave-1 Refactor Window:** Split `packages/debugger/debugger-service/server.ts` (1,457 LOC) into `src/routes/*` ONLY AFTER Team 1 & `#75` merge (avoiding merge conflicts).
3. **Harness Convergence (`#86` -> `#67`/`#68`/`#69` in parallel) -> Control Plane (`#71` Letter P) -> Installers (`#70` Letter O wrapping Letter P CLI) -> Cost Workbench (`#72` Letter Q) -> `v1.1.0` Release.**
