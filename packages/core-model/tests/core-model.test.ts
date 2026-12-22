import { describe, expect, test } from "bun:test";
import {
  COMPUTATIONAL_MODELS,
  CORE_OBJECTS,
  CORE_OBJECTS_BY_ID,
  DEFAULT_QUAL_ID,
  HARNESS_KIND_CATALOG,
  HARNESS_KINDS,
  LABEL_COMPACTNESS_BUDGETS,
  PLUGINS_ICON_CONTRACT,
  QUAL_CATALOG,
  buildMooreOptions,
  capabilityProfileForHarnessId,
  availableCoreObjectIds,
  compactShortLabel,
  harnessKindDescriptor,
  harnessKindForFamily,
  validateStructuredDefinition,
  structuredDefinitionToNaturalLanguage,
} from "../src/index.ts";

describe("core object catalog", () => {
  test("has unique ids and every model object resolves", () => {
    const ids = CORE_OBJECTS.map((object) => object.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const model of COMPUTATIONAL_MODELS) {
      expect(model.coreObjects.length).toBeGreaterThan(3);
      for (const id of model.coreObjects) {
        expect(CORE_OBJECTS_BY_ID[id], `${model.id} -> ${id}`).toBeTruthy();
      }
    }
    const modelIds = new Set(COMPUTATIONAL_MODELS.map((model) => model.id));
    for (const object of CORE_OBJECTS) {
      for (const modelId of object.models) expect(modelIds.has(modelId), `${object.id} -> ${modelId}`).toBe(true);
    }
  });

  test("covers core computational theory objects", () => {
    for (const id of [
      "state",
      "initial-state",
      "accepting-state",
      "alphabet",
      "input-symbol",
      "transition",
      "transition-function",
      "state-output",
      "transition-output",
      "guard",
      "action",
      "epsilon-transition",
      "subset-construction",
      "tape",
      "tape-cell",
      "read-write-head",
      "head-direction",
      "blank-symbol",
      "stack",
      "stack-operation",
      "nonterminal",
      "terminal",
      "production-rule",
      "start-symbol",
      "derivation",
      "parse-tree",
      "regular-grammar",
      "chomsky-type",
      "lexicon",
      "part-of-speech",
      "phrase",
      "clause",
      "sentence",
      "composite-state",
      "statechart-region",
      "history-state",
      "choice-junction",
      "fork-join",
    ]) {
      expect(CORE_OBJECTS_BY_ID[id], id).toBeTruthy();
    }
  });

  test("covers agentic harness objects with generic OMC/OMA-aligned options", () => {
    for (const id of [
      "session",
      "agent",
      "subagent",
      "parent-child-relation",
      "sibling-relation",
      "role",
      "thread",
      "message",
      "mailbox",
      "direction",
      "gate",
      "condition",
      "breakpoint",
      "tool",
      "hook",
      "skill",
      "task",
      "workspace",
      "input",
      "output",
      "iteration-loop",
    ]) {
      expect(CORE_OBJECTS_BY_ID[id], id).toBeTruthy();
    }
    expect(CORE_OBJECTS_BY_ID.role.genericOption).toBe(true);
    expect(CORE_OBJECTS_BY_ID.gate.genericOption).toBe(true);
    expect(CORE_OBJECTS_BY_ID.direction.values).toEqual(["parent", "child", "sibling", "self", "broadcast"]);
  });
});

