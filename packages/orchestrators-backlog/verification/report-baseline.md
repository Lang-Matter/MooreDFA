# Antigravity Plugin UI Verification — Baseline Report

- Generated: 2026-12-19T16:49:41.703Z (98279 ms)
- Build: `dist/app.html` — 362641 bytes, sha256 `e6c1c7005da6984c…`, mtime 2026-12-19T13:53:01.563Z
- dist/server.mjs: 961477 bytes; app.html unchanged during run: yes
- Environment: Bun 1.4.5, win32/x64, Chromium 159.0.8154.59 (chrome), Playwright 1.66.1, deterministic locale en-US / timezone UTC / reduced-motion
- Strict CSP under test: `default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data: blob:; media-src data: blob:;`
- Mock host: SEP-1865 postMessage handshake (ui/initialize → initialized → tool-input → tool-result), aux_pane caps (message + updateModelContext) at 380/320, global caps (no message/updateModelContext) at 1280; tools/call served in-memory from deterministic mock data.

## 1. Verdict

- [ ] **Strict CSP + offline isolation** — console errors 0, page errors 0, CSP violations 0, external requests 0, unknown tools 0, opaque sandbox FAIL
- [ ] **Entrypoint routing checks** — agents=pass, backlog=pass, policy=fail, stalls=fail, legacy_orchestrators=pass, legacy_backlog=pass
- [x] **Live host-context theme switch (dark → light)**
- [x] **No horizontal overflow** — @380 max 0px / 0 els, @1280 max 0px / 0 els, @320 max 0px / 0 els
- [x] **Core views reachable** — agents=yes, backlog=yes
- [ ] **Unified Inspector views reachable** — proof=yes (direct policy=no, direct stalled=no), policy=no, stalls=yes
- [ ] **Composer + overflow menu reachable** — composer=yes, overflow=no
- Scenarios: 37 (errors: 0), screenshots: 34 (2556 KiB)
- App API probe totals across scenarios: fetch=0, xhrOpen=0, xhrSend=0, webSocket=0, sendBeacon=0, localStorage=0, sessionStorage=0, indexedDB=0, opfs=0, caches=0, clipboardWrite=0, clipboardRead=0

## 2. View reachability & routing

| View | Reachable (380/1280) | Reachable (320) | Direct route | Via | Shots | Notes |
| --- | --- | --- | --- | --- | --- | --- |
| agents | 4/4 | 2/2 | no | — | 6 | — |
| proof | 4/4 | 2/2 | no | row-click | 6 | — |
| backlog | 4/4 | 2/2 | no | — | 6 | — |
| policy | 0/4 | 0/2 | no | none | 6 | 380x820/dark: policy via none; 380x820/light: policy via none; 1280x800/dark: policy via none; 1280x800/light: policy via none |
| stalls | 4/4 | 2/2 | no | inspect-control | 6 | — |
| composer | 4/4 | 0/0 | no | — | 4 | — |
| overflow | 0/3 | 0/0 | no | none | 0 | 380x820/dark: overflow menu not reachable (3 attempts); 380x820/light: overflow menu not reachable (3 attempts); 1280x800/dark: overflow menu not reachable (3 attempts) |

| Routing scene | Expected | Pass | Active tab(s) | Headings | Signals | Tool calls |
| --- | --- | --- | --- | --- | --- | --- |
| agents | agents | yes | Orchestrators 6 / All (6) / /oma-orchestration | Orchestrators & Backlog | agents | — |
| backlog | backlog | yes | Backlog 5 / All / /oma-orchestration | Orchestrators & Backlog | agents,backlog | — |
| policy | policy | no | Orchestrators 6 / All (6) / /oma-orchestration | Orchestrators & Backlog | agents | — |
| stalls | stalls | no | Orchestrators 6 / All (6) / /oma-orchestration | Orchestrators & Backlog | agents | — |
| legacy_orchestrators | agents | yes | Orchestrators 6 / All (6) / /oma-orchestration | Orchestrators & Backlog | agents | — |
| legacy_backlog | backlog | yes | Backlog 5 / All / /oma-orchestration | Orchestrators & Backlog | agents,backlog | — |

## 3. Screenshots (380x820 side pane, 1280x800 global, 320x820 compact; dark & light)

