# OpenCode Moore Automaton Plugin

Isolated OpenCode v2 plugin + loopback sidecar that models OpenCode sessions as Moore automata, drives the Moore Automaton reverse-driver, and publishes auto-captured screenshots with session metadata to the private no-review evidence repo configured by `MOORE_SCREENSHOT_REPO`.

## What it does

- **Plugin** (`opencode/index.ts`, id `moore-automaton`): observes `prompt`, completed `tool.execute.after`, and `experimental.idle` hooks and forwards summarized events fire-and-forget to the loopback sidecar. Fail-open, dependency-free, `MOORE_OPENCODE_DISABLED=1` opt-out.
- **Sidecar** (`opencode/main.ts`, `http://127.0.0.1:4139`): compiles one Moore automaton per session (`harness-session:opencode-tui:<sessionID>`) through `POST http://127.0.0.1:4129/api/reverse/dispatch` (reusing an existing session automaton by name when present), steps it on every event, and optionally captures/publishes a screenshot on every accepted change when explicitly opted in. Publishing defaults to `local` (commit only) and screenshots default to disabled. Per-session ordered queues keep sessions independent; publisher git operations are async (`Bun.spawn`) so `/health` stays responsive.
- **Reverse drive**: proxies the full symmetric verb set and exposes `POST /api/opencode/drive` (`freeze`, `resume`, `rewind`, `snapshot`, `replay`, gates, ...) against the session's own automaton id.
- **Trigger-first thread state + poll failsafe watchdog** (`opencode/lib/watchdog.ts`): hook/external triggers (`POST /api/thread/trigger`) update `ThreadTriggerState`; a low-frequency poll finds unhealthy/stalled state and raises `debugger` / `troubleshooter` / `prod-support` `SupportAlert`s at `GET /api/thread/state`. See `docs/v2/triggers-and-polling-failsafe.md` and `docs/v2/always-on-debugging-thread.md` (PC screenshot fallback + always-on debugging thread rules/workflows).
- **PC screenshot fallback**: when page capture fails (`moore`/`both`), the sidecar falls back to a real desktop screenshot (`powershell-copyfromscreen-fallback`); `POST /api/capture` accepts `mode: "moore" | "desktop" | "both"` on demand. Installed usage docs ship as `opencode/README.md`.

## Layout

```text
opencode/               # installable plugin directory (index.ts + sidecar + libs)
tests/                  # hermetic bun tests (plugin contract, mapping, sidecar E2E)
scripts/install-opencode.ts
scripts/install-claude.ts
verification/e2e-live.ts
docs/v1/plan.md         # recommendation: when/how/where + isolation/parallel rationale
docs/v1/photo-history.md
docs/v1/architecture.md
docs/v1/reverse-development-mapping.md
docs/v1/screenshot-schema.md
docs/v1/roadmap.md
```

## Run

```powershell
# Install plugin directory (does not edit opencode.jsonc; auto-discovered by OpenCode 2.x)
bun scripts/install-opencode.ts

# Generate/merge sandboxed Claude Code hook settings (dry-run by default; never touches ~/.claude)
bun scripts/install-claude.ts --sandbox-launch-cmd
bun scripts/install-claude.ts --settings-out ./sandbox-claude/settings.json --workspace-dir ./sandbox-claude/workspace --create-sandbox --sandbox-launch-cmd

# Start loopback sidecar (127.0.0.1:4139). Requires Moore Automaton debugger on 127.0.0.1:4129.
bun opencode/main.ts

# Hermetic tests
bun test

# Live E2E (needs debugger service + sidecar + installed plugin)
bun verification/e2e-live.ts
```

## Environment

