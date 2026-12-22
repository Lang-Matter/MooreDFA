import { describe, expect, test } from "bun:test";
import {
  applyAutocompleteSelection,
  detectAutocompleteTrigger,
  filterAutocompleteOptions,
  type AutocompleteOption,
} from "../ui/autocomplete.ts";
import { formatTargetedPrompt } from "../ui/prompt-format.ts";

const OPTIONS: AutocompleteOption[] = [
  {
    id: "22222222-0000-4000-8000-000000000002",
    insertLabel: "PR #1 Dev Orchestrator",
    role: "PR #1 Dev Orchestrator",
    typeName: "dev-orchestrator",
    shortId: "22222222",
    omaStatus: "custom-defined",
    liveStatus: "running",
    parentRole: "Root Orchestrator",
  },
  {
    id: "33333333-0000-4000-8000-000000000003",
    insertLabel: "Security QA",
    role: "Security QA",
    typeName: "qa-reviewer",
    shortId: "33333333",
    omaStatus: "oma-registered",
    liveStatus: "idle",
    parentRole: "PR #1 Dev Orchestrator",
  },
  {
    id: "44444444-0000-4000-8000-000000000004",
    insertLabel: "Old Worker",
    role: "Old Worker",
    typeName: "backend-engineer",
    shortId: "44444444",
    omaStatus: "oma-registered",
    liveStatus: "killed",
    parentRole: "PR #1 Dev Orchestrator",
  },
];

describe("autocomplete helpers", () => {
  test("triggers on [ and { after start, whitespace, or slash commands", () => {
    expect(detectAutocompleteTrigger("[", 1)).toEqual({
      delimiter: "[",
      closeChar: "]",
      startIndex: 0,
      endIndex: 1,
      query: "",
    });
    expect(detectAutocompleteTrigger("/oma-orchestration [dev", 23)).toEqual({
      delimiter: "[",
      closeChar: "]",
      startIndex: 19,
      endIndex: 23,
      query: "dev",
    });
    expect(detectAutocompleteTrigger("/reply-agent {qa", 16)).toEqual({
      delimiter: "{",
      closeChar: "}",
      startIndex: 13,
      endIndex: 16,
      query: "qa",
    });
  });

  test("ignores closed tokens, newlines, identifier subscripts, and nested mismatched delimiters", () => {
    expect(detectAutocompleteTrigger("/reply-agent [QA] hello", 23)).toBeNull();
    expect(detectAutocompleteTrigger("line1 [open\nline2", 17)).toBeNull();
    expect(detectAutocompleteTrigger("arr[0", 5)).toBeNull();
    expect(detectAutocompleteTrigger("/oma-orchestration [foo {bar", 28)).toBeNull();
    expect(detectAutocompleteTrigger("/reply-agent {foo [bar", 22)).toBeNull();
  });

  test("filters and sorts running > idle > killed", () => {
    expect(filterAutocompleteOptions(OPTIONS, "").map((o) => o.liveStatus)).toEqual(["running", "idle", "killed"]);
    expect(filterAutocompleteOptions(OPTIONS, "qa-rev").map((o) => o.role)).toEqual(["Security QA"]);
    expect(filterAutocompleteOptions(OPTIONS, "44444").map((o) => o.role)).toEqual(["Old Worker"]);
  });

  test("replaces trigger with matched bracket pair and preserves surrounding text", () => {
    const text = "/reply-agent {qa audit this";
    const trigger = detectAutocompleteTrigger(text, 16)!;
    const applied = applyAutocompleteSelection(text, trigger, "Security QA", true);
    expect(applied.nextText).toBe("/reply-agent {Security QA} audit this");
    expect(applied.nextCursorPos).toBe("/reply-agent {Security QA}".length);

    const withCloser = "[dev] run";
    const t2 = detectAutocompleteTrigger(withCloser, 4)!;
    const a2 = applyAutocompleteSelection(withCloser, t2, "PR #1 Dev Orchestrator", true);
    expect(a2.nextText).toBe("[PR #1 Dev Orchestrator] run");
  });

  test("formatTargetedPrompt preserves [P0] in spawn-new mode and preserves slashPrefix with [Role]", () => {
    const nested = formatTargetedPrompt({
      dispatchMode: "spawn-new-orchestrator",
      newOrchestratorRole: "Audit Orch",
      spawnScope: "nested-sub-orchestrator",
      recipient: { mode: "general" },
      body: "[P0] Fix strict CSP regressions",
    });
    expect(nested).toBe("/oma-orchestration [spawn-new: Audit Orch] [P0] Fix strict CSP regressions");

    const newSess = formatTargetedPrompt({
      dispatchMode: "spawn-new-orchestrator",
      newOrchestratorRole: "Release Orch",
      spawnScope: "new-session",
      recipient: { mode: "general" },
      body: "/oma-orchestration [spawn-new: Old] [P0] Ship dev build",
    });
    expect(newSess).toBe("Role: Release Orch\n\n[P0] Ship dev build");

    const targeted = formatTargetedPrompt({
      slashPrefix: "/reply-agent",
      dispatchMode: "existing",
      recipient: {
        mode: "target",
        conversationId: "33333333-0000-4000-8000-000000000003",
        role: "Security QA",
        typeName: "qa-reviewer",
        syntaxToken: "[Security QA]",
      },
      body: "[Security QA] audit diff",
    });
    expect(targeted).toBe("/reply-agent [Security QA] audit diff");

    // Escaped \] inside spawn-new role leaves no stray closing bracket
    const escapedSpawn = formatTargetedPrompt({
      dispatchMode: "spawn-new-orchestrator",
      newOrchestratorRole: "QA [2]",
      spawnScope: "nested-sub-orchestrator",
      recipient: { mode: "general" },
      body: "/oma-orchestration [spawn-new: Foo \\[1\\]] Fix auth",
    });
    expect(escapedSpawn).toBe("/oma-orchestration [spawn-new: QA \\[2\\]] Fix auth");

    // General mode does NOT double-prefix an existing /reply-agent [QA] command
    const noDoublePrefix = formatTargetedPrompt({
      slashPrefix: "/oma-orchestration",
      dispatchMode: "existing",
      recipient: { mode: "general" },
      body: "/reply-agent [QA] check this",
    });
    expect(noDoublePrefix).toBe("/reply-agent [QA] check this");

    // Bracket-depth-aware scanner strips nested `[spawn-new: QA [v2]]` and keeps `[P0] fix`
    const nestedSpawn = formatTargetedPrompt({
      dispatchMode: "spawn-new-orchestrator",
      newOrchestratorRole: "New Lead",
      spawnScope: "new-session",
      recipient: { mode: "general" },
      body: "/oma-orchestration [spawn-new: QA [v2]] [P0] fix",
    });
    expect(nestedSpawn).toBe("Role: New Lead\n\n[P0] fix");
  });
});
