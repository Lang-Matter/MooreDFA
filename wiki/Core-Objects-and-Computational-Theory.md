# Core Objects and Computational Theory

Moore Automata is a language, framework and IDE built on classical computational theory. The canonical object
catalog lives in `packages/core-model/src/core-objects.ts` and is served at `GET /api/moore/core-objects`.
This page summarizes the vocabulary; the full data is in `GET /api/moore/core-objects` and the locked terms are in
`docs/glossary.md`.

## Naming priority

1. **Computational theory first** — every object's `name` is its classical name and function (State, Initial
   State, Accepting State, Transition Function δ, Alphabet Σ, State Output λ, Tape, Read/Write Head, Stack,
   Nonterminal, Production Rule, …).
2. **Oh My X second** — when Oh My Open Claude / Oh My Open Agent / Oh My Open Claude Desktop use a close
   representation, that becomes the generic option (OMC autopilot phases, `statechart` skill, verdicts/QAStatus;
   OMA semantic event kinds `workflow.phase`, `gate.passed`/`gate.failed`, `blocker.raised`, `decision.*`,
   `skill.evolution.*`; OMX `current_phase` / `lifecycle_outcome`).
3. **Most-used across tools third** — remaining aliases (`session`, `subagent`, `parentID`, `approval_policy`,
   `PreToolUse`, `thread`, `mailbox`, …).

`aliases` carries the non-theory terms; `harnessTerms` maps the terms each harness family actually exposes.

## Computational models and their core objects

| Model | Core objects (theory order) |
|---|---|
| **DFA** — Deterministic Finite Automaton | machine, state, alphabet, input-symbol, transition-function, initial-state, accepting-state, reject-state, word, language, run, subset-construction |
| **NFA** — Nondeterministic Finite Automaton | DFA objects + epsilon-transition, epsilon-closure, subset-construction (with rejecting state) |
| **Moore Machine** | machine, state, alphabet, input-symbol, output-alphabet, transition-function, state-output, initial-state, accepting-state, reject-state, word, run, configuration |
| **Mealy Machine** | machine, state, alphabet, input-symbol, output-alphabet, transition-function, transition-output, initial-state, run |
| **Statechart** (Harel/UML/SCXML) | machine, state, composite-state, statechart-region, initial-pseudo-state, final-state, history-state, choice-junction, fork-join, transition, event, guard, action, entry-action, exit-action, state-output, configuration, run |
| **Turing Machine** | machine, state, tape, tape-cell, tape-alphabet, blank-symbol, alphabet, input-symbol, read-write-head, head-direction (L/R/S), transition-function, initial-state, halting-state, configuration, configuration-rule, run |
| **Pushdown Automaton** | machine, state, stack, stack-alphabet, stack-operation (push/pop/noop), alphabet, input-symbol, epsilon-transition, transition-function, initial-state, accepting-state, configuration, configuration-rule, run |
| **Formal Grammar** (Chomsky) | grammar, nonterminal, terminal, production-rule, start-symbol, derivation, parse-tree, regular-grammar, chomsky-type (type-0..type-3), language |
| **Natural Language Grammar** | grammar, lexicon, terminal, part-of-speech, phrase, clause, sentence, production-rule, parse-tree, word |

The Moore and Mealy models use the canonical 6-tuple `(Q, Σ, Γ, δ, λ, q0)`; runtime authoring extends Moore with optional accepting states `F`, guards, and breakpoint tools `B`: `M_ext = (Q, Σ, Γ, δ, λ, q0, F, B)`. The catalog now has 77 core objects and `CORE_OBJECTS[i].models` is strictly bidirectional with `COMPUTATIONAL_MODELS[j].coreObjects` across all 9 models.

### Enumerated theory values

- Head direction: `L`, `R`, `S`
- Stack operation: `push`, `pop`, `noop`
- Chomsky type: `type-0`, `type-1`, `type-2`, `type-3`

## Agentic / harness objects (mapped to the same theory)

`session`, `agent`, `subagent`, `parent-child-relation`, `sibling-relation`, `role`, `thread`, `message`, `mailbox`,
`direction` (`parent`, `child`, `sibling`, `self`, `broadcast`), `gate`, `condition`, `breakpoint`, `tool`
(`Bash`, `Edit`, `Write`, `Read`, `MultiEdit`, `Glob`, `Grep`, `Task`, `WebFetch`, `WebSearch`, `Skill`, `MCP`),
`hook`, `skill`, `task`, `workspace`, `input`, `output`, `iteration-loop`, and `configuration`
(snapshot/checkpoint). `role` values: `orchestrator`, `root`, `planner`, `executor`, `worker`, `researcher`,
`reviewer`, `verifier`, `validator`, `qa`. `action` values: `allow`, `pause`, `deny`, `mutate`, `block`, `warn`.
`message` values: `prompt`, `result`, `handoff`, `status`, `blocker`, `decision`, `error`.

