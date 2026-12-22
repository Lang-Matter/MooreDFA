# Matter (`moore-automata`) — Release Pattern, Scoped Versioning, CI Gate & Rollback Strategy

> **Status:** Authoritative Release Engineering Specification (`Agentic-Resources/moore-automata`)
> **Tracking Issues:** `#87` (release architecture, unblocks `#70`, `#71`, `#86`; coordinated with `#73`), `#115` ([Brand Architecture](./branding.md): **Matter** umbrella brand, **Turing** harness, `"Moore Automaton"` marked `[Provisional / TBD]` while internal package names `@moore-automata/*` stay unchanged)
> **Workspace Isolation:** Applies strictly to `Agentic-Resources/moore-automata`. Separate `OMDEV` workspace Golden UI Freeze rules remain 100% untouched.

---

## 1. Branch Topology & Promotion Hygiene

Git refs cannot act as both a file and a directory, so `dev/*` and `dev-bug/*` cannot coexist alongside `dev` and `dev-bug`. All development follows the fixed flat-hyphenated topology:

```text
dev-bug-{title}  -> dev-bug  -> dev -> main
dev-feat-{feat}  -> dev-feat -> dev -> main
```

- **Issue PRs** target strictly `dev-bug` or `dev-feat` — never `dev` or `main` directly (preventing repeats of PRs `#58` and `#60`).
- **Promotion PRs** (`dev-bug -> dev`, `dev-feat -> dev`, `dev -> main`) link every included issue/PR and summarize full verification evidence.
- **Post-Promotion Category Sync (Mandatory):** Immediately after any promotion to `main`, sync `dev <- main`, then `dev-feat <- dev` and `dev-bug <- dev` so category branches never drift behind `main` (at `baseline-9c99ec7`, `dev-bug` had drifted **15 commits** behind `main`).

---

## 2. Versioning Policy: Scoped Release Trains (Why Pure Lockstep Fails)

### Why Pure Monorepo Lockstep SemVer Is Rejected
Forcing every plugin and panel manifest to bump on unrelated debugger patches causes three concrete failures:
1. **Codex Cache & Hook-Trust Reset (`#67`):** Codex stores plugins under `~/.codex/plugins/cache/<marketplace>/<plugin>/<version>/`. Bumping `codex-cdp-visual-debugger` on an unrelated debugger patch creates a new cache path and **invalidates Codex Desktop's manual hook-trust approval**, silently skipping `PreToolUse` hooks until the user re-trusts.
2. **Rune Desktop Churn:** Bumping `packages/desktop-panel/plugin.toml` or `packages/orchestrators-backlog/gui/plugin.toml` unnecessarily forces desktop side-panel reloads and cache churn.
3. **Sibling Repository Parity Break:** Lockstep-bumping `packages/orchestrators-backlog` breaks SemVer parity with standalone `antigravity-orchestrator-backlog-plugin`.

### Selected Policy: Scoped Release Trains + Root `release-manifest.json`
| Train | Packages / Artifacts | Versioning Rule |
|---|---|---|
| **Train A — Core Runtime (Lockstep)** | Root `package.json`, `packages/core-model`, `packages/debugger/debugger-service`, `hooks/moore-c4-mcp.mjs` | Single lockstep product SemVer (`vX.Y.Z`, e.g., `1.1.0`) tagged on `main`. |
| **Train B — Harness Plugins & Panels (Independent SemVer)** | `packages/plugin`, `packages/desktop-panel`, `packages/orchestrators-backlog` (including its own `gui/plugin.toml`!), `codex-cdp-visual-debugger`, `omc-cdp-visual-debugger`, `omc-hook-debugger`, `agy-cdp-visual-debugger` | Bump **only** when files inside that package change; intra-package manifests (`package.json`, `plugin.json`, `plugin.toml`, `install-opencode.ts`, MCP `SERVER_INFO.version`) read from that package's single `package.json` with zero hardcoded literals. |
| **Train C — External / Wire Contracts** | Rune `contract = "1.22"`, Agent Plugins `$schema = 1.0.0`, Object Manifest `1.1.0`, `evalsVersion = "0.2"`, MCP `PROTOCOL_VERSION = "2024-11-05"` | Independent external/protocol version fields; never conflated with product SemVer. |

Root **`release-manifest.json`** records `{ runtimeVersion, packages: { ... }, contracts: { ... }, commitSha }` for every release tag and is verified in CI by `bun scripts/sync-versions.mjs --check` (`#86`).

---

## 3. UI Freeze Boundary & Automated CI / PR Gates