| File | View | Viewport | Theme | Doc overflow | Els past viewport | Console/Page/CSP/Ext | Bytes | Note |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| verification/screenshots/baseline/agents-380x820-dark.png | agents | 380x820 | dark | no | 0 | 0/0/0/0 | 72317 | hierarchy visible |
| verification/screenshots/baseline/agents-380x820-light.png | agents | 380x820 | light | no | 0 | 0/0/0/0 | 70112 | hierarchy visible |
| verification/screenshots/baseline/agents-1280x800-dark.png | agents | 1280x800 | dark | no | 0 | 0/0/0/0 | 88168 | hierarchy visible |
| verification/screenshots/baseline/agents-1280x800-light.png | agents | 1280x800 | light | no | 0 | 0/0/0/0 | 86558 | hierarchy visible |
| verification/screenshots/baseline/proof-380x820-dark.png | proof | 380x820 | dark | no | 0 | 0/0/0/0 | 53057 | proof via row-click (app_get_agent_proof called) |
| verification/screenshots/baseline/proof-380x820-light.png | proof | 380x820 | light | no | 0 | 0/0/0/0 | 51968 | proof via row-click (app_get_agent_proof called) |
| verification/screenshots/baseline/proof-1280x800-dark.png | proof | 1280x800 | dark | no | 0 | 0/0/0/0 | 153245 | proof via row-click (app_get_agent_proof called) |
| verification/screenshots/baseline/proof-1280x800-light.png | proof | 1280x800 | light | no | 0 | 0/0/0/0 | 153356 | proof via row-click (app_get_agent_proof called) |
| verification/screenshots/baseline/backlog-380x820-dark.png | backlog | 380x820 | dark | no | 0 | 0/0/0/0 | 82415 | backlog list visible |
| verification/screenshots/baseline/backlog-380x820-light.png | backlog | 380x820 | light | no | 0 | 0/0/0/0 | 80256 | backlog list visible |
| verification/screenshots/baseline/backlog-1280x800-dark.png | backlog | 1280x800 | dark | no | 0 | 0/0/0/0 | 122157 | backlog list visible |
| verification/screenshots/baseline/backlog-1280x800-light.png | backlog | 1280x800 | light | no | 0 | 0/0/0/0 | 119542 | backlog list visible |
| verification/screenshots/baseline/policy-380x820-dark.png | policy | 380x820 | dark | no | 0 | 0/0/0/0 | 72317 | policy via none |
| verification/screenshots/baseline/policy-380x820-light.png | policy | 380x820 | light | no | 0 | 0/0/0/0 | 70112 | policy via none |
| verification/screenshots/baseline/policy-1280x800-dark.png | policy | 1280x800 | dark | no | 0 | 0/0/0/0 | 88168 | policy via none |
| verification/screenshots/baseline/policy-1280x800-light.png | policy | 1280x800 | light | no | 0 | 0/0/0/0 | 86558 | policy via none |
| verification/screenshots/baseline/stalls-380x820-dark.png | stalls | 380x820 | dark | no | 0 | 0/0/0/0 | 38208 | stalls via inspect-control |
| verification/screenshots/baseline/stalls-380x820-light.png | stalls | 380x820 | light | no | 0 | 0/0/0/0 | 37331 | stalls via inspect-control |
| verification/screenshots/baseline/stalls-1280x800-dark.png | stalls | 1280x800 | dark | no | 0 | 0/0/0/0 | 104772 | stalls via inspect-control |
| verification/screenshots/baseline/stalls-1280x800-light.png | stalls | 1280x800 | light | no | 0 | 0/0/0/0 | 105209 | stalls via inspect-control |
| verification/screenshots/baseline/composer-380x820-dark.png | composer | 380x820 | dark | no | 0 | 0/0/0/0 | 72317 | composer visible; h=148px controls=9 |
| verification/screenshots/baseline/composer-380x820-light.png | composer | 380x820 | light | no | 0 | 0/0/0/0 | 70112 | composer visible; h=148px controls=9 |
| verification/screenshots/baseline/composer-1280x800-dark.png | composer | 1280x800 | dark | no | 0 | 0/0/0/0 | 88169 | composer visible; h=148px controls=8 |
| verification/screenshots/baseline/composer-1280x800-light.png | composer | 1280x800 | light | no | 0 | 0/0/0/0 | 86558 | composer visible; h=148px controls=8 |
| verification/screenshots/baseline/agents-320x820-dark.png | agents | 320x820 | dark | no | 0 | 0/0/0/0 | 65993 | hierarchy visible |
| verification/screenshots/baseline/agents-320x820-light.png | agents | 320x820 | light | no | 0 | 0/0/0/0 | 63704 | hierarchy visible |
| verification/screenshots/baseline/proof-320x820-dark.png | proof | 320x820 | dark | no | 0 | 0/0/0/0 | 51059 | proof via row-click (app_get_agent_proof called) |
| verification/screenshots/baseline/proof-320x820-light.png | proof | 320x820 | light | no | 0 | 0/0/0/0 | 50158 | proof via row-click (app_get_agent_proof called) |
| verification/screenshots/baseline/backlog-320x820-dark.png | backlog | 320x820 | dark | no | 0 | 0/0/0/0 | 65606 | backlog list visible |
| verification/screenshots/baseline/backlog-320x820-light.png | backlog | 320x820 | light | no | 0 | 0/0/0/0 | 63885 | backlog list visible |
| verification/screenshots/baseline/policy-320x820-dark.png | policy | 320x820 | dark | no | 0 | 0/0/0/0 | 65993 | policy via none |
| verification/screenshots/baseline/policy-320x820-light.png | policy | 320x820 | light | no | 0 | 0/0/0/0 | 63704 | policy via none |
| verification/screenshots/baseline/stalls-320x820-dark.png | stalls | 320x820 | dark | no | 0 | 0/0/0/0 | 37331 | stalls via inspect-control |
| verification/screenshots/baseline/stalls-320x820-light.png | stalls | 320x820 | light | no | 0 | 0/0/0/0 | 36573 | stalls via inspect-control |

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
| policy | dark | 320/320 | 0 | 0 | 0 | — | — | agents |
| policy | light | 320/320 | 0 | 0 | 0 | — | — | agents |
| stalls | dark | 320/320 | 0 | 0 | 0 | — | — | agents,stalls |
| stalls | light | 320/320 | 0 | 0 | 0 | — | — | agents,stalls |