describe("Moore 6-tuple and core-object symmetry", () => {
  test("defines output-alphabet Γ on moore/mealy with canonical 6-tuple descriptions", () => {
    const gamma = CORE_OBJECTS_BY_ID["output-alphabet"];
    expect(gamma).toBeTruthy();
    expect(gamma.name).toContain("Γ");
    expect(gamma.models).toEqual(expect.arrayContaining(["moore", "mealy"]));
    for (const id of ["moore", "mealy"]) {
      const model = COMPUTATIONAL_MODELS.find((m) => m.id === id)!;
      expect(model.coreObjects).toContain("output-alphabet");
      expect(model.description).toContain("(Q, Σ, Γ, δ, λ, q0)");
    }
    const moore = COMPUTATIONAL_MODELS.find((m) => m.id === "moore")!;
    expect(moore.description).toContain("M_ext = (Q, Σ, Γ, δ, λ, q0, F, B)");
  });

  test("has zero bidirectional asymmetries across all 9 models", () => {
    const asymmetries: string[] = [];
    const byId = new Map(CORE_OBJECTS.map((object) => [object.id, object]));
    const byModel = new Map(COMPUTATIONAL_MODELS.map((model) => [model.id, model]));
    for (const model of COMPUTATIONAL_MODELS) {
      for (const objectId of model.coreObjects) {
        const object = byId.get(objectId);
        if (!object?.models.includes(model.id)) asymmetries.push(`${model.id}.coreObjects -> ${objectId}`);
      }
    }
    for (const object of CORE_OBJECTS) {
      for (const modelId of object.models) {
        const model = byModel.get(modelId);
        if (!model?.coreObjects.includes(object.id)) asymmetries.push(`${object.id}.models -> ${modelId}`);
      }
    }
    expect(asymmetries).toEqual([]);
    expect(COMPUTATIONAL_MODELS).toHaveLength(9);
    for (const [objectId, modelId] of [
      ["reject-state", "nfa"],
      ["reject-state", "moore"],
      ["word", "moore"],
      ["alphabet", "turing"],
      ["alphabet", "pda"],
      ["epsilon-transition", "pda"],
      ["subset-construction", "dfa"],
      ["run", "statechart"],
      ["configuration-rule", "turing"],
      ["configuration-rule", "pda"],
    ] as const) {
      expect(COMPUTATIONAL_MODELS.find((model) => model.id === modelId)!.coreObjects).toContain(objectId);
    }
  });
});

describe("structured definition determinism and lossless NL serialization", () => {
  const options = buildMooreOptions({});
  const states = [
    { id: "Q1", kind: "initial", output: "0" },
    { id: "Q2", kind: "normal", output: "idle" },
    { id: "Q3", kind: "normal", output: "done" },
  ];

  test("rejects nondeterministic duplicate transitions for moore, mealy, and dfa", () => {
    for (const machineKind of ["moore", "mealy", "dfa"]) {
      const unguarded = validateStructuredDefinition(
        {
          name: "Structured Moore Machine",
          machineKind,
          states,
          transitions: [
            { from: "Q1", to: "Q2", event: "next" },
            { from: "Q1", to: "Q3", event: "next" },
          ],
        },
        options,
      );
      expect(unguarded.ok).toBe(false);
      expect(unguarded.errors.join("\n")).toContain("duplicate deterministic transition");

      const mixedGuard = validateStructuredDefinition(
        {
          name: "Structured Moore Machine",
          machineKind,
          states,
          transitions: [
            { from: "Q1", to: "Q2", event: "next", guard: "tests_ok" },
            { from: "Q1", to: "Q3", event: "next" },
          ],
        },
        options,
      );
      expect(mixedGuard.ok).toBe(false);

      const sameTriple = validateStructuredDefinition(
        {
          name: "Structured Moore Machine",
          machineKind,
          states,
          transitions: [
            { from: "Q1", to: "Q2", event: "next", guard: "tests_ok" },
            { from: "Q1", to: "Q3", event: "next", guard: "tests_ok" },
          ],
        },
        options,
      );
      expect(sameTriple.ok).toBe(false);
      expect(sameTriple.errors.join("\n")).toContain("duplicate deterministic transition");

      const distinctGuards = validateStructuredDefinition(
        {
          name: "Structured Moore Machine",
          machineKind,
          states,
          transitions: [
            { from: "Q1", to: "Q2", event: "next", guard: "tests_ok" },
            { from: "Q1", to: "Q3", event: "next", guard: "build_ok" },
          ],
        },
        options,
      );
      expect(distinctGuards.ok).toBe(true);
    }
  });

  test("still allows nondeterministic transitions for non-deterministic models", () => {
    const result = validateStructuredDefinition(
      {
        name: "Structured Moore Machine",
        machineKind: "nfa",
        states,
        transitions: [
          { from: "Q1", to: "Q2", event: "next" },
          { from: "Q1", to: "Q3", event: "next" },
        ],
      },
      options,
    );
    expect(result.ok).toBe(true);
  });

  test("preserves lambda(q), actions, breakpoints, and gate/error kinds in natural language", () => {
    const result = validateStructuredDefinition(
      {
        name: "Structured Moore Machine",
        machineKind: "moore",
        states: [
          { id: "Q1", kind: "initial", output: "0" },
          { id: "Q2", kind: "gate", output: "pause:Bash", breakpointTools: ["Bash", "Edit"] },
          { id: "Q3", kind: "error", output: "failed" },
          { id: "Q4", kind: "accept", output: "1" },
        ],
        transitions: [
          { from: "Q1", to: "Q2", event: "next", guard: "tests_ok", action: "deny", breakpoint: true },
          { from: "Q2", to: "Q3", event: "fail", action: "mutate" },
          { from: "Q3", to: "Q4", event: "complete", action: "allow" },
        ],
      },
      options,
    );
    expect(result.ok).toBe(true);
    const nl = structuredDefinitionToNaturalLanguage(result.definition!);
    expect(nl).toContain("State Q1 outputs 0.");
    expect(nl).toContain("State Q2 outputs pause:Bash.");
    expect(nl).toContain("State Q3 outputs failed.");
    expect(nl).toContain("State Q4 outputs 1.");
    expect(nl).toContain("State Q1 has kind initial.");
    expect(nl).toContain("State Q2 has kind gate.");
    expect(nl).toContain("State Q3 has kind error.");
    expect(nl).toContain("When entering Q2, pause Bash and Edit.");
    expect(nl).toContain("Q1 -> Q2 on next if tests_ok action deny breakpoint.");
    expect(nl).toContain("Q2 -> Q3 on fail action mutate.");
    expect(nl).toContain("Q3 -> Q4 on complete action allow.");
    expect(nl).toContain("Accept at Q4.");
  });
});

