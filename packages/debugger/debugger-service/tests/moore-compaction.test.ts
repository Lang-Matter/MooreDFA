import { describe, expect, test } from "bun:test";
import {
  COMPACTION_CIRCUIT_COOLDOWN_MS,
  COMPACTION_CIRCUIT_FAILURE_THRESHOLD,
  CompactionCircuitBreaker,
  MOORE_COMPACTION_MAX_TRANSITIONS,
  MooreCompactionEngine,
  compactMooreContext,
  consumeRestorationDirective,
  createCheckpointState,
  type MooreCompactionInput,
} from "../src/moore-compaction.ts";

describe("moore-compaction: circuit breaker", () => {
  test("trips after 3 consecutive failures, honors 60s cooldown, resets on success, and supports manual override", () => {
    expect(COMPACTION_CIRCUIT_FAILURE_THRESHOLD).toBe(3);
    expect(COMPACTION_CIRCUIT_COOLDOWN_MS).toBe(60_000);
    const breaker = new CompactionCircuitBreaker();
    const t0 = 1_000_000;
    expect(breaker.status(t0).failureThreshold).toBe(3);
    expect(breaker.status(t0).cooldownMs).toBe(60_000);

    breaker.recordFailure(t0);
    breaker.recordFailure(t0);
    expect(breaker.isOpen(t0)).toBe(false);
    expect(breaker.status(t0).consecutiveFailures).toBe(2);

    breaker.recordSuccess();
    expect(breaker.status(t0).consecutiveFailures).toBe(0);

    breaker.recordFailure(t0);
    breaker.recordFailure(t0);
    expect(breaker.isOpen(t0)).toBe(false);
    const tripped = breaker.recordFailure(t0);
    expect(tripped.open).toBe(true);
    expect(tripped.state).toBe("open");
    expect(tripped.trippedAt).toBe(t0);
    expect(tripped.cooldownRemainingMs).toBe(60_000);

    expect(breaker.isOpen(t0 + 30_000)).toBe(true);
    expect(breaker.cooldownRemainingMs(t0 + 30_000)).toBe(30_000);
    expect(breaker.isOpen(t0 + 59_999)).toBe(true);
    expect(breaker.isOpen(t0 + 60_000)).toBe(false);
    expect(breaker.cooldownRemainingMs(t0 + 60_000)).toBe(0);

    breaker.recordFailure(t0 + 60_000);
    expect(breaker.isOpen(t0 + 61_000)).toBe(true);

    breaker.manualOverride();
    expect(breaker.isOpen(t0 + 70_000)).toBe(false);
    expect(breaker.status(t0 + 70_000).manualOverride).toBe(true);
    expect(breaker.status(t0 + 70_000).trippedAt).toBeNull();
  });
});

describe("moore-compaction: engine breaker integration and manual bypass", () => {
  test("trips after 3 real compaction failures, skips during cooldown, recovers after 60s, and honors manual override", () => {
    let now = 5_000_000;
    const engine = new MooreCompactionEngine({ now: () => now });
    const circular: Record<string, unknown> = { automatonId: "aut-loop", currentState: "Q1" };
    circular.self = circular;

    for (let attempt = 0; attempt < 3; attempt++) {
      const failed = engine.compact({
        activeState: circular,
        transitions: [{ seq: attempt }],
        breaks: [{ breakId: `brk-${attempt}`, status: "paused" }],
      });
      expect(failed.ok).toBe(false);
      expect(failed.compacted).toBe(false);
      expect((failed.error ?? "").toLowerCase()).toMatch(/circular|cyclic/);
      expect(failed.circuitBreaker.consecutiveFailures).toBe(attempt + 1);
      now += 100;
    }
    expect(engine.breaker.isOpen(now)).toBe(true);
    const trippedStatus = engine.breaker.status(now);
    expect(trippedStatus.open).toBe(true);
    expect(trippedStatus.consecutiveFailures).toBe(3);

    const skipped = engine.compact({
      activeState: { automatonId: "aut-ok", currentState: "Q2" },
      breaks: [{ breakId: "brk-paused", status: "paused" }],
    });
    expect(skipped.ok).toBe(false);
    expect(skipped.skipped).toBe(true);
    expect(skipped.compacted).toBe(false);
    expect(skipped.error ?? "").toContain("circuit breaker open");
    expect(skipped.preserved.activeState).toEqual({ automatonId: "aut-ok", currentState: "Q2" });
    expect(skipped.preserved.breaks).toEqual([{ breakId: "brk-paused", status: "paused" }]);

    const trippedAt = engine.breaker.status(now).trippedAt!;
    const beforeCooldown = engine.compact(
      { activeState: { currentState: "Q3" } },
      { nowMs: trippedAt + 59_999 },
    );
    expect(beforeCooldown.skipped).toBe(true);

    now = trippedAt + 60_000;
    const recovered = engine.compact({ activeState: { currentState: "Q4" } }, { nowMs: now });
    expect(recovered.ok).toBe(true);
    expect(recovered.compacted).toBe(true);
    expect(recovered.circuitBreaker.open).toBe(false);
    expect(engine.breaker.status(now).consecutiveFailures).toBe(0);

    for (let attempt = 0; attempt < 3; attempt++) {
      engine.compact({ activeState: circular }, { nowMs: now + attempt });
    }
    expect(engine.breaker.isOpen(now + 3)).toBe(true);

    const bypassed = engine.compact(
      { activeState: { currentState: "Q5" } },
      { manualOverride: true, nowMs: now + 10 },
    );
    expect(bypassed.ok).toBe(true);
    expect(bypassed.compacted).toBe(true);
    expect(bypassed.circuitBreaker.manualOverrideApplied).toBe(true);

    for (let attempt = 0; attempt < 3; attempt++) {
      engine.compact({ activeState: circular }, { nowMs: now + 100 + attempt });
    }
    expect(engine.breaker.isOpen(now + 103)).toBe(true);
    engine.breaker.manualOverride();
    const afterExplicitOverride = engine.compact({ activeState: { currentState: "Q6" } }, { nowMs: now + 104 });
    expect(afterExplicitOverride.ok).toBe(true);
    expect(afterExplicitOverride.compacted).toBe(true);
  });
});