## 6. Opaque sandbox, storage, fonts & external URLs

- Opaque sandbox iframe (`sandbox="allow-scripts"`, origin `http://127.0.0.1:63907`): **FAIL** — rendered=yes, console errors=0, page errors=0, CSP violations=0, external requests=0
- Opaque storage probe: origin=http://127.0.0.1:63907, localStorage accessible=no (SecurityError), OPFS API present=yes (app must not depend on it; opfs calls=0)
- Opaque app probes: fetch=0, xhrOpen=0, webSocket=0, localStorage=0, sessionStorage=0, indexedDB=0, opfs=0, caches=0

| Static scan (dist/app.html) | Value | Note |
| --- | --- | --- |
| External resource references (markup src/href + CSS url()/@import + Google Fonts) | 0 | must be 0 |
| Custom webfont sources (@font-face 0, @import 0, Google Fonts 0) | 0 | 0 expected offline |
| Inert http(s) string literals in JS bundle | 8 | origins: http://[$, http://json-schema.org, https://*.example.com, https://github.com, https://json-schema.org |
| Markup <link> / <script src> / <img> / inline script / style | 0 / 0 / 0 / 1 / 1 | single-file HTML (487 B markup + 23287 B CSS + 338853 B JS) |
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
| agents 380x820 dark | yes | #131314 / #e3e3e3 | 12.5px | 100px | 7 | 25 | 12 (17.2%) | 66 | 24/44 | 3 | 2 | 0 | 54 |
| agents 380x820 light | yes | #ffffff / #1f1f1f | 12.5px | 100px | 7 | 25 | 8 (15.6%) | 66 | 24/44 | 3 | 2 | 0 | 54 |
| agents 1280x800 dark | yes | #131314 / #e3e3e3 | 12.5px | 100px | 7 | 25 | 10 (8.6%) | 67 | 26/44 | 1 | 2 | 0 | 54 |
| agents 1280x800 light | yes | #ffffff / #1f1f1f | 12.5px | 100px | 7 | 25 | 6 (8.1%) | 67 | 26/44 | 1 | 2 | 0 | 54 |
| proof 380x820 dark | yes | #131314 / #e3e3e3 | 12.5px | 100px | 11 | 28 | 15 (19.6%) | 85 | 29/50 | 5 | 2 | 1 | 60 |
| proof 380x820 light | yes | #ffffff / #1f1f1f | 12.5px | 100px | 11 | 28 | 10 (17.5%) | 85 | 29/50 | 5 | 2 | 1 | 60 |
| proof 1280x800 dark | yes | #131314 / #e3e3e3 | 12.5px | 100px | 11 | 28 | 13 (9.3%) | 86 | 31/50 | 3 | 2 | 1 | 60 |
| proof 1280x800 light | yes | #ffffff / #1f1f1f | 12.5px | 100px | 11 | 28 | 8 (8.6%) | 86 | 31/50 | 3 | 2 | 1 | 60 |
| backlog 380x820 dark | yes | #131314 / #e3e3e3 | 12.5px | 100px | 5 | 42 | 7 (2.6%) | 98 | 42/72 | 7 | 1 | 0 | 75 |
| backlog 380x820 light | yes | #ffffff / #1f1f1f | 12.5px | 100px | 5 | 42 | 5 (1.7%) | 98 | 42/72 | 7 | 1 | 0 | 75 |
| backlog 1280x800 dark | yes | #131314 / #e3e3e3 | 12.5px | 100px | 5 | 42 | 3 (0.5%) | 94 | 43/67 | 1 | 1 | 0 | 70 |
| backlog 1280x800 light | yes | #ffffff / #1f1f1f | 12.5px | 100px | 5 | 42 | 1 (0.2%) | 94 | 43/67 | 1 | 1 | 0 | 70 |
| policy 380x820 dark | yes | #131314 / #e3e3e3 | 12.5px | 100px | 7 | 25 | 12 (17.2%) | 66 | 24/44 | 3 | 2 | 0 | 54 |
| policy 380x820 light | yes | #ffffff / #1f1f1f | 12.5px | 100px | 7 | 25 | 8 (15.6%) | 66 | 24/44 | 3 | 2 | 0 | 54 |
| policy 1280x800 dark | yes | #131314 / #e3e3e3 | 12.5px | 100px | 7 | 25 | 10 (8.6%) | 67 | 26/44 | 1 | 2 | 0 | 54 |
| policy 1280x800 light | yes | #ffffff / #1f1f1f | 12.5px | 100px | 7 | 25 | 6 (8.1%) | 67 | 26/44 | 1 | 2 | 0 | 54 |
| stalls 380x820 dark | yes | #131314 / #e3e3e3 | 12.5px | 100px | 8 | 26 | 17 (21.3%) | 74 | 26/43 | 5 | 2 | 1 | 51 |
| stalls 380x820 light | yes | #ffffff / #1f1f1f | 12.5px | 100px | 8 | 26 | 14 (20.1%) | 74 | 26/43 | 5 | 2 | 1 | 51 |
| stalls 1280x800 dark | yes | #131314 / #e3e3e3 | 12.5px | 100px | 8 | 26 | 14 (9.6%) | 75 | 29/43 | 2 | 2 | 1 | 51 |
| stalls 1280x800 light | yes | #ffffff / #1f1f1f | 12.5px | 100px | 8 | 26 | 11 (9.2%) | 75 | 29/43 | 2 | 2 | 1 | 51 |
| composer 380x820 dark | yes | #131314 / #e3e3e3 | 12.5px | 100px | 7 | 25 | 12 (17.2%) | 66 | 24/44 | 3 | 2 | 0 | 54 |
| composer 380x820 light | yes | #ffffff / #1f1f1f | 12.5px | 100px | 7 | 25 | 8 (15.6%) | 66 | 24/44 | 3 | 2 | 0 | 54 |
| composer 1280x800 dark | yes | #131314 / #e3e3e3 | 12.5px | 100px | 7 | 25 | 10 (8.6%) | 67 | 26/44 | 1 | 2 | 0 | 54 |
| composer 1280x800 light | yes | #ffffff / #1f1f1f | 12.5px | 100px | 7 | 25 | 6 (8.1%) | 67 | 26/44 | 1 | 2 | 0 | 54 |

