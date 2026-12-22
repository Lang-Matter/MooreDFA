# Troubleshooting

## First checks

```bash
curl -s http://127.0.0.1:4129/api/health
curl -s http://127.0.0.1:4139/health
```

- Debugger logs: `~/.local/share/opencode/moore-automaton/moore-debugger.out.log` and `moore-debugger.err.log`
  (or `DEBUGGER_DB_PATH`/service console when started manually).
- Sidecar logs: `~/.local/share/opencode/moore-automaton/sidecar.out.log` and `sidecar.err.log`.

Restart/deploy from the merged checkout (`<repo-root>`):

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\deploy-windows.ps1
```

That installs the OpenCode plugin, refreshes the Rune panel, restarts the debugger (`:4129`) and sidecar
(`:4139`), and probes discovery.

Start manually:

```bash
cd packages/debugger/debugger-service && bun run server.ts     # debugger :4129
bun packages/plugin/opencode/main.ts                            # sidecar :4139
```

## Common issues

| Symptom | Cause / fix |
|---|---|
| `GET /api/health` fails / panel says **Offline** | Debugger not running. Run the deploy script or `cd packages/debugger/debugger-service && bun run server.ts`. Check `.err.log`. |
| Sidecar `:4139` offline | Run `scripts\deploy-windows.ps1` or `bun packages/plugin/opencode/main.ts`. Plugin auto-starts the sidecar unless `MOORE_SIDECAR_AUTOSTART` is disabled. |
| `403 Forbidden cross-origin POST` | A browser request sent a non-loopback `Origin`. Use `http://127.0.0.1:<port>`/`http://localhost:<port>` as origin, or call from curl/CLI (no Origin header). |
| `400` from `compile-definition` with `errors[]` | A value is outside `/api/moore/options` (free-form name/id/kind/output/event/guard/action/tool). Pick enumerated values or add the value to the stored automaton/catalog first. |
| `400` `FROZEN — resume before stepping` | Automaton is frozen. Call freeze with `frozen:false` / `resume` or the **Resume** button. |
| `No outgoing transition from state …` | The state has no matching event/outgoing edge; check the Transition Table/Outgoing Events. |
| `snapshotId required` / `No paused breakId found` | You acted before creating a snapshot/pause, or omitted ids. Read ids from `GET /api/automaton/branches` / `GET /api/step/queue?paused=1`. |
| `invalid regex` on breakpoint add | `toolPattern` is a JavaScript regex (`^Bash$`, `^Edit$`, `^mcp__`). |
| Blocking Claude hook hangs then blocks | Blocking mode waits up to `--timeout` (default 25 s) and fails closed. Resolve quickly via `/api/step/queue?paused=1` + `/api/step/resume`, or raise `--timeout`, or use non-blocking mode for observation. |
| Blocking gate returns immediately / warns stealth | Stealth mode is enabled (`GET /api/stealth`). Break is parked in the background; resolve it in the queue; disable with `POST /api/stealth {"enabled":false}` for real blocking. `--stealth`/`MOORE_STEALTH=1` forces fail-open bare output. |
| `/breakpoint` rule not triggering | Check `GET /api/breakpoints` for the rule and `source:"slash"`; tool names are anchored regexes (`^Bash$`) and require a tool event or gate. Use `/breakpoint list`, re-add with `/breakpoint Bash pause`, or clear with `/breakpoint clear`. |
| `breakpoint.redefine` returns 400 | It requires a currently paused break (`breakId`, or `automatonId`/`sessionId` with a paused break), an enumerated `definition` or valid `scxml`, and an `entryState` that exists in the new machine. Resolve/open a new pause first; free-form names/ids/kinds are rejected by design. |
| Fork operation returns 400 | Pass a valid fork ref (`forkId`, `automatonId`, or `branchName`), or select an active fork first; `action` must be `step|freeze|snapshot|resume|rewind`. Stepping a frozen fork returns `FROZEN — resume before stepping`; call `resume` or `POST /api/forks/operate {action:"resume"}`. |
| State image import returns 400 digest mismatch | The image payload was edited or corrupt. Export a fresh payload with `/api/images/export`; import requires the declared digest to match the canonical config/state/frames layers. |
| C4 navigate returns 400 | `nodeId` must exist in `/api/c4/tree` and `direction` must be `up` or `down`; at the top/bottom the API returns `moved:false` rather than an error. |
| Simple-mode proof fails | The proof requires simple mode and stealth enabled. Enable simple mode (`POST /api/simple-mode {"enabled":true}`; stealth defaults on) and re-run `/api/simple-mode/proof`; if stealth was turned off manually, re-enable it. |
| Hook never fires in Claude Code | Verify the hook is present in `.claude/settings.json` (or user settings), the matcher matches the tool, and the command path to `claude-reverse-hook.mjs` is correct. Use an absolute path if the harness runs in another directory. |
| Non-blocking hook output has no effect | Non-blocking mode only parks breaks; it returns `{"continue":true}`. Use `--blocking` to actually gate/deny/mutate the call. |
| Sidecar `POST /api/capture` returns 403 | `MOORE_SCREENSHOTS_DISABLED=1` is set (hard kill switch). Unset it and restart the sidecar. Desktop mode also requires `MOORE_DESKTOP_FALLBACK=1`. |
| Evidence screenshots fail to publish | `MOORE_SCREENSHOT_REPO` is unset by default, so there is no publish target; point it at a writable clone, or use `MOORE_PUBLISH=local` to commit locally only (`#84` flips the default). Check `GET :4139/api/status` queue metrics/errors. |
| Panel tabs missing / stale after deploying | OpenCode Desktop (Rune) hashes plugin files; fully restart the app and accept the one-time trust prompt. The panel lives under the **Moore Automata** side panel. |
| UI "jumps" to another automaton while working in parallel | Active automaton = most recently updated. Use explicit `automatonId`/`sessionID`; see [Multitasking and Parallel Tasks](Multitasking-and-Parallel-Tasks). |
| Step queue controls not in the UI | Queue actions are API/CLI-only today (`/api/step/queue`, `/api/step/resume`). Planned for the Hooks & BP panel. |
| Wiki page missing on GitHub | GitHub wikis are unavailable for private repos on the free org plan. Use `wiki/` pages in the repo and `scripts/publish-wiki.ps1` once the wiki is enabled (see `wiki/README.md`). |
| `bun test` shows 2 failures in the debugger suite | Pre-existing baseline failures unrelated to this build: live Multi-Harness Prober (`oma` PATH) and the wire-contract `probe/dev-loop` test. The state-definition, reverse-driver, golden-manifest and tracks suites pass. |

## How to reset / inspect data safely

- Store: `packages/debugger/debugger-service/data/debugger.sqlite` (+ `-wal`/`-shm`). Back it up (stop the
  debugger first for a consistent copy) before deleting or replacing it; deleting it recreates the default OMC
  Ralph automaton on next start.
- Sidecar state/data: `~/.local/share/opencode/moore-automaton/` (screenshots, session models, logs, queues).
- Snapshot/fork/replay and stream spans are persisted in SQLite, so a restart preserves the current automata,
  snapshots, breakpoint rules, spans and step queue.
- Worktree/branch cleanup is a dev-process concern, not a runtime one.

## Verification commands

```bash
# Core model catalog + SCXML/structured definition tests
cd packages/core-model && bun test tests
cd packages/debugger/debugger-service && bun test tests/state-definition.test.ts

# Golden UI freeze + HTTP contract
cd packages/debugger/debugger-service && bun test tests/moore-object-manifest.test.ts

# Reverse driver / time machine / step queue / port adapters
cd packages/debugger/debugger-service && bun test tests/reverse-driver.test.ts tests/tracks-234.test.ts tests/port-adapters.test.ts

# Desktop panel render + builder + capability mock verification
cd packages/desktop-panel && node verify.mjs
```
