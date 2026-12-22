# Antigravity Plugin UI Verification — Current Report

- Generated: 2026-12-19T17:11:09.798Z (96078 ms)
- Build: `dist/app.html` — 460630 bytes, sha256 `594af15cf5c0550c…`, mtime 2026-12-19T17:09:28.332Z
- dist/server.mjs: 961477 bytes; app.html unchanged during run: yes
- Environment: Bun 1.4.5, win32/x64, Chromium 159.0.8154.59 (chrome), Playwright 1.66.1, deterministic locale en-US / timezone UTC / reduced-motion
- Strict CSP under test: `default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data: blob:; media-src data: blob:;`
- Mock host: SEP-1865 postMessage handshake (ui/initialize → initialized → tool-input → tool-result), aux_pane caps (message + updateModelContext) at 380/320, global caps (no message/updateModelContext) at 1280; tools/call served in-memory from deterministic mock data.

## 1. Verdict

- [x] **Strict CSP + offline isolation** — console errors 0, page errors 0, CSP violations 0, external requests 0, unknown tools 0, opaque sandbox ok
- [x] **Entrypoint routing checks** — agents=pass, backlog=pass, policy=pass, stalls=pass, legacy_orchestrators=pass, legacy_backlog=pass
- [x] **Live host-context theme switch (dark → light)**
- [x] **No horizontal overflow** — @380 max 0px / 0 els, @1280 max 0px / 0 els, @320 max 0px / 0 els
- [x] **Core views reachable** — agents=yes, backlog=yes
- [x] **Unified Inspector views reachable** — proof=yes (direct policy=yes, direct stalled=yes), policy=yes, stalls=yes
- [x] **Composer + overflow menu reachable** — composer=yes, overflow=yes
- Scenarios: 37 (errors: 0), screenshots: 37 (2637 KiB)
- App API probe totals across scenarios: fetch=0, xhrOpen=0, xhrSend=0, webSocket=0, sendBeacon=0, localStorage=0, sessionStorage=0, indexedDB=0, opfs=0, caches=0, clipboardWrite=0, clipboardRead=0

## 2. View reachability & routing

| View | Reachable (380/1280) | Reachable (320) | Direct route | Via | Shots | Notes |
| --- | --- | --- | --- | --- | --- | --- |
| agents | 4/4 | 2/2 | no | — | 6 | — |
| proof | 4/4 | 2/2 | no | row-click | 6 | — |
| backlog | 4/4 | 2/2 | no | — | 6 | — |
| policy | 4/4 | 2/2 | yes | route | 6 | — |
| stalls | 4/4 | 2/2 | yes | route | 6 | — |
| composer | 4/4 | 0/0 | no | — | 4 | — |
| overflow | 3/3 | 0/0 | no | initial | 3 | — |

| Routing scene | Expected | Pass | Active tab(s) | Headings | Signals | Tool calls |
| --- | --- | --- | --- | --- | --- | --- |
| agents | agents | yes | Agents 6 / All 6 / /oma | — | agents | — |
| backlog | backlog | yes | Backlog 5 / All / /oma | — | agents,backlog | — |
| policy | policy | yes | Agents 6 / All 6 / /oma / Policy / Orchestrator / qa-reviewer#1 / qa-reviewer#2 / qa-reviewer#3A / qa-reviewer#3B-xhigh | Frontier QA Orchestrator | agents,policy | app_get_review_settings |
| stalls | stalls | yes | Agents 6 / All 6 / /oma / Stalls 2 / Nested | Session | agents,stalls | app_detect_stalls |
| legacy_orchestrators | agents | yes | Agents 6 / All 6 / /oma | — | agents | — |
| legacy_backlog | backlog | yes | Backlog 5 / All / /oma | — | agents,backlog | — |

## 3. Screenshots (380x820 side pane, 1280x800 global, 320x820 compact; dark & light)