Agents 380x820 dark computed details:
- Font sizes: 10.5px ×47, 10px ×19, 12px ×6, 12.5px ×2, 11.5px ×1
- Radii: 6px ×36, 999px ×19, 4px ×10, 50px ×6
- Body background `#131314` vs host `#131314`; body text `#e3e3e3` vs host `#e3e3e3`.
- Light theme body background `#ffffff` vs host `#ffffff` (theme applied=yes).
- Worst across core scenarios: bordered cards 11 (proof 380x820 dark), pills 42, chromatic surfaces 17 (21.3% of viewport), sub-11px text 98, outlined button ratio 0.674, header 100px, interactive controls 75.

Chromatic surfaces sampled (agents 380 dark): `span.gobp-badge-offline` #0f5223 45x20, `div.gobp-stall-banner` #601410 360x108, `button.gobp-btn.xs.primary` #a8c7fa 151x21, `span.oma-badge.oma-unregistered` #601410 76x18, `span.oma-badge.oma-oma-registered` #0f5223 92x18, `span.oma-badge.oma-oma-registered` #0f5223 66x18, `span.oma-badge.oma-unregistered` #601410 51x18, `button.gobp-btn.xs.danger` #601410 46x21

Bordered card samples (agents 380 dark): `div.gobp-stall-banner` 360x108, `div.gobp-node-card` 360x55, `div.gobp-node-card` 339x78, `div.gobp-node-card.stalled` 318x55, `div.gobp-node-card.human-gate` 318x77, `div.gobp-node-card` 318x55