| Variable | Default | Purpose |
| --- | --- | --- |
| `MOORE_OPENCODE_DISABLED` | unset | `1` disables all plugin hooks |
| `MOORE_SIDECAR_URL` | `http://127.0.0.1:4139` | Sidecar URL used by plugin |
| `MOORE_SIDECAR_PORT` | `4139` | Sidecar listen port |
| `MOORE_SIDECAR_AUTOSTART` | `1` | Plugin detaches sidecar if unreachable |
| `MOORE_BASE_URL` | `http://127.0.0.1:4129` | Moore Automaton debugger service |
| `MOORE_SCREENSHOT_URL` | `${MOORE_BASE_URL}/` | Page captured for screenshots |
| `MOORE_CAPTURE_MODE` | `moore` | `moore` \| `desktop` \| `both` |
| `MOORE_DATA_DIR` | `~/.local/share/opencode/moore-automaton` | State, local screenshots, repo clone |
| `MOORE_SCREENSHOT_REPO` | unset | Private no-review evidence repo |
| `MOORE_PUBLISH` | `local` | `local` commits only; `push` commits and pushes to the configured `MOORE_SCREENSHOT_REPO` |
| `MOORE_PLAYWRIGHT_MODULE` | auto | Optional Playwright `index.mjs` path |
| `MOORE_CHROME_PATH` | auto | Optional Chrome/Edge path for headless fallback |
| `MOORE_WATCHDOG_POLL_MS` | `30000` | Failsafe poll interval; `0` disables the poll timer |
| `MOORE_WATCHDOG_STALL_MS` | `60000` | Oldest pending age that raises a `debugger` alert |

## Endpoints (sidecar :4139)

`GET /health`, `GET /api/status`, `GET /api/thread/state`, `POST /api/thread/trigger`, `POST /api/thread/alert/resolve`, `POST /api/opencode/event`, `POST /api/capture`, `POST /api/moore/dispatch`, `POST /api/opencode/drive`.

## Claude Code sandbox hook bridge

`scripts/install-claude.ts` generates or non-destructively merges a sandboxed Claude Code `settings.json` wiring `SessionStart`, `UserPromptSubmit`, `PreToolUse` (`--blocking` fail-closed by default), `PostToolUse`, `SubagentStart`, `SubagentStop`, `Stop`, and `SessionEnd` to `packages/debugger/debugger-service/hooks/claude-reverse-hook.mjs`.

- **Dry-run by default:** without `--settings-out` or `--config-dir`, it prints JSON to stdout and never modifies `~/.claude` (writing into `~/.claude` additionally requires explicit `--allow-home-claude`).
- **Telemetry disabled & loopback-only:** injects `DO_NOT_TRACK=1`, `CLAUDE_CODE_ENABLE_TELEMETRY=0`, `DISABLE_TELEMETRY=1`, and `MOORE_CLAUDE_TELEMETRY=0`, validates loopback-only `--base-url`, and never embeds bearer tokens.
- **Hierarchy mapping:** maps `CLAUDE_THREAD` / `MOORE_THREAD` / `payload.thread` / sanitized `basename(cwd)` as `Thread`, `session_id` as `Depth-0 Session`, and `SubagentStart` / `parent_session_id` / `agent_id` as `:sub:<agent>` depth in `harness-session:claude-code-tui:<thread>/<session>[:sub:<agent>]`.
- **Gate behavior:** `claude-reverse-hook.mjs` parks `PreToolUse` calls via `step.pause` / `step.pauseAndWait` for manual approve/deny/mutate resolution (use `harness-debug-bridge.mjs` when automatic `/breakpoint deny|mutate` rule evaluation is desired).
- **Isolated launch command:** pass `--sandbox-launch-cmd` (and optional `--workspace-dir`, `--create-sandbox`, `--claude-bin`) to print PowerShell and POSIX commands targeting an isolated workspace and loopback `:4129`.

## Production deployment (user's PC)

Run the dev-process production sync after merge to `main`: fast-forward the local clone to `origin/main`, run `bun scripts/install-opencode.ts` from that clone, restart the sidecar from `~/.config/opencode/plugins/moore-automaton/main.ts`, then verify `/health` and that installed files byte-match `origin/main`. Never deploy an unmerged branch.

Start here: `docs/v1/plan.md`.