| File | View | Viewport | Theme | Doc overflow | Els past viewport | Console/Page/CSP/Ext | Bytes | Note |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| verification/screenshots/agents-380x820-dark.png | agents | 380x820 | dark | no | 0 | 0/0/0/0 | 59778 | hierarchy visible |
| verification/screenshots/agents-380x820-light.png | agents | 380x820 | light | no | 0 | 0/0/0/0 | 58235 | hierarchy visible |
| verification/screenshots/agents-1280x800-dark.png | agents | 1280x800 | dark | no | 0 | 0/0/0/0 | 94261 | hierarchy visible |
| verification/screenshots/agents-1280x800-light.png | agents | 1280x800 | light | no | 0 | 0/0/0/0 | 92618 | hierarchy visible |
| verification/screenshots/proof-380x820-dark.png | proof | 380x820 | dark | no | 0 | 0/0/0/0 | 39563 | proof via row-click (app_get_agent_proof called) |
| verification/screenshots/proof-380x820-light.png | proof | 380x820 | light | no | 0 | 0/0/0/0 | 38602 | proof via row-click (app_get_agent_proof called) |
| verification/screenshots/proof-1280x800-dark.png | proof | 1280x800 | dark | no | 0 | 0/0/0/0 | 127665 | proof via row-click (app_get_agent_proof called) |
| verification/screenshots/proof-1280x800-light.png | proof | 1280x800 | light | no | 0 | 0/0/0/0 | 125150 | proof via row-click (app_get_agent_proof called) |
| verification/screenshots/backlog-380x820-dark.png | backlog | 380x820 | dark | no | 0 | 0/0/0/0 | 67300 | backlog list visible |
| verification/screenshots/backlog-380x820-light.png | backlog | 380x820 | light | no | 0 | 0/0/0/0 | 65498 | backlog list visible |
| verification/screenshots/backlog-1280x800-dark.png | backlog | 1280x800 | dark | no | 0 | 0/0/0/0 | 97573 | backlog list visible |
| verification/screenshots/backlog-1280x800-light.png | backlog | 1280x800 | light | no | 0 | 0/0/0/0 | 96072 | backlog list visible |
| verification/screenshots/policy-380x820-dark.png | policy | 380x820 | dark | no | 0 | 0/0/0/0 | 51793 | policy via route (direct route); focusScope mentioned=true highlighted=true |
| verification/screenshots/policy-380x820-light.png | policy | 380x820 | light | no | 0 | 0/0/0/0 | 50800 | policy via route (direct route); focusScope mentioned=true highlighted=true |
| verification/screenshots/policy-1280x800-dark.png | policy | 1280x800 | dark | no | 0 | 0/0/0/0 | 128424 | policy via route (direct route); focusScope mentioned=true highlighted=true |
| verification/screenshots/policy-1280x800-light.png | policy | 1280x800 | light | no | 0 | 0/0/0/0 | 126272 | policy via route (direct route); focusScope mentioned=true highlighted=true |
| verification/screenshots/stalls-380x820-dark.png | stalls | 380x820 | dark | no | 0 | 0/0/0/0 | 54401 | stalls via route (direct route) |
| verification/screenshots/stalls-380x820-light.png | stalls | 380x820 | light | no | 0 | 0/0/0/0 | 53305 | stalls via route (direct route) |
| verification/screenshots/stalls-1280x800-dark.png | stalls | 1280x800 | dark | no | 0 | 0/0/0/0 | 122692 | stalls via route (direct route) |
| verification/screenshots/stalls-1280x800-light.png | stalls | 1280x800 | light | no | 0 | 0/0/0/0 | 120815 | stalls via route (direct route) |
| verification/screenshots/composer-380x820-dark.png | composer | 380x820 | dark | no | 0 | 0/0/0/0 | 59778 | composer visible; h=40px controls=0 |
| verification/screenshots/composer-380x820-light.png | composer | 380x820 | light | no | 0 | 0/0/0/0 | 58237 | composer visible; h=40px controls=0 |
| verification/screenshots/composer-1280x800-dark.png | composer | 1280x800 | dark | no | 0 | 0/0/0/0 | 94261 | composer visible; h=40px controls=0 |
| verification/screenshots/composer-1280x800-light.png | composer | 1280x800 | light | no | 0 | 0/0/0/0 | 92618 | composer visible; h=40px controls=0 |
| verification/screenshots/overflow-380x820-dark.png | overflow | 380x820 | dark | no | 0 | 0/0/0/0 | 61354 | overflow menu open (initial); items=8 |
| verification/screenshots/overflow-380x820-light.png | overflow | 380x820 | light | no | 0 | 0/0/0/0 | 59026 | overflow menu open (initial); items=8 |
| verification/screenshots/overflow-1280x800-dark.png | overflow | 1280x800 | dark | no | 0 | 0/0/0/0 | 103154 | overflow menu open (initial); items=8 |
| verification/screenshots/agents-320x820-dark.png | agents | 320x820 | dark | no | 0 | 0/0/0/0 | 56803 | hierarchy visible |
| verification/screenshots/agents-320x820-light.png | agents | 320x820 | light | no | 0 | 0/0/0/0 | 55322 | hierarchy visible |
| verification/screenshots/proof-320x820-dark.png | proof | 320x820 | dark | no | 0 | 0/0/0/0 | 38802 | proof via row-click (app_get_agent_proof called) |
| verification/screenshots/proof-320x820-light.png | proof | 320x820 | light | no | 0 | 0/0/0/0 | 37865 | proof via row-click (app_get_agent_proof called) |
| verification/screenshots/backlog-320x820-dark.png | backlog | 320x820 | dark | no | 0 | 0/0/0/0 | 56972 | backlog list visible |
| verification/screenshots/backlog-320x820-light.png | backlog | 320x820 | light | no | 0 | 0/0/0/0 | 55503 | backlog list visible |
| verification/screenshots/policy-320x820-dark.png | policy | 320x820 | dark | no | 0 | 0/0/0/0 | 48474 | policy via route (direct route); focusScope mentioned=true highlighted=true |
| verification/screenshots/policy-320x820-light.png | policy | 320x820 | light | no | 0 | 0/0/0/0 | 47634 | policy via route (direct route); focusScope mentioned=true highlighted=true |
| verification/screenshots/stalls-320x820-dark.png | stalls | 320x820 | dark | no | 0 | 0/0/0/0 | 52132 | stalls via route (direct route) |
| verification/screenshots/stalls-320x820-light.png | stalls | 320x820 | light | no | 0 | 0/0/0/0 | 51105 | stalls via route (direct route) |