Visible button labels (agents 1280 dark): `?`, `Refresh`, `Orchestrators 6`, `Backlog 5`, `×`, `Copy Recovery Directive`, `Queue in Backlog`, `Inspect 12 Modes`, `All (6)`, `Running (3)`, `Idle (2)`, `Killed (1)`, `Stalled (2)`, `⚠ Warnings (1)`, `▾`, `Release Coordinator 11111111`, `Target`, `Note`, `▾`, `Frontier QA Orchestrator 22222222`, `Target`, `Note`, `Test Suite Worker 33333333`, `Debug`

### 7.3 Findings — what still looks non-native (computed evidence)

- **[ALIGNED · theming]** Host theme variables + data-theme applied correctly in every core scenario (body background matches host --color-background-primary).
- **[HIGH · surfaces]** Boxed card containers still used (11 at proof 380x820 dark). Antigravity reference uses flat borderless rows with hairline separators only. — div.gobp-stall-banner ("2 stalled (1 auto-recovera") bg #601410 360x108; div.gobp-node-card ("▾ Release Coordinator 1111") bg #1e1f20 360x55; div.gobp-node-card ("▾ Frontier QA Orchestrator") bg #1e1f20 339x78; div.gobp-node-card.selected.stalled ("· Test Suite Worker 333333") 318x55
- **[HIGH · badges]** Pill-shaped badges/chips still present (42 at backlog 380x820 dark). Reference shows plain text counts and section labels, not pills. — span.gobp-badge-offline ("Offline"); span.gobp-count-chip ("6"); span.gobp-count-chip ("5"); button.gobp-pill.gobp-pill-btn ("All")
- **[HIGH · color]** Chromatic (saturated) status surfaces still present: 17 elements covering 21.3% of the viewport (stalls 380x820 dark). Reference is monochrome apart from a tiny icon accent. — span.gobp-badge-offline ("Offline") bg #0f5223 45x20; div.gobp-stall-banner ("2 stalled (1 auto-recovera") bg #601410 360x108; button.gobp-btn.xs.primary ("Spawn Recovery + Debugger") bg #a8c7fa 151x21; span.oma-badge.oma-unregistered ("1 unregistered") bg #601410 76x18; span.oma-badge.oma-oma-registered ("oma-orchestrator") bg #0f5223 92x18
- **[HIGH · typography]** Dense sub-11px typography: 98 text elements below 11px (backlog 380x820 dark). Reference body/list text is ~13-14px. — font sizes: 10.5px x87, 10px x11, 12.5px x7, 11.5px x6, 13px x1
- **[MEDIUM · controls]** Outlined-button density: 67% of buttons draw a border (stalls 1280x800 dark); native surfaces favor borderless icon rows + overflow menu. — 29/43 buttons outlined; sample labels: ?, Refresh, Orchestrators 6, Backlog 5, ×, Copy Recovery Directive, Queue in Backlog, Inspect 12 Modes, All (6), Running (3), Idle (2), Killed (1)
- **[MEDIUM · controls]** Filled accent buttons: 7 chromatic button(s) (backlog 380x820 dark); reference has no colored primary buttons. — button.gobp-btn.primary ("+ New Item") bg #a8c7fa; button.gobp-btn.xs.primary ("Send") bg #a8c7fa; button.gobp-btn.xs.primary ("Send") bg #a8c7fa; button.gobp-btn.xs.primary ("Resend") bg #a8c7fa
- **[LOW · controls]** Native <select> chrome visible (2 at agents 380x820 dark); reference uses custom menu rows/popovers.
- **[LOW · chrome]** Header chrome is tall and dense (100px at agents 380x820 dark); reference keeps a slim top row.
- **[LOW · elevation]** 1 element(s) use box-shadow (proof 380x820 dark); expected only on transient popovers/drawers. — div.gobp-drawer
- **[HIGH · overflow-menu]** No overflow / kebab menu reachable. Secondary actions remain exposed inline instead of behind a native Antigravity-style popover menu. — visible controls tried: ?, Refresh, Orchestrators 6, Backlog 5, Spawn Recovery + Debugger, Queue in Backlog, Inspect 12 Modes, All (6), Running (3), Idle (2), Killed (1), Stalled (2), ⚠ Warnings (1), ▾
- **[MEDIUM · composer]** Composer is a large always-visible multi-control dock (148px tall, 9 controls: /oma-orchestration, /reply-agent, Plain, + Spawn New, Send, Save Draft, Hold Note, Attach). Native reference favors a compact input/button that expands on demand. — container section.gobp-composer bg #1e1f20 border-top 1px solid #444746; field textarea.gobp-textarea font 12px
- **[ALIGNED · overflow]** No horizontal document overflow or elements past the viewport in any scenario (380/1280/320, dark/light).

