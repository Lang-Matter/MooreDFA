import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  AutomatonDebuggerStore,
  compileNaturalLanguageToAutomaton,
  compileStructuredDefinition,
} from "../src/nl-automaton-compiler.ts";
import {
  definitionFormatsPayload,
  definitionFromAutomaton,
  parseScxml,
  serializeScxml,
  validateScxmlDefinition,
  type MooreDefinition,
} from "../src/scxml-definition.ts";
import { buildMooreOptions, validateStructuredDefinition } from "../../../core-model/src/options.ts";
import { startDebuggerServer, type RunningDebuggerServer } from "../server.ts";

const EXAMPLE_PATH = join(import.meta.dir, "..", "examples", "moore-agent-loop.scxml");

function sampleDefinition(): MooreDefinition {
  return {
    format: "moore-scxml",
    version: "1.0",
    name: "Roundtrip Moore",
    machineKind: "moore",
    initialState: "IDLE",
    states: [
      { id: "IDLE", kind: "initial", output: "0", label: "Idle", description: "Waiting", breakpointTools: [] },
      { id: "WORK", kind: "gate", output: "pause:Bash", description: "Working", breakpointTools: ["Bash", "Edit"] },
      { id: "DONE", kind: "accept", output: "1", description: "Done", breakpointTools: [] },
    ],
    transitions: [
      { from: "IDLE", to: "WORK", event: "prompt" },
      { from: "WORK", to: "DONE", event: "tests_pass", guard: "tests_ok", action: "allow" },
      { from: "WORK", to: "WORK", event: "retry", guard: "has_error", breakpoint: true },
    ],
  };
}

