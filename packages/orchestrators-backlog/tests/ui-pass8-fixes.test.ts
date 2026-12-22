import { describe, expect, test } from "bun:test";
import { computeTrapFocusTarget, resolveRestoreTarget } from "../ui/focus-trap.ts";
import { RequestGuard, RequestGuardGroup } from "../ui/request-guard.ts";
import { createSingleFlightLock } from "../ui/single-flight-lock.ts";
import { reconcileStallSummary } from "../ui/stall-summary-state.ts";

describe("RequestGuard (unified inspector stale-response protection)", () => {
  test("only the latest request is current", () => {
    const g = new RequestGuard();
    const a = g.next();
    const b = g.next();
    expect(g.isCurrent(a)).toBe(false);
    expect(g.isCurrent(b)).toBe(true);
  });

  test("invalidate() makes the in-flight request stale (close / session switch)", () => {
    const g = new RequestGuard();
    const id = g.next();
    g.invalidate();
    expect(g.isCurrent(id)).toBe(false);
  });

  test("group invalidateAll() bumps every tab loader", () => {
    const group = new RequestGuardGroup(["proof", "policy", "stalls"] as const);
    const proof = group.get("proof").next();
    const policy = group.get("policy").next();
    const stalls = group.get("stalls").next();
    group.invalidateAll();
    expect(group.get("proof").isCurrent(proof)).toBe(false);
    expect(group.get("policy").isCurrent(policy)).toBe(false);
    expect(group.get("stalls").isCurrent(stalls)).toBe(false);
  });

  test("an async response resolved after a newer request is ignored", async () => {
    const g = new RequestGuard();
    const applied: string[] = [];
    const load = async (label: string, delayMs: number): Promise<void> => {
      const id = g.next();
      await new Promise((r) => setTimeout(r, delayMs));
      if (g.isCurrent(id)) applied.push(label);
    };
    await Promise.all([load("slow-stale", 20), load("fast-fresh", 1)]);
    expect(applied).toEqual(["fast-fresh"]);
  });
});

describe("single-flight lock (stallRecoveryInFlight double-click)", () => {
  test("second trigger while in flight is dropped", async () => {
    let calls = 0;
    const transitions: boolean[] = [];
    const lock = createSingleFlightLock((v) => transitions.push(v));
    let release!: () => void;
    const gate = new Promise<void>((r) => {
      release = r;
    });
    const first = lock.run(async () => {
      calls++;
      await gate;
      return "ok";
    });
    expect(lock.inFlight).toBe(true);
    const second = await lock.run(async () => {
      calls++;
      return "dup";
    });
    expect(second.ran).toBe(false);
    release();
    const firstRes = await first;
    expect(firstRes).toEqual({ ran: true, value: "ok" });
    expect(calls).toBe(1);
    expect(lock.inFlight).toBe(false);
    expect(transitions).toEqual([true, false]);
  });

  test("lock releases after a rejected action", async () => {
    const lock = createSingleFlightLock();
    await expect(lock.run(async () => Promise.reject(new Error("boom")))).rejects.toThrow("boom");
    expect(lock.inFlight).toBe(false);
    const again = await lock.run(async () => 1);
    expect(again).toEqual({ ran: true, value: 1 });
  });
});

describe("focus trap decisions", () => {
  test("wraps forward from last to first and backward from first to last", () => {
    expect(computeTrapFocusTarget(4, 3, false)).toBe(0);
    expect(computeTrapFocusTarget(4, 0, true)).toBe(3);
  });

  test("lets the browser handle interior moves", () => {
    expect(computeTrapFocusTarget(4, 1, false)).toBeNull();
    expect(computeTrapFocusTarget(4, 2, true)).toBeNull();
  });

  test("pulls focus back inside when it escaped the trap", () => {
    expect(computeTrapFocusTarget(3, -1, false)).toBe(0);
    expect(computeTrapFocusTarget(3, -1, true)).toBe(2);
  });

  test("no focusables yields null", () => {
    expect(computeTrapFocusTarget(0, -1, false)).toBeNull();
  });
});

describe("focus restore on inspector close", () => {
  test("prefers the saved opener when still attached", () => {
    const opener = { isConnected: true, id: "opener" };
    expect(resolveRestoreTarget(opener, [() => ({ isConnected: true, id: "fallback" })])).toBe(opener);
  });

  test("falls back to a re-rendered element when the opener was detached", () => {
    const opener = { isConnected: false, id: "opener" };
    const fresh = { isConnected: true, id: "fresh" };
    expect(resolveRestoreTarget(opener, [() => null, () => fresh])).toBe(fresh);
  });

  test("returns null when nothing is focusable", () => {
    expect(resolveRestoreTarget(null, [() => ({ isConnected: false })])).toBeNull();
  });
});

describe("stall summary reconciliation (clear stale stallSummary)", () => {
  const summary = { stalledCount: 2 };
  test("incoming summary always wins", () => {
    const incoming = { stalledCount: 0 };
    expect(
      reconcileStallSummary({
        previousSessionId: "a",
        nextSessionId: "a",
        currentSummary: summary,
        incomingSummary: incoming,
        treeReplaced: true,
      }),
    ).toBe(incoming);
  });

  test("session switch without a summary clears the stale one", () => {
    expect(
      reconcileStallSummary({
        previousSessionId: "a",
        nextSessionId: "b",
        currentSummary: summary,
        incomingSummary: undefined,
        treeReplaced: false,
      }),
    ).toBeNull();
  });

  test("fresh tree without a summary clears the stale one", () => {
    expect(
      reconcileStallSummary({
        previousSessionId: "a",
        nextSessionId: "a",
        currentSummary: summary,
        incomingSummary: undefined,
        treeReplaced: true,
      }),
    ).toBeNull();
  });

  test("unrelated payload on the same session keeps the summary", () => {
    expect(
      reconcileStallSummary({
        previousSessionId: "a",
        nextSessionId: "a",
        currentSummary: summary,
        incomingSummary: undefined,
        treeReplaced: false,
      }),
    ).toBe(summary);
  });
});
