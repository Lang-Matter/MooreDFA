import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ClaudeStepDebugger } from "../src/claude-step-debugger.ts";
import { InteractiveStepQueue } from "../src/step-queue.ts";
import { assertAllowedHookCommand, HookCommandPolicyError } from "../src/hook-breakpoint-bridge.ts";
import { auditHooksConfig, dryRunHook } from "../../plugins/omc-hook-debugger/src/hook-debugger.ts";

describe("Wave 0 wiring: step-queue timeout/abort cleanup", () => {
  test("synthesizes cancelled tool_result placeholders on timeout and abort and persists them", async () => {
    const queue = new InteractiveStepQueue(":memory:");
    try {
      const timed = queue.enqueuePause({
        sessionId: "sess-1",
        toolName: "Bash",
        toolCallId: "tu_timeout",
        stateId: "BUILD",
        reason: "pause before shell",
        toolInput: { command: "git status" },
      });
      expect(timed.toolCallId).toBe("tu_timeout");

      const waited = await queue.waitForResolution(timed.breakId, 60, true);
      expect(waited.timedOut).toBe(true);
      expect(waited.break.status).toBe("denied");
      expect(waited.repairedToolResult).toBeDefined();
      expect(waited.repairedToolResult!.type).toBe("tool_result");
      expect(waited.repairedToolResult!.tool_use_id).toBe("tu_timeout");
      expect(waited.repairedToolResult!.cancelled).toBe(true);
      expect(waited.repairedToolResult!.is_error).toBe(true);
      expect(waited.repairedToolResult!.reason).toBe("timeout");
      expect(waited.repairedToolResult!.content).toContain("timeout");
      expect((waited.break.resolutionJson as Record<string, unknown>).toolResult).toEqual(
        waited.repairedToolResult,
      );
      expect(queue.getBreak(timed.breakId)?.resolutionJson?.toolResult).toEqual(waited.repairedToolResult);

      const aborted = queue.enqueuePause({
        sessionId: "sess-2",
        toolName: "Edit",
        toolCallId: "tu_abort",
        stateId: "BUILD",
        reason: "pause before edit",
        toolInput: { file: "a.ts" },
      });
      const controller = new AbortController();
      const pending = queue.waitForResolution(aborted.breakId, 5000, true, controller.signal);
      setTimeout(() => controller.abort(), 20);
      const abortRes = await pending;
      expect(abortRes.timedOut).toBe(true);
      expect(abortRes.break.status).toBe("denied");
      expect(abortRes.repairedToolResult?.tool_use_id).toBe("tu_abort");
      expect(abortRes.repairedToolResult?.reason).toBe("aborted");
      expect(abortRes.repairedToolResult?.cancelled).toBe(true);
      expect((abortRes.break.resolutionJson as Record<string, unknown>).toolResult).toEqual(
        abortRes.repairedToolResult,
      );
    } finally {
      queue.close();
    }
  });
});

