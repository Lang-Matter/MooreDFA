import { describe, expect, test } from "bun:test";
import {
  BASE_OUTPUT_CATALOG,
  BREAKPOINT_TOOL_CATALOG,
  COMPUTATIONAL_MODELS,
  CORE_OBJECTS,
  CORE_OBJECTS_BY_ID,
  DEFAULT_QUAL_ID,
  EVENT_CATALOG,
  GUARD_CATALOG,
  HARNESS_CAPABILITY_PROFILES,
  HARNESS_FAMILY_LABELS,
  HOOK_COMMAND_CATALOG,
  HOOK_EVENT_CATALOG,
  HOOK_PAYLOAD_CATALOG,
  QUAL_CATALOG,
  STATE_KIND_CATALOG,
  STATE_NAME_CATALOG,
  TRANSITION_ACTION_CATALOG,
  WORKFLOW_QUAL_CATALOG,
  availableCoreObjectIds,
  buildMooreOptions,
  capabilityProfileForHarnessId,
  capabilitySummaryForHarnessId,
  enumeratedCatalogValues,
  familyForHarnessId,
  familyLabelForHarness,
  listHarnessCapabilities,
  structuredDefinitionToNaturalLanguage,
  unsupportedHarnessIds,
  validateStructuredDefinition,
} from "../src/index.ts";

describe("combinatorial: QUAL_CATALOG & WORKFLOW_QUAL_CATALOG deep immutability", () => {
  test("alias identity, deep freeze, ordering, and direction invariants", () => {
    expect(WORKFLOW_QUAL_CATALOG).toBe(QUAL_CATALOG);
    expect(Object.isFrozen(QUAL_CATALOG)).toBe(true);
    expect(Object.isFrozen(WORKFLOW_QUAL_CATALOG)).toBe(true);
    expect(QUAL_CATALOG.length).toBe(3);
    expect(DEFAULT_QUAL_ID).toBe("objective-quality");
    expect(QUAL_CATALOG.map((q) => q.id)).toEqual([
      "objective-quality",
      "time-to-delivery",
      "cost",
    ]);
    expect(QUAL_CATALOG.map((q) => q.direction)).toEqual(["higher", "lower", "lower"]);

    for (const qual of QUAL_CATALOG) {
      expect(Object.isFrozen(qual)).toBe(true);
      expect(["higher", "lower"]).toContain(qual.direction);
      expect(qual.id.length).toBeGreaterThan(0);
      expect(qual.label.length).toBeGreaterThan(0);
      expect(qual.description.length).toBeGreaterThan(10);
      expect(() => {
        "use strict";
        (qual as { label: string }).label = "mutated";
      }).toThrow();
    }

    expect(() => {
      "use strict";
      (QUAL_CATALOG as unknown as Array<unknown>).push({ id: "bad" });
    }).toThrow();
  });
});

describe("combinatorial: HARNESS_FAMILY_LABELS & capability matrix", () => {
  test("omx family label and every profile maps cleanly to non-empty family labels", () => {
    expect(HARNESS_FAMILY_LABELS.omx).toBe("Oh My Codex");
    expect(Object.keys(HARNESS_FAMILY_LABELS).length).toBe(8);

    const profiles = listHarnessCapabilities();
    expect(profiles).toBe(HARNESS_CAPABILITY_PROFILES);
    expect(profiles.length).toBe(8);

    for (const profile of profiles) {
      const label = HARNESS_FAMILY_LABELS[profile.family];
      expect(typeof label).toBe("string");
      expect(label.length).toBeGreaterThan(0);
      expect(profile.label).toBe(label);
      expect(profile.supported).toBe(true);
      expect(profile.harnessIds.length).toBeGreaterThan(0);
      expect(profile.sources.length).toBeGreaterThan(0);

      const coreIds = availableCoreObjectIds(profile);
      expect(coreIds.length).toBeGreaterThan(0);
      for (const objectId of coreIds) {
        expect(CORE_OBJECTS_BY_ID[objectId]).toBeDefined();
      }

      for (const hid of profile.harnessIds) {
        expect(familyForHarnessId(hid)).toBe(profile.family);
        expect(familyLabelForHarness(hid)).toBe(label);
        expect(capabilityProfileForHarnessId(hid)).toBe(profile);
        const summary = capabilitySummaryForHarnessId(hid, true);
        expect(summary.supported).toBe(true);
        expect(summary.family).toBe(profile.family);
        expect(summary.coreObjects.length).toBe(coreIds.length);
      }
    }

    expect(familyLabelForHarness("oh-my-codex")).toBe("Oh My Codex");
    expect(availableCoreObjectIds(null)).toEqual([]);

    const unsupported = unsupportedHarnessIds();
    expect(unsupported.length).toBeGreaterThanOrEqual(15);
    for (const hid of unsupported) {
      expect(familyForHarnessId(hid)).toBeNull();
      expect(familyLabelForHarness(hid)).toBe(hid);
      const summary = capabilitySummaryForHarnessId(hid, false);
      expect(summary.supported).toBe(false);
      expect(summary.family).toBeNull();
      expect(summary.coreObjects).toEqual([]);
      expect("reason" in summary && summary.reason.length > 0).toBe(true);
    }
  });
});