describe("SCXML definition format", () => {
  test("parses the example SCXML into Moore states, outputs, guards and breakpoint tools", () => {
    const xml = readFileSync(EXAMPLE_PATH, "utf8");
    const definition = parseScxml(xml);
    expect(definition.format).toBe("moore-scxml");
    expect(definition.name).toBe("SCXML Agent Loop");
    expect(definition.machineKind).toBe("moore");
    expect(definition.initialState).toBe("IDLE");
    expect(definition.states.map((state) => state.id)).toEqual(["IDLE", "PLAN", "EXECUTE", "VERIFY", "DONE"]);
    expect(definition.states.find((state) => state.id === "IDLE")!.kind).toBe("initial");
    expect(definition.states.find((state) => state.id === "EXECUTE")!.output).toBe("pause:Bash");
    expect(definition.states.find((state) => state.id === "EXECUTE")!.breakpointTools).toEqual(["Bash", "Edit"]);
    expect(definition.states.find((state) => state.id === "DONE")!.kind).toBe("accept");
    expect(definition.transitions).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ from: "IDLE", to: "PLAN", event: "prompt" }),
        expect.objectContaining({ from: "PLAN", to: "EXECUTE", event: "plan_approved", guard: "plan_approved" }),
        expect.objectContaining({ from: "VERIFY", to: "DONE", event: "tests_pass", guard: "tests_ok" }),
        expect.objectContaining({ from: "VERIFY", to: "EXECUTE", event: "tests_fail", guard: "has_error", action: "mutate" }),
      ]),
    );
  });

  test("serialize/parse round-trips a Moore definition", () => {
    const definition = sampleDefinition();
    const xml = serializeScxml(definition);
    expect(xml).toContain('xmlns="http://www.w3.org/2005/07/scxml"');
    expect(xml).toContain('initial="IDLE"');
    expect(xml).toContain('moore:output="pause:Bash"');
    expect(xml).toContain('cond="tests_ok"');
    const reparsed = parseScxml(xml);
    expect(reparsed).toEqual(definition);
  });

  test("supports nested states and initial pseudo-state", () => {
    const xml = `<?xml version="1.0"?>
      <scxml xmlns="http://www.w3.org/2005/07/scxml" version="1.0" initial="OFF">
        <state id="OFF">
          <transition event="power" target="ON" />
        </state>
        <state id="ON">
          <initial><transition target="READY" /></initial>
          <state id="READY">
            <transition event="go" target="RUNNING" />
          </state>
          <state id="RUNNING">
            <transition event="stop" target="OFF" />
          </state>
        </state>
      </scxml>`;
    const definition = parseScxml(xml);
    expect(definition.states.map((state) => state.id)).toEqual(["OFF", "ON", "ON_READY", "ON_RUNNING"]);
    expect(definition.transitions).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ from: "OFF", to: "ON", event: "power" }),
        expect.objectContaining({ from: "ON_READY", to: "ON_RUNNING", event: "go" }),
        expect.objectContaining({ from: "ON_RUNNING", to: "OFF", event: "stop" }),
      ]),
    );
  });

  test("accepts eventless transitions as advance and reads onentry output assigns", () => {
    const xml = `<scxml xmlns="http://www.w3.org/2005/07/scxml" version="1.0" initial="A">
      <state id="A">
        <onentry><assign location="output" expr="ready" /></onentry>
        <transition target="B" />
      </state>
      <final id="B" />
    </scxml>`;
    const definition = parseScxml(xml);
    expect(definition.states[0]!.output).toBe("ready");
    expect(definition.transitions[0]).toEqual({ from: "A", to: "B", event: "advance" });
  });

  test("returns structured validation errors for invalid SCXML", () => {
    expect(validateScxmlDefinition("").ok).toBe(false);
    expect(validateScxmlDefinition("<notscxml />").errors[0]).toContain("ROOT");
    const missingTarget = validateScxmlDefinition(
      `<scxml xmlns="http://www.w3.org/2005/07/scxml"><state id="A"><transition event="go" target="NOWHERE" /></state></scxml>`,
    );
    expect(missingTarget.ok).toBe(false);
    expect(missingTarget.errors[0]).toContain("TRANSITION_TARGET");
    const noStates = validateScxmlDefinition(`<scxml xmlns="http://www.w3.org/2005/07/scxml"></scxml>`);
    expect(noStates.ok).toBe(false);
    expect(noStates.errors[0]).toContain("NO_STATES");
    const badKind = validateScxmlDefinition(
      `<scxml xmlns="http://www.w3.org/2005/07/scxml" xmlns:moore="https://agentic-resources.dev/ns/moore"><state id="A" moore:kind="weird" /></scxml>`,
    );
    expect(badKind.ok).toBe(false);
    expect(badKind.errors[0]).toContain("STATE_KIND");
  });

  test("definition formats payload names SCXML as chosen with top three and sources", () => {
    const payload = definitionFormatsPayload();
    expect(payload.chosen).toBe("scxml");
    expect(payload.topThree.map((format) => format.id)).toEqual(["scxml", "xstate", "amazon-states-language"]);
    expect(payload.topThree.filter((format) => format.chosen)).toHaveLength(1);
    expect(payload.sources).toContain("https://www.w3.org/TR/scxml/");
    expect(payload.honorableMentions.map((format) => format.id)).toContain("jflap-jff");
  });

  test("compiles SCXML into a steppable Moore automaton and exports back to SCXML", () => {
    const store = new AutomatonDebuggerStore(":memory:");
    const definition = parseScxml(readFileSync(EXAMPLE_PATH, "utf8"));
    const automaton = store.compileStructuredAndSave(definition);
    expect(automaton.initialState).toBe("IDLE");
    expect(automaton.currentState).toBe("IDLE");
    expect(automaton.acceptStates).toEqual(["DONE"]);
    expect(automaton.liveness.deadlockFree).toBe(true);
    expect(automaton.states.find((state) => state.id === "EXECUTE")!.breakpointTools).toEqual(["Bash", "Edit"]);
    expect(automaton.transitions.find((transition) => transition.event === "tests_fail")!.action).toBe("mutate");

    const afterPrompt = store.step(automaton.automatonId, { event: "prompt" });
    expect(afterPrompt.automaton.currentState).toBe("PLAN");
    const afterPlan = store.step(automaton.automatonId, { event: "plan_approved" });
    expect(afterPlan.automaton.currentState).toBe("EXECUTE");
    expect(afterPlan.frame.breakpointHit).toBe(true);
    const afterSlice = store.step(automaton.automatonId, { event: "slice_complete" });
    expect(afterSlice.automaton.currentState).toBe("VERIFY");
    const afterPass = store.step(automaton.automatonId, { event: "tests_pass" });
    expect(afterPass.automaton.currentState).toBe("DONE");

    const exported = definitionFromAutomaton(store.getAutomaton(automaton.automatonId)!);
    const reparsed = parseScxml(serializeScxml(exported));
    expect(reparsed.initialState).toBe("IDLE");
    expect(reparsed.states.map((state) => state.id)).toEqual(["IDLE", "PLAN", "EXECUTE", "VERIFY", "DONE"]);
    expect(reparsed.states.find((state) => state.id === "DONE")!.kind).toBe("accept");
    store.close();
  });

  test("compileStructuredDefinition mirrors compiler output shape", () => {
    const compiled = compileStructuredDefinition({
      name: "Structured Moore Machine",
      machineKind: "moore",
      initialState: "Q1",
      states: [
        { id: "Q1", label: "Q1", kind: "initial", output: "0", description: "Automaton state Q1", breakpointTools: [] },
        { id: "Q2", label: "Q2", kind: "accept", output: "1", description: "Automaton state Q2", breakpointTools: [] },
      ],
      transitions: [{ from: "Q1", to: "Q2", event: "0", breakpoint: false }],
    });
    expect(compiled.sourceNaturalLanguage).toContain("Start at Q1.");
    expect(compiled.acceptStates).toEqual(["Q2"]);
    expect(compiled.mermaid).toContain("stateDiagram-v2");
    expect(compiled.liveness.deadlockFree).toBe(true);
  });
});

