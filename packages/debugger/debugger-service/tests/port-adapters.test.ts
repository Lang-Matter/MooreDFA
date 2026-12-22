import { describe, expect, test } from "bun:test";
import { translateBreakpointRule, translateControlResponse } from "../src/port-adapters.ts";
import type { BreakpointRule, ClaudeControlResponse } from "../src/claude-step-debugger.ts";

describe("Epoch 9: Thin Port-at-Boundary Harness Adapters", () => {
  const sampleRule: BreakpointRule = {
    ruleId: "bp-port1",
    toolPattern: "^Bash$",
    action: "pause",
    reason: "Step-inspect shell command",
    enabled: true,
    createdAt: new Date().toISOString(),
  };

  const sampleResp: ClaudeControlResponse = {
    type: "control_response",
    response: {
      subtype: "success",
      request_id: "req-99",
      response: { behavior: "deny", message: "Paused" },
    },
    debuggerMeta: { ruleId: "bp-port1", action: "pause", causalCutSeq: 42, pausedForStep: true },
  };

  test("translates canonical Claude Code rules and responses to Codex CLI, OpenCode, and Antigravity cleanly", () => {
    const codex = translateBreakpointRule("codex-cli", sampleRule);
    expect(codex.interceptMethod).toBe("item/commandExecution/requestApproval");
    expect(codex.decision).toBe("denied");

    const opencode = translateBreakpointRule("opencode", sampleRule);
    expect(opencode.pluginHook).toBe("permission.ask");
    expect(opencode.decision).toBe("ask");

    const agy = translateBreakpointRule("antigravity", sampleRule);
    expect(agy.resourceUri).toBe("ui://cdp-visual-debugger/app.html");

    const codexResp = translateControlResponse("codex-cli", sampleResp) as any;
    expect(codexResp.jsonrpc).toBe("2.0");
    expect(codexResp.result.decision).toBe("denied");
    expect(codexResp.result.causalCutSeq).toBe(42);
  });
});
