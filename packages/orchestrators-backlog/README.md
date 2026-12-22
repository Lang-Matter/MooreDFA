# Orchestrators & Backlog

A fully offline MCP server + browser panel for working with orchestrators and subagents: inspect the live hierarchy, keep a durable prompt and note backlog, tune review and spawn policies, and detect and recover stalled agents.

Plugin ID: `orchestrator-backlog` · MCP server key: `gobp` (Antigravity legacy server name: `orchestrator-backlog_gobp`)

First-class **OpenCode v2** support (SQLite session adapter, native plugin, installer, standalone loopback panel) with **Antigravity compatibility preserved**. The same offline server, stores, tools, and UI bundle serve both hosts.

## OpenCode v2 architecture

OpenCode v2.6.4's **Web GUI** cannot render SEP-1865 MCP Apps and cannot load third-party GUI panels. **OpenCode Desktop (Rune)** can do both, with two different lifetimes: it renders MCP Apps only as **transient inline cards under the completed tool call in the session timeline** (no persistent sidebar, tab, or command entry; the card can optionally be moved to a transient side-panel tab from its own control), and it loads Psychoscript GUI plugins, so this repo also ships a native GUI plugin under `gui/` for the persistent side panel (see [OpenCode Desktop (Rune) GUI panel](#opencode-desktop-rune-gui-panel)). The standalone loopback browser panel is retained for external browsers and Antigravity compatibility. The plugin therefore adapts to OpenCode in five pieces:

1. **MCP stdio server** — `dist/server.mjs` (bundled, no runtime `node_modules`) exposes all 20 tools over stdio. Launched by OpenCode from the canonical `mcp.servers.gobp` config entry.
2. **OpenCode SQLite adapter** — `src/opencode-reader.ts` reads OpenCode's own SQLite DB (`session_v2`, `session_message`, `session_part`) through `bun:sqlite` and maps `ses_...` session hierarchies, subagent spawn parts, tool parts, status, and redacted proofs into the same tree/proof model used for Antigravity transcripts.
3. **Standalone loopback panel** — because the Web GUI cannot host MCP Apps, the server also starts a small loopback HTTP panel (`src/panel-server.ts`, default `127.0.0.1:41735`, env `GOBP_PANEL_HOST` / `GOBP_PANEL_PORT`, CLI `--panel_host` / `--panel_port`). It serves `dist/panel.html` at `/` and bridges `POST /api/tool` to the exact same tool handlers as stdio. Tool results include a ready-to-open `panelUrl` (with `?token=`), and the token-protected `GET /api/panel-url` returns it too. Discovery is written atomically to `<dataDir>/panel.json`; the first healthy panel on a port wins and later processes reuse it (singleton/first-wins, port fallback for non-panel listeners).
4. **Native MCP Apps compatibility (Desktop inline, Antigravity)** — the embedded SEP-1865 resource (`ui://orchestrator-backlog/app.html`, `text/html;profile=mcp-app`) and Antigravity entrypoint metadata are still advertised, so Antigravity and OpenCode Desktop keep rendering the MCP App. In OpenCode Desktop the app is reachable only as a **transient inline card attached under the completed `gobp_open_orchestrator_panel` tool call in the session timeline** (it must be scrolled into view, needs `experimental.mcp_apps=true` for the session directory, and is not a persistent sidebar or command entry); the Web GUI does not render MCP Apps at all.
5. **OpenCode Desktop (Rune) GUI plugin** — `gui/plugin.toml` + CommonJS `gui/init.js` register the persistent native side panel ("Orchestrators & Backlog") inside OpenCode Desktop with Agents, Backlog, Review Policy, and Stalled views built from `ui.*` nodes. It reads the loopback panel discovery from `gui-bridge.json` in its plugin data dir and calls `POST /api/tool` with the panel token; no browser or embedded web view is involved.

OpenCode tool visibility: with `experimental.mcp_apps=true`, OpenCode hides MCP tools unless `_meta.ui.visibility` includes `"model"`. On the OpenCode surface (`--surface=opencode`, or automatically whenever an OpenCode source is selected) **all 20 tools are exposed as `["model", "app"]`**. On the default Antigravity surface the 15 app-only tools stay `["app"]` for backwards-compatible behavior.

## What it does

- **Agents** — see root orchestrators and sub-orchestrators with their subagents nested underneath, live status, agent type, and a proof inspector that links back to the exact transcript invocation or kill record.
- **Backlog** — keep durable draft, held, and sent prompts and notes in `${PLUGIN_DATA}/backlog.json`; route each item to an existing agent (`[recipient]` / `{recipient}`) or spawn a new sub-orchestrator (nested in this session or in a new conversation), and back up or restore everything as JSON.
- **Review Policy** — define reusable review, QA pipeline, Ralph loop, gate, and spawn-policy objects with inheritance from Default → Session → Orchestrator → Subagent. Three presets ship built in: `fast-3-pass`, `trinity-8-12`, and `frontier-11-15`. The built-in default policy imposes no Ralph loop, no reviewers, no minimum iterations, and no fail-closed gates. The named presets are explicitly opt-in scope overrides only and are never applied implicitly.
- **Stalled Agents** — run a read-only 12-mode stall audit that distinguishes auto-recoverable stalls from human-gate blocks (login/MFA/CAPTCHA/billing/quota/questions), then build a recovery directive for a Stall Recovery Orchestrator paired with a `debug-investigator` subagent. Human gates are never auto-bypassed.

Everything runs locally: no network calls, no telemetry, and strict CSP (`default-src 'none'`).

## OpenCode v2 quick install

```bash
bun install          # once, in the repo
bun run build        # produces dist/server.mjs, dist/app.html, dist/panel.html
bun scripts/install-opencode.ts            # or: bun run install:opencode
```