### Exact `OMDEV` vs `moore-automata` UI Freeze Boundary
- **`OMDEV` workspace:** Remains 100% locked at its Release 1.0 baseline (`0` edits).
- **`Agentic-Resources/moore-automata`:** The dead nested `packages/debugger/.github/workflows/ci.yml` was removed (GitHub Actions ignores nested workflows; it targeted nonexistent `debugger-service/ui/*` paths). The active SHA-256 UI freeze test lives at `packages/debugger/debugger-service/tests/moore-object-manifest.test.ts:175-220`. Under the explicit 2026-12-21 user override replacing the cold-slate standalone cockpit with the **Hollow OpenCode 1–2 Panel Warm Parchment Shell**, verified PR `#90` reality is that `public/canvas-svg.js`, `public/styles.css` lines 1–691, and `public/app.js` (`renderMooreTables()`) stay 100% byte-identical (keeping `moore-object-manifest.test.ts` SHA-256 green) while `public/hollow-shell.css`, `public/hollow-canvas.js`, and `public/hollow-shell.js` are added and served at `/assets/*` via `server.ts`.

### Mandatory CI & PR Gate Checks (Repo-Root `.github/workflows/ci.yml` — `#73` + `#86`)
1. **Workflow Hardening:** Full 40-hex commit SHA pinning for all actions (zero mutable `@v4` tags), `permissions: { contents: read }`, `persist-credentials: false`, explicit `timeout-minutes`, `concurrency` cancellation, and zero `${{ github.event.* }}` interpolation inside `run:` blocks.
2. **Hygiene & Version Sync (`#86`):** `scripts/hygiene-scan.mjs` fails closed on secrets, hardcoded Windows/POSIX user-home paths, personal workflow directories, and hardcoded personal repository identifiers; `scripts/sync-versions.mjs --check` verifies intra-package manifest parity.
3. **Cross-Platform Test Matrix (`ubuntu-latest` + `windows-latest`):** All package test suites pass with zero dirty worktree debris (fixing POSIX `rm -f` in `packages/core-model/package.json:14`).
4. **Structural & Visual UI Gate (`scripts/ci/golden-ui-guard.mjs` + `tests/e2e/combinatorial-e2e.mjs` — `#73`):**
   - Hollow OpenCode 1–2 panel shell at `/` with the locked contract `data-shell="hollow"`, `?panels=1|2`, and `?legacy=1` (`1 <= panelCount <= 2`, Zero Left Sidebar, top horizontal `Threads`=`linked_projects`, vertical Depth-0 `Sessions`=Orchestrators, Autism puzzle-piece Plugins icon, `⚑` + non-tofu pause glyph). Issue `#97` keeps one canonical shell contract (no `public/shell.html`, no `GET /api/panel-config`, no legacy `hollow-opencode` shell alias), hosts `POST /api/gobp/tool` in-process on `:4129` via `createGobpServer().callTool()` behind loopback + Bearer auth, makes `c4.navigate` read-only (no `causalCutSeq` bump / SSE storm) while `hollow-shell.js` uses one `?mode=full` navigate request per drill step and syncs `?c4=<nodeId>`, and shrinks `packages/desktop-panel` to one Hollow Shell embed plus a `/?embed=canvas-stage` quick link with no 15s discovery polling.
   - Warm archival parchment (`#F5F2EB` light / `#161513` warm dark) across `/`, `packages/orchestrators-backlog/ui`, `packages/desktop-panel`, and `/livestream`; zero cold-slate `#0b0e14`/`#f8fafc`/`#38bdf8` default leaks; WCAG 2.2 AA contrast (`>= 4.5:1`); zero `console.error` / `pageerror`.
   - **0 pairwise SVG bounding-box collisions** across `.svg-node-circle`, `.svg-node-sub`, `.svg-edge-pill`, `.svg-step-badge`, `.svg-bp-chip` on 4/5/6/7/8-state presets (zero `...` pill truncation).
   - **Interactive C4 Click-Down & Back-Up E2E:** Verifies **4 C4 abstractions** (Context, Container, Component, Code) mapped across the **7 operational zoom layers** (`Context > Harness > Thread (linked_projects) > Depth-0 Session (Orchestrator) > Subagent (1..N) > Automaton > State`): `↑ Layer Up` / `↓ Layer Down` buttons, clickable Breadcrumb, node click-down, subtle lightweight dashed graphite C4 boundary outline, and `/api/c4/*?mode=full` while keeping the default 5-level `c4-levels.test.ts` 100% green.

---

## 4. Installer Hardening, Pre-Release Soak & Deterministic Rollback

