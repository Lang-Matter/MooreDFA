# 05 — Portable `.sm` / `.scxml` / `.co` Cross-Harness Programs

Portable Harness Programs (`packages/debugger/debugger-service/src/harness-program-loader.ts`) let you author a single deterministic Moore state machine in **`.sm` v0 JSON**, **W3C `.scxml`**, or **Moore Colang `v0` (`.co`)** and run it across **Antigravity (`agy`), Claude Code (`claude`), Codex (`codex`), and OpenCode (`opencode`)** without ever breaking or overwriting existing user plugins.

---

## 1. The Three Portable Formats (100% Deterministic, Zero-RCE)

```mermaid
flowchart LR
  CO["Moore Colang v0 (.co)<br/>packages/colang LL(1)"] --> SM["Canonical .sm v0 JSON<br/>(application/sm+json + SHA-256 identity)"]
  SCX["W3C SCXML 1.0 (.scxml)<br/>xmlns:moore extension"] --> SM
  SM --> PLAN["planHarnessProgram (--dry-run)<br/>Zero disk writes + Qual projection"]
  PLAN --> LOAD["applyHarnessProgram<br/>Spawns Orchestrators + Subagents + Gates"]
```

| Format | Media Type / Spec | Best For | Bundled Examples (`examples/programs/`) |
|---|---|---|---|
| **`.co`** (Moore Colang `v0`) | Zero-dep `packages/colang` LL(1) compiler -> `.sm v0` | Fast human & agent authoring with indentation-scoped `flow` states, `pause [...]` tool gates, and closed `meta:` headers. | `ralph-qa-gate.co`, `multi-harness-orchestrator.co`, `forking-ab-hypothesis.co`, `live-debugging-breakpoints.co`, `stealth-reverse-drive.co`, `stealth-audit-workflow.co`, `cost-evals-quals-gate.co` |
| **`.sm`** (`.sm v0` JSON) | `application/sm+json` (`sm: "0.1"`) | Canonical content-addressed storage (`smIdentity()` SHA-256), `extensions.moore` (`thread`, `session`, `subagents`, `stateMeta`, `quals`). | `ralph-qa-gate.sm`, `multi-harness-orchestrator.sm`, `forking-ab-hypothesis.sm`, `stealth-reverse-drive.sm`, `cost-evals-quals-gate.sm` |
| **`.scxml`** (W3C SCXML 1.0) | `application/scxml+xml` (`xmlns:moore`) | Interoperability with W3C SCXML / XState / formal verification toolchains (`GET /api/automaton/:id/export.scxml`). | `multi-harness-debug.scxml`, `live-debugging-breakpoints.scxml` |

> **Standalone User Workflows (Zero Plugin Self-Coupling):** Every demo in `examples/programs/` models a realistic, standalone software-engineering workflow (`web-app`, `api-service`, `auth-core`, `checkout-worker`, `billing-api`, `db-migrations`, `search-indexer`)—completely decoupled from Matter/Turing's own plugin shims or internal packages.

### Locked Moore Colang `v0` (`.co`) Release Rules
To guarantee `O(n)` LL(1) verification, zero side effects, and 100% deterministic replay across epochs, every `.co` file adheres strictly to the Stage-1 Colang `v0` contract:
- **1 Automaton per `.co` File:** Exactly one `machine <name> kind moore:` block per file.
- **Deterministic Loops & Self-Recursion Across Epochs:** Iterative workflows and epoch loops are modeled explicitly as deterministic state transitions and self-recursion (`match <event> -> <SAME_STATE>`, e.g. `match change_recorded -> RECORD_CHANGES execute trace` or `VERIFY -> IMPLEMENT`), mapping input events to state outputs across epochs.
- **No Variables, Expressions, or Guards:** `if`, `else`, `elif`, `when`, `$`, and `=` are prohibited (`GUARD_CATALOG` is unused in `.co` v0).
- **No Event Emission or Concurrency Directives:** `send`, `activate`, `@loop`, and `parallel` are prohibited.

---

## 2. CLI & HTTP Reference (`program plan` & `program load`)

### Dry-Run Capability & Plugin Safety Plan (Default, Zero Disk Writes)

```bash
# Preview target adapters, C4 Thread/Orchestrator/Subagent names, tool-name translations, and cost quals
bun packages/debugger/debugger-service/cli.ts program plan examples/programs/multi-harness-orchestrator.sm --target auto

# Or via HTTP POST /api/program/plan (using the local 256-bit Bearer session token)
TOKEN=$(cat packages/debugger/debugger-service/data/session-token)
curl -s -X POST http://127.0.0.1:4129/api/program/plan \
  -H "Authorization: Bearer $TOKEN" \
  -H "content-type: application/json" \
  -d '{"source":"machine demo kind moore:\n  alphabet [go]\n  outputs [idle, done]\n  flow S0:\n    output idle\n    kind initial\n    match go -> S1 execute log\n  flow S1:\n    output done\n    kind accept","format":"co","target":"antigravity"}'
```