describe("moore-compaction: preservation and one-shot restoration directive", () => {
  test("preserves active state, 25 most recent transitions, paused breakpoints, repaired pairs, and redacts telemetry", () => {
    const activeState = {
      automatonId: "aut-moore-b",
      name: "Moore Machine B",
      currentState: "Q2",
      stepCount: 7,
      frozen: false,
    };
    const transitions = Array.from({ length: 40 }, (_, seq) => ({
      seq,
      from: `Q${seq % 4}`,
      to: `Q${(seq + 1) % 4}`,
      event: seq % 2 === 0 ? "0" : "1",
    }));
    const breaks = [
      { breakId: "brk-1", status: "paused", toolName: "Bash", sessionId: "s1" },
      { breakId: "brk-2", status: "paused", toolName: "Write", sessionId: "s2" },
    ];
    const repairedToolPairs = [
      {
        role: "assistant" as const,
        content: [{ type: "tool_use" as const, id: "tu_1", name: "Bash" }],
      },
      {
        role: "tool" as const,
        content: [
          {
            type: "tool_result" as const,
            tool_use_id: "tu_1",
            content: "[tool_result cancelled: timeout (Bash)]",
            is_error: true,
          },
        ],
      },
    ];
    const telemetry = Array.from({ length: 150 }, (_, index) => ({
      type: "cmd",
      index,
      ...(index === 149 ? { token: "sk-proj-abcdefghijklmnopqrstuvwxyz012345" } : {}),
    }));
    const messages = [
      { role: "system" as const, content: "system-prompt" },
      ...Array.from({ length: 60 }, (_, index) => ({
        role: index % 2 === 0 ? ("user" as const) : ("assistant" as const),
        content: `message-${index}`,
      })),
      {
        role: "assistant" as const,
        content: [{ type: "tool_use" as const, id: "tu_msg_orphan", name: "Edit" }],
      },
    ];

    const input: MooreCompactionInput = {
      activeState,
      transitions,
      breaks,
      repairedToolPairs,
      telemetry,
      messages,
    };
    const first = compactMooreContext(input);
    expect(first.ok).toBe(true);
    expect(first.compacted).toBe(true);
    expect(MOORE_COMPACTION_MAX_TRANSITIONS).toBe(25);

    expect(first.preserved.activeState).toEqual(activeState);
    expect(first.preserved.transitions).toHaveLength(25);
    expect(first.preserved.transitions[0]).toEqual(transitions[15]);
    expect(first.preserved.transitions[24]).toEqual(transitions[39]);
    expect(first.droppedTransitions).toBe(15);

    expect(first.preserved.breaks).toEqual(breaks);
    expect(first.preserved.breaks.every((entry) => entry.status === "paused")).toBe(true);

    expect(first.preserved.repairedToolPairs.length).toBeGreaterThanOrEqual(repairedToolPairs.length);
    expect(first.preserved.repairedToolPairs.slice(0, 2)).toEqual(repairedToolPairs);

    expect(first.telemetry).toHaveLength(100);
    expect(first.droppedTelemetry).toBe(50);
    const telemetryJson = JSON.stringify(first.telemetry);
    expect(telemetryJson).not.toContain("sk-proj-abcdefghijklmnopqrstuvwxyz012345");
    expect(telemetryJson).toContain("[REDACTED:API_KEY]");

    expect(first.messages.some((message) => message.role === "system")).toBe(true);
    expect(first.droppedMessages).toBeGreaterThan(0);
    const repairedOrphan = first.messages.some((message) => {
      if (!Array.isArray(message.content)) return false;
      return message.content.some(
        (block: any) => block?.type === "tool_result" && block?.tool_use_id === "tu_msg_orphan" && block?.cancelled === true,
      );
    });
    expect(repairedOrphan).toBe(true);
    expect(
      first.preserved.repairedToolPairs.some((message) => {
        if (!Array.isArray(message.content)) return false;
        return message.content.some(
          (block: any) => block?.type === "tool_result" && block?.tool_use_id === "tu_msg_orphan",
        );
      }),
    ).toBe(true);

    expect(first.restorationDirective).not.toBeNull();
    expect(first.restorationDirective).toContain("Q2");
    expect(first.restorationDirective).toContain("brk-1");
    expect(first.restorationDirective).toContain("aut-moore-b");
    expect(first.checkpoint?.restored).toBe(true);
    expect(first.checkpoint?.restorationPending).toBe(false);

    const second = compactMooreContext({ ...input, checkpoint: first.checkpoint });
    expect(second.ok).toBe(true);
    expect(second.restorationDirective).toBeNull();
    expect(second.checkpoint?.restored).toBe(true);

    const created = createCheckpointState({
      checkpointId: "ckpt-1",
      activeState: { currentState: "Q2" },
      pausedBreaks: breaks,
      transitions: transitions.slice(0, 2),
    });
    const consumedOnce = consumeRestorationDirective(created);
    expect(consumedOnce.directive).toContain("ckpt-1");
    expect(consumedOnce.directive).toContain("Q2");
    const consumedTwice = consumeRestorationDirective(consumedOnce.checkpoint);
    expect(consumedTwice.directive).toBeNull();
    expect(consumedTwice.checkpoint?.restored).toBe(true);
  });
});
