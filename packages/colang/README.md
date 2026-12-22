# `@moore-automata/colang`

Zero-dependency, pure TypeScript/Bun compiler for **Pruned Moore Colang v0 (`.co`)**
that emits canonical **`.sm v0` JSON** (`application/sm+json`, `sm: "0.1"`).

- Authoring-only compiler: no 4th runtime, no HTTP server, no SQLite, no Python.
- Pure, synchronous and browser-safe: no filesystem, network, `eval`, VM or subprocess use.
- Deterministic by construction: unique initial state, deterministic `(from, event)` transitions,
  canonical sorted JSON and SHA-256 `smIdentity` parity with `sm-filetype.ts`.
- Zero LLM calls and zero arbitrary execution: closed action allowlist
  `none | log | trace | breakpoint`; `mutate` is rejected at compile time.

## Grammar (`Moore Colang v0`)

```ebnf
program       = machine_decl , EOF ;
machine_decl  = "machine" , MACHINE_ID , [ "kind" , "moore" ] , ":" , NEWLINE
              , INDENT , [ meta_block ] , alphabet_decl , outputs_decl
              , state_block , { state_block } , DEDENT ;
meta_block    = "meta" , ":" , NEWLINE , INDENT , { meta_kv } , DEDENT ;
meta_kv       = ( "owner" | "c4_layer" | "harness_family" | "qual_target"
                | "provenance" | "description" ) , ":" , ( WORD | STRING ) , NEWLINE ;
alphabet_decl = "alphabet" , "[" , EVENT_TOK , { "," , EVENT_TOK } , "]" , NEWLINE ;
outputs_decl  = "outputs" , "[" , OUT_TOK , { "," , OUT_TOK } , "]" , NEWLINE ;
state_block   = ( "flow" | "state" ) , STATE_ID , ":" , NEWLINE , INDENT
              , "output" , OUT_TOK , NEWLINE
              , [ "kind" , ( "initial" | "normal" | "gate" | "accept" | "error" ) , NEWLINE ]
              , [ "pause" , "[" , TOOL_ID , { "," , TOOL_ID } , "]" , NEWLINE ]
              , { match_edge } , DEDENT ;
match_edge    = ( "match" , EVENT_TOK , "->" , STATE_ID | "loop" , EVENT_TOK , [ "->" , STATE_ID ] )
              , [ "execute" , ( "none" | "log" | "trace" | "breakpoint" ) ] , NEWLINE ;
```

- Uniform `:` block headers; 2- or 4-space indentation (tabs rejected).
- One `flow`/`state <STATE_ID>:` block is exactly one explicit Moore state `q ∈ Q` with one
  required state output `output <gamma>` (`λ(q) ∈ Γ`). No anonymous state synthesis.
- `alphabet [...]` declares `Σ`; `outputs [...]` declares `Γ`.
- `kind` accepts the five runtime kinds; `.sm v0` keeps `initial | normal | accept` and
  records `gate`/`error` plus `pause [Tool...]` under `extensions.moore.stateMeta`.
- `meta:` is a closed allowlist: `owner`, `c4_layer` (`1..7`), `harness_family`
  (`google | anthropic | codex | opencode | moore`), `qual_target` (hyphenated
  `QUAL_CATALOG` ids: `objective-quality | time-to-delivery | cost`), `provenance`,
  `description`. It is emitted under `extensions.moore.meta`.
- **Moore Machine Tuple (`docs` formalism):** A `.co` program defines one finite deterministic Moore transducer `(Q, Σ, Γ, δ, λ, q0)`, mapping discrete inputs `Σ` to deterministic state transitions `δ` and state outputs `λ(q) ∈ Γ` (abstracted out of default end-user UI chrome).
- **Deterministic Loops & Self-Recursion:** States support cycle back-edges (`match <event> -> <PREV_STATE>`) and self-recursive transitions (`match <event> -> <SAME_STATE>` or shorthand `loop <event> [execute <action>]` targeting the owning state) so each discrete input produces its Moore state output (`input -> output -> input -> output`) across bounded execution epochs (`runColangEpochs()`).
- **Strictly Guardless, Sendless, and Non-Concurrent (`GUARD_CATALOG` Unused):**
  - No variables, assignments, expressions, or transition guards (`$...`, `var`, `let`, `const`, `=`, `==`, `!=`, `<`, `>`, `if`, `elif`, `else`, `when`, `guard`, `guards`, `cond`); only discrete event symbols declared in `alphabet [...]`.
  - No `send` / `emit` internal event generation — states declare Moore outputs `output <gamma>` (`λ(q)`) only.
  - No concurrency or multi-automaton activation — no `activate`, `deactivate`, `parallel`, `@loop` decorators, `while`/`for`/`repeat` Turing loops, filesystem `import`, `use` inlining, Colang 1.0 (`define ...`), LLM `...`, `mutate`, or arbitrary execution; strictly **one automaton per `.co` file**.