describe("harness capability profiles", () => {
  test("maps every supported harness id to a profile with features", () => {
    const supportedIds = [
      "opencode-tui",
      "opencode-gui",
      "opencode-server",
      "claude-code-tui",
      "claude-gui",
      "oh-my-openagent",
      "oh-my-openagent-desktop",
      "oh-my-claudecode",
      "oh-my-codex",
      "codex-tui",
      "codex-gui",
      "antigravity-gui",
      "antigravity-tui",
    ];
    for (const id of supportedIds) {
      const profile = capabilityProfileForHarnessId(id);
      expect(profile, id).toBeTruthy();
      expect(profile!.supported).toBe(true);
      expect(availableCoreObjectIds(profile).length).toBeGreaterThanOrEqual(15);
      for (const key of [
        "roles",
        "gates",
        "conditions",
        "input",
        "output",
        "sessions",
        "agents",
        "subagents",
        "parentChild",
        "siblings",
        "messaging",
        "direction",
      ] as const) {
        expect(Array.isArray(profile!.features[key]), `${id}.${key}`).toBe(true);
        expect(profile!.features[key].length, `${id}.${key}`).toBeGreaterThan(0);
      }
      for (const objectId of availableCoreObjectIds(profile)) {
        expect(CORE_OBJECTS_BY_ID[objectId], `${id} -> ${objectId}`).toBeTruthy();
      }
    }
  });

  test("oh-my-claudecode exposes the OMC autopilot phase machine and statechart skill", () => {
    const profile = capabilityProfileForHarnessId("oh-my-claudecode")!;
    expect(profile.objects.state).toEqual(expect.arrayContaining(["autopilot phase", "mode phase", "current_phase"]));
    expect(profile.objects.skill!.join(" ")).toContain("statechart");
    expect(profile.features.roles).toEqual(expect.arrayContaining(["orchestrator", "architect", "executor", "qa"]));
  });

  test("oh-my-openagent exposes semantic OMA event kinds and gates", () => {
    const profile = capabilityProfileForHarnessId("oh-my-openagent")!;
    expect(profile.objects.event!.join(" ")).toContain("gate.passed");
    expect(profile.objects.event!.join(" ")).toContain("blocker.raised");
    expect(profile.features.gates.join(" ")).toContain("gate.passed");
  });

  test("unsupported harness ids have no profile", () => {
    expect(capabilityProfileForHarnessId("cursor")).toBeNull();
    expect(capabilityProfileForHarnessId("copilot-cli")).toBeNull();
  });
});

