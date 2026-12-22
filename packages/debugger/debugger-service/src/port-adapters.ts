import type { BreakpointRule, ClaudeControlResponse } from "./claude-step-debugger.ts";

export type TargetHarness = "codex-cli" | "opencode" | "antigravity";

/**
 * Thin <150-LOC Port-at-Boundary translator.
 * Converts canonical Claude Code Debugger breakpoint rules & control responses
 * into target harness wire formats without coupling to external repos.
 */
export function translateBreakpointRule(target: TargetHarness, rule: BreakpointRule) {
  if (target === "codex-cli") {
    const rpcMethod = /bash|exec|shell/i.test(rule.toolPattern)
      ? "item/commandExecution/requestApproval"
      : "item/fileChange/requestApproval";
    return {
      target,
      protocol: "codex-app-server-jsonrpc-v2",
      interceptMethod: rpcMethod,
      decision: rule.action === "allow" || rule.action === "mutate" ? "approved" : "denied",
      reason: rule.reason,
      ruleId: rule.ruleId,
    };
  }

  if (target === "opencode") {
    return {
      target,
      protocol: "opencode-plugin-and-sse",
      pluginHook: rule.action === "pause" ? "permission.ask" : "tool.execute.before",
      sseEventFilter: ["permission.asked", "file.edited", "message.part.delta"],
      toolPattern: rule.toolPattern,
      decision: rule.action === "deny" ? "reject" : rule.action === "pause" ? "ask" : "allow",
      reason: rule.reason,
      ruleId: rule.ruleId,
    };
  }

  return {
    target: "antigravity",
    protocol: "antigravity-mcp-app",
    resourceUri: "ui://cdp-visual-debugger/app.html",
    toolPattern: rule.toolPattern,
    action: rule.action,
    reason: rule.reason,
    ruleId: rule.ruleId,
  };
}

export function translateControlResponse(target: TargetHarness, resp: ClaudeControlResponse) {
  const allowed = resp.response.response.behavior === "allow";
  if (target === "codex-cli") {
    return {
      jsonrpc: "2.0",
      id: resp.response.request_id,
      result: {
        decision: allowed ? "approved" : "denied",
        causalCutSeq: resp.debuggerMeta.causalCutSeq,
      },
    };
  }
  if (target === "opencode") {
    return {
      type: "permission.response",
      requestId: resp.response.request_id,
      allow: allowed,
      updatedInput: resp.response.response.updatedInput ?? null,
      causalCutSeq: resp.debuggerMeta.causalCutSeq,
    };
  }
  return {
    harness: "antigravity",
    requestId: resp.response.request_id,
    allow: allowed,
    pausedForStep: resp.debuggerMeta.pausedForStep,
    causalCutSeq: resp.debuggerMeta.causalCutSeq,
  };
}
