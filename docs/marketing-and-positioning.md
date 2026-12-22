# Matter & Turing — Grounded Marketing, Brand Identity & Positioning Strategy
*(Visual Debugger working/internal name: **Moore Automaton** — **Provisional / TBD pending final product naming**, see [`docs/branding.md`](./branding.md))*

> **Status:** Authoritative Go-To-Market & Positioning Specification (`Agentic-Resources/moore-automata`)
> **Tracking Issues:** `#87` (positioning baseline), `#115` (**Matter** umbrella brand, **Turing** harness, **Element** zero-VDOM static website direction, and `[Provisional / TBD]` marking for `"Moore Automaton"`)
> **Evidence Discipline:** Zero community metrics, star counts, survey numbers, conversion rates, or synthetic benchmarks are invented. Every claim below is grounded strictly in inspected codebase files, active GitHub issues `#67–#115`, and sibling ecosystem repositories (`moore-automata-evals`, `moore-automata-sm`, `oh-my-opencode`, `antigravity-orchestrator-backlog-plugin`).

---

## 0. Canonical Brand Hierarchy (`#115` — Propagated Across Release Copy)

- **Umbrella Brand:** **Matter** — *"The deterministic stuff in between"* (tribute to **Antigravity** / *Antimatter*: **Matter** sits deterministically between autonomous LLM loops and side effects, and neutrally between every harness).
- **Flagship Harness:** **Turing** (orchestrating Threads, Depth-0 Orchestrators, nested subagent chains, and portable `.co`/`.sm`/`.scxml` harness programs).
- **Language:** **Moore Colang** (`.co`), `.sm` v0, W3C SCXML (`packages/colang`).
- **Framework & Substrate:** **Matter Framework / Matter Core** (`@moore-automata/*`, `WORKFLOW_QUAL_CATALOG`, installers, privacy boundary).
- **Visual Workbench & Debugger (`[PROVISIONAL / TBD]`):** Currently called **"Moore Automaton"** internally/technically; **external consumer naming is still TBD** so launch headlines and website copy lead with **Matter**, **Turing**, and **Colang** and note `"Moore Automaton"` as a provisional working name. Website frontend direction: **zero-VDOM direct-DOM JavaScript/TypeScript (`Element` + static pre-rendered docs)** instead of Angular or React.

---

## 1. Release Readiness Matrix: `[SHIPPED]` vs `[LAUNCH-GATE TARGET]`

Public launch copy MUST strictly distinguish shipped capabilities from launch-gated targets:

