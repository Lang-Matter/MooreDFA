# 03 — Debugging Workflows, Cost Evals & Real Use Cases

Moore Automata combines formal state-machine verification with live multi-harness runtime diagnostics: `/breakpoint` rules, in-place machine hot-redefinition, NDJSON `stream-json` span ingestion, `causalCutSeq` ordering, CDP Visual X-Ray, Time-Travel rewind, and **`WORKFLOW_QUAL_CATALOG` Cost & Latency Evals**.

---

## Use Case 1: Prompt & HTTP `/breakpoint` Guardrails

You can arm tool breakpoints either directly inside a prompt sent through a bridged harness (`/breakpoint ...`) or over HTTP:

```bash
TOKEN=$(cat packages/debugger/debugger-service/data/session-token)

# Pause before any Bash tool execution
curl -s -X POST http://127.0.0.1:4129/api/breakpoints/command \
  -H "Authorization: Bearer $TOKEN" -H "content-type: application/json" \
  -d '{"command":"/breakpoint pause Bash Inspect shell command before execution"}'

# Hard-deny WebFetch calls during an offline test audit
curl -s -X POST http://127.0.0.1:4129/api/breakpoints/command \
  -H "Authorization: Bearer $TOKEN" -H "content-type: application/json" \
  -d '{"command":"/breakpoint deny WebFetch Offline hermetic test boundary"}'

# List active rules and clear slash-origin rules when finished
curl -s -X POST http://127.0.0.1:4129/api/breakpoints/command \
  -H "Authorization: Bearer $TOKEN" -H "content-type: application/json" -d '{"command":"/breakpoint list"}'
curl -s -X POST http://127.0.0.1:4129/api/breakpoints/command \
  -H "Authorization: Bearer $TOKEN" -H "content-type: application/json" -d '{"command":"/breakpoint clear"}'
```

> **Security Invariant:** Portable `.sm`, `.scxml`, and `.co` program files are restricted to `"pause"` and `"deny"` gates (`"mutate"` is rejected with `E_FORBIDDEN_EXEC` in program files so untrusted files can never rewrite tool arguments). Interactive `"mutate"` remains available only to explicit local operator calls on `:4129`.

---

## Use Case 2: Hot-Redefining a Machine While Paused at a Breakpoint

Discover a missing recovery transition mid-run while a tool call is parked? Use `POST /api/breakpoints/redefine` (`Second D`, `[SHIPPED ON MAIN]`) to hot-swap the state machine **without losing `automatonId`, `stepCount`, history frames, or the parked break**:

```bash
TOKEN=$(cat packages/debugger/debugger-service/data/session-token)

# Load the live-debugging-breakpoints schema migration SCXML demo
bun packages/debugger/debugger-service/cli.ts program load examples/programs/live-debugging-breakpoints.scxml --target claude

# Step into REVIEW_DDL_GATE and park a live break in the step queue
bun packages/debugger/debugger-service/cli.ts step --event migration_staged
bun packages/debugger/debugger-service/cli.ts step.pause --toolName Bash --reason "Pause before hot-redefine"

# Redefine in-place (SCXML or enumerated structured definition) while preserving history!
curl -s -X POST http://127.0.0.1:4129/api/breakpoints/redefine \
  -H "Authorization: Bearer $TOKEN" \
  -H "content-type: application/json" \
  -d '{
    "entryState": "REVIEW_DDL_GATE",
    "scxml": "<scxml xmlns=\"http://www.w3.org/2005/07/scxml\" xmlns:moore=\"https://agentic-resources.dev/ns/moore\" version=\"1.0\" initial=\"PLAN_MIGRATION\" moore:name=\"hot-patched-migration\"><state id=\"PLAN_MIGRATION\" moore:kind=\"initial\" moore:output=\"idle\"><transition event=\"migration_staged\" target=\"REVIEW_DDL_GATE\"/></state><state id=\"REVIEW_DDL_GATE\" moore:kind=\"gate\" moore:output=\"paused\"><transition event=\"retry_clean\" target=\"DEPLOYED\"/></state><final id=\"DEPLOYED\" moore:kind=\"accept\" moore:output=\"done\"/></scxml>"
  }'
```

---

## Use Case 3: Time-Travel Rewind, `causalCutSeq` & NDJSON Stream Stepping

Every mutation returns `x-causal-cut-seq`, a strictly increasing integer persisted in SQLite WAL (`debugger_meta`) that orders spans, frames, and hook evaluations across concurrent sessions.