describe("Wave 0 wiring: claude-step-debugger NDJSON reconstruction", () => {
  test("repairs orphaned tool_use calls and strips dangling tool_results during span reconstruction", () => {
    const dir = mkdtempSync(join(tmpdir(), "i82-ndjson-"));
    const dbg = new ClaudeStepDebugger(join(dir, "step.sqlite"));
    try {
      const ndjson = [
        JSON.stringify({
          type: "assistant",
          message: {
            content: [{ type: "tool_use", id: "tu_orphan", name: "Bash", input: { command: "ls" } }],
          },
        }),
        JSON.stringify({
          type: "user",
          message: {
            content: [{ type: "tool_result", tool_use_id: "tu_ghost", content: "dangling result" }],
          },
        }),
      ];
      const result = dbg.ingestNdjsonStream("sess-ndjson", ndjson, { repairReason: "breakpoint_paused" });
      expect(result.toolPairRepair.synthesized).toBe(1);
      expect(result.toolPairRepair.removedDangling).toBe(1);
      expect(result.toolPairRepair.orphanedToolUseIds).toEqual(["tu_orphan"]);
      const repairedResult = result.repairedToolPairs.find((message) => {
        if (!Array.isArray(message.content)) return false;
        return message.content.some(
          (block: any) => block?.type === "tool_result" && block?.tool_use_id === "tu_orphan",
        );
      });
      expect(repairedResult).toBeDefined();
      const span = dbg.listSpans("sess-ndjson", 20).find((entry) => entry.toolName === "tool_result_repair");
      expect(span).toBeDefined();
      expect((span!.payload as any).synthesized[0].tool_use_id).toBe("tu_orphan");
      expect((span!.payload as any).synthesized[0].reason).toBe("breakpoint_paused");
    } finally {
      dbg.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("records a repair span when only dangling tool_results were stripped", () => {
    const dir = mkdtempSync(join(tmpdir(), "i82-ndjson-dangling-"));
    const dbg = new ClaudeStepDebugger(join(dir, "step.sqlite"));
    try {
      const ndjson = [
        JSON.stringify({
          type: "user",
          message: { content: [{ type: "tool_result", tool_use_id: "tu_ghost", content: "dangling" }] },
        }),
      ];
      const result = dbg.ingestNdjsonStream("sess-dangling", ndjson);
      expect(result.toolPairRepair.changed).toBe(true);
      expect(result.toolPairRepair.removedDangling).toBe(1);
      const span = dbg.listSpans("sess-dangling", 20).find((entry) => entry.toolName === "tool_result_repair");
      expect(span).toBeDefined();
      expect((span!.payload as any).repairedToolPairs).toEqual([]);
      expect(result.repairedToolPairs).toEqual([]);
    } finally {
      dbg.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("leaves complete tool_use/tool_result pairs untouched and idempotent", () => {
    const dir = mkdtempSync(join(tmpdir(), "i82-ndjson-ok-"));
    const dbg = new ClaudeStepDebugger(join(dir, "step.sqlite"));
    try {
      const ndjson = [
        JSON.stringify({
          type: "assistant",
          message: {
            content: [{ type: "tool_use", id: "tu_ok", name: "Read", input: { file: "a.ts" } }],
          },
        }),
        JSON.stringify({
          type: "user",
          message: {
            content: [{ type: "tool_result", tool_use_id: "tu_ok", content: "contents" }],
          },
        }),
      ];
      const result = dbg.ingestNdjsonStream("sess-complete", ndjson);
      expect(result.toolPairRepair.changed).toBe(false);
      expect(result.toolPairRepair.synthesized).toBe(0);
      expect(result.toolPairRepair.removedDangling).toBe(0);
      expect(dbg.listSpans("sess-complete", 20).some((span) => span.toolName === "tool_result_repair")).toBe(false);
    } finally {
      dbg.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("Wave 2 wiring: parser-aware permissions in hook bridge and hook debugger", () => {
  test("assertAllowedHookCommand blocks UNC, device, traversal, and shell metacharacter commands", () => {
    const dir = mkdtempSync(join(tmpdir(), "i82-hookperm-"));
    try {
      mkdirSync(join(dir, "hooks"), { recursive: true });
      const script = join(dir, "hooks", "ok.mjs");
      writeFileSync(script, "process.exit(0);\n", "utf8");
      expect(() => assertAllowedHookCommand(dir, `bun "${script}"`)).not.toThrow();
      expect(() => assertAllowedHookCommand(dir, "type \\\\server\\share\\secret.txt")).toThrow(
        HookCommandPolicyError,
      );
      expect(() => assertAllowedHookCommand(dir, "type \\\\?\\C:\\Windows\\win.ini")).toThrow(
        HookCommandPolicyError,
      );
      expect(() => assertAllowedHookCommand(dir, "type \\\\.\\pipe\\evil")).toThrow(HookCommandPolicyError);
      expect(() => assertAllowedHookCommand(dir, "cat ../../etc/passwd")).toThrow(HookCommandPolicyError);
      expect(() => assertAllowedHookCommand(dir, "echo hi > out.txt")).toThrow(HookCommandPolicyError);
      expect(() => assertAllowedHookCommand(dir, "echo $(id)")).toThrow(HookCommandPolicyError);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("auditHooksConfig and dryRunHook fail closed on unsafe hook commands", async () => {
    const dir = mkdtempSync(join(tmpdir(), "i82-hookaudit-"));
    try {
      mkdirSync(join(dir, ".claude"), { recursive: true });
      writeFileSync(
        join(dir, ".claude", "settings.json"),
        JSON.stringify({
          hooks: {
            PreToolUse: [
              {
                matcher: "^Bash$",
                hooks: [
                  { type: "command", command: "type \\\\server\\share\\secret.txt" },
                  { type: "command", command: "cat ../../etc/passwd" },
                ],
              },
            ],
          },
        }),
        "utf8",
      );
      const report = auditHooksConfig(dir);
      const unsafe = report.findings.filter((finding) => finding.code === "UNSAFE_HOOK_COMMAND");
      expect(unsafe.length).toBeGreaterThanOrEqual(2);

      let thrown: unknown = null;
      try {
        await dryRunHook("echo $(id)", {}, { cwd: dir });
      } catch (err) {
        thrown = err;
      }
      expect(thrown).toBeInstanceOf(Error);
      expect((thrown as Error).message).toContain("permission evaluator");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
