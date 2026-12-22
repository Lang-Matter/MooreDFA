# SCXML and Definitions

This page covers how machines are defined: curated presets, the enumerated (no free-field) structured builder,
W3C SCXML import/export, and the finite option sets behind them.

## Rule: no free-field state-machine inputs

The user is always restricted to what is available, located and prepopulated when defining/manipulating state
machines. Every state-machine control in the Cockpit and Rune panel is a select/chip/button, and the server
enforces the same catalogs:

- `GET /api/moore/options` — `machineKinds`, `stateKinds`, `events`, `guards`, `outputs` (including
  `pause:<Tool>`), `transitionActions`, `breakpointTools`, `roles`, `directions`, `messageKinds`,
  `stateNameCandidates`, `automatonNameCandidates`, `breakpointToolPatterns`, `breakpointReasons`, `hookEvents`,
  `hookCommands`, `hookPayloads`, `harnesses`, `coreObjectIds`. Existing automaton names/state ids/events/guards/
  outputs are merged in, so any stored machine can be edited.
- `POST /api/automaton/compile-definition` validates every value against those sets and rejects free-form names,
  ids, kinds, outputs, events, guards, actions and tools with HTTP 400 + `errors[]`.
- Search/filter fields (command palette search, OMC subsystem filter) are navigation only.

The only non-select import path is the structured **SCXML document** (a file/schema import, not a UI text field).

## Presets

Built-in and OMC presets available from the Cockpit chips/cards, the OMC Parity tab, and
`POST /api/omc/load-preset` / reverse verb `preset.load`:

| Preset id | Name | Notes |
|---|---|---|
| `moore-machine-b` | Moore Machine B (1956 Classic) | 4 states `Q1..Q4`, starts at `Q4`, accepts `Q4`, inputs `0`/`1` (`moore-machine-b-1956` alias accepted) |
| `omc-ralph-classic` | OMC Ralph Verified Loop | Bash/Edit pause breakpoints |
| `omc-team-pipeline` | OMC Team Staged Pipeline | plan → prd → exec → verify → fix |
| `omc-factory-frontier` | OMC Factory Map-Frontier | map-frontier ingest, fan-out, watchdog, archive |
| `omc-autopilot` | OMC Autopilot Autonomous Build | idea-to-PR cycle with architect sign-off |
| `omc-ultraqa` | OMC UltraQA Hardening Cycle | test → diagnose → fix → CDP X-Ray convergence |
| `claude-stream-stepper` | Claude Code Stream-JSON Stepper | low-level `control_request(can_use_tool)` flow |

Presets compile via the natural-language compiler and mirror state `breakpointTools` into live breakpoint rules.

## Structured definition (enumerated, server-validated)

Normalized definition shape (as returned/accepted by `compile-definition`):

```json
{
  "name": "Structured Moore Machine",
  "machineKind": "moore",
  "initialState": "Q1",
  "states": [
    { "id": "Q1", "kind": "initial", "output": "0", "label": "Q1", "description": "Automaton state Q1", "breakpointTools": [] },
    { "id": "Q2", "kind": "accept", "output": "1", "label": "Q2", "description": "Automaton state Q2", "breakpointTools": [] }
  ],
  "transitions": [
    { "from": "Q1", "to": "Q2", "event": "0", "breakpoint": false }
  ]
}
```

Validation rules (`packages/core-model/src/options.ts` → `validateStructuredDefinition`):

- `states` non-empty (max 256), unique uppercase slug ids (`A-Z`, `0-9`, `_`), ids from `stateNameCandidates`
  (existing stored ids plus catalog names such as `Q1..Q12`, `IDLE`, `PLAN`, `EXECUTE`, `VERIFY`, …).
- `kind` ∈ `initial | normal | gate | accept | error` (first state defaults to `initial`; accept defaults output `1`).
- `output` ∈ enumerated outputs (`0`, `1`, `true`, `false`, `idle`, `active`, `done`, `complete`, `failed`,
  `blocked`, `paused`, `approved`, `rejected`, `needs_fix`, `passing`, `failing`, `pending`, `allow`, `deny`,
  `pause`, and `pause:<Tool>` for each breakpoint tool).