The installer is idempotent and preserves unrelated config keys, comments, and skills. It:

- stages the runtime plugin into `<configDir>/plugins/orchestrator-backlog/` (`index.ts`, `dist/`, `skills/`, `commands/`, `bin/`, `assets/`, `rules/`, manifests);
- installs the native OpenCode Desktop (Rune) GUI plugin from `gui/` into `<runeDataDir>/plugins/orchestrator-backlog/` (auto-detected `rune-opencode*` channel data dir on Windows/macOS/Linux, or `--rune-data-dir` / `GOBP_RUNE_DATA_DIR`) and seeds `<runeDataDir>/plugin-data/orchestrator-backlog/gui-bridge.json` from an existing `panel.json`. On Windows, staging and backup directories are created beside `plugins/` (under `<configDir>` / `<runeDataDir>`, same volume) and never inside the watched `plugins/` directories, so OpenCode's plugin watcher cannot pick up and lock a half-written install;
- installs namespaced skills into `<configDir>/skills/gobp-*/SKILL.md` and slash commands into `<configDir>/commands/gobp-*.md`;
- patches `opencode.jsonc` (or `opencode.json` if only that exists, creating `opencode.jsonc` when neither exists) with `mcp.servers.gobp` and `experimental.mcp_apps=true`. A one-time backup (`opencode.jsonc.gobp-backup-<ts>.bak`) is created before the first change.

Installer flags:

| Flag | Meaning |
| --- | --- |
| `--config-dir <path>` | OpenCode config dir (default: `$XDG_CONFIG_HOME/opencode` or `~/.config/opencode`) |
| `--data-dir <path>` | Plugin data dir (default: `$XDG_DATA_HOME/opencode/orchestrator-backlog` or `~/.local/share/opencode/orchestrator-backlog`) |
| `--opencode-db <path>` | OpenCode SQLite DB (default: `$XDG_DATA_HOME/opencode/opencode.db` or `~/.local/share/opencode/opencode.db`) |
| `--bun <path>` | Bun executable used in the MCP command (default: auto-resolved, including Windows `.exe` and WinGet installs) |
| `--panel-port <port>` | Sets `GOBP_PANEL_PORT` for the standalone panel (default runtime port: `41735`; `0` picks an ephemeral port) |
| `--rune-data-dir <path>` | OpenCode Desktop (Rune) data dir for the native GUI plugin (default: `GOBP_RUNE_DATA_DIR`, else auto-detected `rune-opencode*` channel; skipped when absent) |
| `--source-dir <path>` | Bundle source directory (default: this repo) |
| `--dry-run`, `-n` | Show what would change without writing anything |
| `--uninstall` | Remove only this plugin's managed plugin dir, skills, commands, and config entry |
| `--help` | Show help |

Restart OpenCode after installing so it reloads plugins/MCP servers.

### Manual canonical OpenCode config

If you prefer to wire it by hand, place the runtime bundle at `<configDir>/plugins/orchestrator-backlog/` (including `index.ts` and `dist/server.mjs`), then add this to `opencode.jsonc` / `opencode.json`:

```jsonc
{
  // Plugin is auto-discovered from <configDir>/plugins/orchestrator-backlog/index.ts.
  // No `plugins` config entry is required; existing `plugin`/`plugins` keys are preserved as-is.
  "mcp": {
    "servers": {
      "gobp": {
        "type": "local",
        "command": [
          "bun",
          "%USERPROFILE%/.config/opencode/plugins/orchestrator-backlog/dist/server.mjs",
          "--data_dir=%USERPROFILE%/.local/share/opencode/orchestrator-backlog",
          "--opencode_db=%USERPROFILE%/.local/share/opencode/opencode.db",
          "--surface=opencode"
        ],
        "environment": {
          "DO_NOT_TRACK": "1",
          "GOBP_PANEL_PORT": "41735"
        },
        "disabled": false,
        "codemode": false,
        "protocol": "legacy"
      }
    }
  },
  "experimental": {
    "mcp_apps": true
  }
}
```

