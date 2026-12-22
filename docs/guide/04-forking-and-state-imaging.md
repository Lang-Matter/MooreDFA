# 04 — Forking (`Letter F`), Deterministic Replay & State Imaging (`Letter H1`)

Moore Automata gives agent workflows **git-like branching (`Letter F`)** and **OCI/container-like content-addressed checkpoints (`Letter H1`)** inside SQLite WAL—without ever re-running non-deterministic LLM prompts just to inspect or reproduce a state.

---

## 1. Fork Orchestration (`Letter F`) & SHA-256 Deterministic Replay

When an agent reaches a critical decision point (for example, choosing between a fast cache patch vs a strict SQLite WAL migration), freeze a **snapshot** (`frz-...`), fork two parallel branches (`fork-...`), step each independently, verify deterministic SHA-256 replay in `:memory:`, and diff the exact divergence step.

```mermaid
flowchart TD
  BASE["BASELINE_READY<br/>(Initial State)"] -->|freeze_checkpoint| SNAP["SNAPSHOT_FROZEN<br/>(frz-... SHA-256 stateHash)"]
  SNAP -->|POST /api/forks branchName: fork-a| FORKA["Fork A: CANDIDATE_A_FAST"]
  SNAP -->|POST /api/forks branchName: fork-b| FORKB["Fork B: CANDIDATE_B_STRICT"]
  FORKA -->|replay_verified -> promote_winner| WIN["WINNER_PROMOTED<br/>(replayVerify stateHashMatch: true)"]
  FORKB -->|branch_failed| REJ["HYPOTHESIS_REJECTED<br/>(divergedAtStep: 2)"]
```

### Runnable A/B Fork & Replay Walkthrough

```bash
TOKEN=$(cat packages/debugger/debugger-service/data/session-token)

# 1. Load the Forking A/B Hypothesis program (.sm or .co)
bun packages/debugger/debugger-service/cli.ts program load examples/programs/forking-ab-hypothesis.co --target antigravity

# 2. Advance to SNAPSHOT_FROZEN and freeze an immutable baseline snapshot (record returned snapshotId frz-...)
bun packages/debugger/debugger-service/cli.ts step --event freeze_checkpoint
SNAP_ID=$(bun packages/debugger/debugger-service/cli.ts snapshot --branchName baseline | bun -e 'const d = JSON.parse(await new Response(Bun.stdin.stream()).text()); console.log(d.snapshot.snapshotId)')

# 3. Fork Candidate A and Candidate B from the exact same frozen baseline snapshotId
curl -s -X POST http://127.0.0.1:4129/api/forks \
  -H "Authorization: Bearer $TOKEN" -H "content-type: application/json" \
  -d "{\"snapshotId\":\"$SNAP_ID\",\"branchName\":\"candidate-a\"}"

curl -s -X POST http://127.0.0.1:4129/api/forks \
  -H "Authorization: Bearer $TOKEN" -H "content-type: application/json" \
  -d "{\"snapshotId\":\"$SNAP_ID\",\"branchName\":\"candidate-b\",\"activate\":false}"

# 4. Step Candidate A to WINNER_PROMOTED and snapshot it (lookup by branchName)
curl -s -X POST http://127.0.0.1:4129/api/forks/operate \
  -H "Authorization: Bearer $TOKEN" -H "content-type: application/json" \
  -d '{"branchName":"candidate-a","action":"step","event":"try_strategy_a"}'
curl -s -X POST http://127.0.0.1:4129/api/forks/operate \
  -H "Authorization: Bearer $TOKEN" -H "content-type: application/json" \
  -d '{"branchName":"candidate-a","action":"step","event":"replay_verified"}'
curl -s -X POST http://127.0.0.1:4129/api/forks/operate \
  -H "Authorization: Bearer $TOKEN" -H "content-type: application/json" \
  -d '{"branchName":"candidate-a","action":"step","event":"promote_winner"}'
curl -s -X POST http://127.0.0.1:4129/api/forks/operate \
  -H "Authorization: Bearer $TOKEN" -H "content-type: application/json" \
  -d '{"branchName":"candidate-a","action":"snapshot"}'

# 5. Step Candidate B to HYPOTHESIS_REJECTED
curl -s -X POST http://127.0.0.1:4129/api/forks/operate \
  -H "Authorization: Bearer $TOKEN" -H "content-type: application/json" \
  -d '{"branchName":"candidate-b","action":"step","event":"try_strategy_b"}'
curl -s -X POST http://127.0.0.1:4129/api/forks/operate \
  -H "Authorization: Bearer $TOKEN" -H "content-type: application/json" \
  -d '{"branchName":"candidate-b","action":"step","event":"branch_failed"}'

# 6. Deterministically replay Candidate A in an ephemeral :memory: store (verifies SHA-256 stateHashMatch!)
bun packages/debugger/debugger-service/cli.ts replay

# 7. Diff the two forks and inspect lineage
curl -s -X POST http://127.0.0.1:4129/api/forks/diff \
  -H "Authorization: Bearer $TOKEN" -H "content-type: application/json" \
  -d '{"forkA":"candidate-a","forkB":"candidate-b"}'
curl -s -X POST http://127.0.0.1:4129/api/forks/lineage \
  -H "Authorization: Bearer $TOKEN" -H "content-type: application/json" \
  -d '{"branchName":"candidate-a"}'
```