describe("Moore determinism, liveness split, and NL round-trip", () => {
  test("separates deadlockFree (sink states) from allReachable (unreachable states)", () => {
    const deadCode = compileStructuredDefinition({
      name: "Structured Moore Machine",
      machineKind: "moore",
      initialState: "Q1",
      states: [
        { id: "Q1", label: "Q1", kind: "initial", output: "0", description: "Automaton state Q1", breakpointTools: [] },
        { id: "Q2", label: "Q2", kind: "accept", output: "1", description: "Automaton state Q2", breakpointTools: [] },
        { id: "Q3", label: "Q3", kind: "normal", output: "0", description: "Automaton state Q3", breakpointTools: [] },
      ],
      transitions: [{ from: "Q1", to: "Q2", event: "complete", breakpoint: false }],
    });
    expect(deadCode.liveness.unreachableStates).toEqual(["Q3"]);
    expect(deadCode.liveness.sinkStates).toEqual([]);
    expect(deadCode.liveness.deadlockFree).toBe(true);
    expect(deadCode.liveness.allReachable).toBe(false);

    const sink = compileStructuredDefinition({
      name: "Structured Moore Machine",
      machineKind: "moore",
      initialState: "Q1",
      states: [
        { id: "Q1", label: "Q1", kind: "initial", output: "0", description: "Automaton state Q1", breakpointTools: [] },
        { id: "Q2", label: "Q2", kind: "normal", output: "0", description: "Automaton state Q2", breakpointTools: [] },
      ],
      transitions: [{ from: "Q1", to: "Q2", event: "next", breakpoint: false }],
    });
    expect(sink.liveness.unreachableStates).toEqual([]);
    expect(sink.liveness.sinkStates).toEqual(["Q2"]);
    expect(sink.liveness.deadlockFree).toBe(false);
    expect(sink.liveness.allReachable).toBe(true);
  });

  test("structuredDefinitionToNaturalLanguage round-trips outputs, actions, breakpoints, and kinds", () => {
    const definition = {
      name: "Structured Moore Machine",
      machineKind: "moore" as const,
      initialState: "Q1",
      states: [
        { id: "Q1", label: "Q1", kind: "initial", output: "0", description: "Automaton state Q1", breakpointTools: [] },
        { id: "Q2", label: "Q2", kind: "gate", output: "pause:Bash", description: "Automaton state Q2", breakpointTools: ["Bash", "Edit"] },
        { id: "Q3", label: "Q3", kind: "error", output: "failed", description: "Automaton state Q3", breakpointTools: [] },
        { id: "Q4", label: "Q4", kind: "accept", output: "1", description: "Automaton state Q4", breakpointTools: [] },
      ],
      transitions: [
        { from: "Q1", to: "Q2", event: "next", guard: "tests_ok", action: "deny", breakpoint: true },
        { from: "Q2", to: "Q3", event: "fail", action: "mutate", breakpoint: false },
        { from: "Q3", to: "Q4", event: "complete", action: "allow", breakpoint: false },
      ],
    };
    const compiled = compileStructuredDefinition(definition);
    const roundTripped = compileNaturalLanguageToAutomaton(definition.name, compiled.sourceNaturalLanguage);
    for (const expected of definition.states) {
      const actual = roundTripped.states.find((state) => state.id === expected.id)!;
      expect(actual.output, `${expected.id}.output`).toBe(expected.output);
      expect(actual.kind, `${expected.id}.kind`).toBe(expected.kind);
      expect(actual.breakpointTools, `${expected.id}.breakpointTools`).toEqual(expected.breakpointTools);
    }
    for (const expected of definition.transitions) {
      const actual = roundTripped.transitions.find(
        (transition) => transition.from === expected.from && transition.to === expected.to && transition.event === expected.event,
      )!;
      expect(actual.guard, `${expected.from}->${expected.to}.guard`).toBe(expected.guard);
      expect(actual.action, `${expected.from}->${expected.to}.action`).toBe(expected.action);
      expect(actual.breakpoint, `${expected.from}->${expected.to}.breakpoint`).toBe(expected.breakpoint);
    }
    expect(roundTripped.acceptStates).toContain("Q4");
  });
});