1. **Ingest Claude `stream-json` NDJSON frames (`POST /api/step/ingest`):**
   Evaluates embedded `control_request` (`subtype: "can_use_tool"`) frames against active `breakpoint_rules` and records normalized `session | turn | tool | delta | approval_gate` spans queryable at `GET /api/step/spans?sessionId=dbg-1`.
2. **Rewind to Any Historical Step (`POST /api/automaton/time-travel`):**
   ```bash
   # Rewind active automaton back to step 1 (or 0 to reset cleanly to initialState)
   bun packages/debugger/debugger-service/cli.ts rewind --stepIndex 1
   ```

---

## Use Case 4: Hook Dry-Run / Profiling & Local CDP Visual X-Ray

Catch broken hook configs or UI regressions locally (`DO_NOT_TRACK=1`, zero external calls, zero PinchTab):

```bash
TOKEN=$(cat packages/debugger/debugger-service/data/session-token)

# Static audit of workspace hook files (.claude/settings.json, plugin hooks.json, register.js)
curl -s http://127.0.0.1:4129/api/hooks/audit

# Subprocess dry-run & latency profile of a hook command with causal-cut tracking
curl -s -X POST http://127.0.0.1:4129/api/hooks/profile \
  -H "Authorization: Bearer $TOKEN" \
  -H "content-type: application/json" \
  -d '{"command":"bun packages/debugger/debugger-service/hooks/harness-debug-bridge.mjs --stealth","payload":{"hook_event_name":"Stop","session_id":"prof-1"}}'

# Local CDP Visual X-Ray & Before/After Layout/Contrast Diff
curl -s -X POST http://127.0.0.1:4129/api/cdp/xray \
  -H "Authorization: Bearer $TOKEN" \
  -H "content-type: application/json" \
  -d '{"url":"http://127.0.0.1:4129/","includeCompact":true}'
```

---

## Use Case 5: Evals of Cost & Delivery (`WORKFLOW_QUAL_CATALOG`)

Moore Automata ships a frozen 3-axis workflow evaluation catalog (`GET /api/quals`, defined in `packages/core-model/src/options.ts`):
- **`objective-quality`** (`direction: "higher"`, e.g. `minScore: 0.90`)
- **`time-to-delivery`** (`direction: "lower"`, e.g. `maxMs: 2500`)
- **`cost`** (`direction: "lower"`, e.g. `maxCostUsd: 0.15`)

```mermaid
stateDiagram-v2
  [*] --> BUDGET_INIT
  BUDGET_INIT --> EXECUTE_SLICE: dispatch_plan
  EXECUTE_SLICE --> EVAL_COST_GATE: cost_within_budget
  EXECUTE_SLICE --> ECONOMY_DOWNGRADE: cost_threshold_exceeded (BP)
  ECONOMY_DOWNGRADE --> EVAL_COST_GATE: downgrade_tier_applied
  ECONOMY_DOWNGRADE --> BUDGET_HALTED: hard_cap_breached
  EVAL_COST_GATE --> QUAL_REPORT_READY: cost_within_budget
  EVAL_COST_GATE --> BUDGET_HALTED: hard_cap_breached (BP)
  QUAL_REPORT_READY --> CERTIFIED_DONE: quals_certified
  CERTIFIED_DONE --> [*]
```

Run the bundled Cost-Eval program (`examples/programs/cost-evals-quals-gate.sm` or `.co`):

```bash
# 1. Inspect the server's QUAL_CATALOG
curl -s http://127.0.0.1:4129/api/quals

# 2. Plan & load the Cost-Eval budget gate program (shows projected USD & latency vs bounds)
bun packages/debugger/debugger-service/cli.ts program plan examples/programs/cost-evals-quals-gate.sm
bun packages/debugger/debugger-service/cli.ts program load examples/programs/cost-evals-quals-gate.sm --target antigravity

# 3. Step a within-budget path (or fire cost_threshold_exceeded to test ECONOMY_DOWNGRADE / BUDGET_HALTED!)
bun packages/debugger/debugger-service/cli.ts step --event dispatch_plan
bun packages/debugger/debugger-service/cli.ts step --event cost_within_budget
bun packages/debugger/debugger-service/cli.ts step --event cost_within_budget
bun packages/debugger/debugger-service/cli.ts step --event quals_certified
```

When `cost_threshold_exceeded` transitions into `ECONOMY_DOWNGRADE` (or `hard_cap_breached` transitions into `BUDGET_HALTED`, where `pauseAction: "deny"` blocks `Bash`, `Edit`, `Write`, and `Task`), runaway token/compute spend is stopped deterministically before another expensive subagent turn can fire.

Next: [04 — Forking (`Letter F`), Deterministic Replay & State Imaging (`Letter H1`)](./04-forking-and-state-imaging.md)