describe("HarnessKind, badge metadata, and compact labels", () => {
  test("exports the five HarnessKind descriptors with G/A/C/O/M badge letters and paper-pencil style", () => {
    expect(HARNESS_KINDS).toEqual(HARNESS_KIND_CATALOG);
    expect(HARNESS_KIND_CATALOG.map((entry) => entry.kind)).toEqual([
      "Google",
      "Anthropic",
      "Codex",
      "OpenCode",
      "Moore",
    ]);
    expect(HARNESS_KIND_CATALOG.map((entry) => entry.badgeLetter)).toEqual(["G", "A", "C", "O", "M"]);
    for (const entry of HARNESS_KIND_CATALOG) {
      expect(entry.defaultIconStyle).toBe("paper-pencil");
      expect(entry.shortLabel.length).toBeGreaterThan(0);
      expect(entry.shortLabel.length).toBeLessThanOrEqual(LABEL_COMPACTNESS_BUDGETS.shortLabelMaxLen);
      expect(Array.isArray(entry.families)).toBe(true);
      expect(harnessKindDescriptor(entry.kind)?.badgeLetter).toBe(entry.badgeLetter);
    }
    expect(harnessKindForFamily("antigravity")).toBe("Google");
    expect(harnessKindForFamily("claude")).toBe("Anthropic");
    expect(harnessKindForFamily("omx")).toBe("Codex");
    expect(harnessKindForFamily("opencode")).toBe("OpenCode");
    expect(harnessKindForFamily("unknown-family")).toBeNull();
    expect(PLUGINS_ICON_CONTRACT).toEqual({
      aesthetic: "autism-puzzle-piece",
      strokeStyle: "paper-pencil",
      viewBox: "0 0 24 24",
    });
    expect(Object.isFrozen(PLUGINS_ICON_CONTRACT)).toBe(true);
  });

  test("compactShortLabel bounds pill labels and preserves meaningful colon tails", () => {
    expect(compactShortLabel("Harness")).toBe("Harness");
    expect(compactShortLabel("  ")).toBe("");
    expect(compactShortLabel("harness-session:opencode:ses_1234567890")).toBe("ses_1234567890");
    const long = compactShortLabel("a-very-long-label-that-must-be-truncated", 14);
    expect(long.length).toBeLessThanOrEqual(14);
    expect(long.endsWith("…")).toBe(true);
    expect(compactShortLabel("abcdef", 4)).toBe("abc…");
    expect(compactShortLabel("abcdef", 0)).toBe("…");
    expect(LABEL_COMPACTNESS_BUDGETS.badgeCodeMaxLen).toBeLessThanOrEqual(4);
    expect(LABEL_COMPACTNESS_BUDGETS.stateShortLabelMaxLen).toBe(12);
  });

  test("authoring harness options expose concise shortLabel and G/A/C/O/M badgeCode", () => {
    const options = buildMooreOptions({});
    expect(options.harnesses.length).toBeGreaterThan(0);
    for (const harness of options.harnesses) {
      expect(harness.shortLabel.length).toBeGreaterThan(0);
      expect(harness.shortLabel.length).toBeLessThanOrEqual(14);
      expect(harness.badgeCode.length).toBeGreaterThan(0);
      expect(harness.badgeCode.length).toBeLessThanOrEqual(4);
    }
    const opencode = options.harnesses.find((harness) => harness.family === "opencode");
    if (opencode) expect(opencode.badgeCode).toBe("O");
  });
});