## 4. Runtime metrics by scenario

| Scenario | Viewport | Theme | Surface | Console err | Page err | CSP viol | Ext req | Doc scrollW/clientW | Doc ovf px | Els past vp | ExtRes/FontFaces | App probe |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| matrix:agents | 380x820 | dark | aux_pane | 0 | 0 | 0 | 0 | 380/380 | 0 | 0 | 0/0 | fetch=0 opfs=0 ls=0 |
| matrix:agents | 380x820 | light | aux_pane | 0 | 0 | 0 | 0 | 380/380 | 0 | 0 | 0/0 | fetch=0 opfs=0 ls=0 |
| matrix:agents | 1280x800 | dark | global | 0 | 0 | 0 | 0 | 1280/1280 | 0 | 0 | 0/0 | fetch=0 opfs=0 ls=0 |
| matrix:agents | 1280x800 | light | global | 0 | 0 | 0 | 0 | 1280/1280 | 0 | 0 | 0/0 | fetch=0 opfs=0 ls=0 |
| matrix:proof | 380x820 | dark | aux_pane | 0 | 0 | 0 | 0 | 380/380 | 0 | 0 | 0/0 | fetch=0 opfs=0 ls=0 |
| matrix:proof | 380x820 | light | aux_pane | 0 | 0 | 0 | 0 | 380/380 | 0 | 0 | 0/0 | fetch=0 opfs=0 ls=0 |
| matrix:proof | 1280x800 | dark | global | 0 | 0 | 0 | 0 | 1280/1280 | 0 | 0 | 0/0 | fetch=0 opfs=0 ls=0 |
| matrix:proof | 1280x800 | light | global | 0 | 0 | 0 | 0 | 1280/1280 | 0 | 0 | 0/0 | fetch=0 opfs=0 ls=0 |
| matrix:backlog | 380x820 | dark | aux_pane | 0 | 0 | 0 | 0 | 380/380 | 0 | 0 | 0/0 | fetch=0 opfs=0 ls=0 |
| matrix:backlog | 380x820 | light | aux_pane | 0 | 0 | 0 | 0 | 380/380 | 0 | 0 | 0/0 | fetch=0 opfs=0 ls=0 |
| matrix:backlog | 1280x800 | dark | global | 0 | 0 | 0 | 0 | 1280/1280 | 0 | 0 | 0/0 | fetch=0 opfs=0 ls=0 |
| matrix:backlog | 1280x800 | light | global | 0 | 0 | 0 | 0 | 1280/1280 | 0 | 0 | 0/0 | fetch=0 opfs=0 ls=0 |
| matrix:policy | 380x820 | dark | aux_pane | 0 | 0 | 0 | 0 | 380/380 | 0 | 0 | 0/0 | fetch=0 opfs=0 ls=0 |
| matrix:policy | 380x820 | light | aux_pane | 0 | 0 | 0 | 0 | 380/380 | 0 | 0 | 0/0 | fetch=0 opfs=0 ls=0 |
| matrix:policy | 1280x800 | dark | global | 0 | 0 | 0 | 0 | 1280/1280 | 0 | 0 | 0/0 | fetch=0 opfs=0 ls=0 |
| matrix:policy | 1280x800 | light | global | 0 | 0 | 0 | 0 | 1280/1280 | 0 | 0 | 0/0 | fetch=0 opfs=0 ls=0 |
| matrix:stalls | 380x820 | dark | aux_pane | 0 | 0 | 0 | 0 | 380/380 | 0 | 0 | 0/0 | fetch=0 opfs=0 ls=0 |
| matrix:stalls | 380x820 | light | aux_pane | 0 | 0 | 0 | 0 | 380/380 | 0 | 0 | 0/0 | fetch=0 opfs=0 ls=0 |
| matrix:stalls | 1280x800 | dark | global | 0 | 0 | 0 | 0 | 1280/1280 | 0 | 0 | 0/0 | fetch=0 opfs=0 ls=0 |
| matrix:stalls | 1280x800 | light | global | 0 | 0 | 0 | 0 | 1280/1280 | 0 | 0 | 0/0 | fetch=0 opfs=0 ls=0 |
| matrix:composer | 380x820 | dark | aux_pane | 0 | 0 | 0 | 0 | 380/380 | 0 | 0 | 0/0 | fetch=0 opfs=0 ls=0 |
| matrix:composer | 380x820 | light | aux_pane | 0 | 0 | 0 | 0 | 380/380 | 0 | 0 | 0/0 | fetch=0 opfs=0 ls=0 |
| matrix:composer | 1280x800 | dark | global | 0 | 0 | 0 | 0 | 1280/1280 | 0 | 0 | 0/0 | fetch=0 opfs=0 ls=0 |
| matrix:composer | 1280x800 | light | global | 0 | 0 | 0 | 0 | 1280/1280 | 0 | 0 | 0/0 | fetch=0 opfs=0 ls=0 |
| overflow:overflow | 380x820 | dark | aux_pane | 0 | 0 | 0 | 0 | 380/380 | 0 | 0 | 0/0 | fetch=0 opfs=0 ls=0 |
| overflow:overflow | 380x820 | light | aux_pane | 0 | 0 | 0 | 0 | 380/380 | 0 | 0 | 0/0 | fetch=0 opfs=0 ls=0 |
| overflow:overflow | 1280x800 | dark | global | 0 | 0 | 0 | 0 | 1280/1280 | 0 | 0 | 0/0 | fetch=0 opfs=0 ls=0 |
| compact:agents | 320x820 | dark | aux_pane | 0 | 0 | 0 | 0 | 320/320 | 0 | 0 | 0/0 | fetch=0 opfs=0 ls=0 |
| compact:agents | 320x820 | light | aux_pane | 0 | 0 | 0 | 0 | 320/320 | 0 | 0 | 0/0 | fetch=0 opfs=0 ls=0 |
| compact:proof | 320x820 | dark | aux_pane | 0 | 0 | 0 | 0 | 320/320 | 0 | 0 | 0/0 | fetch=0 opfs=0 ls=0 |
| compact:proof | 320x820 | light | aux_pane | 0 | 0 | 0 | 0 | 320/320 | 0 | 0 | 0/0 | fetch=0 opfs=0 ls=0 |
| compact:backlog | 320x820 | dark | aux_pane | 0 | 0 | 0 | 0 | 320/320 | 0 | 0 | 0/0 | fetch=0 opfs=0 ls=0 |
| compact:backlog | 320x820 | light | aux_pane | 0 | 0 | 0 | 0 | 320/320 | 0 | 0 | 0/0 | fetch=0 opfs=0 ls=0 |
| compact:policy | 320x820 | dark | aux_pane | 0 | 0 | 0 | 0 | 320/320 | 0 | 0 | 0/0 | fetch=0 opfs=0 ls=0 |
| compact:policy | 320x820 | light | aux_pane | 0 | 0 | 0 | 0 | 320/320 | 0 | 0 | 0/0 | fetch=0 opfs=0 ls=0 |
| compact:stalls | 320x820 | dark | aux_pane | 0 | 0 | 0 | 0 | 320/320 | 0 | 0 | 0/0 | fetch=0 opfs=0 ls=0 |
| compact:stalls | 320x820 | light | aux_pane | 0 | 0 | 0 | 0 | 320/320 | 0 | 0 | 0/0 | fetch=0 opfs=0 ls=0 |