- `transition.from`/`to` must reference defined states; `event` ∈ enumerated events (includes binary `0`/`1`,
  `prompt`, `advance`, `complete`, `tests_pass`, `tests_fail`, OMC/OMA event terms, …); optional `guard` ∈ guards
  (`tests_ok`, `build_ok`, `lint_ok`, `qa_passed`, `principal_pass`, `user_approved`, `plan_approved`,
  `permission_granted`, `within_budget`, `retry_limit_reached`, `role_is_orchestrator`, `direction_parent`,
  `gate_passed`, `gate_failed`, …); optional `action` ∈ `allow | pause | deny | mutate | block | warn`; `pause` action
  sets `breakpoint: true`.
- `name` ∈ `automatonNameCandidates` (existing automaton names, preset names, `Structured Moore Machine`,
  `SCXML Moore Machine`, …) or omitted (defaults to the first candidate).
- `machineKind` ∈ `machineKinds` (`dfa`, `nfa`, `moore`, `mealy`, `statechart`, `turing`, `pda`, `grammar`,
  `natural-language`).

Example:

```bash
curl -s -X POST http://127.0.0.1:4129/api/automaton/compile-definition \
  -H "content-type: application/json" -H "origin: http://127.0.0.1:4132" \
  -d '{"name":"Structured Moore Machine","machineKind":"moore","states":[{"id":"Q1","kind":"initial","output":"0"},{"id":"Q2","kind":"accept","output":"1"}],"transitions":[{"from":"Q1","to":"Q2","event":"0"}]}'
```

Free-form values return 400:

```json
{ "ok": false, "error": "Definition is not in the enumerated options", "errors": ["name … is not in the enumerated automatonNameCandidates", "…"] }
```

Determinism is enforced for `machineKind` in `moore`, `mealy`, and `dfa`: duplicate `(from, event)` transitions without distinct guards are rejected, identical `(from, event, guard)` triples are rejected, and `structuredDefinitionToNaturalLanguage()` preserves `λ(q)` output clauses (`State <ID> outputs <output>.`), transition actions/breakpoints, and gate/error kinds.

## State chart XML (SCXML) — chosen definition format

Top three researched:

| Rank | Format | Owner | Representation | Chosen |
|---|---|---|---|---|
| 1 | **SCXML** | W3C Recommendation | XML: `<scxml>`, `<state>`, `<final>`, `<parallel>`, `<history>`, `<transition event cond target>`, `<onentry>/<onexit>`, `<datamodel>` | **Yes** |
| 2 | XState v5 machine config | Stately (MIT) | JS/TS/JSON states/on/guards/actions/invoke/context | No |
| 3 | Amazon States Language (ASL) | AWS | JSON StartAt/States/Type/Next/End | No |

Sources: https://www.w3.org/TR/scxml/ · https://stately.ai/docs/machines · https://xstate.js.org/ · https://docs.aws.amazon.com/step-functions/latest/dg/concepts-amazon-states-language.html · https://www.jflap.org/ · https://www.openfst.org/

Honorable mentions: JFLAP `.jff`, OpenFST text format.

Why SCXML: vendor-neutral W3C standard with formal statechart semantics (events, guards, entry/exit actions,
parallel regions, history); extensible with a small `moore:` namespace for Moore outputs/kinds/breakpoint tools;
open-source engines exist (Apache Commons SCXML, Sismic, scxml.js, Qt SCXML); XML is schema-validatable and
diffable; XState/ASL conversion remains possible later.

### Moore mapping and extension namespace

Namespaces: standard `http://www.w3.org/2005/07/scxml`, Moore `https://agentic-resources.dev/ns/moore`.