## Harness capability mapping

`GET /api/moore/harness-capabilities` returns 8 supported-family profiles and 15 unsupported harnesses. Each
discovery entry from `GET /api/harnesses/discover` also carries a compact `capabilities` object. Features mapped per
family: roles, gates, conditions, input, output, sessions, agents, subagents, parentChild, siblings, messaging,
direction.

| Family (representative harness id) | Roles | Gates | Sessions / Agents / Subagents | Parent/Child, Siblings | Messaging / Direction | Key objects |
|---|---|---|---|---|---|---|
| Oh My Open Agent (`oh-my-openagent`) | orchestrator, worker, reviewer | `gate.passed`/`gate.failed`, hooks | session.created/ended/storage; agent/subagent | parent/child; sibling | thread messages/handoffs; parent, child, sibling | OMA semantic event kinds (`workflow.phase`, `blocker.raised`, `decision.*`, `skill.evolution.*`) |
| Oh My Open Claude (`oh-my-claudecode`) | architect, analyst, executor, qa, validator, orchestrator | validation verdicts APPROVED/REJECTED/NEEDS_FIX; QA gate | session-scoped state; agent/autopilot phases; subagent/team teammate | orchestrator→subagent; team teammates | team mailbox/messages; upward, downward, lateral, broadcast | Autopilot phases expansion/planning/execution/ralplan/ralph/qa/validation/complete/failed; statechart skill; `pause Bash/Edit` |
| Oh My Open Claude Desktop (`oh-my-openagent-desktop`) | orchestrator, subagent, reviewer | review gate, attach confirmation | threads; orchestrator agent / subagent thread | parent/child threads; sibling threads | thread messages; parent, child, sibling | Rune side-panel thread surface |
| Oh My Codex (`oh-my-codex`) | orchestrator, worker, reviewer | approval policy, review gate, transition rules | session-scoped mode state; mode/worker/team member | orchestrator→worker; team members | team mailbox; parent, child, sibling, broadcast | `current_phase`, `lifecycle_outcome`, `run_outcome`, mode state JSON |
| Claude Code (`claude-code-tui`/`claude-gui`) | main agent, subagent | permission allow/deny/ask, Pre/PostToolUse hooks, canUseTool | session_id/--resume/transcripts; main agent/subagent (Task) | parent session→subagent; parallel tasks | control_request/response; parent, child, sibling | PreToolUse, PostToolUse, SubagentStart/Stop, Stop, SessionStart |
| Codex (`codex-tui`/`codex-gui`) | agent | approval_policy, sandbox_mode, native hooks | thread/rollout JSONL; agent/subagent | parent thread; parallel threads | app-server JSON-RPC; parent, child, broadcast | turns, response items, notifications |
| OpenCode (`opencode-*`) | build, plan, custom agent | permissions, tool.execute.before/after | session, parentID child sessions, session.idle/error; agent/task subagent | parentID; sibling sessions | messages, plugin hooks; parent, child | session events, MCP tools, skills, todos |
| Antigravity (`antigravity-gui`/`antigravity-tui`) | orchestrator, subagent, validator | permission, review gate | conversation/cascade; agent/subagent | parent orchestrator→child; peer agents | orchestrator messages; parent, child, sibling | conversations, hooks, MCP tools |

Sources inspected for OMC/OMA/OMX mappings: `omc-private-fork/src/hooks/autopilot/types.ts` (AutopilotPhase,
QAStatus, ValidationVerdict), `omc-private-fork/skills/statechart/SKILL.md`, `oma-private-fork/.agents/hooks/core/
state-core.ts` (`SEMANTIC_EVENT_KINDS`), `omx-private-fork/docs/STATE_MODEL.md`.

## How the object model is used

- **Authoring options** — `GET /api/moore/options` derives its finite catalogs from the object values (roles,
  directions, tools, state/action/message kinds) plus core-model catalogs and stored automata. See
  [SCXML and Definitions](SCXML-and-Definitions).
- **Editor naming** — UI labels follow theory first, then Oh My X, then common tool terms.
- **Harness capabilities** — the Rune panel Harnesses tab shows each supported harness's mapped core object count,
  roles and gates; unsupported harnesses show `Capabilities: unavailable (no adapter)`.
- **Agents/integrators** — read `GET /api/moore/core-objects` and `GET /api/moore/harness-capabilities` to build
  adapters (for example mapping OMA `gate.passed` to a transition event or OMC autopilot phases to states).
