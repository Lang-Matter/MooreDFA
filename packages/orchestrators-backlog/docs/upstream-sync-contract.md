# Upstream sync contract: `packages/orchestrators-backlog` ↔ `antigravity-orchestrator-backlog-plugin`

`packages/orchestrators-backlog` was migrated into this monorepo from the standalone
`antigravity-orchestrator-backlog-plugin` repository while the standalone repository continued to
evolve. This contract defines how shared `src/*.ts` files stay aligned without blind overwrites or
mutating the external repository from Moore Automata automation.

## Ownership and direction

| Surface | Canonical owner | Notes |
| --- | --- | --- |
| Antigravity plugin features in shared `src/*.ts` | standalone `antigravity-orchestrator-backlog-plugin` (`dev-feat`) | Port feature hunks forward; never overwrite monorepo-only overlays. |
| OpenCode v2 integration and monorepo packaging | `packages/orchestrators-backlog` (this repo) | Owns `src/opencode-reader.ts`, `src/panel-server.ts`, `src/rune-gui-bridge.ts`, `gui/`, `scripts/install-opencode.ts`, and `opencode/`. |
| Plugin install/runtime packaging | `packages/orchestrators-backlog` (this repo) | Release bundle is built here; standalone repo remains its own release artifact. |

Rules:

1. **No blind copy in either direction.** Shared files contain unilateral changes on both sides.
   Port only reviewed feature hunks onto the target tree, preserving the target's exports and tests.
2. **Monorepo-only files stay monorepo-only** unless the standalone repo adds its own OpenCode
   surface deliberately: `opencode-reader.ts`, `panel-server.ts`, `rune-gui-bridge.ts`.
3. **External-only files are upstream candidates** and are not added to this monorepo by a sync
   unless a feature issue explicitly adopts them: `dispatch-ledger.ts`, `message-dispatch.ts`,
   `message-envelope.ts`, `message-worker.ts`, `messaging-agent.ts`, `secret-redaction.ts`,
   `session-directory.ts`, `thread-store.ts`, `thread-view.ts`.
4. **Never mutate the external repository from a Moore Automata issue branch.** Any upstream change
   requires its own issue → branch/worktree → PR in that repository.
5. **Sync gate:** before an OBP release-train promotion, run the drift audit below and record the
   drifted file list plus diff stats in the PR Discussion Summary. A drift entry is accepted only
   when its divergence is intentional and documented (for example OpenCode support or a pending
   upstream port).

## Drift audit procedure

Set `UPSTREAM` to a clean checkout of `antigravity-orchestrator-backlog-plugin` and run from this
repository:

```bash
cd packages/orchestrators-backlog
for f in src/*.ts; do
  b=$(basename "$f")
  if [ -f "$UPSTREAM/src/$b" ]; then
    cmp -s "$f" "$UPSTREAM/src/$b" || echo "DRIFT $b"
  else
    echo "EXT_MISSING $b"
  fi
done
```

Then inspect each drifted file with `diff -u src/<file> "$UPSTREAM/src/<file>"` and port only the
intended hunks. Run `bun test` in `packages/orchestrators-backlog` after every port.

## Executed audit (2026-12-21)

Upstream checkout: `antigravity-orchestrator-backlog-plugin` branch `dev-feat` at commit
`72406cd74babb15c2718df2f71e5cb1f89acd8f2`. The external checkout was read-only; nothing was
modified. Nine shared files have drifted:

| File | Monorepo sha256 (prefix) | Upstream sha256 (prefix) | Diff lines (upstream vs monorepo) | Divergence summary |
| --- | --- | --- | --- | --- |
| `src/backlog-store.ts` | `6eae34b92d9c` | `c5e8737f03d4` | `+173/-19` | Upstream adds `queued`, delivery metadata, workspace/session scoping; monorepo retains OpenCode session-id and data-dir resolution. |
| `src/oma-registry.ts` | `f764cbea311b` | `330e7703d3a8` | `+274/-258` | Upstream registry shape diverges; monorepo adds OpenCode agents root and redaction integration. |
| `src/proof-reader.ts` | `9f67b129bb05` | `e0f591f45a4e` | `+410/-58` | Upstream adds thread entry/status fields; monorepo adds OpenCode SQLite tree source and session-id support. |
| `src/recipient-resolver.ts` | `bfc19b733e54` | `7b3737ad1287` | `+48/-1` | Upstream adds multi-agent general hint and `blocked_killed` delivery; monorepo lacks both. |
| `src/review-settings-store.ts` | `3defc834692a` | `253c8a26d5e5` | `+6/-47` | Monorepo carries a neutral default review policy; upstream defaults to the `trinity-8-12` preset. |
| `src/security.ts` | `8be6214b793a` | `89142a074987` | `+2/-135` | Upstream moved redaction into `secret-redaction.ts`; monorepo keeps inline redaction used by existing tests. |
| `src/server.ts` | `884f1cc1c5af` | `a74abf2ca929` | `+1106/-335` | Upstream adds Threads/messaging tools and stores; monorepo adds OpenCode surface, standalone panel server, and Rune GUI bridge. |
| `src/stall-detector.ts` | `eef71aaa2df4` | `679a7421b5ef` | `+11/-43` | Monorepo adds SQLite-backed OpenCode node handling and review-policy-independent loop detection. |
| `src/types.ts` | `2d8127325366` | `e01e66d41ade` | `+286/-9` | Upstream adds Meta-Session Thread, messaging, delivery, and multi-agent hint types; monorepo adds OpenCode session source types. |

Other differences found by the audit (out of the nine shared-file drift count):

- Monorepo-only: `src/opencode-reader.ts`, `src/panel-server.ts`, `src/rune-gui-bridge.ts`.
- Upstream-only: `src/dispatch-ledger.ts`, `src/message-dispatch.ts`, `src/message-envelope.ts`,
  `src/message-worker.ts`, `src/messaging-agent.ts`, `src/secret-redaction.ts`,
  `src/session-directory.ts`, `src/thread-store.ts`, `src/thread-view.ts`.

Because both sides carry unilateral features and each side references files the other lacks, a
mechanical sync of the nine files would regress one tree. The contract execution therefore records
the drift as intentional/pending per-feature ports; follow-up feature work should port the
upstream Threads/messaging behavior into the monorepo in its own issue rather than overwriting the
OpenCode integration.
