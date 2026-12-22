# Matter Core / Moore Colang v0 benchmark harness

Reproducible benchmarks for the empirical claims in `papers/matter-arxiv` (issue #130 comment). Everything runs locally with Bun and SQLite; no network, live harness, or external service is required.

## Run everything

From the repository root:

```bash
bun papers/matter-arxiv/benchmarks/run-all.mjs
bun papers/matter-arxiv/verify-paper.mjs
```

`run-all.mjs` executes each script in a subprocess, records environment metadata (`date`, `git rev-parse HEAD`, Bun version, OS, CPU model, architecture, total memory), and writes:

- `results/environment.json`
- `results/m-colang-perf.json`
- `results/m-redact-scale.json`
- `results/m-image-dedup.json`
- `results/m-overhead.json`
- `results/m-adapter-fidelity.json`
- `results/summary.json`
- `results/summary.md`

Individual scripts can be run directly, e.g.:

```bash
bun papers/matter-arxiv/benchmarks/colang-perf.mjs
bun papers/matter-arxiv/benchmarks/redact-scale.mjs
bun papers/matter-arxiv/benchmarks/image-dedup.mjs
bun papers/matter-arxiv/benchmarks/overhead.mjs
bun papers/matter-arxiv/benchmarks/adapter-fidelity.mjs
```

Total suite runtime is typically under 30 seconds on the reference Linux/WSL host.

## Method summary

Common timing rules in `lib.mjs`:

- Each timed point runs the stated warmup iterations before measuring `repetitions` individual samples with `performance.now()`.
- Results report `minMs`, `medianMs`, `p95Ms`, `maxMs`, `meanMs`, `stdevMs`, and the raw `samplesMs` array.
- Quantiles use linear interpolation (R type 7).
- Every result embeds the environment metadata captured by the script; `results/environment.json` is the runner's capture.

### `M-COLANG-PERF` (`colang-perf.mjs`)

Generates valid deterministic Moore Colang v0 programs at 4/16/64/256 states and 1/2/4/8 transitions per state (capped at 2,048 transitions), verifies `compileColangToSm(...).ok === true`, checks the emitted state/transition counts and deterministic SHA-256 identity (`identity === sha256Hex(canonicalSm)`), then measures full compile + canonical `.sm v0` emission + SHA-256 identity latency (5 warmup, 30 repetitions per point).

Key implementation: `packages/colang/src/{lexer,parser,verify,emit-sm,index}.ts`.

### `M-REDACT-SCALE` (`redact-scale.mjs`)

Builds adversarial inputs at 1 KiB, 16 KiB, 64 KiB, 256 KiB, and 1 MiB from four vectors (unclosed PEM headers, closed PEM blocks containing a sensitive body, mixed token-like secrets + filler, and gate-triggering bait prefixes). Measures `redactSecrets` (3 warmup, 20 repetitions), records output byte length and SHA-256 checksum outside the timed region, verifies deterministic output and secret removal per vector, and checks log-log linearity from 16 KiB to 1 MiB (slope ≤ 1.5, 64 KiB median < 20 ms, 1 MiB median < 250 ms).

Key implementation: `packages/core-model/src/redact-secrets.ts`.

### `M-IMAGE-DEDUP` (`image-dedup.mjs`)

Uses the real `AutomatonDebuggerStore` and `StateImageStore` over a shared temporary SQLite file (same shared-connection pattern as `packages/debugger/debugger-service/server.ts`). For 1, 10, 50, and 100 State Images on one machine, steps a 4-state Moore machine before each `createImage` so `state` and `frames` layers differ while the `config` layer stays constant. Records `PRAGMA wal_checkpoint(TRUNCATE)` + `PRAGMA page_size * PRAGMA page_count`, file/sidecar bytes, layer table row counts/content bytes, config digest uniqueness, naive-vs-stored layer bytes, and `state_images` metadata JSON bytes.

Important caveat: only `state_image_layers` is content-addressed/deduplicated. Each `state_images` row still stores `manifest_json`, `automaton_json`, and full `frames_json`, which dominate SQLite growth at 50–100 images. SQLite page granularity can also yield a zero page delta for 1 image over baseline.

### `M-OVERHEAD` (`overhead.mjs`)

Local microbenchmark only (10 warmup, 40 repetitions per variant), explicitly **not** a live harness benchmark:

- `inproc_unguarded_store_step`: direct `AutomatonDebuggerStore.step()` on a shared SQLite connection (unguarded local baseline).
- `inproc_reverse_driver_step`: `dispatchSymmetricCommand({verb:"step"})` in-process with a no-op livestream hub.
- `inproc_gate_pause_resolve_pair`: `step.pauseAndWait` (hook) resolved by `step.resolve` (ui approve) in-process.
- `inproc_guarded_step_with_gate`: pause-resolve gate pair followed by one `store.step()`.
- `loopback_http_dispatch_step`: Bearer-authenticated POST `/api/reverse/dispatch` to `startDebuggerServer` on `127.0.0.1` port 0.
- `loopback_http_gate_pause_resolve_pair`: two loopback HTTP POSTs for `step.pause` then `step.resolve`.

No `cost` or `time-to-delivery` qual deltas are measured; human think time is excluded by programmatic resolution. Those require controlled live harness runs.

### `M-ADAPTER-FIDELITY` (`adapter-fidelity.mjs`)

Intentionally records `status: "not_measured"` with limitation notes. Live runs across Claude Code, Codex, OpenCode, Antigravity, and Turing were not feasible in this authoring environment, and no accuracy or drop-rate numbers are fabricated or inferred from unit tests.
