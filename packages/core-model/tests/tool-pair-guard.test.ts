import { describe, expect, test } from "bun:test";
import {
  cancelledToolResultContent,
  makeCancelledToolResult,
  repairOrphanedToolResults,
  synthesizeCancelledToolResult,
  type GuardMessage,
} from "../src/tool-pair-guard.ts";

describe("tool-pair-guard: repairOrphanedToolResults", () => {
  test("synthesizes a deterministic cancelled tool_result placeholder for an orphaned tool_use", () => {
    const input: GuardMessage[] = [
      { role: "user", content: "run the tool" },
      {
        role: "assistant",
        content: [
          { type: "text", text: "calling tool" },
          { type: "tool_use", id: "tu_1", name: "Bash", input: { command: "ls" } },
        ],
      },
    ];

    const first = repairOrphanedToolResults(input, { reason: "timeout" });
    expect(first.changed).toBe(true);
    expect(first.synthesized).toHaveLength(1);
    expect(first.orphanedToolUseIds).toEqual(["tu_1"]);
    expect(first.synthesized[0]).toEqual({
      type: "tool_result",
      tool_use_id: "tu_1",
      content: cancelledToolResultContent("timeout", "Bash"),
      is_error: true,
      cancelled: true,
      reason: "timeout",
    });
    expect(first.messages).toHaveLength(3);
    expect(first.messages[1]!.role).toBe("assistant");
    expect(first.messages[2]).toEqual({
      role: "tool",
      content: [first.synthesized[0]],
    });
    expect(input).toHaveLength(2);

    const second = repairOrphanedToolResults(first.messages, { reason: "timeout" });
    expect(second.changed).toBe(false);
    expect(second.synthesized).toHaveLength(0);
    expect(second.removedDangling).toBe(0);
    expect(second.removedDuplicates).toBe(0);
    expect(second.messages).toEqual(first.messages);
    expect(JSON.stringify(repairOrphanedToolResults(input, { reason: "timeout" }))).toBe(
      JSON.stringify(first),
    );
  });

  test("strips dangling tool_result blocks with no matching tool_use and removes empty messages", () => {
    const input: GuardMessage[] = [
      { role: "tool", content: [{ type: "tool_result", tool_use_id: "ghost", content: "orphan" }] },
      {
        role: "assistant",
        content: [{ type: "tool_use", id: "tu_ok", name: "Read" }],
      },
      {
        role: "user",
        content: [
          { type: "tool_result", tool_use_id: "tu_ok", content: "file contents" },
          { type: "tool_result", tool_use_id: "ghost2", content: "dangling" },
          { type: "text", text: "keep me" },
        ],
      },
    ];

    const result = repairOrphanedToolResults(input);
    expect(result.removedDangling).toBe(2);
    expect(result.synthesized).toHaveLength(0);
    expect(result.changed).toBe(true);
    expect(result.messages).toHaveLength(2);
    expect(result.messages[0]).toEqual({
      role: "assistant",
      content: [{ type: "tool_use", id: "tu_ok", name: "Read" }],
    });
    expect(result.messages[1]!.content).toEqual([
      { type: "tool_result", tool_use_id: "tu_ok", content: "file contents" },
      { type: "text", text: "keep me" },
    ]);
  });

  test("strips duplicate tool_result blocks and flat duplicate tool messages (first result wins)", () => {
    const input: GuardMessage[] = [
      {
        role: "assistant",
        content: [
          { type: "tool_use", id: "tu_a", name: "Bash" },
          { type: "tool_use", id: "tu_b", name: "Edit" },
        ],
      },
      {
        role: "user",
        content: [
          { type: "tool_result", tool_use_id: "tu_a", content: "first" },
          { type: "tool_result", tool_use_id: "tu_a", content: "duplicate" },
        ],
      },
      { role: "tool", tool_call_id: "tu_b", content: "flat first" },
      { role: "tool", tool_call_id: "tu_b", content: "flat duplicate" },
      { role: "tool", tool_call_id: "tu_missing", content: "dangling flat" },
    ];

    const result = repairOrphanedToolResults(input);
    expect(result.removedDuplicates).toBe(2);
    expect(result.removedDangling).toBe(1);
    expect(result.synthesized).toHaveLength(0);
    expect(result.messages).toHaveLength(3);
    expect((result.messages[1]!.content as any[])[0].content).toBe("first");
    expect(result.messages[2]).toEqual({ role: "tool", tool_call_id: "tu_b", content: "flat first" });

    const again = repairOrphanedToolResults(result.messages);
    expect(again.changed).toBe(false);
    expect(again.messages).toEqual(result.messages);
  });

  test("repairs multiple orphans in order without disturbing already matched pairs", () => {
    const input: GuardMessage[] = [
      {
        role: "assistant",
        content: [
          { type: "tool_use", id: "tu_1", name: "A" },
          { type: "tool_use", id: "tu_2", name: "B" },
        ],
      },
      { role: "user", content: [{ type: "tool_result", tool_use_id: "tu_1", content: "ok" }] },
      {
        role: "assistant",
        content: [
          { type: "tool_use", id: "tu_3", name: "C" },
          { type: "tool_use", id: "tu_4", name: "D" },
        ],
      },
    ];

    const result = repairOrphanedToolResults(input, { reason: "breakpoint_paused" });
    expect(result.orphanedToolUseIds).toEqual(["tu_2", "tu_3", "tu_4"]);
    expect(result.synthesized.map((block) => block.tool_use_id)).toEqual(["tu_2", "tu_3", "tu_4"]);
    expect(result.messages.map((message) => message.role)).toEqual([
      "assistant",
      "user",
      "tool",
      "assistant",
      "tool",
    ]);
    expect(result.messages[2]!.content).toEqual([result.synthesized[0]]);
    expect(result.messages[4]!.content).toEqual([result.synthesized[1], result.synthesized[2]]);
  });

  test("makeCancelledToolResult and synthesizeCancelledToolResult are deterministic", () => {
    const direct = makeCancelledToolResult("tu_x", "Write", "aborted");
    expect(direct).toEqual({
      type: "tool_result",
      tool_use_id: "tu_x",
      content: "[tool_result cancelled: aborted (Write)]",
      is_error: true,
      cancelled: true,
      reason: "aborted",
    });
    expect(synthesizeCancelledToolResult("tu_x", "Write", "aborted", { path: "a.ts" })).toEqual(direct);
    expect(synthesizeCancelledToolResult("tu_y", undefined, "forked")).toEqual({
      type: "tool_result",
      tool_use_id: "tu_y",
      content: "[tool_result cancelled: forked]",
      is_error: true,
      cancelled: true,
      reason: "forked",
    });
  });
});