Worst horizontal overflow: 380x820 → 0px (agents (dark); scrollWidth 380 vs clientWidth 380); 1280x800 → 0px (agents (dark); scrollWidth 1280 vs clientWidth 1280); 320x820 → 0px (agents (dark); scrollWidth 320 vs clientWidth 320).

## 5. Compact 320x820 overflow check

| View | Theme | Doc scrollW/clientW | Doc overflow px | Els past viewport | Clipped content els | Top overflowing elements | Top clipped elements | Signals |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| agents | dark | 320/320 | 0 | 0 | 0 | — | — | agents |
| agents | light | 320/320 | 0 | 0 | 0 | — | — | agents |
| proof | dark | 320/320 | 0 | 0 | 0 | — | — | agents,proof |
| proof | light | 320/320 | 0 | 0 | 0 | — | — | agents,proof |
| backlog | dark | 320/320 | 0 | 0 | 0 | — | — | agents,backlog |
| backlog | light | 320/320 | 0 | 0 | 0 | — | — | agents,backlog |
| policy | dark | 320/320 | 0 | 0 | 0 | — | — | agents,policy |
| policy | light | 320/320 | 0 | 0 | 0 | — | — | agents,policy |
| stalls | dark | 320/320 | 0 | 0 | 0 | — | — | agents,stalls |
| stalls | light | 320/320 | 0 | 0 | 0 | — | — | agents,stalls |