### Real-World Forking Use Cases
- **A/B Architecture & Cost Trials:** Compare two model tiers or refactor paths from the exact same `SNAPSHOT_FROZEN` state and promote the winner that satisfies `QUAL_CATALOG` (`cost` + `objective-quality`).
- **Safe Recovery Before Risky Migrations:** Freeze right before a schema or hook change; if tests fail, `fork.select` or `fork.rewind` back to baseline instantly.
- **Deterministic CI Regression Proof:** `POST /api/automaton/replay` (`replayVerify`) replays recorded frames inside an isolated `:memory:` SQLite instance and verifies `replayedHash === snap.stateHash` without touching live tables.

---

## 2. Layered SHA-256 State Imaging (`Letter H1`)

While **Forks** track live branches inside one debugger database, **State Images** (`StateImageStore` in `packages/debugger/debugger-service/src/state-image-store.ts`) package an automaton into **three content-addressed, deduplicated SHA-256 layers** that can be exported, attached to GitHub issues, and imported on another machine:

1. **`config` layer (`sha256:...`)** — canonical sorted state graph, state status outputs, deterministic transition table, Mermaid diagram, and liveness analysis.
2. **`state` layer (`sha256:...`)** — `{ currentState, stepCount, frozen }`.
3. **`frames` layer (`sha256:...`)** — ordered execution trace (`stepIndex`, `fromState`, `toState`, `event`, `contextJson`).

The root image digest hashes the three layer digests (`img-<first-12-hex>`). Twenty checkpoints of the same machine share **one** stored `config` layer row in `state_image_layers`!

### Runnable State Imaging & Bug-Repro Export/Import Walkthrough

```bash
TOKEN=$(cat packages/debugger/debugger-service/data/session-token)

# 1. Create a content-addressed State Image of the active automaton
curl -s -X POST http://127.0.0.1:4129/api/images \
  -H "Authorization: Bearer $TOKEN" -H "content-type: application/json" \
  -d '{"note":"Golden QA repro checkpoint"}'

# 2. List stored images and cryptographically verify layer digests
curl -s http://127.0.0.1:4129/api/images
curl -s -X POST http://127.0.0.1:4129/api/images/inspect \
  -H "Authorization: Bearer $TOKEN" -H "content-type: application/json" \
  -d '{"imageId":"img-<12hex>"}'

# 3. Export a portable JSON bundle (attach to a bug report or CI artifact)
curl -s -X POST http://127.0.0.1:4129/api/images/export \
  -H "Authorization: Bearer $TOKEN" -H "content-type: application/json" \
  -d '{"imageId":"img-<12hex>"}' > repro-image.json

# 4. Import on any machine (fail-closed SHA-256 digest verification!) and reload as a new clone or in-place
curl -s -X POST http://127.0.0.1:4129/api/images/import \
  -H "Authorization: Bearer $TOKEN" -H "content-type: application/json" \
  -d @repro-image.json

curl -s -X POST http://127.0.0.1:4129/api/images/reload \
  -H "Authorization: Bearer $TOKEN" -H "content-type: application/json" \
  -d '{"imageId":"img-<12hex>","mode":"new"}'
```

Next: [05 — Portable `.sm` / `.scxml` / `.co` Cross-Harness Programs](./05-portable-harness-programs.md)