describe("enumerated authoring options", () => {
  test("exposes finite option sets only", () => {
    const options = buildMooreOptions({
      automatonNames: ["My Existing"],
      events: ["custom_existing_event"],
      stateNames: ["EXISTING_STATE"],
    });
    expect(options.machineKinds.map((choice) => choice.value)).toContain("moore");
    expect(options.events.map((choice) => choice.value)).toContain("custom_existing_event");
    expect(options.events.map((choice) => choice.value)).toContain("prompt");
    expect(options.guards.map((choice) => choice.value)).toContain("tests_ok");
    expect(options.stateNameCandidates.map((choice) => choice.value)).toContain("EXISTING_STATE");
    expect(options.stateNameCandidates.map((choice) => choice.value)).toContain("Q1");
    expect(options.automatonNameCandidates.map((choice) => choice.value)).toContain("My Existing");
    expect(options.outputs.map((choice) => choice.value)).toContain("pause:Bash");
    expect(options.transitionActions.map((choice) => choice.value)).toEqual([
      "allow",
      "pause",
      "deny",
      "mutate",
      "block",
      "warn",
    ]);
    expect(options.harnesses.length).toBeGreaterThan(0);
    expect(options.coreObjectIds).toContain("state");
  });

  test("exposes the selectable workflow qual catalog in order with directions", () => {
    const options = buildMooreOptions({});
    expect(options.quals.map((choice) => choice.value)).toEqual([
      "objective-quality",
      "time-to-delivery",
      "cost",
    ]);
    for (const choice of options.quals) {
      expect(choice.label.length).toBeGreaterThan(0);
      expect(choice.group).toBe("qual");
      expect(choice.source).toBe("core-model");
    }
    expect(QUAL_CATALOG.map((qual) => qual.id)).toEqual([
      "objective-quality",
      "time-to-delivery",
      "cost",
    ]);
    expect(QUAL_CATALOG.map((qual) => qual.direction)).toEqual(["higher", "lower", "lower"]);
    expect(QUAL_CATALOG.map((qual) => qual.label)).toEqual(["Objective quality", "Time to delivery", "Cost"]);
    for (const qual of QUAL_CATALOG) {
      expect(qual.description.length).toBeGreaterThan(0);
    }
    expect(DEFAULT_QUAL_ID).toBe("objective-quality");
  });

  test("validates a structured definition against enumerated options", () => {
    const options = buildMooreOptions({});
    const result = validateStructuredDefinition(
      {
        name: "Structured Moore Machine",
        machineKind: "moore",
        states: [
          { id: "IDLE", kind: "initial", output: "0" },
          { id: "READY", kind: "normal", output: "1" },
          { id: "DONE", kind: "accept", output: "1" },
        ],
        transitions: [
          { from: "IDLE", to: "READY", event: "prompt" },
          { from: "READY", to: "DONE", event: "complete", guard: "tests_ok" },
        ],
      },
      options,
    );
    expect(result.ok).toBe(true);
    expect(result.definition?.initialState).toBe("IDLE");
    expect(result.definition?.states.map((state) => state.kind)).toEqual(["initial", "normal", "accept"]);
    expect(result.definition?.transitions[1]?.guard).toBe("tests_ok");
    const nl = structuredDefinitionToNaturalLanguage(result.definition!);
    expect(nl).toContain("Start at IDLE.");
    expect(nl).toContain("READY -> DONE on complete if tests_ok.");
  });

  test("rejects free-form values outside the enumerated options", () => {
    const options = buildMooreOptions({});
    const result = validateStructuredDefinition(
      {
        name: "anything I typed",
        machineKind: "quantum-machine",
        states: [{ id: "my typed state", kind: "weird" }],
        transitions: [{ from: "A", to: "B", event: "typing free text", guard: "my guard" }],
      },
      options,
    );
    expect(result.ok).toBe(false);
    expect(result.errors.join("\n")).toContain("enumerated automatonNameCandidates");
    expect(result.errors.join("\n")).toContain("enumerated machineKinds");
    expect(result.errors.join("\n")).toContain("uppercase slug");
    expect(result.errors.join("\n")).toContain("enumerated events");
  });

  test("pause output marks a gate transition and state breakpoint tools validate", () => {
    const options = buildMooreOptions({});
    const ok = validateStructuredDefinition(
      {
        name: "Structured Moore Machine",
        states: [
          { id: "Q1", kind: "initial", output: "0" },
          { id: "Q2", kind: "gate", output: "pause:Bash", breakpointTools: ["Bash"] },
        ],
        transitions: [{ from: "Q1", to: "Q2", event: "next", action: "pause" }],
      },
      options,
    );
    expect(ok.ok).toBe(true);
    expect(ok.definition?.transitions[0]?.breakpoint).toBe(true);

    const bad = validateStructuredDefinition(
      {
        states: [
          { id: "Q1", kind: "initial" },
          { id: "Q2", breakpointTools: ["rm -rf"] },
        ],
        transitions: [],
      },
      options,
    );
    expect(bad.ok).toBe(false);
    expect(bad.errors.join("\n")).toContain("breakpointTools");
  });
});