## 6. Opaque sandbox, storage, fonts & external URLs

- Opaque sandbox iframe (`sandbox="allow-scripts"`, origin `null`): **PASS** — rendered=yes, console errors=0, page errors=0, CSP violations=0, external requests=0
- Opaque storage probe: origin=null, localStorage accessible=no (SecurityError), OPFS API present=yes (app must not depend on it; opfs calls=0)
- Opaque app probes: fetch=0, xhrOpen=0, webSocket=0, localStorage=0, sessionStorage=0, indexedDB=0, opfs=0, caches=0

| Static scan (dist/app.html) | Value | Note |
| --- | --- | --- |
| External resource references (markup src/href + CSS url()/@import + Google Fonts) | 0 | must be 0 |
| Custom webfont sources (@font-face 0, @import 0, Google Fonts 0) | 0 | 0 expected offline |
| Inert http(s) string literals in JS bundle | 10 | origins: http://[$, http://json-schema.org, http://www.w3.org, https://*.example.com, https://github.com, https://json-schema.org |
| Markup <link> / <script src> / <img> / inline script / style | 0 / 0 / 0 / 1 / 1 | single-file HTML (487 B markup + 53914 B CSS + 406215 B JS) |
| CSS url() functions (data: URLs) | 0 (0) | no external URL loads |
| Script-block fetch()/XHR/WebSocket/sendBeacon/EventSource mentions | 0/0/0/0/0 | static audit of inline bundle |

- Runtime resources across scenarios: 0 external network requests (see metrics); document.fonts runtime faces=0 (system fonts only; body font stack: `"Google Sans", "Segoe UI", system-ui, -apple-system, sans-serif`).

## 7. Native look audit vs Antigravity references

### 7.1 Reference cues (from the two Antigravity screenshots)

