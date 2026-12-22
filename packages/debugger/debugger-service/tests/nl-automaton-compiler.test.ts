import { describe, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  AutomatonDebuggerStore,
  compileNaturalLanguageToAutomaton,
} from "../src/nl-automaton-compiler.ts";

describe("Epoch 11: Natural-Language to Classic State Machine Compiler & Time-Travel Store", () => {
  test("compiles plain English rules into formal deadlock-free automaton with breakpoints and Mermaid", () => {
    const nl = [
      "Start at PLAN.",
      "PLAN -> BUILD on spec_locked.",
      "When entering BUILD, pause Bash and Edit.",
      "BUILD -> VERIFY on tests_green.",
      "If VERIFY fails, loop back to BUILD.",
      "VERIFY -> SHIP on all_passed.",
      "Accept at SHIP.",
    ].join("\n");

    const compiled = compileNaturalLanguageToAutomaton("Classic Dev Automaton", nl);
    expect(compiled.initialState).toBe("PLAN");
    expect(compiled.acceptStates).toContain("SHIP");
    expect(compiled.states.length).toBe(4);
    expect(compiled.transitions.length).toBe(4);
    expect(compiled.liveness.deadlockFree).toBe(true);
    expect(compiled.mermaid).toContain("stateDiagram-v2");
    const buildNode = compiled.states.find((s) => s.id === "BUILD");
    expect(buildNode?.breakpointTools).toEqual(["Bash", "Edit"]);
  });

  test("persists compile -> step -> breakpointHit -> freeze -> non-destructive time-travel rewind in SQLite WAL", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "nl-aut-"));
    const store = new AutomatonDebuggerStore(path.join(tmpDir, "aut.sqlite"));

    const seeded = store.listAutomatons();
    expect(seeded.length).toBe(1);
    const autId = seeded[0]!.automatonId;

    const s1 = store.step(autId, { event: "charter_ready" });
    expect(s1.automaton.currentState).toBe("SPEC_LOCK");
    const s2 = store.step(autId, { event: "wip1_claimed" });
    expect(s2.automaton.currentState).toBe("IMPLEMENT");
    expect(s2.frame.breakpointHit).toBe(true);

    // Freeze blocks stepping
    store.setFrozen(autId, true);
    expect(() => store.step(autId, {})).toThrow(/FROZEN/);
    store.setFrozen(autId, false);

    // Time-travel rewind to step 1 preserves future frames
    const rewound = store.timeTravel(autId, 1);
    expect(rewound.currentState).toBe("SPEC_LOCK");
    expect(rewound.stepCount).toBe(1);
    expect(store.listFrames(autId).length).toBe(2);

    store.close();
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
  });
});