## 8. Overflow menu & composer measurements

- Overflow 380x820 dark: **not reachable** — attempts: click-overflow-trigger(-) → click-agent-row(Test Suite Worker 33333333) → click-overflow-trigger(-); no screenshot emitted.
- Overflow 380x820 light: **not reachable** — attempts: click-overflow-trigger(-) → click-agent-row(Test Suite Worker 33333333) → click-overflow-trigger(-); no screenshot emitted.
- Overflow 1280x800 dark: **not reachable** — attempts: click-overflow-trigger(-) → click-agent-row(Test Suite Worker 33333333) → click-overflow-trigger(-); no screenshot emitted.
- Composer 380x820 dark: visible, field `textarea.gobp-textarea` (font 12px, height 50px), container `section.gobp-composer` height 148px, bg #1e1f20, border-top 1px solid #444746, controls 9 [/oma-orchestration, /reply-agent, Plain, + Spawn New, Send, Save Draft, Hold Note, Attach, Copy]; steps: focus-composer-field; shot `verification/screenshots/baseline/composer-380x820-dark.png`
- Composer 380x820 light: visible, field `textarea.gobp-textarea` (font 12px, height 50px), container `section.gobp-composer` height 148px, bg #f8f9fa, border-top 1px solid #c4c7c5, controls 9 [/oma-orchestration, /reply-agent, Plain, + Spawn New, Send, Save Draft, Hold Note, Attach, Copy]; steps: focus-composer-field; shot `verification/screenshots/baseline/composer-380x820-light.png`
- Composer 1280x800 dark: visible, field `textarea.gobp-textarea` (font 12px, height 50px), container `section.gobp-composer` height 148px, bg #1e1f20, border-top 1px solid #444746, controls 8 [/oma-orchestration, /reply-agent, Plain, + Spawn New, Copy Prompt, Save Draft, Hold Note, Attach]; steps: focus-composer-field; shot `verification/screenshots/baseline/composer-1280x800-dark.png`
- Composer 1280x800 light: visible, field `textarea.gobp-textarea` (font 12px, height 50px), container `section.gobp-composer` height 148px, bg #f8f9fa, border-top 1px solid #c4c7c5, controls 8 [/oma-orchestration, /reply-agent, Plain, + Spawn New, Copy Prompt, Save Draft, Hold Note, Attach]; steps: focus-composer-field; shot `verification/screenshots/baseline/composer-1280x800-light.png`

## 9. Artifacts & rerun

- Screenshots: verification/screenshots/baseline/*.png (34 files, 2556 KiB)
- Machine-readable report: `verification/report-baseline.json` (plus copy at verification/report.json)
- Rerun: `bun verification/verify-ui.mjs`; baseline snapshot: `bun verification/verify-ui.mjs --baseline`
- No Antigravity host or network needed: the harness serves dist/app.html from a local 127.0.0.1 HTTP server with strict CSP and emulates the host over postMessage.