## Example

```text
machine ralph_gate kind moore:
  meta:
    c4_layer: 6
    harness_family: opencode
    qual_target: objective-quality
  alphabet [charter_ready, slice_complete, tests_ok]
  outputs [idle, active, done]
  flow IDEATE:
    output idle
    kind initial
    match charter_ready -> IMPLEMENT execute breakpoint
  flow IMPLEMENT:
    output active
    kind gate
    pause [Bash, Edit]
    match slice_complete -> DELIVER execute log
  flow DELIVER:
    output done
    kind accept
```

## API

```ts
import { compileColangToSm, parseColang, runColangEpochs } from "@moore-automata/colang";

const result = compileColangToSm(source);
if (result.ok) {
  result.document;    // SmDocument (sm: "0.1", machineKind: "moore")
  result.canonicalSm; // canonical compact JSON, code-unit sorted
  result.identity;    // SHA-256 hex of canonicalSm
  result.diagnostics; // { unreachableStates, sinkStates, selfLoops, productiveCycles, livelockCycles, deadlockFree, allReachable }
}

const run = runColangEpochs(source, ["start", "step", "step", "complete"]);
if (run.ok) {
  run.trace.outputs;  // [λ(q0), λ(q1), λ(q2), ...] input -> output across epochs
}
```

`compileColangToSm` returns `{ ok: false, errors }` with a fail-closed error taxonomy:

`E_SYNTAX`, `E_SIZE_CAP`, `E_TURING_LOOP`, `E_COLANG_V1_AMBIGUOUS`, `E_FORBIDDEN_EXEC`,
`E_INVALID_META`, `E_MOORE_OUTPUT_MISSING`, `E_OUTPUT_UNDECLARED`,
`E_NONDETERMINISTIC_EDGE`, `E_SM_VALIDATION`.

## Resource caps

`MAX_COLANG_BYTES = 262_144`, `MAX_COLANG_STATES = 256`, `MAX_COLANG_TRANSITIONS = 2048`,
`MAX_INDENT_DEPTH = 4`, `MAX_NAME_LENGTH = 200`, `MAX_OUTPUT_LENGTH = 256`,
`MAX_EVENT_LENGTH = 128`, `MAX_STRING_LENGTH = 4096`, `MAX_ERRORS = 50`, `MAX_EPOCH_STEPS = 1024`.

## Verification

```bash
cd packages/colang
bun test tests
bun run check
```

The suite covers 10 valid fixtures (including Moore Machine B, Ralph gate, self-recursive `epoch-loop.co`, zero-LLM
guardrail, all three quals, C4/harness metadata and split liveness/cycle diagnostics), 16
adversarial negative fixtures, guard/var/send/@loop/multi-machine/epoch-runner tests, `.sm v0` parity against
`packages/debugger/debugger-service/src/sm-filetype.ts`, and static package guards
(dependencies `{}`, `< 800` LOC in `src/`, `GUARD_CATALOG` unused, zero forbidden extensions or execution/IO tokens).

## Provenance and license

Apache-2.0. Derived in syntax and semantics from the Colang language in
[`NVIDIA-NeMo/Guardrails`](https://github.com/NVIDIA-NeMo/Guardrails) (Apache-2.0);
see `NOTICE`, `THIRD_PARTY_NOTICES.md`, and `LICENSE`. The private Colang fork is used
for provenance; no Python code, model weights, or upstream binaries enter this package.