| SCXML | Moore definition / automaton |
|---|---|
| `<scxml initial="X" moore:name moore:machineKind>` | `initialState`, `name`, `machineKind` |
| `<state id="X" moore:kind moore:output moore:breakpointTools moore:label moore:description>` | state node (`kind`, `output`, `breakpointTools`, label/description) |
| `<final id="X" moore:output>` | accepting state (`kind:"accept"`, default output `1`) |
| `<transition event="e" target="T" cond="g" moore:action moore:breakpoint>` | transition `from/to/event/guard/action/breakpoint` |
| eventless `<transition target>` | event `advance` |
| `<onentry><assign location="output" expr="…"/></onentry>` | state `output` |
| nested `<state>` / `<initial><transition target>` | flattened `PARENT_CHILD` ids, resolved targets |
| `<parallel>`, `<history>` | child states (history description recorded) |

Extension attributes: `moore:name`, `moore:machineKind`, `moore:kind`, `moore:output`, `moore:label`,
`moore:description`, `moore:breakpointTools` (comma-separated), `moore:action`, `moore:breakpoint`.

### Example SCXML (`packages/debugger/debugger-service/examples/moore-agent-loop.scxml`)

```xml
<?xml version="1.0" encoding="UTF-8"?>
<scxml xmlns="http://www.w3.org/2005/07/scxml" xmlns:moore="https://agentic-resources.dev/ns/moore"
       version="1.0" initial="IDLE" moore:name="SCXML Agent Loop" moore:machineKind="moore">
  <state id="IDLE" moore:kind="initial" moore:output="0" moore:description="Waiting for a prompt">
    <transition event="prompt" target="PLAN" />
  </state>
  <state id="PLAN" moore:kind="normal" moore:output="1" moore:description="Planning the work">
    <transition event="plan_approved" target="EXECUTE" cond="plan_approved" />
  </state>
  <state id="EXECUTE" moore:kind="gate" moore:output="pause:Bash" moore:breakpointTools="Bash,Edit">
    <transition event="slice_complete" target="VERIFY" />
  </state>
  <state id="VERIFY" moore:kind="normal" moore:output="1">
    <transition event="tests_pass" target="DONE" cond="tests_ok" />
    <transition event="tests_fail" target="EXECUTE" cond="has_error" moore:action="mutate" />
  </state>
  <final id="DONE" moore:output="1" />
</scxml>
```

### SCXML API usage

```bash
# Validate + parse only (dryRun), or compile + save (omit dryRun)
curl -s -X POST http://127.0.0.1:4129/api/automaton/compile-scxml \
  -H "content-type: application/json" -H "origin: http://127.0.0.1:4132" \
  -d "$(bun -e 'console.log(JSON.stringify({scxml: await Bun.file("packages/debugger/debugger-service/examples/moore-agent-loop.scxml").text(), dryRun: true}))')"

# Export any automaton as SCXML (JSON or raw XML attachment)
curl -s http://127.0.0.1:4129/api/automaton/<automatonId>/export.scxml
curl -s "http://127.0.0.1:4129/api/automaton/<automatonId>/export.scxml?raw=1"

# Format research payload
curl -s http://127.0.0.1:4129/api/moore/definition-formats
```

The SCXML compiler produces the same `CompiledAutomaton` shape (states, transitions, Mermaid, liveness, step
frames) as the natural-language compiler, so SCXML machines are steppable, forkable and exportable like any other.

## Where authoring lives in the UI

- **Cockpit**: automaton-name select + preset chips + structured builder (machine kind / state candidate / kind /
  output / Add State / from / to / event / guard / Add Transition) + **Compile Automaton**; toolbar **+ Add State**
  dialog and **Connect Edge** dialog use selects; Shift+click a transition-table cell cycles the target (rewrites
  the structured definition and recompiles).
- **Rune panel Builder tab**: automaton name, machine kind, state select/kind/output + **Add State**, from/to/event/
  guard/action + **Add Transition**; compiles through `compile-definition`.
- **SCXML import/export** is API-only today (no file-picker control in the UI yet).

## Underlying option sources

`packages/core-model/src/options.ts` defines the base catalogs; `buildOptionsFromStore` merges current automata
(names, state ids, state kinds, events, guards, outputs) so existing machines stay editable. See
[Core Objects and Computational Theory](Core-Objects-and-Computational-Theory) for the vocabulary behind the
options.
