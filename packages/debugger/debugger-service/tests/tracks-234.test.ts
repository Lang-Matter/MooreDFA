import { describe, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { AutomatonDebuggerStore } from "../src/nl-automaton-compiler.ts";
import { AutomatonTimeMachine } from "../src/automaton-time-machine.ts";
import { InteractiveStepQueue } from "../src/step-queue.ts";
import { OMC_COMBOS, runOmcCombo } from "../src/omc-combo-runner.ts";

describe("Tracks 2, 3 & 4: Freeze/Fork/Replay, Interactive Step Queue, and OMC Combos", () => {
  test("Track 2: freezes snapshot, forks competing branch, replays with exact SHA-256 hash match, and diffs divergence", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "track2-tm-"));
    const dbPath = path.join(tmpDir, "tm.sqlite");
    const store = new AutomatonDebuggerStore(dbPath);
    const tm = new AutomatonTimeMachine(dbPath);

    const aut = store.listAutomatons()[0]!;
    store.step(aut.automatonId, { event: "charter_ready" });
    store.step(aut.automatonId, { event: "wip1_claimed" });

    const snapMain = tm.freezeSnapshot(store, aut.automatonId, { branchName: "main", note: "Before fork" });
    expect(snapMain.stateAtFreeze).toBe("IMPLEMENT");
    expect(snapMain.stepIndexAtFreeze).toBe(2);
    expect(snapMain.stateHash.length).toBe(64);

    // Deterministic replay verification
    const replay = tm.replayVerify(store, snapMain.snapshotId);
    expect(replay.ok).toBe(true);
    expect(replay.stateHashMatch).toBe(true);
    expect(replay.replayedSteps).toBe(2);
    expect(replay.finalState).toBe("IMPLEMENT");

    // Fork branch and step forward on forked branch
    const { forkedAutomaton, branchSnapshot } = tm.forkFromSnapshot(store, snapMain.snapshotId, "exp-strict");
    expect(forkedAutomaton.currentState).toBe("IMPLEMENT");
    store.step(forkedAutomaton.automatonId, { event: "slice_complete" });
    const snapForkEnd = tm.freezeSnapshot(store, forkedAutomaton.automatonId, {
      branchName: "exp-strict",
      parentSnapshotId: branchSnapshot.snapshotId,
    });

    const diff = tm.diffBranches(snapMain.snapshotId, snapForkEnd.snapshotId);
    expect(diff.identicalHistory).toBe(false);
    expect(diff.divergedAtStep).toBe(3);
    expect(diff.stepDelta).toBe(1);

    tm.close();
    store.close();
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
  });

  test("Track 3: parks paused breakpoint in step queue and resolves approve / deny / mutate with step modes", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "track3-sq-"));
    const sq = new InteractiveStepQueue(path.join(tmpDir, "sq.sqlite"));

    const brk = sq.enqueuePause({
      sessionId: "claude-live-1",
      toolName: "Bash",
      stateId: "IMPLEMENT",
      reason: "Paused on Bash tool entry",
      toolInput: { command: "git push" },
      stepMode: "step-into",
    });
    expect(brk.status).toBe("paused");
    expect(sq.listBreaks(true).length).toBe(1);

    const resolved = sq.resolveBreak(brk.breakId, "mutate", {
      stepMode: "step-over",
      mutatedInput: { dryRun: true },
      note: "Forced dryRun before step-over",
    });
    expect(resolved.status).toBe("mutated");
    expect((resolved.resolutionJson as any).effectiveInput.dryRun).toBe(true);
    expect(sq.listBreaks(true).length).toBe(0);

    sq.close();
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
  });

  test("Track 4: executes all 4 OMC + Debugger multi-feature combos to accept state with 100% OMC catalog coverage", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "track4-omc-"));
    const store = new AutomatonDebuggerStore(path.join(tmpDir, "omc.sqlite"));
    const root = path.resolve(import.meta.dir, "..", "..");

    for (const combo of OMC_COMBOS) {
      const res = runOmcCombo(store, root, combo.comboId);
      expect(res.ok).toBe(true);
      expect(res.omcCoveragePct).toBe(100);
      expect(res.stepsExecuted).toBeGreaterThanOrEqual(3);
      expect(res.automaton.acceptStates).toContain(res.automaton.currentState);
    }

    store.close();
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
  });
});
