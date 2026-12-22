import { describe, expect, test } from "bun:test";
import path from "node:path";
import { OMC_WORKFLOW_PRESETS, scanOmcFullCatalog } from "../src/omc-feature-bridge.ts";
import { compileNaturalLanguageToAutomaton } from "../src/nl-automaton-compiler.ts";

describe("Epoch 12: Full Oh My Claude Code (v5.14.0) Subsystem Bridge & Presets", () => {
  test("indexes all OMC subsystems (100% coverage), skills, agents, and hook modules from local oh-my-claudecode/src", () => {
    const root = path.resolve(import.meta.dir, "..", "..");
    const cat = scanOmcFullCatalog(root, true);

    expect(cat.omcVersion).toContain("5.");
    expect(cat.subsystemsTotal).toBeGreaterThanOrEqual(25);
    expect(cat.coveragePct).toBe(100);
    expect(cat.totalSourceFiles).toBeGreaterThan(500);
    expect(cat.skillsDiscovered.length).toBeGreaterThan(10);
    expect(cat.agentModulesDiscovered.length).toBeGreaterThan(3);
    expect(cat.hookModulesDiscovered.length).toBeGreaterThan(10);
    expect(cat.presets.length).toBe(7);

    // Every OMC & Classic Moore preset compiles cleanly into a deadlock-free classic automaton
    for (const preset of OMC_WORKFLOW_PRESETS) {
      const aut = compileNaturalLanguageToAutomaton(preset.name, preset.naturalLanguage);
      expect(aut.states.length).toBeGreaterThanOrEqual(4);
      expect(aut.transitions.length).toBeGreaterThanOrEqual(4);
      expect(aut.liveness.deadlockFree).toBe(true);
    }

    const moore = compileNaturalLanguageToAutomaton(
      OMC_WORKFLOW_PRESETS[0]!.name,
      OMC_WORKFLOW_PRESETS[0]!.naturalLanguage,
    );
    expect(moore.states.find((s) => s.id === "Q2")?.output).toBe("1");
    expect(moore.states.find((s) => s.id === "Q4")?.output).toBe("0");
  });
});
