import { describe, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { AutomatonDebuggerStore } from "../src/nl-automaton-compiler.ts";
import { AutomatonTimeMachine } from "../src/automaton-time-machine.ts";
import { InteractiveStepQueue } from "../src/step-queue.ts";
import { ClaudeStepDebugger } from "../src/claude-step-debugger.ts";
import { dispatchSymmetricCommand } from "../src/reverse-driver.ts";
import { diffCdpSnapshots } from "../src/cdp-visual-diff.ts";

describe("Symmetric Reverse Driver (UI <-> Claude Code CLI / MCP / Hooks)", () => {
  test("executes identical compile/preset/step/snapshot/fork/replay/pause/resolve verbs identically from CLI and UI origins", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "rev-drv-"));
    const dbPath = path.join(tmpDir, "rev.sqlite");
    const store = new AutomatonDebuggerStore(dbPath);
    const timeMachine = new AutomatonTimeMachine(dbPath);
    const stepQueue = new InteractiveStepQueue(dbPath);
    const stepDebugger = new ClaudeStepDebugger(dbPath);
    const workspaceRoot = path.resolve(import.meta.dir, "..", "..");

    const broadcasts: Array<{ event: string; payload: any }> = [];
    const mockHub = {
      broadcast(event: string, payload: unknown) {
        broadcasts.push({ event, payload });
      },
    } as any;

    const ctx = { store, timeMachine, stepQueue, stepDebugger, livestreamHub: mockHub, workspaceRoot };

    // Reverse-driven from Claude Code CLI: load Moore Machine B (supports both moore-machine-b & moore-machine-b-1956)
    const loaded = await dispatchSymmetricCommand(ctx, { verb: "preset.load", origin: "cli", args: { presetId: "moore-machine-b-1956" } });
    expect(loaded.ok).toBe(true);
    expect(loaded.origin).toBe("cli");
    expect((loaded.automaton as any).initialState).toBe("Q4");

    const s1 = await dispatchSymmetricCommand(ctx, { verb: "step", origin: "cli", args: { event: "0" } });
    expect((s1.automaton as any).currentState).toBe("Q2");

    // Forward-driven from UI: snapshot + fork + replay -> replay MUST NOT hijack live automaton list
    const snap = await dispatchSymmetricCommand(ctx, { verb: "snapshot", origin: "ui", args: { branchName: "main" } });
    expect((snap.snapshot as any).stateAtFreeze).toBe("Q2");

    const forked = await dispatchSymmetricCommand(ctx, { verb: "fork", origin: "cli", args: { branchName: "cli-fork" } });
    expect((forked.automaton as any).currentState).toBe("Q2");

    const countBeforeReplay = store.listAutomatons().length;
    const activeBeforeReplay = store.listAutomatons()[0]?.automatonId;
    const replayed = await dispatchSymmetricCommand(ctx, { verb: "replay", origin: "mcp" });
    expect((replayed.replay as any).stateHashMatch).toBe(true);
    expect(store.listAutomatons().length).toBe(countBeforeReplay);
    expect(store.listAutomatons()[0]?.automatonId).toBe(activeBeforeReplay);

    // Hook reverse-driving a step pause & UI resolving it
    const paused = await dispatchSymmetricCommand(ctx, {
      verb: "step.pause",
      origin: "hook",
      args: { toolName: "Edit", toolInput: { path: "app.js" } },
    });
    expect((paused.break as any).status).toBe("paused");

    const resolved = await dispatchSymmetricCommand(ctx, {
      verb: "step.resolve",
      origin: "ui",
      args: { resolution: "approve" },
    });
    expect((resolved.break as any).status).toBe("approved");

    // Compile mirrors breakpointTools into stepDebugger rules
    const rulesBefore = stepDebugger.listRules().length;
    await dispatchSymmetricCommand(ctx, {
      verb: "compile",
      origin: "cli",
      args: {
        name: "Mirror Test",
        naturalLanguage: "Start at INIT. INIT -> BUILD on go. When entering BUILD, pause Bash. BUILD -> DONE on ok.",
      },
    });
    expect(stepDebugger.listRules().length).toBeGreaterThan(rulesBefore);

    // UI command SSE channel broadcasts 'ui-command'
    await dispatchSymmetricCommand(ctx, { verb: "ui.tab.set", origin: "cli", args: { tab: "debug" } });
    const uiCmdEvents = broadcasts.filter((b) => b.event === "ui-command");
    expect(uiCmdEvents.length).toBe(1);
    expect(uiCmdEvents[0]!.payload.verb).toBe("ui.tab.set");
    expect(uiCmdEvents[0]!.payload.args.tab).toBe("debug");

    // Verify live SSE state-sync broadcasts fired for every mutating verb
    const syncEvents = broadcasts.filter((b) => b.event === "state-sync");
    expect(syncEvents.length).toBe(8);
    expect(syncEvents[0]!.payload.origin).toBe("cli");
    expect(syncEvents[5]!.payload.origin).toBe("hook");

    stepQueue.close();
    timeMachine.close();
    stepDebugger.close();
    store.close();
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
  });

  test("blocking step.pauseAndWait pauses until resolved and fails closed on timeout", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "rev-block-"));
    const dbPath = path.join(tmpDir, "rev.sqlite");
    const store = new AutomatonDebuggerStore(dbPath);
    const timeMachine = new AutomatonTimeMachine(dbPath);
    const stepQueue = new InteractiveStepQueue(dbPath);
    const stepDebugger = new ClaudeStepDebugger(dbPath);
    const ctx = { store, timeMachine, stepQueue, stepDebugger, workspaceRoot: tmpDir };

    // 1. Live resolve wakes blocking waiter with mutated input
    const waitPromise = dispatchSymmetricCommand(ctx, {
      verb: "step.pauseAndWait",
      origin: "hook",
      args: { toolName: "Bash", toolInput: { command: "rm -rf /" }, timeoutMs: 3000 },
    });

    await new Promise((r) => setTimeout(r, 30));
    const parked = stepQueue.listBreaks(true, 5);
    expect(parked.length).toBe(1);

    await dispatchSymmetricCommand(ctx, {
      verb: "step.resolve",
      origin: "ui",
      args: {
        breakId: parked[0]!.breakId,
        resolution: "mutate",
        mutatedInput: { command: "git status" },
      },
    });

    const resolvedOut = await waitPromise;
    expect(resolvedOut.timedOut).toBe(false);
    expect((resolvedOut.break as any).status).toBe("mutated");
    expect((resolvedOut.break as any).resolutionJson.effectiveInput.command).toBe("git status");

    // 2. Invalid resolution strings must throw (fail-closed, never silently mutate/allow)
    const p2 = stepQueue.enqueuePause({ sessionId: "s", toolName: "Bash", stateId: "S", reason: "r", toolInput: {} });
    expect(() => stepQueue.resolveBreak(p2.breakId, "reject" as any)).toThrow(/Invalid resolution/);
    stepQueue.resolveBreak(p2.breakId, "deny");

    // 3. Timeout fails closed as denied
    const timedOutRes = await dispatchSymmetricCommand(ctx, {
      verb: "step.pauseAndWait",
      origin: "hook",
      args: {
        toolName: "Write",
        toolCallId: "tu_dispatch_timeout",
        toolInput: { path: "x.ts" },
        timeoutMs: 80,
        failClosedOnTimeout: true,
      },
    });
    expect(timedOutRes.timedOut).toBe(true);
    expect((timedOutRes.break as any).status).toBe("denied");
    expect((timedOutRes.break as any).toolCallId).toBe("tu_dispatch_timeout");
    expect((timedOutRes as any).repairedToolResult?.tool_use_id).toBe("tu_dispatch_timeout");
    expect((timedOutRes as any).repairedToolResult?.reason).toBe("timeout");

    stepQueue.close();
    timeMachine.close();
    stepDebugger.close();
    store.close();
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
  });

  test("diffCdpSnapshots reads jsHeapUsedSize and lowContrastRisks without NaN deltas", () => {
    const makeSnap = (id: string, heapBytes: number, contrast: number): any => ({
      id,
      kind: "inspect",
      url: "http://127.0.0.1:4129/",
      title: "Test",
      createdAt: new Date().toISOString(),
      metrics: { nodes: 100, layoutCount: 5, recalcStyleCount: 4, jsHeapUsedSize: heapBytes },
      desktop: { audit: { overflowOffenders: 0, lowContrastRisks: contrast, smallHitTargets: 0 } },
      consoleErrors: [],
      pageErrors: [],
    });
    const report = diffCdpSnapshots(makeSnap("a", 10 * 1024 * 1024, 1), makeSnap("b", 12 * 1024 * 1024, 3));
    expect(Number.isNaN(report.deltas.jsHeapUsedMB)).toBe(false);
    expect(report.deltas.jsHeapUsedMB).toBe(2);
    expect(Number.isNaN(report.deltas.contrastRisks)).toBe(false);
    expect(report.deltas.contrastRisks).toBe(2);
  });
});