### Live Load Into `:4129` (With Optional `--apply` Sandboxed Staging)

```bash
# 1. Load automatons + /breakpoint gates into SQLite ONLY (zero config files touched on disk)
bun packages/debugger/debugger-service/cli.ts program load examples/programs/cost-evals-quals-gate.co --target antigravity

# 2. Load AND stage non-breaking additive plugin shims into an explicit workspace directory
bun packages/debugger/debugger-service/cli.ts program load examples/programs/ralph-qa-gate.sm \
  --target claude \
  --apply \
  --workspace /path/to/isolated-project

# 3. Load in Stealth fail-open background mode
bun packages/debugger/debugger-service/cli.ts program load examples/programs/stealth-reverse-drive.co \
  --target codex \
  --stealth
```

---

## 3. Strict Non-Destructive Plugin Guarantee & Zero-RCE Security

1. **Existing Plugins & Comments Preserved 100%:**
   - **`opencode.jsonc`:** Never overwritten or stripped of `//` / `/* */` comments; existing `plugin` and `mcp` entries stay byte-for-byte intact while `.moore/staged-plugins/moore-opencode/program-manifest.json` records program topology.
   - **`.claude/settings.json`:** Backed up first; preserves all `enabledPlugins`, `mcpServers`, `permissions`, and existing hooks while staging a standalone `--plugin-dir`-ready `.moore/staged-plugins/moore-harness-bridge` (`claude plugin validate --strict` clean).
   - **`.codex/hooks.json` & `.codex/config.toml`:** Backed up first; preserves all comments and `[mcp_servers.*]` tables while additively ensuring `[features] hooks = true` and staging `.moore/staged-plugins/moore-codex` (from `packages/debugger/plugins/codex-harness-starter`).
   - **`.agents/hooks.json` (Antigravity):** Backed up first; preserves existing named hook groups (such as `oma-*`) and stages `.moore/staged-plugins/moore-agy` (`agy plugin validate --strict` clean, automatically translating `Bash -> run_command`, `Edit -> edit_file`, `Write -> write_file`, `Task -> invoke_subagent`).
2. **Instant Byte-for-Byte Rollback:** Every `--apply` run writes `<workspace>/.moore/backups/<backupId>/rollback.json`, restorable via `rollbackHarnessProgramPlugins(rollbackManifestPath)`.
3. **Zero-RCE Input Validation:** `parseHarnessProgram` fail-closed rejects `FORBIDDEN_EXECUTABLE_KEYS` (`mutate`, `eval`, `exec`, `execute`, `spawn`, `command`, `shell`, `hook`, `plugin`, `__proto__`, `constructor`, `prototype`), `on*` event handlers, `http(s):`/`file:`/`data:`/`javascript:`/UNC paths, XML `<!DOCTYPE`/`<!ENTITY` XXE payloads, and Colang Turing loops (`while`, `for`, `use`, `import`).

---

## 4. Reproducing the Live Two-Plugin PoC (`agy` + Zero-Telemetry Sandboxed `claude`)

Run the self-contained PoC verifier (`packages/debugger/debugger-service/scripts/run-program-poc.mjs`), which boots an ephemeral `127.0.0.1:0` server in `os.tmpdir()` and verifies:
1. **First Plugin (`agy`):** Stages `moore-agy` + validates both `moore-agy` and `codex-harness-starter` with `agy plugin validate --strict --json` (`0` errors, `0` warnings) + drives live Antigravity hook events.
2. **Second Plugin (`claude` — Empty, Sandboxed, Zero-Telemetry, Pre-Authed):** Creates a fresh temp `CLAUDE_CONFIG_DIR` seeded **only** with pre-auth credentials, enforces `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1`, `DISABLE_TELEMETRY=1`, `DISABLE_ERROR_REPORTING=1`, `DISABLE_BUG_COMMAND=1`, and `DO_NOT_TRACK=1`, validates `moore-harness-bridge` with `claude plugin validate --strict --json`, invokes `claude -p ... --plugin-dir <staged> --setting-sources local --strict-mcp-config --max-turns 1`, exercises a live blocking `PreToolUse(Bash)` gate approval round-trip, wipes the temp sandbox, and cryptographically verifies via SHA-256 that your real `~/.claude/settings.json` was untouched!
3. **Fork + SHA-256 Replay + State Imaging + Stealth Proof + Cost Evals (+ Optional Headless Playwright `@2x` PNGs & `.webm` Video):**

```bash
# Run the complete hermetic PoC (zero mutations to ~/.claude or ~/.gemini)
bun packages/debugger/debugger-service/scripts/run-program-poc.mjs

# Optional: also capture Retina @2x Showcase PNGs + poc-fork-replay-debug-cost.webm via headless Chrome/Playwright
DO_NOT_TRACK=1 bun packages/debugger/debugger-service/scripts/run-program-poc.mjs \
  --skip-live-llm \
  --capture-media ./poc-artifacts
```

Back to [README.md](../../README.md) | Start at [01 — Quickstart & Workspace Ownership](./01-quickstart-and-ownership.md)
