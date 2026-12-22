# Brand Architecture & Website Direction — **Matter**

> **Status:** Authoritative Brand & Naming Policy (`Agentic-Resources/moore-automata`)
> **Tracking Issue:** [#115](https://github.com/Agentic-Resources/moore-automata/issues/115)
> **Scope:** Applies to external website copy, marketing/positioning docs, UI/UX prose, README/wiki framing, and launch communications. Does **NOT** rename existing TypeScript symbols, HTTP routes (`/api/moore/*`), package identifiers (`@moore-automata/*`), or CLI flags.

---

## 1. The Brand Hierarchy ("The Stuff in Between")

**Matter** is the umbrella brand — conceived as a direct tribute to **Antigravity** (via *Antimatter*: **Matter** is *the stuff in between*). Where autonomous LLM loops float weightlessly, **Matter** provides the deterministic mass, boundaries, and state sitting between:
- **Vendor harnesses:** one neutral control plane connecting **Turing, Antigravity, Claude Code, Codex, and OpenCode**;
- **Prompts and execution:** live `PreToolUse` approval/deny/mutate gates, `/` breakpoints, and pause-time machine redefinition sitting between model intent and filesystem/tool side effects;
- **Natural language and runtime:** static `.co` / `.sm` / `.scxml` specs compiling cleanly to deterministic Moore transitions `δ(q, σ) → (q', λ(q'))`.

| Component | Official Name | Lock Status | Role in the Stack |
|---|---|---|---|
| **Parent Brand & Thesis** | **Matter** | **LOCKED** | *"The deterministic stuff in between"* — umbrella brand & architectural identity across website, CLI onboarding, and OSS suite. |
| **Flagship Harness** | **Turing** | **LOCKED** | Our agentic harness running **Threads** (Slack channels on a single top tab bar), **Sessions** (expandable Slack threads holding prompts/responses, agents, or orchestrators), and portable `.co`/`.sm`/`.scxml` workflows across IDE/CLI targets. |
| **Language** | **Moore Colang** (`.co`), `.sm` v0, W3C SCXML | **LOCKED (format) / Technical** | Guardless, sendless, non-concurrent deterministic state-machine language (`packages/colang`) supporting epoch loops & self-recursion (`q -> q`), compiling cleanly to canonical `.sm v0` and SCXML. |
| **Framework & Substrate** | **Matter Framework / Matter Core** | **LOCKED** | Formal `(Q, Σ, Γ, δ, λ, q0)` engine (documented in specs, abstracted out of default UI chrome), 3-qual ledger (`WORKFLOW_QUAL_CATALOG`), cross-harness plugins/installers, and loopback privacy boundary. |
| **Visual Workbench & Debugger** | **"Moore Automaton"** | **`[PROVISIONAL / TBD]`** | **Working internal/technical name ONLY — final consumer product name is NOT finalized yet.** External website headlines and release copy lead with **Matter**, **Turing**, and **Colang**, and treat `"Moore Automaton"` explicitly as a working technical name while final consumer naming is decided. |

---

## 2. Visual System & Aesthetics

- **Palette & Craft:** Warm archival parchment (`#F5F2EB`) and raised paper (`#FAF8F4`) with graphite ink (`#1F1D1A`, WCAG 2.2 AA `15.04:1`), warm dark study (`#161513` / `#1E1C19` with vellum `#EDE8DE`), `1px` structural hairlines, and 42° colored-pencil diagonal hatch states (blue/ochre/rose/sage).
- **Design Lineage:** Uniting Barnes & Noble warmth, Apple/Mac restraint, Alan Turing paper-machine rigor, Claude archival tone, Antigravity (`opengravity`) hairline rails, and Google spatial clarity — explicitly rejecting cold-slate SaaS trace dashboards.
- **Privacy Principle Applied to Web & Runtime:** Zero trackers (`DO_NOT_TRACK=1`), self-hosted typography/assets where possible, loopback-only local control (`127.0.0.1`), single-pass `O(n)` secret redaction, and stealth mode (`{"continue":true}`).

---

## 3. Website Architecture & Technical Stack Direction (`Agentic-Resources/matter-web`)

- **Dedicated Private Website Repository:** [`Agentic-Resources/matter-web`](https://github.com/Agentic-Resources/matter-web) (private; decoupled static/direct-DOM web release surface so OSS/marketing site deploys stay isolated from monorepo runtime releases).

For the release website unifying **Matter**, **Turing**, **Colang**, and the **Framework**:

1. **Product Framing (4-in-1 C4 Narrative):**
   - **Hero:** **Matter** (*"Between prompt and execution lives state"*) introducing **Turing** (the harness) + **Colang** (`.co`/`.sm`/`.scxml`) + **Matter Framework**, alongside the `#F5F2EB` paper-pencil study & `bun run demo`.
   - **Interactive Specimen (No-Backend In-Browser Compiler):** Bundle zero-dependency `packages/colang` directly in the browser so visitors edit or select the 5 runnable demos (`Forking A/B Replay`, `Live Breakpoint + State Imaging`, `Stealth Reverse-Drive`, `Multi-Harness Turing Orchestrator`, `Cost Evals`) and watch live `.co -> .sm v0 -> SVG` transitions on the page in `<2ms`.
2. **Frontend & Application Logic Stack — `Effect` (`Effect-TS`) + Zero-VDOM Direct DOM / Static Pages ("Neither Angular Nor React"):**
   - **Core JS/TS Abstraction:** **Effect (`Effect-TS`)** — NOT a UI framework, but the typed TypeScript effect system (`Effect<A, E, R>`, structured concurrency, `Layer` dependency injection, `Schema`, `Stream`) powering all state-machine orchestration, `.co → .sm v0` browser compilation, retry/timeout policies, and typed event flows.
   - **DOM / Rendering Layer (Reject Angular & React Virtual DOM):** Pair `Effect` with lightweight zero-VDOM static HTML + direct-DOM TypeScript islands (pre-rendered **Astro** pages for landing prose + `docs/guide/01..05` Markdown, with **Vanilla TypeScript / Custom Elements / Signals** rendering the `<2ms` interactive `.co` → `.sm v0` → SVG specimen).
   - Direct DOM/SVG updates align 1:1 with the local cockpit's vanilla ES module + SVG architecture (`packages/debugger/debugger-service/public/`).
3. **Propagation Rules for Contributors (AGY + DeepSeek Swarms):**
   - Always write **"Matter"** for the umbrella ecosystem/brand and **"Turing"** for our harness in prose.
   - Always annotate **"Moore Automaton"** as `[Provisional working name — TBD]` when introducing it as a product surface in external-facing docs or landing copy; keep existing TypeScript symbols, package names (`@moore-automata/*`), API routes (`/api/moore/*`), and CLI verbs intact for backwards compatibility.