describe("state definition HTTP endpoints", () => {
  let running: RunningDebuggerServer;
  let tempDir: string;

  beforeAll(() => {
    tempDir = mkdtempSync(join(tmpdir(), "moore-state-def-"));
    running = startDebuggerServer({
      port: 0,
      hostname: "127.0.0.1",
      workspaceRoot: join(import.meta.dir, ".."),
      dbPath: join(tempDir, "debugger.sqlite"),
    });
  });

  afterAll(() => {
    running.stop();
    rmSync(tempDir, { recursive: true, force: true });
  });

  test("exposes core objects, harness capabilities, enumerated options, and definition formats", async () => {
    const [objectsRes, capsRes, optionsRes, formatsRes] = await Promise.all([
      fetch(`${running.url}/api/moore/core-objects`),
      fetch(`${running.url}/api/moore/harness-capabilities`),
      fetch(`${running.url}/api/moore/options`),
      fetch(`${running.url}/api/moore/definition-formats`),
    ]);
    expect(objectsRes.status).toBe(200);
    const objects = (await objectsRes.json()) as any;
    expect(objects.namingPriority[0]).toBe("computational-theory");
    expect(objects.objects.length).toBeGreaterThan(60);
    expect(objects.models.map((model: any) => model.id)).toContain("moore");

    const caps = (await capsRes.json()) as any;
    expect(caps.profiles.length).toBeGreaterThanOrEqual(8);
    expect(caps.profiles.map((profile: any) => profile.family)).toContain("omc");
    expect(caps.profiles.map((profile: any) => profile.family)).toContain("oma");

    const options = (await optionsRes.json()) as any;
    expect(options.ok).toBe(true);
    expect(options.options.machineKinds.map((choice: any) => choice.value)).toContain("moore");
    expect(options.options.events.map((choice: any) => choice.value)).toContain("prompt");
    expect(options.options.stateNameCandidates.map((choice: any) => choice.value)).toContain("Q1");

    const formats = (await formatsRes.json()) as any;
    expect(formats.chosen).toBe("scxml");
    expect(formats.topThree).toHaveLength(3);
  });

  test("compiles SCXML via POST, steps it, and exports SCXML", async () => {
    const xml = readFileSync(EXAMPLE_PATH, "utf8");
    const compileRes = await fetch(`${running.url}/api/automaton/compile-scxml`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: "http://127.0.0.1:4132", ...running.authHeaders },
      body: JSON.stringify({ scxml: xml }),
    });
    expect(compileRes.status).toBe(201);
    const compiled = (await compileRes.json()) as any;
    expect(compiled.ok).toBe(true);
    expect(compiled.automaton.name).toBe("SCXML Agent Loop");
    const automatonId = compiled.automaton.automatonId as string;

    const stepRes = await fetch(`${running.url}/api/automaton/step`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: "http://127.0.0.1:4132", ...running.authHeaders },
      body: JSON.stringify({ automatonId, event: "prompt" }),
    });
    expect(stepRes.status).toBe(200);
    const stepped = (await stepRes.json()) as any;
    expect(stepped.automaton.currentState).toBe("PLAN");

    const exportRes = await fetch(`${running.url}/api/automaton/${automatonId}/export.scxml`);
    expect(exportRes.status).toBe(200);
    const exported = (await exportRes.json()) as any;
    expect(exported.format).toBe("scxml");
    expect(exported.scxml).toContain("<scxml");
    expect(exported.scxml).toContain('moore:name="SCXML Agent Loop"');

    const rawRes = await fetch(`${running.url}/api/automaton/${automatonId}/export.scxml?raw=1`);
    expect(rawRes.status).toBe(200);
    expect(rawRes.headers.get("content-type")).toContain("application/scxml+xml");
    expect(await rawRes.text()).toContain("</scxml>");
  });

  test("compiles an enumerated structured definition and rejects free-form values", async () => {
    const okRes = await fetch(`${running.url}/api/automaton/compile-definition`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: "http://127.0.0.1:4132", ...running.authHeaders },
      body: JSON.stringify({
        name: "Structured Moore Machine",
        machineKind: "moore",
        states: [
          { id: "Q1", kind: "initial", output: "0" },
          { id: "Q2", kind: "accept", output: "1" },
        ],
        transitions: [{ from: "Q1", to: "Q2", event: "0" }],
      }),
    });
    expect(okRes.status).toBe(201);
    const okBody = (await okRes.json()) as any;
    expect(okBody.ok).toBe(true);
    expect(okBody.automaton.states.map((state: any) => state.id)).toEqual(["Q1", "Q2"]);

    const badRes = await fetch(`${running.url}/api/automaton/compile-definition`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: "http://127.0.0.1:4132", ...running.authHeaders },
      body: JSON.stringify({
        name: "free text name",
        machineKind: "moore",
        states: [
          { id: "Q1", kind: "initial" },
          { id: "TYPED STATE", kind: "normal" },
        ],
        transitions: [{ from: "Q1", to: "TYPED STATE", event: "typed event" }],
      }),
    });
    expect(badRes.status).toBe(400);
    const badBody = (await badRes.json()) as any;
    expect(badBody.ok).toBe(false);
    expect(Array.isArray(badBody.errors)).toBe(true);
    expect(badBody.errors.length).toBeGreaterThan(0);
  });

  test("validation uses the same enumerated options as the options endpoint", () => {
    const options = buildMooreOptions({});
    const ok = validateStructuredDefinition(
      {
        name: "Structured Moore Machine",
        states: [
          { id: "Q1", kind: "initial" },
          { id: "Q2", kind: "accept" },
        ],
        transitions: [{ from: "Q1", to: "Q2", event: "0" }],
      },
      options,
    );
    expect(ok.ok).toBe(true);
  });
});
