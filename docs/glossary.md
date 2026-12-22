# Glossary — locked terminology

Canonical terms for Moore Automata documentation, UI, and issues. See also [README](../README.md), [architecture](architecture-hollow-opencode-c4.md), [release strategy](release-strategy.md), and [core objects](../wiki/Core-Objects-and-Computational-Theory.md).

## Workspace and hierarchy

- **Zero-Chat Graph-Replaces-Chat Layout (`#125`)** — Moore Automata has **no chat feed and no message composer**. The **Moore Graph** (`#canvas-panel`, `GET /?embed=canvas-stage` or `GET /?panels=1`) replaces **100% of OpenCode's main chat space** (`flex: 1 1 0%` alongside the right Side Panel; `100%` in `1-Panel` mode), while secondary tools (`Spec & API`, `OMC Parity`, `Hooks & BP`, `CDP X-Ray`, `Harnesses`, `Spec & Builder`, `Breakpoints & Gates`, `Forks & Images`, `Cost/Quals`, `.co` Colang `#107`, and sibling `Orchestrators & Backlog`) sit inside the collapsible right **Side Panel** (`340–380px`).
- **Thread** — a zero-context container of `linked_projects` shown as top horizontal tabs inline in the single top bar. A Thread carries no messages, prompts, or model tokens; switching Threads updates the active C4 ownership context.
- **Session** — an orchestrator or agent node inside the C4 hierarchy (`Context > Harness > Thread > Depth-0 Session > Subagent > Automaton > State`); live multi-agent message threads belong in the sibling `orchestrators-backlog` panel, not in the Moore Automata graph workspace.
- **C4 abstractions vs zoom layers** — the model has **4 C4 abstractions** (Context, Container, Component, Code) mapped across **7 operational zoom layers**: `Context > Harness > Thread (linked_projects) > Depth-0 Session (Orchestrator) > Subagent (1..N) > Automaton > State`.

## Formal model

- **Moore 6-tuple** — `(Q, Σ, Γ, δ, λ, q0)`: states `Q`, input alphabet `Σ`, output alphabet `Γ`, transition function `δ : Q × Σ -> Q`, output function `λ : Q -> Γ`, and initial state `q0`. The output `λ(q)` depends only on the present state.
- **Extended Moore (`M_ext`)** — `M_ext = (Q, Σ, Γ, δ, λ, q0, F, B)`: the runtime authoring extension adding optional accepting states `F`, guards, and breakpoint tools `B`.
- **Determinism** — for `machineKind` in `["moore", "mealy", "dfa"]`, `validateStructuredDefinition()` rejects duplicate `(from, event)` keys without distinct guards and rejects identical `(from, event, guard)` triples.
- **Liveness split** — `deadlockFree` is `sinkStates.length === 0` (reachable deadlock sinks); `allReachable` is `unreachableStates.length === 0` (dead-code states). `unreachableStates` and `sinkStates` remain exposed separately.
- **Core objects** — 77 objects across 9 computational models in `CORE_OBJECTS`; `CORE_OBJECTS[i].models` and `COMPUTATIONAL_MODELS[j].coreObjects` are strictly bidirectional (`includes` holds in both directions).

## Quals, shell, and UI marks

- **Quals** — strictly the 3 axes from `QUAL_CATALOG`: `objective-quality`, `time-to-delivery`, and `cost`. No fourth axis exists; always write **Quals**.
- **Hollow OpenCode 1–2 Panel Shell** — the default web host at `http://127.0.0.1:4129/`: `data-shell="hollow"`, `?panels=1|2`, `?legacy=1`, warm parchment `#F5F2EB` light and `#161513` dark study. Legacy golden UI (`canvas-svg.js`, `styles.css:1-691`, `renderMooreTables()`) stays byte-identical; hollow chrome is additive (`hollow-shell.css`, `hollow-canvas.js`, `hollow-shell.js` at `/assets/*`).
- **Plugins Autism puzzle-piece icon** — the single Plugins affordance in the top bar uses the Autism puzzle-piece icon.
- **Subtle harness marks vs `G/A/C/O/M` companion branch** — default/main uses quiet paper-pencil harness-native SVG icons; the drawn `G`, `A`, `C`, `O`, `M` letter badges live on the PR `#89` companion branch (`dev-feat-harness-badge-letters`, issue `#77`) and are optional.
- **No PinchTab for E2E; no ElevenLabs** — end-to-end QA uses standalone local Chrome via Playwright Core; PinchTab is never used for E2E, and ElevenLabs is not used anywhere.