### 4.1 Hardening `scripts/deploy-windows.ps1` & `scripts/publish-wiki.ps1` (`#86`)
Promote the proven atomic sibling staging + `jsonc-patch.ts` + rollback architecture in `packages/orchestrators-backlog/scripts/install-opencode.ts` into a shared installer core consumed by `#70` (Letter O) and `#71` (Letter P):
- **SQLite Safe Backup on EVERY Deploy:** Replace `Copy-Item debugger.sqlite* -Force` with SQLite Online Backup (`VACUUM INTO '<backup>/debugger.sqlite'`) + `PRAGMA integrity_check;` before every deploy/migration; **never copy `-shm`**.
- **Atomic Sibling Staging:** Stage outside watched `plugins/` dirs, swap atomically with Windows `EBUSY`/`EPERM` retry, and auto-rollback on error.
- **Zero-Flash Supervision & `(PID, StartTimeUtc)` Verification:** Replace deprecated ASCII `.vbs` + `wscript.exe //B` -> `cmd.exe /c` with `Start-Process -WindowStyle Hidden -PassThru` (or `CREATE_NO_WINDOW`) persisting `{ pid, startTimeUtc, commandLine, port }` in `pid.json`. Verify `(pid, startTimeUtc)` before stopping and cleanly terminate child process trees (`taskkill /T` fallback) so Playwright/CDP children cannot hold file locks.
- **Fail-Closed Health & Completeness:** Require HTTP `200` (not `< 500`) on `/api/health`, exit non-zero + auto-rollback on failed probes, wire `$InstalledOrchestratorsDir` after `bun run build`, and add `-DryRun`/`-Rollback`/`-Uninstall`/`-Doctor`.
- **`publish-wiki.ps1`:** Add `-DryRun`, `git clone --depth 1`, stale wiki page pruning, and internal link verification.

### 4.2 Pre-Release Soak Protocol
Before promoting `dev -> main` and tagging `vX.Y.Z`:
1. **Isolated Sandbox Homes (SHA-256 Guarded):** Point `CLAUDE_CONFIG_DIR`, `CODEX_HOME`, `HOME`/`USERPROFILE`, `XDG_*`, and `GOBP_RUNE_DATA_DIR` to temp dirs; assert zero byte changes to real user configs before and after soak.
2. **Loopback Concurrency & Stress:** Run multi-process concurrent writes against `orchestrators-backlog` (`0` lost updates, `0` `SQLITE_BUSY` false errors, clean HTTP `413` on >2 MiB) and 50+ reverse-drive/fork/image/stealth-proof requests against `:4129`/`:4139` (`{"continue":true}` purity, `< 25ms` `/api/health` during async discovery).
3. **Multi-Harness Plugin Validation:** `claude plugin validate --strict`, `agy plugin validate`, Codex mock SSE hook check, stdio MCP `initialize` + `tools/list < 5s`, Windows zero-flash check.
4. **Release Bundle Packaging:** Conventional Commits -> grouped `CHANGELOG.md` -> draft GitHub Release with `moore-automata-vX.Y.Z-windows.zip`, `moore-automata-vX.Y.Z-unix.tar.gz`, per-plugin archives, `SHA256SUMS.txt`, and `release-manifest.json` -> soak -> publish + `scripts/publish-wiki.ps1`.

### 4.3 Deterministic Rollback Runbook
| Layer | Exact Procedure | Verification Gate |
|---|---|---|
| **Git / Release** | `git revert -m 1 <merge-sha>` via PR (never force-push `main`); annotate superseded tag and cut patch rollback release. | CI green + `git rev-parse` matches known-good tag. |
| **Live Deploy** | Run `install.ps1 -Rollback` / `install.sh --rollback`: stop `(PID, StartTime)`-verified process trees, atomically swap previous staged dir, restore `VACUUM INTO` pre-deploy `debugger.sqlite` (removing stale `-wal`/`-shm`), restart `:4129`/`:4139`. | `GET /api/health` HTTP `200` + live file SHA-256 matches prior `release-manifest.json`. |
| **Harness Configs** | Restore timestamped `.bak` copies (`~/.claude/settings.json`, `~/.codex/{config.toml,hooks.json}`, `~/.agents/hooks.json`, `~/.config/opencode/opencode.jsonc`). | Byte-exact pre-install SHA-256 match. |
| **Plugin Caches** | OpenCode/Rune: atomic swap back + clean `.old-*`. Codex: purge `~/.codex/plugins/cache/<mp>/<plugin>/<bad-ver>/` and re-pin prior version. | `-Doctor` reports prior healthy version + MCP `tools/list` green. |

---

## 5. Multi-OS Packaging Roadmap (Converging With Letters O `#70` & P `#71`)

- **Wave 1 (Letter P `#71` -> Letter O `#70`):** Thin `install.ps1` (Windows) and `install.sh` (macOS/Linux) + cross-OS `gobp-launcher.sh` wrapping the single Letter P Bun provisioning CLI; TUI-only harnesses package into the OpenCode sidecar/debugger runtime (`:4139` + `:4129`) via `harness-debug-bridge.mjs` + `moore-c4-mcp.mjs`.
- **Wave 2 (Package Managers):** WinGet (`AgenticResources.MooreAutomata`), Scoop bucket, and Homebrew tap (`brew install agentic-resources/tap/moore-automata`) backed by `SHA256SUMS.txt` release archives.
- **Wave 3 (Signed Native):** Optional Authenticode-signed `install.ps1`/MSIX and notarized macOS pkg.