- `experimental.mcp_apps=true` lets OpenCode surface MCP Apps for Desktop-capable hosts; it is also what makes the `_meta.ui.visibility` model-gating active, which the OpenCode surface handles by marking all 20 tools `["model", "app"]`.
- `protocol: "legacy"` and `codemode: false` keep this a plain local stdio MCP server.
- On Windows, point `command[0]` at the real `bun.exe` path (the plugin's `setup()` and installer resolve it automatically); paths with spaces are fine because `command` is an argument array.
- The bundled plugin entry (`index.ts`) exposes `{ id, setup(ctx), server() }`: `setup` registers `gobp` via `ctx.mcp.transform` only when absent and adds the `gobp-*` skills via `ctx.skill.transform`; a throwing host shape never breaks plugin load. `server()` is a no-op shim for legacy V1 object-loaders.

### OpenCode runtime flags and environment

| Flag / env | Meaning |
| --- | --- |
| `--data_dir=<path>` / `--data_dir <path>` | Data dir for `backlog.json`, `review-settings.json`, and `panel.json` |
| `--opencode_db=<path>` / `GOBP_OPENCODE_DB` | OpenCode SQLite DB path |
| `--source=antigravity\|opencode\|auto` | Session source override (default `auto`: OpenCode when `--opencode_db`/`GOBP_OPENCODE_DB` is set, else Antigravity) |
| `--surface=antigravity\|opencode` / `GOBP_SURFACE` | Tool exposure surface; `opencode` marks all 20 tools `["model", "app"]` and starts the panel by default |
| `--panel_host=<host>` / `GOBP_PANEL_HOST` | Standalone panel bind host (default `127.0.0.1`; loopback only in practice) |
| `--panel_port=<port>` / `GOBP_PANEL_PORT` | Standalone panel port (default `41735`, `0` = ephemeral) |
| `GOBP_PANEL=0\|false\|off`, `GOBP_PANEL_DISABLED=1` | Disable the standalone panel |
| `GOBP_PANEL=1\|true\|on` | Force the standalone panel on for the Antigravity surface |
| `--brain_dir=<path>` | Antigravity `brain/` override |
| `DO_NOT_TRACK=1` | Enforced at startup; no telemetry is ever emitted |

Panel endpoints:

- `GET /api/health` — unauthenticated liveness: `{ ok, service: "orchestrator-backlog-panel", pid, startedAt }`.
- `GET /api/panel-url` — token-protected; returns `{ url, bootstrapUrl }`.
- `POST /api/tool` — token-protected; JSON `{ name, args }` → the same result shape as the MCP tool call (`content`, `structuredContent`, `isError`). `Content-Type: application/json` required; body capped at 2 MiB.
- `GET /`, `/index.html`, `/panel.html` — standalone panel HTML with strict CSP; `GET /favicon.ico` → 204.

`POST /api/tool` accepts tokens only via `Authorization: Bearer <token>` or `X-GOBP-Token: <token>`; `?token=<token>` is accepted only on the `GET /api/panel-url` bootstrap route (the `panelUrl` bootstrap link uses the query form once on load). Tokens are compared in constant time. A missing `Host` header is rejected, as are foreign `Origin` values and `Origin: null` on `/api/tool`.

### OpenCode Desktop (Rune) GUI panel

The persistent native panel is a Psychoscript GUI plugin for OpenCode Desktop (Rune) contract 1.22: `gui/plugin.toml` (id `orchestrator-backlog`, capability `network`, entry `init.js`) plus CommonJS `gui/init.js`, `gui/bridge.js`, and `gui/format.js`. It renders inside a session side panel tab with `ui.*` nodes; it is not a browser tab, an iframe, or an MCP App. Unlike the transient MCP App inline card, it has a launcher entry and a slash command, and it stays available in the side panel.

- **Install location**: `<rune data>/plugins/orchestrator-backlog/` containing `plugin.toml` and `*.js` — on Windows `%APPDATA%\rune-opencode.stable\plugins\orchestrator-backlog\` (other channels: `rune-opencode`, `rune-opencode.beta`, `rune-opencode.debug`; the installer also discovers any other `rune-opencode*` data dir); on macOS `~/Library/Application Support/rune-opencode.stable/plugins/orchestrator-backlog/`; on Linux `$XDG_DATA_HOME/rune-opencode.stable/plugins/orchestrator-backlog/` (`~/.local/share/...` when `XDG_DATA_HOME` is unset). `bun scripts/install-opencode.ts` copies `gui/` there and seeds the bridge file; you can also copy the folder by hand. Override the Rune data dir with the installer flag `--rune-data-dir <path>` or the environment variable `GOBP_RUNE_DATA_DIR` (checked first); when neither is set, the first existing `rune-opencode*` channel dir is used and install is skipped if OpenCode Desktop is absent. The plugin folder is self-contained, and install/uninstall stage and trash directories outside the watched `plugins/` directory (`<rune data>/.gobp-gui-stage-*` / `.gobp-gui-old-*`) so Windows file locks and the plugin watcher cannot break the swap.
- **First-run trust prompt**: on first launch (and after any file change; or use Settings › Extensions › Plugins › Reload after installing) OpenCode Desktop asks **Enable plugin "Orchestrators & Backlog"?** and lists the plugin source and its single requested capability **`network`** (needed for `Http.FetchAsync`). Choose **Enable**. The decision is remembered per plugin file SHA-256 in the desktop's `opencode.sqlite` `plugin_trust` table, so editing or reinstalling the plugin asks again. The plugin only calls the loopback panel server (`http://127.0.0.1:41735` or the URL in `gui-bridge.json`), and data files are confined to its `plugin-data/orchestrator-backlog/` directory (`App.ReadDataFileAsync`). Hot reload happens only with Settings › Extensions › Plugins › Reload (or the dev `--plugin-hot` flag).
- **Open it**:
  - Session side-panel launcher (**+** menu) and the **New tab** view → **Orchestrators & Backlog** (the panel is registered with `launcher: true`).
  - Composer slash command **`/backlog`** (`Orchestrators & Backlog: Toggle panel`; requires an open session and toggles the panel).
  - Command palette → **Orchestrators & Backlog: Toggle panel** (`View` group, session section).
- **Four views**:
  - **Agents** — metric tiles (Active, Idle history, Killed, Total nodes, Max depth, Backlog, Stalled) and the orchestrator/subagent tree split into two clearly labelled sections so totals never look like the number of running agents: **Active** (`running now`, with an empty state when nothing is running) and **Idle history** (`finished or older subagents — not running now`). Nested rows show explicit **depth** cues: a gutter connector glyph (`●` for the root, `└─` preceded by indentation spaces for nested levels, capped at depth 16) in a gutter whose width grows with depth (up to 140 px, so L4+ connectors are not clipped), a `10` px `L0`/`L<n>` marker and `Root`/`Depth L<n>` badge, plus `depth n · parent <label>` metadata (depth is rendered from these row/meta/detail cues — `depth n`, the `Root`/`Depth L<n>` badge, the `L0`/`L<n>` marker, and `parent <label>` — rather than a separate payload field). Interactive rows (Agents, Backlog, Review Policy scopes) are keyboard-focusable (`focusable: true`), pass `selected` to the host primitive, keep `role: "button"`, and carry labels with title, status, depth context, and selected state. Row labels use unambiguous **short IDs** (`head…tail·hash`, e.g. `ses_d69fd8b2…5f2·a3`, built from the full ID with a deterministic FNV-1a hash, and deterministic `-2`/`-3` suffixes when short forms still collide), so same-batch `ses_...` sessions never collapse to a shared prefix. Selecting a row opens **Selected node** detail with the full **conversation ID** (monospace, selectable), role, kind/type, status and live status/source, model, created/last-seen timestamps, proof and warning flags, stall headline/codes, review summary, excerpt preview, and transcript URI.
  - **Backlog** — item count and tag badges, one row per item with kind/status badges, dispatch mode and recipient, and a selected-item detail card (ID, kind, status, tags, order, dispatch, created/updated, full body).
  - **Review Policy** — a **Defaults** card (neutral defaults with no Ralph loop or reviewer requirements; opt-in presets, QA pipeline, gates, spawn policy) loaded from `app_get_review_settings`, plus every effective scope row (scope type, preset, rounds, children, depth, handoff, sources, `own override` vs `inherited`) with a selected-scope detail card (Ralph loop, QA pipeline, gates, spawn policy, sources, own overrides, custom properties, notes). If review data fails while panel data succeeds, the view still renders the panel data and shows a "Review policy unavailable" message.
  - **Stalled** — tiles for Stalled, Auto-recoverable, Human gate, and Waiting on children from the same 12-mode audit payload as the standalone panel, a "No stalled agents detected" state when `stalledCount` is 0, and per-node findings with severity badge, headline, and mode codes. For `opencode-db` nodes only metadata-based modes run (tail-level modes are skipped until SQLite tail synthesis; see [Known limitations](#known-limitations)), and a healthy OpenCode session reports `stalledCount` 0. A still-running DB-backed child with a single message is not treated as empty until it is idle or silent ≥ `silentSubagentMs` (300 s).
- **Read-only base scope**: the Rune panel views Agents, Backlog, Review Policy, and Stalled data and refreshes from the `gobp` tools only; it never mutates backlog items, review policies, composer state, or recovery plans. Use the MCP tools, `/gobp-*` commands, or the standalone panel for edits, sends, and dispatch.
- **Refresh, freshness, and session changes**: opening the panel (`onFocus`), window focus returning, window visibility returning, switching the routed session (`Sessions.RoutedChanged`), or pressing **Refresh** re-fetches `open_orchestrator_panel` (`{ sessionId, defaultTab: "orchestrators" }`) and `app_get_review_settings` for the current session. A bounded cooperative 15-second auto-refresh (`task.delay`) runs only while the panel is focused, visible, and not already loading; auto-refresh ticks fetch only `open_orchestrator_panel` and refresh review settings lazily (when the **Review Policy** tab is active or review data has not loaded yet), while tab activation, manual Refresh, and session changes fetch both. The header status line (`role="status"` on the status/`Refreshing…` text) shows `Updated HH:MM:SS · auto-refresh 15s`, or `Refreshing…`, `Idle`, `Offline`, or `Error`. Responses from an older request are discarded, so stale data never overwrites a newer session or refresh; a failed panel refresh keeps the last loaded data and adds an error card (`role="alert"`) with **Retry**.
- **Offline, errors, and 401 retry**: if `gui-bridge.json` is missing or invalid (non-loopback/non-`http` URL, credentials, wrong host/port, or cross-origin `bootstrapUrl`; or the HTTP call fails), the panel shows a "Panel bridge unavailable" card with the plugin data dir path: start the orchestrator-backlog panel service, confirm `gui-bridge.json` is present there, and restart OpenCode (or rerun `bun scripts/install-opencode.ts` while the panel is running). A `401` makes the bridge re-read `gui-bridge.json` exactly once and retry once (the panel service rotates its token on restart); tool errors render as an error card (`role="alert"`) with the tool message and a **Retry** button. **Open web panel** (header button, enabled once the bridge is loaded) opens the standalone loopback panel's one-time `bootstrapUrl` in the system browser via `System.OpenExternal`; the bootstrap URL must be same-origin `http://` loopback (otherwise the synthesized `<url>/?token=<token>` is used).
- **Bridge file (`gui-bridge.json`)**: the panel server writes `<rune data>/plugin-data/orchestrator-backlog/gui-bridge.json` atomically (mode `0600` where supported, temp-file + rename with up to 3 rename attempts and 50 ms backoff on transient sharing violations; on final failure the temp file is removed and the previous target is left untouched, so readers never see partial JSON) whenever it starts a fresh panel or reuses a healthy one, and the installer seeds it from an existing `panel.json` (same loopback/same-origin validation on discovery). Fields: `schemaVersion` (1), `service` (`orchestrator-backlog-panel`), `host`, `port`, `url`, `bootstrapUrl`, `token`, `pid`, `startedAt`, `updatedAt`. Target directories come from `GOBP_RUNE_PLUGIN_DATA_DIR` (path-delimiter separated; disables auto-detection) or, by default, every detected `rune-opencode*` channel where the plugin is installed (`plugin-data/orchestrator-backlog/`). The GUI plugin reads it with `App.ReadDataFileAsync("gui-bridge.json")`, validates it with `parseBridge` (loopback `http://` URL on `127.0.0.1`/`localhost`/`::1` only, no credentials, root path, no query or hash, matching `host`/`port`, same-origin `bootstrapUrl`), and sends `Authorization: Bearer <token>` to `POST <url>/api/tool`.
- **Standalone loopback panel retained**: the browser panel (`http://127.0.0.1:41735/?token=...`, `dist/panel.html`) remains the full editing surface and the compatibility path for external browsers and Antigravity; the Rune panel is an additional native surface, not a replacement. The standalone server keeps its loopback Host/Origin guards and token auth (query token only on `GET /api/panel-url`). The Antigravity/Desktop MCP App resource also stays advertised (see item 4 above).

## Antigravity (legacy / dual) install

Copy this plugin folder into your Antigravity plugins directory:

- Windows: `%USERPROFILE%\.gemini\config\plugins\orchestrator-backlog\`
- macOS / Linux: `~/.gemini/config/plugins/orchestrator-backlog/`

The folder must contain `plugin.json`; Antigravity discovers it automatically with no separate install step. If you do not see it right away, open **Customizations** to confirm it is enabled or refresh the app.

Requirements:

- The server is bundled (`dist/server.mjs`) and needs no runtime `node_modules`.
- On Windows, `mcp_config.json` starts `bin/gobp-launcher.ps1` with PowerShell. The launcher finds `bun.exe` (or `node.exe` as a fallback) directly, so Bun needs to be installed on the machine. On macOS/Linux, use the cross-OS sibling `bin/gobp-launcher.sh` (`command`: `bash`, `args`: `["${PLUGIN_ROOT}/bin/gobp-launcher.sh", "-DataDir", "${PLUGIN_DATA}"]`), which resolves `bun` (or `node`) and forwards the same arguments.
- On macOS / Linux, use the Bun command shown in the Antigravity configuration below.
- After updating an existing install, restart the server from **MCP Servers** settings (or refresh MCP servers from an Antigravity terminal) so the new bundle is picked up.

Running both hosts side by side is supported: they share the same bundle, `data_dir`, and tools, but each host manages its own config/plugin directory. Antigravity starts without the standalone panel unless `GOBP_PANEL=1` or `--panel_host`/`--panel_port` is set; OpenCode starts it by default (`GOBP_PANEL_DISABLED=1` opts out). If both run against the same data dir and panel port, first-wins singleton reuse applies. Note that Antigravity-specific model-side arguments remain valid in both surfaces, while spawn/conversation side effects differ per host (see Known limitations).

## Entrypoints

All entrypoints are standard `com.google.antigravity/ui.entrypoints` on tools that serve the `ui://orchestrator-backlog/app.html` resource. No host files are modified. In OpenCode these act as tool entrypoints and the standalone panel renders the same views.

| Where it appears | Title | Tool | View |
| --- | --- | --- | --- |
| Left sidebar (`global`) | Orchestrators & Backlog | `open_orchestrator_panel` | `agents` by default; `defaultTab` selects `orchestrators` \| `agents` \| `backlog` \| `review-policy` \| `stalled` |
| Side pane **+** → Plugins (`aux_pane`) | Agents | `open_agents_panel` | `agents` |
| Side pane **+** → Plugins (`aux_pane`) | Backlog | `open_backlog_panel` | `backlog` |
| Side pane **+** → Plugins (`aux_pane`) | Review Policy | `open_review_policy_panel` | `review-policy` (optional `scopeId` echoed as `focusScopeId`) |
| Side pane **+** → Plugins (`aux_pane`) | Stalled Agents | `open_stalled_agents_panel` | `stalled` |

- The host launches entrypoints with `{}`: every argument is optional and defaults to the most recent local session and that entrypoint's view.
- `sessionId` (and `scopeId` on Review Policy) must be UUIDs or OpenCode `ses_...` IDs. Invalid values return a clean error instead of silently falling back to another session.
- Every entrypoint returns the same panel payload (sessions, tree, stall summary, review summary, backlog, and `truncated` when compacted under the 900 KiB cap) plus `view`, the legacy `defaultTab` field, and on the OpenCode surface `panelUrl`/`panelBaseUrl` when the panel is running.
- `aux_pane` entries set `hideFloatingComposer: true` because the panel includes its own composer.

## Skills

| Skill | File | What it does |
| --- | --- | --- |
| `/gobp-backlog` (`/backlog` in Antigravity) | `opencode/skills/gobp-backlog/SKILL.md`, `skills/backlog/SKILL.md` | Opens the Backlog view and summarizes queued prompts and notes |
| `/gobp-review-policy` (`/review-policy`) | `opencode/skills/gobp-review-policy/SKILL.md`, `skills/review-policy/SKILL.md` | Opens the Review Policy view, reads effective policy and spawn charter, and guides policy edits through the panel |
| `/gobp-stall-recovery` (`/stall-recovery`) | `opencode/skills/gobp-stall-recovery/SKILL.md`, `skills/stall-recovery/SKILL.md` | Runs the 12-mode stall audit and builds or dispatches a recovery plan |
| `/gobp-reply-agent` (`/reply-agent`) | `opencode/skills/gobp-reply-agent/SKILL.md`, `skills/reply-agent/SKILL.md` | Routes `/reply-agent [Name] ...` or `{Name}` messages to the exact live agent |
| `/gobp-target-route` (`/oma-orchestration` routing) | `opencode/skills/gobp-target-route/SKILL.md`, `skills/target-route/SKILL.md` | Resolves `[recipient]`, `{recipient}`, and `[spawn-new: <Role>]` targets and routes them reliably |

OpenCode slash-command wrappers live in `opencode/commands/gobp-*.md` and are installed to `<configDir>/commands/`. Antigravity keeps `rules/AGENTS.md` so agents honor review/spawn policy objects the user explicitly configured for a scope (no loop or reviewer requirement is imposed by default), recipient routing, and human-gate boundaries automatically while the plugin is enabled.

## Using the panel

### Agents

The Agents view shows the orchestrator-first tree with a search box, status filters, and calm borderless rows. Each row has actions for replying, adding a note, opening its policy, and debugging when stalled or gated. Selecting a row opens the unified inspector:

- **Proof** — conversation ID, parent lineage, agent type and registry status, model, transcript details, invocation/kill proof line with SHA-256 excerpt hash, and a button to open the transcript in its own side pane tab.
- **Policy** — edit the effective review and spawn policy for the session, orchestrator, or subagent; choose a preset or customize individual fields; save, reset to inherited, attach to the next message, or copy JSON.
- **Stalls** — diagnostics for the selected scope and the full 12-mode reference.

### Backlog

Draft, hold, send, reorder, search, tag, and delete prompts and notes. Every item can target a live agent or spawn a new orchestrator. Export a pretty-printed JSON backup or preview and merge an existing backup without overwriting items that already exist. Deletes are confirmed inline and can be undone.

### Composer

The bottom composer sends messages directly from the panel. Type `[` or `{` to open autocomplete for live orchestrators, subagents, `Spawn New Sub-Orchestrator`, and `General Session`. Keyboard shortcuts: `ArrowUp`/`ArrowDown` to move, `Enter`/`Tab` to insert a recipient, `Escape` to dismiss, and `Ctrl+Enter` to send. Messages can run in plain mode, `/oma`, `/reply`, or `+ Spawn` with a chosen policy preset. In the standalone OpenCode panel, composer sends that require host chat injection or Antigravity side-pane tooling degrade gracefully (see Known limitations).

### Stalled Agents

Shows the 12-mode audit summary for the active session, per-node diagnostics, and a recovery plan builder. Human-gate modes are surfaced as manual actions and are never auto-bypassed.

## MCP tools

All tools accept only local, validated inputs and return redacted results. On the default Antigravity surface, tools with `visibility: ["app"]` are callable only by the panel and tools with `["model", "app"]` can also be used by the model. On the OpenCode surface all 20 tools are `["model", "app"]` because `experimental.mcp_apps=true` would otherwise hide them from the model.

| Tool | Visibility (Antigravity / OpenCode) | Purpose |
| --- | --- | --- |
| `open_orchestrator_panel` | `model`, `app` / `model`, `app` | Global entrypoint; optional `sessionId` and `defaultTab` |
| `open_agents_panel` | `model`, `app` / `model`, `app` | `aux_pane` entrypoint for Agents |
| `open_backlog_panel` | `model`, `app` / `model`, `app` | `aux_pane` entrypoint for Backlog |
| `open_review_policy_panel` | `model`, `app` / `model`, `app` | `aux_pane` entrypoint for Review Policy; optional `sessionId` and `scopeId` |
| `open_stalled_agents_panel` | `model`, `app` / `model`, `app` | `aux_pane` entrypoint for Stalled Agents |
| `app_resolve_recipient` | `model`, `app` / `model`, `app` | Parse and resolve `[recipient]`, `{recipient}`, and `[spawn-new: <Role>]` targets against the live hierarchy |
| `app_detect_stalls` | `model`, `app` / `model`, `app` | Read-only 12-mode stall audit for the active session |
| `app_build_stall_recovery_plan` | `model`, `app` / `model`, `app` | Build a redacted Stall Recovery Orchestrator + `debug-investigator` directive |
| `app_get_review_settings` | `model`, `app` / `model`, `app` | Read effective hierarchical review and spawn policies, presets, and spawn charter |
| `app_list_sessions` | `app` / `model`, `app` | List local sessions with child counts and subagent tagging |
| `app_get_session_tree` | `app` / `model`, `app` | Load the compact orchestrator hierarchy tree |
| `app_get_agent_proof` | `app` / `model`, `app` | Load the full redacted proof packet for one node |
| `app_list_backlog` | `app` / `model`, `app` | Filter and list backlog items |
| `app_upsert_backlog_item` | `app` / `model`, `app` | Create or update a backlog item |
| `app_delete_backlog_item` | `app` / `model`, `app` | Delete a backlog item by ID |
| `app_reorder_backlog` | `app` / `model`, `app` | Persist a new backlog order |
| `app_export_backlog` | `app` / `model`, `app` | Export a `schemaVersion: 1` JSON backup |
| `app_import_backlog` | `app` / `model`, `app` | Preview or dedupe-merge a backup JSON file |
| `app_upsert_review_settings` | `app` / `model`, `app` | Save a preset or partial override for a scope |
| `app_delete_review_settings` | `app` / `model`, `app` | Reset a scope's overrides back to inherited defaults |

## Data and privacy

- Backlog items are stored in `${PLUGIN_DATA}/backlog.json` and review policies in `${PLUGIN_DATA}/review-settings.json` using serialized atomic writes. Panel discovery lives in `${PLUGIN_DATA}/panel.json` (mode `0600` where supported).
- **OpenCode DB access is read-only**: the adapter opens the SQLite database read-only and never writes to OpenCode's DB. Data is confined to `--opencode_db` / `--data_dir` paths and allowed transcript roots; inputs are schema-validated and path-contained.
- The embedded MCP App is one self-contained HTML document (`ui://orchestrator-backlog/app.html`, MIME type `text/html;profile=mcp-app`, under 1 MiB) served with `prefersBorder: false` and an empty CSP allow-list, so Antigravity's default strict CSP (`default-src 'none'`) applies.
- The standalone loopback panel (`dist/panel.html`, under 1 MiB) is served with `Content-Security-Policy: default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; connect-src 'self'; font-src 'none'; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, and `Cache-Control: no-store`. It makes same-origin `/api/*` requests only.
- Panel requests are rejected unless the `Host` header targets loopback on the bound port (a missing `Host` is rejected; DNS-rebinding guard) and any non-`null` `Origin` is the loopback panel origin itself (foreign origins get `403`; `Origin: null` is also rejected on `/api/tool`). `/api/tool` and `/api/panel-url` require a 24-byte random per-process token; missing/wrong tokens get `401`. `POST /api/tool` accepts the token only via `Authorization: Bearer` or `X-GOBP-Token`; `?token=` is accepted only on `GET /api/panel-url`.
- No external fonts, scripts, frames, network requests, browser storage, or telemetry. `DO_NOT_TRACK=1` is enforced at startup.
- Secrets are redacted before results are truncated or returned, and all paths are confined to allowed roots.

## Configuration

Antigravity default `mcp_config.json` (Windows):

```json
{
  "mcpServers": {
    "gobp": {
      "command": "powershell.exe",
      "args": [
        "-NoProfile",
        "-NonInteractive",
        "-ExecutionPolicy",
        "Bypass",
        "-File",
        "${PLUGIN_ROOT}/bin/gobp-launcher.ps1",
        "-DataDir",
        "${PLUGIN_DATA}"
      ],
      "env": {
        "DO_NOT_TRACK": "1"
      }
    }
  }
}
```

POSIX (macOS / Linux) alternative:

```json
{
  "mcpServers": {
    "gobp": {
      "command": "bash",
      "args": [
        "${PLUGIN_ROOT}/bin/gobp-launcher.sh",
        "-DataDir",
        "${PLUGIN_DATA}"
      ],
      "env": { "DO_NOT_TRACK": "1" }
    }
  }
}
```

OpenCode v2 uses the canonical `mcp.servers.gobp` local server shown in [Manual canonical OpenCode config](#manual-canonical-opencode-config). Additional options:

- `--data_dir=<path>` (or `PLUGIN_DATA`): directory for `backlog.json`, `review-settings.json`, and `panel.json`.
- `--brain_dir=<path>`: optional override for the Antigravity `brain/` directory.
- `--opencode_db=<path>`: OpenCode SQLite DB; enables the OpenCode source and surface when `--surface` is not given.
- `GOBP_APP_HTML`: optional path to an alternate single-file app HTML inside the plugin directory (`.html` / `.htm` only) for local UI iteration.

## Development

```bash
bun install
bun run typecheck        # strict TypeScript check
bun run build            # builds dist/app.html + dist/panel.html + dist/server.mjs with offline/CSP audits
bun test                 # unit + panel server + built stdio MCP + OpenCode fixture tests
bun run verify           # typecheck, build, and test
bun run smoke:opencode   # hermetic OpenCode v2 install/plugin/panel/stdin smoke in a temp sandbox
bun run verify:opencode  # typecheck + build + test + smoke:opencode
bun verification/verify-ui.mjs   # strict-CSP SEP-1865 mock-host UI verification (37 scenarios, dark/light, 380/1280/320)
```

`smoke:opencode` (`verification/verify-opencode.mjs`) stages the release bundle in a temp directory, runs the real installer against a temp config/data dir and fixture OpenCode SQLite DB, loads the installed plugin with fake editors, spawns the real installed MCP command over stdio, checks 20 model-visible tools and `open_orchestrator_panel {}` fixture tree output, and exercises panel `/api/health`, `/api/panel-url`, auth rejection, and `/api/tool` roundtrips. It never writes the real global OpenCode config. Optional flags: `--keep` (keep the temp sandbox) and `--live-panel-url <url>` (probe an already running panel's health).

The UI harness writes `verification/report.md`, `verification/report.json`, and screenshots under `verification/screenshots/`. Pass `--baseline` to snapshot the baseline build, or set `VERIFY_UI_ONLY="agents/380x820/dark"` for a quick debug run that leaves reports untouched.

Source layout:

- `src/server.ts` — stdio MCP server, CLI flags, surface selection, UI resource, entrypoint tools, and app-only tools.
- `src/opencode-reader.ts`, `src/panel-server.ts`, `src/rune-gui-bridge.ts` — OpenCode SQLite adapter, standalone loopback panel HTTP bridge, and the `gui-bridge.json` writer for the OpenCode Desktop (Rune) GUI plugin.
- `gui/` — OpenCode Desktop (Rune) Psychoscript GUI plugin (`plugin.toml`, `init.js`, `bridge.js`, `format.js`) for the native "Orchestrators & Backlog" side panel.
- `src/proof-reader.ts`, `src/oma-registry.ts` — transcript reader (Antigravity brain + OpenCode DB), proof hashing, lineage, and agent registry scanning.
- `src/stall-detector.ts`, `src/recipient-resolver.ts` — 12-mode stall detection/recovery planner and target routing.
- `src/backlog-store.ts`, `src/review-settings-store.ts` — durable offline stores with seeded inheritance and presets.
- `src/security.ts` — path containment, safe JSON parsing, and secret redaction.
- `opencode/` — OpenCode v2 plugin (`index.ts`), namespaced skills (`skills/gobp-*/SKILL.md`), slash commands (`commands/gobp-*.md`).
- `scripts/install-opencode.ts`, `scripts/lib/jsonc-patch.ts` — idempotent OpenCode installer and comment-preserving JSONC patcher.
- `ui/` — single-file SEP-1865 app and standalone panel (TypeScript + CSS) with embedded/standalone host bridges, bundled by `scripts/build.mjs`.
- `skills/`, `rules/`, `bin/`, `mcp_config.json`, `plugin.json` — bundled Antigravity plugin content and packaging.
- `tests/helpers/opencode-fixture.ts` — hermetic fixture OpenCode SQLite DB builder.

## Releasing and deploying

A release bundle contains only the runtime files: `plugin.json`, `mcp_config.json`, `README.md`, `assets/`, `bin/`, `dist/`, `rules/`, `skills/`, and `opencode/` (source for the OpenCode plugin entry, skills, and commands). Never copy `node_modules/`, `.git/`, `src/`, `tests/`, `ui/`, `scripts/`, or `verification/` into a plugin install.

```bash
# 1. Build, test, verify OpenCode smoke, and verify the UI (37 strict-CSP scenarios, light + dark, 380/1280/320)
bun run verify:opencode
bun verification/verify-ui.mjs

# 2. Isolated Antigravity pre-deploy check: stages the bundle in %TEMP%, launches the real launcher over
#    stdio with corrupt data, and runs a throwaway `agy acp` session (host files are untouched).
bun verification/verify-isolated.mjs --stage %TEMP%\opencode\gobp-release
```

Deploy (only when no active Antigravity session depends on the old copy, and with explicit sign-off):

1. Back up the existing install folder if one exists (for a fresh user-global install there is nothing to back up).
2. Copy `<stage>\orchestrator-backlog\` to `%USERPROFILE%\.gemini\config\plugins\orchestrator-backlog\` (macOS/Linux: `~/.gemini/config/plugins/orchestrator-backlog/`). The directory name is the install identifier; `plugin.json`'s `name` stays `orchestrator-backlog` for compatibility.
3. Antigravity discovers a new plugin directory automatically. If the plugin was already running, restart `orchestrator-backlog_gobp` from **MCP Servers** settings (or call `RefreshMcpServers` from an Antigravity terminal) and confirm its 20 tools and the side-pane **+ → Plugins** entries (`Agents`, `Backlog`, `Review Policy`, `Stalled Agents`) plus the sidebar entry **Orchestrators & Backlog**.
4. Avoid keeping two enabled copies of this plugin in the same workspace: plugin `name` values are globally unique, and the first discovered copy wins silently. Replace or remove an older workspace copy (`<workspace>/.agents/plugins/orchestrator-backlog/`) before promoting the user-global install.

For OpenCode v2, deploy with `bun scripts/install-opencode.ts` against the target config dir (or rerun it after updating the repo) and restart OpenCode.

Rollback: remove `%USERPROFILE%\.gemini\config\plugins\orchestrator-backlog\` (or restore the backup folder taken in step 1), then restart the MCP server / app. For OpenCode run `bun scripts/install-opencode.ts --uninstall` (optionally with the same `--config-dir`), or restore the `.gobp-backup-*.bak` config backup. Plugin data in `${PLUGIN_DATA}` (`backlog.json`, `review-settings.json`) is stored separately and is unaffected by code rollback.

## Known limitations

- **Antigravity-specific UI actions degrade in OpenCode**: host side-pane opening (`open_in_side_pane` / transcript tabs) and Antigravity-specific host metadata do not have a native equivalent in OpenCode's Web GUI. The same views remain fully usable in the standalone loopback panel, and proof drawers show redacted transcript excerpts instead of jumping to an Antigravity side pane.
- **No native chat messaging from the standalone panel**: the panel's composer cannot inject messages into OpenCode's chat UI. In OpenCode, panel-initiated "send" actions store/export the routed prompt for you to paste or invoke through OpenCode itself; `[recipient]`/{recipient} routing and stall recovery plans are still computed and returned.
- **Stall detection on DB-backed (OpenCode SQLite) sessions is metadata-only**: `opencode-db` nodes are backed by the shared binary `opencode.db` and have no per-session JSONL transcript tail, so the detector never reads the DB as a tail file. Metadata-based checks still run: Mode 1 `NO_HEARTBEAT_ACTIVE` (from per-session `lastSeenAt`/message-count activity, ignoring the shared DB mtime), Mode 3 `ORPHANED_SUBAGENT_WAIT` via a stalled child, Mode 4 `UNCORRELATED_SPAWN_ZOMBIE` using the adapter's session message count (a still-running 1-message child is only flagged once idle or silent ≥ `silentSubagentMs`, 300 s), Modes 7, 8, and 12, and `UNCORRELATED_INVOKE` warnings — a healthy OpenCode session reports `stalledCount` 0. Tail-level modes **2** (`HUNG_TOOL_OR_COMMAND`), **5** (`REPEATED_TOOL_ERROR_LOOP`), **6** (`REVIEW_OR_RALPH_LOOP_STAGNATION`, including ping-pong loops), **9** (`HUMAN_GATE_OR_EXTERNAL_BLOCK` transcript text scan), **10** (`CONTEXT_COMPACTION_OR_BUDGET_THRASH`), **11** (`TRANSCRIPT_GROWTH_OR_OVERSIZED_TRUNCATION`), and Mode 3's `invokedChildTool`/`waitingWording` tail signals are skipped for `opencode-db` nodes until SQLite tail-row synthesis (optional P2 follow-up) lands; this is a conservative false-negative gap, not a false positive.
- **OpenCode Desktop MCP App is transient**: in Desktop the SEP-1865 MCP App appears only as an inline card under the completed `gobp_open_orchestrator_panel` tool call in the timeline (optionally moved to a transient side-panel tab from the card) — not as a sidebar, tab, or command entry — and requires `experimental.mcp_apps=true`; the Web GUI renders neither MCP Apps nor third-party GUI panels. Use the native Rune GUI panel or the standalone loopback panel for a persistent view.
- **Native GUI panel is a read-only base**: the OpenCode Desktop (Rune) panel displays Agents, Backlog, Review Policy, and Stalled data and refreshes from the `gobp` tools; editing backlog items, review policies, composer sends, and recovery-plan dispatch stay in the MCP tools, `/gobp-*` commands, or the standalone panel.
- **Panel loopback only**: the standalone panel binds loopback by default and enforces same-origin/Host checks; exposing it on a LAN interface is not a supported security posture.
- **`experimental.mcp_apps` visibility coupling**: if OpenCode changes how `_meta.ui.visibility` gates tools, the OpenCode surface's `["model", "app"]` exposure may need revisiting; the Antigravity surface keeps the stricter app-only behavior.
- **Single-panel first-wins**: if an older healthy panel process is already listening on the configured port, new MCP servers reuse it via `panel.json` rather than replacing it (its tool handlers may lag behind the newest bundle until that process exits).