**ref-sidebar-list** (present: `<HOME>\.gemini\antigravity\brain\3d2227c2-2545-45e6-8469-c79a3824351a\.user_uploaded\media_1797686225963_422d9d82.png`)
- Near-black flat surface (#0f0f10..#17181a) with zero card outlines or boxed containers; hierarchy comes from spacing and muted section labels.
- Muted uppercase-free section labels with inline counts ('Pull Requests 2', 'Subagents 6', 'Background Tasks 3', 'Goals 2'); rows are single-line ~13-14px labels with a small leading 16px icon.
- Secondary 'See all' links in muted gray; no pill badges, no saturated fills, no outlined buttons.
- Monochrome palette apart from a tiny teal/green icon accent; comfortable vertical rhythm (~40px rows) and ~20px horizontal padding.

**ref-overflow-menu** (present: `<HOME>\.gemini\antigravity\brain\3d2227c2-2545-45e6-8469-c79a3824351a\.user_uploaded\media_1797686911212_ddaef6eb.png`)
- Compact dark popover sheet (~#1d1e20, ~14px radius, soft shadow, hairline border) anchored under a circular kebab trigger.
- Rows: 16px leading icon + 14px regular/medium label, ~36px height, no per-row borders; full-width hover/active fill.
- Thin separator lines between action groups; submenu rows end with a subtle chevron; destructive action ('Delete') is the same neutral treatment as the rest.
- No colored primary buttons, no badges, no pill chips inside the menu.

### 7.2 Computed-style snapshot (core matrix)

| Scenario | Theme applied | Body bg / text | Body font | Header | Bordered cards | Pills | Chromatic bg (area) | Text <11px | Outlined buttons | Accent buttons | Native selects | Shadows | Interactive |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| agents 380x820 dark | yes | #131314 / #e3e3e3 | 13px | 64px | 0 | 1 | 0 (0.0%) | 0 | 0/30 | 0 | 0 | 0 | 38 |
| agents 380x820 light | yes | #ffffff / #1f1f1f | 13px | 64px | 0 | 1 | 0 (0.0%) | 0 | 0/30 | 0 | 0 | 0 | 38 |
| agents 1280x800 dark | yes | #131314 / #e3e3e3 | 13px | 64px | 0 | 1 | 0 (0.0%) | 0 | 0/36 | 0 | 0 | 0 | 44 |
| agents 1280x800 light | yes | #ffffff / #1f1f1f | 13px | 64px | 0 | 1 | 0 (0.0%) | 0 | 0/36 | 0 | 0 | 0 | 44 |
| proof 380x820 dark | yes | #131314 / #e3e3e3 | 13px | 64px | 0 | 1 | 0 (0.0%) | 0 | 0/41 | 0 | 0 | 1 | 49 |
| proof 380x820 light | yes | #ffffff / #1f1f1f | 13px | 64px | 0 | 1 | 0 (0.0%) | 0 | 0/41 | 0 | 0 | 1 | 49 |
| proof 1280x800 dark | yes | #131314 / #e3e3e3 | 13px | 64px | 0 | 1 | 0 (0.0%) | 0 | 0/40 | 0 | 0 | 0 | 48 |
| proof 1280x800 light | yes | #ffffff / #1f1f1f | 13px | 64px | 0 | 1 | 0 (0.0%) | 0 | 0/40 | 0 | 0 | 0 | 48 |
| backlog 380x820 dark | yes | #131314 / #e3e3e3 | 13px | 64px | 0 | 1 | 0 (0.0%) | 0 | 1/54 | 0 | 0 | 0 | 56 |
| backlog 380x820 light | yes | #ffffff / #1f1f1f | 13px | 64px | 0 | 1 | 0 (0.0%) | 0 | 1/54 | 0 | 0 | 0 | 56 |
| backlog 1280x800 dark | yes | #131314 / #e3e3e3 | 13px | 64px | 0 | 1 | 0 (0.0%) | 0 | 0/60 | 0 | 0 | 0 | 62 |
| backlog 1280x800 light | yes | #ffffff / #1f1f1f | 13px | 64px | 0 | 1 | 0 (0.0%) | 0 | 0/60 | 0 | 0 | 0 | 62 |
| policy 380x820 dark | yes | #131314 / #e3e3e3 | 13px | 64px | 0 | 1 | 0 (0.0%) | 0 | 3/55 | 0 | 0 | 1 | 71 |
| policy 380x820 light | yes | #ffffff / #1f1f1f | 13px | 64px | 0 | 1 | 0 (0.0%) | 0 | 3/55 | 0 | 0 | 1 | 71 |
| policy 1280x800 dark | yes | #131314 / #e3e3e3 | 13px | 64px | 0 | 1 | 0 (0.0%) | 0 | 3/54 | 0 | 0 | 0 | 70 |
| policy 1280x800 light | yes | #ffffff / #1f1f1f | 13px | 64px | 0 | 1 | 0 (0.0%) | 0 | 3/54 | 0 | 0 | 0 | 70 |
| stalls 380x820 dark | yes | #131314 / #e3e3e3 | 13px | 64px | 0 | 1 | 0 (0.0%) | 0 | 1/40 | 0 | 0 | 1 | 48 |
| stalls 380x820 light | yes | #ffffff / #1f1f1f | 13px | 64px | 0 | 1 | 0 (0.0%) | 0 | 1/40 | 0 | 0 | 1 | 48 |
| stalls 1280x800 dark | yes | #131314 / #e3e3e3 | 13px | 64px | 0 | 1 | 0 (0.0%) | 0 | 1/39 | 0 | 0 | 0 | 47 |
| stalls 1280x800 light | yes | #ffffff / #1f1f1f | 13px | 64px | 0 | 1 | 0 (0.0%) | 0 | 1/39 | 0 | 0 | 0 | 47 |
| composer 380x820 dark | yes | #131314 / #e3e3e3 | 13px | 64px | 0 | 1 | 0 (0.0%) | 0 | 0/30 | 0 | 0 | 1 | 38 |
| composer 380x820 light | yes | #ffffff / #1f1f1f | 13px | 64px | 0 | 1 | 0 (0.0%) | 0 | 0/30 | 0 | 0 | 1 | 38 |
| composer 1280x800 dark | yes | #131314 / #e3e3e3 | 13px | 64px | 0 | 1 | 0 (0.0%) | 0 | 0/36 | 0 | 0 | 1 | 44 |
| composer 1280x800 light | yes | #ffffff / #1f1f1f | 13px | 64px | 0 | 1 | 0 (0.0%) | 0 | 0/36 | 0 | 0 | 1 | 44 |

Agents 380x820 dark computed details:
- Font sizes: 11px ×47, 11.5px ×13, 13.5px ×8, 12px ×3, 12.5px ×3
- Radii: 6px ×19, 3px ×10, 5px ×4, 4px ×2
- Body background `#131314` vs host `#131314`; body text `#e3e3e3` vs host `#e3e3e3`.
- Light theme body background `#ffffff` vs host `#ffffff` (theme applied=yes).
- Worst across core scenarios: bordered cards 0 (agents 380x820 dark), pills 1, chromatic surfaces 0 (0.0% of viewport), sub-11px text 0, outlined button ratio 0.056, header 64px, interactive controls 71.

Visible button labels (agents 1280 dark): `11111111 · 5 agents`, `Refresh sessions, tree, and backlog`, `Open session Review Policy`, `Toggle keyboard shortcuts legend`, `Agents 6`, `Backlog 5`, `Dismiss notification`, `Inspect`, `Test Suite Worker Auto 33333333 · Pending ru`, `More actions for Test Suite Worker`, `VM Login Gate Watcher Gate 44444444 · Paused`, `More actions for VM Login Gate Watcher`, `All 6`, `Running 3`, `Idle 2`, `Killed 1`, `Stalled 2`, `Warnings 1`, `Collapse Release Coordinator`, `Collapse Frontier QA Orchestrator`, `More actions for Test Suite Worker`, `More actions for VM Login Gate Watcher`, `/oma`, `/reply`

### 7.3 Findings — what still looks non-native (computed evidence)

- **[ALIGNED · theming]** Host theme variables + data-theme applied correctly in every core scenario (body background matches host --color-background-primary).
- **[ALIGNED · surfaces]** No bordered card containers detected; surfaces are flat like the Antigravity reference.
- **[MEDIUM · badges]** Pill-shaped badges/chips still present (1 at agents 380x820 dark). Reference shows plain text counts and section labels, not pills. — button.gobp-send-btn ("Send")
- **[ALIGNED · color]** No saturated surfaces detected; palette is monochrome like the reference.
- **[ALIGNED · typography]** No text below 11px detected.
- **[LOW · elevation]** 1 element(s) use box-shadow (proof 380x820 dark); expected only on transient popovers/drawers. — div.gobp-inspector
- **[ALIGNED · overflow-menu]** Overflow menu (380x820 dark) matches reference popover metrics (radius 12px, avg row 32px, 8/8 rows with icons, 2 separators). — bg #1e1f20; border 1px solid #2d2f31; shadow rgba(0, 0, 0, 0.48) 0px 8px 28px 0px, rgba(0, 0, 0, 0.36) 0px 1px 4px 0px; items: Reply | Add Note | Open Transcript | Copy ID | Policy | Route
- **[ALIGNED · composer]** Composer is compact (40px tall, 0 controls). — container textarea.gobp-composer-input bg #000000 border-top 0px none #e3e3e3; field textarea.gobp-composer-input font 13px
- **[ALIGNED · overflow]** No horizontal document overflow or elements past the viewport in any scenario (380/1280/320, dark/light).

## 8. Overflow menu & composer measurements

- Overflow 380x820 dark: **open** (via initial) — `div.gobp-menu`, rect 188×293, bg #1e1f20, radius 12px, border 1px solid #2d2f31, shadow rgba(0, 0, 0, 0.48) 0px 8px 28px 0px, rgba(0, 0, 0, 0.36) 0px 1px 4px 0px, avg row 32px, items 8 (8 with icons, 8 with chevrons), separators 2, item fonts 13px; labels: Reply | Add Note | Open Transcript | Copy ID | Policy | Route | Debug Stall | Inspect; shot `verification/screenshots/overflow-380x820-dark.png`
- Overflow 380x820 light: **open** (via initial) — `div.gobp-menu`, rect 188×293, bg #f8f9fa, radius 12px, border 1px solid #e0e2e0, shadow rgba(0, 0, 0, 0.12) 0px 6px 20px 0px, rgba(0, 0, 0, 0.08) 0px 1px 3px 0px, avg row 32px, items 8 (8 with icons, 8 with chevrons), separators 2, item fonts 13px; labels: Reply | Add Note | Open Transcript | Copy ID | Policy | Route | Debug Stall | Inspect; shot `verification/screenshots/overflow-380x820-light.png`
- Overflow 1280x800 dark: **open** (via initial) — `div.gobp-menu`, rect 188×293, bg #1e1f20, radius 12px, border 1px solid #2d2f31, shadow rgba(0, 0, 0, 0.48) 0px 8px 28px 0px, rgba(0, 0, 0, 0.36) 0px 1px 4px 0px, avg row 32px, items 8 (8 with icons, 8 with chevrons), separators 2, item fonts 13px; labels: Reply | Add Note | Open Transcript | Copy ID | Policy | Route | Debug Stall | Inspect; shot `verification/screenshots/overflow-1280x800-dark.png`
- Composer 380x820 dark: visible, field `textarea.gobp-composer-input` (font 13px, height 40px), container `textarea.gobp-composer-input` height 40px, bg #000000, border-top 0px none #e3e3e3, controls 0 []; steps: focus-composer-field; shot `verification/screenshots/composer-380x820-dark.png`
- Composer 380x820 light: visible, field `textarea.gobp-composer-input` (font 13px, height 40px), container `textarea.gobp-composer-input` height 40px, bg #000000, border-top 0px none #1f1f1f, controls 0 []; steps: focus-composer-field; shot `verification/screenshots/composer-380x820-light.png`
- Composer 1280x800 dark: visible, field `textarea.gobp-composer-input` (font 13px, height 40px), container `textarea.gobp-composer-input` height 40px, bg #000000, border-top 0px none #e3e3e3, controls 0 []; steps: focus-composer-field; shot `verification/screenshots/composer-1280x800-dark.png`
- Composer 1280x800 light: visible, field `textarea.gobp-composer-input` (font 13px, height 40px), container `textarea.gobp-composer-input` height 40px, bg #000000, border-top 0px none #1f1f1f, controls 0 []; steps: focus-composer-field; shot `verification/screenshots/composer-1280x800-light.png`

## 9. Before / after vs baseline

- Baseline build: 362641 bytes, sha256 `e6c1c7005da6984c…` (2026-12-19T16:49:41.703Z)
- Current build: 460630 bytes, sha256 `594af15cf5c0550c…`; changed metrics: 20/38

| Area | Metric | Baseline | Current | Δ |
| --- | --- | --- | --- | --- |
| build | app.html bytes | 362641 | 460630 | 97989 |
| views | views reachable (of 7) | 5 | 7 | 2 |
| views | reachable: agents | yes | yes | — |
| views | reachable: proof | yes | yes | — |
| views | reachable: backlog | yes | yes | — |
| views | reachable: policy | no | yes | — |
| views | reachable: stalls | yes | yes | — |
| views | reachable: composer | yes | yes | — |
| views | reachable: overflow | no | yes | — |
| routing | direct route: review-policy | no | yes | — |
| routing | direct route: stalled | no | yes | — |
| routing | route check: agents | yes | yes | — |
| routing | route check: backlog | yes | yes | — |
| routing | route check: policy | no | yes | — |
| routing | route check: stalls | no | yes | — |
| routing | route check: legacy_orchestrators | yes | yes | — |
| routing | route check: legacy_backlog | yes | yes | — |
| security | console errors | 0 | 0 | 0 |
| security | page errors | 0 | 0 | 0 |
| security | CSP violations | 0 | 0 | 0 |
| security | external requests | 0 | 0 | 0 |
| security | opaque sandbox ok | no | yes | — |
| security | theme switch ok | yes | yes | — |
| overflow | max doc overflow px @380 | 0 | 0 | 0 |
| overflow | max doc overflow px @1280 | 0 | 0 | 0 |
| overflow | max doc overflow px @320 | 0 | 0 | 0 |
| overflow | max elements past viewport @380 | 0 | 0 | 0 |
| native | bordered card containers (max) | 11 | 0 | -11 |
| native | pill badges/chips (max) | 42 | 1 | -41 |
| native | chromatic surfaces (max count) | 17 | 0 | -17 |
| native | chromatic area ratio (max) | 0.213 | 0 | -0.213 |
| native | sub-11px text elements (max) | 98 | 0 | -98 |
| native | outlined button ratio (max) | 0.674 | 0.056 | -0.618 |
| native | filled accent buttons (max) | 7 | 0 | -7 |
| native | native <select> controls (max) | 2 | 0 | -2 |
| native | header height px (max) | 100 | 64 | -36 |
| native | overflow menu reachable | no | yes | — |

## 10. Artifacts & rerun

- Screenshots: verification/screenshots/*.png (37 files, 2637 KiB)
- Machine-readable report: `verification/report.json`
- Rerun: `bun verification/verify-ui.mjs`; baseline snapshot: `bun verification/verify-ui.mjs --baseline`
- No Antigravity host or network needed: the harness serves dist/app.html from a local 127.0.0.1 HTTP server with strict CSP and emulates the host over postMessage.