| Capability | Status | Tracking Pointer |
|---|---|---|
| Deterministic Moore transducer engine `(Q, Σ, Γ, δ, λ, q0)` (runtime `M_ext = (Q, Σ, Γ, δ, λ, q0, F, B)`), 77 core objects / 9 formal models, select-only options | **`[SHIPPED]`** | `packages/core-model`, `GET /api/moore/options` |
| Live `/` breakpoints, blocking `PreToolUse` gates (approve/deny/mutate), in-place redefinition while paused (`Second D`), fork/diff (`Letter F`), SHA-256 state images (`Letter H1`), Stealth proof (`Letter D`/`J`) | **`[SHIPPED]`** | `packages/debugger/debugger-service/src/*` (core stability hardening tracked in `#85`) |
| W3C SCXML export, `.sm` v0 import/export, 3-qual catalog (`objective-quality`, `time-to-delivery`, `cost`) | **`[SHIPPED]`** | `GET /api/quals` (`#62`), `.sm` round-trip parity tracked in `#85` |
| Backend C4 API & stdio MCP server (`context -> harness -> session -> automaton -> state`, plus additive `?mode=full` for the 7 zoom layers) | **`[SHIPPED]`** | `src/c4-hierarchy.ts`, `hooks/moore-c4-mcp.mjs` |
| **Hollow OpenCode 1–2 Panel Web Host at `127.0.0.1:4129/`** in warm archival parchment (`#F5F2EB`) + whole-UI pencil-line & diagonal pastel hatch + **0 SVG pill/node overlaps** | **`[LAUNCH-GATE TARGET]`** | `#75` (Team 2) + `#73` CI UI gate (Team 3) |
| **Interactive C4 Click-Down & Zoom-Up UI** (4 C4 abstractions across 7 operational zoom layers: `Context > Harness > Thread (linked_projects) > Depth-0 Session (Orchestrator) > Subagent (1..N) > Automaton > State`; `↑ Layer Up` / `↓ Layer Down` + clickable Breadcrumb + lightweight dashed graphite C4 boundary outline) | **`[LAUNCH-GATE TARGET]`** | `#75` (Team 2) + additive `?mode=full` backend |
| **Locked Hierarchy Chrome (`#125`):** Zero Left Sidebar, single top bar with **Threads** (`linked_projects`), **zero chat/composers** (Moore Graph replaces 100% of OpenCode's main chat space), secondary tools in the collapsible right **Side Panel**, quiet paper-pencil harness icons (`G/A/C/O/M` companion `#77`), Autism puzzle-piece Plugins icon | **`[SHIPPED ON DEV-FEAT]`** | `#76`, `#77`, `#78`, `#125` |
| **Privacy-Moat Launch Blockers:** Default `MOORE_PUBLISH="local"`, remove hardcoded personal photo repo/paths, redact `events.ndjson` `textPreview`, lock down `POST /api/breakpoints/command` CSRF, sticky-preserve stealth, `page.route()` redirect confinement, cross-process JSON store locking | **`[LAUNCH-GATE BLOCKER]`** | Team 1 security fixes + `#83`, `#84` |
| Multi-harness marketplaces (`Codex`, `Claude`, `Antigravity`), cross-OS `install.sh` + Windows `install.ps1`, Central Provisioning Plane, Non-Dev Cost Workbench | **`[ROADMAP L–Q]`** | `#67–#72`, `#86` |

---

## 2. Category Definition, Visual Craft & Positioning

### Category Name
**Deterministic Agent Control Plane & Multi-Harness State-Machine Workbench**

### Core Positioning Statement
> **"Harness-Agnostic Moore Automaton & Orchestrator Workbench — Deterministic State-Machine Debugging Across Google, Anthropic, Codex, OpenCode & Moore."**

*(Editorial Rule: Never use "cockpit" in external headlines or Show HN titles — our visual thesis explicitly rejects cold-slate telemetry cockpits in favor of a calm formal-methods study.)*

### Internal Design System Reference vs. External Voice
- **Internal Design DNA:** 1–2 hollowed-out **OpenCode** panels placed directly at `http://127.0.0.1:4129/`, uniting **Barnes & Noble + Mac/Apple + Alan Turing + Claude warm archival parchment (`#F5F2EB`) + our own Academia Pencil+Paper craft** (drafting dot-grid, crisp graphite lines, 42° diagonal pastel hatch fills in soft blue/warm ochre/rose/sage, zero overlapping SVG edge pills) + **Antigravity (`opengravity`) `1px` hairline rails** + **Google broader UI spatial choreography and `180ms` motion**.
- **Verified Contrast Tokens (WCAG 2.2 AA `>= 4.5:1`):** Light parchment `#F5F2EB` / raised paper `#FAF8F4` with graphite ink `#1F1D1A` (`15.04:1` on `#F5F2EB`, `15.85:1` on `#FAF8F4`), terracotta `#9C4A2F` (`5.47:1` / `5.76:1`), sage `#2A5C45` (`6.92:1` / `7.29:1`); warm dark study `#161513` / `#1E1C19` with vellum ink `#EDE8DE` (`14.94:1`).
- **External Owned Voice:** Calm, concrete, academic-craftsman prose — *warm archival parchment, pencil-hatched formal state graphs, crisp `1px` hairlines, 1–2 hollowed-out OpenCode panels, and interactive C4 zoomable inspection*. Zero marketing hype or buzzword filler.

### Hero Narrative (Post-Launch Gate)
Coding agents run non-deterministic loops across fragmented CLIs and IDEs, forcing engineers to guess which state an agent occupies, which nested subagent stalled, or what a pending tool call is about to mutate. **Moore Automata** places a warm-parchment (`#F5F2EB`) formal-methods study inside **1–2 hollowed-out OpenCode panels** on `127.0.0.1:4129`. Every session across **Google Antigravity, Anthropic Claude Code, OpenAI Codex, OpenCode, and Moore** runs on a deterministic Moore transducer `(Q, Σ, Γ, δ, λ, q0)` (runtime `M_ext = (Q, Σ, Γ, δ, λ, q0, F, B)`) with interactive **C4 zoom** — **4 C4 abstractions** mapped across **7 operational zoom layers** (`Context > Harness > Thread (linked_projects) > Depth-0 Session (Orchestrator) > Subagent (1..N) > Automaton > State`, with `↑ Layer Up` / `↓ Layer Down` and Breadcrumb), live `/` breakpoints, blocking `PreToolUse` approval/mutation gates, in-place machine redefinition while paused, SHA-256 state images, and time-travel forks — running locally on loopback.

---

## 3. Target Audiences & Locked UX Terminology

1. **Primary Audience — Multi-Harness Research Engineers & Systems Architects:** Engineers supervising concurrent Claude Code, Codex, OpenCode, and Antigravity fleets who reject hosted SaaS trace dashboards and noisy dark-mode terminals. Won by live mid-flight control (pause/mutate `PreToolUse`, redefine paused FSM, fork/diff, interactive C4 zoom) in a calm drafting study.
2. **Secondary Audience — Cost-Conscious Non-Developers & Ops Leads (`#72` Letter Q):** Technical PMs, lab coordinators, and ops analysts automating repeatable workflows with strictly enumerated 3-qual governance (`objective-quality`, `time-to-delivery`, `cost`), Simple Mode select-only controls, and plain-language budget reports.
3. **Locked UX Surface Glossary (Exact Terms Everywhere):**
   - **Zero Chat — Graph Replaces OpenCode's Main Chat Space (`#125`):** There is no chat view, no fake message stream, and no message composer in Moore Automata. The Moore Graph (`#canvas-panel`, `/?embed=canvas-stage` or `/?panels=1`) occupies **100% of the former OpenCode chat workspace**, while loosely coupled tools (`Spec & API`, `OMC Parity`, `Hooks & BP`, `CDP X-Ray`, `Harnesses`, `Spec & Builder`, `Breakpoints & Gates`, `Forks & Images`, `Cost/Quals`, `.co` Colang `#107`, sibling `Orchestrators & Backlog`) live inside the collapsible right **Side Panel**.
   - **Zero Left Sidebar & Strictly ONE Top Tab Bar (Zero Two Strips)**
   - **Threads (= Slack Channels):** The top horizontal tabs themselves (`linked_projects` workspace grouping, zero stacked second strip)
   - **Formalism Abstracted:** Keep `(Q, Σ, Γ, δ, λ, q0)` mathematical tuple notation in technical docs rather than primary end-user UI chrome
   - **Interactive C4 Zoom** — 4 C4 abstractions (Context, Container, Component, Code) mapped across 7 operational zoom layers (`Context > Harness > Thread (linked_projects) > Depth-0 Session (Orchestrator) > Subagent (1..N) > Automaton > State`); graph-bar `↑ Layer Up` / `↓ Layer Down` + clickable Breadcrumb + node click + subtle lightweight dashed graphite C4 boundary outline
   - **Quiet Paper-Pencil Harness Icons** (with companion branch `#77` offering calm drawn `G/A/C/O/M` letter badges) + **Autism Puzzle-Piece Plugins Icon**

---

## 4. Truthful Privacy-First Moat (Gated on `#83`, `#84`, & Team 1 Security Fixes)

Do **NOT** publish external "100% offline / zero-exfiltration" launch copy until ALL five pre-launch privacy gates close:
1. Default `publishMode = "local"` and remove hardcoded personal photo repo (`packages/plugin/opencode/lib/config.ts:32,62-63`, `#84`).
2. Redact `textPreview` before writing `events.ndjson` and enforce loopback `Host` + body caps on `:4139` (`#84`).
3. Lock down `POST /api/breakpoints/command` CSRF (`isLoopbackOrigin()`, `application/json`, remove `ACAO: *` — Team 1).
4. Sticky-preserve Stealth cache on transient `:4129` network blips (`sidecar.ts:162-173`) and enforce `page.route()` loopback redirect confinement in `cdp-xray-engine.ts:709` (`#74`).
5. Keep CSP claims strictly honest (do not claim `"strict default-src 'none' everywhere"` while `'unsafe-inline'` remains on standalone HTML pages).

Once closed, Moore Automata's verifiable privacy moat combines: loopback-only binding (`127.0.0.1`), `DO_NOT_TRACK=1`, single-pass `O(n)` secret redaction (`packages/orchestrators-backlog/src/security.ts`), ephemeral wiped browser sandboxes (`MOORE_DESKTOP_FALLBACK` off by default), Stealth non-detection proof (`{"continue":true}`), and open local standards (W3C SCXML, `.sm` v0, text-first JSONL evals).

---

## 5. Architectural Competitive Matrix (Concrete Comparators, Zero Fabricated Metrics)

| Architectural Dimension | **Moore Automata** | **Hosted Trace / Eval SaaS (LangSmith, Langfuse, Arize Phoenix)** | **OTel Viewers / Generic Workflow Engines (Temporal, XState Inspector)** | **Single-Vendor Harnesses / In-Process Rust (`oh-my-opencode`)** |
|---|---|---|---|---|
| **Formal Model** | Configurable Moore transducer `(Q, Σ, Γ, δ, λ, q0)` (runtime `M_ext = (Q, Σ, Γ, δ, λ, q0, F, B)`), 77 core objects / 9 models, W3C SCXML & `.sm` v0 | Post-hoc prompt/span trees; no formal transducer semantics | Temporal = durable code workflows; XState = JS app statecharts (no multi-harness CLI bridge) | Implicit LLM loop (or fixed 8-state Rust FSM in `oh-my-opencode`) |
| **Live Mid-Flight Control** | Blocking `PreToolUse` gates (approve/deny/mutate), `/` breakpoints, **in-place automaton redefinition while paused**, fork/diff, SHA-256 state images | Read-only post-mortem observability; cannot mutate a local CLI tool call mid-flight | Passive span tracing or single-runtime statechart inspection | Per-tool permission prompt only; no cross-harness step queue or fork diff |
| **Multi-Harness Hierarchy** | Interactive **C4 zoom** (4 C4 abstractions across 7 layers: `Context > Harness > Thread (linked_projects) > Depth-0 Session (Orchestrator) > Subagent (1..N) > Automaton > State`) across Google, Anthropic, Codex, OpenCode, Moore | Requires per-app SDK instrumentation | No native multi-harness CLI/IDE hook discovery | Single vendor or single model binary |
| **UI Craft & Residency** | Warm parchment `#F5F2EB` 1–2 hollowed OpenCode panels, pencil-hatched canvas, **100% local loopback** (post-P0 gate) | Multi-sidebar cloud web dashboard; HTTPS trace ingestion | Cloud/self-hosted web UI; no agent-shell integration | Terminal TUI, cold dark Electron forks, or standalone native window |

---

## 6. Distribution, Activation Gates & Visual Showcase Plan

### Mandatory Pre-Show-HN Activation Prerequisites
1. **1-Command Sandboxed Demo (`bun run demo`):** Boots an isolated ephemeral `127.0.0.1:0` server with temp SQLite preloaded with `moore-machine-b` + mock multi-harness C4/Thread/Session data — zero touches to host `~/.claude`, `~/.codex`, `~/.gemini`, or `~/.config/opencode`.
2. **Cross-OS Entry (`install.sh` + `install.ps1` + cross-OS `gobp` launcher):** Required alongside Windows installer for macOS/Linux research audiences.
3. **All Privacy Gates (§4) + `#75/#76/#78` Visual Polish Merged & Green.**

### Funnel & Showcase Asset Manifest (Captured Post-`#75/#76/#78` With Team 3)
- **Funnel:** `README.md` Hero (`bun run demo`) -> `wiki/Home.md` & `wiki/Quick-Start-QA.md` interactive tour -> `install.sh` / `install.ps1 -DryRun` (`#70/#71`) -> Native per-harness marketplaces (`OpenCode/Rune`, `Claude Code .claude-plugin/marketplace.json`, `Codex .agents/plugins/marketplace.json` with explicit manual-install hook-trust disclosure, `Antigravity plugin.json`).
- **Showcase Assets (`A1–A5`):**
  - **A1 (`2880×1800` `@2x` PNG):** Hero Study Diptych (Zero Left Sidebar, single top bar with `Threads`, **zero chat/composer**, full-bleed pencil-hatched Moore Graph with **0 overlaps** + dashed graphite C4 boundary + Moore tables occupying OpenCode's main chat space on `#F5F2EB`, and collapsible `340–380px` right Side Panel).
  - **A2 (15s `.webm` + `@2x` PNG):** Interactive C4 `↓ Layer Down` / Breadcrumb / node click / `↑ Layer Up` zoom walkthrough.
  - **A3 (18s `.webm` + `.gif`):** Blocking `PreToolUse` `/breakpoint` pause -> `toolInput` mutation -> in-place redefine -> resume.
  - **A4 (15s `.webm` + `@2x` PNG):** State Image (`Letter H1`), Fork Diff (`Letter F`), and Stealth Non-Detection Proof (`Letter J`).
  - **A5 (`@2x` PNGs):** Puzzle-piece Plugins discovery/provisioning drawer + Letter Q 3-qual (`objective-quality`, `time-to-delivery`, `cost`) cost scorecard.
- **Launch Copy Headlines (Matter + Turing Leading Framing; `"Moore Automaton"` Provisional):**
  - **Show HN Candidate:** `Show HN: Matter & Turing – Deterministic harness & local paper-study debugger for coding agents`
  - **Tagline / Thesis:** *"Matter — the deterministic stuff in between. Turing runs your agents; every transition holds state."*
  - **Systems / Academic Essay:** *"Matter Between Prompt and Execution: Deterministic State Machines, C4 Zoom, and Live Gates for Turing & Peer Harnesses"*
