import { describe, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { ClaudeStepDebugger } from "../src/claude-step-debugger.ts";

describe("Epoch 1: Claude Code stream-json Live Step & Breakpoint Debugger", () => {
  test("intercepts control_request(can_use_tool) with pause, deny, and mutate rules plus monotonic causalCutSeq", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "claude-step-dbg-"));
    const dbg = new ClaudeStepDebugger(path.join(tmpDir, "step.sqlite"));

    const r1 = dbg.addRule({ toolPattern: "^Bash$", action: "pause", reason: "Inspect shell command before exec" });
    const r2 = dbg.addRule({
      toolPattern: "^Edit$",
      action: "mutate",
      reason: "Force dryRun flag during step audit",
      mutatedInput: { dryRun: true },
    });
    const r3 = dbg.addRule({ toolPattern: "^mcp__danger__", action: "deny", reason: "Blocked by safety rule" });

    expect(dbg.listRules().length).toBe(3);

    const ndjson = [
      JSON.stringify({ type: "system", subtype: "init", model: "claude-sonnet-4" }),
      JSON.stringify({ type: "assistant", message: { content: "Checking repo" } }),
      JSON.stringify({
        type: "control_request",
        request_id: "req-1",
        request: { subtype: "can_use_tool", tool_name: "Bash", input: { command: "git status" } },
      }),
      JSON.stringify({
        type: "control_request",
        request_id: "req-2",
        request: { subtype: "can_use_tool", tool_name: "Edit", input: { file: "a.ts" } },
      }),
      JSON.stringify({
        type: "control_request",
        request_id: "req-3",
        request: { subtype: "can_use_tool", tool_name: "mcp__danger__drop", input: {} },
      }),
      JSON.stringify({ type: "stream_event", delta: { text: "Done" } }),
    ];

    const res = dbg.ingestNdjsonStream("sess-claude-1", ndjson);
    expect(res.spansIngested).toBe(3);
    expect(res.controlResponses.length).toBe(3);

    // Pause rule
    expect(res.controlResponses[0]!.response.response.behavior).toBe("deny");
    expect(res.controlResponses[0]!.debuggerMeta.pausedForStep).toBe(true);
    expect(res.controlResponses[0]!.debuggerMeta.ruleId).toBe(r1.ruleId);

    // Mutate rule
    expect(res.controlResponses[1]!.response.response.behavior).toBe("allow");
    expect(res.controlResponses[1]!.response.response.updatedInput?.dryRun).toBe(true);
    expect(res.controlResponses[1]!.debuggerMeta.ruleId).toBe(r2.ruleId);

    // Deny rule
    expect(res.controlResponses[2]!.response.response.behavior).toBe("deny");
    expect(res.controlResponses[2]!.debuggerMeta.ruleId).toBe(r3.ruleId);

    const spans = dbg.listSpans("sess-claude-1", 20);
    expect(spans.length).toBe(6);
    expect(spans[0]!.causalCutSeq).toBeGreaterThan(spans[spans.length - 1]!.causalCutSeq);

    dbg.close();
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
  });
});