describe("combinatorial: COMPUTATIONAL_MODELS x CORE_OBJECTS cross-product", () => {
  test("every model references valid core objects and options expose full catalogs", () => {
    const options = buildMooreOptions({});
    const catalogMap = enumeratedCatalogValues();

    expect(options.machineKinds.length).toBe(COMPUTATIONAL_MODELS.length);
    expect(options.coreObjectIds.length).toBe(CORE_OBJECTS.length);
    expect(options.stateKinds.length).toBe(STATE_KIND_CATALOG.length);
    expect(options.transitionActions.length).toBe(TRANSITION_ACTION_CATALOG.length);
    expect(options.hookEvents.length).toBe(HOOK_EVENT_CATALOG.length);
    expect(options.hookCommands.length).toBe(HOOK_COMMAND_CATALOG.length);
    expect(options.hookPayloads.length).toBe(HOOK_PAYLOAD_CATALOG.length);
    expect(options.quals.length).toBe(QUAL_CATALOG.length);

    for (const model of COMPUTATIONAL_MODELS) {
      expect(model.id.length).toBeGreaterThan(0);
      expect(model.coreObjects.length).toBeGreaterThan(0);
      expect(options.machineKinds.some((m) => m.value === model.id)).toBe(true);
      for (const objectId of model.coreObjects) {
        const obj = CORE_OBJECTS_BY_ID[objectId];
        expect(obj).toBeDefined();
        expect(obj!.models).toContain(model.id);
      }
    }

    const validModelIds = new Set(COMPUTATIONAL_MODELS.map((m) => m.id));
    for (const obj of CORE_OBJECTS) {
      expect(obj.id.length).toBeGreaterThan(0);
      expect(obj.name.length).toBeGreaterThan(0);
      expect(Array.isArray(obj.models)).toBe(true);
      for (const mId of obj.models) {
        expect(validModelIds.has(mId)).toBe(true);
      }
      if (obj.values) {
        expect(catalogMap[obj.id]).toEqual(obj.values);
      }
    }

    for (const payload of HOOK_PAYLOAD_CATALOG) {
      const parsed = JSON.parse(payload) as { hook_event_name: string };
      expect(HOOK_EVENT_CATALOG).toContain(parsed.hook_event_name);
    }

    for (const tool of BREAKPOINT_TOOL_CATALOG) {
      expect(options.outputs.some((o) => o.value === `pause:${tool}`)).toBe(true);
      expect(options.breakpointToolPatterns.some((p) => p.value === `^${tool}$`)).toBe(true);
    }

    const customOptions = buildMooreOptions({
      automatonNames: ["Custom Flow"],
      stateNames: ["CUSTOM_A", "CUSTOM_B"],
      stateKinds: ["custom_kind"],
      events: ["custom_ev", "start"], // duplicate "start" must dedupe
      guards: ["custom_guard"],
      outputs: ["custom_out"],
      detectedHarnesses: [{ id: "oh-my-codex", name: "OMX", supported: true }],
    });
    expect(customOptions.events.filter((e) => e.value === "start").length).toBe(1);
    expect(customOptions.events.some((e) => e.value === "custom_ev")).toBe(true);
    expect(customOptions.guards.some((g) => g.value === "custom_guard")).toBe(true);
    expect(customOptions.outputs.some((o) => o.value === "custom_out")).toBe(true);
    expect(customOptions.harnesses.length).toBe(1);
    expect(customOptions.harnesses[0]!.family).toBe("omx");
  });
});

describe("combinatorial: validateStructuredDefinition matrix", () => {
  const options = buildMooreOptions({});

  test("valid cross-product of state kinds, outputs, transition actions, and breakpointTools", () => {
    const stateKinds = STATE_KIND_CATALOG.map((s) => s.value);
    const outputs = BASE_OUTPUT_CATALOG.slice(0, stateKinds.length);
    const stateNames = STATE_NAME_CATALOG.slice(0, stateKinds.length).map((s) => s.value);

    for (let i = 0; i < TRANSITION_ACTION_CATALOG.length; i++) {
      const action = TRANSITION_ACTION_CATALOG[i]!;
      const guard = GUARD_CATALOG[i % GUARD_CATALOG.length]!;
      const event = EVENT_CATALOG[i % EVENT_CATALOG.length]!;
      const bpTool = BREAKPOINT_TOOL_CATALOG[i % BREAKPOINT_TOOL_CATALOG.length]!;

      const res = validateStructuredDefinition(
        {
          name: "Structured Moore Machine",
          machineKind: "moore",
          states: stateKinds.map((kind, idx) => ({
            id: stateNames[idx]!,
            kind,
            output: outputs[idx]!,
            breakpointTools: idx === 0 ? [bpTool] : [],
          })),
          transitions: [
            {
              from: stateNames[0]!,
              to: stateNames[1]!,
              event,
              guard,
              action,
              breakpoint: false,
            },
          ],
        },
        options,
      );

      expect(res.ok).toBe(true);
      expect(res.errors).toEqual([]);
      expect(res.definition).toBeDefined();
      expect(res.definition!.transitions[0]!.breakpoint).toBe(action === "pause");
      expect(res.definition!.initialState).toBe(stateNames[0]!);
      const nl = structuredDefinitionToNaturalLanguage(res.definition!);
      expect(nl).toContain(`Start at ${stateNames[0]!}.`);
      expect(nl).toContain(`if ${guard}`);
      expect(nl).toContain(`pause ${bpTool}`);
    }
  });

  test("invalid combinations matrix (machineKind, state id, dup state, kind, output, tool, event, guard, action, missing initial)", () => {
    const cases: Array<{ label: string; input: any; expectSubstring: string }> = [
      { label: "null body", input: null, expectSubstring: "required" },
      { label: "empty states", input: { states: [], transitions: [] }, expectSubstring: "non-empty" },
      {
        label: "bad transitions type",
        input: { states: [{ id: "Q1" }], transitions: "nope" },
        expectSubstring: "transitions must be an array",
      },
      {
        label: "too many states",
        input: { states: Array.from({ length: 257 }, (_, i) => ({ id: `S${i}` })), transitions: [] },
        expectSubstring: "at most 256",
      },
      {
        label: "unknown machineKind",
        input: { machineKind: "quantum-tm", states: [{ id: "Q1" }], transitions: [] },
        expectSubstring: "machineKind",
      },
      {
        label: "unknown automaton name",
        input: { name: "Not In Catalog", states: [{ id: "Q1" }], transitions: [] },
        expectSubstring: "automatonNameCandidates",
      },
      {
        label: "lowercase state id",
        input: { states: [{ id: "q1" }], transitions: [] },
        expectSubstring: "uppercase slug",
      },
      {
        label: "duplicate state id",
        input: { states: [{ id: "Q1" }, { id: "Q1" }], transitions: [] },
        expectSubstring: "duplicate state id",
      },
      {
        label: "unlisted state id",
        input: { states: [{ id: "UNLISTED_STATE_99" }], transitions: [] },
        expectSubstring: "stateNameCandidates",
      },
      {
        label: "bad state kind",
        input: { states: [{ id: "Q1", kind: "quantum" }], transitions: [] },
        expectSubstring: "stateKinds",
      },
      {
        label: "bad output",
        input: { states: [{ id: "Q1", output: "not_allowed" }], transitions: [] },
        expectSubstring: "outputs",
      },
      {
        label: "bad breakpoint tool",
        input: { states: [{ id: "Q1", breakpointTools: ["FakeTool"] }], transitions: [] },
        expectSubstring: "breakpointTools",
      },
      {
        label: "unknown transition from",
        input: { states: [{ id: "Q1" }], transitions: [{ from: "Q9", to: "Q1", event: "start" }] },
        expectSubstring: 'from "Q9"',
      },
      {
        label: "unknown transition to",
        input: { states: [{ id: "Q1" }], transitions: [{ from: "Q1", to: "Q9", event: "start" }] },
        expectSubstring: 'to "Q9"',
      },
      {
        label: "empty transition event",
        input: { states: [{ id: "Q1" }], transitions: [{ from: "Q1", to: "Q1", event: "" }] },
        expectSubstring: "requires an event",
      },
      {
        label: "bad transition event",
        input: { states: [{ id: "Q1" }], transitions: [{ from: "Q1", to: "Q1", event: "bogus_evt" }] },
        expectSubstring: "events",
      },
      {
        label: "bad transition guard",
        input: { states: [{ id: "Q1" }], transitions: [{ from: "Q1", to: "Q1", event: "start", guard: "bad_guard" }] },
        expectSubstring: "guards",
      },
      {
        label: "bad transition action",
        input: { states: [{ id: "Q1" }], transitions: [{ from: "Q1", to: "Q1", event: "start", action: "explode" }] },
        expectSubstring: "transitionActions",
      },
      {
        label: "missing initialState ref",
        input: { initialState: "Q9", states: [{ id: "Q1" }], transitions: [] },
        expectSubstring: 'initialState "Q9"',
      },
    ];

    for (const tc of cases) {
      const result = validateStructuredDefinition(tc.input, options);
      expect(result.ok).toBe(false);
      expect(result.errors.some((e) => e.includes(tc.expectSubstring))).toBe(true);
    }
  });
});
